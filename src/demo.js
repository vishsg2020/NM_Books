'use strict';
// Demo time (Settings → General → Demo time). While the Admin has it on, the whole app works on a practice copy kept
// in its own Postgres schema, "demo", in the same database; nothing anyone does reaches the real data.
//
// How the switch works: every query of a request made during Demo time runs in a transaction that begins with
// `SET LOCAL search_path TO demo` — only that schema, so a table missing there is an error, never the real table.
// This works through Supabase's transaction pooler and on the single-session local database alike.
// Signing in, the user list, access rules, a person's own password and the Demo time controls always use the real
// data; Users and Roles & access cannot be changed while Demo time is on.
//
// The practice copy: the Book Master, its prices and the settings are copied from the real data the first time, with
// made-up customers, orders, calls and feedback. It carries on from one demo to the next; Reset puts the sample back.
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const { applyMigrations } = require('./migrate');
const { today, addMinutes, normPhone, HttpError } = require('./util');
const { toPg } = require('./db');

const SCHEMA = 'demo';
const MARKER = 'demo_marker';       // a settings row that exists only in the practice copy
const STATE_KEY = 'demo_time';      // in the real settings: { on, started_at, started_by, ... }
const als = new AsyncLocalStorage();

// ---------- A db object for the practice schema ----------
function normalize(result) {
  const numeric = (result.fields || []).filter(f => f.dataTypeID === 20 || f.dataTypeID === 1700).map(f => f.name);
  for (const row of result.rows) for (const k of numeric) if (row[k] !== null && row[k] !== undefined) row[k] = Number(row[k]);
  return result.rows;
}
const wrapClient = client => {
  const exec = (sql, params) => client.query(toPg(sql, params));
  return {
    all: async (sql, params) => normalize(await exec(sql, params)),
    get: async (sql, params) => normalize(await exec(sql, params))[0],
    run: async (sql, params) => { const r = await exec(sql, params); return { rowCount: r.rowCount, rows: normalize(r) }; },
  };
};
/** Same shape as createDb(pool) (all/get/run/tx), but every call runs inside the practice schema. */
function createDemoDb(pool) {
  const inDemo = async fn => {
    const client = await pool.connect();
    try {
      await client.query(`BEGIN; SET LOCAL search_path TO ${SCHEMA}`);
      const out = await fn(wrapClient(client));
      await client.query('COMMIT');
      return out;
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch { /* connection may be gone */ }
      throw e;
    } finally {
      client.release();
    }
  };
  return {
    all: (sql, params) => inDemo(t => t.all(sql, params)),
    get: (sql, params) => inDemo(t => t.get(sql, params)),
    run: (sql, params) => inDemo(t => t.run(sql, params)),
    tx: inDemo,
    pool,
    practice: true,
  };
}

/** The db the routes use: the practice copy inside a Demo time request, the real data otherwise. */
function switchableDb(live, demo) {
  const cur = () => als.getStore() || live;
  return {
    all: (sql, params) => cur().all(sql, params),
    get: (sql, params) => cur().get(sql, params),
    run: (sql, params) => cur().run(sql, params),
    tx: fn => cur().tx(fn),
    get pool() { return cur().pool; },
    get practice() { return cur() === demo; },
    live, demo,
  };
}

