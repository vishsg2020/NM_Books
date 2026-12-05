// Online uploads: the website's order export once a month, and Amazon's order report once a week (6 Dec 2026).
import { api, get, esc, html, raw, inr, fmtDate, fmtStamp, table, toast, canEdit, setQuery } from '../core.js';

const n = v => Number(v || 0).toLocaleString('en-IN');
async function fileBody(file) {
  if (file.size > 4 * 1024 * 1024) throw new Error('This file is larger than 4 MB. Export a shorter period from the website.');
  if (/\.csv$/i.test(file.name) || file.type === 'text/csv') return { filename: file.name, csv: await file.text() };
  if (!/\.xlsx$/i.test(file.name)) throw new Error('Choose a .csv or .xlsx file');
  const bytes = new Uint8Array(await file.arrayBuffer()); let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return { filename: file.name, xlsx: btoa(bin) };
}

function summary(s) {
  const dup = s.already_imported + s.already_in_app;
  const row = (l, v, note = '') => `<dt>${esc(l)}</dt><dd>${esc(v)}${note ? ` <span class="muted small">${esc(note)}</span>` : ''}</dd>`;
  return `<dl class="totals">
    ${row('Orders in the file', n(s.in_file))}
    ${row('Duplicates, ignored', n(dup), dup ? `${n(s.already_imported)} uploaded before, ${n(s.already_in_app)} already entered in the app for the same phone number` : '')}
    ${row('Not paid on the website, left out', n(s.not_paid), Object.entries(s.not_paid_by_status).map(([k, v]) => `${k} ${v}`).join(', '))}
    ${s.refunded ? row('Fully refunded, left out', n(s.refunded)) : ''}
    ${row(s.saved ? 'Orders added' : 'New orders to add', n(s.imported), s.imported ? `${inr(s.amount)}${s.first_date ? `, ${fmtDate(s.first_date)} to ${fmtDate(s.last_date)}` : ''}` : '')}
    ${s.simple ? row('Book worked out from the amount', n(s.guessed), s.other_titles ? `${n(s.other_titles)} more could not be matched and go under "Other titles"` : '') : row('New customers', n(s.new_customers))}
  </dl>
  ${s.simple ? '<p class="muted small">This file has no phone number, address or item list. The orders are saved with the customer name and email only: they are not added to the Customers list, and the book is taken from the amount where exactly one book or set has that website price.</p>' : ''}
  ${s.other_titles && !s.simple ? `<p class="muted small">${n(s.other_titles)} item${s.other_titles === 1 ? ' was' : 's were'} not recognised and will sit under "Other titles".</p>` : ''}
  ${s.unreadable.length ? `<div class="notice warn">Could not be read and left out: ${esc(s.unreadable.join('; '))}</div>` : ''}
  ${s.other_amount.length ? `<details><summary>${n(s.other_amount.length)} ignored as duplicates although the amount differs</summary><ul>${s.other_amount.map(o => `<li>Website order ${esc(o.order)} (${esc(fmtDate(o.date))}, ${inr(o.amount)}) matches ${o.matches.map(m => `${esc(m.sale_no)} (${esc(fmtDate(m.date))}, ${inr(m.amount)})`).join(', ')}</li>`).join('')}</ul></details>` : ''}
  ${Object.keys(s.by_product).length ? `<p class="muted small">Copies: ${esc(Object.entries(s.by_product).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', '))}.</p>` : ''}`;
}

const TABS = [['website', 'Website'], ['amazon', 'Amazon']];
export async function render(page, { query = {} } = {}) {
  const tab = query.tab === 'amazon' ? 'amazon' : 'website';
  const [w, a] = await Promise.all([get('/api/imports/website'), get('/api/imports/amazon')]);
  const due = { website: w.due, amazon: a.due };
  page.innerHTML = `<div class="page-head"><div><h1>Online uploads</h1><div class="sub">Orders from the website and from Amazon come in by uploading their order files here.</div></div></div>
    <div class="chips" role="tablist" aria-label="Upload">${TABS.map(([k, l]) => `<button class="chip${k === tab ? ' on' : ''}" type="button" role="tab" aria-selected="${k === tab}" data-tab="${k}">${l}${due[k] ? ' <b>due</b>' : ''}</button>`).join('')}</div>
    <div id="up-body"></div>`;
  page.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => { setQuery({ tab: b.dataset.tab === 'website' ? '' : b.dataset.tab }); render(page, { query: { tab: b.dataset.tab } }); }));
  const body = page.querySelector('#up-body');
  if (tab === 'amazon') return amazon(body, a, () => render(page, { query: { tab } }));
  return website(body, w, () => render(page, { query: { tab } }));
}

