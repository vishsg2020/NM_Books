'use strict';
// Amazon order report (Seller Central → Reports → Fulfilment → All Orders, tab-separated .txt) → sales in the app. 6 Dec 2026.
// Used by the Online uploads page (src/routes/imports.js).
//
// Rules:
//   - one sale per Amazon order: channel Online, platform Amazon, the Amazon order ID as the Order ID; one line per item;
//     "Amazon buyer" with the city, state and PIN (Amazon does not share the buyer's name or phone); paid, method Amazon;
//   - the book or set: by Amazon SKU (SKU_MAP), else by ISBN (the ASIN is the ISBN-10 for some books), else by name;
//     anything else goes under "Other titles" and is listed in the summary;
//   - status: waiting for pickup → Confirmed (it shows in To pack); picked up, out for delivery or shipped → Dispatched;
//     delivered → Delivered; returning to seller → Dispatched (the Amazon status is shown on the order);
//     returned to seller → the books come back (a return, with the payment taken back by Amazon); cancelled → left out;
//   - stock: an order placed on or after STOCK_FROM (the day of the December stock count) reserves its books and takes
//     them off stock when it is picked up; an earlier one is kept as history and does not touch stock. A return that
//     reaches us on or after STOCK_FROM puts the books back either way. An order without enough stock is kept as history
//     and listed, so the next stock count can put it right;
//   - an order already in the app is not added again: its status moves on (never back), and stock follows. An order
//     Amazon cancels while it is still waiting is cancelled here too.
const crypto = require('crypto');
const { hashPassword } = require('./auth');
const { bad, today } = require('./util');
const { write } = require('./settings');
const { moveStock, saleStock } = require('./stock');
const { audit } = require('./audit');

const STOCK_FROM = '2026-12-01';
/** Amazon SKU → Book Master SKU. */
const SKU_MAP = {
  NML105: 'KVS1BUNDLEOCT2026', NMLBC003: 'KVS2BUNDLEOCT2026', 'KS-MFKU-DFTC': 'KVS3BUNDLENOV2026',
  NM003: 'NMCOMBOOCT2026', NML1003: 'NMP2OCT2026', 'DE-T8SI-VQHJ': 'LOONIDEC2026',
};
const NEED = ['amazon-order-id', 'purchase-date', 'order-status', 'product-name', 'sku', 'quantity', 'item-price'];
const RANK = { Confirmed: 0, Packing: 1, 'Ready to Dispatch': 2, Dispatched: 3, Delivered: 4 };
const OPEN = ['Confirmed', 'Packing', 'Ready to Dispatch'];

/** "2026-12-05T07:12:00+00:00" → the date and time in India. */
function ist(v) {
  const t = Date.parse(v); if (Number.isNaN(t)) return null;
  const d = new Date(t + 330 * 60000).toISOString();
  return { day: d.slice(0, 10), at: new Date(t).toISOString() };
}
/** Amazon SKUs of books we no longer sell: saved under Other titles with this name, without a warning. */
const KNOWN_OTHER = { NML004: 'Vith – Jeeshma Krishnan' };
/** What the app does with an Amazon status. Amazon's older reports leave a delivered order at plain "Shipped":
 *  past 30 days after the order that counts as delivered. */
function targetOf(status, orderDay = null) {
  const s = String(status || '').toLowerCase();
  if (s === 'shipped' && orderDay) { const d = new Date(today() + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 30); if (orderDay < d.toISOString().slice(0, 10)) return 'Delivered'; }
  if (s.startsWith('cancel')) return 'Cancelled';
  if (s.includes('returned to seller')) return 'Returned';
  if (s.includes('returning to seller')) return 'Returning';
  if (s.includes('delivered to buyer')) return 'Delivered';
  if (s.startsWith('shipped')) return 'Dispatched';
  return 'Confirmed'; // Pending, Pending - Waiting for Pick Up, Unshipped
}
/** ISBN-10 (an ASIN like 816868754X) → ISBN-13 digits. */
function isbn13(asin) {
  const a = String(asin || '').toUpperCase();
  if (!/^\d{9}[\dX]$/.test(a)) return null;
  const core = '978' + a.slice(0, 9);
  const sum = [...core].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0);
  return core + ((10 - (sum % 10)) % 10);
}

