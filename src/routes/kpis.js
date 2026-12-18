'use strict';
// Business KPIs for the Dashboard (12 Dec 2026): the numbers an owner reads each week.
//   Growth      net revenue, orders, new customers, average order value — each against the period just before
//   Revenue     net revenue by day, week or month, the previous period alongside, and this month's run-rate forecast
//   Profit/cash gross margin and contribution per order (estimates from the Profit page's costs), collected %, late COD
//   Customers   repeat buyers, their share of revenue, multi-series orders, value per customer
//   Operations  order to dispatch, returned (RTO), cancelled, stock cover
//   Sales team  calls to orders, revenue per sales person and target pace, channel mix, discount given off MRP
// Net revenue = order totals less what came back. Cancelled orders never count (except in the cancelled rate).
const { bad, isValidDate, oneOf, idParam, today } = require('../util');
const { getCostRules } = require('../settings');
const { unitCost, modeOf } = require('./profit');
const { SENT, COD_DAYS } = require('./dispatch-work');
const T = require('../targets');

const PERIOD = {
  day: 's.sale_date',
  week: `to_char(date_trunc('week', s.sale_date::date), 'YYYY-MM-DD')`,
  month: 'substr(s.sale_date, 1, 7)',
};
const NET = 's.total_amount - s.returned_amount';
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const change = (now, before) => (before ? Math.round(((now - before) / before) * 1000) / 10 : null);
const daysInMonth = m => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();

