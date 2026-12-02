'use strict';
// Monthly targets and bonus (3 Dec 2026). Area 'targets' in Roles & access: Admin and Manager (Edit) see everyone's race and
// give awards; Report Viewer (View) reads the results table; only the Admin sets targets and the bonus plan. Each person
// sees their own race on the Dashboard (GET /api/targets/me). Under Demo time all of it works on the practice copy.
const ExcelJS = require('exceljs');
const { audit } = require('../audit');
const { bad, notFound, forbidden, str, idParam, thisMonth } = require('../util');
const T = require('../targets');

module.exports = (app, { db, perm, requireAdmin }) => {
  const wideOnly = (req, _res, next) => (['admin', 'manager'].includes(req.user.role) ? next() : next(forbidden()));
  const monthOf = q => { const m = String(q || thisMonth()); if (!T.MONTH.test(m)) throw bad('Choose a month'); return m; };

  // The person's own race (anyone signed in; null without a target this month).
  app.get('/api/targets/me', async (req, res) => { res.set('Cache-Control', 'no-store'); res.json({ race: await T.myRace(db, req.user) }); });

  // The extra an order earned its sales person, straight after it is saved (only that person sees it).
  app.get('/api/targets/extra/:saleId', async (req, res) => {
    const x = await T.extraForSale(db, idParam(req.params.saleId));
    res.json({ extra: x && x.salesperson_id === req.user.id ? { label: x.label, amount: x.amount } : null });
  });

  // The bonus plan: everyone in the area reads it; the Admin changes it.
  app.get('/api/targets/plan', perm('targets'), async (_req, res) => res.json({ plan: await T.getPlan(db), extra_names: T.EXTRA_NAMES, awards: T.AWARDS }));
  app.put('/api/targets/plan', requireAdmin, async (req, res) => {
    const before = await T.getPlan(db); const next = T.cleanPlan(req.body || {});
    await db.tx(async t => { await T.savePlan(t, next); await audit(t, req.user, 'settings', null, 'bonus_plan_changed', before, next); });
    res.json({ plan: await T.getPlan(db) });
  });

  // Targets for a month: Tele-sales logins (and anyone who already has one), with their target if set.
  app.get('/api/targets', perm('targets'), wideOnly, async (req, res) => {
    const month = monthOf(req.query.month);
    const people = await db.all(`SELECT u.id, u.name, u.role, u.active, t.orders AS target, t.set_at, s.name AS set_by_name
      FROM users u LEFT JOIN targets t ON t.user_id = u.id AND t.month = ? LEFT JOIN users s ON s.id = t.set_by
      WHERE (u.role = 'telesales' AND u.active = 1) OR t.user_id IS NOT NULL ORDER BY u.name`, [month]);
    const plan = await T.getPlan(db);
    res.json({ month, month_name: T.monthName(month), can_change: month >= thisMonth(), before_start: month < plan.start_month, default_target: plan.default_target, people });
  });
  // Set (or clear, with orders null) one person's target for a month. Only the Admin, and only until the month ends.
  app.put('/api/targets/:userId/:month', requireAdmin, async (req, res) => {
    const userId = idParam(req.params.userId); const month = monthOf(req.params.month);
    if (month < thisMonth()) throw bad('That month is over: its targets can no longer change');
    const u = await db.get('SELECT id, name, role FROM users WHERE id = ?', [userId]);
    if (!u) throw notFound('Person');
    const raw = (req.body || {}).orders;
    const orders = raw === null || raw === '' || raw === undefined ? null : Number(raw);
    if (orders !== null && (!Number.isInteger(orders) || orders < 1 || orders > 5000)) throw bad('Target: a whole number of orders from 1 to 5000', { field: 'Target' });
    if (orders !== null && u.role !== 'telesales') throw bad('Targets are for Tele-sales logins');
    const before = await db.get('SELECT orders FROM targets WHERE user_id = ? AND month = ?', [userId, month]);
    await db.tx(async t => {
      if (orders === null) await t.run('DELETE FROM targets WHERE user_id = ? AND month = ?', [userId, month]);
      else await t.run(`INSERT INTO targets (user_id, month, orders, set_by) VALUES (?,?,?,?)
        ON CONFLICT (user_id, month) DO UPDATE SET orders = EXCLUDED.orders, set_by = EXCLUDED.set_by, set_at = now_iso()`, [userId, month, orders, req.user.id]);
      await audit(t, req.user, 'target', userId, orders === null ? 'target_removed' : 'target_set', { month, orders: before ? before.orders : null }, { month, orders });
    });
    res.json({ ok: true, user_id: userId, month, orders });
  });

  // Everyone's race (Admin and Manager), with award suggestions for this month.
  app.get('/api/targets/board', perm('targets'), wideOnly, async (req, res) => {
    const month = monthOf(req.query.month);
    const b = await T.board(db, month);
    const sug = await T.suggestions(db, month, { pre: b });
    const prev = T.prevMonth(month);
    const prevSug = month === thisMonth() ? await T.suggestions(db, prev) : [];
    res.json({ ...b, rows: b.rows.map(({ _orders, ...r }) => r), suggestions: [...sug.map(s => ({ ...s, month })), ...prevSug.map(s => ({ ...s, month: prev }))],
      given: await db.all(`SELECT a.id, a.user_id, u.name, a.month, a.kind, a.title, a.note, a.at, b.name AS by_name FROM awards a JOIN users u ON u.id = a.user_id JOIN users b ON b.id = a.by_user
        WHERE a.month IN (?, ?) AND a.status = 'given' ORDER BY a.at DESC`, [month, prev]) });
  });

  // Give an award (a suggestion or a hand-picked one), or pass a suggestion over ("Not this time").
  const award = status => async (req, res) => {
    const b = req.body || {};
    const userId = idParam(b.user_id); const month = monthOf(b.month);
    const kind = str(b.kind, { name: 'Award', max: 60, required: true });
    const base = T.AWARDS[kind.split(':')[0]];
    if (!base) throw bad('Choose an award');
    if (!(await db.get('SELECT 1 FROM targets WHERE user_id = ? AND month = ?', [userId, month]))) throw bad('Awards are for people with a target that month');
    const note = str(b.note, { name: 'Note', max: 300 }) || null;
    await db.tx(async t => {
      const r = await t.get(`INSERT INTO awards (user_id, month, kind, title, note, status, by_user) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT (user_id, month, kind) DO NOTHING RETURNING id`, [userId, month, kind, base.title, note, status, req.user.id]);
      if (!r) throw bad(status === 'given' ? 'This award has already been given' : 'This suggestion has already been answered');
      await audit(t, req.user, 'award', r.id, status === 'given' ? 'award_given' : 'award_passed', null, { user_id: userId, month, kind, title: base.title, note });
    });
    res.status(201).json({ ok: true });
  };
  app.post('/api/targets/awards', perm('targets'), wideOnly, award('given'));
  app.post('/api/targets/awards/skip', perm('targets'), wideOnly, award('skipped'));

  // The month's results (Admin, Manager, Report Viewer), and as an Excel file.
  const results = async month => {
    const b = await T.board(db, month);
    return { month, month_name: b.month_name, final: b.final, final_on: `${T.nextMonth(month)}-0${b.plan.final_day}`,
      rows: b.rows.map(r => ({ user_id: r.user_id, name: r.name, target: r.target, orders: r.orders, pct: r.pct, step: r.step ? r.step.orders : null,
        bonus: r.bonus, extras: r.extras_amount, extras_count: r.extras_count, waiting: r.hold ? r.bonus + r.extras_amount : 0, why: r.hold ? r.hold.why : null,
        to_pay: r.hold ? 0 : r.bonus + r.extras_amount })) };
  };
  app.get('/api/targets/results', perm('targets'), async (req, res) => res.json(await results(monthOf(req.query.month))));
  app.get('/api/targets/results.xlsx', perm('targets'), async (req, res) => {
    const r = await results(monthOf(req.query.month));
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet(r.month_name);
    ws.columns = [{ header: 'Person', key: 'name', width: 24 }, { header: 'Target', key: 'target', width: 10 }, { header: 'Paid orders', key: 'orders', width: 12 },
      { header: '% of target', key: 'pct', width: 12 }, { header: 'Step reached', key: 'step', width: 13 }, { header: 'Bonus ₹', key: 'bonus', width: 11 },
      { header: 'Big-order extras ₹', key: 'extras', width: 18 }, { header: 'To pay with salary ₹', key: 'to_pay', width: 20 }, { header: 'Waiting ₹', key: 'waiting', width: 11 }, { header: 'Why waiting', key: 'why', width: 44 }];
    ws.getRow(1).font = { bold: true };
    r.rows.forEach(x => ws.addRow(x));
    ws.addRow({}); ws.addRow({ name: r.final ? 'Final.' : `Not final yet: COD orders can still be paid until ${r.final_on}.` });
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename="bonus-${r.month}.xlsx"`);
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  });
};