async function website(page, d, again) {
  page.innerHTML = html`<p class="muted">Once a month, upload the order file from the website. Orders already in the app are ignored.</p>
    ${raw(d.due ? `<div class="notice warn"><strong>Upload due.</strong> The website orders for ${esc(d.month)} have not been uploaded yet.</div>`
      : `<div class="notice info">Done for this month: uploaded on ${esc(fmtDate(d.last.on))}${d.last.by ? ` by ${esc(d.last.by)}` : ''}. The next reminder appears on the 1st.</div>`)}
    <section class="panel"><h2>Upload</h2>
      <ol>
        <li>On the website, open the order export and download the orders from ${esc(fmtDate(d.month_from))} to today as CSV (Excel also works). A longer period is fine: repeats are ignored.</li>
        <li>Choose the file here and press Check file. Nothing is saved yet.</li>
        <li>Read the summary, then press Add the orders.</li>
      </ol>
      <form id="wi-form" novalidate>
        <div class="field"><label for="wi-file">Order file (.csv or .xlsx)</label><input id="wi-file" name="file" type="file" accept=".csv,.xlsx,text/csv"></div>
        <div class="btn-row"><button class="btn primary" type="submit">Check file</button></div>
      </form>
      <div id="wi-out" aria-live="polite"></div>
    </section>
    <section class="panel"><h2>Earlier uploads</h2>
      ${raw(table([
        { label: 'When', cell: r => esc(fmtStamp(r.at)) },
        { label: 'By', cell: r => esc(r.by || '—') },
        { label: 'File', cell: r => esc(r.file || '—') },
        { label: 'Orders in file', cls: 'num', cell: r => (r.in_file === null ? '—' : n(r.in_file)) },
        { label: 'Added', cls: 'num', cell: r => n(r.imported) },
        { label: 'Amount', cls: 'num', cell: r => inr(r.amount) },
      ], d.history, { empty: 'No uploads yet' }))}</section>
    <p class="muted small">Uploaded orders are saved as Online / Website sales, paid by card and delivered. They do not reserve or reduce stock; record the stock that left under Stock movements, or enter a website order by hand with Record a sale when it should go through packing and dispatch.</p>`;
  // View only: the history and reminder stay, the upload goes.
  if (!canEdit('webimport')) { page.querySelector('#wi-form')?.closest('.panel')?.remove(); return; }
  const form = page.querySelector('#wi-form'); const out = page.querySelector('#wi-out'); let body = null;
  const ev = (name, more) => window.dispatchEvent(new CustomEvent(name, { detail: { id: 'wi-form', el: form, ...more } }));
  ev('nm:form-open'); // Feature use: the upload is timed from opening the page to adding the orders
  const fail = err => { out.innerHTML = `<div class="notice error">${esc(err.message || 'Something went wrong')}</div>`; };
  form.addEventListener('submit', async e => {
    e.preventDefault(); const file = form.elements.file.files[0]; body = null;
    if (!file) return fail(new Error('Choose the file downloaded from the website'));
    out.innerHTML = '<p class="muted">Checking the file…</p>';
    try {
      body = await fileBody(file);
      const s = await api('POST', '/api/imports/website', { ...body, dry_run: true });
      out.innerHTML = `<h3>${esc(file.name)}</h3>${summary(s)}<div class="btn-row"><button class="btn primary" type="button" id="wi-go">${s.imported ? `Add the ${n(s.imported)} order${s.imported === 1 ? '' : 's'}` : 'Mark this month as done'}</button></div>`;
    } catch (err) { fail(err); }
  });
  form.elements.file.addEventListener('change', () => { out.innerHTML = ''; body = null; });
  out.addEventListener('click', async e => {
    const b = e.target.closest('#wi-go'); if (!b || !body) return;
    b.disabled = true;
    try {
      const s = await api('POST', '/api/imports/website', body);
      ev('nm:form-saved');
      toast(s.imported ? `${n(s.imported)} website order${s.imported === 1 ? '' : 's'} added` : 'No new orders; this month is marked as done');
      await again();
      document.querySelector('#wi-out').innerHTML = `<div class="notice info">Saved.</div>${summary(s)}${s.imported ? `<p><a href="#/sales?channel=Online">See the Online sales</a></p>` : ''}`;
    } catch (err) { b.disabled = false; ev('nm:form-error', { field: 'file' }); fail(err); }
  });
}