// ---------- State (kept in the real settings) ----------
async function getState(live) {
  const row = await live.get('SELECT value FROM settings WHERE key = ?', [STATE_KEY]);
  let v = {}; try { v = row ? JSON.parse(row.value) : {}; } catch { v = {}; }
  return { on: !!v.on, started_at: v.started_at || null, started_by: v.started_by || null, started_by_name: v.started_by_name || null, last: v.last || null, seeded_at: v.seeded_at || null };
}
async function setState(live, next) {
  await live.run(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, now_iso())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now_iso()`, [STATE_KEY, JSON.stringify(next)]);
}

// Requests that always use the real data, even during Demo time.
const ALWAYS_REAL = /^\/api\/(login|logout|sso$|me(\/|$)|users(\/|$)|access(\/|$)|demo(\/|$)|theme$|health$)/;
// Real data that cannot change during Demo time.
const LOCKED = /^\/api\/(users|access)(\/|$)/;

/**
 * Express middleware, after sign-in is checked: decides which data this request uses. Every response says which,
 * in the X-Demo-Time header, so the pages notice at once when Demo time starts or stops.
 */
function middleware(live, demo) {
  return async (req, res, next) => {
    const st = await getState(live);
    res.set('X-Demo-Time', st.on ? 'on' : 'off');
    req.demo = st.on ? st : null;
    if (!st.on || !req.path.startsWith('/api/')) return next();
    if (LOCKED.test(req.path) && req.method !== 'GET' && !/\/sign-out-everywhere$/.test(req.path)) return next(new HttpError(423, 'Users and Roles & access cannot be changed during Demo time. Stop Demo time first.'));
    if (ALWAYS_REAL.test(req.path)) return next();
    // A customer's own feedback link (public): real links keep saving to the real data; a link made during a
    // demo opens the practice copy.
    const fb = req.path.match(/^\/api\/public\/feedback\/([^/]+)/);
    if (fb && (await live.get('SELECT 1 FROM feedback WHERE token = ?', [fb[1]]))) return next();
    als.run(demo, next);
  };
}

// ---------- Preparing the practice copy ----------
/** Builds or updates the practice schema, and checks it really is the practice copy before anything uses it. */
async function prepare(live, demo) {
  await applyMigrations(live.pool, undefined, () => {}, { schema: SCHEMA });
  await demo.tx(async t => {
    const s = await t.get('SELECT current_schema() AS s');
    if (!s || s.s !== SCHEMA) throw new HttpError(500, 'Demo time could not start: the practice copy is not set up correctly. Nothing was changed.');
    await t.run(`INSERT INTO settings (key, value) VALUES (?, '"practice"') ON CONFLICT (key) DO NOTHING`, [MARKER]);
  });
  // The marker must be in the practice copy and never in the real data.
  if (await live.get('SELECT 1 FROM settings WHERE key = ?', [MARKER])) throw new HttpError(500, 'Demo time could not start: the real data looks like the practice copy. Nothing was changed.');
  const m = await demo.get('SELECT value FROM settings WHERE key = ?', [MARKER]);
  if (!m) throw new HttpError(500, 'Demo time could not start: the practice copy is not set up correctly. Nothing was changed.');
}

/** Everyone's login (without passwords) and the access rules, from the real data, so people work as themselves. */
async function syncPeople(live, demo) {
  const users = await live.all('SELECT * FROM users ORDER BY id');
  const access = await live.all(`SELECT key, value FROM settings WHERE key IN ('role_access', 'role_scopes')`);
  await demo.tx(async t => {
    for (const u of users) {
      const cols = Object.keys(u).filter(k => k !== 'password_hash');
      await t.run(`INSERT INTO users (${cols.join(', ')}, password_hash) VALUES (${cols.map(() => '?').join(', ')}, '!practice')
        ON CONFLICT (id) DO UPDATE SET ${cols.filter(k => k !== 'id').map(k => `${k} = EXCLUDED.${k}`).join(', ')}`, cols.map(k => u[k]));
    }
    await t.run(`SELECT setval(pg_get_serial_sequence('users', 'id'), GREATEST((SELECT COALESCE(MAX(id), 1) FROM users), 1))`);
    await t.run(`DELETE FROM settings WHERE key IN ('role_access', 'role_scopes')`);
    for (const a of access) await t.run('INSERT INTO settings (key, value) VALUES (?, ?)', [a.key, a.value]);
  });
}

/** Copies rows of a table from the real data into the practice copy, keeping their ids. */
async function copyRows(t, table, rows, override = {}) {
  for (const r of rows) {
    const row = { ...r, ...override };
    const cols = Object.keys(row);
    await t.run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, cols.map(k => row[k]));
  }
  if (rows.length && 'id' in rows[0]) await t.run(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), (SELECT MAX(id) FROM ${table}))`);
}

/** Fills an empty practice copy: the real Book Master, prices and settings, and made-up customers, orders and calls. */
async function seed(live, demo, by) {
  const books = await live.all('SELECT * FROM books ORDER BY id');
  const tables = {};
  for (const tb of ['pack_items', 'book_prices', 'book_costs', 'coupons']) {
    const ok = await live.get(`SELECT to_regclass(?) AS r`, [`public.${tb}`]);
    tables[tb] = ok && ok.r ? await live.all(`SELECT * FROM ${tb}`) : [];
  }
  const settings = await live.all(`SELECT key, value FROM settings WHERE key NOT IN (?, ?)`, [STATE_KEY, MARKER]);
  await demo.tx(async t => {
    if ((await t.get('SELECT COUNT(*) AS n FROM sales')).n || (await t.get('SELECT COUNT(*) AS n FROM customers')).n) return; // already filled
    for (const s of settings) await t.run(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [s.key, s.value]);
    await copyRows(t, 'books', books, { on_hand: 0, reserved: 0 });
    for (const tb of ['pack_items', 'book_prices', 'book_costs', 'coupons']) await copyRows(t, tb, tables[tb]);
    let list = (await t.all(`SELECT * FROM books WHERE active = 1 AND sku <> 'OTHER' ORDER BY id`));
    if (!list.filter(b => b.kind === 'Book').length) {
      // No Book Master yet (a new installation): a few sample books.
      for (const [sku, name, price] of [['SAMPLE-1', 'Sample Book One', 250], ['SAMPLE-2', 'Sample Book Two', 250], ['SAMPLE-3', 'Sample Activity Book', 150]]) {
        await t.run(`INSERT INTO books (sku, name, category, price, mrp, kind) VALUES (?,?,'Sample',?,?, 'Book')`, [sku, name, price, price]);
      }
      list = await t.all(`SELECT * FROM books WHERE active = 1 AND sku <> 'OTHER' ORDER BY id`);
    }
    await sampleData(t, list, by);
  });
}

