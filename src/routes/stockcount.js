'use strict';
// Monthly stock count (30 Nov 2026): Stock → Stock count (area 'stockcount': Admin, Manager and Dispatch by default).
//
//  1. Anyone with the area starts the count: one line per active single book (sets have no stock of their own).
//  2. Dispatch types the shelf count on the phone: good copies and damaged copies. It is a blind count — the
//     app's figure is not sent to the counting screen. Each number is saved as it is typed.
//  3. "Send for checking". The Admin or a Manager (only they) sees the differences, can send books back for a
//     recount, and confirms: each difference becomes a stock movement marked "Stock count <month>".
//
// Orders keep running while counting. Each line notes the newest stock movement of its book when it was
// counted, and on saving the shelf is compared with the stock as it stood at that moment.
const { moveStock } = require('../stock');
const { audit } = require('../audit');
const { bad, notFound, forbidden, unprocessable, int, str, idParam, thisMonth } = require('../util');

const OPEN = ['Counting', 'Checking'];
const CONFIRMERS = ['admin', 'manager'];
const canConfirm = u => CONFIRMERS.includes(u.role);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = iso => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/** For each line: the stock the app had for the book when it was counted, and the difference with the shelf. */
const CHECK_SQL = `SELECT l.book_id, b.name, b.category, COALESCE(b.mrp, b.price, 0) AS mrp, COALESCE(bc.printing, 0) AS printing, l.good, l.damaged, l.recount,
    l.counted_at, cu.name AS counted_by_name, b.on_hand, b.reserved,
    b.on_hand - COALESCE((SELECT SUM(m.on_hand_delta) FROM stock_movements m WHERE m.book_id = l.book_id AND m.id > l.last_movement_id), 0) AS expected,
    NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.book_id = l.book_id) AS no_history
  FROM stock_count_lines l JOIN books b ON b.id = l.book_id LEFT JOIN book_costs bc ON bc.book_id = l.book_id
  LEFT JOIN users cu ON cu.id = l.counted_by
  WHERE l.count_id = ? ORDER BY b.category NULLS LAST, b.name`;

function withDiff(r) {
  const counted = r.good === null ? null : r.good + r.damaged;
  const diff = counted === null ? null : counted - r.expected;
  const unit = Number(r.printing) > 0 ? Number(r.printing) : r.mrp; // printing cost, or the MRP where no cost is set
  return { ...r, counted, diff, unit, at_cost: Number(r.printing) > 0, value: diff ? Math.round(diff * unit * 100) / 100 : 0, damaged_value: Math.round(r.damaged * unit * 100) / 100 };
}