// ── Amazon (6 Dec 2026) ──────────────────────────────────────────────────────
const ACTION = { add: 'Add', update: 'Update', same: 'No change', skip: 'Left out', leave: 'Already in the app' };
function amazonSummary(s) {
  const row = (l, v, note = '') => `<dt>${esc(l)}</dt><dd>${esc(v)}${note ? ` <span class="muted small">${esc(note)}</span>` : ''}</dd>`;
  const order = { add: 0, update: 1, skip: 2, leave: 3, same: 4 };
  const rows = [...s.rows].sort((a, b) => order[a.action] - order[b.action] || (a.date < b.date ? 1 : -1));
  return `<dl class="totals">
    ${row('Orders in the file', n(s.in_file))}
    ${row(s.saved ? 'Orders added' : 'New orders to add', n(s.added), s.added ? `${inr(s.amount)} · we get ≈ ${inr(s.we_get)}${s.first_date ? ` · ${fmtDate(s.first_date)} to ${fmtDate(s.last_date)}` : ''}` : '')}
    ${row(s.saved ? 'Orders moved on' : 'Orders already here that move on', n(s.updated))}
    ${s.unchanged ? row('Already here, no change', n(s.unchanged)) : ''}
    ${row('Cancelled on Amazon, left out', n(s.cancelled_skipped))}
    ${s.to_pack ? row('Waiting to be packed', n(s.to_pack), 'they show in Dispatch → To pack') : ''}
    ${s.already_typed ? row('Already in the app from the old order sheet', n(s.already_typed)) : ''}
  </dl>
  <p class="muted small">Orders placed from ${esc(fmtDate(s.stock_from))} take their books off stock when Amazon picks them up; earlier ones are kept as history. A return that reaches us from ${esc(fmtDate(s.stock_from))} puts the books back.</p>
  ${s.unknown.length ? `<div class="notice warn">Not in the Book Master, saved under "Other titles": ${esc(s.unknown.join('; '))}. Add the book (or its ISBN) and the next upload will match it.</div>` : ''}
  ${s.no_stock.length ? `<div class="notice warn">Not enough stock, so kept as history without changing stock: ${esc(s.no_stock.join('; '))}. Put the shelf right with a stock count.</div>` : ''}
  ${s.fees_missing.length ? `<p class="muted small">No Amazon fee is set on the Profit page for ${esc(s.fees_missing.join(', '))}, so "we get" counts no fee for ${s.fees_missing.length === 1 ? 'it' : 'them'}.</p>` : ''}
  ${s.unreadable.length ? `<div class="notice warn">Could not be read and left out: ${esc(s.unreadable.join(', '))}</div>` : ''}
  <details${s.rows.length <= 12 ? ' open' : ''}><summary>Order by order (${n(s.rows.length)})</summary>
  ${table([
    { label: 'Amazon order', cls: 'col-sale', cell: r => `${esc(r.order)}<span class="sub">${esc(fmtDate(r.date))}${r.sale_no ? ' · ' + esc(r.sale_no) : ''}</span>` },
    { label: 'Books', cls: 'col-books', cell: r => `${esc(r.books || '—')}<span class="sub">${esc(r.place)}</span>` },
    { label: 'Price', cls: 'num', cell: r => (r.amount ? `${esc(inr(r.amount))}<span class="sub">we get ≈ ${esc(inr(r.we_get))}</span>` : '—') },
    { label: 'Amazon status', cell: r => esc(r.amazon_status) },
    { label: 'What happens', cell: r => `<b>${esc(ACTION[r.action])}</b><span class="sub">${esc(r.note || '')}</span>` },
  ], rows)}</details>`;
}

