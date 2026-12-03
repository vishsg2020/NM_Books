'use strict';
// Corrections by the Admin: change a saved sale (the sale's own sales person may too, until it is dispatched — 3 Dec 2026), change or remove a payment, remove a call. (Visits were removed on 30 Nov 2026.)
// Every correction needs a reason and is written to the history with the old and new values.
const { audit } = require('../audit');
const { moveStock, saleStock } = require('../stock');
const { findOrCreateCustomer } = require('./customers');
const { getLists } = require('../settings');
const { bad, notFound, forbidden, unprocessable, str, int, money, date, oneOf, idParam, today, inr } = require('../util');

const OPEN = ['Confirmed', 'Packing', 'Ready to Dispatch'];

module.exports = (app, { db, requireAdmin, perm }) => {
  const { paymentStatus } = require('./sales');
  const { otherTitle, sameLines } = require('./sales-create');

  // ── Change a saved sale ──────────────────────────────────────────────────
  // The Admin: any sale, any time. The person who made the sale (its sales person, or who saved it): only until it is dispatched,
  // and not its date or sales person, which decide whose target it counts for.
  app.patch('/api/sales/:id', perm('sales'), async (req, res) => {
    const b = req.body; const id = idParam(req.params.id);
    const reason = str(b.reason, { required: true, name: 'Reason', max: 300 });
    const sale = await db.get('SELECT * FROM sales WHERE id = ?', [id]);
    if (!sale) throw notFound('Sale');
    if (sale.status === 'Cancelled') throw unprocessable('A cancelled sale cannot be changed');
    if (req.user.role !== 'admin') {
      if (req.user.role === 'dispatch' || (sale.salesperson_id !== req.user.id && sale.created_by !== req.user.id)) throw forbidden();
      if (!OPEN.includes(sale.status) || sale.import_ref) throw unprocessable(`This order is ${sale.status}: only the Admin can change it now.`);
      if (b.salesperson_id !== undefined && Number(b.salesperson_id) !== sale.salesperson_id) throw forbidden();
      if (b.sale_date !== undefined && b.sale_date !== sale.sale_date) throw forbidden();
    }
    if (sale.returned_amount > 0 && b.items !== undefined) throw unprocessable('Books have come back on this order, so its books cannot be changed any more. Record what else came back as a return.');
    const lists = await getLists(db);
    const oldItems = await db.all('SELECT book_id, qty, unit_price, title FROM sale_items WHERE sale_id = ? ORDER BY id', [id]);
    const next = { sale_date: sale.sale_date, salesperson_id: sale.salesperson_id, customer_name: sale.customer_name, customer_phone: sale.customer_phone, address: sale.address,
      payment_method: sale.payment_method, due_date: sale.due_date, remarks: sale.remarks, platform_order_id: sale.platform_order_id,
      delivery_charge: sale.delivery_charge, cod_charge: sale.cod_charge };
    if (b.sale_date !== undefined) { next.sale_date = date(b.sale_date, { required: true, name: 'Sales date' }); if (next.sale_date > today()) throw bad('The sales date cannot be in the future', { field: 'Sales date' }); }
    if (b.salesperson_id !== undefined) {
      const sp = await db.get(`SELECT id FROM users WHERE id = ? AND role <> 'dispatch'`, [idParam(b.salesperson_id)]);
      if (!sp) throw bad('Sales person not found', { field: 'Sales person' });
      next.salesperson_id = sp.id;
    }
    if (b.customer_name !== undefined) next.customer_name = str(b.customer_name, { required: true, name: 'Customer name', max: 150 });
    if (b.customer_phone !== undefined) next.customer_phone = str(b.customer_phone, { name: 'Customer contact number', max: 30, required: sale.channel === 'Tele-sales' });
    if (b.address !== undefined) next.address = str(b.address, { name: 'Address', max: 500 });
    if (b.payment_method !== undefined) next.payment_method = oneOf(b.payment_method, lists.payment_methods, { name: 'Payment method' });
    if (b.due_date !== undefined) next.due_date = date(b.due_date, { name: 'Due date' });
    if (b.remarks !== undefined) next.remarks = str(b.remarks, { name: 'Remarks', max: 1000 });
    if (b.platform_order_id !== undefined && sale.channel === 'Online') next.platform_order_id = str(b.platform_order_id, { required: true, name: 'Order ID', max: 80 });

    // Books: the same rules as a new sale. A book that is now inactive may stay if it was already on the sale.
    let items = null;
    if (b.items !== undefined) {
      if (!Array.isArray(b.items) || !b.items.length) throw bad('A sale needs at least one book', { field: 'Books' });
      items = b.items.map((it, n) => ({ book_id: int(it && it.book_id, { required: true, min: 1, name: `Book on line ${n + 1}` }), qty: int(it && it.qty, { required: true, min: 1, max: 100000, name: `Quantity on line ${n + 1}` }),
        unit_price: money(it && it.unit_price, { required: true, name: `Unit price on line ${n + 1}`, max: 1000000 }),
        title: str(it && it.title, { name: `Book name on line ${n + 1}`, max: 120 }) }));
      const books = await db.all('SELECT id, name, active, no_stock FROM books WHERE id = ANY(?::int[])', [items.map(i => i.book_id)]);
      for (const [n, it] of items.entries()) {
        const bk = books.find(x => x.id === it.book_id);
        if (!bk) throw bad('A selected book is not in the Book Master', { field: 'Books' });
        if (!bk.active && !oldItems.some(o => o.book_id === bk.id)) throw bad(`"${bk.name}" is inactive and cannot be added`, { field: 'Books' });
        otherTitle(it, bk, n);
      }
      sameLines(items);
      if (JSON.stringify(items) === JSON.stringify(oldItems)) items = null; // nothing changed
    }
    // Charges: kept as they are unless sent. The total is always the books plus the two charges.
    const charge = (v, was, name) => (v === undefined || sale.channel === 'Onsite' ? was : money(v, { name, max: 10000 }) ?? 0);
    next.delivery_charge = charge(b.delivery_charge, sale.delivery_charge, 'Delivery charge');
    next.cod_charge = charge(b.cod_charge, sale.cod_charge, 'COD charge');
    if (next.cod_charge > 0 && next.payment_method !== 'COD') throw bad('A COD charge applies only when the payment method is COD', { field: 'COD charge' });
    const booksTotal = items ? items.reduce((s, i) => s + i.qty * i.unit_price, 0) : sale.total_amount - sale.delivery_charge - sale.cod_charge;
    const total = booksTotal + next.delivery_charge + next.cod_charge;
    if (total < sale.returned_amount) throw unprocessable('The new total would be less than the books that came back on this order.');
    if (total < sale.amount_received) throw bad(`${inr(sale.amount_received)} has already been received on this sale, more than the new total of ${inr(total)}. Change or remove a payment first.`, { field: 'Books' });

    await db.tx(async t => {
      const cur = await t.get('SELECT status, amount_received FROM sales WHERE id = ? FOR UPDATE', [id]);
      if (cur.status !== sale.status || cur.amount_received !== sale.amount_received) throw unprocessable('This sale was changed by someone else just now. Open it again and repeat the change.');
      if (items) {
        // Take the old books out of the stock figures and put the new ones in, the way this sale's stage treats stock.
        // An order imported from the old sheet never touched stock, so it still does not.
        const moves = sale.import_ref ? null : OPEN.includes(sale.status) ? ['Reservation released', 'Stock reserved'] : sale.status === 'Completed' ? ['Stock returned', 'Onsite sale'] : ['Stock returned', 'Stock issued'];
        if (moves) for (const o of await saleStock(t, id)) await moveStock(t, { bookId: o.book_id, type: moves[0], qty: o.qty, saleId: id, user: req.user, note: 'Sale changed: old books taken off' });
        await t.run('DELETE FROM sale_items WHERE sale_id = ?', [id]);
        for (const it of items) await t.run('INSERT INTO sale_items (sale_id, book_id, qty, unit_price, line_total, title) VALUES (?,?,?,?,?,?)', [id, it.book_id, it.qty, it.unit_price, it.qty * it.unit_price, it.title]);
        if (moves) for (const n of await saleStock(t, id)) await moveStock(t, { bookId: n.book_id, type: moves[1], qty: n.qty, saleId: id, user: req.user, note: 'Sale changed: new books put on' });
      }
      // A changed contact number moves the sale to that customer (not for onsite sales, which belong to the place).
      let customerId = sale.customer_id;
      if (sale.channel !== 'Onsite' && next.customer_phone !== sale.customer_phone) {
        customerId = next.customer_phone ? (await findOrCreateCustomer(t, { name: next.customer_name, phone: next.customer_phone, address: next.address })).id : null;
      }
      await t.run(`UPDATE sales SET sale_date = ?, salesperson_id = ?, customer_id = ?, customer_name = ?, customer_phone = ?, address = ?, payment_method = ?, due_date = ?, remarks = ?, platform_order_id = ?,
          delivery_charge = ?, cod_charge = ?, total_amount = ?, payment_status = ?, updated_at = now_iso() WHERE id = ?`,
      [next.sale_date, next.salesperson_id, customerId, next.customer_name, next.customer_phone, next.address, next.payment_method, next.due_date, next.remarks, next.platform_order_id,
        next.delivery_charge, next.cod_charge, total, paymentStatus(total - sale.returned_amount, sale.amount_received - sale.refunded_amount, next.payment_method), id]);
      const was = { ...Object.fromEntries(Object.keys(next).map(k => [k, sale[k]])), total_amount: sale.total_amount };
      const now = { ...next, total_amount: total };
      if (items) {
        const names = Object.fromEntries((await t.all('SELECT id, name FROM books WHERE id = ANY(?::int[])', [[...oldItems, ...items].map(i => i.book_id)])).map(r => [r.id, r.name]));
        const show = list => list.map(i => `${names[i.book_id]} × ${i.qty} at ₹${i.unit_price}`).join('; ');
        was.books = show(oldItems); now.books = show(items);
      }
      await audit(t, req.user, 'sale', id, 'changed', was, now, reason);
    });
    res.json({ ok: true, id });
  });

  // ── Change or remove a payment ───────────────────────────────────────────
  async function resum(t, saleId) {
    const s = await t.get('SELECT total_amount, returned_amount, refunded_amount, payment_method FROM sales WHERE id = ? FOR UPDATE', [saleId]);
    const { got } = await t.get('SELECT COALESCE(SUM(amount),0) AS got FROM payments WHERE sale_id = ?', [saleId]);
    if (got > s.total_amount) throw bad(`That would make the payments ${inr(got)}, more than the sale total of ${inr(s.total_amount)}`, { field: 'Amount' });
    if (got < s.refunded_amount) throw bad(`${inr(s.refunded_amount)} has been refunded on this sale, more than the payments would be. Remove the refund first.`, { field: 'Amount' });
    await t.run('UPDATE sales SET amount_received = ?, payment_status = ?, updated_at = now_iso() WHERE id = ?', [got, paymentStatus(s.total_amount - s.returned_amount, got - s.refunded_amount, s.payment_method), saleId]);
  }
  app.patch('/api/payments/:id', requireAdmin, async (req, res) => {
    const b = req.body; const before = await db.get('SELECT id, sale_id, amount, method, paid_on, note FROM payments WHERE id = ?', [idParam(req.params.id)]);
    if (!before) throw notFound('Payment');
    const reason = str(b.reason, { required: true, name: 'Reason', max: 300 });
    const next = { ...before };
    if (b.amount !== undefined) { next.amount = money(b.amount, { required: true, name: 'Amount' }); if (next.amount < 1) throw bad('Amount must be at least ₹1', { field: 'Amount' }); }
    if (b.method !== undefined) next.method = oneOf(b.method, (await getLists(db)).payment_methods.filter(m => m !== 'COD'), { required: true, name: 'Payment method' });
    if (b.paid_on !== undefined) { next.paid_on = date(b.paid_on, { required: true, name: 'Payment date' }); if (next.paid_on > today()) throw bad('The payment date cannot be in the future', { field: 'Payment date' }); }
    if (b.note !== undefined) next.note = str(b.note, { name: 'Note', max: 300 });
    await db.tx(async t => {
      await t.run('UPDATE payments SET amount = ?, method = ?, paid_on = ?, note = ? WHERE id = ?', [next.amount, next.method, next.paid_on, next.note, before.id]);
      await resum(t, before.sale_id);
      await audit(t, req.user, 'sale', before.sale_id, 'payment_changed', before, next, reason);
    });
    res.json({ ok: true, sale_id: before.sale_id });
  });
  app.delete('/api/payments/:id', requireAdmin, async (req, res) => {
    const before = await db.get('SELECT id, sale_id, amount, method, paid_on, note FROM payments WHERE id = ?', [idParam(req.params.id)]);
    if (!before) throw notFound('Payment');
    const reason = str(req.body.reason, { required: true, name: 'Reason', max: 300 });
    await db.tx(async t => {
      await t.run('DELETE FROM payments WHERE id = ?', [before.id]);
      await resum(t, before.sale_id);
      await audit(t, req.user, 'sale', before.sale_id, 'payment_removed', before, null, reason);
    });
    res.json({ ok: true, sale_id: before.sale_id });
  });

  // ── Remove a call logged by mistake (changing one is PATCH /api/calls/:id) ─
  app.delete('/api/calls/:id', requireAdmin, async (req, res) => {
    const before = await db.get('SELECT * FROM calls WHERE id = ?', [idParam(req.params.id)]);
    if (!before) throw notFound('Call');
    const reason = str(req.body.reason, { required: true, name: 'Reason', max: 300 });
    await db.tx(async t => {
      await t.run('UPDATE calls SET followup_done_by = NULL WHERE followup_done_by = ?', [before.id]); // follow-ups it had completed are waiting again
      await t.run('DELETE FROM calls WHERE id = ?', [before.id]);
      await audit(t, req.user, 'call', before.id, 'removed', { call_no: before.call_no, called_at: before.called_at, customer_id: before.customer_id, status: before.status, outcome: before.outcome, remarks: before.remarks }, null, reason);
    });
    res.json({ ok: true });
  });

};
