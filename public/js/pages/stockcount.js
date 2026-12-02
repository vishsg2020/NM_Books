// Stock count (30 Nov 2026): Books → Stock count. Dispatch counts the shelf on the phone (a blind count: the app's
// figure is not shown); the Admin or a Manager checks the differences and saves them as stock movements.
import { api, get, esc, html, raw, table, drawer, toast, fmtStamp, go, canEdit, stateBox, debounce, confirmBox } from '../core.js';

const signed = n => (n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '0');
const rupees = n => (n ? (n < 0 ? '−' : '+') + '₹' + Math.abs(Math.round(n)).toLocaleString('en-IN') : '—');
const sheetLink = id => `<a href="/print.html?count=${id}" target="_blank" rel="noopener">Print a blank count sheet</a>`;

export async function render(page, { id }) {
  if (id) return renderCount(page, Number(id));
  const r = await get('/api/stock-counts');
  const o = r.open; const edit = canEdit('stockcount');
  const openBox = !o ? (edit ? `<div class="btn-row"><button class="btn primary" type="button" id="sc-start">Start the ${esc(r.month)} count</button></div>` : '')
    : `<div class="sc-open"><p><b>${o.status === 'Checking' ? 'Waiting for checking' : 'Counting'}</b> · started by ${esc(o.started_by_name)}, ${esc(fmtStamp(o.started_at))}
        ${o.status === 'Checking' ? ` · sent by ${esc(o.sent_by_name)}, ${esc(fmtStamp(o.sent_at))}` : ''}</p>
        <div class="prog"><i data-w="${o.lines ? Math.round((o.counted / o.lines) * 100) : 0}"></i></div>
        <p class="small muted">${o.counted} of ${o.lines} books counted · ${sheetLink(o.id)}</p>
        <div class="btn-row">
          ${o.status === 'Counting' && edit ? `<a class="btn primary" href="#/stockcount/${o.id}">Continue counting</a>` : ''}
          ${o.status === 'Checking' && r.can_confirm ? '<button class="btn primary" type="button" id="sc-check">Check the differences</button>' : ''}
          ${o.status === 'Checking' && !r.can_confirm ? '<span class="muted">The Admin or a Manager is checking it.</span>' : ''}
          ${r.can_confirm ? '<button class="btn" type="button" id="sc-cancel">Cancel this count</button>' : ''}
        </div></div>`;
  page.innerHTML = html`<div class="page-head"><div><h1>Stock count</h1><div class="sub">Once a month, every book on the shelf is counted. Dispatch counts on the phone; the Admin or a Manager checks the differences and saves them.</div></div></div>
    ${raw(r.due && !o ? `<div class="notice warn"><b>The ${esc(r.month)} stock count is due.</b> Count every single book (sets are made of them). Count every copy not yet handed to the courier, packed parcels too.</div>` : '')}
    <section class="panel">${raw(openBox || '<p class="muted">No count is open.</p>')}</section>
    <section class="panel top-gap"><h2>Past counts</h2><div id="sc-past"></div></section>`;
  page.querySelectorAll('[data-w]').forEach(el => { el.style.width = el.dataset.w + '%'; });
  page.querySelector('#sc-past').innerHTML = table([
    { label: 'Month', cell: c => `${esc(c.month)}${c.note ? `<span class="sub">${esc(c.note)}</span>` : ''}` },
    { label: 'Counted by', cell: c => `${esc(c.sent_by_name || c.started_by_name)}<span class="sub">${esc(fmtStamp(c.sent_at || c.started_at))}</span>` },
    { label: 'Confirmed by', cell: c => `${esc(c.confirmed_by_name)}<span class="sub">${esc(fmtStamp(c.confirmed_at))}</span>` },
    { label: 'Books', cell: c => esc(c.books) },
    { label: 'Missing', cell: c => (c.missing ? `<span class="neg">${signed(c.missing)}</span>` : '0') },
    { label: 'Extra', cell: c => (c.extra ? `<span class="pos">${signed(c.extra)}</span>` : '0') },
    { label: 'Damaged', cell: c => esc(c.damaged) },
    { label: 'Stock value change', cell: c => `<span class="${Number(c.value_change) < 0 ? 'neg' : ''}">${rupees(Number(c.value_change))}</span>` },
  ], r.past, { empty: 'No count saved yet', emptyHint: 'The first count sets the stock to what is really on the shelf.' });
  page.querySelector('#sc-start')?.addEventListener('click', async e => {
    e.target.disabled = true;
    try { const c = await api('POST', '/api/stock-counts', {}); go(`/stockcount/${c.id}`); } catch (err) { e.target.disabled = false; toast(err.message, 'error'); }
  });
  page.querySelector('#sc-check')?.addEventListener('click', () => checkDrawer(o.id));
  page.querySelector('#sc-cancel')?.addEventListener('click', async () => {
    if (!await confirmBox({ title: 'Cancel this count?', message: 'The numbers typed so far are dropped and nothing changes in stock.', confirmLabel: 'Cancel the count', danger: true })) return;
    await api('POST', `/api/stock-counts/${o.id}/cancel`, {}); toast('Count cancelled'); go('/stockcount');
  });
}

