// Dispatch's daily lists (3 Dec 2026): To pack, and COD to collect. Admin, Manager and Dispatch.
import { api, get, esc, html, raw, inr, pill, table, drawer, onSubmit, options, toast, fmtDate, todayLocal, canEdit, qs, setQuery } from '../core.js';
import { openSale } from './sales.js';

const WAITING = ['Confirmed', 'Packing', 'Ready to Dispatch'];
const NEXT = { Confirmed: ['Packing', 'Start packing'], Packing: ['Ready to Dispatch', 'Packed'], 'Ready to Dispatch': ['Dispatched', 'Mark dispatched'] };
const place = r => [r.district, r.state, r.pin].filter(Boolean).join(', ');

/** To pack: orders waiting to be packed and sent, oldest first, with what goes on the parcel. */
export async function renderPacking(page, { query }) {
  const st = WAITING.includes(query.status) ? query.status : '';
  const d = await get('/api/to-pack' + qs({ status: st }));
  const edit = canEdit('dispatch');
  const all = WAITING.reduce((a, w) => a + d.counts[w], 0);
  const tab = (v, label, n) => `<button class="chip${v === st ? ' on' : ''}" type="button" data-st="${esc(v)}" aria-pressed="${v === st}">${esc(label)} <b>${n}</b></button>`;
  page.innerHTML = html`<div class="page-head"><div><h1>To pack</h1><div class="sub">Orders waiting to be packed and sent, oldest first.</div></div>
      <div class="actions"><button class="btn" type="button" id="pk-labels">Print labels</button></div></div>
    <div class="chips" role="group" aria-label="Status">${raw(tab('', 'All waiting', all) + WAITING.map(w => tab(w, w, d.counts[w])).join(''))}</div>
    ${raw(table([
      ...(edit ? [{ label: 'Label', cls: 'col-tick', cell: r => `<input type="checkbox" data-tick="${r.id}" aria-label="Print the label for ${esc(r.sale_no)}" checked>` }] : []),
      { label: 'Order', cls: 'col-sale', cell: r => `<button class="linkbtn" type="button" data-open="${r.id}">${esc(r.sale_no)}</button><span class="sub">${esc(fmtDate(r.sale_date))}</span><span class="sub">${esc(r.channel)}${r.platform ? ' · ' + esc(r.platform) : ''}</span>` },
      { label: 'Send to', cls: 'col-addr', cell: r => `<strong>${esc(r.customer_name)}</strong><span class="sub">${esc(r.customer_phone || '')}</span><span class="sub wrap">${esc(r.address || '')}</span><span class="sub">${esc(place(r))}</span>` },
      { label: 'Books', cls: 'col-books', cell: r => `${esc(r.books || '')}${r.platform === 'Amazon' ? '<span class="sub"><b>Amazon:</b> print the label in Seller Central</span>' : ''}${r.gift_pack ? '<span class="sub"><b>Gift pack</b></span>' : ''}${r.remarks ? `<span class="sub wrap">${esc(r.remarks)}</span>` : ''}` },
      { label: 'COD to collect', cls: 'num', cell: r => (r.cod_due ? `<strong>${esc(inr(r.cod_due))}</strong>` : '<span class="muted">No COD</span>') },
      { label: 'Status', cls: 'col-pills', cell: r => `${pill(r.status).__raw}${edit && NEXT[r.status] ? `<div class="next-step"><button class="btn small" type="button" data-next="${r.id}" data-to="${esc(NEXT[r.status][0])}">${esc(NEXT[r.status][1])}</button></div>` : ''}` },
    ], d.rows, { empty: 'Nothing to pack', emptyHint: 'New orders show here as soon as they are saved.' }))}`;
  const reload = () => renderPacking(page, { query: { status: st } });
  page.querySelectorAll('[data-st]').forEach(b => b.addEventListener('click', () => { setQuery({ status: b.dataset.st }); renderPacking(page, { query: { status: b.dataset.st } }); }));
  page.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => openSale(b.dataset.open, reload)));
  page.querySelectorAll('[data-next]').forEach(b => b.addEventListener('click', async () => {
    b.disabled = true;
    try { await api('POST', `/api/sales/${b.dataset.next}/status`, { status: b.dataset.to }); toast(`Moved to ${b.dataset.to}`); reload(); }
    catch (e) { b.disabled = false; toast(e.message, 'error'); }
  }));
  page.querySelector('#pk-labels').addEventListener('click', () => {
    const ticks = [...page.querySelectorAll('[data-tick]')];
    const ids = (ticks.length ? ticks.filter(t => t.checked).map(t => t.dataset.tick) : d.rows.map(r => String(r.id))).slice(0, 100);
    if (!ids.length) { toast('Pick at least one order', 'error'); return; }
    window.open(`/print.html?labels=${ids.join(',')}`, '_blank', 'noopener');
  });
}

