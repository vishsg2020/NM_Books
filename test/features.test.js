'use strict';
// API acceptance tests, part 2: roles & access and the features added since (customers, follow-up lists, messages,
// labels, next book, insights, Book Master links, Prices & links, delivery check). Run: npm test or npm run test:features.
// Its own database: the users and a book are set up here, as part 1 does in its first tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const { pw, client, ok, startApp } = require('./helpers');

let db, base, stop;
const A = client(), M = client(), T = client(), O = client(), S = client(), D = client(), anon = client();
const ids = {};
let maam; // a book with stock

test.before(async () => {
  ({ db, base, stop } = await startApp());
  await A.login('a@x.in');
  for (const [role, email, c] of [['manager', 'm@x.in', M], ['telesales', 't@x.in', T], ['online', 'o@x.in', O], ['onsite', 's@x.in', S], ['dispatch', 'd@x.in', D]]) {
    ids[role] = ok(await A.post('/api/users', { name: role + ' user', email, password: pw, role })).id;
    await c.login(email);
  }
  maam = ok(await A.post('/api/books', { sku: 'NM-001', name: 'Maambazham', category: 'Series 1', price: 250, opening_stock: 100, min_stock: 20 }));
  // one customer, from a tele-sales order
  ok(await T.post('/api/sales', { customer_name: 'First Customer', customer_phone: '9800000001', address: 'House 1, Main Road', state: 'Kerala', location: 'Thrissur', pin: '680001', items: [{ book_id: maam.id, qty: 1 }] }));
});
test.after(() => stop());

test('roles & access: Report Viewer reads the Dashboard and Reports and changes nothing', async () => {
  const V = client();
  ids.viewer = ok(await A.post('/api/users', { name: 'Ravi Viewer', email: 'v@x.in', password: pw, role: 'viewer' })).id;
  await V.login('v@x.in');
  const me = (await V.get('/api/me')).data.user;
  assert.equal(me.role, 'viewer'); assert.equal(me.perms.dashboard, 'view'); assert.equal(me.perms.reports, 'view'); assert.equal(me.perms.sales, 'none');
  for (const url of ['/api/dashboard', '/api/dashboard/trends', '/api/calls/report?date_from=2026-11-01&date_to=2026-11-30', '/api/dispatch-report', '/api/settings/lists']) assert.equal((await V.get(url)).status, 200, url);
  for (const url of ['/api/sales', '/api/customers', '/api/calls', '/api/inventory/movements', '/api/profit', '/api/imports/website', '/api/users', '/api/access']) assert.equal((await V.get(url)).status, 403, url);
  assert.equal((await V.send('PUT', '/api/dispatch-report/day', { day: '2026-11-16', items: [] })).status, 403);
  assert.equal((await V.post('/api/sales', { customer_name: 'X', items: [{ book_id: maam.id, qty: 1 }] })).status, 403);
  assert.equal((await V.send('PUT', '/api/settings/theme', { name: 'blue' })).status, 403);
  assert.equal((await V.post('/api/calls', { phone: '9888800001', status: 'Busy' })).status, 403);
});

test('roles & access: the Manager cannot reach users, roles or settings', async () => {
  for (const url of ['/api/users', '/api/access']) assert.equal((await M.get(url)).status, 403, url);
  assert.equal((await M.send('PUT', '/api/access', { grid: {} })).status, 403);
  assert.equal((await M.patch(`/api/users/${ids.telesales}`, { role: 'manager' })).status, 403);
  for (const [url, body] of [['/api/settings/charges', { cod_charge: 5 }], ['/api/settings/lists', {}], ['/api/settings/discounts', {}], ['/api/settings/theme', { name: 'teal' }]]) assert.equal((await M.send('PUT', url, body)).status, 403, url);
  // and keeps everything else it had
  for (const url of ['/api/sales', '/api/customers', '/api/calls', '/api/inventory/movements', '/api/profit', '/api/dashboard/trends', '/api/users/salespeople']) assert.equal((await M.get(url)).status, 200, url);
  const me = (await M.get('/api/me')).data.user.perms;
  assert.deepEqual(me, { dashboard: 'view', sales: 'edit', dispatch: 'edit', delivery: 'edit', customers: 'edit', webimport: 'edit', calls: 'edit', books: 'view', stock: 'view', stockcount: 'edit', profit: 'view', reports: 'view', insights: 'view', prices: 'view', targets: 'edit', usage: 'view' });
});

test('roles & access: the Admin changes the grid, it applies at once, View and Edit are kept apart; Reset to defaults', async () => {
  const V = client(); await V.login('v@x.in');
  const d = (await A.get('/api/access')).data;
  assert.equal(d.customised, false); assert.deepEqual(d.grid, d.defaults);
  assert.ok(d.roles.find(r => r.key === 'admin' && !r.editable));
  const cust = (await A.get('/api/customers')).data.rows[0];
  // Report Viewer may see customers but not change them
  const g = JSON.parse(JSON.stringify(d.grid)); g.viewer.customers = 'view'; g.manager.calls = 'none';
  const saved = ok(await A.send('PUT', '/api/access', { grid: g, reason: 'Accounts checks customer details' }), 200);
  assert.equal(saved.customised, true); assert.equal(saved.grid.viewer.customers, 'view');
  assert.equal((await V.get('/api/customers')).status, 200);
  const r = await V.patch(`/api/customers/${cust.id}`, { contact_person: 'X' });
  assert.equal(r.status, 403); assert.match(r.data.error, /view-only/);
  assert.equal((await M.get('/api/calls')).status, 403);
  assert.equal((await M.get('/api/calls/report?date_from=2026-11-01&date_to=2026-11-30')).status, 200); // Reports still opens the tele-sales report
  assert.equal((await V.get('/api/me')).data.user.perms.customers, 'view');
  g.viewer.customers = 'edit';
  ok(await A.send('PUT', '/api/access', { grid: g }), 200);
  const p2 = await V.patch(`/api/customers/${cust.id}`, { contact_person: 'Checked' }); assert.equal(p2.status, 200, JSON.stringify(p2.data));
  // the change and its reason are in the audit log
  const log = await db.get(`SELECT before_json, after_json, reason FROM audit_events WHERE entity = 'settings' AND action = 'role_access' ORDER BY id LIMIT 1`);
  assert.equal(log.reason, 'Accounts checks customer details');
  assert.deepEqual(JSON.parse(log.after_json), { 'Manager · Calls': 'none', 'Report Viewer · Customers': 'view' });
  // what can never be given
  assert.equal((await A.send('PUT', '/api/access', { grid: { admin: { sales: 'none' } } })).status, 400);
  assert.equal((await A.send('PUT', '/api/access', { grid: { manager: { users: 'edit' } } })).status, 400);
  assert.equal((await A.send('PUT', '/api/access', { grid: { manager: { sales: 'full' } } })).status, 400);
  // Corrections stay with the Admin whatever the grid says
  const all = Object.fromEntries(Object.keys(d.grid).map(role => [role, Object.fromEntries(d.areas.map(a => [a.key, 'edit']))]));
  ok(await A.send('PUT', '/api/access', { grid: all }), 200);
  assert.equal((await V.post(`/api/customers/${cust.id}/merge`, { other_id: cust.id })).status, 403);
  assert.equal((await M.get('/api/users')).status, 403);
  // Reset to defaults
  const back = ok(await A.send('PUT', '/api/access', { grid: d.defaults, reason: 'Reset to defaults' }), 200);
  assert.deepEqual(back.grid, d.defaults);
  assert.equal((await V.get('/api/customers')).status, 403); assert.equal((await M.get('/api/calls')).status, 200);
});

test('roles & access: nobody changes their own role; a role change signs the person out; one active Admin stays', async () => {
  const me = (await A.get('/api/me')).data.user;
  const r = await A.patch(`/api/users/${me.id}`, { role: 'manager' });
  assert.equal(r.status, 400); assert.match(r.data.error, /own role/);
  ok(await A.patch(`/api/users/${me.id}`, { name: 'Asha Admin', role: 'admin' }), 200); // the same role is not a change
  const V = client(); await V.login('v@x.in');
  ok(await A.patch(`/api/users/${ids.viewer}`, { role: 'dispatch' }), 200);
  assert.equal((await V.get('/api/me')).status, 401);
  await V.login('v@x.in');
  assert.equal((await V.get('/api/me')).data.user.perms.dispatch, 'edit');
  // a second Admin cannot remove the only other Admin's role while they are the last one left... and every role can be chosen
  const A2 = client();
  const a2 = ok(await A.post('/api/users', { name: 'Second Admin', email: 'a2@x.in', password: pw, role: 'admin' })).id;
  await A2.login('a2@x.in');
  ok(await A2.patch(`/api/users/${me.id}`, { role: 'viewer' }), 200);
  assert.equal((await A.get('/api/me')).status, 401); // signed out by the change
  const last = await A2.patch(`/api/users/${a2}`, { active: false });
  assert.equal(last.status, 400);
  ok(await A2.patch(`/api/users/${me.id}`, { role: 'admin' }), 200);
  await A.login('a@x.in');
  ok(await A.patch(`/api/users/${a2}`, { active: false }), 200);
});

