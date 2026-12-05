'use strict';
// Feature use: counts of what each role opens and uses, how long it takes, and where screens seem to confuse people.
// Stored per day × role × phone/desktop, never per person. The app (public/js/usage.js) sends batches of counts.
// Ported from the Online school (3 Dec 2026) with Books' pages, forms and roles.
const { today } = require('./util');
const { AREAS } = require('./access');
const addDays = (day, n) => { const d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const ROLE_LABEL = { admin: 'Admin', manager: 'Manager', telesales: 'Tele-sales', online: 'Online', onsite: 'Onsite', dispatch: 'Dispatch', viewer: 'Report Viewer' };
const KINDS = ['page', 'load', 'task_done', 'task_left', 'task_wait', 'field_error', 'error', 'rage', 'dead', 'click', 'seen', 'bounce', 'search'];

/** Pages: key → [label, access area]. null area = every signed-in person; 'admin' = Admin only. */
const FEATURES = {
  dashboard: ['Dashboard', 'dashboard'], sales: ['Sales', 'sales'], customers: ['Customers', 'customers'], customer: ['Customer page', 'customers'],
  followups: ['Follow-up lists', 'customers'], prices: ['Prices & links', 'prices'], webimport: ['Online uploads', 'webimport'],
  delivery: ['Delivery check', 'delivery'], packing: ['To pack', 'dispatch'], cod: ['COD to collect', 'dispatch'], dispatch: ['Dispatch report', 'dispatch'], calls: ['Calls', 'calls'], callreport: ['Tele-sales report', 'calls'],
  insights: ['Insights', 'insights'], targets: ['Targets & bonus', 'targets'], books: ['Book Master', 'books'], inventory: ['Stock movements', 'stock'],
  stockcount: ['Stock count', 'stockcount'], profit: ['Costs & profit', 'profit'], usage: ['Feature use', 'usage'], settings: ['Settings', 'admin'], account: ['My account', null],
};
/** Timed forms: form id → label. */
const TASKS = {
  's-form': 'Record a sale', 'pay-form': 'Record a payment', 'r-form': 'Record a return', 'rf-form': 'Refund', 'call-form': 'Log a call',
  'dc-form': 'Delivery check result', 'sc-line': 'Stock count entry', 'rv-form': 'Add a review', 'wi-form': 'Website order upload',
  'c-form': 'Edit customer', 'fl-form': 'Save as a follow-up list', 'aw-form': 'Give an award', 'cod-form': 'Mark COD received', 'az-form': 'Amazon upload',
};
// Plural, for sentences ("Managers spend…").
const ROLE_MANY = { admin: 'The Admin', manager: 'Managers', telesales: 'Tele-sales', online: 'The Online team', onsite: 'The Onsite team', dispatch: 'Dispatch', viewer: 'Report Viewers' };
const STAFF_ROLES = ['admin', 'manager', 'telesales', 'online', 'onsite', 'dispatch', 'viewer'];
const NAME_RE = /^[a-z0-9:_-]{1,40}$/;

const featureLabel = k => (FEATURES[k] ? FEATURES[k][0] : k);
const taskLabel = k => TASKS[k] || k;
function dur(s) {
  s = Math.round(s || 0);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${s % 60 ? ' ' + String(s % 60).padStart(2, '0') + 's' : ''}`;
  return `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`;
}
const pct = x => `${Math.round(x * 100)}%`;
const num = (v, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : 0; };

/** Validates a batch from the app and adds it to today's counts. Returns how many rows changed. */
async function ingest(db, role, body) {
  if (!ROLE_LABEL[role]) return 0;
  const device = body && body.device === 'phone' ? 'phone' : 'desktop';
  const list = Array.isArray(body && body.events) ? body.events.slice(0, 300) : [];
  const rows = new Map();
  for (const e of list) {
    if (!e || !KINDS.includes(e.k) || typeof e.name !== 'string' || !NAME_RE.test(e.name)) continue;
    const detail = typeof e.detail === 'string' ? e.detail.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) : '';
    const key = `${e.k}|${e.name}|${detail}`;
    const r = rows.get(key) || { kind: e.k, name: e.name, detail, n: 0, secs: 0, extra: 0 };
    r.n += Math.round(num(e.n, 1000)); r.secs += num(e.secs, 36000); r.extra += Math.round(num(e.extra, 1000));
    rows.set(key, r);
  }
  if (!rows.size) return 0;
  const day = today(); const vals = []; const args = [];
  for (const r of rows.values()) { vals.push('(?, ?, ?, ?, ?, ?, ?, ?, ?)'); args.push(day, role, device, r.kind, r.name, r.detail, r.n, r.secs, r.extra); }
  await db.run(`INSERT INTO feature_use (day, role, device, kind, name, detail, n, secs, extra) VALUES ${vals.join(', ')}
    ON CONFLICT (day, role, device, kind, name, detail) DO UPDATE SET n = feature_use.n + EXCLUDED.n,
      secs = feature_use.secs + EXCLUDED.secs, extra = feature_use.extra + EXCLUDED.extra`, args);
  return rows.size;
}

/** Which roles can open a page (for "–" in the heatmap). */
async function canOpen(access) {
  const perms = {};
  for (const r of STAFF_ROLES) perms[r] = await access.permsFor(r);
  const areas = new Set(AREAS.map(a => a.key));
  return (role, feature) => {
    const f = FEATURES[feature]; if (!f) return true;
    const area = f[1];
    if (area === 'admin') return role === 'admin';
    if (area === null) return true;
    if (!areas.has(area)) return true;
    const p = perms[role] || {};
    return (p[area] || 'none') !== 'none';
  };
}

function sum(rows, pred) {
  const o = { n: 0, secs: 0, extra: 0 };
  for (const r of rows) if (pred(r)) { o.n += r.n; o.secs += Number(r.secs); o.extra += r.extra; }
  return o;
}
function groupBy(rows, keyFn) {
  const m = new Map();
  for (const r of rows) { const k = keyFn(r); const o = m.get(k) || { n: 0, secs: 0, extra: 0, rows: [] }; o.n += r.n; o.secs += Number(r.secs); o.extra += r.extra; o.rows.push(r); m.set(k, o); }
  return m;
}
const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

async function report(db, access, days) {
  const to = today(); const from = addDays(to, -(days - 1));
  const pFrom = addDays(from, -days); const pTo = addDays(from, -1);
  await db.run('DELETE FROM feature_use WHERE day < ?', [addDays(to, -400)]); // keep about 13 months
  const all = (await db.all('SELECT * FROM feature_use WHERE day >= ? ORDER BY day', [addDays(to, -Math.max(days * 2, 91) + 1)]))
    .map(r => ({ ...r, n: Number(r.n), secs: Number(r.secs), extra: Number(r.extra) }));
  const cur = all.filter(r => r.day >= from && r.day <= to);
  const prev = all.filter(r => r.day >= pFrom && r.day <= pTo);
  const can = await canOpen(access);
  const pages = cur.filter(r => r.kind === 'page');

  // Heatmap: every known page, plus any other page that has visits.
  const usedRoles = new Set(pages.map(r => r.role));
  const roles = STAFF_ROLES.filter(r => r === 'admin' || usedRoles.has(r) || Object.keys(FEATURES).some(k => FEATURES[k][1] && FEATURES[k][1] !== 'admin' && can(r, k)));
  const keys = [...new Set([...Object.keys(FEATURES), ...pages.map(r => r.name)])];
  const features = keys.map(k => {
    const by = {};
    for (const role of roles) by[role] = can(role, k) || usedRoles.has(role) && pages.some(r => r.role === role && r.name === k) ? sum(pages, r => r.role === role && r.name === k) : null;
    const t = sum(pages, r => r.name === k);
    return { key: k, label: featureLabel(k), by_role: by, n: t.n, secs: t.secs,
      phone: sum(pages, r => r.name === k && r.device === 'phone'), desktop: sum(pages, r => r.name === k && r.device === 'desktop') };
  }).filter(f => roles.some(r => f.by_role[r]));
  const ranked = [...features].filter(f => f.n).sort((a, b) => b.n - a.n);
  const top = ranked.slice(0, 4).map(f => ({ key: f.key, label: f.label, n: f.n, avg: f.n ? f.secs / f.n : 0 }));
  const totalSecs = pages.reduce((s, r) => s + r.secs, 0);

  // Forms.
  const taskKeys = [...new Set(cur.filter(r => r.kind === 'task_done' || r.kind === 'task_left').map(r => r.name))];
  const tasks = taskKeys.map(k => {
    const done = sum(cur, r => r.kind === 'task_done' && r.name === k); const left = sum(cur, r => r.kind === 'task_left' && r.name === k);
    const ph = sum(cur, r => r.kind === 'task_done' && r.name === k && r.device === 'phone'); const dk = sum(cur, r => r.kind === 'task_done' && r.name === k && r.device === 'desktop');
    return { key: k, label: taskLabel(k), done: done.n, avg: done.n ? done.secs / done.n : null, phone_n: ph.n, phone_avg: ph.n ? ph.secs / ph.n : null,
      desktop_n: dk.n, desktop_avg: dk.n ? dk.secs / dk.n : null, left: left.n, left_pct: done.n + left.n ? left.n / (done.n + left.n) : 0 };
  }).sort((a, b) => b.done - a.done || b.left - a.left);

  // Trend: active hours per week for the last 13 weeks (Monday start), and the busiest weekday in the period.
  const weekStart = d => { const wd = (new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7; return addDays(d, -wd); };
  const last = weekStart(to); const weekly = [];
  for (let i = 12; i >= 0; i--) {
    const ws = addDays(last, -7 * i);
    weekly.push({ week: ws, hours: all.filter(r => r.kind === 'page' && weekStart(r.day) === ws).reduce((s, r) => s + r.secs, 0) / 3600 });
  }
  const byWd = [0, 0, 0, 0, 0, 0, 0];
  for (const r of pages) byWd[new Date(r.day + 'T00:00:00Z').getUTCDay()] += r.secs;
  const busiest = totalSecs ? WEEKDAY[byWd.indexOf(Math.max(...byWd))] : null;

  const suggestions = await suggest(db, { cur, prev, days, features, tasks, can, roles });
  return { days, from, to, has_data: cur.length > 0, roles: roles.map(r => ({ key: r, label: ROLE_LABEL[r] })), features, top,
    total_secs: totalSecs, tasks, weekly, busiest_day: busiest, suggestions };
}

/** Plain rules that point at where to look. value: the number the rule is about, used by "Mark as handled". */
async function suggest(db, { cur, prev, days, features, tasks, can, roles }) {
  const out = { usage: [], forms: [], clicks: [], nav: [], speed: [] };
  const add = (group, tone, key, title, text, value) => out[group].push({ key, tone, title, text, value: Math.round(value * 1000) / 1000 });
  const pages = cur.filter(r => r.kind === 'page');
  const whoMost = rows => { const g = groupBy(rows, r => r.role); let best = null; for (const [k, v] of g) if (!best || v.n > best[1].n) best = [k, v]; return best && rows.length && best[1].n / rows.reduce((s, r) => s + r.n, 0) >= 0.7 ? best[0] : null; };

  // Usage: where each role spends its time; pages nobody opens; big changes on the period before.
  for (const role of roles) {
    const mine = pages.filter(r => r.role === role); const total = mine.reduce((s, r) => s + r.secs, 0);
    if (total < 1800) continue;
    const [k, v] = [...groupBy(mine, r => r.name)].sort((a, b) => b[1].secs - a[1].secs)[0];
    if (v.secs / total >= 0.5) add('usage', 'warn', `share:${role}:${k}`, `${ROLE_MANY[role]} ${role === 'admin' ? 'spends' : 'spend'} ${pct(v.secs / total)} of their time on ${featureLabel(k)}`,
      `${dur(v.n ? v.secs / v.n : 0)} per visit. Worth asking what takes the time there.`, v.secs / total);
  }
  const visits = pages.reduce((s, r) => s + r.n, 0);
  if (days >= 30 && visits >= 50) {
    const unused = features.filter(f => !f.n && Object.values(f.by_role).some(Boolean) && FEATURES[f.key]).map(f => f.label);
    if (unused.length) add('usage', 'info', `notused:${days}`, `Not opened in ${days} days: ${unused.slice(0, 5).join(', ')}${unused.length > 5 ? ` and ${unused.length - 5} more` : ''}`,
      'Candidates to simplify, hide or explain in training.', unused.length);
  }
  if (prev.some(r => r.kind === 'page')) {
    const before = groupBy(prev.filter(r => r.kind === 'page'), r => r.name);
    for (const f of features) {
      const b = before.get(f.key)?.n || 0;
      if (Math.max(b, f.n) < 20 || !b) continue;
      const ch = (f.n - b) / b;
      if (Math.abs(ch) >= 0.4) add('usage', ch > 0 ? 'ok' : 'info', `change:${f.key}`, `${f.label} ${ch > 0 ? 'up' : 'down'} ${pct(Math.abs(ch))} on the ${days} days before`,
        `${b} → ${f.n} visits.`, ch);
    }
  }

  // Forms and errors.
  for (const t of tasks) {
    const opens = t.done + t.left;
    if (opens >= 5 && t.left_pct >= 0.2) add('forms', 'bad', `left:${t.key}`, `${t.label} is left unsaved ${pct(t.left_pct)} of the time`,
      `${t.left} of ${opens} opened${t.avg ? ` · takes ${dur(t.avg)} when saved` : ''}. Ask the people who use it what stops them.`, t.left_pct);
    if (t.left >= 5) {
      const stops = [...groupBy(cur.filter(r => r.kind === 'task_left' && r.name === t.key), r => r.detail)].sort((a, b) => b[1].n - a[1].n);
      const [field, v] = stops[0];
      const share = v.n / t.left;
      if (share >= 0.3) add('forms', 'bad', `stop:${t.key}:${field}`, field === '(nothing filled)'
        ? `${pct(share)} of unsaved ${t.label} forms are closed before anything is filled in` : `${pct(share)} of unsaved ${t.label} forms stop at “${field}”`,
      field === '(nothing filled)' ? 'Try: check people open the right form; a clearer button name may help.' : 'Try: make it optional, explain it, or move it to a later step.', share);
    }
  }
  for (const [k, v] of groupBy(cur.filter(r => r.kind === 'field_error'), r => `${r.name}|${r.detail}`)) {
    if (v.n < 10) continue;
    const [task, field] = k.split('|');
    add('forms', 'warn', `ferr:${task}:${field}`, `“${field}” was rejected ${v.n} times on ${taskLabel(task)}`, 'Try: show an example or the expected format under the box.', v.n);
  }
  const ERR = { 0: 'could not reach the server', 403: 'not allowed', 404: 'not found', 409: 'conflict', 423: 'locked', 500: 'server error' };
  for (const [k, v] of groupBy(cur.filter(r => r.kind === 'error'), r => `${r.name}|${r.detail}`)) {
    if (v.n < 5) continue;
    const [page, code] = k.split('|');
    add('forms', 'bad', `err:${page}:${code}`, `${featureLabel(page)}: ${v.n} errors (${ERR[code] || code})`, 'Try: show the problem before Save so people can fix it first.', v.n);
  }
  for (const [k, v] of groupBy(cur.filter(r => r.kind === 'task_wait'), r => r.name)) {
    if (v.n >= 5 && v.secs / v.n >= 30) add('forms', 'warn', `wait:${k}`, `${taskLabel(k)}: ${dur(v.secs / v.n)} before the first input`, 'Try: a clearer first step or a short line on what is needed.', v.secs / v.n);
  }

  // Clicks.
  const where = (k, sep = '|') => { const i = k.indexOf(sep); return [k.slice(0, i), k.slice(i + 1)]; };
  for (const [k, v] of groupBy(cur.filter(r => r.kind === 'rage'), r => `${r.name}|${r.detail}`)) {
    if (v.n < 5) continue;
    const [page, el] = where(k);
    add('clicks', 'warn', `rage:${page}:${el}`, `Frustrated clicks on “${el}” (${featureLabel(page)})`, `Clicked 3+ times within a second, ${v.n} times. Try: if it isn't a button, make it one; if it is, show that it's working.`, v.n);
  }
  for (const [k, v] of groupBy(cur.filter(r => r.kind === 'dead'), r => `${r.name}|${r.detail}`)) {
    if (v.n < 10) continue;
    const [page, el] = where(k);
    add('clicks', 'info', `dead:${page}:${el}`, `“${el}” on ${featureLabel(page)} is clicked ${v.n} times but isn't a link`, 'Try: link it to what people expect to open.', v.n);
  }
  const clicked = new Set(cur.filter(r => r.kind === 'click').map(r => `${r.name}|${r.detail}`));
  const unusedBtns = [...groupBy(cur.filter(r => r.kind === 'seen'), r => `${r.name}|${r.detail}`)].filter(([k, v]) => v.n >= 30 && !clicked.has(k)).sort((a, b) => b[1].n - a[1].n).slice(0, 5);
  for (const [k, v] of unusedBtns) {
    const [page, el] = where(k);
    add('clicks', 'info', `unused:${page}:${el}`, `“${el}” on ${featureLabel(page)} not used in ${days} days`, `Shown ${v.n} times. Try: hide it or move it into a menu.`, v.n);
  }

  // Navigation and search.
  for (const [k, v] of groupBy(cur.filter(r => r.kind === 'bounce'), r => `${r.name}|${r.detail}`)) {
    if (v.n < 20) continue;
    const [a, b] = where(k); const who = whoMost(v.rows);
    add('nav', 'warn', `bounce:${a}:${b}`, `${who ? ROLE_MANY[who] : 'People'} ${who === 'admin' ? 'goes' : 'go'} ${featureLabel(a)} → ${featureLabel(b)} → ${featureLabel(a)} ${v.n} times`, `Back within 30 seconds. Try: show what they need from ${featureLabel(b)} on ${featureLabel(a)}, or add a direct link.`, v.n);
  }
  for (const [k, v] of groupBy(cur.filter(r => r.kind === 'search'), r => r.name)) {
    if (v.n >= 10 && v.extra / v.n >= 0.25) add('nav', 'warn', `search:${k}`, `${pct(v.extra / v.n)} of searches on ${featureLabel(k)} find nothing`, `${v.extra} of ${v.n} searches. Try: also search by phone number, order number or customer ID.`, v.extra / v.n);
  }

  // Phone and speed.
  for (const t of tasks) {
    if (t.phone_n >= 5 && t.desktop_n >= 5 && t.phone_avg >= 1.5 * t.desktop_avg) {
      const x = t.phone_avg / t.desktop_avg;
      add('speed', 'bad', `phone:${t.key}`, `${t.label} takes ${x >= 1.95 ? Math.round(x) + '×' : pct(x - 1) + ''} longer on phones (${dur(t.phone_avg)} vs ${dur(t.desktop_avg)})`, 'Try: shorter steps or fewer fields on a phone screen.', x);
    }
  }
  for (const [k, v] of groupBy(cur.filter(r => r.kind === 'load'), r => `${r.name}|${r.device}`)) {
    if (v.n < 10 || v.secs / v.n < 3) continue;
    const [page, dev] = where(k);
    const other = sum(cur, r => r.kind === 'load' && r.name === page && r.device !== dev);
    add('speed', 'warn', `slow:${page}:${dev}`, `${featureLabel(page)} takes ${(v.secs / v.n).toFixed(1)}s to open on ${dev === 'phone' ? 'phones' : 'computers'}`,
      `${other.n ? `${(other.secs / other.n).toFixed(1)}s on ${dev === 'phone' ? 'computers' : 'phones'}. ` : ''}Try: load less at first.`, v.secs / v.n);
  }

  // "Mark as handled": hidden while the number stays within 25% of what it was.
  const handled = new Map((await db.all('SELECT key, value FROM feature_use_handled')).map(r => [r.key, Number(r.value)]));
  const order = { bad: 0, warn: 1, info: 2, ok: 3 };
  for (const g of Object.keys(out)) {
    for (const s of out[g]) { const h = handled.get(s.key); s.handled = h !== undefined && Math.abs(s.value - h) <= Math.max(Math.abs(h), 1e-9) * 0.25; }
    out[g].sort((a, b) => a.handled - b.handled || order[a.tone] - order[b.tone]);
    out[g] = out[g].slice(0, 8);
  }
  return out;
}

module.exports = { ingest, report, FEATURES, TASKS, KINDS, ROLE_LABEL, dur };