/** COD to collect: COD orders that have gone out and still owe money. Tick the ones India Post has paid and mark them received. */
export async function renderCod(page) {
  const d = await get('/api/cod-to-collect');
  const edit = canEdit('dispatch');
  page.innerHTML = html`<div class="page-head"><div><h1>COD to collect</h1><div class="sub">COD orders that have gone out and are not paid yet. COD money usually comes within ${d.cod_days} days of dispatch.</div></div></div>
    <div class="kpis">
      <div class="kpi"><span class="l">Orders</span><span class="v">${d.rows.length}</span><span class="s"></span></div>
      <div class="kpi"><span class="l">To collect</span><span class="v">${inr(d.total)}</span><span class="s"></span></div>
      <div class="kpi"><span class="l">Late (over ${d.cod_days} days)</span><span class="v">${d.late}</span><span class="s">Check with the post office</span></div>
    </div>
    ${raw(edit && d.rows.length ? `<div class="btn-row sticky-bar"><label class="check"><input type="checkbox" id="cod-all"> Tick all</label><span id="cod-sel" class="muted">None ticked</span><button class="btn primary" type="button" id="cod-mark" disabled>Mark received</button></div>` : '')}
    ${raw(table([
      ...(edit ? [{ label: 'Tick', cls: 'col-tick', cell: r => `<input type="checkbox" data-cod="${r.id}" data-amt="${r.due}" aria-label="Tick ${esc(r.sale_no)}">` }] : []),
      { label: 'Order', cls: 'col-sale', cell: r => `<button class="linkbtn" type="button" data-open="${r.id}">${esc(r.sale_no)}</button><span class="sub">Sent ${esc(fmtDate(r.sent_day || r.sale_date))}</span>` },
      { label: 'Customer', cls: 'col-cust', cell: r => `${esc(r.customer_name)}<span class="sub">${esc(r.customer_phone || '')}${r.district ? ' · ' + esc(r.district) : ''}</span>` },
      { label: 'Tracking', cell: r => (r.tracking_no ? `${esc(r.tracking_no)}<span class="sub">${esc(r.courier || '')}</span>` : '<span class="muted">—</span>') },
      { label: 'Amount', cls: 'num', cell: r => `<strong>${esc(inr(r.due))}</strong>` },
      { label: 'Waiting', cls: 'num', cell: r => (r.late ? `<span class="pill red">${r.days} days</span>` : r.days ? `${r.days} day${r.days === 1 ? '' : 's'}` : 'Sent today') },
    ], d.rows, { empty: 'No COD money waiting', emptyHint: 'A COD order shows here once it is dispatched, until its money is marked received.' }))}`;
  const reload = () => renderCod(page);
  page.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => openSale(b.dataset.open, reload)));
  if (!edit || !d.rows.length) return;
  const ticks = [...page.querySelectorAll('[data-cod]')];
  const picked = () => ticks.filter(t => t.checked);
  const show = () => {
    const p = picked(); const sum = p.reduce((a, t) => a + Number(t.dataset.amt), 0);
    page.querySelector('#cod-sel').textContent = p.length ? `${p.length} ticked · ${inr(sum)}` : 'None ticked';
    page.querySelector('#cod-mark').disabled = !p.length;
    page.querySelector('#cod-all').checked = p.length === ticks.length;
  };
  ticks.forEach(t => t.addEventListener('change', show));
  page.querySelector('#cod-all').addEventListener('change', e => { ticks.forEach(t => { t.checked = e.target.checked; }); show(); });
  page.querySelector('#cod-mark').addEventListener('click', () => {
    const p = picked();
    const rows = p.map(t => d.rows.find(r => String(r.id) === t.dataset.cod));
    markForm(rows, d.methods, reload);
  });
}

function markForm(rows, methods, after) {
  const sum = rows.reduce((a, r) => a + r.due, 0);
  drawer({
    title: `Mark ${rows.length} COD order${rows.length === 1 ? '' : 's'} received`,
    body: html`<form id="cod-form" novalidate>
      <p>Each ticked order is marked paid in full. Total <strong>${inr(sum)}</strong>.</p>
      <p class="muted small">${rows.map(r => `${r.sale_no} ${inr(r.due)}`).join(' · ')}</p>
      <div class="grid2">
        <div class="field"><label for="cod-on">Date received *</label><input id="cod-on" name="paid_on" type="date" max="${todayLocal()}" value="${todayLocal()}" required></div>
        <div class="field"><label for="cod-m">Received by *</label><select id="cod-m" name="method" required>${raw(options(methods, methods.includes('Bank Transfer') ? 'Bank Transfer' : '', 'Select'))}</select></div>
      </div>
      <div class="field"><label for="cod-n">Note</label><input id="cod-n" name="note" maxlength="300" value="India Post COD"></div></form>`,
    foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="cod-form">Mark received</button>`,
    onMount: (d, close) => {
      onSubmit(d.querySelector('#cod-form'), async v => {
        const r = await api('POST', '/api/cod-to-collect/paid', { ...v, ids: rows.map(x => x.id) });
        close();
        toast(`${r.done.length} order${r.done.length === 1 ? '' : 's'} marked received · ${inr(r.total)}${r.skipped.length ? ` · ${r.skipped.length} skipped (already paid)` : ''}`);
        after();
      });
    },
  });
}