// ── The counting screen (Dispatch, on the phone) ─────────────────────────────
async function renderCount(page, id) {
  const c = await get(`/api/stock-counts/${id}`);
  if (c.status !== 'Counting') {
    page.innerHTML = stateBox('empty', c.status === 'Checking' ? 'Sent for checking' : 'This count is closed', c.status === 'Checking' ? 'The Admin or a Manager is checking the differences.' : '');
    return;
  }
  let group = null;
  const rows = c.lines.map(l => {
    const g = l.category || 'Other books'; const head = g !== group ? `<div class="cnt-grp">${esc(g)}</div>` : ''; group = g;
    return `${head}<div class="cnt-row${l.good !== null ? ' done' : ''}${l.recount ? ' again' : ''}" data-book="${l.book_id}" data-name="${esc(l.name.toLowerCase())}">
      <div class="nm"><b>${esc(l.name)}</b><span>${l.recount ? 'Count again, please' : l.good !== null ? '✓ counted' : ''}</span></div>
      <input inputmode="numeric" pattern="[0-9]*" aria-label="Good copies of ${esc(l.name)}" data-k="good" value="${l.good ?? ''}">
      <input inputmode="numeric" pattern="[0-9]*" aria-label="Damaged copies of ${esc(l.name)}" data-k="damaged" placeholder="0" value="${l.good !== null && l.damaged ? l.damaged : ''}"></div>`;
  }).join('');
  page.innerHTML = html`<div class="page-head"><div><h1>${c.month} stock count</h1><div class="sub">Type what is on the shelf. Each number is saved as you type it, so you can stop and come back.</div></div></div>
    <div class="notice warn"><b>Count every copy not yet handed to the courier</b>, packed parcels too${raw(c.waiting.orders ? `: ${c.waiting.orders} order${c.waiting.orders === 1 ? '' : 's'} (${c.waiting.copies} copies) are waiting to go` : '')}. Torn, wet or misprinted copies go under Damaged.</div>
    <div class="prog"><i id="sc-bar"></i></div><p class="small muted"><span id="sc-done"></span> · ${raw(sheetLink(c.id))}</p>
    <div class="field"><input id="sc-find" type="search" placeholder="Find a book" aria-label="Find a book"></div>
    <div class="cnt-head"><span>Book</span><span>Good</span><span>Damaged</span></div>
    <div id="sc-rows">${raw(rows)}</div>
    <div class="btn-row top-gap"><button class="btn primary" type="button" id="sc-send">Send for checking</button><a class="btn" href="#/stockcount">Back</a></div>`;
  const progress = () => {
    const all = page.querySelectorAll('.cnt-row').length; const done = page.querySelectorAll('.cnt-row.done').length;
    page.querySelector('#sc-bar').style.width = (all ? Math.round((done / all) * 100) : 0) + '%';
    page.querySelector('#sc-done').textContent = `${done} of ${all} books counted`;
  };
  progress();
  const save = async row => {
    const [g, d] = row.querySelectorAll('input');
    const good = g.value.trim(); const damaged = d.value.trim();
    if (good !== '' && !/^\d+$/.test(good)) return toast('Type a whole number', 'error');
    if (damaged !== '' && !/^\d+$/.test(damaged)) return toast('Type a whole number', 'error');
    if (good === '' && damaged !== '') return; // wait for the good copies
    try {
      await api('PUT', `/api/stock-counts/${c.id}/lines/${row.dataset.book}`, { good: good === '' ? null : Number(good), damaged: damaged === '' ? 0 : Number(damaged) });
      window.dispatchEvent(new CustomEvent('nm:form-saved', { detail: { id: 'sc-line' } }));
      row.classList.toggle('done', good !== ''); row.classList.remove('again');
      row.querySelector('.nm span').textContent = good !== '' ? '✓ counted' : '';
      progress();
    } catch (e) { toast(e.message, 'error'); }
  };
  const later = new Map();
  // Feature use: each book's entry is timed from the first tap in its row to the save.
  page.querySelector('#sc-rows').addEventListener('focusin', e => { const row = e.target.closest('[data-book]'); if (row && e.target.matches('input')) window.dispatchEvent(new CustomEvent('nm:form-open', { detail: { id: 'sc-line', el: row } })); });
  page.querySelector('#sc-rows').addEventListener('input', e => {
    const row = e.target.closest('.cnt-row'); if (!row) return;
    clearTimeout(later.get(row)); later.set(row, setTimeout(() => save(row), 700));
  });
  page.querySelector('#sc-find').addEventListener('input', debounce(e => {
    const q = e.target.value.trim().toLowerCase();
    page.querySelectorAll('.cnt-row').forEach(r => r.classList.toggle('hidden', !!q && !r.dataset.name.includes(q)));
    page.querySelectorAll('.cnt-grp').forEach(g => { let n = g.nextElementSibling; let any = false; while (n && n.classList.contains('cnt-row')) { if (!n.classList.contains('hidden')) any = true; n = n.nextElementSibling; } g.classList.toggle('hidden', !any); });
  }, 150));
  page.querySelector('#sc-send').addEventListener('click', async e => {
    for (const [row, t] of later) { clearTimeout(t); await save(row); } later.clear();
    e.target.disabled = true;
    try { await api('POST', `/api/stock-counts/${c.id}/send`, {}); toast('Sent for checking'); go('/stockcount'); } catch (err) { e.target.disabled = false; toast(err.message, 'error'); }
  });
}

