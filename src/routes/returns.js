'use strict';
// Returns with refunds (30 Nov 2026).
//
//  • Dispatch (area 'dispatch') records the books that came back on a dispatched or delivered order: how many of each
//    line, how many of those are damaged, the date and the reason. Good copies go back into stock ("Stock returned");
//    damaged ones are taken in and written off ("Damaged stock"). A set counts as the books inside it.
//  • The order keeps its total; `returned_amount` is the price paid for the returned books (plus the delivery and
//    COD charges when the parcel was never delivered). What the customer owes is what they kept:
//        kept = total − returned · held = received − refunded · balance = kept − held · refund due = held − kept
//  • When money is held for books that came back, the return waits for the Admin or a Manager, who records the
//    refund (amount, method, date, reference) or closes it with no refund and a note. The Admin can remove a refund
//    with a reason; its return then waits again.
//  • Collections count refunds as money going out on the day they are paid back.
const { moveStock } = require('../stock');
const { audit } = require('../audit');
const { paymentStatus } = require('./sales');
const { bad, notFound, forbidden, unprocessable, str, int, money, date, oneOf, idParam, today, inr } = require('../util');

const REASONS = ['Customer returned', 'Not delivered — came back from the courier', 'Wrong book sent', 'Damaged in transit', 'Other'];
const RETURNABLE = ['Dispatched', 'Delivered', 'Completed'];
const REFUND_METHODS = ['UPI', 'Bank Transfer', 'Cash', 'Other'];
const CONFIRMERS = ['admin', 'manager'];

/** Balance and refund due of a sale row (see the top of this file). */
function money_of(s) {
  const kept = s.total_amount - s.returned_amount; const held = s.amount_received - s.refunded_amount;
  return { kept, held, balance: Math.max(kept - held, 0), over: Math.max(held - kept, 0) };
}
/** Payment status after a return or refund. */
const statusOf = s => paymentStatus(s.total_amount - s.returned_amount, s.amount_received - s.refunded_amount, s.payment_method);