module.exports = (app, { db, perm }) => {
  app.get('/api/dashboard/kpis', perm('reports'), async (req, res) => {
    const q = req.query; const day = today();
    const extra = []; const fp = {};
    if (q.channel) { extra.push('s.channel = @channel'); fp.channel = oneOf(q.channel, ['Tele-sales', 'Online', 'Onsite'], { name: 'Channel' }); }
    if (q.salesperson) { extra.push('s.salesperson_id = @sp'); fp.sp = idParam(q.salesperson); }
    if (q.book_id) { extra.push('EXISTS (SELECT 1 FROM sale_items x WHERE x.sale_id = s.id AND x.book_id = @book)'); fp.book = idParam(q.book_id); }
    const filtered = extra.length > 0;
    for (const k of ['date_from', 'date_to']) if (q[k] && !isValidDate(q[k])) throw bad('Choose valid dates');
    const first = (await db.get(`SELECT MIN(sale_date) AS d FROM sales WHERE status <> 'Cancelled'`)).d || day;
    const from = q.date_from || first; const to = q.date_to && q.date_to < day ? q.date_to : day;
    if (from > to) throw bad('The From date is after the To date');
    const len = daysBetween(from, to) + 1;
    const compare = !!q.date_from; // "All time" has nothing before it to compare with
    // The period before: whole months compare with the same months just before (and month-to-date with the same days of last
    // month), so 1–12 Dec is set against 1–12 Nov; any other range against the same number of days just before it.
    let pFrom = addDays(from, -len), pTo = addDays(from, -1);
    if (from.endsWith('-01')) {
      const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
      const back = m => { let [y, mo] = m.split('-').map(Number); mo -= months; while (mo < 1) { mo += 12; y--; } return `${y}-${String(mo).padStart(2, '0')}`; };
      const pm = back(to.slice(0, 7)); const last = to === `${to.slice(0, 7)}-${daysInMonth(to.slice(0, 7))}`;
      pFrom = `${back(from.slice(0, 7))}-01`;
      pTo = `${pm}-${String(last ? daysInMonth(pm) : Math.min(Number(to.slice(8)), daysInMonth(pm))).padStart(2, '0')}`;
    }
    const group = len <= 45 ? 'day' : len <= 190 ? 'week' : 'month';
    const where = (a, b, live = true) => ({ sql: `WHERE ${live ? "s.status <> 'Cancelled' AND " : ''}s.sale_date BETWEEN @from AND @to${extra.length ? ' AND ' + extra.join(' AND ') : ''}`, p: { ...fp, from: a, to: b } });

    // ── Growth ──
    const growth = async (a, b) => {
      const w = where(a, b);
      const t = await db.get(`SELECT COUNT(*)::int AS orders, COALESCE(SUM(${NET}),0)::float AS net, COALESCE(SUM(s.total_amount),0)::float AS gross,
          COALESCE(SUM(s.amount_received - s.refunded_amount),0)::float AS received,
          COUNT(DISTINCT s.customer_id)::int AS buyers
        FROM sales s ${w.sql}`, w.p);
      const c = await db.get(`SELECT COUNT(*) FILTER (WHERE f.first_date >= @from)::int AS new_customers,
          COALESCE(SUM(x.net) FILTER (WHERE f.first_date < @from),0)::float AS repeat_net, COALESCE(SUM(x.net),0)::float AS linked_net
        FROM (SELECT s.customer_id, SUM(${NET}) AS net FROM sales s ${w.sql} AND s.customer_id IS NOT NULL GROUP BY 1) x
        JOIN (SELECT customer_id, MIN(sale_date) AS first_date FROM sales WHERE status <> 'Cancelled' AND customer_id IS NOT NULL GROUP BY 1) f ON f.customer_id = x.customer_id`, w.p);
      return { ...t, ...c, aov: t.orders ? Math.round(t.net / t.orders) : 0, repeat_buyers: t.buyers - c.new_customers };
    };
    const now = await growth(from, to);
    const before = compare ? await growth(pFrom, pTo) : null;

    // ── Revenue chart: this period and the one before, bucket by bucket ──
    const seriesOf = async (a, b) => { const w = where(a, b); return db.all(`SELECT ${PERIOD[group]} AS period, COALESCE(SUM(${NET}),0)::float AS net, COUNT(*)::int AS orders FROM sales s ${w.sql} GROUP BY 1 ORDER BY 1`, w.p); };
    const buckets = []; // every day / week / month in the period, so gaps show as 0
    if (group === 'day') for (let d = from; d <= to; d = addDays(d, 1)) buckets.push(d);
    else if (group === 'week') { const wd = (new Date(from + 'T00:00:00Z').getUTCDay() + 6) % 7; for (let d = addDays(from, -wd); d <= to; d = addDays(d, 7)) buckets.push(d); }
    else for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = T.nextMonth(m)) buckets.push(m);
    const cur = new Map((await seriesOf(from, to)).map(r => [r.period, r]));
    let prev = [];
    if (compare) {
      const pb = [];
      if (group === 'day') for (let d = pFrom; d <= pTo; d = addDays(d, 1)) pb.push(d);
      else if (group === 'week') { const wd = (new Date(pFrom + 'T00:00:00Z').getUTCDay() + 6) % 7; for (let d = addDays(pFrom, -wd); d <= pTo; d = addDays(d, 7)) pb.push(d); }
      else for (let m = pFrom.slice(0, 7); m <= pTo.slice(0, 7); m = T.nextMonth(m)) pb.push(m);
      const pm = new Map((await seriesOf(pFrom, pTo)).map(r => [r.period, r]));
      prev = pb.map(k => (pm.get(k) || { net: 0 }).net);
    }
    const series = buckets.map((k, i) => ({ period: k, net: (cur.get(k) || { net: 0 }).net, orders: (cur.get(k) || { orders: 0 }).orders, prev: compare ? (prev[i] ?? null) : null }));

    // ── This month's run-rate (only when the period is this month, unfiltered) ──
    let forecast = null;
    const month = day.slice(0, 7);
    if (!filtered && from === `${month}-01` && to === day) {
      const elapsed = Number(day.slice(8)); const total = daysInMonth(month);
      const board = await T.board(db, month, { day }).catch(() => ({ rows: [] }));
      const target = board.rows.reduce((a, r) => a + (r.target || 0), 0); const done = board.rows.reduce((a, r) => a + (r.orders || 0), 0);
      forecast = { net: Math.round((now.net / elapsed) * total), orders: Math.round((now.orders / elapsed) * total), day: elapsed, days: total,
        target_orders: target || null, target_done: done, target_forecast: target ? Math.round((done / elapsed) * total) : null };
    }

    // ── Profit and cash (estimates from the Profit page's costs; books without costs are left out of the margin) ──
    const rules = await getCostRules(db);
    const w = where(from, to);
    const lines = await db.all(`SELECT i.qty, i.line_total::float AS amount, s.channel, s.platform, s.id AS sale_id, s.returned_amount, s.total_amount,
        (c.book_id IS NOT NULL) AS has_costs, c.printing, c.packing, c.postal, c.misc, c.ad_cost, c.amazon_fee, c.royalty_pct, c.commission_pct,
        b.no_stock, COALESCE(NULLIF(b.mrp, 0), b.price)::float AS mrp, b.kind, b.discount_group
      FROM sale_items i JOIN sales s ON s.id = i.sale_id JOIN books b ON b.id = i.book_id LEFT JOIN book_costs c ON c.book_id = i.book_id ${w.sql}`, w.p);
    const byCh = {}; let costedRev = 0, costedCost = 0, itemRev = 0, mrpTotal = 0, soldTotal = 0;
    const chKey = (c, p) => (c === 'Online' ? (p === 'Website' ? 'Website' : p || 'Online') : c === 'Tele-sales' ? 'WhatsApp / phone' : c);
    for (const l of lines) {
      const k = chKey(l.channel, l.platform); byCh[k] = byCh[k] || { revenue: 0, costed: 0, cost: 0, orders: new Set() };
      byCh[k].revenue += l.amount; byCh[k].orders.add(l.sale_id); itemRev += l.amount;
      if (!l.no_stock) { mrpTotal += l.qty * l.mrp; soldTotal += l.amount; }
      if (l.has_costs) {
        const c = {}; for (const f of ['printing', 'packing', 'postal', 'misc', 'ad_cost', 'amazon_fee', 'royalty_pct', 'commission_pct']) c[f] = Number(l[f] || 0);
        const cost = unitCost(c, l.qty ? l.amount / l.qty : 0, modeOf(l.channel, l.platform), rules) * l.qty;
        costedRev += l.amount; costedCost += cost; byCh[k].costed += l.amount; byCh[k].cost += cost;
      }
    }
    const margin = costedRev ? (costedRev - costedCost) / costedRev : null;
    const channels = Object.entries(byCh).map(([name, v]) => ({
      name, revenue: Math.round(v.revenue), share: pct(v.revenue, itemRev), orders: v.orders.size,
      margin: v.costed ? Math.round(((v.costed - v.cost) / v.costed) * 1000) / 10 : null,
      contribution_per_order: v.costed && v.orders.size ? Math.round(((v.revenue / v.orders.size) * (v.costed - v.cost)) / v.costed) : null,
    })).sort((a, b) => b.revenue - a.revenue);
    const cod = await db.get(`SELECT COUNT(*)::int AS n, COALESCE(SUM(GREATEST(${NET} - s.amount_received + s.refunded_amount, 0)),0)::float AS amount
      FROM sales s JOIN ${SENT} d ON d.sale_id = s.id WHERE s.payment_method = 'COD' AND s.status IN ('Dispatched','Delivered')
        AND GREATEST(${NET} - s.amount_received + s.refunded_amount, 0) > 0 AND d.day < ?`, [addDays(day, -COD_DAYS)]);

    // ── Customers ──
    const multi = await db.get(`SELECT COUNT(*) FILTER (WHERE x.big)::int AS big, COUNT(*)::int AS n FROM (
        SELECT s.id, (COALESCE(SUM(i.qty) FILTER (WHERE b.kind = 'Pack'), 0) >= 2 OR bool_or(b.discount_group IN ('KVS2', 'KVS3'))) AS big
        FROM sales s JOIN sale_items i ON i.sale_id = s.id JOIN books b ON b.id = i.book_id ${w.sql} GROUP BY s.id) x`, w.p);
    const life = await db.get(`SELECT COALESCE(SUM(${NET}),0)::float AS net, COUNT(DISTINCT s.customer_id)::int AS n FROM sales s WHERE s.status <> 'Cancelled' AND s.customer_id IS NOT NULL`);

    // ── Operations ──
    const all = where(from, to, false);
    const cancel = await db.get(`SELECT COUNT(*) FILTER (WHERE s.status = 'Cancelled')::int AS cancelled, COUNT(*)::int AS n FROM sales s ${all.sql}`, all.p);
    const rto = await db.get(`SELECT COUNT(*) FILTER (WHERE s.returned_amount > 0)::int AS back, COUNT(*)::int AS n FROM sales s ${w.sql}
      AND s.channel <> 'Onsite' AND s.status IN ('Dispatched', 'Delivered')`, w.p);
    const disp = await db.all(`SELECT (d.day::date - s.sale_date::date) AS days FROM sales s JOIN ${SENT} d ON d.sale_id = s.id ${w.sql} AND s.channel <> 'Onsite'`, w.p);
    const dd = disp.map(r => Math.max(0, Number(r.days))).sort((a, b) => a - b);
    const median = dd.length ? (dd.length % 2 ? dd[(dd.length - 1) / 2] : (dd[dd.length / 2 - 1] + dd[dd.length / 2]) / 2) : null;
    // Stock cover: what is free on the shelf against what went out a day over the last 30 days.
    const stock = await db.all(`SELECT b.id, b.name, (b.on_hand - b.reserved) AS free,
        COALESCE((SELECT SUM(-m.on_hand_delta) FROM stock_movements m WHERE m.book_id = b.id AND m.type IN ('Stock dispatched', 'Stock issued', 'Onsite sale')
          AND m.at >= ?), 0)::float AS out30
      FROM books b WHERE b.active = 1 AND b.kind = 'Book' AND NOT b.no_stock`, [addDays(day, -30)]);
    const moving = stock.filter(s => s.out30 > 0).map(s => ({ name: s.name, free: s.free, days: Math.round(s.free / (s.out30 / 30)) })).sort((a, b) => a.days - b.days);
    const totFree = moving.reduce((a, s) => a + s.free, 0), totRate = stock.reduce((a, s) => a + s.out30, 0) / 30;

    // ── Sales team ──
    const cw = { from, to, sp: fp.sp };
    const calls = await db.get(`SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE outcome = 'Sale' OR sale_id IS NOT NULL)::int AS sales FROM calls WHERE call_date BETWEEN @from AND @to${fp.sp ? ' AND salesperson_id = @sp' : ''}`, cw);
    const people = await db.all(`SELECT u.id, u.name, COALESCE(SUM(${NET}),0)::float AS net, COUNT(*)::int AS orders FROM sales s JOIN users u ON u.id = s.salesperson_id
      ${w.sql} AND u.role = 'telesales' GROUP BY u.id, u.name`, w.p);
    let pace = null;
    if (from.slice(0, 7) === month && to === day) {
      const board = await T.board(db, month, { day }).catch(() => ({ rows: [] }));
      const due = Number(day.slice(8)) / daysInMonth(month);
      const withTarget = board.rows.filter(r => r.target);
      if (withTarget.length) pace = { on_pace: withTarget.filter(r => r.orders >= r.target * due).length, people: withTarget.length };
    }

    res.json({
      from, to, previous: compare ? { from: pFrom, to: pTo } : null, group, filtered,
      growth: {
        net: Math.round(now.net), orders: now.orders, new_customers: now.new_customers, aov: now.aov,
        change: before ? { net: change(now.net, before.net), orders: change(now.orders, before.orders), new_customers: change(now.new_customers, before.new_customers), aov: change(now.aov, before.aov) } : null,
      },
      series, forecast,
      profit: {
        margin: margin === null ? null : Math.round(margin * 1000) / 10,
        contribution_per_order: margin === null || !now.orders ? null : Math.round((now.net / now.orders) * margin),
        costed_share: pct(costedRev, itemRev), channels,
        collected: pct(now.received, now.net), to_collect: Math.max(0, Math.round(now.net - now.received)),
        cod_late: cod.n, cod_late_amount: Math.round(cod.amount), cod_days: COD_DAYS,
      },
      customers: {
        buyers: now.buyers, repeat_buyers: now.repeat_buyers, repeat_rate: pct(now.repeat_buyers, now.buyers),
        repeat_revenue_share: pct(now.repeat_net, now.linked_net),
        repeat_revenue_change: before && before.linked_net ? Math.round((pct(now.repeat_net, now.linked_net) - pct(before.repeat_net, before.linked_net)) * 10) / 10 : null,
        multi_series: pct(multi.big, multi.n), value_per_customer: life.n ? Math.round(life.net / life.n) : null,
      },
      operations: {
        dispatch_median_days: median, dispatch_within_2: pct(dd.filter(x => x <= 2).length, dd.length), dispatched: dd.length,
        returned_rate: pct(rto.back, rto.n), returned: rto.back,
        cancelled_rate: pct(cancel.cancelled, cancel.n), cancelled: cancel.cancelled,
        stock_cover_days: totRate ? Math.round(totFree / totRate) : null, lowest: moving[0] || null,
      },
      team: {
        calls: calls.n, call_sales: calls.sales, call_conversion: pct(calls.sales, calls.n),
        per_person: people.length ? Math.round(people.reduce((a, p) => a + p.net, 0) / people.length) : null, people: people.length, pace,
        discount: mrpTotal ? Math.round((1 - soldTotal / mrpTotal) * 1000) / 10 : null,
      },
    });
  });
};
