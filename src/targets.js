'use strict';
// Monthly targets and bonus (3 Dec 2026): the race track.
//
// What counts: a person's own orders placed in the month that are fully paid, not cancelled, with nothing returned or
// refunded. Always worked out from the sale records, never stored as a total, so a COD order paid a few days later
// counts in the month it was placed. A month is final on the 5th of the next month (COD is paid within 4 days).
// Bonus: the amount of the highest step reached (steps do not add up). Big-order extras: one per order, the highest that
// fits its books (sets are opened into their books). The bonus waits while the person has money owed on an order older
// than the plan's overdue days. The app pays nobody: bonuses are paid with salary.
const { read, write } = require('./settings');
const { today, weekdayOf, bad } = require('./util');

const DEFAULT_PLAN = {
  start_month: '2026-12',
  default_target: 350,
  steps: [[150, 750], [250, 2000], [350, 4000], [420, 6000], [500, 9000]],
  extras: { two_series: 20, kvs_all: 40, nm_kvs: 50, library: 75 },
  overdue_days: 30,
  final_day: 5,
};
const EXTRA_NAMES = {
  library: 'Complete library',
  kvs_all: 'Kuttivayana 1, 2 & 3',
  nm_kvs: 'Nalla Malayalam + Kuttivayana',
  two_series: 'Two Kuttivayana series',
};
const BADGES = [50, 75, 100, 120];
// Awards. Automatic ones are suggested to the Admin and Managers; the last two are given by hand.
const AWARDS = {
  reached_120: { title: 'Reached 120%', icon: '🚀' },
  streak: { title: 'Longest streak', icon: '🔥' },
  biggest_order: { title: 'Biggest order of the week', icon: '💰' },
  fastest_50: { title: 'Fastest to 50%', icon: '⚡' },
  finish_line: { title: 'Finish line: 100% before the 25th', icon: '🏁' },
  bullseye: { title: 'Bullseye: 100–105%', icon: '🎯' },
  biggest_jump: { title: 'Biggest jump', icon: '📈' },
  zero_mistakes: { title: 'Zero mistakes', icon: '✅', manual: true },
  neat_packer: { title: 'Neat packer', icon: '🎁', manual: true },
};