// ── The check (Admin or Manager) ───────────────────────────────────────────
async function checkDrawer(id) {
  const c = await get(`/api/stock-counts/${id}/check`);
  const diff = c.lines.filter(l => l.diff || l.damaged);
  const matched = c.lines.length - diff.length;
  const moves = diff.filter(l => l.diff).length; const dmg = diff.reduce((a, l) => a + l.damaged, 0);
  drawer({
    title: `Check the ${c.month} count`,
    wide: true,
    body: `<p><b>Counted by ${esc(c.sent_by_name || c.started_by_name)}</b> · started ${esc(fmtStamp(c.started_at))} · sent ${esc(fmtStamp(c.sent_at))} · <b>${c.lines.length}</b> books, <b>${matched}</b> matched.</p>
      <p class="muted small">Each book is compared with the stock as it stood when it was counted, so orders sent while counting are allowed for. Value at printing cost, or at MRP where no cost is set.</p>
      ${diff.length ? table([
        { label: '', cell: l => `<input type="checkbox" data-rc="${l.book_id}" aria-label="Count ${esc(l.name)} again">` },
        { label: 'Book', cell: l => esc(l.name) },
        { label: 'App says', cell: l => esc(l.expected) },
        { label: 'Good on shelf', cell: l => esc(l.good) },
        { label: 'Damaged', cell: l => (l.damaged ? esc(l.damaged) : '—') },
        { label: 'Difference', cell: l => `<span class="${l.diff < 0 ? 'neg' : l.diff > 0 ? 'pos' : ''}">${signed(l.diff)}</span>${l.diff < 0 && l.counted < l.reserved ? '<span class="sub neg">fewer than the copies kept for orders</span>' : ''}` },
        { label: 'Value', cell: l => `${rupees(l.value - l.damaged_value)}` },
      ], diff) : '<div class="notice info">Every book matched the app. Saving records the count with no changes.</div>'}
      <div class="field top-gap"><label for="sc-note">Note (kept with the count)</label><textarea id="sc-note" maxlength="1000"></textarea></div>
      <div class="notice info">Saving records <b>${moves}</b> stock adjustment${moves === 1 ? '' : 's'} and <b>${dmg}</b> damaged cop${dmg === 1 ? 'y' : 'ies'}, each marked "Stock count ${esc(c.month)}". Tick books and press <b>Count these again</b> to send them back to Dispatch.</div>`,
    foot: `<button class="btn" type="button" id="sc-again">Count these again</button><button class="btn primary" type="button" id="sc-save">Confirm and save</button>`,
    onMount: (d, close) => {
      d.querySelector('#sc-again').addEventListener('click', async () => {
        const ids = [...d.querySelectorAll('[data-rc]:checked')].map(x => Number(x.dataset.rc));
        if (!ids.length) return toast('Tick the books to count again', 'error');
        try { await api('POST', `/api/stock-counts/${id}/recount`, { book_ids: ids }); close(); toast(`${ids.length} book${ids.length === 1 ? '' : 's'} sent back for counting`); go('/stockcount'); } catch (e) { toast(e.message, 'error'); }
      });
      d.querySelector('#sc-save').addEventListener('click', async e => {
        e.target.disabled = true;
        try { await api('POST', `/api/stock-counts/${id}/confirm`, { note: d.querySelector('#sc-note').value }); close(); toast('Stock count saved'); go('/stockcount'); window.dispatchEvent(new HashChangeEvent('hashchange')); } catch (err) { e.target.disabled = false; toast(err.message, 'error'); }
      });
    },
  });
}

