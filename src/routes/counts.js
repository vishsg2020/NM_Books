'use strict';
// Counts next to menu items (2 Dec 2026): what is waiting for this person, for their role and records.
// GET /api/menu-counts → { calls, delivery, customers, sales, stockcount, webimport, packing, cod }, each only where the person
// can act on it; an item with nothing waiting is left out. Worked out from the records each time a page opens.
const { today, thisMonth } = require('../util');
const addDays = (day, n) => { const d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const { isWide } = require('../access');

const CONFIRMERS = ['admin', 'manager']; // stock counts and refunds

module.exports = (app, { db, access }) => {
  app.get('/api/menu-counts', async (req, res) => {
    const u = req.user;
    const p = await access.permsFor(u.role);
    const can = (area, lvl = 'view') => (lvl === 'edit' ? p[area] === 'edit' : ['view', 'edit'].includes(p[area]));
    const out = {};
    const put = (k, n) => { n = Number(n) || 0; if (n > 0) out[k] = n; };
    const day = today();
    // Calls: follow-ups due today or overdue — the person's own; Admin and Manager see everyone's.
    if (can('calls', 'edit')) {
      const own = !isWide(u.role);
      put('calls', (await db.get(`SELECT COUNT(*) AS n FROM calls WHERE followup_date IS NOT NULL AND followup_done_by IS NULL AND followup_done_sale IS NULL AND followup_date <= ? ${own ? 'AND salesperson_id = ?' : ''}`,
        own ? [day, u.id] : [day])).n);
    }
    // Delivery check: orders to call today.
    if (can('delivery', 'edit')) put('delivery', (await require('./delivery').overview(db)).counts.call);
    // Customers: website reviews waiting for approval (Admin and Manager).
    if (CONFIRMERS.includes(u.role) && can('customers', 'edit')) put('customers', (await db.get(`SELECT COUNT(*) AS n FROM website_reviews WHERE status = 'waiting'`)).n);
    // Sales: refunds to confirm (Admin and Manager).
    if (CONFIRMERS.includes(u.role) && can('sales', 'edit')) put('sales', (await db.get(`SELECT COUNT(*) AS n FROM sale_returns WHERE refund_status = 'Waiting'`)).n);
    // Stock count: due this month, books still to count (or sent back), or a count waiting to be checked.
    if (can('stockcount', 'edit')) {
      const open = await db.get(`SELECT id, status FROM stock_counts WHERE status IN ('Counting', 'Checking')`);
      if (open && open.status === 'Checking') { if (CONFIRMERS.includes(u.role)) put('stockcount', 1); }
      else if (open) put('stockcount', (await db.get('SELECT COUNT(*) AS n FROM stock_count_lines WHERE count_id = ? AND good IS NULL', [open.id])).n);
      else if (!(await db.get(`SELECT 1 FROM stock_counts WHERE status = 'Saved' AND substr(started_at, 1, 7) = ?`, [thisMonth()]))) put('stockcount', 1);
    }
    // To pack: orders waiting to be packed and sent. COD to collect: COD orders sent more than 4 days ago and still unpaid.
    if (can('dispatch', 'edit')) {
      put('packing', (await db.get(`SELECT COUNT(*) AS n FROM sales WHERE status IN ('Confirmed', 'Packing', 'Ready to Dispatch') AND channel <> 'Onsite' AND import_ref IS NULL`)).n);
      put('cod', (await db.get(`SELECT COUNT(*) AS n FROM sales s
        JOIN ${require('./dispatch-work').SENT} d ON d.sale_id = s.id
        WHERE s.payment_method = 'COD' AND s.status IN ('Dispatched', 'Delivered') AND GREATEST(s.total_amount - s.returned_amount - s.amount_received + s.refunded_amount, 0) > 0
          AND d.day < ?`, [addDays(day, -require('./dispatch-work').COD_DAYS)])).n);
    }
    // Website orders: the monthly upload is due.
    if (can('webimport', 'edit')) { const I = require('./imports'); put('webimport', ((await I.uploadStatus(db)).due ? 1 : 0) + ((await I.amazonStatus(db)).due ? 1 : 0)); } // website monthly, Amazon weekly
    res.set('Cache-Control', 'no-store');
    res.json(out);
  });
};
