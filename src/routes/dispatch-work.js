'use strict';
// Dispatch's daily lists (3 Dec 2026):
//   To pack — orders waiting to be packed and sent, with everything needed for the parcel.
//   COD to collect — COD orders that have gone out and still owe money; tick several and mark them received at once.
//   The orders behind a day of the Dispatch report.
// Admin, Manager and Dispatch (the "Dispatch & packing" access area).
const { audit } = require('../audit');
const { getLists } = require('../settings');
const { bad, unprocessable, str, date, oneOf, idParam, today } = require('../util');

const TZ = (process.env.APP_TZ || 'Asia/Kolkata').replace(/[^A-Za-z_/+-]/g, '');
const SENT = `(SELECT sale_id, MIN(to_char(at::timestamptz AT TIME ZONE '${TZ}', 'YYYY-MM-DD')) AS day
  FROM stock_movements WHERE type = 'Stock dispatched' AND sale_id IS NOT NULL GROUP BY sale_id)`;
const BOOKS = `(SELECT string_agg(COALESCE(i.title, b.name) || CASE WHEN i.qty > 1 THEN ' × ' || i.qty ELSE '' END, ', ' ORDER BY i.id)
  FROM sale_items i JOIN books b ON b.id = i.book_id WHERE i.sale_id = s.id)`;
const BALANCE = 'GREATEST(s.total_amount - s.returned_amount - s.amount_received + s.refunded_amount, 0)';
const WAITING = ['Confirmed', 'Packing', 'Ready to Dispatch'];
/** COD is paid within 4 days of dispatch; after that the order is shown as late. */
const COD_DAYS = 4;
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

module.exports = (app, { db, perm }) => {
  // ── To pack ──────────────────────────────────────────────────────────────
  app.get('/api/to-pack', perm('dispatch'), async (req, res) => {
    const st = req.query.status ? oneOf(req.query.status, WAITING, { name: 'Status' }) : null;
    const rows = await db.all(`SELECT s.id, s.sale_no, s.sale_date, s.status, s.channel, s.platform, s.customer_name, s.customer_phone, s.address,
        c.location AS district, c.state, c.pin, s.payment_method, s.gift_pack, s.courier, s.tracking_no, s.remarks,
        CASE WHEN s.payment_method = 'COD' THEN ${BALANCE} ELSE 0 END AS cod_due, ${BOOKS} AS books
      FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
      WHERE s.status = ANY(?::text[]) AND s.channel <> 'Onsite' AND s.import_ref IS NULL
      ORDER BY s.sale_date, s.id LIMIT 500`, [st ? [st] : WAITING]);
    const counts = Object.fromEntries(WAITING.map(w => [w, 0]));
    for (const r of await db.all(`SELECT status, COUNT(*)::int AS n FROM sales WHERE status = ANY(?::text[]) AND channel <> 'Onsite' AND import_ref IS NULL GROUP BY status`, [WAITING])) counts[r.status] = r.n;
    res.json({ rows, counts });
  });

  // ── COD to collect ───────────────────────────────────────────────────────
  app.get('/api/cod-to-collect', perm('dispatch'), async (_req, res) => {
    const rows = await db.all(`SELECT s.id, s.sale_no, s.sale_date, s.status, s.customer_name, s.customer_phone, c.location AS district,
        s.courier, s.tracking_no, ${BALANCE} AS due, d.day AS sent_day, ${BOOKS} AS books
      FROM sales s LEFT JOIN ${SENT} d ON d.sale_id = s.id LEFT JOIN customers c ON c.id = s.customer_id
      WHERE s.payment_method = 'COD' AND s.status IN ('Dispatched', 'Delivered') AND ${BALANCE} > 0
      ORDER BY COALESCE(d.day, s.sale_date), s.id LIMIT 1000`);
    const now = today();
    for (const r of rows) { r.days = Math.max(0, daysBetween(r.sent_day || r.sale_date, now)); r.late = r.days > COD_DAYS; }
    const methods = (await getLists(db)).payment_methods.filter(m => m !== 'COD');
    res.json({ rows, total: rows.reduce((a, r) => a + r.due, 0), late: rows.filter(r => r.late).length, cod_days: COD_DAYS, methods });
  });

  /** Mark ticked COD orders as received: each is paid in full (its balance), on one date, by one method. */
  app.post('/api/cod-to-collect/paid', perm('dispatch'), async (req, res) => {
    const b = req.body || {};
    if (!Array.isArray(b.ids) || !b.ids.length) throw bad('Tick at least one order');
    if (b.ids.length > 300) throw bad('Mark at most 300 orders at a time');
    const ids = [...new Set(b.ids.map(x => idParam(x)))];
    const method = oneOf(b.method, (await getLists(db)).payment_methods.filter(m => m !== 'COD'), { required: true, name: 'Received by' });
    const paidOn = date(b.paid_on, { name: 'Date received' }) || today();
    if (paidOn > today()) throw bad('The date cannot be in the future', { field: 'Date received' });
    const note = str(b.note, { name: 'Note', max: 300 }) || 'COD received';
    const { paymentStatus } = require('./sales');
    const done = []; const skipped = [];
    await db.tx(async t => {
      for (const id of ids) {
        const s = await t.get('SELECT * FROM sales WHERE id = ? FOR UPDATE', [id]);
        const due = s ? Math.max(s.total_amount - s.returned_amount - s.amount_received + s.refunded_amount, 0) : 0;
        if (!s || s.payment_method !== 'COD' || !['Dispatched', 'Delivered'].includes(s.status) || due <= 0) { skipped.push(s ? s.sale_no : `#${id}`); continue; }
        const received = s.amount_received + due;
        const ps = paymentStatus(s.total_amount - s.returned_amount, received - s.refunded_amount, s.payment_method);
        await t.run('UPDATE sales SET amount_received = ?, payment_status = ?, updated_at = now_iso() WHERE id = ?', [received, ps, id]);
        await t.run('INSERT INTO payments (sale_id, amount, method, paid_on, note, user_id) VALUES (?,?,?,?,?,?)', [id, due, method, paidOn, note, req.user.id]);
        await audit(t, req.user, 'sale', id, 'payment_recorded', { amount_received: s.amount_received, payment_status: s.payment_status }, { amount_received: received, payment_status: ps }, 'COD received');
        done.push({ id, sale_no: s.sale_no, amount: due });
      }
      if (!done.length) throw unprocessable('None of the ticked orders still has COD to collect. Reload the list.');
    });
    res.json({ done, skipped, total: done.reduce((a, x) => a + x.amount, 0) });
  });

  // ── The orders sent out on one day (behind a row of the Dispatch report) ──
  app.get('/api/dispatch-report/orders', perm(['dispatch', 'reports']), async (req, res) => {
    const day = date(req.query.date, { required: true, name: 'Date' });
    const rows = await db.all(`SELECT s.id, s.sale_no, s.sale_date, s.status, s.channel, s.platform, s.customer_name, s.customer_phone, c.location AS district,
        s.courier, s.tracking_no, s.payment_method, ${BALANCE} AS due, ${BOOKS} AS books
      FROM sales s JOIN ${SENT} d ON d.sale_id = s.id LEFT JOIN customers c ON c.id = s.customer_id
      WHERE d.day = ? AND s.status <> 'Cancelled' ORDER BY s.id`, [day]);
    res.json({ date: day, rows });
  });
};
module.exports.COD_DAYS = COD_DAYS;
module.exports.SENT = SENT;