test('customers: sort, and "not bought since"', async () => {
  const byName = (await A.get('/api/customers?sort=name')).data.rows.map(c => c.name.toLowerCase());
  assert.deepEqual(byName, [...byName].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  const spent = (await A.get('/api/customers?sort=spent')).data.rows.map(c => c.total_purchase_amount);
  assert.deepEqual(spent, [...spent].sort((a, b) => b - a));
  assert.equal((await A.get('/api/customers?sort=shoe-size')).status, 400);
  const old = (await A.get('/api/customers?not_since=6')).data.rows;
  assert.ok(old.every(c => c.last_purchase_date && c.last_purchase_date < '2026-05-16'));
  assert.equal((await A.get('/api/customers?not_since=5')).status, 400);
});

test('follow-up lists: saved from the filters; statuses from messages, calls, feedback and orders; the public feedback page', async () => {
  for (const [phone, name] of [['9700000001', 'Follow One'], ['9700000002', 'Follow Two']]) ok(await T.post('/api/calls', { phone, customer_name: name, status: 'Busy' }));
  const filters = { q: '97000000', kind: 'all' };
  assert.equal((await D.post('/api/followups', { name: 'X', filters })).status, 403);
  assert.equal((await T.post('/api/followups', { name: 'Nobody', filters: { q: 'no-such-person-zz' } })).status, 400);
  const made = ok(await T.post('/api/followups', { name: 'Leads to call again', note: 'Offer the NM set', filters }));
  assert.equal(made.total, 2);
  // pretend the list was made a day ago, so an order today counts as "ordered again"
  await db.run(`UPDATE follow_up_lists SET created_at = '2026-11-15T00:00:00.000Z' WHERE id = ?`, [made.id]);
  let l = ok(await T.get(`/api/followups/${made.id}`), 200);
  assert.equal(l.members.length, 2); assert.ok(l.members.every(m => m.status === 'Not contacted yet'));
  const [one, two] = ['Follow One', 'Follow Two'].map(nm => l.members.find(m => m.name === nm));
  assert.equal(one.last_contact.how, 'Call: Busy');
  // a WhatsApp feedback request, then the customer answers on the public page
  assert.equal((await T.post(`/api/customers/${one.id}/messages`, { kind: 'poem' })).status, 400);
  ok(await T.post(`/api/customers/${one.id}/messages`, { kind: 'feedback', list_id: made.id }));
  const links = ok(await T.post('/api/feedback/links', { customer_ids: [one.id] }), 200).links;
  const token = links[one.id]; assert.match(token, /^[A-Za-z0-9_-]{24}$/);
  assert.equal(ok(await T.post('/api/feedback/links', { customer_ids: [one.id] }), 200).links[one.id], token); // reused until answered
  l = (await T.get(`/api/followups/${made.id}`)).data;
  assert.equal(l.members.find(m => m.id === one.id).status, 'Feedback requested');
  assert.match(l.members.find(m => m.id === one.id).last_contact.how, /Feedback request/);
  const pub = ok(await anon.get(`/api/public/feedback/${token}`), 200);
  assert.equal(pub.first_name, 'Follow'); assert.equal(pub.submitted, false);
  assert.ok(!JSON.stringify(pub).includes('9700000001'));
  assert.equal((await anon.get('/api/public/feedback/not-a-real-token-at-all')).status, 404);
  assert.equal((await anon.post(`/api/public/feedback/${token}`, { liked: ['Pictures'] })).status, 400); // no stars
  const r = await fetch(`${base}/api/public/feedback/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"stars":5}' });
  assert.equal(r.status, 403); // no cross-site posts
  const ans = ok(await anon.post(`/api/public/feedback/${token}`, { stars: 5, liked: ['Pictures', '<script>'], reasons: ['As a gift'], comment: 'Lovely' }), 200);
  assert.equal(ans.submitted, true); assert.deepEqual(ans.liked, ['Pictures']); assert.equal(ans.can_change, true);
  l = (await T.get(`/api/followups/${made.id}`)).data;
  assert.equal(l.members.find(m => m.id === one.id).status, 'Feedback received');
  assert.equal(l.members.find(m => m.id === one.id).stars, 5);
  const fb = (await M.get('/api/feedback')).data;
  assert.ok(fb.answered >= 1 && fb.rows.some(x => x.customer_id === one.id && x.comment === 'Lovely'));
  assert.equal((await T.get(`/api/customers/${one.id}`)).data.feedback[0].stars, 5);
  // a missed call is "No answer"; an order after the list was made is "Ordered again", found by the app
  ok(await T.post('/api/calls', { phone: '9700000002', status: 'Not Answered' }));
  assert.equal((await T.get(`/api/followups/${made.id}`)).data.members.find(m => m.id === two.id).status, 'No answer');
  const sale = ok(await T.post('/api/sales', { customer_name: 'Follow Two', customer_phone: '9700000002', address: 'House 12, Main Road', state: 'Kerala', location: 'Kannur', pin: '670001', items: [{ book_id: maam.id, qty: 1 }] }));
  l = (await T.get(`/api/followups/${made.id}`)).data;
  const t2 = l.members.find(m => m.id === two.id);
  assert.equal(t2.status, 'Ordered again'); assert.equal(t2.sale_no, sale.sale_no); assert.equal(t2.status_by_name, null);
  assert.equal(l.counts['Ordered again'], 1);
  // the team sets a status by hand; a closed list cannot be changed
  assert.equal((await T.patch(`/api/followups/${made.id}/members/${one.id}`, { status: 'Done-ish' })).status, 400);
  ok(await T.patch(`/api/followups/${made.id}/members/${one.id}`, { status: 'Review requested' }), 200);
  ok(await T.post(`/api/followups/${made.id}/close`), 200);
  assert.equal((await T.patch(`/api/followups/${made.id}/members/${one.id}`, { status: 'Contacted' })).status, 409);
  ok(await T.post(`/api/followups/${made.id}/reopen`), 200);
  const all = (await M.get('/api/followups')).data.lists.find(x => x.id === made.id);
  assert.equal(all.total, 2); assert.equal(all.counts['Ordered again'], 1);
  assert.equal((await D.get('/api/followups')).status, 403);
});

test('customer messages: the Admin sets the wording; everyone signed in reads it', async () => {
  const st = (await T.get('/api/settings/lists')).data;
  assert.match(st.messages.templates.feedback, /\{link\}/); assert.equal(st.messages.website_url, 'https://www.nallamalayalam.in');
  assert.ok(st.message_kinds.some(k => k[0] === 'academy'));
  const body = { ...st.messages, review_url: 'https://www.nallamalayalam.in/reviews', coupon: 'THANKYOU10' };
  assert.equal((await M.send('PUT', '/api/settings/messages', body)).status, 403);
  assert.equal((await A.send('PUT', '/api/settings/messages', { ...body, templates: { ...body.templates, feedback: 'No link here' } })).status, 400);
  assert.equal((await A.send('PUT', '/api/settings/messages', { ...body, review_url: 'http://insecure.example' })).status, 400);
  const saved = ok(await A.send('PUT', '/api/settings/messages', body), 200);
  assert.equal(saved.coupon, 'THANKYOU10');
  const tok = (await db.get('SELECT token FROM feedback ORDER BY id LIMIT 1')).token;
  assert.equal((await anon.get(`/api/public/feedback/${tok}`)).data.review_url, 'https://www.nallamalayalam.in/reviews');
});

test('labels and bills: label details in Settings, gift pack, courier and tracking number, order messages', async () => {
  const st = (await T.get('/api/settings/lists')).data;
  assert.equal(st.shipping.booking_office, 'Kodakara SO 680684'); assert.deepEqual(st.shipping.couriers.map(c => c.name), ['India Post (Speed Post)', 'DTDC']);
  assert.ok(st.order_kinds.some(k => k[0] === 'dispatched')); assert.match(st.messages.templates.order, /\{payment\}/);
  assert.equal((await M.send('PUT', '/api/settings/shipping', st.shipping)).status, 403);
  assert.equal((await A.send('PUT', '/api/settings/shipping', { ...st.shipping, couriers: 'DTDC | http://dtdc.in' })).status, 400);
  ok(await A.send('PUT', '/api/settings/shipping', { ...st.shipping, couriers: 'India Post (Speed Post) | https://www.indiapost.gov.in\nDTDC | https://www.dtdc.in' }), 200);
  // a tele-sales order with a gift pack
  const s = ok(await T.post('/api/sales', { customer_name: 'Gift Buyer', customer_phone: '9700000011', address: 'House 4, Market Road', state: 'Kerala', location: 'Thrissur', pin: '680684', gift_pack: true, payment_method: 'COD', amount_received: 0, items: [{ book_id: maam.id, qty: 1 }] }));
  assert.equal(s.gift_pack, 1); assert.equal(s.customer_pin, '680684'); assert.equal(s.customer_district, 'Thrissur');
  // dispatch adds the courier and tracking number before printing; sales people cannot
  assert.equal((await T.patch(`/api/sales/${s.id}/shipping`, { courier: 'DTDC', tracking_no: 'D1' })).status, 403);
  assert.equal((await D.patch(`/api/sales/${s.id}/shipping`, { courier: 'Blue Dart', tracking_no: 'D1' })).status, 400);
  assert.equal((await D.patch(`/api/sales/${s.id}/shipping`, { courier: 'DTDC', tracking_no: 'D1 <x>' })).status, 400);
  const sh = ok(await D.patch(`/api/sales/${s.id}/shipping`, { courier: 'DTDC', tracking_no: 'd59213847' }), 200);
  assert.equal(sh.tracking_no, 'D59213847'); assert.equal(sh.courier, 'DTDC'); assert.equal(sh.gift_pack, 1);
  // marking Dispatched can change them
  const disp = ok(await D.post(`/api/sales/${s.id}/status`, { status: 'Dispatched', courier: 'India Post (Speed Post)', tracking_no: 'EL900217276IN' }), 200);
  assert.equal(disp.status, 'Dispatched'); assert.equal(disp.courier, 'India Post (Speed Post)'); assert.equal(disp.tracking_no, 'EL900217276IN');
  // order messages are noted on the customer but move nobody in a follow-up list
  ok(await T.post(`/api/customers/${s.customer_id}/messages`, { kind: 'order', sale_id: s.id }));
  assert.equal((await T.post(`/api/customers/${s.customer_id}/messages`, { kind: 'dispatched', sale_id: maam.id + 999999 })).status, 400);
  const c = (await T.get(`/api/customers/${s.customer_id}`)).data;
  assert.equal(c.messages[0].kind, 'order');
});

test('next book: customers with the first book but not the next, after the waiting time; a list made for the step', async () => {
  const b1 = ok(await A.post('/api/books', { sku: 'NB-1', name: 'Next Book One', mrp: 100, price: 100, opening_stock: 20 }));
  const b2 = ok(await A.post('/api/books', { sku: 'NB-2', name: 'Next Book Two', mrp: 100, price: 100, opening_stock: 20 }));
  assert.equal((await A.send('PUT', '/api/settings/next-book', { months: 5, steps: [['NB-1', 'NB-2']] })).status, 400);
  assert.equal((await A.send('PUT', '/api/settings/next-book', { months: 1, steps: [['NB-1', 'NO-SUCH']] })).status, 400);
  assert.equal((await M.send('PUT', '/api/settings/next-book', { months: 1, steps: [['NB-1', 'NB-2']] })).status, 403);
  ok(await A.send('PUT', '/api/settings/next-book', { months: 1, steps: [['NB-1', 'NB-2']] }), 200);
  const buy = (phone, name, book, date) => T.post('/api/sales', { customer_name: name, customer_phone: phone, address: 'House 9, Hill Road', state: 'Kerala', location: 'Kollam', pin: '691001', sale_date: date, items: [{ book_id: book, qty: 1 }] });
  ok(await buy('9700000021', 'Ready Reader', b1.id, '2026-09-01'));       // ready: NB-1 two months ago
  ok(await buy('9700000022', 'Recent Reader', b1.id, '2026-11-10'));      // not yet: bought last week
  ok(await buy('9700000023', 'Done Reader', b1.id, '2026-08-01')); ok(await buy('9700000023', 'Done Reader', b2.id, '2026-08-05')); // has both
  const key = 'NB-1>NB-2';
  const names = (await T.get('/api/customers?ready_for=' + encodeURIComponent(key))).data.rows.map(r => r.name);
  assert.deepEqual(names, ['Ready Reader']);
  assert.equal((await T.get('/api/customers?ready_for=NB-9>NB-2')).status, 400);
  let nb = ok(await T.get('/api/customers/next-book'), 200);
  assert.equal(nb.months, 1); assert.equal(nb.steps[0].ready, 1); assert.equal(nb.steps[0].to.name, 'Next Book Two');
  const list = ok(await T.post('/api/followups', { name: 'Ready for NB-2', filters: { ready_for: key } }));
  assert.equal(list.total, 1);
  nb = (await T.get('/api/customers/next-book')).data;
  assert.equal(nb.steps[0].ready, 0); // already in an open list for this step
  ok(await T.post(`/api/followups/${list.id}/close`), 200);
  assert.equal((await T.get('/api/customers/next-book')).data.steps[0].ready, 1);
  assert.equal((await D.get('/api/customers/next-book')).status, 403);
});

test('insights: where, when and how customers buy; who can see it', async () => {
  const V = client(); await V.login('v@x.in').catch(() => null);
  const d = ok(await T.get('/api/insights?range=all'), 200);
  assert.equal(d.months.length, 12); assert.equal(d.weekdays.length, 7); assert.equal(d.come_back.buckets.length, 7);
  assert.ok(d.orders > 0 && d.customers > 0);
  const kannur = d.where.find(w => w.place === 'Kannur');
  assert.ok(kannur && kannur.district && kannur.customers >= 1 && kannur.orders >= kannur.customers);
  assert.ok(d.where.every(w => w.repeat_pct >= 0 && w.repeat_pct <= 100 && w.cod_pct >= 0 && w.cod_pct <= 100));
  assert.equal(d.districts.length, 14);
  // too few calls: no grid, no "best time"
  assert.equal(d.calls.enough, false); assert.equal(d.calls.grid, null); assert.equal(d.calls.best, null); assert.equal(d.calls.needed, 200);
  assert.ok(d.how.some(h => /Paid by/.test(h.label)));
  // the filters
  const tele = ok(await M.get('/api/insights?range=all&channel=Tele-sales'), 200);
  assert.ok(tele.orders <= d.orders);
  const one = ok(await M.get(`/api/insights?range=all&book_id=${maam.id}`), 200);
  assert.ok(one.orders <= d.orders);
  assert.equal((await M.get('/api/insights?range=5y')).status, 400);
  // who: Manager, Tele-sales and Report Viewer; not Dispatch, Online or Onsite
  for (const c of [D, O, S]) assert.equal((await c.get('/api/insights')).status, 403);
  assert.equal((await T.get('/api/me')).data.user.perms.insights, 'view');
});

test('Book Master: Malayalam title, author and links; Prices & links: coupons with validity and links to share', async () => {
  assert.equal((await A.post('/api/books', { sku: 'ML-1', name: 'Malayalam Title Book', name_ml: 'മലയാളം പുസ്തകം', author: 'Test Author', mrp: 100, price: 100, website_url: 'http://insecure.example' })).status, 400);
  const b = ok(await A.post('/api/books', { sku: 'ML-1', name: 'Malayalam Title Book', name_ml: 'മലയാളം പുസ്തകം', author: 'Test Author', mrp: 100, price: 100, website_url: 'https://www.nallamalayalam.in/books/ml-1' }));
  assert.equal(b.name_ml, 'മലയാളം പുസ്തകം'); assert.equal(b.author, 'Test Author'); assert.equal(b.amazon_url, null);
  assert.ok((await T.get('/api/books?q=' + encodeURIComponent('മലയാളം'))).data.some(x => x.id === b.id));
  assert.ok((await T.get('/api/books?q=test%20author')).data.some(x => x.id === b.id));
  const e = ok(await A.patch(`/api/books/${b.id}`, { amazon_url: 'https://www.amazon.in/dp/X1' }), 200);
  assert.equal(e.amazon_url, 'https://www.amazon.in/dp/X1'); assert.equal(e.name_ml, 'മലയാളം പുസ്തകം'); // untouched fields stay
  // coupons: the Admin keeps the list
  assert.equal((await M.post('/api/coupons', { code: 'X1', offer: 'x' })).status, 403);
  assert.equal((await A.post('/api/coupons', { code: 'BAD CODE', offer: '10% off' })).status, 400);
  assert.equal((await A.post('/api/coupons', { code: 'DATES', offer: '10% off', valid_from: '2026-12-10', valid_to: '2026-12-01' })).status, 400);
  const run = ok(await A.post('/api/coupons', { code: 'thankyou10', offer: '10% off your next order', conditions: 'after a website review', valid_to: '2026-12-31' }));
  assert.equal(run.code, 'THANKYOU10'); assert.equal(run.state, 'Running');
  assert.equal((await A.post('/api/coupons', { code: 'ThankYou10', offer: 'again' })).status, 409);
  ok(await A.post('/api/coupons', { code: 'ONAM100', offer: '₹100 off any bundle', valid_from: '2027-08-01', valid_to: '2027-09-15', works_on: 'Everywhere' }));
  ok(await A.post('/api/coupons', { code: 'OLD5', offer: '5% off', valid_to: '2026-01-31' }));
  let t = ok(await T.get('/api/pricelist'), 200);
  assert.deepEqual(t.coupons.map(c => [c.code, c.state]).sort(), [['ONAM100', 'Upcoming'], ['THANKYOU10', 'Running']]); // ended ones are not offered
  assert.equal((await A.get('/api/pricelist')).data.coupons.length, 3); // the Admin sees all
  ok(await A.patch(`/api/coupons/${run.id}`, { active: false }), 200);
  t = (await T.get('/api/pricelist')).data;
  assert.ok(!t.coupons.some(c => c.code === 'THANKYOU10'));
  // links
  assert.equal(t.links.find(l => l.key === 'website').url, 'https://www.nallamalayalam.in');
  assert.equal((await M.send('PUT', '/api/settings/links', { website: 'https://x.in' })).status, 403);
  assert.equal((await A.send('PUT', '/api/settings/links', { youtube: 'youtube.com/x' })).status, 400);
  ok(await A.send('PUT', '/api/settings/links', { website: 'https://www.nallamalayalam.in', youtube: 'https://www.youtube.com/@nallamalayalam', instagram: 'https://www.instagram.com/nallamalayalam/' }), 200);
  assert.equal((await O.get('/api/pricelist')).data.links.find(l => l.key === 'youtube').url, 'https://www.youtube.com/@nallamalayalam');
  // who: the sales teams and Report Viewer; not Dispatch
  assert.equal((await D.get('/api/pricelist')).status, 403);
  assert.equal((await S.get('/api/pricelist')).status, 200);
});

test('delivery check: our own parcels a few days after dispatch; results, retries, needs action, settings and access', async () => {
  ok(await A.post('/api/inventory/movements', { book_id: maam.id, type: 'Stock received', qty: 10, note: 'delivery check' }));
  const order = async (name, phone) => {
    const s = ok(await T.post('/api/sales', { customer_name: name, customer_phone: phone, address: 'House 9, Temple Road', state: 'Kerala', location: 'Thrissur', pin: '680001', payment_method: 'UPI', amount_received: 0, items: [{ book_id: maam.id, qty: 1 }] }));
    ok(await D.post(`/api/sales/${s.id}/status`, { status: 'Dispatched', courier: 'DTDC', tracking_no: 'D7000' + s.id }), 200);
    return s;
  };
  const sent = (id, day) => db.run(`UPDATE stock_movements SET at = ? WHERE sale_id = ? AND type = 'Stock dispatched'`, [day + 'T06:00:00.000Z', id]);
  const called = (id, day) => db.run('UPDATE delivery_checks SET checked_at = ? WHERE sale_id = ?', [day + 'T06:00:00.000Z', id]);
  const a = await order('Happy Parent', '9700000101'), b = await order('Quiet Parent', '9700000102'), c = await order('Waiting Parent', '9700000103');
  const d = await order('Recent Parent', '9700000104'), amz = await order('Amazon Buyer', '9700000105');
  for (const s of [a, b, c, amz]) await sent(s.id, '2026-11-10'); // today is 16 Nov: 6 days ago
  await sent(d.id, '2026-11-14');
  await db.run(`UPDATE sales SET platform = 'Amazon' WHERE id = ?`, [amz.id]);
  let r = ok(await D.get('/api/delivery-checks'), 200);
  const ids = x => x.map(o => o.id);
  assert.equal(r.days, 4);
  assert.ok([a, b, c].every(s => ids(r.call).includes(s.id)));
  assert.ok(!ids(r.call).includes(d.id) && !ids(r.call).includes(amz.id)); // too recent; Amazon delivers its own
  const row = r.call.find(o => o.id === a.id); assert.equal(row.sent_day, '2026-11-10'); assert.equal(row.days_since, 6); assert.equal(row.courier, 'DTDC');
  // who: Dispatch, Manager and Admin record; Report Viewer reads; Tele-sales none
  assert.equal((await T.get('/api/delivery-checks')).status, 403);
  ok(await A.post('/api/users', { name: 'Dev Viewer', email: 'dv@x.in', password: pw, role: 'viewer' }));
  const V = client(); await V.login('dv@x.in');
  ok(await V.get('/api/delivery-checks'), 200);
  assert.equal((await V.post('/api/delivery-checks', { sale_id: a.id, result: 'happy' })).status, 403);
  // a note is needed for not happy, not delivered and returned
  assert.equal((await D.post('/api/delivery-checks', { sale_id: a.id, result: 'not_happy' })).status, 400);
  assert.equal((await D.post('/api/delivery-checks', { sale_id: a.id, result: 'lost' })).status, 400);
  assert.equal((await D.post('/api/delivery-checks', { sale_id: amz.id, result: 'happy' })).status, 422);
  // delivered and happy: the order is Delivered and leaves the list
  ok(await D.post('/api/delivery-checks', { sale_id: a.id, result: 'happy' }));
  assert.equal((await A.get(`/api/sales/${a.id}`)).data.status, 'Delivered');
  assert.equal((await A.get(`/api/sales/${a.id}`)).data.delivery_checks[0].result, 'happy');
  // no answer: back the next day; after three, Couldn't reach
  ok(await D.post('/api/delivery-checks', { sale_id: b.id, result: 'no_answer' }));
  await called(b.id, '2026-11-16');
  r = (await D.get('/api/delivery-checks')).data;
  assert.ok(!ids(r.call).includes(a.id) && !ids(r.call).includes(b.id));
  await called(b.id, '2026-11-15');
  r = (await D.get('/api/delivery-checks')).data;
  assert.equal(r.call.find(o => o.id === b.id).tries, 1); assert.equal(r.counts.second, 1);
  ok(await D.post('/api/delivery-checks', { sale_id: b.id, result: 'no_answer' }));
  ok(await D.post('/api/delivery-checks', { sale_id: b.id, result: 'no_answer' }));
  r = (await D.get('/api/delivery-checks')).data;
  assert.ok(ids(r.unreachable).includes(b.id) && !ids(r.call).includes(b.id));
  // not delivered: Needs action, and back on the list 2 days later; a later "happy" sorts it
  ok(await D.post('/api/delivery-checks', { sale_id: c.id, result: 'not_delivered', note: 'India Post says out for delivery' }));
  r = (await D.get('/api/delivery-checks')).data;
  assert.ok(r.action.some(k => k.sale_id === c.id) && !ids(r.call).includes(c.id));
  await called(c.id, '2026-11-14');
  r = (await D.get('/api/delivery-checks')).data;
  assert.ok(ids(r.call).includes(c.id));
  ok(await M.post('/api/delivery-checks', { sale_id: c.id, result: 'not_happy', note: 'Cover torn' }));
  r = (await D.get('/api/delivery-checks')).data;
  assert.ok(!r.action.some(k => k.sale_id === c.id && k.result === 'not_delivered'));
  const torn = r.action.find(k => k.sale_id === c.id && k.result === 'not_happy'); assert.ok(torn);
  assert.equal((await D.post(`/api/delivery-checks/${torn.id}/sorted`, {})).status, 400);
  ok(await D.post(`/api/delivery-checks/${torn.id}/sorted`, { note: 'Sent a new copy' }), 200);
  r = (await D.get('/api/delivery-checks')).data;
  assert.equal(r.action.filter(k => k.sale_id === c.id).length, 0);
  await db.run(`UPDATE delivery_checks SET checked_at = '2026-11-16T06:00:00.000Z' WHERE checked_at > '2026-11-17'`); // the tests pin today to 16 Nov; the clock does not
  r = (await D.get('/api/delivery-checks')).data;
  assert.ok(r.checked.length >= 6); assert.ok(r.counts.checked >= 2 && r.counts.happy >= 1);
  // the customer page shows the calls
  const cust = (await A.get(`/api/customers/${(await A.get(`/api/sales/${c.id}`)).data.customer_id}`)).data;
  assert.ok(cust.delivery_checks.some(k => k.result === 'not_happy'));
  // Settings: days after dispatch (Admin only)
  assert.equal((await M.send('PUT', '/api/settings/delivery-check', { days: 7 })).status, 403);
  assert.equal((await A.send('PUT', '/api/settings/delivery-check', { days: 9 })).status, 400);
  ok(await A.send('PUT', '/api/settings/delivery-check', { days: 2 }), 200);
  assert.ok(ids((await D.get('/api/delivery-checks')).data.call).includes(d.id));
  ok(await A.send('PUT', '/api/settings/delivery-check', { days: 4 }), 200);
  assert.equal((await D.get('/api/settings/lists')).data.delivery_check.days, 4);
});

test('own only (Tele-sales): their own orders and customers; a full number finds others; Admin can switch to the whole channel; old order-sheet names', async () => {
  ok(await A.post('/api/users', { name: 'Tara Tele', email: 't2@x.in', password: pw, role: 'telesales' }));
  const T2 = client(); await T2.login('t2@x.in');
  assert.deepEqual((await T.get('/api/me')).data.user.own, { sales: true, customers: true });
  assert.deepEqual((await M.get('/api/me')).data.user.own, {});
  const sell = (c, name, phone) => c.post('/api/sales', { customer_name: name, customer_phone: phone, address: 'House 3, Lake Road', state: 'Kerala', location: 'Kollam', pin: '691001', items: [{ book_id: maam.id, qty: 1 }] });
  const mine = ok(await sell(T, 'Mine Customer', '9811111102'));
  const theirs = ok(await sell(T2, 'Their Customer', '9811111101'));
  // sales: only the orders they made
  const tSales = (await T.get('/api/sales')).data.rows.map(s => s.id);
  assert.ok(tSales.includes(mine.id) && !tSales.includes(theirs.id));
  assert.equal((await T.get(`/api/sales/${theirs.id}`)).status, 403);
  assert.equal((await T.post(`/api/sales/${theirs.id}/payments`, { amount: 10, method: 'UPI' })).status, 403);
  assert.ok((await M.get('/api/sales')).data.rows.some(s => s.id === theirs.id)); // the Manager sees everyone's
  // customers: only their own; a full number finds someone else's, with the basics only
  const names = async (c, q = '') => (await c.get('/api/customers?kind=all' + q)).data.rows.map(r => r.name);
  assert.ok((await names(T)).includes('Mine Customer')); assert.ok(!(await names(T)).includes('Their Customer'));
  assert.equal((await T.get(`/api/customers/${theirs.customer_id}`)).status, 403);
  assert.equal((await T.patch(`/api/customers/${theirs.customer_id}`, { contact_person: 'X' })).status, 403);
  let r = (await T.get('/api/customers?q=9811111101')).data;
  assert.equal(r.own, true); assert.equal(r.rows.length, 0);
  assert.deepEqual(r.found.map(f => [f.name, f.last_with]), [['Their Customer', 'Tara Tele']]);
  assert.equal(r.found[0].address, undefined); // the basics only
  assert.equal((await T.get('/api/customers?q=98111111')).data.found.length, 0); // not a full number
  // a call makes them theirs too
  ok(await T.post('/api/calls', { phone: '9811111101', status: 'Answered', outcome: 'Not Interested' }));
  assert.ok((await names(T)).includes('Their Customer'));
  ok(await T.get(`/api/customers/${theirs.customer_id}`), 200);
  // follow-up lists: their own
  const list = ok(await T2.post('/api/followups', { name: 'Tara list', filters: { q: '9811111101' } }));
  assert.ok(!(await T.get('/api/followups')).data.lists.some(l => l.id === list.id));
  assert.equal((await T.get(`/api/followups/${list.id}`)).status, 403);
  assert.equal((await T.post(`/api/followups/${list.id}/close`)).status, 403);
  // Admin: Whole channel for customers; only Tele-sales Sales and Customers can be set
  const acc = (await A.get('/api/access')).data;
  assert.deepEqual(acc.scopes, { telesales: { sales: 'own', customers: 'own' } });
  assert.equal((await A.send('PUT', '/api/access', { grid: acc.grid, scopes: { online: { sales: 'own' } } })).status, 400);
  assert.equal((await A.send('PUT', '/api/access', { grid: acc.grid, scopes: { telesales: { sales: 'mine' } } })).status, 400);
  assert.equal((await M.send('PUT', '/api/access', { grid: acc.grid, scopes: { telesales: { customers: 'all' } } })).status, 403);
  ok(await A.send('PUT', '/api/access', { grid: acc.grid, scopes: { telesales: { sales: 'own', customers: 'all' } }, reason: 'Team shares customers' }), 200);
  const log = await db.get(`SELECT after_json FROM audit_events WHERE entity = 'settings' AND action = 'role_access' ORDER BY id DESC LIMIT 1`);
  assert.deepEqual(JSON.parse(log.after_json), { 'Tele-sales · Customers (whose)': 'all' });
  await new Promise(res => setTimeout(res, 50));
  assert.deepEqual((await T.get('/api/me')).data.user.own, { sales: true, customers: false });
  r = (await T.get('/api/customers?q=9811111101')).data; assert.equal(r.own, false); assert.equal(r.rows.length, 1);
  assert.ok(!(await T.get('/api/sales')).data.rows.some(s => s.id === theirs.id)); // sales still own only
  ok(await A.send('PUT', '/api/access', { grid: acc.grid, scopes: { telesales: { sales: 'own', customers: 'own' } } }), 200);
  // old order-sheet names: link one to a login; its orders and calls become theirs
  const old = await db.get(`INSERT INTO users (name, email, password_hash, role, active) VALUES ('Megha', 'megha@imported.invalid', 'x', 'telesales', 0) RETURNING id`);
  await db.run('UPDATE sales SET salesperson_id = ? WHERE id = ?', [old.id, theirs.id]);
  const olds = ok(await A.get('/api/users/old-names'), 200);
  assert.deepEqual(olds.map(o => [o.name, o.orders]), [['Megha', 1]]);
  assert.equal((await M.get('/api/users/old-names')).status, 403);
  const tid = (await A.get('/api/users')).data.find(u => u.email === 't@x.in').id;
  assert.equal((await A.post(`/api/users/${old.id}/link-old-name`, { old_id: old.id })).status, 400); // not a real login
  assert.equal((await A.post(`/api/users/${tid}/link-old-name`, { old_id: 999999 })).status, 400);
  const link = ok(await A.post(`/api/users/${tid}/link-old-name`, { old_id: old.id }), 200);
  assert.equal(link.orders, 1);
  ok(await T.get(`/api/sales/${theirs.id}`), 200);
  assert.equal((await A.get('/api/users/old-names')).data.length, 0);
  assert.equal((await A.get('/api/users')).data.find(u => u.id === tid).old_names, 'Megha');
});

test('follow-up lists: Admin or Manager assigns a list to several people; they work it but cannot close it', async () => {
  const T2 = client(); await T2.login('t2@x.in');
  const sale = ok(await T2.post('/api/sales', { customer_name: 'Assigned Customer', customer_phone: '9811111201', address: 'House 5, River Road', state: 'Kerala', location: 'Wayanad', pin: '673121', items: [{ book_id: maam.id, qty: 1 }] }));
  const list = ok(await M.post('/api/followups', { name: 'Wayanad call list', filters: { q: '9811111201' } }));
  assert.ok(!(await T.get('/api/followups')).data.lists.some(l => l.id === list.id));
  assert.equal((await T.get(`/api/followups/${list.id}`)).status, 403);
  // who can assign, and to whom
  assert.equal((await T.get('/api/followups/people')).status, 403);
  assert.equal((await T.send('PUT', `/api/followups/${list.id}/assignees`, { user_ids: [] })).status, 403);
  const people = ok(await M.get('/api/followups/people'), 200);
  const users = (await A.get('/api/users')).data; const idOf = e => users.find(u => u.email === e).id;
  assert.ok(people.some(p => p.id === idOf('t@x.in')) && people.some(p => p.id === idOf('m@x.in')) && !people.some(p => p.id === idOf('d@x.in')));
  assert.equal((await M.send('PUT', `/api/followups/${list.id}/assignees`, { user_ids: [idOf('d@x.in')] })).status, 400);
  const as = ok(await M.send('PUT', `/api/followups/${list.id}/assignees`, { user_ids: [idOf('t@x.in'), idOf('s@x.in')] }), 200);
  assert.deepEqual(as.assignees.map(a => a.name).sort(), ['onsite user', 'telesales user']);
  const log = await db.get(`SELECT after_json FROM audit_events WHERE entity = 'followup_list' AND entity_id = ? AND action = 'assigned' ORDER BY id DESC LIMIT 1`, [list.id]);
  assert.deepEqual(JSON.parse(log.after_json).assigned_to, ['onsite user', 'telesales user']);
  // the assigned Tele-sales person (Own only): the list is theirs to work, its customers are not added to their Customers
  const mine = (await T.get('/api/followups')).data.lists.find(l => l.id === list.id);
  assert.ok(mine.assigned_to_me); assert.equal(mine.assigned_by_name, 'manager user'); assert.equal(mine.can_manage, false);
  const d = ok(await T.get(`/api/followups/${list.id}`), 200);
  assert.equal(d.members[0].yours, false); assert.equal(d.can_assign, false); assert.equal(d.can_manage, false);
  ok(await T.patch(`/api/followups/${list.id}/members/${sale.customer_id}`, { status: 'No answer' }), 200);
  ok(await T.post(`/api/customers/${sale.customer_id}/messages`, { kind: 'feedback', list_id: list.id }));
  assert.equal((await T.post(`/api/customers/${sale.customer_id}/messages`, { kind: 'feedback' })).status, 403);
  assert.ok(!(await T.get('/api/customers?kind=all')).data.rows.some(c => c.id === sale.customer_id));
  assert.equal((await T.post(`/api/followups/${list.id}/close`)).status, 403);
  // the Manager closes and reopens it; the Admin can change who works it
  ok(await M.post(`/api/followups/${list.id}/close`), 200); ok(await M.post(`/api/followups/${list.id}/reopen`), 200);
  ok(await A.send('PUT', `/api/followups/${list.id}/assignees`, { user_ids: [] }), 200);
  assert.equal((await T.get(`/api/followups/${list.id}`)).status, 403);
  assert.deepEqual((await M.get('/api/followups')).data.lists.find(l => l.id === list.id).assignees, []);
});

test('website reviews: the page style in Settings; the customer says yes or no; approval, edits, download; reviews added by the team', async () => {
  // Settings → Feedback page: F by default; only the Admin changes it
  assert.equal((await T.get('/api/settings/lists')).data.feedback_page.style, 'F');
  assert.equal((await M.send('PUT', '/api/settings/feedback-page', { style: 'A' })).status, 403);
  assert.equal((await A.send('PUT', '/api/settings/feedback-page', { style: 'Z' })).status, 400);
  ok(await A.send('PUT', '/api/settings/feedback-page', { style: 'C' }), 200);
  // a customer with an order, and their feedback link
  ok(await T.post('/api/sales', { customer_name: 'ANITHA SURESH', customer_phone: '9600000001', address: 'House 5, Temple Road', state: 'Kerala', location: 'Thrissur', pin: '680002', items: [{ book_id: maam.id, qty: 1 }] }));
  const cust = (await T.get('/api/customers?q=9600000001')).data.rows[0];
  const token = ok(await T.post('/api/feedback/links', { customer_ids: [cust.id] }), 200).links[cust.id];
  let v = ok(await anon.get(`/api/public/feedback/${token}`), 200);
  assert.equal(v.style, 'C'); assert.equal(v.name_shown, 'Anitha'); assert.equal(v.place_shown, 'Thrissur');
  assert.deepEqual(v.options.ages, ['3-5', '6-8', '9-12', '12+']); assert.equal(v.website.eligible, false);
  assert.equal((await anon.post(`/api/public/feedback/${token}/website`, { answer: 'yes' })).status, 400); // not answered yet
  // the answer, with the questions about the child; the style setting changing later does not change their page
  const words = 'മോൻ എല്ലാ രാത്രിയും ഈ കഥകൾ വായിക്കും.';
  v = ok(await anon.post(`/api/public/feedback/${token}`, { stars: 5, comment: words, changes: ['Reads on their own', 'Flies'], child_age: '6-8', style: 'C', lang: 'ml', liked: ['Stories'] }), 200);
  assert.deepEqual(v.changes, ['Reads on their own']); assert.equal(v.child_age, '6-8'); assert.equal(v.website.eligible, true); assert.equal(v.website.answer, null);
  ok(await A.send('PUT', '/api/settings/feedback-page', { style: 'E' }), 200);
  assert.equal((await anon.get(`/api/public/feedback/${token}`)).data.style, 'C');
  // nothing reaches the website table until the customer says yes
  assert.equal((await M.get('/api/website-reviews?status=waiting')).data.rows.length, 0);
  assert.equal((await anon.post(`/api/public/feedback/${token}/website`, { answer: 'maybe' })).status, 400);
  v = ok(await anon.post(`/api/public/feedback/${token}/website`, { answer: 'yes' }), 200);
  assert.equal(v.website.answer, 'yes');
  let w = ok(await M.get('/api/website-reviews?status=waiting'), 200);
  assert.equal(w.counts.waiting, 1); assert.equal(w.can_approve, true);
  const rv = w.rows[0];
  assert.equal(rv.name_shown, 'Anitha'); assert.equal(rv.place_shown, 'Thrissur'); assert.equal(rv.child_age, '6-8'); assert.equal(rv.stars, 5);
  assert.equal(rv.text, words); assert.equal(rv.language, 'ml'); assert.equal(rv.book_name, 'Maambazham'); assert.equal(rv.source, 'feedback'); assert.equal(rv.customer_id, cust.id);
  // the Feedback tab shows it
  let fb = ok(await M.get('/api/feedback'), 200);
  const row = fb.rows.find(r => r.customer_id === cust.id);
  assert.equal(row.website_answer, 'yes'); assert.equal(row.review_status, 'waiting'); assert.equal(row.child_age, '6-8'); assert.equal(fb.reviews_waiting, 1);
  // Tele-sales cannot approve, download, or see the waiting reviews of others
  assert.equal((await T.get('/api/website-reviews?status=waiting')).data.rows.length, 0);
  assert.equal((await T.post('/api/website-reviews/status', { ids: [rv.id], status: 'approved' })).status, 403);
  assert.equal((await T.get('/api/website-reviews/download.xlsx')).status, 403);
  assert.equal((await D.get('/api/website-reviews')).status, 403); // no Customers access
  // the Manager fixes the text (her own words are kept) and approves
  let e = ok(await M.send('PUT', `/api/website-reviews/${rv.id}`, { name_shown: 'Anitha', place_shown: 'Thrissur', child_age: '6-8', text: words + ' നന്ദി!' }), 200);
  assert.equal(e.edited, true); assert.equal(e.original_text, words); assert.equal(e.stars, 5);
  assert.equal(ok(await M.post('/api/website-reviews/status', { ids: [rv.id], status: 'approved' }), 200).changed, 1);
  assert.equal((await T.get('/api/website-reviews?status=approved')).data.rows.length, 1); // everyone sees the approved ones
  assert.equal((await T.get('/api/website-reviews?status=approved')).data.rows[0].customer_id, null); // but not who it is
  const x = await fetch(`${base}/api/website-reviews/download.xlsx`, { headers: { Cookie: '' } });
  assert.equal(x.status, 401);
  // the customer changes her words within the week: back to waiting with the new words, the edit dropped
  v = ok(await anon.post(`/api/public/feedback/${token}`, { stars: 5, comment: 'Very good books.', changes: [], child_age: '6-8', style: 'C' }), 200);
  w = (await M.get('/api/website-reviews?status=waiting')).data;
  assert.equal(w.rows.length, 1); assert.equal(w.rows[0].text, 'Very good books.'); assert.equal(w.rows[0].edited, false); assert.equal(w.rows[0].language, 'en');
  // she says no: taken off everywhere; yes again: back, waiting
  ok(await anon.post(`/api/public/feedback/${token}/website`, { answer: 'no' }), 200);
  for (const st of ['waiting', 'approved', 'hidden']) assert.ok(!(await M.get(`/api/website-reviews?status=${st}`)).data.rows.some(r => r.id === rv.id));
  ok(await anon.post(`/api/public/feedback/${token}/website`, { answer: 'yes' }), 200);
  assert.equal((await M.get('/api/website-reviews?status=waiting')).data.rows[0].id, rv.id);
  // 3 stars: no longer fits, so it is taken off, and a yes is refused
  ok(await anon.post(`/api/public/feedback/${token}`, { stars: 3, comment: 'Came late.', style: 'C' }), 200);
  assert.equal((await M.get('/api/website-reviews?status=waiting')).data.rows.length, 0);
  assert.equal((await anon.post(`/api/public/feedback/${token}/website`, { answer: 'yes' })).status, 400);
  // a low rating needs a call back until someone calls
  fb = (await M.get('/api/feedback')).data;
  assert.ok(fb.low >= 1); assert.equal(fb.rows.find(r => r.customer_id === cust.id).called_back, false);
  const lowBefore = fb.low_not_called;
  await db.run(`UPDATE feedback SET submitted_at = '2026-11-15T00:00:00.000Z' WHERE token = ?`, [token]); // tests call "today" 16 Nov
  ok(await T.post('/api/calls', { phone: '9600000001', status: 'Answered', outcome: 'Not Interested' }));
  fb = (await M.get('/api/feedback')).data;
  assert.equal(fb.rows.find(r => r.customer_id === cust.id).called_back, true); assert.equal(fb.low_not_called, lowBefore - 1);
  // after the week the answer is fixed, but the website answer can still be changed
  await db.run('UPDATE feedback SET submitted_at = now_iso() WHERE token = ?', [token]);
  ok(await anon.post(`/api/public/feedback/${token}`, { stars: 5, comment: 'Lovely pictures, my son reads every night.', child_age: '6-8', style: 'C' }), 200);
  await db.run(`UPDATE feedback SET submitted_at = '2026-10-01T00:00:00.000Z' WHERE token = ?`, [token]);
  assert.equal((await anon.post(`/api/public/feedback/${token}`, { stars: 4, comment: 'ok', style: 'C' })).status, 409);
  ok(await anon.post(`/api/public/feedback/${token}/website`, { answer: 'yes' }), 200);
  ok(await anon.post(`/api/public/feedback/${token}/review-click`), 200);
  assert.equal((await anon.get(`/api/public/feedback/${token}`)).data.website.review_clicked, true);
  // a review the team adds: the customer must have agreed, with a note of how
  const add = { name_shown: 'Jose', place_shown: 'Bengaluru', stars: 5, text: 'Ordered 12 sets for our Sunday class. The kids loved them.', source: 'whatsapp', book_id: maam.id };
  assert.equal((await T.post('/api/website-reviews', add)).status, 400);
  assert.equal((await T.post('/api/website-reviews', { ...add, consent: true })).status, 400);
  assert.equal((await T.post('/api/website-reviews', { ...add, source: 'feedback', consent: true, consent_note: 'x' })).status, 400);
  const mine = ok(await T.post('/api/website-reviews', { ...add, consent: true, consent_note: 'Said OK in the WhatsApp chat' }));
  assert.equal(mine.status, 'waiting'); assert.equal(mine.mine, true); assert.equal(mine.consent_by_name, 'telesales user');
  assert.equal((await T.get('/api/website-reviews?status=waiting')).data.rows.length, 1); // their own
  ok(await T.send('PUT', `/api/website-reviews/${mine.id}`, { ...add, text: 'Ordered 12 sets for our Sunday Malayalam class.' }), 200);
  const both = (await M.get('/api/website-reviews?status=waiting')).data.rows.map(r => r.id);
  assert.equal(both.length, 2);
  assert.equal(ok(await M.post('/api/website-reviews/status', { ids: both, status: 'approved' }), 200).changed, 2);
  assert.equal((await T.send('PUT', `/api/website-reviews/${mine.id}`, add)).status, 403); // approved: Admin or Manager only
  ok(await M.post('/api/website-reviews/status', { ids: [mine.id], status: 'hidden' }), 200);
  w = (await M.get('/api/website-reviews?status=approved')).data;
  assert.equal(w.counts.approved, 1); assert.equal(w.counts.hidden, 1); assert.equal(w.average, 5);
  // the download: approved only, as an Excel file
  const dl = await fetch(`${base}/api/website-reviews/download.xlsx`, { headers: { Cookie: M.cookie() } });
  assert.equal(dl.status, 200); assert.match(dl.headers.get('content-type'), /spreadsheetml/); assert.equal(dl.headers.get('x-review-count'), '1');
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await dl.arrayBuffer()));
  const sheet = wb.getWorksheet('Website reviews');
  assert.equal(sheet.getRow(1).getCell(1).value, 'Name'); assert.equal(sheet.getRow(2).getCell(1).value, 'Anitha');
  assert.equal(sheet.getRow(2).getCell(3).value, 'Parent of a 6–8 year old'); assert.equal(sheet.rowCount, 2);
  // feedback answered before this change never goes on the website
  assert.equal((await db.get(`SELECT COUNT(*) AS n FROM website_reviews r JOIN feedback f ON f.id = r.feedback_id WHERE f.comment = 'Lovely'`)).n, 0);
});

test('demo time: everyone works on the practice copy; the real data is never touched; users and access are locked', async () => {
  const real = async () => (await db.get(`SELECT (SELECT COUNT(*) FROM sales) AS sales, (SELECT COUNT(*) FROM customers) AS customers, (SELECT COUNT(*) FROM calls) AS calls,
    (SELECT COUNT(*) FROM stock_movements) AS moves, (SELECT on_hand FROM books WHERE id = ${maam.id}) AS stock, (SELECT COUNT(*) FROM feedback) AS feedback`));
  // a customer's own feedback link made before the demo
  ok(await T.post('/api/sales', { customer_name: 'Real Parent', customer_phone: '9600000077', address: 'Real address', state: 'Kerala', location: 'Kollam', pin: '691001', items: [{ book_id: maam.id, qty: 1 }] }));
  const realCust = (await T.get('/api/customers?q=9600000077')).data.rows[0];
  const realToken = ok(await T.post('/api/feedback/links', { customer_ids: [realCust.id] }), 200).links[realCust.id];
  const before = await real();
  assert.equal((await T.get('/api/me')).data.demo, null);
  assert.equal((await T.post('/api/demo/start')).status, 403);
  assert.equal((await M.get('/api/demo')).status, 403);
  // start: the practice copy is built, checked and filled
  let st = ok(await A.post('/api/demo/start'), 200);
  assert.equal(st.on, true); assert.equal(st.started_by_name, 'Asha Admin'); assert.ok(st.counts.sales >= 5);
  assert.equal((await A.post('/api/demo/start')).status, 409);
  const me = await T.get('/api/me');
  assert.equal(me.data.demo.on, true); assert.equal(me.res.headers.get('x-demo-time'), 'on');
  // the pages show the practice data: made-up customers, the real Book Master
  const sales = ok(await T.get('/api/sales'), 200);
  assert.ok(!sales.rows.some(r => r.customer_name === 'Real Parent'));
  assert.ok((await M.get('/api/sales')).data.rows.some(r => r.customer_name === 'Anu Thomas'));
  assert.ok((await T.get('/api/books')).data.some(b => b.id === maam.id));
  // work done now goes to the practice copy only
  ok(await T.post('/api/sales', { customer_name: 'Practice Person', customer_phone: '9600000088', address: 'Practice road', state: 'Kerala', location: 'Kollam', pin: '691001', items: [{ book_id: maam.id, qty: 2 }] }));
  ok(await T.post('/api/calls', { phone: '9600000088', status: 'Answered', outcome: 'Not Interested' }));
  assert.ok((await T.get('/api/sales')).data.rows.some(r => r.customer_name === 'Practice Person'));
  assert.deepEqual(await real(), before);
  // users and access stay as they are in the real app
  assert.equal((await A.post('/api/users', { name: 'New Person', email: 'np@x.in', password: 'pass-word-1', role: 'telesales' })).status, 423);
  assert.equal((await A.send('PUT', '/api/access', { access: {} })).status, 423);
  assert.ok(ok(await A.get('/api/users'), 200).length >= 5);
  // a real customer's link still saves to the real data; a link made now opens the practice copy
  let v = ok(await anon.get(`/api/public/feedback/${realToken}`), 200);
  assert.equal(v.practice, false);
  ok(await anon.post(`/api/public/feedback/${realToken}`, { stars: 4, comment: 'Real answer during the demo', style: 'A' }), 200);
  assert.equal((await db.get('SELECT comment FROM feedback WHERE token = ?', [realToken])).comment, 'Real answer during the demo');
  const pc = (await T.get('/api/customers?q=9600000088')).data.rows[0];
  const practiceToken = ok(await T.post('/api/feedback/links', { customer_ids: [pc.id] }), 200).links[pc.id];
  v = ok(await anon.get(`/api/public/feedback/${practiceToken}`), 200);
  assert.equal(v.practice, true);
  assert.equal(await db.get('SELECT 1 AS x FROM feedback WHERE token = ?', [practiceToken]), undefined);
  // stop: back on the real data
  assert.equal((await T.post('/api/demo/stop')).status, 403);
  st = ok(await A.post('/api/demo/stop'), 200);
  assert.equal(st.on, false); assert.equal(st.last.stopped_by_name, 'Asha Admin');
  assert.equal((await T.get('/api/me')).data.demo, null);
  assert.ok((await T.get('/api/sales')).data.rows.some(r => r.customer_name === 'Real Parent'));
  assert.ok(!(await T.get('/api/sales')).data.rows.some(r => r.customer_name === 'Practice Person'));
  assert.equal((await anon.get(`/api/public/feedback/${practiceToken}`)).status, 404); // practice links close with the demo
  ok(await A.post('/api/users', { name: 'New Person', email: 'np@x.in', password: 'pass-word-1', role: 'telesales' }));
  // the next demo carries on from the last one; Reset puts the sample back
  ok(await A.post('/api/demo/start'), 200);
  assert.ok((await T.get('/api/sales')).data.rows.some(r => r.customer_name === 'Practice Person'));
  assert.ok((await A.get('/api/users')).data.some(u => u.email === 'np@x.in'));
  st = ok(await A.post('/api/demo/reset'), 200);
  assert.ok(!(await T.get('/api/sales')).data.rows.some(r => r.customer_name === 'Practice Person'));
  assert.ok((await M.get('/api/sales')).data.rows.some(r => r.customer_name === 'Anu Thomas'));
  ok(await A.post('/api/demo/stop'), 200);
  // the real data never knew about any of it
  const after = await real();
  assert.equal(after.sales, before.sales); assert.equal(after.customers, before.customers); assert.equal(after.calls, before.calls);
  assert.equal(after.stock, before.stock); assert.equal(after.moves, before.moves);
  assert.equal(await db.get(`SELECT 1 AS x FROM settings WHERE key = 'demo_marker'`), undefined);
  assert.equal((await db.get(`SELECT COUNT(*) AS n FROM demo.settings WHERE key = 'demo_marker'`)).n, 1);
  // the stock in the practice copy adds up to its history
  const bad = await db.all(`SELECT b.id FROM demo.books b LEFT JOIN (SELECT book_id, SUM(on_hand_delta) AS oh, SUM(reserved_delta) AS rs FROM demo.stock_movements GROUP BY book_id) m ON m.book_id = b.id
    WHERE b.kind = 'Book' AND (b.on_hand <> COALESCE(m.oh, 0) OR b.reserved <> COALESCE(m.rs, 0))`);
  assert.deepEqual(bad, []);
});

test('sign-ins: last while in use (30 days without use), renewed at most hourly; password change and Sign out everywhere end the others', async () => {
  // a new person with two devices
  ok(await A.post('/api/users', { name: 'Sini Sales', email: 'ss@test.invalid', password: pw, role: 'telesales' }));
  const P1 = client(); const P2 = client();
  const r1 = await P1.login('ss@test.invalid'); await P2.login('ss@test.invalid');
  assert.match(r1.res.headers.get('set-cookie'), /Max-Age=2592000/);
  const mine = await db.all(`SELECT s.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = 'ss@test.invalid' ORDER BY s.created_at`);
  assert.equal(mine.length, 2);
  const days = (Date.parse(mine[0].expires_at) - Date.now()) / 864e5;
  assert.ok(days > 29.9 && days <= 30, `expires in ${days} days`);
  // used within the hour: nothing written; older than an hour: renewed to 30 days, with a fresh cookie
  const used = await P1.get('/api/me'); assert.equal(used.res.headers.get('set-cookie'), null);
  await db.run(`UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE token_hash = ?`, [new Date(Date.now() - 2 * 3600e3).toISOString(), new Date(Date.now() + 3600e3).toISOString(), mine[0].token_hash]);
  const renewed = await P1.get('/api/me'); assert.equal(renewed.status, 200); assert.match(renewed.res.headers.get('set-cookie'), /Max-Age=2592000/);
  const after = await db.get('SELECT expires_at FROM sessions WHERE token_hash = ?', [mine[0].token_hash]);
  assert.ok(Date.parse(after.expires_at) - Date.now() > 29.9 * 864e5);
  // 30 days without use: signed out
  await db.run(`UPDATE sessions SET expires_at = ? WHERE token_hash = ?`, [new Date(Date.now() - 1000).toISOString(), mine[1].token_hash]);
  assert.equal((await P2.get('/api/me')).status, 401);
  await P2.login('ss@test.invalid');
  // what the person and the Admin see
  let me = ok(await P1.get('/api/me/sessions'), 200);
  assert.equal(me.devices, 2); assert.equal(me.days, 30);
  let row = (await A.get('/api/users')).data.find(u => u.email === 'ss@test.invalid');
  assert.equal(row.devices, 2); assert.ok(row.last_used);
  // signing out my other devices
  assert.equal(ok(await P1.post('/api/me/sign-out-others'), 200).signed_out, 1);
  assert.equal((await P2.get('/api/me')).status, 401); assert.equal((await P1.get('/api/me')).status, 200);
  // a password change signs out the other devices, not this one
  await P2.login('ss@test.invalid');
  ok(await P1.post('/api/me/password', { current_password: pw, new_password: 'new-pass-word-2' }), 200);
  assert.equal((await P2.get('/api/me')).status, 401); assert.equal((await P1.get('/api/me')).status, 200);
  // the Admin setting a new password: signed out everywhere
  const ss = row.id;
  ok(await A.patch(`/api/users/${ss}`, { password: pw }), 200);
  assert.equal((await P1.get('/api/me')).status, 401);
  // Sign out everywhere (Admin only, audited); the Admin doing it to themselves keeps this device
  await P1.login('ss@test.invalid'); await P2.login('ss@test.invalid');
  assert.equal((await T.post(`/api/users/${ss}/sign-out-everywhere`)).status, 403);
  assert.equal(ok(await A.post(`/api/users/${ss}/sign-out-everywhere`), 200).signed_out, 2);
  assert.equal((await P1.get('/api/me')).status, 401); assert.equal((await P2.get('/api/me')).status, 401);
  assert.ok(await db.get(`SELECT 1 AS x FROM audit_events WHERE entity = 'user' AND entity_id = ? AND action = 'signed_out_everywhere'`, [ss]));
  const A2 = client(); await A2.login('a@x.in');
  ok(await A2.post(`/api/users/${(await A2.get('/api/me')).data.user.id}/sign-out-everywhere`), 200);
  assert.equal((await A2.get('/api/me')).status, 200); assert.equal((await A.get('/api/me')).status, 401);
  await A.login('a@x.in');
  // during Demo time Users are locked, but Sign out everywhere still works
  ok(await A.post('/api/demo/start'), 200);
  await P1.login('ss@test.invalid');
  assert.equal(ok(await A.post(`/api/users/${ss}/sign-out-everywhere`), 200).signed_out, 1);
  ok(await A.post('/api/demo/stop'), 200);
});

test('30 Nov 2026: Record a sale is Tele-sales or Exhibition; a call\'s next date follows its status and outcome; hot leads; Bought before', async () => {
  // online orders come in with the monthly uploads; schools and bookstores are no longer visited
  const online = await O.post('/api/sales', { platform: 'Amazon', platform_order_id: 'AMZ-RULE-1', customer_name: 'X', items: [{ book_id: maam.id, qty: 1 }] });
  assert.equal(online.status, 400); assert.match(online.data.error, /upload/);
  assert.equal((await S.post('/api/sales', { location_type: 'School', location_name: 'Any School', items: [{ book_id: maam.id, qty: 1 }], payment_method: 'Cash', amount_received: 250 })).status, 400);
  const fair = ok(await S.post('/api/sales', { location_type: 'Exhibition', location_name: 'Rule Fair', items: [{ book_id: maam.id, qty: 1 }], payment_method: 'Cash', amount_received: 250 }));
  assert.equal(fair.status, 'Completed'); assert.equal(fair.channel, 'Onsite');
  assert.equal((await S.get('/api/visits')).status, 404);
  // the next date: none after a wrong number, a "not interested" or a sale; needed after Interested or Follow-up; optional when not reached
  const call = b => T.post('/api/calls', { phone: '9700000001', ...b });
  assert.equal((await call({ status: 'Answered', outcome: 'Interested' })).status, 400);
  assert.equal(ok(await call({ status: 'Wrong Number', followup_date: '2026-11-20' })).followup_date, null);
  const no = ok(await call({ status: 'Answered', outcome: 'Not Interested', followup_date: '2026-11-20', hot_lead: true }));
  assert.equal(no.followup_date, null); assert.equal(no.hot_lead, 0);
  assert.equal(ok(await call({ status: 'Answered', outcome: 'Sale', followup_date: '2026-11-20' })).followup_date, null);
  assert.equal(ok(await call({ status: 'Busy', followup_date: '2026-11-17' })).followup_date, '2026-11-17');
  assert.equal(ok(await call({ status: 'Not Answered' })).followup_date, null); // the form fills in tomorrow; cleared, none is kept
  // a hot lead comes first in Follow-ups to make
  const plain = ok(await T.post('/api/calls', { phone: '9700000002', status: 'Answered', outcome: 'Follow-up', followup_date: '2026-11-17' }));
  const hot = ok(await T.post('/api/calls', { phone: '9700000003', status: 'Answered', outcome: 'Interested', followup_date: '2026-11-25', hot_lead: true }));
  assert.equal(hot.hot_lead, 1);
  const f = (await T.get('/api/calls/followups')).data.rows.map(x => x.id);
  assert.ok(f.indexOf(hot.id) >= 0 && f.indexOf(hot.id) < f.indexOf(plain.id));
  // corrections follow the same rules
  const e = ok(await T.patch(`/api/calls/${hot.id}`, { outcome: 'Not Interested' }), 200);
  assert.equal(e.followup_date, null); assert.equal(e.hot_lead, 0);
  assert.equal(ok(await T.patch(`/api/calls/${plain.id}`, { outcome: 'Interested', hot_lead: true }), 200).hot_lead, 1); // keeps its date
  assert.equal((await T.patch(`/api/calls/${no.id}`, { outcome: 'Interested' })).status, 400); // a date is needed now
  assert.equal(ok(await T.patch(`/api/calls/${plain.id}`, { status: 'Busy' }), 200).hot_lead, 0);
  // a follow-up list shows what each person bought before
  ok(await T.post('/api/sales', { customer_name: 'Bought Person', customer_phone: '9700000009', address: 'House 9', state: 'Kerala', location: 'Kollam', pin: '691009', items: [{ book_id: maam.id, qty: 1 }] }));
  const list = ok(await T.post('/api/followups', { name: 'Bought before list', filters: { q: '9700000009' } }));
  const m = (await T.get(`/api/followups/${list.id}`)).data.members[0];
  assert.deepEqual(m.bought, [{ name: 'Maambazham', last_date: '2026-11-16' }]);
});

test('30 Nov 2026: monthly stock count — a blind count by Dispatch, checked and saved by the Admin', async () => {
  const kozh = ok(await A.post('/api/books', { sku: 'NM-SC-2', name: 'Kozhunnthu', category: 'Series 1', price: 200, opening_stock: 50 }));
  const onHand = async id => (await A.get(`/api/books/${id}`)).data.on_hand;
  let page = (await D.get('/api/stock-counts')).data;
  assert.equal(page.due, true); assert.equal(page.open, null); assert.equal(page.can_confirm, false);
  assert.equal((await T.get('/api/stock-counts')).status, 403); // Tele-sales has no Stock count
  const c = ok(await D.post('/api/stock-counts', {}));
  assert.equal((await D.post('/api/stock-counts', {})).status, 422); // one open count at a time
  const sheet = (await D.get(`/api/stock-counts/${c.id}`)).data;
  assert.ok(sheet.lines.length >= 2 && sheet.lines.every(l => l.expected === undefined && l.on_hand === undefined)); // blind: no app figure
  assert.ok(!sheet.lines.some(l => l.name.includes('set'))); // single books only
  const books = (await A.get('/api/books?kind=Book&active=1')).data;
  // count everything; Kozhunnthu: 47 good + 1 damaged on the shelf (2 missing)
  for (const b of books) if (b.id !== kozh.id) ok(await D.send('PUT', `/api/stock-counts/${c.id}/lines/${b.id}`, { good: b.on_hand }), 200);
  assert.equal((await D.post(`/api/stock-counts/${c.id}/send`, {})).status, 400); // Kozhunnthu not counted yet
  ok(await D.send('PUT', `/api/stock-counts/${c.id}/lines/${kozh.id}`, { good: 40, damaged: 0 }), 200);
  // stock received after Maambazham was counted is not a difference
  const maamBefore = await onHand(maam.id);
  ok(await A.post('/api/inventory/movements', { book_id: maam.id, type: 'Stock received', qty: 10 }));
  ok(await D.post(`/api/stock-counts/${c.id}/send`, {}), 200);
  assert.equal((await D.send('PUT', `/api/stock-counts/${c.id}/lines/${kozh.id}`, { good: 1 })).status, 422); // sent: no more typing
  assert.equal((await D.get(`/api/stock-counts/${c.id}/check`)).status, 403); // only the Admin or a Manager checks
  let check = (await A.get(`/api/stock-counts/${c.id}/check`)).data;
  assert.equal(check.lines.find(l => l.book_id === maam.id).diff, 0);
  assert.equal(check.lines.find(l => l.book_id === kozh.id).diff, -10);
  // send Kozhunnthu back for a recount; Dispatch counts 47 good and 1 damaged
  ok(await A.post(`/api/stock-counts/${c.id}/recount`, { book_ids: [kozh.id] }), 200);
  const again = (await D.get(`/api/stock-counts/${c.id}`)).data.lines.find(l => l.book_id === kozh.id);
  assert.equal(again.good, null); assert.equal(again.recount, true);
  ok(await D.send('PUT', `/api/stock-counts/${c.id}/lines/${kozh.id}`, { good: 47, damaged: 1 }), 200);
  ok(await D.post(`/api/stock-counts/${c.id}/send`, {}), 200);
  check = (await M.get(`/api/stock-counts/${c.id}/check`)).data;
  const k = check.lines.find(l => l.book_id === kozh.id);
  assert.equal(k.diff, -2); assert.equal(k.damaged, 1);
  ok(await M.post(`/api/stock-counts/${c.id}/confirm`, { note: 'Two copies may be in a parcel' }), 200);
  assert.equal(await onHand(kozh.id), 47); // 50 − 2 missing − 1 damaged
  assert.equal(await onHand(maam.id), maamBefore + 10);
  await db.run('UPDATE stock_counts SET started_at = ? WHERE id = ?', ['2026-11-16T06:00:00.000Z', c.id]); // the tests pin today to 16 Nov; the clock does not
  page = (await D.get('/api/stock-counts')).data;
  assert.equal(page.due, false); assert.equal(page.open, null);
  assert.equal(page.past[0].missing, -2); assert.equal(page.past[0].damaged, 1); assert.equal(page.past[0].note, 'Two copies may be in a parcel');
  const moves = (await A.get(`/api/inventory/movements?book_id=${kozh.id}`)).data.rows;
  assert.ok(moves.some(m => m.type === 'Stock adjustment' && m.qty === 2 && /Stock count/.test(m.note)));
  assert.ok(moves.some(m => m.type === 'Damaged stock' && m.qty === 1));
  // a new count can be started and cancelled by the Admin; Dispatch cannot cancel
  const c2 = ok(await D.post('/api/stock-counts', {}));
  assert.equal((await D.post(`/api/stock-counts/${c2.id}/cancel`, {})).status, 403);
  ok(await A.post(`/api/stock-counts/${c2.id}/cancel`, {}), 200);
});

test('30 Nov 2026: returns with refunds — Dispatch records what came back, the Admin or a Manager pays it back', async () => {
  const kozh = (await A.get('/api/books?kind=Book&active=1')).data.find(b => b.sku === 'NM-SC-2');
  const onHand = async id => (await A.get(`/api/books/${id}`)).data.on_hand;
  const s0 = ok(await T.post('/api/sales', { customer_name: 'Return Person', customer_phone: '9700000077', address: 'House 7', state: 'Kerala', location: 'Kollam', pin: '691007',
    items: [{ book_id: maam.id, qty: 2 }, { book_id: kozh.id, qty: 1 }], payment_method: 'UPI' }));
  if (s0.amount_received < s0.total_amount) ok(await T.post(`/api/sales/${s0.id}/payments`, { amount: s0.total_amount - s0.amount_received, method: 'UPI' }));
  const iMaam = s0.items.find(i => i.book_id === maam.id); const iKozh = s0.items.find(i => i.book_id === kozh.id);
  const ret = b => D.post(`/api/sales/${s0.id}/returns`, { received_on: '2026-11-16', reason: 'Customer returned', ...b });
  assert.equal((await ret({ items: [{ item_id: iMaam.id, qty: 1 }] })).status, 422); // not dispatched yet: cancel instead
  ok(await D.post(`/api/sales/${s0.id}/status`, { status: 'Dispatched' }), 200);
  const m0 = await onHand(maam.id); const k0 = await onHand(kozh.id);
  assert.equal((await ret({ items: [{ item_id: iMaam.id, qty: 3 }] })).status, 400); // only 2 were sent
  assert.equal((await T.post(`/api/sales/${s0.id}/returns`, { received_on: '2026-11-16', reason: 'Customer returned', items: [{ item_id: iMaam.id, qty: 1 }] })).status, 403);
  const r = ok(await ret({ items: [{ item_id: iMaam.id, qty: 1 }, { item_id: iKozh.id, qty: 1, damaged: 1 }] }));
  assert.equal(r.amount, iMaam.unit_price + iKozh.unit_price); assert.equal(r.refund_due, r.amount); // books only; charges kept
  assert.equal(await onHand(maam.id), m0 + 1); assert.equal(await onHand(kozh.id), k0); // the damaged copy is written off
  let s = (await A.get(`/api/sales/${s0.id}`)).data;
  assert.equal(s.returned_amount, r.amount); assert.equal(s.balance, 0); assert.equal(s.items.find(i => i.id === iMaam.id).returned, 1);
  // only the Admin or a Manager confirms the refund
  assert.equal((await D.post(`/api/returns/${r.return_id}/refund`, { amount: r.refund_due, method: 'UPI' })).status, 403);
  assert.ok((await A.get('/api/refunds/waiting')).data.some(w => w.id === r.return_id));
  assert.ok((await A.get('/api/sales?payment_status=refund')).data.rows.some(x => x.id === s0.id));
  const coll0 = (await A.get('/api/dashboard')).data.metrics.collected_month;
  assert.equal((await A.post(`/api/returns/${r.return_id}/refund`, { amount: s.amount_received + 1, method: 'UPI' })).status, 400);
  ok(await A.post(`/api/returns/${r.return_id}/refund`, { amount: r.refund_due, method: 'UPI', reference: 'UPI-1' }));
  s = (await A.get(`/api/sales/${s0.id}`)).data;
  assert.equal(s.refunded_amount, r.refund_due); assert.equal(s.balance, 0); assert.equal(s.payment_status, 'Paid');
  assert.equal(s.returns[0].refund_status, 'Refunded'); assert.equal(s.refunds.length, 1);
  assert.equal((await A.get('/api/dashboard')).data.metrics.collected_month, Number(coll0) - r.refund_due); // refunds go out of collections
  // the Admin removes the refund (with a reason): the return waits again; a Manager closes it with no refund
  assert.equal((await M.send('DELETE', `/api/refunds/${s.refunds[0].id}`, { reason: 'x' })).status, 403);
  ok(await A.send('DELETE', `/api/refunds/${s.refunds[0].id}`, { reason: 'Recorded on the wrong order' }), 200);
  assert.equal((await A.get(`/api/sales/${s0.id}`)).data.returns[0].refund_status, 'Waiting');
  assert.equal((await M.post(`/api/returns/${r.return_id}/no-refund`, {})).status, 400); // needs a note
  ok(await M.post(`/api/returns/${r.return_id}/no-refund`, { note: 'Customer took Kuttivayana 2 instead' }), 200);
  assert.equal((await A.get(`/api/sales/${s0.id}`)).data.returns[0].refund_status, 'No refund');
  // books on an order with returns cannot be changed any more
  assert.equal((await A.send('PATCH', `/api/sales/${s0.id}`, { reason: 'x', items: [{ book_id: maam.id, qty: 1 }] })).status, 422);
  // a COD parcel that never reached the customer: everything back with the charges, nothing to refund, nothing owed
  const cod = ok(await T.post('/api/sales', { customer_name: 'Away Person', customer_phone: '9700000078', address: 'House 8', state: 'Kerala', location: 'Kollam', pin: '691008',
    items: [{ book_id: maam.id, qty: 1 }], payment_method: 'COD', delivery_charge: 40, cod_charge: 10 }));
  ok(await D.post(`/api/sales/${cod.id}/status`, { status: 'Dispatched' }), 200);
  const rc = ok(await D.post(`/api/sales/${cod.id}/returns`, { received_on: '2026-11-16', reason: 'Not delivered — came back from the courier', charges: true, items: [{ item_id: cod.items[0].id, qty: 1 }] }));
  assert.equal(rc.amount, cod.total_amount); assert.equal(rc.refund_due, 0);
  const c2 = (await A.get(`/api/sales/${cod.id}`)).data;
  assert.equal(c2.balance, 0); assert.equal(c2.returns[0].refund_status, 'No refund');
});

test('30 Nov 2026: Other titles — any book typed in by name, any price, not counted in stock', async () => {
  const other = ok(await A.post('/api/books', { sku: 'OTHER', name: 'Other titles', category: 'Other', price: 0 }));
  const base = { customer_name: 'Other Person', customer_phone: '9700000088', address: 'House 88', state: 'Kerala', location: 'Kollam', pin: '691088', payment_method: 'UPI' };
  // the name and the price are needed
  assert.equal((await T.post('/api/sales', { ...base, items: [{ book_id: other.id, qty: 1, unit_price: 150 }] })).status, 400);
  assert.equal((await T.post('/api/sales', { ...base, items: [{ book_id: other.id, qty: 1, title: 'Kanakkinte Kali' }] })).status, 400);
  const m0 = (await A.get(`/api/books/${maam.id}`)).data;
  const s = ok(await T.post('/api/sales', { ...base, items: [
    { book_id: maam.id, qty: 1 },
    { book_id: other.id, qty: 2, unit_price: 150, title: 'Kanakkinte Kali' },
    { book_id: other.id, qty: 1, unit_price: 0, title: 'Free bookmark' },
  ] }));
  assert.deepEqual(s.items.map(i => i.book_name), ['Maambazham', 'Kanakkinte Kali', 'Free bookmark']);
  assert.equal(s.total_amount, maam.price + 300 + (s.delivery_charge || 0) + (s.cod_charge || 0));
  assert.equal((await A.get(`/api/books/${other.id}`)).data.reserved, 0); // not counted in stock
  assert.equal((await A.get(`/api/books/${maam.id}`)).data.reserved, m0.reserved + 1);
  // the same name twice is one line
  assert.equal((await T.post('/api/sales', { ...base, items: [{ book_id: other.id, qty: 1, unit_price: 10, title: 'Book X' }, { book_id: other.id, qty: 1, unit_price: 10, title: 'book x' }] })).status, 400);
  // dispatch, the Sales list, the suggestions, and a return: no stock moves for Other titles
  ok(await D.post(`/api/sales/${s.id}/status`, { status: 'Dispatched' }), 200);
  assert.ok((await T.get('/api/sales?q=Other%20Person')).data.rows[0].books.includes('Kanakkinte Kali × 2'));
  assert.ok((await T.get('/api/sales/other-titles')).data.includes('Kanakkinte Kali'));
  const line = s.items.find(i => i.book_name === 'Kanakkinte Kali');
  ok(await D.post(`/api/sales/${s.id}/returns`, { received_on: '2026-11-16', reason: 'Customer returned', items: [{ item_id: line.id, qty: 1 }] }));
  const o = (await A.get(`/api/books/${other.id}`)).data; assert.equal(o.on_hand, 0); assert.equal(o.reserved, 0);
  assert.equal((await A.post('/api/inventory/movements', { book_id: other.id, type: 'Stock received', qty: 5 })).status, 400);
  assert.ok(!(await D.get('/api/stock-counts')).data.open); // (no count open) and Other titles is never a count line
  const c = ok(await D.post('/api/stock-counts', {}));
  assert.ok(!(await D.get(`/api/stock-counts/${c.id}`)).data.lines.some(l => l.book_id === other.id));
  ok(await A.post(`/api/stock-counts/${c.id}/cancel`, {}), 200);
  // the Admin's edit keeps the names
  assert.equal((await A.send('PATCH', `/api/sales/${s.id}`, { reason: 'typo', items: s.items.map(i => ({ book_id: i.book_id, qty: i.qty, unit_price: i.unit_price, title: i.title })) })).status, 422); // books came back: fixed
  const s2 = ok(await T.post('/api/sales', { ...base, items: [{ book_id: other.id, qty: 1, unit_price: 99, title: 'Kanakinte Kali' }] }));
  const e = ok(await A.send('PATCH', `/api/sales/${s2.id}`, { reason: 'Spelling', items: [{ book_id: other.id, qty: 1, unit_price: 120, title: 'Kanakkinte Kali' }] }), 200);
  assert.equal((await A.get(`/api/sales/${s2.id}`)).data.items[0].book_name, 'Kanakkinte Kali'); assert.ok(e);
  assert.equal((await A.get(`/api/books/${other.id}`)).data.reserved, 0);
});

test('30 Nov 2026: single sign-in through NM Office — pass, following the session, signing out', async () => {
  const express = require('express');
  const KEY = 'test-books-key';
  const nm = { tickets: new Map(), sessions: new Map(), down: false, calls: [] };
  const office = express(); office.use(express.json());
  office.use((req, res, next) => {
    nm.calls.push(req.path);
    if (nm.down) return res.status(503).json({});
    if (req.get('Authorization') !== `Bearer ${KEY}` || req.get('X-Requested-With') !== 'nm-app') return res.status(401).json({});
    next();
  });
  office.post('/api/ext/v1/sso/exchange', (req, res) => {
    const t = nm.tickets.get(req.body.ticket);
    if (!t || t.used || t.app !== 'books') return res.status(401).json({});
    t.used = true; nm.sessions.set(t.sid, { valid: true, email: t.email });
    res.json({ email: t.email, name: 'X', session_id: t.sid, expires_at: '2026-12-30T10:00:00.000Z', check_after_seconds: 300 });
  });
  office.post('/api/ext/v1/sso/session', (req, res) => {
    const s = nm.sessions.get(req.body.session_id);
    res.json(s && s.valid ? { valid: true, email: s.email, name: 'X', expires_at: '2026-12-31T10:00:00.000Z', check_after_seconds: 300 } : { valid: false });
  });
  office.post('/api/ext/v1/sso/signout', (req, res) => { const s = nm.sessions.get(req.body.session_id); if (s) s.valid = false; res.json({ ok: true }); });
  const srv = office.listen(0);
  process.env.NM_OFFICE_URL = `http://127.0.0.1:${srv.address().port}/`; process.env.NM_OFFICE_SSO_KEY = KEY;
  const land = (ticket, back = '/#/sales') => fetch(`${base}/sso?ticket=${encodeURIComponent(ticket)}&back=${encodeURIComponent(back)}`, { redirect: 'manual' });
  const cookieOf = r => r.headers.get('set-cookie').split(';')[0];
  const me = c => fetch(base + '/api/me', { headers: { Cookie: c } }).then(x => x.status);
  const age = sid => db.run(`UPDATE sessions SET nm_checked_at = '2026-01-01T00:00:00.000Z' WHERE nm_session_id = ?`, [sid]); // due for a check
  try {
    const cfg = (await anon.get('/api/sso')).data;
    assert.equal(cfg.enabled, true); assert.match(cfg.start, /\/sso\/start\?app=books&back=%2F$/); assert.ok(!JSON.stringify(cfg).includes(KEY));
    // a pass from NM Office signs in the Books login with that email (letter case ignored) and goes back
    nm.tickets.set('t1', { app: 'books', email: 'T@X.IN', sid: 's1' });
    let r = await land('t1');
    assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/#/sales');
    const c1 = cookieOf(r);
    assert.equal(await me(c1), 200);
    const row = await db.get(`SELECT expires_at, nm_expires_at FROM sessions WHERE nm_session_id = 's1'`);
    assert.equal(row.expires_at, '2026-12-30T10:00:00.000Z');
    // a used pass, a pass made for Online school, and no Books login with that email
    assert.equal((await land('t1')).status, 401);
    nm.tickets.set('t2', { app: 'school', email: 't@x.in', sid: 's2' });
    assert.equal((await land('t2')).status, 401);
    nm.tickets.set('t3', { app: 'books', email: 'nobody@x.in', sid: 's3' });
    r = await land('t3'); assert.equal(r.status, 403); assert.match(await r.text(), /You have no access to this app\. Ask the Owner\./);
    assert.equal((await db.get(`SELECT COUNT(*) AS n FROM users WHERE lower(email) = 'nobody@x.in'`)).n, 0); // no login is created
    // "back" outside the app goes to the start page
    nm.tickets.set('t4', { app: 'books', email: 't@x.in', sid: 's4' });
    r = await land('t4', 'https://elsewhere.example/'); assert.equal(r.headers.get('location'), '/');
    const c4 = cookieOf(r);
    // following the session: NM Office down → still signed in; back up → new end date
    nm.down = true; await age('s1'); assert.equal(await me(c1), 200);
    nm.down = false; await age('s1'); assert.equal(await me(c1), 200);
    assert.equal((await db.get(`SELECT expires_at FROM sessions WHERE nm_session_id = 's1'`)).expires_at, '2026-12-31T10:00:00.000Z');
    const checks = nm.calls.filter(p => p.endsWith('/session')).length;
    assert.equal(await me(c1), 200); assert.equal(nm.calls.filter(p => p.endsWith('/session')).length, checks); // not checked again within 5 minutes
    // signed out in NM Office → the Books session ends at the next check
    nm.sessions.get('s1').valid = false; await age('s1');
    assert.equal(await me(c1), 401);
    // the email in NM Office no longer matches → ends
    nm.sessions.get('s4').email = 'someone.else@x.in'; await age('s4');
    assert.equal(await me(c4), 401);
    // Sign out in Books also signs out in NM Office
    nm.tickets.set('t5', { app: 'books', email: 't@x.in', sid: 's5' });
    const c5 = cookieOf(await land('t5'));
    await fetch(base + '/api/logout', { method: 'POST', headers: { Cookie: c5, 'X-Requested-With': 'nm-app', 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(nm.sessions.get('s5').valid, false); assert.equal(await me(c5), 401);
    // Books' own password sign-in still works, and is not followed
    nm.down = true;
    const P = client(); await P.login('t@x.in'); assert.equal((await P.get('/api/me')).status, 200);
  } finally {
    delete process.env.NM_OFFICE_URL; delete process.env.NM_OFFICE_SSO_KEY; srv.close();
  }
  assert.equal((await anon.get('/api/sso')).data.enabled, false); // off without the settings
});

test('2 Dec 2026: backup and restore — every table out, and back into an empty database', async () => {
  const pg = require('pg');
  const { exportAll, restoreAll } = require('../src/backup');
  const { applyMigrations } = require('../src/migrate');
  const src = await db.pool.connect();
  let data;
  try { data = await exportAll(src); } finally { src.release(); }
  assert.ok(!('sessions' in data.tables) && !('schema_migrations' in data.tables)); // no sign-in tokens
  for (const t of ['users', 'books', 'customers', 'sales', 'sale_items', 'payments', 'calls', 'feedback', 'refunds']) assert.ok(Array.isArray(data.tables[t]), t);
  assert.ok(data.tables.sales.length > 0 && data.migrations.includes('0001_init.sql'));
  const json = JSON.parse(JSON.stringify(data)); // as read back from the file

  const { NetlifyDB } = await import('@netlify/database-dev');
  const other = new NetlifyDB({ logger: () => {} });
  const pool = new pg.Pool({ connectionString: await other.start(), max: 1 });
  try {
    await applyMigrations(pool);
    const c = await pool.connect();
    try {
      const wrong = { ...json, migrations: [...json.migrations, '9999_future.sql'] };
      await assert.rejects(restoreAll(c, wrong), /migrations differ/);
      const counts = await restoreAll(c, json);
      for (const [t, rows] of Object.entries(data.tables)) {
        assert.equal(counts[t], rows.length, t);
        assert.equal(Number((await c.query(`SELECT COUNT(*) AS n FROM "${t}"`)).rows[0].n), rows.length, t);
      }
      const s1 = data.tables.sales[0], s2 = (await c.query('SELECT * FROM sales WHERE id = $1', [s1.id])).rows[0];
      assert.equal(s2.sale_no, s1.sale_no); assert.equal(String(s2.total_amount), String(s1.total_amount));
      // ids carry on after the restored ones
      const nextId = (await c.query(`INSERT INTO customers (code, name, phone) VALUES ('CX-RESTORE', 'After Restore', '9811122233') RETURNING id`)).rows[0].id;
      assert.ok(nextId > Math.max(...data.tables.customers.map(r => r.id)));
      // a database that holds data is refused unless --wipe
      await assert.rejects(restoreAll(c, json), /already holds data/);
      await restoreAll(c, json, { wipe: true });
      assert.equal((await c.query(`SELECT COUNT(*) AS n FROM customers WHERE phone = '9811122233'`)).rows[0].n, '0');
    } finally { c.release(); }
  } finally { await pool.end(); await other.stop(); }
});

test('2 Dec 2026: migrations run on a database that already holds data (from 0010 and from 0020)', async () => {
  const pg = require('pg'), fs = require('fs'), os = require('os'), path = require('path');
  const { applyMigrations, DEFAULT_DIR } = require('../src/migrate');
  const { fillEveryTable } = require('./support/fill');
  const { NetlifyDB } = await import('@netlify/database-dev');
  const files = fs.readdirSync(DEFAULT_DIR).filter(f => /^\d+_.*\.sql$/.test(f)).sort();
  for (const upTo of ['0010', '0020']) {
    const old = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-mig-'));
    for (const f of files.filter(f => f.slice(0, 4) <= upTo)) fs.copyFileSync(path.join(DEFAULT_DIR, f), path.join(old, f));
    const local = new NetlifyDB({ logger: () => {} });
    const pool = new pg.Pool({ connectionString: await local.start(), max: 1 });
    try {
      await applyMigrations(pool, old);
      const before = await fillEveryTable(pool); // rows in every table that exists at that point
      const sales = (await pool.query('SELECT id, total_amount FROM sales ORDER BY id')).rows;
      const applied = await applyMigrations(pool); // the rest, over the data
      assert.equal(applied.length, files.filter(f => f.slice(0, 4) > upTo).length, upTo);
      await applyMigrations(pool, undefined, () => {}, { schema: 'demo' }); // the practice copy too
      const emptied = { book_prices: '0014' }; // on purpose: fixed channel prices were replaced by discounts
      for (const [t, n] of Object.entries(before)) {
        if (emptied[t] && emptied[t] > upTo) continue;
        assert.ok(Number((await pool.query(`SELECT COUNT(*) AS n FROM "${t}"`)).rows[0].n) >= n, `${upTo}: rows lost in ${t}`);
      }
      assert.deepEqual((await pool.query('SELECT id, total_amount FROM sales ORDER BY id')).rows, sales, upTo);
    } finally { await pool.end(); await local.stop(); fs.rmSync(old, { recursive: true, force: true }); }
  }
});

test('2 Dec 2026: feedback links — hidden from search engines; the Admin switches one off (and on again)', async () => {
  const cust = await db.get(`SELECT id FROM customers WHERE name = 'First Customer'`);
  const r = ok(await A.post('/api/feedback/links', { customer_ids: [cust.id] }), 200);
  const token = r.links[cust.id];
  assert.ok(/^[A-Za-z0-9_-]{10,}$/.test(String(token)), JSON.stringify(r));
  const page = await fetch(`${base}/f/${token}`);
  assert.equal(page.status, 200); assert.match(page.headers.get('x-robots-tag'), /noindex/); assert.match(await page.text(), /name="robots" content="noindex"/);
  const pub = await fetch(`${base}/api/public/feedback/${token}`); assert.equal(pub.status, 200); assert.match(pub.headers.get('x-robots-tag'), /noindex/);
  const link = await db.get('SELECT id FROM feedback WHERE token = ?', [token]);
  assert.ok((await A.get(`/api/customers/${cust.id}`)).data.feedback_links.some(l => l.id === link.id && !l.switched_off_at));
  // only the Admin
  assert.equal((await M.post(`/api/feedback/${link.id}/switch-off`, {})).status, 403);
  ok(await A.post(`/api/feedback/${link.id}/switch-off`, {}), 200);
  const off = await fetch(`${base}/api/public/feedback/${token}`);
  assert.equal(off.status, 410); const body = await off.json(); assert.equal(body.off, true); assert.ok(!JSON.stringify(body).includes('First'));
  const post = await fetch(`${base}/api/public/feedback/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' }, body: JSON.stringify({ stars: 5 }) });
  assert.equal(post.status, 410);
  const after = (await A.get(`/api/customers/${cust.id}`)).data.feedback_links.find(l => l.id === link.id);
  assert.ok(after.switched_off_at); assert.equal(after.switched_off_by_name, 'Asha Admin');
  const log = (await db.all(`SELECT action FROM audit_events WHERE entity = 'feedback' AND entity_id = ?`, [String(link.id)])).map(x => x.action);
  assert.ok(log.includes('link_switched_off'), JSON.stringify(log));
  // a new link for this customer is a new one, not the switched-off one
  const again = ok(await A.post('/api/feedback/links', { customer_ids: [cust.id] }), 200);
  assert.notEqual(again.links[cust.id], token);
  ok(await A.post(`/api/feedback/${link.id}/switch-on`, {}), 200);
  assert.equal((await fetch(`${base}/api/public/feedback/${token}`)).status, 200);
});

test('2 Dec 2026: counts next to menu items — what is waiting for each person, worked out on the server', async () => {
  const before = (await T.get('/api/menu-counts')).data.calls || 0;
  ok(await T.post('/api/calls', { phone: '9811100001', customer_name: 'Count Lead', status: 'Answered', outcome: 'Follow-up', followup_date: '2026-11-16' }));
  ok(await T.post('/api/calls', { phone: '9811100002', customer_name: 'Later Lead', status: 'Answered', outcome: 'Follow-up', followup_date: '2026-11-20' }));
  const t = ok(await T.get('/api/menu-counts'), 200);
  assert.equal(t.calls, before + 1); // due today or overdue only, their own
  assert.ok(!('sales' in t) && !('stockcount' in t) && !('delivery' in t)); // nothing they act on there
  const m = ok(await M.get('/api/menu-counts'), 200);
  assert.ok(m.calls >= t.calls); // the Manager sees everyone's
  const d = ok(await D.get('/api/menu-counts'), 200);
  assert.ok(!('calls' in d) && !('customers' in d));
  // refunds to confirm and reviews waiting: Admin and Manager only, matching their pages
  const a = ok(await A.get('/api/menu-counts'), 200);
  assert.equal(a.sales || 0, (await A.get('/api/refunds/waiting')).data.length);
  assert.equal(a.customers || 0, (await A.get('/api/website-reviews')).data.counts.waiting);
  // Report Viewer acts on nothing
  const V = client(); await V.login('dv@x.in');
  assert.deepEqual(ok(await V.get('/api/menu-counts'), 200), {});
  assert.equal((await anon.get('/api/menu-counts')).status, 401);
});

test('2 Dec 2026: View only — the person reads the new access on the next request; changes are refused with "view-only"', async () => {
  const d = (await A.get('/api/access')).data;
  const g = JSON.parse(JSON.stringify(d.grid)); g.telesales.customers = 'view';
  ok(await A.send('PUT', '/api/access', { grid: g, reason: 'view-only check' }), 200);
  try {
    const me = (await T.get('/api/me')).data.user; assert.equal(me.perms.customers, 'view'); // what the menu and buttons are drawn from
    const cust = await db.get(`SELECT id FROM customers WHERE name = 'First Customer'`);
    const r = await T.post(`/api/customers/${cust.id}/messages`, { kind: 'feedback' });
    assert.equal(r.status, 403); assert.match(r.data.error, /view-only/);
    assert.equal((await T.post('/api/feedback/links', { customer_ids: [cust.id] })).status, 403);
  } finally {
    ok(await A.send('PUT', '/api/access', { grid: d.grid, reason: 'back' }), 200);
  }
});

test('3 Dec 2026: Hot leads only — on the calls list and on Follow-ups to make', async () => {
  ok(await T.post('/api/calls', { phone: '9811100011', customer_name: 'Hot One', status: 'Answered', outcome: 'Interested', hot_lead: true, followup_date: '2026-11-17' }));
  ok(await T.post('/api/calls', { phone: '9811100012', customer_name: 'Warm One', status: 'Answered', outcome: 'Interested', followup_date: '2026-11-17' }));
  const all = ok(await T.get('/api/calls'), 200).rows, hot = ok(await T.get('/api/calls?hot=1'), 200).rows;
  assert.ok(hot.length >= 1 && hot.length < all.length && hot.every(c => c.hot_lead));
  const fu = ok(await T.get('/api/calls/followups?hot=1'), 200).rows;
  assert.ok(fu.some(c => c.customer_name === 'Hot One') && fu.every(c => c.hot_lead));
  assert.ok(ok(await T.get('/api/calls/followups'), 200).rows.some(c => c.customer_name === 'Warm One'));
  const mfu = ok(await M.get('/api/calls/followups?hot=1'), 200).rows; // the Manager too, with or without a sales person
  assert.ok(mfu.every(c => c.hot_lead) && mfu.some(c => c.customer_name === 'Hot One'));
});

test('3 Dec 2026: targets and bonus — paid orders, steps, big-order extras, the bonus held, awards and results', async () => {
  // the Book Master's series and Nalla Malayalam (sets count as their books)
  const book = async (sku, category) => ok(await A.post('/api/books', { sku, name: sku, category, price: 100, opening_stock: 200 }));
  const s1a = await book('TG-S1A', 'Kuttivayana Series 1'), s1b = await book('TG-S1B', 'Kuttivayana Series 1');
  const s2a = await book('TG-S2A', 'Kuttivayana Series 2'), s3a = await book('TG-S3A', 'Kuttivayana Series 3');
  const n1 = await book('TG-NM1', 'Nalla Malayalam'), n2 = await book('TG-NM2', 'Nalla Malayalam');
  const pack = async (sku, items) => ok(await A.post('/api/books', { sku, name: sku, category: 'Kuttivayana', kind: 'Pack', price: 300, mrp: 300, items: items.map(b => ({ book_id: b.id, qty: 1 })) }));
  const kvs12 = await pack('TG-KVS12', [s1a, s1b, s2a]), nmb = await pack('TG-NMB', [n1, n2]), lib = await pack('TG-LIB', [n1, n2, s1a, s1b, s2a, s3a]);
  // the plan: start this month (the tests pin today to 16 Nov 2026)
  const plan = { start_month: '2026-11', default_target: 10, steps: [[2, 100], [4, 300], [6, 600]], extras: { two_series: 20, kvs_all: 40, nm_kvs: 50, library: 75 }, overdue_days: 30 };
  assert.equal((await M.send('PUT', '/api/targets/plan', plan)).status, 403);
  ok(await A.send('PUT', '/api/targets/plan', plan), 200);
  // a Tele-sales person with no target sees no race
  const P = client(); const pid = ok(await A.post('/api/users', { name: 'Priya Tele', email: 'p2@x.in', password: pw, role: 'telesales' })).id; await P.login('p2@x.in');
  assert.equal(ok(await P.get('/api/targets/me'), 200).race, null);
  // only the Admin sets targets, only for Tele-sales, only until the month ends
  assert.equal((await M.send('PUT', `/api/targets/${pid}/2026-11`, { orders: 6 })).status, 403);
  assert.equal((await A.send('PUT', `/api/targets/${pid}/2026-10`, { orders: 6 })).status, 400);
  assert.equal((await A.send('PUT', `/api/targets/${ids.manager}/2026-11`, { orders: 6 })).status, 400);
  ok(await A.send('PUT', `/api/targets/${pid}/2026-11`, { orders: 6 }), 200);
  assert.ok((await A.get('/api/targets?month=2026-11')).data.people.some(p => p.id === pid && p.target === 6));
  // orders: paid ones count; one per order, extras by the books inside
  let n = 0;
  const sell = async (items, { pay = true } = {}) => {
    const s = ok(await P.post('/api/sales', { customer_name: 'Race Customer ' + (++n), customer_phone: '97000' + String(10000 + n), address: 'House 3, Race Road', state: 'Kerala', location: 'Thrissur', pin: '680001', payment_method: 'UPI', amount_received: 0, items: items.map(b => ({ book_id: b.id, qty: 1 })) }));
    if (pay) ok(await P.post(`/api/sales/${s.id}/payments`, { amount: s.total_amount, method: 'UPI' }));
    return s;
  };
  await sell([s1a]);                  // a normal order: counts, no extra
  const o2 = await sell([kvs12]);     // two series: +20
  await sell([nmb, s3a]);             // Nalla Malayalam with a Kuttivayana series: +50
  const o4 = await sell([lib]);       // the complete library: +75
  const o5 = await sell([s2a], { pay: false }); // not paid yet: does not count
  let race = ok(await P.get('/api/targets/me'), 200).race;
  assert.equal(race.orders, 4); assert.equal(race.target, 6); assert.equal(race.step.orders, 4); assert.equal(race.bonus, 300);
  assert.equal(race.next_step.orders, 6); assert.equal(race.to_next, 2); assert.equal(race.earnings.next.amount, 300);
  assert.equal(race.extras_amount, 145); assert.equal(race.extras_count, 3);
  assert.deepEqual(race.badges.map(b => b.pct), [50]); assert.equal(race.streak, 1);
  assert.equal(race.hold, null); assert.equal(race.earnings.bonus, 300);
  // straight after a sale: the extra it earned, for that person only
  assert.deepEqual(ok(await P.get(`/api/targets/extra/${o4.id}`), 200).extra, { label: 'Complete library', amount: 75 });
  assert.equal(ok(await P.get(`/api/targets/extra/${o2.id}`), 200).extra.amount, 20);
  assert.equal(ok(await T.get(`/api/targets/extra/${o4.id}`), 200).extra, null);
  // a COD-style late payment counts in the month the order was placed
  ok(await P.post(`/api/sales/${o5.id}/payments`, { amount: o5.total_amount, method: 'Cash' }));
  race = (await P.get('/api/targets/me')).data.race; assert.equal(race.orders, 5); assert.deepEqual(race.badges.map(b => b.pct), [50, 75]);
  // money owed on an order older than 30 days holds the bonus
  const old = await sell([s1b], { pay: false });
  await db.run(`UPDATE sales SET sale_date = '2026-10-01' WHERE id = ?`, [old.id]);
  race = (await P.get('/api/targets/me')).data.race;
  assert.ok(race.hold && /older than 30 days/.test(race.hold.why)); assert.equal(race.earnings.bonus, 0); assert.equal(race.earnings.bonus_waiting, 300);
  // the board and awards: Admin and Manager
  assert.equal((await T.get('/api/targets/board')).status, 403);
  const board = ok(await M.get('/api/targets/board?month=2026-11'), 200);
  const row = board.rows.find(r => r.user_id === pid); assert.equal(row.orders, 5);
  const fast = board.suggestions.find(s => s.user_id === pid && s.kind === 'fastest_50'); assert.ok(fast, JSON.stringify(board.suggestions));
  ok(await M.post('/api/targets/awards', { user_id: pid, month: '2026-11', kind: 'fastest_50' }));
  assert.equal((await M.post('/api/targets/awards', { user_id: pid, month: '2026-11', kind: 'fastest_50' })).status, 400);
  ok(await A.post('/api/targets/awards', { user_id: pid, month: '2026-11', kind: 'zero_mistakes', note: 'Not one wrong address' }));
  const big = (await M.get('/api/targets/board?month=2026-11')).data.suggestions.find(s => s.user_id === pid && s.kind.startsWith('biggest_order'));
  ok(await M.post('/api/targets/awards/skip', { user_id: pid, month: '2026-11', kind: big.kind }));
  assert.ok(!(await M.get('/api/targets/board?month=2026-11')).data.suggestions.some(s => s.kind === big.kind || s.kind === 'fastest_50'));
  race = (await P.get('/api/targets/me')).data.race;
  assert.deepEqual(race.awards.map(a => a.title).sort(), ['Fastest to 50%', 'Zero mistakes']);
  // results: Report Viewer reads them; Tele-sales does not; Excel for those who can
  const V = client(); await V.login('dv@x.in');
  const res = ok(await V.get('/api/targets/results?month=2026-11'), 200);
  const mine = res.rows.find(r => r.user_id === pid);
  assert.equal(mine.orders, 5); assert.equal(mine.waiting, 300 + 145); assert.equal(mine.to_pay, 0); assert.equal(res.final, false);
  assert.equal((await V.get('/api/targets/board?month=2026-11')).status, 403);
  assert.equal((await T.get('/api/targets/results?month=2026-11')).status, 403);
  const x = await fetch(`${base}/api/targets/results.xlsx?month=2026-11`, { headers: { Cookie: A.cookie(), 'X-Requested-With': 'nm-app' } });
  assert.equal(x.status, 200); assert.match(x.headers.get('content-type'), /spreadsheetml/);
  // in the audit trail
  assert.ok(await db.get(`SELECT 1 FROM audit_events WHERE entity = 'target' AND action = 'target_set' AND entity_id = ?`, [pid]));
  assert.ok(await db.get(`SELECT 1 FROM audit_events WHERE entity = 'award' AND action = 'award_given'`));
});

test('3 Dec 2026: Feature use — counts by role (never by person), the report, suggestions and Mark as handled', async () => {
  const FU = require('../src/feature-use');
  await db.run('DELETE FROM feature_use');
  // the app sends counts; bad events are dropped and counts are capped
  ok(await T.post('/api/usage', { device: 'phone', events: [{ k: 'page', name: 'calls', n: 1, secs: 30 }, { k: 'page', name: 'calls', n: 0, secs: 15 },
    { k: 'click', name: 'calls', detail: 'Log a call', n: 1 }, { k: 'nope', name: 'calls', n: 1 }, { k: 'page', name: 'Calls; DROP', n: 1 }, { k: 'page', name: 'dashboard', n: 99999, secs: 1e9 }] }), 200);
  const rows = await db.all('SELECT * FROM feature_use ORDER BY kind, name');
  const calls = rows.find(x => x.kind === 'page' && x.name === 'calls');
  assert.equal(calls.role, 'telesales'); assert.equal(calls.device, 'phone'); assert.equal(calls.day, '2026-11-16'); assert.equal(Number(calls.secs), 45);
  assert.equal(Number(rows.find(x => x.name === 'dashboard').n), 1000);
  assert.ok(!rows.some(x => x.kind === 'nope' || /DROP/.test(x.name)));
  const cols = (await db.all(`SELECT column_name FROM information_schema.columns WHERE table_name = 'feature_use' AND table_schema = 'public'`)).map(c => c.column_name);
  assert.ok(!cols.some(c => /user|email|person|ip/.test(c)), 'no per-person column: ' + cols);
  assert.equal((await anon.post('/api/usage', { events: [{ k: 'page', name: 'calls', n: 1 }] })).status, 401);
  // the report: Admin, Manager and Report Viewer; not Tele-sales
  assert.equal((await T.get('/api/feature-use')).status, 403);
  const V = client(); await V.login('dv@x.in');
  assert.equal((await V.get('/api/feature-use?days=7')).status, 200);
  await FU.ingest(db, 'telesales', { device: 'desktop', events: [{ k: 'page', name: 'calls', n: 40, secs: 6000 }, { k: 'page', name: 'customers', n: 30, secs: 600 },
    { k: 'task_done', name: 's-form', n: 6, secs: 6 * 180 }, { k: 'task_left', name: 's-form', detail: 'Contact number', n: 5 },
    { k: 'field_error', name: 's-form', detail: 'PIN code', n: 12 }, { k: 'search', name: 'customers', n: 20, extra: 8 }, { k: 'bounce', name: 'calls', detail: 'customers', n: 25 }] });
  await FU.ingest(db, 'telesales', { device: 'phone', events: [{ k: 'task_done', name: 's-form', n: 5, secs: 5 * 400 }] });
  const r = ok(await M.get('/api/feature-use?days=7'), 200);
  assert.equal(r.features.find(f => f.key === 'calls').by_role.telesales.n, 41);
  assert.equal(r.features.find(f => f.key === 'calls').by_role.dispatch, null); // Dispatch cannot open Calls
  const sale = r.tasks.find(t => t.key === 's-form'); assert.equal(sale.label, 'Record a sale'); assert.equal(sale.done, 11); assert.equal(sale.left, 5);
  const keys = Object.values(r.suggestions).flat().map(x => x.key);
  for (const k of ['share:telesales:dashboard', 'left:s-form', 'stop:s-form:Contact number', 'ferr:s-form:PIN code', 'search:customers', 'bounce:calls:customers', 'phone:s-form']) assert.ok(keys.includes(k), `missing ${k} in ${keys.join(', ')}`);
  // Mark as handled: View is enough; hidden while the number stays within 25%
  const ferr = r.suggestions.forms.find(x => x.key === 'ferr:s-form:PIN code');
  assert.equal((await T.post('/api/feature-use/handled', { key: ferr.key, value: ferr.value })).status, 403);
  ok(await V.post('/api/feature-use/handled', { key: ferr.key, value: ferr.value }), 200);
  const again = async () => (await M.get('/api/feature-use?days=7')).data.suggestions.forms.find(x => x.key === ferr.key).handled;
  assert.equal(await again(), true);
  await FU.ingest(db, 'telesales', { device: 'desktop', events: [{ k: 'field_error', name: 's-form', detail: 'PIN code', n: 10 }] });
  assert.equal(await again(), false); // 22 vs 12: shown again
});

test('3 Dec 2026: duplicate warning — same contact number and books within 3 days; Save anyway; the Possible duplicates filter', async () => {
  const base = { customer_name: 'Dup Buyer', customer_phone: '9700000777', address: 'House 7, Temple Road', state: 'Kerala', location: 'Thrissur', pin: '680001', items: [{ book_id: maam.id, qty: 2 }] };
  const first = ok(await T.post('/api/sales', base));
  // the same order again is stopped with a pointer to the first one
  const r = await T.post('/api/sales', base);
  assert.equal(r.status, 409); assert.equal(r.data.code, 'POSSIBLE_DUPLICATE');
  assert.equal(r.data.duplicates[0].sale_no, first.sale_no); assert.match(r.data.error, new RegExp(first.sale_no));
  // different books, or a different number, is a new order
  ok(await T.post('/api/sales', { ...base, items: [{ book_id: maam.id, qty: 1 }] }));
  ok(await T.post('/api/sales', { ...base, customer_phone: '9700000778' }));
  // Save anyway saves it, and the Possible duplicates filter finds the pair
  const second = ok(await T.post('/api/sales', { ...base, confirm_duplicate: true }));
  const list = ok(await M.get('/api/sales?payment_status=duplicates&limit=200'), 200);
  const nos = list.rows.map(s => s.sale_no);
  assert.ok(nos.includes(first.sale_no) && nos.includes(second.sale_no), nos.join());
  // once one of them is cancelled, the pair is gone from the filter and a repeat is no longer a duplicate of it
  ok(await A.post(`/api/sales/${second.id}/cancel`, { reason: 'Duplicate' }), 200);
  const after = ok(await M.get('/api/sales?payment_status=duplicates&limit=200'), 200);
  assert.ok(!after.rows.some(s => s.sale_no === first.sale_no));
  // more than 3 days apart is not a duplicate
  await db.run(`UPDATE sales SET sale_date = '2026-11-10' WHERE id = ?`, [first.id]);
  ok(await T.post('/api/sales', base));
});

test('3 Dec 2026: the person who made a sale can change or cancel it until it is dispatched; the Admin any time', async () => {
  const s = ok(await T.post('/api/sales', { customer_name: 'Own Edit', customer_phone: '9700000881', address: 'House 8, Temple Road', state: 'Kerala', location: 'Thrissur', pin: '680001', items: [{ book_id: maam.id, qty: 1 }] }));
  const other = ok(await A.post('/api/sales', { channel: 'Tele-sales', customer_name: 'Not Mine', customer_phone: '9700000882', address: 'House 9, Temple Road', state: 'Kerala', location: 'Thrissur', pin: '680001', items: [{ book_id: maam.id, qty: 1 }] }));
  // their own open order: books, address and remarks can change, with a reason in the history
  ok(await T.patch(`/api/sales/${s.id}`, { reason: 'Customer wanted two', address: 'House 8A, Temple Road', items: [{ book_id: maam.id, qty: 2, unit_price: 250 }] }), 200);
  const ch = ok(await T.get(`/api/sales/${s.id}`), 200);
  assert.equal(ch.items[0].qty, 2); assert.equal(ch.address, 'House 8A, Temple Road');
  assert.ok(ch.history.some(h => h.action === 'changed' && h.reason === 'Customer wanted two'));
  assert.equal((await T.patch(`/api/sales/${s.id}`, { remarks: 'no reason' })).status, 400);
  // not the date or the sales person (they decide whose target it counts for), and not someone else's sale
  assert.equal((await T.patch(`/api/sales/${s.id}`, { reason: 'x', salesperson_id: ids.manager })).status, 403);
  assert.equal((await T.patch(`/api/sales/${s.id}`, { reason: 'x', sale_date: '2026-11-15' })).status, 403);
  assert.equal((await T.patch(`/api/sales/${other.id}`, { reason: 'x', remarks: 'mine?' })).status, 403);
  assert.equal((await D.patch(`/api/sales/${s.id}`, { reason: 'x', remarks: 'dispatch' })).status, 403);
  // once it is dispatched, only the Admin
  ok(await D.post(`/api/sales/${s.id}/status`, { status: 'Dispatched' }), 200);
  assert.equal((await T.patch(`/api/sales/${s.id}`, { reason: 'x', remarks: 'late' })).status, 422);
  ok(await A.patch(`/api/sales/${s.id}`, { reason: 'Admin note', remarks: 'late' }), 200);
  // "Delete" is Cancel with a reason such as Duplicate entry: the books go back to stock and it stays on record
  const dup = ok(await T.post('/api/sales', { customer_name: 'Own Edit', customer_phone: '9700000881', address: 'House 8A, Temple Road', state: 'Kerala', location: 'Thrissur', pin: '680001', items: [{ book_id: maam.id, qty: 3 }] }));
  const c = ok(await T.post(`/api/sales/${dup.id}/cancel`, { reason: 'Duplicate entry' }), 200);
  assert.equal(c.status, 'Cancelled'); assert.equal(c.cancel_reason, 'Duplicate entry');
});

test('3 Dec 2026: To pack, COD to collect (tick several, mark received) and the orders behind a day of the Dispatch report', async () => {
  const mk = (n, extra = {}) => T.post('/api/sales', { customer_name: `Pack ${n}`, customer_phone: `97000009${String(n).padStart(2, '0')}`, address: `House ${n}, Post Road`, state: 'Kerala', location: 'Kollam', pin: '691001', items: [{ book_id: maam.id, qty: 1 }], ...extra });
  const a = ok(await mk(1, { payment_method: 'COD', amount_received: 0 })), b = ok(await mk(2, { payment_method: 'COD', amount_received: 0 }));
  const c = ok(await mk(3, { payment_method: 'UPI', amount_received: 250 }));
  // To pack: Dispatch, Manager and Admin; not Tele-sales
  assert.equal((await T.get('/api/to-pack')).status, 403);
  const tp = ok(await D.get('/api/to-pack'), 200);
  const ra = tp.rows.find(r => r.id === a.id);
  assert.ok(ra && tp.rows.some(r => r.id === c.id)); assert.equal(ra.pin, '691001'); assert.equal(ra.district, 'Kollam'); assert.match(ra.books, /Maambazham/);
  assert.equal(ra.cod_due, a.total_amount); assert.equal(tp.rows.find(r => r.id === c.id).cod_due, 0);
  assert.ok(tp.counts.Confirmed >= 3);
  ok(await M.get('/api/to-pack?status=Packing'), 200);
  // send all three
  for (const s of [a, b, c]) ok(await D.post(`/api/sales/${s.id}/status`, { status: 'Dispatched' }), 200);
  assert.ok(!ok(await D.get('/api/to-pack'), 200).rows.some(r => r.id === a.id));
  // COD to collect: only the COD ones
  const cod = ok(await D.get('/api/cod-to-collect'), 200);
  assert.ok(cod.rows.some(r => r.id === a.id) && cod.rows.some(r => r.id === b.id)); assert.ok(!cod.rows.some(r => r.id === c.id));
  assert.equal(cod.rows.find(r => r.id === a.id).days, 0); assert.ok(!cod.methods.includes('COD'));
  assert.equal((await T.get('/api/cod-to-collect')).status, 403);
  assert.equal((await T.post('/api/cod-to-collect/paid', { ids: [a.id], method: 'Bank Transfer' })).status, 403);
  assert.equal((await D.post('/api/cod-to-collect/paid', { ids: [a.id], method: 'COD' })).status, 400);
  assert.equal((await D.post('/api/cod-to-collect/paid', { ids: [c.id], method: 'Bank Transfer' })).status, 422); // not a COD order
  // tick two and mark them received: each paid in full, with a payment and a history line
  const r = ok(await D.post('/api/cod-to-collect/paid', { ids: [a.id, b.id, c.id], method: 'Bank Transfer', note: 'India Post COD' }), 200);
  assert.deepEqual(r.done.map(x => x.id).sort(), [a.id, b.id].sort()); assert.equal(r.skipped.length, 1); assert.equal(r.total, a.total_amount + b.total_amount);
  const sa = ok(await M.get(`/api/sales/${a.id}`), 200);
  assert.equal(sa.balance, 0); assert.equal(sa.payment_status, 'Paid'); assert.equal(sa.payments.at(-1).note, 'India Post COD'); assert.equal(sa.payments.at(-1).method, 'Bank Transfer');
  assert.ok(sa.history.some(h => h.action === 'payment_recorded'));
  assert.ok(!ok(await D.get('/api/cod-to-collect'), 200).rows.some(x => x.id === a.id));
  // the orders behind a day of the Dispatch report
  const day = (await db.get(`SELECT to_char(at::timestamptz AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS d FROM stock_movements WHERE sale_id = ? AND type = 'Stock dispatched'`, [a.id])).d;
  const orders = ok(await D.get(`/api/dispatch-report/orders?date=${day}`), 200);
  assert.ok([a.id, b.id, c.id].every(id => orders.rows.some(o => o.id === id)));
  // a COD order sent more than 4 days ago and unpaid is late, and counts on the menu
  const late = ok(await mk(4, { payment_method: 'COD', amount_received: 0 }));
  ok(await D.post(`/api/sales/${late.id}/status`, { status: 'Dispatched' }), 200);
  await db.run(`UPDATE stock_movements SET at = '2026-11-01T10:00:00.000Z' WHERE sale_id = ? AND type = 'Stock dispatched'`, [late.id]);
  const l = ok(await D.get('/api/cod-to-collect'), 200).rows.find(x => x.id === late.id);
  assert.ok(l.late); assert.ok(l.days > 4);
  assert.ok(ok(await D.get('/api/menu-counts'), 200).cod >= 1);
});

test('6 Dec 2026: ISBN in the Book Master; the Amazon order upload (preview, add, stock from 1 Dec, re-upload moves orders on)', async () => {
  // ISBN: saved as typed, unique on its digits, searchable
  if (!(await db.get(`SELECT 1 FROM books WHERE sku = 'OTHER'`))) ok(await A.post('/api/books', { sku: 'OTHER', name: 'Other titles', price: 0 }));
  const p2 = ok(await A.post('/api/books', { sku: 'NMP2OCT2026', name: 'NM Part 2 (test)', price: 260, opening_stock: 50, isbn: '978-81-686875-1-6' }));
  assert.equal(p2.isbn, '978-81-686875-1-6');
  assert.equal((await A.post('/api/books', { sku: 'X-ISBN', name: 'Same ISBN', price: 10, isbn: '9788168687516' })).status, 409);
  assert.equal((await A.post('/api/books', { sku: 'X-ISBN', name: 'Bad ISBN', price: 10, isbn: '12345' })).status, 400);
  assert.ok(ok(await A.get('/api/books?q=9788168687516'), 200).some(b => b.id === p2.id));
  const kvs = ok(await A.post('/api/books', { sku: 'KVS1BUNDLEOCT2026', name: 'KVS 1 set (test)', kind: 'Pack', price: 360, items: [{ book_id: maam.id, qty: 1 }, { book_id: p2.id, qty: 1 }] }));
  const byIsbn = ok(await A.post('/api/books', { sku: 'ISBN-ONLY', name: 'Matched by ISBN', price: 150, opening_stock: 5, isbn: '978-81-945909-7-2' }));
  const looni = ok(await A.post('/api/books', { sku: 'LOONIDEC2026', name: 'Looni Enna Poochadaivam', category: 'Novels', price: 135, isbn: '978-81-686875-6-1' }));
  const stock = async id => (await db.get('SELECT on_hand, reserved FROM books WHERE id = ?', [id]));
  const m0 = await stock(maam.id), p0 = await stock(p2.id);

  const H = 'amazon-order-id\tmerchant-order-id\tpurchase-date\tlast-updated-date\torder-status\tfulfillment-channel\tsales-channel\torder-channel\turl\tship-service-level\tproduct-name\tsku\tasin\titem-status\tquantity\tcurrency\titem-price\titem-tax\tshipping-price\tshipping-tax\tgift-wrap-price\tgift-wrap-tax\titem-promotion-discount\tship-promotion-discount\tship-city\tship-state\tship-postal-code\tship-country\tpromotion-ids\tis-business-order\tpurchase-order-number\tprice-designation\tis-iba\torder-item-id\tis-prime';
  const L = (id, at, upd, status, name, sku, asin, qty, price, city = 'KOCHI') => [id, '', at, upd, status, 'Merchant', 'Amazon.in', '', '', 'Standard', name, sku, asin, '', qty, 'INR', price, '', '', '', '', '', '', '', city, 'KERALA', '682006', 'IN', '', 'false', '', '', 'false', '1', 'true'].join('\t');
  const file1 = [H,
    L('171-0000001-0000001', '2026-12-05T07:12:00+00:00', '2026-12-05T09:06:31+00:00', 'Pending - Waiting for Pick Up', 'Nalla Malayalam Kuttivayana Series 1', 'NML105', 'B0FDGJN6RK', 1, '360.0'),
    L('171-0000002-0000002', '2026-12-04T14:00:20+00:00', '2026-12-05T07:29:45+00:00', 'Shipped - Picked Up', 'Nalla Malayalam - Part 2', 'NML1003', '8194590973', 2, '520.0'),
    L('171-0000003-0000003', '2026-11-20T10:00:00+00:00', '2026-11-25T10:00:00+00:00', 'Shipped - Delivered to Buyer', 'Kuttivayana Series 1', 'NML105', 'B0FDGJN6RK', 1, '360.0'),
    L('171-0000004-0000004', '2026-11-22T10:00:00+00:00', '2026-12-04T08:11:34+00:00', 'Shipped - Returned to Seller', 'Looni Enna Poochadaivam', 'DE-T8SI-VQHJ', '8168687566', 2, '270.0'),
    L('171-0000005-0000005', '2026-11-28T04:17:01+00:00', '2026-11-30T18:59:04+00:00', 'Cancelled', 'Series 3', 'KS-MFKU-DFTC', '816868754X', 0, ''),
    L('171-0000006-0000006', '2026-12-03T05:00:00+00:00', '2026-12-03T06:00:00+00:00', 'Pending - Waiting for Pick Up', 'Some book', 'NEW-SKU', '8194590973', 1, '150.0'),
    L('171-0000006-0000006', '2026-12-03T05:00:00+00:00', '2026-12-03T06:00:00+00:00', 'Pending - Waiting for Pick Up', 'A book we do not know', 'MYSTERY', 'B000000000', 1, '99.0'),
  ].join('\n');
  // only Admin, Manager (Online uploads area)
  assert.equal((await T.post('/api/imports/amazon', { filename: 'a.txt', text: file1, dry_run: true })).status, 403);
  assert.equal((await A.post('/api/imports/amazon', { filename: 'a.txt', text: 'hello\tworld\n1\t2' })).status, 400);
  // preview: nothing saved
  const pre = ok(await M.post('/api/imports/amazon', { filename: 'a.txt', text: file1, dry_run: true }), 200);
  assert.equal(pre.in_file, 6); assert.equal(pre.added, 5); assert.equal(pre.cancelled_skipped, 1); assert.equal(pre.to_pack, 2);
  assert.equal(pre.amount, 360 + 520 + 360 + 270 + 249); assert.equal(pre.unknown.length, 1); assert.match(pre.unknown[0], /MYSTERY/);
  assert.equal(pre.rows.length, 6); assert.ok(pre.rows.find(r => r.order === '171-0000003-0000003').note.includes('history'));
  assert.equal((await db.get(`SELECT COUNT(*)::int AS n FROM sales WHERE platform_order_id LIKE '171-000000%'`)).n, 0);
  // save
  const s1 = ok(await M.post('/api/imports/amazon', { filename: 'a.txt', text: file1 }), 200);
  assert.equal(s1.added, 5); assert.equal(s1.saved, true);
  const sale = async id => M.get(`/api/sales/${(await db.get(`SELECT id FROM sales WHERE platform_order_id = ?`, [id])).id}`).then(r => r.data);
  const o1 = await sale('171-0000001-0000001');
  assert.equal(o1.status, 'Confirmed'); assert.equal(o1.customer_name, 'Amazon buyer'); assert.equal(o1.payment_status, 'Paid'); assert.equal(o1.payment_method, 'Amazon');
  assert.equal(o1.items[0].book_id, kvs.id); assert.equal(o1.platform_status, 'Pending - Waiting for Pick Up'); assert.ok(!o1.imported);
  const o2 = await sale('171-0000002-0000002');
  assert.equal(o2.status, 'Dispatched'); assert.equal(o2.items[0].book_id, p2.id); assert.equal(o2.items[0].qty, 2); assert.equal(o2.items[0].unit_price, 260);
  const o3 = await sale('171-0000003-0000003'); assert.equal(o3.status, 'Delivered'); assert.ok(o3.imported); // November: history
  const o4 = await sale('171-0000004-0000004'); assert.equal(o4.returned_amount, 270); assert.equal(o4.balance, 0); assert.equal(o4.returns.length, 1);
  const o6 = await sale('171-0000006-0000006');
  assert.deepEqual(o6.items.map(i => i.book_id).sort(), [byIsbn.id, (await db.get(`SELECT id FROM books WHERE sku = 'OTHER'`)).id].sort());
  // stock: the December pickup left (2 × Part 2), the waiting set is reserved (Maambazham + Part 2), November is untouched,
  // the Looni return of 4 Dec came back
  const m1 = await stock(maam.id), p1 = await stock(p2.id);
  assert.equal(m1.on_hand, m0.on_hand); assert.equal(m1.reserved, m0.reserved + 1);
  assert.equal(p1.on_hand, p0.on_hand - 2); assert.equal(p1.reserved, p0.reserved + 1);
  assert.equal((await stock(looni.id)).on_hand, 2);
  // To pack shows the waiting Amazon orders
  assert.ok(ok(await D.get('/api/to-pack'), 200).rows.some(r => r.id === o1.id && r.platform === 'Amazon'));
  // re-upload: the same file changes nothing
  const again = ok(await M.post('/api/imports/amazon', { filename: 'a.txt', text: file1 }), 200);
  assert.equal(again.added, 0); assert.equal(again.updated, 0); assert.equal(again.unchanged, 5);
  // a week later: 1 picked up, 2 delivered, 6 cancelled
  const file2 = [H,
    L('171-0000001-0000001', '2026-12-05T07:12:00+00:00', '2026-12-06T09:00:00+00:00', 'Shipped - Picked Up', 'Nalla Malayalam Kuttivayana Series 1', 'NML105', 'B0FDGJN6RK', 1, '360.0'),
    L('171-0000002-0000002', '2026-12-04T14:00:20+00:00', '2026-12-08T07:29:45+00:00', 'Shipped - Delivered to Buyer', 'Nalla Malayalam - Part 2', 'NML1003', '8194590973', 2, '520.0'),
    L('171-0000006-0000006', '2026-12-03T05:00:00+00:00', '2026-12-04T06:00:00+00:00', 'Cancelled', 'Some book', 'NEW-SKU', '8194590973', 0, ''),
  ].join('\n');
  const s2 = ok(await M.post('/api/imports/amazon', { filename: 'b.txt', text: file2 }), 200);
  assert.equal(s2.updated, 3); assert.equal(s2.added, 0);
  assert.equal((await sale('171-0000001-0000001')).status, 'Dispatched');
  assert.equal((await sale('171-0000002-0000002')).status, 'Delivered');
  const c6 = await sale('171-0000006-0000006'); assert.equal(c6.status, 'Cancelled'); assert.equal(c6.cancel_reason, 'Cancelled on Amazon');
  const m2 = await stock(maam.id), p3 = await stock(p2.id), i2 = await stock(byIsbn.id);
  assert.equal(m2.on_hand, m0.on_hand - 1); assert.equal(m2.reserved, m0.reserved);
  assert.equal(p3.on_hand, p0.on_hand - 3); assert.equal(p3.reserved, p0.reserved);
  assert.equal(i2.reserved, 0); assert.equal(i2.on_hand, 5);
  // the picked-up day is the day Amazon picked it up
  assert.equal((await db.get(`SELECT at FROM stock_movements WHERE sale_id = ? AND type = 'Stock dispatched' LIMIT 1`, [o1.id])).at.slice(0, 10), '2026-12-06');
  // history and the reminder
  const st = ok(await A.get('/api/imports/amazon'), 200);
  assert.equal(st.history.length, 3); assert.equal(st.history[0].updated, 3); assert.equal(st.due, false);
});

test('6 Dec 2026: Amazon upload takes several reports at once; old plain "Shipped" counts as delivered; Vith goes under Other titles', async () => {
  if (!(await db.get(`SELECT 1 FROM books WHERE sku = 'OTHER'`))) ok(await A.post('/api/books', { sku: 'OTHER', name: 'Other titles', price: 0 }));
  const H = 'amazon-order-id\tpurchase-date\tlast-updated-date\torder-status\tproduct-name\tsku\tasin\tquantity\titem-price\tship-city\tship-state\tship-postal-code';
  const L = (id, at, upd, status, name, sku, qty, price) => [id, at, upd, status, name, sku, '', qty, price, 'KOCHI', 'KERALA', '682006'].join('\t');
  const march = [H, L('402-0000001-0000001', '2026-03-10T05:00:00+00:00', '2026-03-12T05:00:00+00:00', 'Shipped', 'Vith - Jeeshma Krishnan [ വിത്ത് ] - 3000BC SCRIPT MUSEUM', 'NML004', 1, '145.0'),
    L('402-0000002-0000002', '2026-03-11T05:00:00+00:00', '2026-03-13T05:00:00+00:00', 'Shipped', 'Some other book', 'NML004', 1, '145.0')].join('\n');
  const nov1 = [H, L('402-0000003-0000003', '2026-11-10T05:00:00+00:00', '2026-11-11T05:00:00+00:00', 'Shipped', 'Recent', 'NML004', 1, '145.0')].join('\n');
  // the same order in a later report, now delivered: counted once, with the newer status
  const nov2 = [H, L('402-0000003-0000003', '2026-11-10T05:00:00+00:00', '2026-11-14T05:00:00+00:00', 'Shipped - Delivered to Buyer', 'Recent', 'NML004', 1, '145.0')].join('\n');
  const s = ok(await A.post('/api/imports/amazon', { files: [{ filename: 'mar.txt', text: march }, { filename: 'nov-a.txt', text: nov1 }, { filename: 'nov-b.txt', text: nov2 }] }), 200);
  assert.equal(s.in_file, 3); assert.equal(s.added, 3); assert.equal(s.unknown.length, 0);
  const get = async id => (await db.get(`SELECT s.status, i.title FROM sales s JOIN sale_items i ON i.sale_id = s.id WHERE s.platform_order_id = ?`, [id]));
  const v = await get('402-0000001-0000001');
  assert.equal(v.status, 'Delivered'); assert.equal(v.title, 'Vith – Jeeshma Krishnan');
  assert.equal((await get('402-0000003-0000003')).status, 'Delivered');
  assert.equal((await A.get('/api/imports/amazon')).data.history[0].file, '3 reports');
  // a recent plain "Shipped" stays Dispatched
  const recent = [H, L('402-0000004-0000004', '2026-11-12T05:00:00+00:00', '2026-11-13T05:00:00+00:00', 'Shipped', 'Recent 2', 'NML004', 1, '145.0')].join('\n');
  ok(await A.post('/api/imports/amazon', { filename: 'x.txt', text: recent }), 200);
  assert.equal((await get('402-0000004-0000004')).status, 'Dispatched');
});

test('12 Dec 2026: the daily dispatch report records what came back, and those books go back on stock', async () => {
  const one = ok(await A.post('/api/books', { sku: 'CB-1', name: 'Came back book', price: 100, opening_stock: 10 }));
  const two = ok(await A.post('/api/books', { sku: 'CB-2', name: 'Came back book 2', price: 100, opening_stock: 10 }));
  const set = ok(await A.post('/api/books', { sku: 'CB-SET', name: 'Came back set', kind: 'Pack', price: 180, items: [{ book_id: one.id, qty: 1 }, { book_id: two.id, qty: 1 }] }));
  const onHand = async id => (await db.get('SELECT on_hand FROM books WHERE id = ?', [id])).on_hand;
  const put = body => D.send('PUT', '/api/dispatch-report/day', { date: '2026-11-14', ...body });
  // 5 sent, 2 sets and 1 single came back: books back on stock (a set adds each of its books)
  const r = ok(await put({ items: [{ book_id: one.id, qty: 5 }], returned: [{ book_id: set.id, qty: 2 }, { book_id: one.id, qty: 1 }] }), 200);
  assert.equal(r.total, 5); assert.equal(r.returned, 3);
  assert.equal(await onHand(one.id), 13); assert.equal(await onHand(two.id), 12);
  const day = ok(await D.get('/api/dispatch-report/day?date=2026-11-14'), 200);
  assert.deepEqual(day.returned.map(x => [x.book_id, x.qty]).sort(), [[one.id, 1], [set.id, 2]].sort());
  // saving the same again changes nothing; lowering the set to 1 takes one of each back off
  ok(await put({ items: [{ book_id: one.id, qty: 5 }], returned: [{ book_id: set.id, qty: 2 }, { book_id: one.id, qty: 1 }] }), 200);
  assert.equal(await onHand(one.id), 13);
  ok(await put({ items: [{ book_id: one.id, qty: 5 }], returned: [{ book_id: set.id, qty: 1 }] }), 200);
  assert.equal(await onHand(one.id), 11); assert.equal(await onHand(two.id), 11);
  // the report shows it
  const rep = ok(await D.get('/api/dispatch-report?date_from=2026-11-14&date_to=2026-11-14'), 200);
  assert.equal(rep.returned, 1); assert.equal(rep.rows[0].back, 1);
  // a day with only returns is kept; clearing everything removes the returns and their stock
  ok(await put({ items: [], returned: [{ book_id: two.id, qty: 2 }] }), 200);
  assert.equal(await onHand(two.id), 12); assert.equal(await onHand(one.id), 10);
  const cleared = ok(await put({ items: [], returned: [] }), 200);
  assert.equal(cleared.removed, true); assert.equal(await onHand(two.id), 10);
  // only Dispatch, Manager and Admin
  assert.equal((await T.send('PUT', '/api/dispatch-report/day', { date: '2026-11-14', items: [], returned: [{ book_id: one.id, qty: 1 }] })).status, 403);
});

test('12 Dec 2026: business KPIs on the Dashboard — growth against the period before, repeat buyers, margin, month compare', async () => {
  const bk = ok(await A.post('/api/books', { sku: 'KPI-1', name: 'KPI book', price: 200, opening_stock: 50 }));
  ok(await A.send('PUT', `/api/books/${bk.id}/costs`, { printing: 50, packing: 10, postal: 40 }), 200);
  const who = { address: 'House 3, KPI Road', state: 'Kerala', location: 'Thrissur', pin: '680001' };
  const a = ok(await T.post('/api/sales', { customer_name: 'KPI One', customer_phone: '9890000001', ...who, items: [{ book_id: bk.id, qty: 1 }] }));
  await db.run(`UPDATE sales SET sale_date = '2026-11-05' WHERE id = ?`, [a.id]);
  const b = ok(await T.post('/api/sales', { customer_name: 'KPI One', customer_phone: '9890000001', ...who, items: [{ book_id: bk.id, qty: 1 }] }));
  const c = ok(await T.post('/api/sales', { customer_name: 'KPI Two', customer_phone: '9890000002', ...who, items: [{ book_id: bk.id, qty: 2 }] }));
  const tot = async id => Number((await db.get('SELECT total_amount FROM sales WHERE id = ?', [id])).total_amount);
  const k = ok(await M.get(`/api/dashboard/kpis?date_from=2026-11-10&date_to=2026-11-16&book_id=${bk.id}`), 200);
  assert.deepEqual(k.previous, { from: '2026-11-03', to: '2026-11-09' });
  assert.equal(k.group, 'day'); assert.equal(k.series.length, 7);
  assert.equal(k.growth.orders, 2); assert.equal(k.growth.net, (await tot(b.id)) + (await tot(c.id)));
  assert.equal(k.growth.new_customers, 1); assert.equal(k.growth.change.orders, 100);
  assert.equal(k.customers.repeat_buyers, 1); assert.equal(k.customers.repeat_rate, 50);
  assert.equal(k.profit.costed_share, 100); assert.ok(k.profit.margin > 0 && k.profit.margin < 100, String(k.profit.margin));
  assert.equal(k.forecast, null); // only for this month, unfiltered
  // whole months and month-to-date compare with the same days of the month before
  const m = ok(await M.get('/api/dashboard/kpis?date_from=2026-11-01&date_to=2026-11-16'), 200);
  assert.deepEqual(m.previous, { from: '2026-10-01', to: '2026-10-16' }); assert.ok(m.forecast && m.forecast.days === 30);
  const full = ok(await M.get('/api/dashboard/kpis?date_from=2026-10-01&date_to=2026-10-31'), 200);
  assert.deepEqual(full.previous, { from: '2026-09-01', to: '2026-09-30' });
  // reports area only
  assert.equal((await T.get('/api/dashboard/kpis')).status, 403);
  assert.equal((await M.get('/api/dashboard/kpis?date_from=2026-11-20&date_to=2026-11-01')).status, 400);
});

test('13 Dec 2026: the customer search finds a PIN or part of an address', async () => {
  const bk = ok(await A.post('/api/books', { sku: 'PIN-1', name: 'PIN search book', price: 100, opening_stock: 10 }));
  ok(await T.post('/api/sales', { customer_name: 'Pin Search', customer_phone: '9890000301', address: 'Thekkumkara House, Guruvayur Road, Kunnamkulam', state: 'Kerala', location: 'Thrissur', pin: '680503', items: [{ book_id: bk.id, qty: 1 }] }));
  const names = async q => (ok(await M.get('/api/customers?q=' + encodeURIComponent(q)), 200)).rows.map(c => c.name);
  assert.ok((await names('680503')).includes('Pin Search'));
  assert.ok((await names('6805')).includes('Pin Search'));
  assert.ok((await names('kunnamkulam')).includes('Pin Search'));
  assert.ok((await names('guruvayur road')).includes('Pin Search'));
  assert.ok(!(await names('Chowannur')).includes('Pin Search'));
});

test('18 Dec 2026: an order entered from Sales is linked to the call before it and completes the waiting follow-ups', async () => {
  const bk = ok(await A.post('/api/books', { sku: 'LINK-1', name: 'Call link book', price: 150, opening_stock: 20 }));
  const phone = '9890000411';
  const other = ok(await M.post('/api/calls', { phone, customer_name: 'Link Test', status: 'Not Answered', followup_date: '2026-11-17' })); // another person's call
  const call = ok(await T.post('/api/calls', { phone, status: 'Answered', outcome: 'Follow-up', followup_date: '2026-11-18' }));
  const before = ok(await M.get('/api/calls/report?date_from=2026-11-16&date_to=2026-11-16&by=person'), 200);
  const sale = ok(await T.post('/api/sales', { customer_name: 'Link Test', customer_phone: phone, address: 'House 9, Link Road', state: 'Kerala', location: 'Thrissur', pin: '680001', items: [{ book_id: bk.id, qty: 1 }] }));
  const c = await db.get('SELECT sale_id, outcome, followup_done_sale FROM calls WHERE id = ?', [call.id]);
  assert.equal(c.sale_id, sale.id); assert.equal(c.outcome, 'Follow-up'); assert.equal(c.followup_done_sale, sale.id);
  const o = await db.get('SELECT sale_id, followup_done_by, followup_done_sale FROM calls WHERE id = ?', [other.id]);
  assert.equal(o.sale_id, null); assert.equal(o.followup_done_by, call.id); assert.equal(o.followup_done_sale, null); // only the seller's call is linked; the call again already completed this one
  const after = ok(await M.get('/api/calls/report?date_from=2026-11-16&date_to=2026-11-16&by=person'), 200);
  assert.equal(after.total.converted, before.total.converted + 1);
  const fu = ok(await T.get('/api/calls/followups'), 200);
  assert.ok(!fu.rows.some(r => r.id === call.id));
  const listed = ok(await T.get(`/api/calls?customer_id=${call.customer_id}`), 200).rows.find(r => r.id === call.id);
  assert.equal(listed.sale_no, sale.sale_no); assert.equal(listed.followup_done_sale_no, sale.sale_no);
  // Cancelled: the link comes off and the follow-ups wait again.
  ok(await M.post(`/api/sales/${sale.id}/cancel`, { reason: 'Customer changed their mind' }), 200);
  const back = await db.get('SELECT sale_id, followup_done_sale FROM calls WHERE id = ?', [call.id]);
  assert.equal(back.sale_id, null); assert.equal(back.followup_done_sale, null);
  assert.ok(ok(await T.get('/api/calls/followups'), 200).rows.some(r => r.id === call.id));
});