/** Several reports → orders: an order in more than one keeps the version from the report updated last. */
function readReports(texts) {
  const all = new Map(); const unreadable = [];
  for (const { name, text } of texts) {
    const r = readReport(text);
    for (const u of r.unreadable) unreadable.push(texts.length > 1 ? `${name}: ${u}` : u);
    for (const o of r.orders) { const had = all.get(o.id); if (!had || o.updated_at >= had.updated_at) all.set(o.id, o); }
  }
  return { orders: [...all.values()].sort((a, b) => (a.at < b.at ? -1 : 1)), unreadable };
}

/** The report's text → orders. Lines of one order are put together; cancelled lines (quantity 0) are dropped. */
function readReport(text) {
  const lines = String(text).replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) throw bad('This file is empty');
  const head = lines[0].split('\t').map(h => h.trim().toLowerCase());
  const missing = NEED.filter(h => !head.includes(h));
  if (missing.length) throw bad(`This is not an Amazon order report: it has no ${missing.join(', ')} column. In Seller Central open Reports → Fulfilment → All Orders and download the report as a .txt file.`);
  const col = Object.fromEntries(head.map((h, i) => [h, i]));
  const num = v => { const n = Number(String(v || '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };
  const orders = new Map(); const unreadable = [];
  for (const [i, line] of lines.slice(1).entries()) {
    const c = line.split('\t'); const g = k => (c[col[k]] ?? '').trim();
    const id = g('amazon-order-id');
    const when = ist(g('purchase-date'));
    if (!/^\d{3}-\d{7}-\d{7}$/.test(id) || !when) { unreadable.push(`line ${i + 2}`); continue; }
    let o = orders.get(id);
    if (!o) {
      o = { id, date: when.day, at: when.at, updated: (ist(g('last-updated-date')) || when).day, updated_at: (ist(g('last-updated-date')) || when).at,
        status: g('order-status'), city: g('ship-city'), state: g('ship-state'), pin: g('ship-postal-code'), business: g('is-business-order') === 'true', lines: [] };
      orders.set(id, o);
    }
    const qty = Math.round(num(g('quantity')));
    if (qty <= 0) continue;
    const price = num(g('item-price')) + num(g('shipping-price')) + num(g('gift-wrap-price')) - Math.abs(num(g('item-promotion-discount'))) - Math.abs(num(g('ship-promotion-discount')));
    o.lines.push({ sku: g('sku'), asin: g('asin'), name: g('product-name'), qty, total: Math.max(Math.round(price), 0) });
  }
  return { orders: [...orders.values()], unreadable };
}

/** Works out what the upload will do; with dry: false, does it. Returns the summary and one row per order. */
async function importAmazonOrders(db, user, orders, { dry = false, file = '' } = {}) {
  const sum = { file, in_file: orders.length, added: 0, updated: 0, unchanged: 0, cancelled_skipped: 0, already_typed: 0, amount: 0, we_get: 0, fees_missing: [],
    to_pack: 0, no_stock: [], unknown: [], first_date: null, last_date: null, saved: !dry, stock_from: STOCK_FROM, rows: [] };
  const books = await db.all(`SELECT b.id, b.sku, b.name, b.isbn, b.kind, b.on_hand, b.reserved, b.no_stock, COALESCE(c.amazon_fee, 0) AS fee, (c.book_id IS NOT NULL AND c.amazon_fee > 0) AS has_fee
    FROM books b LEFT JOIN book_costs c ON c.book_id = b.id`);
  const bySku = new Map(books.map(b => [b.sku.toLowerCase(), b]));
  const byIsbn = new Map(books.filter(b => b.isbn).map(b => [b.isbn.replace(/[^0-9Xx]/g, '').toUpperCase(), b]));
  const other = bySku.get('other');
  if (!other) throw bad('The Book Master has no "Other titles" entry (SKU OTHER). Add it, then upload again.');
  const { productKey } = require('./website-import');
  const NAME_KEY = { KVS1: 'KVS1BUNDLEOCT2026', KVS2: 'KVS2BUNDLEOCT2026', KVS3: 'KVS3BUNDLENOV2026', NMCOMBO: 'NMCOMBOOCT2026', NM1: 'NMP1OCT2026', NM2: 'NMP2OCT2026' };
  const match = l => {
    const m = SKU_MAP[l.sku] && bySku.get(SKU_MAP[l.sku].toLowerCase()); if (m) return m;
    const i = byIsbn.get(isbn13(l.asin) || '') || byIsbn.get(String(l.asin).toUpperCase()); if (i) return i;
    let k = productKey(l.name); if (/pack|part\s*1\s*&\s*2|1\s*&\s*2/i.test(l.name) && /part/i.test(l.name)) k = 'NMCOMBO';
    return (NAME_KEY[k] && bySku.get(NAME_KEY[k].toLowerCase())) || other;
  };
  // Stock that is free now, per single book, counting down as orders below take it.
  const free = new Map(books.filter(b => b.kind === 'Book' && !b.no_stock).map(b => [b.id, b.on_hand - b.reserved]));
  const packs = new Map();
  for (const r of await db.all('SELECT pack_id, book_id, qty FROM pack_items')) { if (!packs.has(r.pack_id)) packs.set(r.pack_id, []); packs.get(r.pack_id).push(r); }
  const parts = (bookId, qty) => (packs.get(bookId) || [{ book_id: bookId, qty: 1 }]).map(p => ({ book_id: p.book_id, qty: p.qty * qty })).filter(p => free.has(p.book_id));
  // One sale per Amazon order: a live one before a cancelled one.
  const existing = new Map();
  for (const r of await db.all(`SELECT id, sale_no, status, import_ref, platform_order_id, platform_status, total_amount, returned_amount, amount_received, refunded_amount
    FROM sales WHERE platform = 'Amazon' AND platform_order_id IS NOT NULL ORDER BY id`)) {
    const k = r.platform_order_id.toLowerCase(); const had = existing.get(k);
    if (!had || had.status === 'Cancelled') existing.set(k, r);
  }

  const plan = [];
  for (const o of orders) {
    const target = targetOf(o.status, o.date);
    const lines = o.lines.map(l => {
      if (KNOWN_OTHER[l.sku]) return { ...l, name: KNOWN_OTHER[l.sku], book: other };
      const b = match(l); const u = `${l.sku} (${l.name.split('|')[0].trim().slice(0, 60)})`; if (b === other && !sum.unknown.includes(u)) sum.unknown.push(u); return { ...l, book: b }; });
    const total = lines.reduce((a, l) => a + l.total, 0);
    const fee = lines.reduce((a, l) => a + l.qty * Number(l.book.fee || 0), 0);
    for (const l of lines) if (!l.book.has_fee && l.book !== other && !sum.fees_missing.includes(l.book.name)) sum.fees_missing.push(l.book.name);
    const row = { order: o.id, date: o.date, amazon_status: o.status, place: [o.city, o.state, o.pin].filter(Boolean).join(', '),
      books: lines.map(l => `${l.book === other ? l.name.slice(0, 40) : l.book.name}${l.qty > 1 ? ' × ' + l.qty : ''}`).join(', '), amount: total, fee, we_get: total - fee };
    const ex = existing.get(o.id.toLowerCase());
    if (ex && ex.status !== 'Cancelled' && ex.import_ref !== 'AMZ-' + o.id && ex.import_ref !== null) { sum.already_typed++; plan.push({ ...row, action: 'leave', note: `Already in the app as ${ex.sale_no}` }); continue; }
    if (ex && ex.status !== 'Cancelled') {
      const ch = changeOf(ex, target, o);
      if (!ch) { sum.unchanged++; plan.push({ ...row, sale_no: ex.sale_no, action: 'same', note: ex.platform_status !== o.status ? 'Amazon status updated' : 'No change', o, ex, target, quiet: ex.platform_status !== o.status }); continue; }
      sum.updated++; plan.push({ ...row, sale_no: ex.sale_no, action: 'update', note: ch, o, ex, target });
      continue;
    }
    if (target === 'Cancelled' || !lines.length) { sum.cancelled_skipped++; plan.push({ ...row, action: 'skip', note: 'Cancelled on Amazon: left out' }); continue; }
    if (!total) { sum.cancelled_skipped++; plan.push({ ...row, action: 'skip', note: 'No price in the report: left out' }); continue; }
    let tracked = o.date >= STOCK_FROM;
    if (tracked) {
      const need = new Map();
      for (const l of lines) for (const p of parts(l.book.id, l.qty)) need.set(p.book_id, (need.get(p.book_id) || 0) + p.qty);
      const short = [...need].filter(([id, q]) => free.get(id) < q);
      if (short.length) { tracked = false; sum.no_stock.push(`${o.id}: ${short.map(([id, q]) => `${books.find(b => b.id === id).name} (${free.get(id)} free, ${q} needed)`).join(', ')}`); }
      else for (const [id, q] of need) free.set(id, free.get(id) - q);
    }
    if (tracked && target === 'Confirmed') sum.to_pack++;
    sum.added++; sum.amount += total; sum.we_get += total - fee;
    if (!sum.first_date || o.date < sum.first_date) sum.first_date = o.date;
    if (!sum.last_date || o.date > sum.last_date) sum.last_date = o.date;
    plan.push({ ...row, action: 'add', note: `${{ Confirmed: 'To pack', Dispatched: 'Picked up', Delivered: 'Delivered', Returning: 'Returning to us', Returned: 'Came back' }[target]}${tracked ? '' : ' · history, stock not changed'}`, o, lines, target, tracked, total });
  }
  sum.rows = plan.map(({ o, ex, lines, ...r }) => r);
  if (dry) return sum;

  // An inactive account that holds Amazon's sales.
  await db.tx(async t => {
    let amz = await t.get(`SELECT id FROM users WHERE lower(email) = 'amazon@imported.invalid'`);
    if (!amz) amz = await t.get(`INSERT INTO users (name, email, password_hash, role, active) VALUES ('Amazon upload', 'amazon@imported.invalid', ?, 'online', 0) RETURNING id`, [hashPassword(crypto.randomBytes(24).toString('base64url'))]);
    // History (no stock, no return) goes in a few bulk inserts, so a year of orders saves within the server's time limit.
    const bulk = plan.filter(p => p.action === 'add' && !p.tracked && p.target !== 'Returned');
    if (bulk.length) await addHistory(t, user, amz.id, bulk);
    for (const p of plan) {
      if (p.action === 'add' && bulk.includes(p)) continue;
      if (p.action === 'add') await addOrder(t, user, amz.id, p);
      else if (p.action === 'update') await advance(t, user, p.ex, p.target, p.o);
      else if (p.action === 'same' && p.quiet) await t.run('UPDATE sales SET platform_status = ?, updated_at = now_iso() WHERE id = ?', [p.o.status, p.ex.id]);
    }
    const record = { on: today(), by: user.name || null, file: String(file).slice(0, 120), in_file: sum.in_file,
      added: sum.added, updated: sum.updated, amount: sum.amount, we_get: sum.we_get, first_date: sum.first_date, last_date: sum.last_date };
    await write(t, 'amazon_upload', record);
    await t.run(`INSERT INTO audit_events (user_id, entity, action, after_json) VALUES (?,?,?,?)`, [user.id, 'import', 'amazon_orders_imported', JSON.stringify(record)]);
  });
  return sum;
}

/** What an upload changes on an order already in the app, in words; null when nothing. Status only moves on. */
function changeOf(s, target, o) {
  if (target === 'Cancelled') return OPEN.includes(s.status) ? 'Cancelled on Amazon: cancel it here' : null;
  if (target === 'Returned') return s.returned_amount < s.total_amount ? 'Came back to us: record the return' : null;
  const want = target === 'Returning' ? 'Dispatched' : target;
  return RANK[want] > (RANK[s.status] ?? 99) ? `${s.status} → ${want}` : null;
}

const addressOf = o => [o.city, o.state].filter(Boolean).join(', ') + (o.pin ? ' ' + o.pin : '');
/** One line per book; a book not in the Book Master goes under Other titles with Amazon's name for it. */
function itemsOf(lines) {
  const merged = new Map();
  for (const l of lines) {
    const title = l.book.no_stock ? (l.name.split(/\s*[|[]/)[0].trim() || l.sku).slice(0, 120) : null;
    const k = `${l.book.id}|${title || ''}`.toLowerCase();
    const m = merged.get(k) || { book: l.book, qty: 0, total: 0, title }; m.qty += l.qty; m.total += l.total; merged.set(k, m);
  }
  return [...merged.values()].map(m => ({ ...m, unit: Math.round(m.total / m.qty) }));
}

async function addHistory(t, user, amzId, list) {
  const W = require('./website-import');
  let n = await W.reserve(t, 'sale_number_seq', list.length);
  const STATUS = { Delivered: 'Delivered', Dispatched: 'Dispatched', Returning: 'Dispatched', Confirmed: 'Confirmed' };
  const saved = await W.insertMany(t, 'sales', ['sale_no', 'sale_date', 'channel', 'salesperson_id', 'customer_name', 'address', 'platform', 'platform_order_id', 'platform_status', 'status',
    'total_amount', 'amount_received', 'payment_method', 'payment_status', 'remarks', 'import_ref', 'created_by', 'created_at'],
  list.map(({ o, total }) => ['S-' + String(n++).padStart(6, '0'), o.date, 'Online', amzId, 'Amazon buyer', addressOf(o), 'Amazon', o.id, o.status, null,
    total, total, 'Amazon', 'Paid', `Amazon order ${o.id}${o.business ? ' (business order)' : ''}. Ship to ${addressOf(o)}.`, 'AMZ-' + o.id, user.id, o.at]).map((r, i) => { r[9] = STATUS[list[i].target]; return r; }),
  'RETURNING id, import_ref');
  const id = new Map(saved.map(r => [r.import_ref, r.id]));
  await W.insertMany(t, 'sale_items', ['sale_id', 'book_id', 'qty', 'unit_price', 'line_total', 'title'],
    list.flatMap(({ o, lines }) => itemsOf(lines).map(m => [id.get('AMZ-' + o.id), m.book.id, m.qty, m.unit, m.total, m.title])));
  await W.insertMany(t, 'payments', ['sale_id', 'amount', 'method', 'paid_on', 'note', 'user_id'],
    list.map(({ o, total }) => [id.get('AMZ-' + o.id), total, 'Amazon', o.date, 'Paid on Amazon', user.id]));
}

async function addOrder(t, user, amzId, p) {
  const { o, lines, target, tracked, total } = p;
  const { n } = await t.get(`SELECT nextval('sale_number_seq') AS n`);
  const address = addressOf(o);
  const s = await t.get(`INSERT INTO sales (sale_no, sale_date, channel, salesperson_id, customer_name, address, platform, platform_order_id, platform_status, status,
      total_amount, amount_received, payment_method, payment_status, remarks, import_ref, created_by, created_at)
    VALUES (?,?,'Online',?, 'Amazon buyer', ?, 'Amazon', ?, ?, 'Confirmed', ?, ?, 'Amazon', 'Paid', ?, ?, ?, ?) RETURNING id, sale_no`,
  ['S-' + String(n).padStart(6, '0'), o.date, amzId, address, o.id, o.status, total, total,
    `Amazon order ${o.id}${o.business ? ' (business order)' : ''}. Ship to ${address}.`, tracked ? null : 'AMZ-' + o.id, user.id, o.at]);
  for (const m of itemsOf(lines)) await t.run('INSERT INTO sale_items (sale_id, book_id, qty, unit_price, line_total, title) VALUES (?,?,?,?,?,?)', [s.id, m.book.id, m.qty, m.unit, m.total, m.title]);
  // The few rupees a rounded unit price leaves are kept in the total as paid.
  await t.run('INSERT INTO payments (sale_id, amount, method, paid_on, note, user_id) VALUES (?,?,?,?,?,?)', [s.id, total, 'Amazon', o.date, 'Paid on Amazon', user.id]);
  if (tracked) for (const it of await saleStock(t, s.id)) await moveStock(t, { bookId: it.book_id, type: 'Stock reserved', qty: it.qty, saleId: s.id, user, note: 'Amazon order' });
  await audit(t, user, 'sale', s.id, 'created', null, { sale_no: s.sale_no, channel: 'Online', platform: 'Amazon', total_amount: total, status: 'Confirmed', from: 'Amazon upload' });
  if (target !== 'Confirmed') await advance(t, user, { id: s.id, sale_no: s.sale_no, status: 'Confirmed', import_ref: tracked ? null : 'AMZ-' + o.id, total_amount: total, returned_amount: 0, amount_received: total, refunded_amount: 0 }, target, o);
  else await t.run('UPDATE sales SET platform_status = ? WHERE id = ?', [o.status, s.id]);
}

/** Moves an order on to what Amazon says. Stock moves only for an order the app tracks (no import_ref). */
async function advance(t, user, s, target, o) {
  const tracked = !s.import_ref;
  const cur = await t.get('SELECT * FROM sales WHERE id = ? FOR UPDATE', [s.id]);
  await t.run('UPDATE sales SET platform_status = ?, updated_at = now_iso() WHERE id = ?', [o.status, s.id]);
  if (target === 'Cancelled') {
    if (!OPEN.includes(cur.status)) return;
    await t.run(`UPDATE sales SET status = 'Cancelled', cancel_reason = 'Cancelled on Amazon' WHERE id = ?`, [s.id]);
    if (tracked) for (const it of await saleStock(t, s.id)) await moveStock(t, { bookId: it.book_id, type: 'Reservation released', qty: it.qty, saleId: s.id, user, note: 'Cancelled on Amazon' });
    await audit(t, user, 'sale', s.id, 'cancelled', { status: cur.status }, { status: 'Cancelled' }, 'Cancelled on Amazon');
    return;
  }
  const want = target === 'Delivered' ? 'Delivered' : (target === 'Confirmed' ? 'Confirmed' : 'Dispatched');
  if (RANK[want] > (RANK[cur.status] ?? 99)) {
    await t.run('UPDATE sales SET status = ? WHERE id = ?', [want, s.id]);
    await audit(t, user, 'sale', s.id, 'status_changed', { status: cur.status }, { status: want }, 'Amazon upload');
    if (tracked && RANK[cur.status] < RANK.Dispatched && RANK[want] >= RANK.Dispatched) {
      for (const it of await saleStock(t, s.id)) await moveStock(t, { bookId: it.book_id, type: 'Stock dispatched', qty: it.qty, saleId: s.id, user, note: 'Picked up by Amazon' });
      // The day Amazon picked it up: the report's last update while it is "picked up", else the day after the order.
      const day = target === 'Dispatched' ? o.updated_at : new Date(Math.min(Date.parse(o.at) + 864e5, Date.now())).toISOString();
      await t.run(`UPDATE stock_movements SET at = ? WHERE sale_id = ? AND type = 'Stock dispatched'`, [day, s.id]);
    }
  }
  if (target === 'Returned') await returned(t, user, s.id, o);
}

/** Returned to seller: the books come back (into stock when they reach us on or after STOCK_FROM); Amazon takes the payment back. */
async function returned(t, user, saleId, o) {
  const s = await t.get('SELECT * FROM sales WHERE id = ? FOR UPDATE', [saleId]);
  if (s.returned_amount >= s.total_amount) return;
  const items = await t.all(`SELECT i.id, i.book_id, i.unit_price, i.line_total,
      i.qty - COALESCE((SELECT SUM(ri.qty) FROM sale_return_items ri WHERE ri.item_id = i.id), 0) AS left FROM sale_items i WHERE i.sale_id = ? ORDER BY i.id`, [saleId]);
  const amount = s.total_amount - s.returned_amount;
  const back = s.amount_received - s.refunded_amount;
  const on = o.updated < s.sale_date ? s.sale_date : o.updated;
  const r = await t.get(`INSERT INTO sale_returns (sale_id, received_on, reason, note, amount, charges, refund_due, refund_status, user_id)
    VALUES (?,?,?,?,?,false,?,?,?) RETURNING id`, [saleId, on, 'Not delivered — came back from the courier', 'Amazon: returned to seller', amount, back, back > 0 ? 'Refunded' : 'No refund', user.id]);
  for (const it of items) {
    if (it.left <= 0) continue;
    await t.run('INSERT INTO sale_return_items (return_id, item_id, qty, damaged, amount) VALUES (?,?,?,0,?)', [r.id, it.id, it.left, it.left * it.unit_price]);
    if (on >= STOCK_FROM) {
      const parts = await t.all(`SELECT COALESCE(pi.book_id, b.id) AS book_id, COALESCE(pi.qty, 1) AS per FROM books b LEFT JOIN pack_items pi ON pi.pack_id = b.id WHERE b.id = ? AND NOT b.no_stock ORDER BY 1`, [it.book_id]);
      for (const p of parts) await moveStock(t, { bookId: p.book_id, type: 'Stock returned', qty: it.left * p.per, saleId, note: `Return on ${s.sale_no} (Amazon)`, user });
    }
  }
  if (back > 0) await t.run('INSERT INTO refunds (sale_id, return_id, amount, method, refunded_on, reference, note, user_id) VALUES (?,?,?,?,?,?,?,?)', [saleId, r.id, back, 'Other', on, 'Amazon', 'Amazon refunded the buyer and took the payment back', user.id]);
  const { paymentStatus } = require('./routes/sales');
  await t.run('UPDATE sales SET returned_amount = total_amount, refunded_amount = amount_received, payment_status = ?, updated_at = now_iso() WHERE id = ?', [paymentStatus(0, 0, s.payment_method), saleId]);
  await audit(t, user, 'sale', saleId, 'return_recorded', { returned_amount: s.returned_amount }, { return_id: r.id, amount, from: 'Amazon upload' });
}

module.exports = { readReport, readReports, importAmazonOrders, targetOf, isbn13, STOCK_FROM, SKU_MAP };