module.exports = (app, { db, perm }) => {
  async function head(id) {
    const c = await db.get(`SELECT k.*, su.name AS started_by_name, se.name AS sent_by_name, cf.name AS confirmed_by_name,
        (SELECT COUNT(*) FROM stock_count_lines l WHERE l.count_id = k.id) AS lines,
        (SELECT COUNT(*) FROM stock_count_lines l WHERE l.count_id = k.id AND l.good IS NOT NULL) AS counted
      FROM stock_counts k JOIN users su ON su.id = k.started_by LEFT JOIN users se ON se.id = k.sent_by LEFT JOIN users cf ON cf.id = k.confirmed_by
      WHERE k.id = ?`, [id]);
    if (!c) throw notFound('Stock count');
    c.month = monthName(c.started_at);
    return c;
  }

  // The page: the open count (if any), whether this month's count is due, and the past counts.
  app.get('/api/stock-counts', perm('stockcount'), async (req, res) => {
    const open = await db.get(`SELECT id FROM stock_counts WHERE status IN ('Counting', 'Checking')`);
    const month = thisMonth();
    const done = await db.get(`SELECT 1 FROM stock_counts WHERE status = 'Saved' AND substr(started_at, 1, 7) = ?`, [month]);
    const past = await db.all(`SELECT k.id, k.started_at, k.status, k.sent_at, k.confirmed_at, k.books, k.missing, k.extra, k.damaged, k.value_change, k.note,
        su.name AS started_by_name, se.name AS sent_by_name, cf.name AS confirmed_by_name
      FROM stock_counts k JOIN users su ON su.id = k.started_by LEFT JOIN users se ON se.id = k.sent_by LEFT JOIN users cf ON cf.id = k.confirmed_by
      WHERE k.status = 'Saved' ORDER BY k.id DESC LIMIT 36`);
    for (const p of past) p.month = monthName(p.started_at);
    res.json({ open: open ? await head(open.id) : null, due: !done, month: monthName(month + '-01'), can_confirm: canConfirm(req.user), past });
  });

  // Start a count: every active single book.
  app.post('/api/stock-counts', perm('stockcount'), async (req, res) => {
    const id = await db.tx(async t => {
      if (await t.get(`SELECT 1 FROM stock_counts WHERE status IN ('Counting', 'Checking')`)) throw unprocessable('A stock count is already open. Finish or cancel it first.');
      const c = await t.get('INSERT INTO stock_counts (started_by) VALUES (?) RETURNING id', [req.user.id]);
      const r = await t.run(`INSERT INTO stock_count_lines (count_id, book_id) SELECT ?, id FROM books WHERE kind = 'Book' AND active = 1 AND NOT no_stock`, [c.id]);
      if (!r.rowCount) throw unprocessable('There are no active single books to count');
      await audit(t, req.user, 'stock_count', c.id, 'started', null, { books: r.rowCount });
      return c.id;
    });
    res.status(201).json(await head(id));
  });

  // The counting screen. Blind: no app figure. Parcels waiting to go are counted on the shelf too, so their copies are shown.
  app.get('/api/stock-counts/:id', perm('stockcount'), async (req, res) => {
    const c = await head(idParam(req.params.id));
    c.lines = await db.all(`SELECT l.book_id, b.name, b.category, l.good, l.damaged, l.recount, l.counted_at
      FROM stock_count_lines l JOIN books b ON b.id = l.book_id WHERE l.count_id = ? ORDER BY b.category NULLS LAST, b.name`, [c.id]);
    c.waiting = await db.get(`SELECT COUNT(*) AS orders, COALESCE(SUM((SELECT SUM(i.qty) FROM sale_items i WHERE i.sale_id = s.id)), 0) AS copies
      FROM sales s WHERE s.status IN ('Confirmed', 'Packing', 'Ready to Dispatch')`);
    c.can_confirm = canConfirm(req.user);
    res.json(c);
  });

  // One number at a time, as it is typed. Clearing the box (good: null) takes the book back to "not counted".
  app.put('/api/stock-counts/:id/lines/:bookId', perm('stockcount'), async (req, res) => {
    const id = idParam(req.params.id); const bookId = idParam(req.params.bookId);
    const cleared = req.body.good === null || req.body.good === '';
    const good = cleared ? null : int(req.body.good, { required: true, min: 0, max: 1000000, name: 'Good copies' });
    const damaged = cleared ? 0 : int(req.body.damaged, { min: 0, max: 1000000, name: 'Damaged copies' }) ?? 0;
    const line = await db.tx(async t => {
      const c = await t.get('SELECT status FROM stock_counts WHERE id = ? FOR UPDATE', [id]);
      if (!c) throw notFound('Stock count');
      if (c.status !== 'Counting') throw unprocessable(c.status === 'Checking' ? 'This count has been sent for checking. Ask the Admin to send the book back for a recount.' : 'This count is closed');
      const r = await t.get(`UPDATE stock_count_lines SET good = ?, damaged = ?, counted_at = CASE WHEN ?::boolean THEN NULL ELSE now_iso() END,
          counted_by = CASE WHEN ?::boolean THEN NULL ELSE ?::int END,
          last_movement_id = COALESCE((SELECT MAX(m.id) FROM stock_movements m WHERE m.book_id = ?), 0)
        WHERE count_id = ? AND book_id = ? RETURNING book_id, good, damaged, counted_at, recount`, [good, damaged, cleared, cleared, req.user.id, bookId, id, bookId]);
      if (!r) throw notFound('Book in this count');
      return r;
    });
    res.json(line);
  });

  app.post('/api/stock-counts/:id/send', perm('stockcount'), async (req, res) => {
    const id = idParam(req.params.id);
    await db.tx(async t => {
      const c = await t.get('SELECT status FROM stock_counts WHERE id = ? FOR UPDATE', [id]);
      if (!c) throw notFound('Stock count');
      if (c.status !== 'Counting') throw unprocessable('This count is not open for counting');
      const { left } = await t.get('SELECT COUNT(*) AS left FROM stock_count_lines WHERE count_id = ? AND good IS NULL', [id]);
      if (left) throw bad(`${left} book${left === 1 ? ' is' : 's are'} not counted yet. Type 0 for a book that is not on the shelf.`);
      await t.run(`UPDATE stock_counts SET status = 'Checking', sent_at = now_iso(), sent_by = ? WHERE id = ?`, [req.user.id, id]);
      await t.run('UPDATE stock_count_lines SET recount = false WHERE count_id = ?', [id]);
      await audit(t, req.user, 'stock_count', id, 'sent', null, null);
    });
    res.json(await head(id));
  });

  const confirmer = (req, _res, next) => (canConfirm(req.user) ? next() : next(forbidden()));

  // The Admin's check: the differences, with the stock as it stood when each book was counted.
  app.get('/api/stock-counts/:id/check', perm('stockcount'), confirmer, async (req, res) => {
    const c = await head(idParam(req.params.id));
    c.lines = (await db.all(CHECK_SQL, [c.id])).map(withDiff);
    res.json(c);
  });

  app.post('/api/stock-counts/:id/recount', perm('stockcount'), confirmer, async (req, res) => {
    const id = idParam(req.params.id);
    const ids = [].concat(req.body.book_ids || []).map(x => idParam(x));
    if (!ids.length) throw bad('Choose the books to count again');
    await db.tx(async t => {
      const c = await t.get('SELECT status FROM stock_counts WHERE id = ? FOR UPDATE', [id]);
      if (!c) throw notFound('Stock count');
      if (c.status !== 'Checking') throw unprocessable('Only a count sent for checking can go back for a recount');
      await t.run('UPDATE stock_count_lines SET good = NULL, damaged = 0, counted_at = NULL, counted_by = NULL, recount = true WHERE count_id = ? AND book_id = ANY(?::int[])', [id, ids]);
      await t.run(`UPDATE stock_counts SET status = 'Counting', sent_at = NULL, sent_by = NULL WHERE id = ?`, [id]);
      await audit(t, req.user, 'stock_count', id, 'recount', null, { books: ids.length });
    });
    res.json(await head(id));
  });

  app.post('/api/stock-counts/:id/confirm', perm('stockcount'), confirmer, async (req, res) => {
    const id = idParam(req.params.id);
    const note = str(req.body.note, { name: 'Note', max: 1000 });
    await db.tx(async t => {
      const c = await t.get('SELECT status, started_at FROM stock_counts WHERE id = ? FOR UPDATE', [id]);
      if (!c) throw notFound('Stock count');
      if (c.status !== 'Checking') throw unprocessable('This count is not waiting for checking');
      const label = `Stock count ${monthName(c.started_at)}`;
      const sum = { books: 0, missing: 0, extra: 0, damaged: 0, value_change: 0 };
      // Lock the books in id order (the order every stock change uses), then work out the differences.
      await t.all('SELECT id FROM books WHERE id IN (SELECT book_id FROM stock_count_lines WHERE count_id = ?) ORDER BY id FOR UPDATE', [id]);
      for (const r of (await t.all(CHECK_SQL, [id])).map(withDiff)) {
        sum.books++;
        try {
          if (r.diff > 0) await moveStock(t, { bookId: r.book_id, type: r.no_history && r.expected === 0 ? 'Opening stock' : 'Stock adjustment', qty: r.diff, direction: 1, note: label, user: req.user });
          if (r.diff < 0) await moveStock(t, { bookId: r.book_id, type: 'Stock adjustment', qty: -r.diff, direction: -1, note: label, user: req.user });
          if (r.damaged > 0) await moveStock(t, { bookId: r.book_id, type: 'Damaged stock', qty: r.damaged, note: label, user: req.user });
        } catch (e) {
          if (e.status) throw unprocessable(`${r.name}: the shelf count leaves fewer copies than the ${r.reserved} kept for orders waiting to go. Count it again, or check those orders first.`);
          throw e;
        }
        if (r.diff < 0) sum.missing += r.diff;
        if (r.diff > 0) sum.extra += r.diff;
        sum.damaged += r.damaged;
        sum.value_change += r.value - r.damaged_value;
      }
      sum.value_change = Math.round(sum.value_change * 100) / 100;
      await t.run(`UPDATE stock_counts SET status = 'Saved', confirmed_at = now_iso(), confirmed_by = ?, note = ?, books = ?, missing = ?, extra = ?, damaged = ?, value_change = ? WHERE id = ?`,
        [req.user.id, note, sum.books, sum.missing, sum.extra, sum.damaged, sum.value_change, id]);
      await audit(t, req.user, 'stock_count', id, 'saved', null, sum);
    });
    res.json(await head(id));
  });

  app.post('/api/stock-counts/:id/cancel', perm('stockcount'), confirmer, async (req, res) => {
    const id = idParam(req.params.id);
    await db.tx(async t => {
      const r = await t.run(`UPDATE stock_counts SET status = 'Cancelled' WHERE id = ? AND status IN ('Counting', 'Checking')`, [id]);
      if (!r.rowCount) throw unprocessable('This count is not open');
      await audit(t, req.user, 'stock_count', id, 'cancelled', null, null);
    });
    res.json({ ok: true });
  });
};
module.exports.OPEN = OPEN;