/** Made-up customers, orders, calls and feedback, dated around today, with stock that adds up. */
async function sampleData(t, list, by) {
  const day = n => addMinutes(`${today()}T00:00`, n * 1440).slice(0, 10);
  const at = (n, hm = '11:00') => `${day(n)}T${hm}`;
  const iso = (n, hm = '11:00') => new Date(`${day(n)}T${hm}:00+05:30`).toISOString();
  const people = await t.all(`SELECT id, role FROM users WHERE active = 1 ORDER BY id`);
  const pick = role => (people.find(p => p.role === role) || people.find(p => p.role === 'admin') || { id: by }).id;
  const tele = pick('telesales'); const onl = pick('online'); const ons = pick('onsite');
  const plain = list.filter(b => b.kind === 'Book');
  const pack = list.find(b => b.kind === 'Pack' && b.price > 0);
  const parts = {};
  for (const r of await t.all('SELECT pack_id, book_id, qty FROM pack_items')) (parts[r.pack_id] = parts[r.pack_id] || []).push(r);
  const bk = i => plain[i % plain.length];
  const price = b => b.price || b.mrp || 0;
  // Opening stock for every book.
  const stock = {};
  for (const b of plain) {
    const q = 60 + (b.id % 5) * 10;
    stock[b.id] = { on: q, res: 0 };
    await t.run(`INSERT INTO stock_movements (at, book_id, type, qty, on_hand_delta, reserved_delta, on_hand_after, reserved_after, note, user_id)
      VALUES (?, ?, 'Opening stock', ?, ?, 0, ?, 0, 'Practice stock', ?)`, [iso(-60, '09:00'), b.id, q, q, q, by]);
  }
  const move = async (bookId, type, qty, saleId, when, user) => {
    const s = stock[bookId]; if (!s) return;
    const d = { 'Stock reserved': [0, qty], 'Stock dispatched': [-qty, -qty], 'Onsite sale': [-qty, 0] }[type];
    s.on += d[0]; s.res += d[1];
    await t.run(`INSERT INTO stock_movements (at, book_id, type, qty, on_hand_delta, reserved_delta, on_hand_after, reserved_after, sale_id, user_id)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, [when, bookId, type, qty, d[0], d[1], s.on, s.res, saleId, user]);
  };
  // Customers.
  const C = [
    ['Anu Thomas', '90000 00101', 'Ernakulam', 'Kerala', '682001'], ['Rahul Menon', '90000 00102', 'Thrissur', 'Kerala', '680001'],
    ['Sreeja Nair', '90000 00103', 'Kozhikode', 'Kerala', '673001'], ['Jose Mathew', '90000 00104', 'Bengaluru', 'Karnataka', '560001'],
    ['Divya Ramesh', '90000 00105', 'Kannur', 'Kerala', '670001'], ['Fathima K', '90000 00106', 'Malappuram', 'Kerala', '676505'],
    ['Bindu Mohan', '90000 00107', 'Wayanad', 'Kerala', '673121'], ['Arjun Pillai', '90000 00108', 'Thiruvananthapuram', 'Kerala', '695001'],
    ["St. Mary's Sunday School", '90000 00109', 'Kottayam', 'Kerala', '686001', 'School'], ['Meera Krishnan', '90000 00110', 'Palakkad', 'Kerala', '678001', 'Individual', 'Lead'],
  ];
  const cust = [];
  for (const [name, phone, loc, state, pin, type = 'Individual', kind = 'Customer'] of C) {
    const { n } = await t.get(`SELECT nextval('customer_number_seq') AS n`);
    cust.push((await t.get(`INSERT INTO customers (code, name, phone, phone_norm, address, location, state, pin, type, kind, source, name_ok, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?, 'Sales', 1, ?) RETURNING id, name, phone, address`, ['C-' + String(n).padStart(5, '0'), name, phone, normPhone(phone), `Practice address, ${loc}`, loc, state, pin, type, kind, iso(-70)])));
  }
  // Orders: [customer, days ago, channel, items [[book, qty]], status, paid, method, extra]
  // Order lines; the same book twice becomes one line (a small Book Master can repeat).
  const items = (...xs) => { const m = new Map(); for (const [b, q] of xs.filter(([b]) => b)) m.set(b.id, [b, (m.get(b.id)?.[1] || 0) + q]); return [...m.values()]; };
  const O = [
    [0, -20, 'Tele-sales', items([pack || bk(0), 1]), 'Delivered', 'all', 'UPI', { dispatched: -18 }],
    [1, -9, 'Tele-sales', items([bk(0), 1], [bk(1), 1]), 'Dispatched', 'all', 'UPI', { dispatched: -6, courier: 'India Post', tracking_no: 'EK123456789IN' }],
    [2, -3, 'Tele-sales', items([bk(2), 2]), 'Confirmed', 0, 'COD', {}],
    [3, -5, 'Online', items([pack || bk(3), 2]), 'Delivered', 'all', 'UPI', { dispatched: -4, platform: 'Website', platform_order_id: 'WEB-PRACTICE-1' }],
    [4, -1, 'Tele-sales', items([bk(0), 1]), 'Packing', 100, 'UPI', {}],
    [8, -12, 'Onsite', items([bk(1), 10]), 'Completed', 'all', 'Cash', { location_type: 'Exhibition', location_name: 'Kochi Book Fair (practice)' }],
    [5, -15, 'Online', items([bk(3), 1]), 'Delivered', 'all', 'UPI', { dispatched: -14, platform: 'Amazon', platform_order_id: 'AMZ-PRACTICE-1' }],
    [6, -40, 'Tele-sales', items([bk(0), 1]), 'Delivered', 'all', 'UPI', { dispatched: -38 }],
    [7, 0, 'Tele-sales', items([bk(1), 1], pack ? [pack, 1] : [bk(2), 1]), 'Confirmed', 0, 'UPI', {}],
  ];
  const saleIds = [];
  for (const [ci, d, channel, its, status, paidSpec, method, x] of O) {
    const c = cust[ci]; const person = channel === 'Online' ? onl : channel === 'Onsite' ? ons : tele;
    const lines = its.map(([b, q]) => ({ b, q, unit: price(b), total: price(b) * q }));
    const total = lines.reduce((s, l) => s + l.total, 0);
    const paid = paidSpec === 'all' ? total : Math.min(Number(paidSpec) || 0, total);
    const pstatus = paid >= total && total > 0 ? 'Paid' : paid > 0 ? 'Partially Paid' : method === 'COD' ? 'COD' : 'Unpaid';
    const { n } = await t.get(`SELECT nextval('sale_number_seq') AS n`);
    const s = await t.get(`INSERT INTO sales (sale_no, sale_date, channel, salesperson_id, customer_id, customer_name, customer_phone, address, platform, platform_order_id,
        location_type, location_name, status, total_amount, amount_received, payment_method, payment_status, due_date, courier, tracking_no, remarks, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'Practice order', ?, ?, ?) RETURNING id`,
    ['S-' + String(n).padStart(6, '0'), day(d), channel, person, c.id, c.name, c.phone, channel === 'Onsite' ? null : c.address, x.platform || null, x.platform_order_id || null,
      x.location_type || null, x.location_name || null, status, total, paid, method, pstatus, x.due ? day(d + x.due) : null, x.courier || null, x.tracking_no || null, person, iso(d), iso(d)]);
    saleIds.push(s.id);
    for (const l of lines) {
      await t.run('INSERT INTO sale_items (sale_id, book_id, qty, unit_price, line_total) VALUES (?,?,?,?,?)', [s.id, l.b.id, l.q, l.unit, l.total]);
      const comps = l.b.kind === 'Pack' ? (parts[l.b.id] || []).map(p => [p.book_id, p.qty * l.q]) : [[l.b.id, l.q]];
      for (const [bid, q] of comps) {
        if (status === 'Completed') { await move(bid, 'Onsite sale', q, s.id, iso(d), person); continue; }
        await move(bid, 'Stock reserved', q, s.id, iso(d), person);
        if (x.dispatched !== undefined) await move(bid, 'Stock dispatched', q, s.id, iso(x.dispatched, '16:00'), by);
      }
    }
    if (paid > 0) await t.run('INSERT INTO payments (sale_id, amount, method, paid_on, note, user_id, created_at) VALUES (?,?,?,?,?,?,?)', [s.id, paid, method, day(d), 'Practice payment', person, iso(d)]);
  }
  for (const [id, s] of Object.entries(stock)) await t.run('UPDATE books SET on_hand = ?, reserved = ? WHERE id = ?', [s.on, s.res, Number(id)]);
  // Calls.
  for (const [ci, d, hm, status, outcome, remarks, fup, saleIdx] of [
    [9, -2, '10:30', 'Answered', 'Interested', 'Asked about the set for a 6-year-old. Call back after payday.', 2, null],
    [2, -3, '11:15', 'Answered', 'Sale', 'Ordered 2 books, pays on delivery.', null, 2],
    [6, -1, '15:40', 'Not Answered', null, null, 0, null],
    [7, 0, '10:05', 'Answered', 'Follow-up', 'Wants to see the bundle price on WhatsApp.', 0, null],
  ]) {
    const { n } = await t.get(`SELECT nextval('call_number_seq') AS n`);
    await t.run(`INSERT INTO calls (call_no, called_at, call_date, salesperson_id, customer_id, status, outcome, hot_lead, remarks, followup_at, followup_date, sale_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, ['CL-' + String(n).padStart(6, '0'), at(d, hm), day(d), tele, cust[ci].id, status, outcome, outcome === 'Interested' ? 1 : 0, remarks,
      fup === null ? null : `${day(fup)}T00:00`, fup === null ? null : day(fup), saleIdx === null ? null : saleIds[saleIdx]]);
  }
  // A follow-up list, and two feedback answers (one agreed for the website).
  const fl = await t.get(`INSERT INTO follow_up_lists (name, note, filters_json, created_by, created_at) VALUES ('Practice: ask for feedback', 'Made with the practice data', '{}', ?, ?) RETURNING id`, [by, iso(-2)]);
  for (const ci of [0, 3, 5, 6]) await t.run(`INSERT INTO follow_up_members (list_id, customer_id) VALUES (?, ?)`, [fl.id, cust[ci].id]);
  const fb = async (ci, stars, comment, extra) => (await t.get(`INSERT INTO feedback (token, customer_id, requested_by, requested_at, stars, liked_json, reasons_json, changes_json, child_age, comment, style, lang, website_answer, website_answer_at, submitted_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,'F','ml',?,?,?,?) RETURNING id`, [crypto.randomBytes(18).toString('base64url').slice(0, 24), cust[ci].id, tele, iso(-8), stars, JSON.stringify(extra.liked), JSON.stringify(extra.reasons),
    JSON.stringify(extra.changes || []), extra.age || null, comment, extra.website || null, extra.website ? iso(-7) : null, iso(-7), iso(-7)])).id;
  const yes = await fb(0, 5, 'My son reads one story every night now. The pictures are lovely. (Practice answer)', { liked: ['Pictures', 'Stories'], reasons: ['For my child to learn Malayalam'], changes: ['Reads on their own'], age: '6-8', website: 'yes' });
  await fb(5, 3, 'The parcel came late. (Practice answer)', { liked: ['Paper and print'], reasons: ['As a gift'] });
  await require('./routes/reviews').syncFromFeedback(t, yes);
}

/** Empties the practice copy (tables and numbering), keeping its structure. */
async function empty(demo) {
  await demo.tx(async t => {
    const tables = (await t.all(`SELECT table_name FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE' AND table_name <> 'schema_migrations'`, [SCHEMA])).map(r => r.table_name);
    if (tables.length) await t.run(`TRUNCATE ${tables.map(n => `${SCHEMA}."${n.replace(/"/g, '')}"`).join(', ')} RESTART IDENTITY CASCADE`);
    for (const s of await t.all(`SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema = ?`, [SCHEMA])) {
      await t.run(`SELECT setval('${SCHEMA}."${s.sequence_name.replace(/"/g, '')}"', 1, false)`);
    }
  });
}

/** Counts in the practice copy, for the Settings panel. */
async function practiceCounts(demo) {
  try {
    return await demo.get(`SELECT (SELECT COUNT(*) FROM sales) AS sales, (SELECT COUNT(*) FROM customers) AS customers, (SELECT COUNT(*) FROM calls) AS calls,
      (SELECT COUNT(*) FROM sales WHERE remarks IS DISTINCT FROM 'Practice order') AS sales_added`);
  } catch { return null; } // not built yet
}

module.exports = { SCHEMA, als, createDemoDb, switchableDb, middleware, getState, setState, prepare, syncPeople, seed, empty, practiceCounts };