module.exports = (app, { db, perm }) => {
  const confirmer = (req, _res, next) => (CONFIRMERS.includes(req.user.role) ? next() : next(forbidden()));

  app.get('/api/returns/reasons', perm('dispatch'), (_req, res) => res.json(REASONS));

  // ── Dispatch: record the books that came back ───────────────────────────────
  app.post('/api/sales/:id/returns', perm('dispatch'), async (req, res) => {
    const id = idParam(req.params.id); const b = req.body;
    const receivedOn = date(b.received_on, { required: true, name: 'Date received back' });
    if (receivedOn > today()) throw bad('The date received back cannot be in the future', { field: 'Date received back' });
    const reason = oneOf(b.reason, REASONS, { required: true, name: 'Why it came back' });
    const note = str(b.note, { name: 'Note', max: 500, required: reason === 'Other' });
    const withCharges = b.charges === true || b.charges === 1 || b.charges === '1' || b.charges === 'on';
    const lines = [].concat(b.items || []).map(x => ({
      item_id: idParam(x.item_id),
      qty: int(x.qty, { min: 0, max: 100000, name: 'Copies that came back' }) ?? 0,
      damaged: int(x.damaged, { min: 0, max: 100000, name: 'Damaged copies' }) ?? 0,
    })).filter(x => x.qty > 0 || x.damaged > 0);
    if (!lines.length) throw bad('Type how many copies came back');
    const out = await db.tx(async t => {
      const s = await t.get('SELECT * FROM sales WHERE id = ? FOR UPDATE', [id]);
      if (!s) throw notFound('Sale');
      if (req.user.role === 'dispatch' && s.status === 'Completed') throw forbidden();
      if (!RETURNABLE.includes(s.status)) throw unprocessable(s.status === 'Cancelled' ? 'This order is cancelled' : 'The books of this order have not left yet. Cancel the order instead, or change it.');
      if (receivedOn < s.sale_date) throw bad('The date received back is before the order', { field: 'Date received back' });
      const items = await t.all(`SELECT i.id, i.book_id, i.qty, i.unit_price, COALESCE(i.title, b.name) AS name,
          i.qty - COALESCE((SELECT SUM(ri.qty) FROM sale_return_items ri WHERE ri.item_id = i.id), 0) AS left
        FROM sale_items i JOIN books b ON b.id = i.book_id WHERE i.sale_id = ? ORDER BY i.id`, [id]);
      let amount = 0;
      for (const l of lines) {
        const it = items.find(x => x.id === l.item_id);
        if (!it) throw bad('A book in the return is not on this order');
        if (l.damaged > l.qty) throw bad(`${it.name}: damaged copies cannot be more than the copies that came back`);
        if (l.qty > it.left) throw bad(`${it.name}: only ${it.left} ${it.left === 1 ? 'copy' : 'copies'} of this order can still come back`);
        l.amount = l.qty * it.unit_price; l.book_id = it.book_id; l.name = it.name; amount += l.amount;
      }
      // Delivery and COD charges go back only once, and only when asked (a parcel that never reached the customer).
      const chargesBack = withCharges && !(await t.get('SELECT 1 FROM sale_returns WHERE sale_id = ? AND charges', [id]));
      if (chargesBack) amount += (s.delivery_charge || 0) + (s.cod_charge || 0);
      amount = Math.min(amount, s.total_amount - s.returned_amount);
      const next = { ...s, returned_amount: s.returned_amount + amount };
      const waiting = (await t.get(`SELECT COALESCE(SUM(refund_due), 0) AS n FROM sale_returns WHERE sale_id = ? AND refund_status = 'Waiting'`, [id])).n;
      const due = Math.max(money_of(next).over - Number(waiting), 0);
      const r = await t.get(`INSERT INTO sale_returns (sale_id, received_on, reason, note, amount, charges, refund_due, refund_status, user_id)
        VALUES (?,?,?,?,?,?,?,?,?) RETURNING id`, [id, receivedOn, reason, note, amount, chargesBack, due, due > 0 ? 'Waiting' : 'No refund', req.user.id]);
      for (const l of lines) {
        await t.run('INSERT INTO sale_return_items (return_id, item_id, qty, damaged, amount) VALUES (?,?,?,?,?)', [r.id, l.item_id, l.qty, l.damaged, l.amount]);
        // A set comes back as the books inside it.
        const parts = await t.all(`SELECT COALESCE(pi.book_id, b.id) AS book_id, COALESCE(pi.qty, 1) AS per
          FROM books b LEFT JOIN pack_items pi ON pi.pack_id = b.id WHERE b.id = ? AND NOT b.no_stock ORDER BY 1`, [l.book_id]);
        const tag = `Return on ${s.sale_no}`;
        for (const p of parts) {
          if (l.qty) await moveStock(t, { bookId: p.book_id, type: 'Stock returned', qty: l.qty * p.per, saleId: id, note: tag, user: req.user });
          if (l.damaged) await moveStock(t, { bookId: p.book_id, type: 'Damaged stock', qty: l.damaged * p.per, saleId: id, note: tag + ' (damaged)', user: req.user });
        }
      }
      await t.run('UPDATE sales SET returned_amount = ?, payment_status = ?, updated_at = now_iso() WHERE id = ?', [next.returned_amount, statusOf(next), id]);
      await audit(t, req.user, 'sale', id, 'return_recorded', { returned_amount: s.returned_amount }, { return_id: r.id, amount, refund_due: due, reason, books: lines.map(l => `${l.name} × ${l.qty}${l.damaged ? ` (${l.damaged} damaged)` : ''}`).join(', ') });
      return { return_id: r.id, amount, refund_due: due };
    });
    res.status(201).json(out);
  });

  // ── Admin or Manager: refunds to confirm ──────────────────────────────────
  app.get('/api/refunds/waiting', perm('sales'), confirmer, async (_req, res) => {
    res.json(await db.all(`SELECT r.id, r.sale_id, s.sale_no, s.customer_name, s.customer_phone, r.received_on, r.reason, r.amount, r.refund_due, u.name AS user_name
      FROM sale_returns r JOIN sales s ON s.id = r.sale_id JOIN users u ON u.id = r.user_id WHERE r.refund_status = 'Waiting' ORDER BY r.received_on, r.id`));
  });

  app.post('/api/returns/:id/refund', perm('sales'), confirmer, async (req, res) => {
    const rid = idParam(req.params.id); const b = req.body;
    const amount = money(b.amount, { required: true, name: 'Refund amount' });
    if (amount < 1) throw bad('The refund must be at least ₹1', { field: 'Refund amount' });
    const method = oneOf(b.method, REFUND_METHODS, { required: true, name: 'Paid back by' });
    const on = date(b.refunded_on, { name: 'Date' }) || today();
    if (on > today()) throw bad('The refund date cannot be in the future', { field: 'Date' });
    const reference = str(b.reference, { name: 'UPI / bank reference', max: 100 });
    const note = str(b.note, { name: 'Note', max: 300 });
    const saleId = await db.tx(async t => {
      const r = await t.get('SELECT * FROM sale_returns WHERE id = ? FOR UPDATE', [rid]);
      if (!r) throw notFound('Return');
      if (r.refund_status !== 'Waiting') throw unprocessable('This return is not waiting for a refund');
      const s = await t.get('SELECT * FROM sales WHERE id = ? FOR UPDATE', [r.sale_id]);
      if (on < r.received_on) throw bad('The refund date is before the books came back', { field: 'Date' });
      const held = s.amount_received - s.refunded_amount;
      if (amount > held) throw bad(`Only ${inr(held)} has been received on this order and not yet refunded`, { field: 'Refund amount' });
      await t.run('INSERT INTO refunds (sale_id, return_id, amount, method, refunded_on, reference, note, user_id) VALUES (?,?,?,?,?,?,?,?)', [s.id, rid, amount, method, on, reference, note, req.user.id]);
      const next = { ...s, refunded_amount: s.refunded_amount + amount };
      await t.run('UPDATE sales SET refunded_amount = ?, payment_status = ?, updated_at = now_iso() WHERE id = ?', [next.refunded_amount, statusOf(next), s.id]);
      await t.run(`UPDATE sale_returns SET refund_status = 'Refunded' WHERE id = ?`, [rid]);
      await audit(t, req.user, 'sale', s.id, 'refund_recorded', { refunded_amount: s.refunded_amount }, { refunded_amount: next.refunded_amount, amount, method, refunded_on: on, return_id: rid });
      return s.id;
    });
    res.status(201).json({ sale_id: saleId });
  });

  app.post('/api/returns/:id/no-refund', perm('sales'), confirmer, async (req, res) => {
    const rid = idParam(req.params.id);
    const note = str(req.body.note, { required: true, name: 'Why there is no refund', max: 300 });
    const saleId = await db.tx(async t => {
      const r = await t.get('SELECT * FROM sale_returns WHERE id = ? FOR UPDATE', [rid]);
      if (!r) throw notFound('Return');
      if (r.refund_status !== 'Waiting') throw unprocessable('This return is not waiting for a refund');
      await t.run(`UPDATE sale_returns SET refund_status = 'No refund', closed_note = ? WHERE id = ?`, [note, rid]);
      await audit(t, req.user, 'sale', r.sale_id, 'refund_not_needed', null, { return_id: rid, note });
      return r.sale_id;
    });
    res.json({ sale_id: saleId });
  });

  // Admin correction: remove a refund (with a reason). Its return waits for a refund again.
  app.delete('/api/refunds/:id', perm('sales'), async (req, res) => {
    if (req.user.role !== 'admin') throw forbidden();
    const reason = str(req.body && req.body.reason, { required: true, name: 'Reason', max: 300 });
    const saleId = await db.tx(async t => {
      const f = await t.get('SELECT * FROM refunds WHERE id = ? FOR UPDATE', [idParam(req.params.id)]);
      if (!f) throw notFound('Refund');
      const s = await t.get('SELECT * FROM sales WHERE id = ? FOR UPDATE', [f.sale_id]);
      await t.run('DELETE FROM refunds WHERE id = ?', [f.id]);
      const next = { ...s, refunded_amount: s.refunded_amount - f.amount };
      await t.run('UPDATE sales SET refunded_amount = ?, payment_status = ?, updated_at = now_iso() WHERE id = ?', [next.refunded_amount, statusOf(next), s.id]);
      if (f.return_id) await t.run(`UPDATE sale_returns SET refund_status = 'Waiting' WHERE id = ?`, [f.return_id]);
      await audit(t, req.user, 'sale', s.id, 'refund_removed', { amount: f.amount, method: f.method, refunded_on: f.refunded_on }, { reason });
      return s.id;
    });
    res.json({ sale_id: saleId });
  });
};
module.exports.REASONS = REASONS;
module.exports.money_of = money_of;