function amazon(page, d, again) {
  const last = d.last;
  page.innerHTML = `${d.due ? `<div class="notice warn"><strong>Upload due.</strong> ${last ? `The last Amazon upload was on ${esc(fmtDate(last.on))}.` : 'No Amazon orders have been uploaded yet.'} Upload once a week so new orders reach To pack.</div>`
      : `<div class="notice info">Last uploaded on ${esc(fmtDate(last.on))}${last.by ? ` by ${esc(last.by)}` : ''}. The next reminder appears 7 days after.</div>`}
    <section class="panel"><h2>Upload</h2>
      <ol>
        <li>In Amazon Seller Central open <b>Reports → Fulfilment → All Orders</b>, choose <i>Order date: last 30 days</i> and download the report (a .txt file). For older months, download one report per month.</li>
        <li>Choose the file here (several at once is fine: an order in two reports is counted once) and press Check file. Nothing is saved yet.</li>
        <li>Read what will happen, then press Save. Orders already here are not added again: their status moves on.</li>
      </ol>
      <form id="az-form" novalidate>
        <div class="field"><label for="az-file">Amazon order reports (.txt, one or more)</label><input id="az-file" name="file" type="file" multiple accept=".txt,.tsv,text/plain,text/tab-separated-values"></div>
        <div class="btn-row"><button class="btn primary" type="submit">Check file</button></div>
      </form>
      <div id="az-out" aria-live="polite"></div>
    </section>
    <section class="panel"><h2>Earlier uploads</h2>
      ${table([
        { label: 'When', cell: r => esc(fmtStamp(r.at)) },
        { label: 'By', cell: r => esc(r.by || '—') },
        { label: 'File', cell: r => esc(r.file || '—') },
        { label: 'Orders in file', cls: 'num', cell: r => (r.in_file === null ? '—' : n(r.in_file)) },
        { label: 'Added', cls: 'num', cell: r => n(r.added) },
        { label: 'Moved on', cls: 'num', cell: r => n(r.updated) },
        { label: 'Amount', cls: 'num', cell: r => `${inr(r.amount)}<span class="sub">we get ≈ ${inr(r.we_get)}</span>` },
      ], d.history, { empty: 'No Amazon uploads yet' })}</section>
    <p class="muted small">Amazon orders are saved as Online / Amazon sales for "Amazon buyer" with the city and PIN (Amazon does not share the buyer's name or phone), paid by Amazon at the report's price. "We get" takes off the Amazon fee set for each book or set on the Profit page.</p>`;
  if (!canEdit('webimport')) { page.querySelector('#az-form')?.closest('.panel')?.remove(); return; }
  const form = page.querySelector('#az-form'); const out = page.querySelector('#az-out'); let body = null;
  const ev = (name, more) => window.dispatchEvent(new CustomEvent(name, { detail: { id: 'az-form', el: form, ...more } }));
  ev('nm:form-open');
  const fail = err => { out.innerHTML = `<div class="notice error">${esc(err.message || 'Something went wrong')}</div>`; };
  form.addEventListener('submit', async e => {
    e.preventDefault(); const picked = [...form.elements.file.files]; body = null;
    if (!picked.length) return fail(new Error('Choose the order report downloaded from Amazon'));
    if (picked.reduce((a, f) => a + f.size, 0) > 4 * 1024 * 1024) return fail(new Error('These files come to more than 4 MB. Upload fewer at a time.'));
    const name = picked.length === 1 ? picked[0].name : `${picked.length} reports`;
    out.innerHTML = `<p class="muted">Checking ${picked.length === 1 ? 'the file' : 'the files'}…</p>`;
    try {
      body = { files: await Promise.all(picked.map(async f => ({ filename: f.name, text: await f.text() }))) };
      const s = await api('POST', '/api/imports/amazon', { ...body, dry_run: true });
      const work = s.added + s.updated;
      out.innerHTML = `<h3>${esc(name)}</h3>${amazonSummary(s)}<div class="btn-row"><button class="btn primary" type="button" id="az-go">${work ? `Save: add ${n(s.added)}, move on ${n(s.updated)}` : 'Save (nothing new: marks the upload as done)'}</button></div>`;
    } catch (err) { fail(err); }
  });
  form.elements.file.addEventListener('change', () => { out.innerHTML = ''; body = null; });
  out.addEventListener('click', async e => {
    const b = e.target.closest('#az-go'); if (!b || !body) return;
    b.disabled = true;
    try {
      const s = await api('POST', '/api/imports/amazon', body);
      ev('nm:form-saved');
      toast(`${n(s.added)} Amazon order${s.added === 1 ? '' : 's'} added, ${n(s.updated)} moved on`);
      await again();
      document.querySelector('#az-out').innerHTML = `<div class="notice info">Saved.</div>${amazonSummary(s)}<p><a href="#/sales?channel=Online">See the Online sales</a>${s.to_pack ? ' · <a href="#/packing">To pack</a>' : ''}</p>`;
    } catch (err) { b.disabled = false; ev('nm:form-error', { field: 'file' }); fail(err); }
  });
}