const addDays = (day, n) => { const d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const MONTH = /^\d{4}-\d{2}$/;
const nextMonth = m => { let [y, mo] = m.split('-').map(Number); mo++; if (mo > 12) { mo = 1; y++; } return `${y}-${String(mo).padStart(2, '0')}`; };
const prevMonth = m => { let [y, mo] = m.split('-').map(Number); mo--; if (mo < 1) { mo = 12; y--; } return `${y}-${String(mo).padStart(2, '0')}`; };
const monthName = m => new Date(m + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayText = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const daysIn = m => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();

async function getPlan(db) {
  const s = (await read(db, 'bonus_plan')) || {};
  return {
    start_month: MONTH.test(s.start_month || '') ? s.start_month : DEFAULT_PLAN.start_month,
    default_target: Number.isInteger(s.default_target) && s.default_target > 0 ? s.default_target : DEFAULT_PLAN.default_target,
    steps: Array.isArray(s.steps) && s.steps.length ? s.steps : DEFAULT_PLAN.steps,
    extras: { ...DEFAULT_PLAN.extras, ...(s.extras || {}) },
    overdue_days: Number.isInteger(s.overdue_days) ? s.overdue_days : DEFAULT_PLAN.overdue_days,
    final_day: DEFAULT_PLAN.final_day,
  };
}

/** Checks a plan sent from the Targets page (Admin). */
function cleanPlan(b) {
  const int = (v, name, min, max) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name}: a whole number from ${min} to ${max}`); return n; };
  if (!MONTH.test(String(b.start_month || ''))) throw bad('Start month: choose a month');
  const steps = (Array.isArray(b.steps) ? b.steps : []).map(s => [int(s[0], 'Orders for a step', 1, 5000), int(s[1], 'Bonus for a step', 0, 1000000)]).sort((a, c) => a[0] - c[0]);
  if (!steps.length) throw bad('Add at least one bonus step');
  if (new Set(steps.map(s => s[0])).size !== steps.length) throw bad('Two steps have the same number of orders');
  const extras = {};
  for (const k of Object.keys(EXTRA_NAMES)) extras[k] = int((b.extras || {})[k] ?? 0, EXTRA_NAMES[k], 0, 10000);
  return { start_month: b.start_month, default_target: int(b.default_target, 'Default target', 1, 5000), steps, extras, overdue_days: int(b.overdue_days, 'Days before an unpaid order holds the bonus', 1, 365) };
}
const savePlan = (db, plan) => write(db, 'bonus_plan', plan);

/** Which books make up each Kuttivayana series and Nalla Malayalam (from the Book Master's categories). */
async function bookGroups(db) {
  const rows = await db.all(`SELECT id, category FROM books WHERE kind = 'Book' AND active = 1 AND (category LIKE 'Kuttivayana Series %' OR category = 'Nalla Malayalam')`);
  const groups = {};
  for (const r of rows) (groups[r.category] = groups[r.category] || []).push(r.id);
  return groups;
}

/** The big-order extra an order earns, from the books in it (a set counts as its books). */
function extraFor(bookIds, groups, plan) {
  const have = new Set(bookIds);
  const full = ids => ids.length > 0 && ids.every(id => have.has(id));
  const series = Object.keys(groups).filter(c => c.startsWith('Kuttivayana Series') && full(groups[c])).length;
  const allSeries = Object.keys(groups).filter(c => c.startsWith('Kuttivayana Series')).length;
  const nm = !!groups['Nalla Malayalam'] && full(groups['Nalla Malayalam']);
  let kind = null;
  if (nm && allSeries >= 3 && series === allSeries) kind = 'library';
  else if (allSeries >= 3 && series === allSeries) kind = 'kvs_all';
  else if (nm && series >= 1) kind = 'nm_kvs';
  else if (series >= 2) kind = 'two_series';
  return kind && plan.extras[kind] > 0 ? { kind, label: EXTRA_NAMES[kind], amount: plan.extras[kind] } : null;
}

const COUNTED = `s.status <> 'Cancelled' AND s.returned_amount = 0 AND s.refunded_amount = 0 AND s.total_amount > 0 AND s.amount_received >= s.total_amount`;

/** Paid orders of one or more people in a period, each with its extra. */
async function countedOrders(db, userIds, from, to, plan, groups) {
  if (!userIds.length) return [];
  const orders = await db.all(`SELECT s.id, s.sale_no, s.sale_date, s.salesperson_id, s.total_amount, s.customer_name FROM sales s
    WHERE s.salesperson_id = ANY(?::int[]) AND s.sale_date >= ? AND s.sale_date <= ? AND ${COUNTED} ORDER BY s.sale_date, s.id`, [userIds, from, to]);
  if (!orders.length) return orders;
  const items = await db.all(`SELECT i.sale_id, COALESCE(p.book_id, i.book_id) AS book_id FROM sale_items i
    JOIN books b ON b.id = i.book_id LEFT JOIN pack_items p ON p.pack_id = i.book_id AND b.kind = 'Pack' WHERE i.sale_id = ANY(?::int[])`, [orders.map(o => o.id)]);
  const bySale = new Map();
  for (const it of items) { if (!bySale.has(it.sale_id)) bySale.set(it.sale_id, []); bySale.get(it.sale_id).push(it.book_id); }
  for (const o of orders) o.extra = extraFor(bySale.get(o.id) || [], groups, plan);
  return orders;
}

function stepFor(n, steps) {
  let reached = null, next = null;
  for (const [orders, amount] of steps) { if (n >= orders) reached = { orders, amount }; else if (!next) next = { orders, amount }; }
  return { reached, next };
}

/** Working days in a row (Sundays skipped) with at least one paid order, up to today; today counts once it has one. */
function streakOf(days, day) {
  const set = new Set(days);
  let n = 0, d = day;
  if (!set.has(d)) d = addDays(d, -1);
  for (let i = 0; i < 400; i++, d = addDays(d, -1)) {
    if (weekdayOf(d) === 0) continue;
    if (!set.has(d)) break;
    n++;
  }
  return n;
}

/** Money owed on this person's orders older than the plan's overdue days: holds the bonus. */
async function holdFor(db, userId, plan, day) {
  const r = await db.get(`SELECT COUNT(*) AS n, COALESCE(SUM(GREATEST(s.total_amount - s.returned_amount - s.amount_received + s.refunded_amount, 0)), 0) AS owed
    FROM sales s WHERE s.salesperson_id = ? AND s.status <> 'Cancelled' AND s.sale_date < ?
      AND GREATEST(s.total_amount - s.returned_amount - s.amount_received + s.refunded_amount, 0) > 0`, [userId, addDays(day, -plan.overdue_days)]);
  const n = Number(r.n);
  return n ? { orders: n, owed: Number(r.owed), why: `₹${Number(r.owed).toLocaleString('en-IN')} owed on ${n} order${n === 1 ? '' : 's'} older than ${plan.overdue_days} days` } : null;
}

/** One person's month: orders, step, bonus, extras, badges, and the day each badge was reached. */
function monthFigures(orders, target, plan) {
  const n = orders.length;
  const { reached, next } = stepFor(n, plan.steps);
  const pct = target ? Math.round((n / target) * 1000) / 10 : 0;
  const reachedOn = p => { const k = Math.ceil((target * p) / 100); return k >= 1 && n >= k ? orders[k - 1].sale_date : null; };
  const extras = orders.filter(o => o.extra);
  return {
    orders: n, target, pct,
    step: reached, next_step: next, bonus: reached ? reached.amount : 0,
    to_next: next ? next.orders - n : 0,
    extras_amount: extras.reduce((t, o) => t + o.extra.amount, 0), extras_count: extras.length,
    badges: BADGES.map(p => ({ pct: p, on: reachedOn(p) })).filter(b => b.on),
  };
}

const isFinal = (month, plan, day = today()) => day >= `${nextMonth(month)}-${String(plan.final_day).padStart(2, '0')}`;

/** Everyone with a target in a month, with their figures (the board, the results table and the award suggestions). */
async function board(db, month, { day = today() } = {}) {
  const plan = await getPlan(db);
  const groups = await bookGroups(db);
  const people = await db.all(`SELECT t.user_id, t.orders AS target, u.name, u.active FROM targets t JOIN users u ON u.id = t.user_id WHERE t.month = ? ORDER BY u.name`, [month]);
  const end = month === day.slice(0, 7) ? day : `${month}-${String(daysIn(month)).padStart(2, '0')}`;
  const orders = await countedOrders(db, people.map(p => p.user_id), `${month}-01`, end, plan, groups);
  const rows = [];
  for (const p of people) {
    const mine = orders.filter(o => o.salesperson_id === p.user_id);
    const f = monthFigures(mine, p.target, plan);
    const hold = await holdFor(db, p.user_id, plan, day);
    rows.push({ user_id: p.user_id, name: p.name, ...f, hold, biggest: mine.reduce((b, o) => (!b || o.total_amount > b.total_amount ? o : b), null), _orders: mine });
  }
  return { plan, month, month_name: monthName(month), final: isFinal(month, plan, day), today: day, rows };
}

/** Award suggestions for a month: automatic ones not yet given or passed over. */
async function suggestions(db, month, { day = today(), pre = null } = {}) {
  const b = pre || await board(db, month, { day });
  const done = new Set((await db.all('SELECT user_id, kind FROM awards WHERE month = ?', [month])).map(a => `${a.user_id}|${a.kind}`));
  const out = [];
  const add = (row, kind, title, why, key = kind) => { if (!done.has(`${row.user_id}|${key}`)) out.push({ user_id: row.user_id, name: row.name, kind: key, title, icon: AWARDS[kind].icon, why }); };
  const rows = b.rows;
  for (const r of rows) {
    if (r.pct >= 120) add(r, 'reached_120', AWARDS.reached_120.title, `${r.orders} paid orders, ${r.pct}% of ${r.target}`);
    const hit = r.badges.find(x => x.pct === 100);
    if (hit && hit.on < `${month}-25`) add(r, 'finish_line', AWARDS.finish_line.title, `100% reached on ${dayText(hit.on)}`);
  }
  // Fastest to 50%: the first to get there.
  const half = rows.map(r => ({ r, on: (r.badges.find(x => x.pct === 50) || {}).on })).filter(x => x.on).sort((a, c) => a.on.localeCompare(c.on));
  if (half.length) add(half[0].r, 'fastest_50', AWARDS.fastest_50.title, `50% reached first, on ${dayText(half[0].on)}`);
  // Longest streak (at least 5 working days).
  const allDays = await Promise.all(rows.map(async r => ({ r, n: streakOf((await db.all(`SELECT DISTINCT s.sale_date AS d FROM sales s WHERE s.salesperson_id = ? AND s.sale_date >= ? AND ${COUNTED}`, [r.user_id, addDays(day, -120)])).map(x => x.d), day) })));
  const top = allDays.sort((a, c) => c.n - a.n)[0];
  if (top && top.n >= 5) add(top.r, 'streak', AWARDS.streak.title, `${top.n} working days in a row with a paid order`);
  // Biggest order of the week (the last 7 days), once per week.
  if (month === day.slice(0, 7)) {
    const from = addDays(day, -6);
    let best = null;
    for (const r of rows) for (const o of r._orders) if (o.sale_date >= from && (!best || o.total_amount > best.o.total_amount)) best = { r, o };
    if (best) add(best.r, 'biggest_order', AWARDS.biggest_order.title, `${best.o.sale_no}: ₹${Number(best.o.total_amount).toLocaleString('en-IN')}`, `biggest_order:${from}`);
  }
  // Month end (shown from the 1st of the next month): Bullseye and Biggest jump.
  if (day.slice(0, 7) > month) {
    for (const r of rows) if (r.pct >= 100 && r.pct <= 105) add(r, 'bullseye', AWARDS.bullseye.title, `${r.pct}% of target`);
    const before = await board(db, prevMonth(month), { day });
    const jumps = rows.map(r => { const p = before.rows.find(x => x.user_id === r.user_id); return { r, up: p ? r.orders - p.orders : null }; }).filter(x => x.up && x.up > 0).sort((a, c) => c.up - a.up);
    if (jumps.length) add(jumps[0].r, 'biggest_jump', AWARDS.biggest_jump.title, `${jumps[0].up} more paid orders than last month`);
  }
  return out;
}

/** The signed-in person's own race for the Dashboard, or null when they have no target this month. */
async function myRace(db, user, { day = today() } = {}) {
  const plan = await getPlan(db);
  const month = day.slice(0, 7);
  if (month < plan.start_month) return null;
  const t = await db.get('SELECT orders FROM targets WHERE user_id = ? AND month = ?', [user.id, month]);
  if (!t) return null;
  const groups = await bookGroups(db);
  const orders = await countedOrders(db, [user.id], `${month}-01`, day, plan, groups);
  const f = monthFigures(orders, t.orders, plan);
  const days = (await db.all(`SELECT DISTINCT s.sale_date AS d FROM sales s WHERE s.salesperson_id = ? AND s.sale_date >= ? AND s.sale_date <= ? AND ${COUNTED}`, [user.id, addDays(day, -120), day])).map(x => x.d);
  const hold = await holdFor(db, user.id, plan, day);
  const left = daysIn(month) - Number(day.slice(8, 10));
  // The trophy shelf: badges of past months with a target, and awards given.
  const shelf = [];
  for (let m = prevMonth(month), i = 0; m >= plan.start_month && i < 12; m = prevMonth(m), i++) {
    const pt = await db.get('SELECT orders FROM targets WHERE user_id = ? AND month = ?', [user.id, m]);
    if (!pt) continue;
    const po = await countedOrders(db, [user.id], `${m}-01`, `${m}-${String(daysIn(m)).padStart(2, '0')}`, plan, groups);
    const pf = monthFigures(po, pt.orders, plan);
    if (pf.badges.length) shelf.push({ month: m, month_name: monthName(m), badges: pf.badges.map(b => b.pct), pct: pf.pct });
  }
  const awards = (await db.all(`SELECT a.month, a.kind, a.title, a.note, a.at, u.name AS by_name FROM awards a JOIN users u ON u.id = a.by_user
    WHERE a.user_id = ? AND a.status = 'given' ORDER BY a.at DESC LIMIT 24`, [user.id])).map(a => ({ ...a, icon: (AWARDS[a.kind.split(':')[0]] || {}).icon || '🏆' }));
  const lastExtra = [...orders].reverse().find(o => o.extra) || null;
  const pace = left > 0 && f.orders < t.orders ? Math.ceil((t.orders - f.orders) / Math.max(1, workingDaysLeft(day, month))) : 0;
  return {
    month, month_name: monthName(month), days_left: left, ...f, steps: plan.steps,
    streak: streakOf(days, day), hold, pace_per_day: pace,
    earnings: { bonus: hold ? 0 : f.bonus, bonus_waiting: hold ? f.bonus : 0, extras: f.extras_amount, next: f.next_step ? { amount: f.next_step.amount - (f.step ? f.step.amount : 0), orders: f.next_step.orders, to_go: f.to_next } : null },
    last_extra: lastExtra ? { sale_no: lastExtra.sale_no, sale_date: lastExtra.sale_date, ...lastExtra.extra } : null,
    shelf, awards,
  };
}
function workingDaysLeft(day, month) {
  let n = 0;
  for (let d = day; d.slice(0, 7) === month; d = addDays(d, 1)) if (weekdayOf(d) !== 0) n++;
  return n;
}

/** The extra an order earns its sales person, if it counts for them now (shown straight after a sale). */
async function extraForSale(db, saleId) {
  const plan = await getPlan(db);
  const s = await db.get(`SELECT s.id, s.salesperson_id, s.sale_date FROM sales s WHERE s.id = ? AND ${COUNTED}`, [saleId]);
  if (!s || s.sale_date.slice(0, 7) < plan.start_month) return null;
  if (!(await db.get('SELECT 1 FROM targets WHERE user_id = ? AND month = ?', [s.salesperson_id, s.sale_date.slice(0, 7)]))) return null;
  const [o] = await countedOrders(db, [s.salesperson_id], s.sale_date, s.sale_date, plan, await bookGroups(db)).then(r => r.filter(x => x.id === s.id));
  return o && o.extra ? { salesperson_id: s.salesperson_id, ...o.extra } : null;
}

module.exports = { DEFAULT_PLAN, EXTRA_NAMES, AWARDS, BADGES, getPlan, cleanPlan, savePlan, board, suggestions, myRace, extraForSale, extraFor, monthName, nextMonth, prevMonth, isFinal, MONTH };
