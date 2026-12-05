import { api, get, esc, html, raw, inr, pill, table, drawer, onSubmit, options, toast, can, canView, waLink, fmtDate, fmtStamp, parseHash, setQuery, wireFilters, qs, state, myChannel, todayLocal, drawerGeneration, reasonBox, wide, canEdit, isAdmin } from '../core.js';
import { checksList } from './delivery.js';
import { saleForm } from './sale-form.js';
import { sendOrderMessage, orderMessage, logOrderMessage } from './messages.js';

const STATUSES = ['Confirmed', 'Packing', 'Ready to Dispatch', 'Dispatched', 'Delivered', 'Completed', 'Cancelled'];
const FLOW = ['Confirmed', 'Packing', 'Ready to Dispatch', 'Dispatched', 'Delivered'];
const NEXT_LABEL = { Packing: 'Start packing', 'Ready to Dispatch': 'Mark ready to dispatch', Dispatched: 'Mark dispatched', Delivered: 'Mark delivered' };
const payMethods = () => state.lists.payment_methods.filter(m => m !== 'COD'); // COD is how an order is placed, not how money arrives
const sellers = () => canEdit('sales') && state.me.role !== 'dispatch';
// Record a sale: Tele-sales and Exhibition. Online orders come in with the monthly uploads (30 Nov 2026), so the Online role has no form.
// The person who made a sale can change it until it is dispatched (3 Dec 2026); the Admin any time.
const ownOpen = (s, open) => open && !s.imported && sellers() && (s.salesperson_id === state.me.id || s.created_by === state.me.id);
const recorders = () => sellers() && state.me.role !== 'online';
// Returns and refunds (30 Nov 2026): Dispatch records what came back; the Admin or a Manager confirms the refund.
const confirmer = () => ['admin', 'manager'].includes(state.me.role) && canEdit('sales');
const RETURNABLE = ['Dispatched', 'Delivered', 'Completed'];

export async function renderList(page, { query }) {
  const wideRole = wide(); const dispatch = can('dispatch');
  page.innerHTML = html`<div class="page-head"><div><h1>${dispatch ? 'Orders' : 'Sales'}</h1>
      <div class="sub">${dispatch ? 'Orders to pack, dispatch and deliver.' : state.me.own?.sales ? `The ${myChannel()} orders you made.` : myChannel() ? `${myChannel()} sales and orders.` : 'Every sale across Tele-sales, Online and Onsite.'}</div></div>
    <div class="actions">${raw(canView('dispatch') ? '<button class="btn" type="button" id="print-labels">Print labels</button>' : '')}${raw(recorders() ? '<button class="btn primary" type="button" id="add-s">Record a sale</button>' : '')}</div></div>
    <form class="filters even" id="s-filters">
      <div class="field grow"><label for="sf-q">Search</label><input id="sf-q" name="q" type="search" placeholder="Customer, phone, sale or order number" value="${query.q}"></div>
      ${raw(wideRole || dispatch ? `<div class="field"><label for="sf-ch">Channel</label><select id="sf-ch" name="channel">${options(['Tele-sales', 'Online', 'Onsite'], query.channel, 'All channels')}</select></div>` : '')}
      <div class="field"><label for="sf-st">Status</label><select id="sf-st" name="status">${raw(options([['open', 'Not yet dispatched'], ...STATUSES.filter(s => !(dispatch && s === 'Completed')).map(s => [s, s])], query.status, 'All except cancelled'))}</select></div>
      <div class="field"><label for="sf-ps">Payment</label><select id="sf-ps" name="payment_status">${raw(options([['outstanding', 'Has a balance'], ['overdue', 'Overdue'], 'Paid', 'Partially Paid', 'Unpaid', 'COD', ['returned', 'Books came back'], ['duplicates', 'Possible duplicates'], ...(confirmer() ? [['refund', 'Refund to confirm']] : [])], query.payment_status, 'All'))}</select></div>
      ${raw(wideRole ? `<div class="field"><label for="sf-sp">Sales person</label><select id="sf-sp" name="salesperson">${options(state.people.map(p => [p.id, p.name + (p.active ? '' : ' (inactive)')]), query.salesperson, 'Everyone')}</select></div>` : '')}
      <div class="field"><label for="sf-b">Book</label><select id="sf-b" name="book_id">${raw(options(state.books.map(b => [b.id, b.name]), query.book_id, 'All books'))}</select></div>
      <div class="field"><label for="sf-f">From</label><input id="sf-f" name="date_from" type="date" value="${query.date_from}"></div>
      <div class="field"><label for="sf-t">To</label><input id="sf-t" name="date_to" type="date" value="${query.date_to}"></div>
      <button class="btn" type="button" data-clear>Clear filters</button>
    </form><p class="list-totals" id="s-totals"></p><div id="s-list"></div>`;
  const list = page.querySelector('#s-list'); let shown = [];
  const load = async () => {
    const q = { ...parseHash().query }; delete q.new; delete q.open;
    const r = await get('/api/sales' + qs(q)); const t = r.totals; shown = r.rows;
    page.querySelector('#s-totals').innerHTML = `<span><b>${t.orders}</b> sale${t.orders === 1 ? '' : 's'}</span><span>Total <b>${esc(inr(t.amount))}</b></span>
      <span>Received <b>${esc(inr(t.received))}</b></span><span>Balance <b>${esc(inr(t.balance))}</b></span>${r.truncated ? '<span>Showing the newest 500. Narrow the filters to see the rest.</span>' : ''}`;
    const any = Object.keys(q).length;
    list.innerHTML = table([
      { label: 'Sale', cls: 'col-sale', cell: s => `<button class="linkbtn" type="button" data-open="${s.id}">${esc(s.sale_no)}</button><span class="sub">${esc(fmtDate(s.sale_date))}</span><span class="sub wrap">${esc(s.channel)}${s.platform ? ' · ' + esc(s.platform) : ''}${s.salesperson_name ? ' · ' + esc(s.salesperson_name) : ''}</span>` },
      { label: 'Customer', cls: 'col-cust', cell: s => `${esc(s.customer_name)}<span class="sub">${esc(s.customer_phone || s.platform_order_id || '')}</span>` },
      { label: 'Books', cls: 'col-books', cell: s => `${esc(s.books)}` },
      { label: 'Amount', cls: 'num', cell: s => `${esc(inr(s.total_amount))}${s.balance > 0 && s.status !== 'Cancelled' ? `<span class="sub${s.due_date && s.due_date < todayLocal() ? ' due' : ''}">${esc(inr(s.balance))} due</span>` : ''}` },
      { label: 'Payment & status', cls: 'col-pills', cell: s => `${pill(s.payment_status).__raw}${s.returned_amount > 0 ? ' ' + pill(s.refunded_amount > 0 ? 'Refunded' : 'Returned', 'blue').__raw : ''}<br>${pill(s.status).__raw}` },
    ], r.rows, { empty: any ? 'No sales match these filters' : 'No sales yet', emptyHint: any ? 'Clear the filters to see everything.' : (recorders() ? 'Record the first sale to see it here.' : 'Orders appear here once the sales teams record them.') });
  };
  wireFilters(page.querySelector('#s-filters'), load);
  const changed = () => { window.dispatchEvent(new Event('nm:changed')); load(); };
  const saved = s => { changed(); if (s) openSale(s.id, changed, { justSaved: true }); };
  // Labels: the orders shown that go by post (not onsite, not cancelled or already delivered), up to 100.
  page.querySelector('#print-labels')?.addEventListener('click', () => {
    const ids = shown.filter(x => x.channel !== 'Onsite' && FLOW.includes(x.status) && FLOW.indexOf(x.status) <= FLOW.indexOf('Dispatched')).slice(0, 100).map(x => x.id);
    if (!ids.length) { toast('No orders to post in this list. Try Status: Not yet dispatched.', 'error'); return; }
    window.open(`/print.html?labels=${ids.join(',')}`, '_blank', 'noopener');
  });
  page.querySelector('#add-s')?.addEventListener('click', () => saleForm({ after: saved }));
  list.addEventListener('click', e => { const b = e.target.closest('[data-open]'); if (b) openSale(b.dataset.open, changed); });
  await load();
  // Deep links from the dashboard and other pages: ?new=1 opens the form, ?open=<id> opens a sale.
  if (query.new && recorders()) { strip('new'); saleForm({ customer: query.phone ? { phone: query.phone } : null, after: saved }); }
  else if (query.open) { strip('open'); openSale(query.open, changed).catch(e => toast(e.message, 'error')); }
}
function strip(key) { const q = { ...parseHash().query }; delete q[key]; delete q.phone; setQuery(q); }

const fact = (k, v) => (v === null || v === undefined || v === '' ? '' : `<dt>${esc(k)}</dt><dd>${v}</dd>`);

/** Opens the sale drawer: details, payments, dispatch steps and history. */
export async function openSale(id, after = () => {}, opts = {}) {
  const gen = drawerGeneration();
  const s = await get(`/api/sales/${id}`);
  if (gen !== drawerGeneration()) return; // the user closed the drawer or moved on while this was loading
  const open = !s.imported && FLOW.includes(s.status) && FLOW.indexOf(s.status) < FLOW.indexOf('Dispatched');
  const canMove = !s.imported && canEdit('dispatch') && FLOW.includes(s.status) && s.status !== 'Delivered';
  const next = FLOW[FLOW.indexOf(s.status) + 1];
  const canPay = sellers() && s.status !== 'Cancelled' && s.balance > 0;
  const overdue = s.balance > 0 && s.due_date && s.due_date < todayLocal() && s.status !== 'Cancelled';
  const refresh = () => { after(); openSale(id, after); };
  const post = s.channel !== 'Onsite' && !s.imported;
  const waiting = (s.returns || []).filter(r => r.refund_status === 'Waiting');
  const canReturn = !s.imported && canEdit('dispatch') && RETURNABLE.includes(s.status) && s.items.some(i => i.qty > (i.returned || 0));
  const shipEdit = post && canEdit('dispatch') && s.status !== 'Cancelled' && FLOW.indexOf(s.status) < FLOW.indexOf('Delivered') && FLOW.includes(s.status);
  drawer({
    wide: true,
    title: `${s.sale_no} · ${s.customer_name}`,
    body: `
      <div class="status-line">${pill(s.status).__raw}${pill(overdue ? 'Overdue' : s.payment_status).__raw}<span class="muted">${esc(s.channel)}${s.platform ? ' · ' + esc(s.platform) : ''} · ${esc(fmtDate(s.sale_date))}</span></div>
      ${s.status === 'Cancelled' ? `<div class="notice warn">Cancelled: ${esc(s.cancel_reason)}</div>` : ''}
      ${opts.justSaved && waLink(s.customer_phone) && s.channel !== 'Onsite' ? `<div class="notice info"><b>Sale saved.</b> Send the order details to the customer on WhatsApp? <button class="btn small primary" type="button" data-wa-order="order">Send order confirmation</button></div>` : ''}
      <div class="btn-row">
        ${canMove && next ? `<button class="btn primary" type="button" data-move="${esc(next)}">${esc(NEXT_LABEL[next])}</button>` : ''}
        ${canMove && open && next !== 'Dispatched' ? '<button class="btn" type="button" data-move="Dispatched">Mark dispatched</button>' : ''}
        ${canPay ? '<button class="btn" type="button" id="pay-btn">Record payment</button>' : ''}
        ${isAdmin() && s.status !== 'Cancelled' || ownOpen(s, open) ? '<button class="btn" type="button" id="edit-btn">Edit sale</button>' : ''}
        ${sellers() && open ? '<button class="btn danger" type="button" id="cancel-btn">Cancel order</button>' : ''}
        ${canReturn ? '<button class="btn" type="button" id="ret-btn">Record a return</button>' : ''}
      </div>
      ${waiting.length && confirmer() ? waiting.map(w => `<div class="notice warn"><b>Refund to confirm: ${esc(inr(w.refund_due))}</b> · books came back on ${esc(fmtDate(w.received_on))}. <button class="btn small primary" type="button" data-refund="${w.id}">Refund</button> <button class="btn small" type="button" data-norefund="${w.id}">No refund</button></div>`).join('') : ''}
      ${waiting.length && !confirmer() ? `<div class="notice info">Books came back; a refund of ${esc(inr(waiting.reduce((a, w) => a + w.refund_due, 0)))} waits for the Admin or a Manager.</div>` : ''}
      <div class="btn-row">
        <a class="btn small" href="/print.html?bill=${s.id}" target="_blank" rel="noopener">Print bill</a>
        ${post && canView('dispatch') ? `<a class="btn small" href="/print.html?labels=${s.id}" target="_blank" rel="noopener">Print label</a>` : ''}
        ${s.status !== 'Cancelled' && waLink(s.customer_phone) && canEdit('sales') && !opts.justSaved ? '<button class="btn small" type="button" data-wa-order="order">WhatsApp: order confirmation</button>' : ''}
        ${post && s.tracking_no && waLink(s.customer_phone) && ['Dispatched', 'Delivered'].includes(s.status) ? '<button class="btn small" type="button" data-wa-order="dispatched">WhatsApp: dispatched message</button>' : ''}
      </div>
      <div id="pay-slot"></div>
      <dl class="facts">
        ${fact('Customer', s.customer_id && sellers() ? `<a href="#/customer/${s.customer_id}">${esc(s.customer_name)}</a> <span class="muted">${esc(s.customer_code)}</span>` : esc(s.customer_name))}
        ${fact('Contact number', esc(s.customer_phone))}
        ${fact(s.channel === 'Onsite' ? 'Address' : 'Delivery address', esc(s.address))}
        ${fact('Order ID', esc(s.platform_order_id))}
        ${fact(`${s.platform || 'Platform'} status`, esc(s.platform_status))}
        ${s.amazon ? fact('We get', `≈ ${esc(inr(s.amazon.we_get))} <span class="muted">after the Amazon fee of ${esc(inr(s.amazon.fee))}${s.amazon.fee_missing ? ' (no Amazon fee set for some books on the Profit page)' : ''}</span>`) : ''}
        ${fact(s.import_ref && s.import_ref.startsWith('AMZ-') ? 'Upload' : 'Order sheet ID', s.import_ref ? (s.import_ref.startsWith('AMZ-') ? '<span class="muted">Amazon upload, kept as history: stock not changed</span>' : `${esc(s.import_ref)} <span class="muted">imported history</span>`) : '')}
        ${fact('Location', s.location_name ? `${esc(s.location_name)} <span class="muted">${esc(s.location_type)}</span>` : '')}
        ${fact('Contact person', esc(s.contact_person))}
        ${fact('Next visit', s.next_visit_date ? esc(fmtDate(s.next_visit_date)) : '')}
        ${fact('Sales person', esc(s.salesperson_name) + (s.created_by_name !== s.salesperson_name ? ` <span class="muted">entered by ${esc(s.created_by_name)}</span>` : ''))}
        ${fact('Remarks', esc(s.remarks))}
        ${post ? fact('Gift pack', s.gift_pack ? 'Yes' : 'No') : ''}
        ${post ? fact('Courier', s.courier ? `${esc(s.courier)}${s.tracking_no ? ` · <b>${esc(s.tracking_no)}</b>` : ''}` : '') : ''}
      </dl>
      ${shipEdit ? `<details class="ship-edit"${s.tracking_no ? '' : ' open'}><summary>Courier and tracking number${s.tracking_no ? '' : ' (for the label)'}</summary>
        <form id="ship-form" class="grid3" novalidate>
          <div class="field"><label for="sh-c">Courier</label><select id="sh-c" name="courier">${options(state.shipping.couriers.map(c => c.name), s.courier || state.shipping.couriers[0]?.name)}</select></div>
          <div class="field"><label for="sh-t">Tracking number</label><input id="sh-t" name="tracking_no" maxlength="40" autocomplete="off" value="${esc(s.tracking_no || '')}" placeholder="Type or scan"></div>
          <div class="field"><label class="check"><input type="checkbox" name="gift_pack" ${s.gift_pack ? 'checked' : ''}> Gift pack</label><button class="btn small" type="submit">Save</button></div>
        </form></details>` : ''}
      ${s.delivery_checks && s.delivery_checks.length ? `<h3>Delivery check</h3>${checksList(s.delivery_checks.map(k => ({ ...k, sale_no: '' })))}` : ''}
      <h3>Books</h3>
      ${table([
        { label: 'Book', cell: i => `${esc(i.book_name)}<span class="sub">${esc(i.sku)}</span>` },
        { label: 'Qty', cls: 'num', cell: i => String(i.qty) + (i.returned ? `<span class="sub">${i.returned} came back</span>` : '') },
        { label: 'Unit price', cls: 'num', cell: i => esc(inr(i.unit_price)) },
        { label: 'Total', cls: 'num', cell: i => esc(inr(i.line_total)) },
      ], s.items)}
      <dl class="totals section-gap">
        ${s.delivery_charge || s.cod_charge ? `<dt>Books</dt><dd>${esc(inr(s.total_amount - s.delivery_charge - s.cod_charge))}</dd>${s.delivery_charge ? `<dt>Delivery charge</dt><dd>${esc(inr(s.delivery_charge))}</dd>` : ''}${s.cod_charge ? `<dt>COD charge</dt><dd>${esc(inr(s.cod_charge))}</dd>` : ''}` : ''}
        <dt>Total amount</dt><dd class="big">${esc(inr(s.total_amount))}</dd>
        <dt>Amount received</dt><dd>${esc(inr(s.amount_received))}</dd>
        ${s.returned_amount ? `<dt>Books that came back</dt><dd>−${esc(inr(s.returned_amount))}</dd>` : ''}
        ${s.refunded_amount ? `<dt>Refunded</dt><dd>−${esc(inr(s.refunded_amount))}</dd><dt>Net received</dt><dd>${esc(inr(s.amount_received - s.refunded_amount))}</dd>` : ''}
        <dt>Balance${s.due_date ? ` · due ${esc(fmtDate(s.due_date))}` : ''}</dt><dd class="${s.balance > 0 ? 'due' : ''}">${esc(inr(s.balance))}</dd>
        ${s.payment_method ? `<dt>Payment method</dt><dd>${esc(s.payment_method)}</dd>` : ''}
      </dl>
      <h3>Payments</h3>
      ${table([
        { label: 'Date', cell: p => esc(fmtDate(p.paid_on)) },
        { label: 'Method', cell: p => `${esc(p.method)}${p.note ? `<span class="sub">${esc(p.note)}</span>` : ''}` },
        { label: 'Amount', cls: 'num', cell: p => esc(inr(p.amount)) },
        { label: 'Recorded by', cell: p => esc(p.user_name) },
        ...(isAdmin() ? [{ label: 'Actions', cls: 'cell-actions', cell: p => `<button class="btn small" type="button" data-pay-edit="${p.id}">Edit</button><button class="btn small danger" type="button" data-pay-del="${p.id}">Remove</button>` }] : []),
      ], s.payments, { empty: 'No payments recorded yet' })}
      ${(s.returns || []).length ? `<h3 class="section-gap">Returns</h3>${table([
        { label: 'Came back', cell: r => `${esc(fmtDate(r.received_on))}<span class="sub">${esc(r.user_name)}</span>` },
        { label: 'Books', cell: r => r.items.map(i => `${esc(i.book_name)} × ${i.qty}${i.damaged ? ` <span class="muted">(${i.damaged} damaged)</span>` : ''}`).join('<br>') },
        { label: 'Why', cell: r => `${esc(r.reason)}${r.note ? `<span class="sub">${esc(r.note)}</span>` : ''}` },
        { label: 'Value', cls: 'num', cell: r => esc(inr(r.amount)) + (r.charges ? '<span class="sub">with charges</span>' : '') },
        { label: 'Refund', cell: r => (r.refund_status === 'Waiting' ? pill('Waiting', 'amber').__raw : r.refund_status === 'Refunded' ? pill('Refunded', 'green').__raw : `<span class="muted">No refund</span>${r.closed_note ? `<span class="sub">${esc(r.closed_note)}</span>` : ''}`) },
      ], s.returns)}` : ''}
      ${(s.refunds || []).length ? `<h3 class="section-gap">Refunds</h3>${table([
        { label: 'Date', cell: f => esc(fmtDate(f.refunded_on)) },
        { label: 'Paid back by', cell: f => `${esc(f.method)}${f.reference ? `<span class="sub">${esc(f.reference)}</span>` : ''}${f.note ? `<span class="sub">${esc(f.note)}</span>` : ''}` },
        { label: 'Amount', cls: 'num', cell: f => esc(inr(f.amount)) },
        { label: 'Recorded by', cell: f => esc(f.user_name) },
        ...(isAdmin() ? [{ label: 'Actions', cls: 'cell-actions', cell: f => `<button class="btn small danger" type="button" data-ref-del="${f.id}">Remove</button>` }] : []),
      ], s.refunds)}` : ''}
      <h3 class="section-gap">Stock</h3>
      <ul class="timeline">${s.stock.map(m => `<li><strong>${esc(m.type)}</strong> · ${esc(m.book_name)} × ${m.qty}<div class="muted">${esc(fmtStamp(m.at))}${m.user_name ? ' · ' + esc(m.user_name) : ''}</div></li>`).join('')}</ul>
      <h3 class="section-gap">History</h3>
      <ul class="timeline">${s.history.map(h => `<li><strong>${esc(h.action.replace(/_/g, ' '))}</strong>${h.after && h.before ? ' · ' + Object.keys(h.after).map(k => `${esc(k.replace(/_/g, ' '))}: ${esc(h.before[k])} → ${esc(h.after[k])}`).join(', ') : ''}${h.reason ? ' · ' + esc(h.reason) : ''}
        <div class="muted">${esc(h.user_name || 'system')} · ${esc(fmtStamp(h.at))}</div></li>`).join('')}</ul>`,
    onMount: d => {
      d.querySelectorAll('[data-wa-order]').forEach(b => b.addEventListener('click', () => sendOrderMessage(s, b.dataset.waOrder)));
      const sf = d.querySelector('#ship-form');
      if (sf) onSubmit(sf, async v => { await api('PATCH', `/api/sales/${s.id}/shipping`, { courier: v.courier, tracking_no: v.tracking_no, gift_pack: !!v.gift_pack }); toast('Saved'); refresh(); });
      d.querySelectorAll('[data-move]').forEach(b => b.addEventListener('click', async () => {
        if (b.dataset.move === 'Dispatched' && post) { dispatchForm(s, refresh, () => openSale(id, after)); return; }
        b.disabled = true;
        try { await api('POST', `/api/sales/${s.id}/status`, { status: b.dataset.move }); toast(`${s.sale_no} is now ${b.dataset.move}`); refresh(); }
        catch (e) { b.disabled = false; toast(e.message, 'error'); }
      }));
      d.querySelector('#pay-btn')?.addEventListener('click', () => paymentForm(d.querySelector('#pay-slot'), s, refresh));
      d.querySelector('#edit-btn')?.addEventListener('click', () => editSaleForm(s, refresh, () => openSale(id, after)));
      d.querySelectorAll('[data-pay-edit]').forEach(b => b.addEventListener('click', () => editPaymentForm(s, s.payments.find(p => String(p.id) === b.dataset.payEdit), refresh, () => openSale(id, after))));
      d.querySelectorAll('[data-pay-del]').forEach(b => b.addEventListener('click', () => {
        const p = s.payments.find(x => String(x.id) === b.dataset.payDel);
        reasonBox({ title: `Remove the ${inr(p.amount)} payment?`, message: `The balance on ${esc(s.sale_no)} goes up by ${esc(inr(p.amount))}.`, confirmLabel: 'Remove payment', danger: true, back: () => openSale(id, after),
          run: reason => api('DELETE', `/api/payments/${p.id}`, { reason }), then: () => { toast('Payment removed'); refresh(); } });
      }));
      d.querySelector('#cancel-btn')?.addEventListener('click', () => cancelForm(s, after, () => openSale(id, after)));
      d.querySelector('#ret-btn')?.addEventListener('click', () => returnForm(s, refresh, () => openSale(id, after)));
      d.querySelectorAll('[data-refund]').forEach(b => b.addEventListener('click', () => refundForm(s, s.returns.find(x => String(x.id) === b.dataset.refund), refresh, () => openSale(id, after))));
      d.querySelectorAll('[data-norefund]').forEach(b => b.addEventListener('click', () => {
        reasonBox({ title: 'Close without a refund?', message: 'For example: the customer took another book instead, or the money was given back outside the app before.', confirmLabel: 'No refund', back: () => openSale(id, after),
          run: note => api('POST', `/api/returns/${b.dataset.norefund}/no-refund`, { note }), then: () => { toast('Closed without a refund'); refresh(); } });
      }));
      d.querySelectorAll('[data-ref-del]').forEach(b => b.addEventListener('click', () => {
        const f = s.refunds.find(x => String(x.id) === b.dataset.refDel);
        reasonBox({ title: `Remove the ${inr(f.amount)} refund?`, message: 'Its return waits for a refund again.', confirmLabel: 'Remove refund', danger: true, back: () => openSale(id, after),
          run: reason => api('DELETE', `/api/refunds/${f.id}`, { reason }), then: () => { toast('Refund removed'); refresh(); } });
      }));
    },
  });
}

function paymentForm(slot, s, done) {
  if (slot.firstChild) { slot.querySelector('input')?.focus(); return; }
  slot.innerHTML = html`<form class="inline-form" id="pay-form" novalidate>
    <div class="grid3">
      <div class="field"><label for="p-amt">Amount *</label><div class="money"><span>₹</span><input id="p-amt" name="amount" type="number" inputmode="numeric" min="1" max="${s.balance}" step="1" value="${s.balance}" required></div></div>
      <div class="field"><label for="p-m">Payment method *</label><select id="p-m" name="method">${raw(options(payMethods(), s.payment_method === 'COD' ? 'Cash' : s.payment_method, 'Select'))}</select></div>
      <div class="field"><label for="p-d">Payment date</label><input id="p-d" name="paid_on" type="date" max="${todayLocal()}" value="${todayLocal()}"></div>
    </div>
    <div class="field"><label for="p-n">Note</label><input id="p-n" name="note" maxlength="300"></div>
    <div class="btn-row"><button class="btn primary" type="submit">Save payment</button><button class="btn" type="button" id="p-x">Close</button></div>
  </form>`;
  slot.querySelector('#p-x').addEventListener('click', () => { slot.innerHTML = ''; });
  window.dispatchEvent(new CustomEvent('nm:form-open', { detail: { id: 'pay-form', el: slot.querySelector('#pay-form') } }));
  onSubmit(slot.querySelector('#pay-form'), async v => { await api('POST', `/api/sales/${s.id}/payments`, v); toast('Payment recorded'); done(); });
  slot.querySelector('#p-amt').focus();
}

/** Dispatch: the books that came back on a dispatched or delivered order (30 Nov 2026). */
async function returnForm(s, done, back) {
  const reasons = await get('/api/returns/reasons');
  const left = s.items.filter(i => i.qty > (i.returned || 0));
  const charges = (s.delivery_charge || 0) + (s.cod_charge || 0);
  drawer({
    title: `Record a return · ${s.sale_no}`,
    wide: true,
    body: html`<form id="r-form" novalidate>
      <p><b>${s.customer_name}</b> · ${[s.customer_phone, s.courier ? `sent by ${s.courier}${s.tracking_no ? ' (' + s.tracking_no + ')' : ''}` : '', `paid ${inr(s.amount_received)}`].filter(Boolean).join(' · ')}</p>
      <div class="field"><label for="r-on">Date received back *</label><input id="r-on" name="received_on" type="date" max="${todayLocal()}" value="${todayLocal()}" required></div>
      <div class="ret-head"><span>Book</span><span>Sent</span><span>Came back</span><span>Of these damaged</span></div>
      ${raw(left.map(i => `<div class="ret-row"><span>${esc(i.book_name)}</span><span>${i.qty - (i.returned || 0)}</span>
        <input type="number" inputmode="numeric" min="0" max="${i.qty - (i.returned || 0)}" data-item="${i.id}" data-k="qty" value="0" aria-label="Copies of ${esc(i.book_name)} that came back">
        <input type="number" inputmode="numeric" min="0" max="${i.qty - (i.returned || 0)}" data-item="${i.id}" data-k="damaged" value="0" aria-label="Damaged copies of ${esc(i.book_name)}"></div>`).join(''))}
      <div class="btn-row top-gap"><button class="btn small" type="button" id="r-all">Everything came back</button></div>
      <div class="field top-gap"><label for="r-why">Why it came back *</label><select id="r-why" name="reason">${raw(options(reasons, '', 'Select'))}</select></div>
      ${raw(charges ? `<label class="check"><input type="checkbox" name="charges" id="r-ch"> Give back the delivery and COD charges too (${esc(inr(charges))}): the parcel never reached the customer</label>` : '')}
      <div class="field"><label for="r-note">Note</label><textarea id="r-note" name="note" maxlength="500"></textarea></div>
      <div class="notice info" id="r-sum">Type how many copies came back.</div></form>`,
    foot: `<button class="btn" type="button" id="r-back">Back</button><button class="btn primary" type="submit" form="r-form">Save return</button>`,
    onMount: d => {
      const $ = q => d.querySelector(q);
      $('#r-back').addEventListener('click', back);
      const read = () => left.map(i => ({ item_id: i.id, qty: Number(d.querySelector(`[data-item="${i.id}"][data-k="qty"]`).value) || 0, damaged: Number(d.querySelector(`[data-item="${i.id}"][data-k="damaged"]`).value) || 0, unit: i.unit_price, name: i.book_name }));
      const sum = () => {
        const rows = read().filter(x => x.qty > 0);
        if (!rows.length) { $('#r-sum').textContent = 'Type how many copies came back.'; return; }
        const good = rows.reduce((a, x) => a + x.qty - Math.min(x.damaged, x.qty), 0); const bad = rows.reduce((a, x) => a + Math.min(x.damaged, x.qty), 0);
        const value = rows.reduce((a, x) => a + x.qty * x.unit, 0) + ($('#r-ch')?.checked ? charges : 0);
        const held = s.amount_received - s.refunded_amount; const kept = s.total_amount - s.returned_amount - value;
        const refund = Math.max(held - Math.max(kept, 0), 0);
        $('#r-sum').innerHTML = `On saving: <b>${good}</b> cop${good === 1 ? 'y goes' : 'ies go'} back into stock${bad ? `, <b>${bad}</b> recorded as damaged` : ''}. Value ${esc(inr(value))}. ${refund > 0 ? `A refund of <b>${esc(inr(refund))}</b> will wait for the Admin or a Manager.` : 'No money was paid for these, so there is nothing to refund.'}`;
      };
      d.addEventListener('input', sum); d.addEventListener('change', sum);
      $('#r-why').addEventListener('change', e => { if ($('#r-ch')) $('#r-ch').checked = /Not delivered/.test(e.target.value); sum(); });
      $('#r-all').addEventListener('click', () => { left.forEach(i => { d.querySelector(`[data-item="${i.id}"][data-k="qty"]`).value = i.qty - (i.returned || 0); }); sum(); });
      onSubmit($('#r-form'), async v => {
        const items = read().filter(x => x.qty > 0 || x.damaged > 0).map(({ item_id, qty, damaged }) => ({ item_id, qty, damaged }));
        if (!items.length) throw new Error('Type how many copies came back');
        if (!v.reason) throw new Error('Choose why it came back');
        const r = await api('POST', `/api/sales/${s.id}/returns`, { received_on: v.received_on, reason: v.reason, note: v.note, charges: !!v.charges, items });
        toast(r.refund_due > 0 ? `Return saved. A refund of ${inr(r.refund_due)} waits for the Admin.` : 'Return saved'); done();
      });
    },
  });
}

/** Admin or Manager: pay back the money for books that came back. */
function refundForm(s, r, done, back) {
  const books = r.items.map(i => `${i.book_name} × ${i.qty}${i.damaged ? ' (damaged)' : ''}`).join(' · ');
  const held = s.amount_received - s.refunded_amount;
  drawer({
    title: `Refund · ${s.sale_no}`,
    body: html`<form id="rf-form" novalidate>
      <p>Came back ${fmtDate(r.received_on)}: ${books}. Reason: ${r.reason}.</p>
      <dl class="totals"><dt>Paid on this order</dt><dd>${inr(s.amount_received)}</dd>${raw(s.refunded_amount ? `<dt>Refunded before</dt><dd>${esc(inr(s.refunded_amount))}</dd>` : '')}
        <dt>Returned books${r.charges ? ' and charges' : ''}</dt><dd>${inr(r.amount)}</dd><dt>Refund due</dt><dd class="big">${inr(r.refund_due)}</dd></dl>
      <div class="grid2 top-gap"><div class="field"><label for="rf-a">Refund amount *</label><div class="money"><span>₹</span><input id="rf-a" name="amount" type="number" inputmode="numeric" min="1" max="${held}" value="${r.refund_due}" required></div></div>
        <div class="field"><label for="rf-m">Paid back by *</label><select id="rf-m" name="method">${raw(options(['UPI', 'Bank Transfer', 'Cash', 'Other'], 'UPI'))}</select></div></div>
      <div class="grid2"><div class="field"><label for="rf-d">Date *</label><input id="rf-d" name="refunded_on" type="date" max="${todayLocal()}" value="${todayLocal()}"></div>
        <div class="field"><label for="rf-ref">UPI / bank reference</label><input id="rf-ref" name="reference" maxlength="100"></div></div>
      <div class="field"><label for="rf-n">Note</label><input id="rf-n" name="note" maxlength="300"></div>
      <div class="notice info">The order then shows Paid ${inr(s.amount_received)} · Refunded … · Net. Collections count the refund on its date.</div></form>`,
    foot: `<button class="btn" type="button" id="rf-back">Not now</button><button class="btn primary" type="submit" form="rf-form">Save refund</button>`,
    onMount: d => {
      d.querySelector('#rf-back').addEventListener('click', back);
      onSubmit(d.querySelector('#rf-form'), async v => { await api('POST', `/api/returns/${r.id}/refund`, v); toast('Refund saved'); done(); });
    },
  });
}

function cancelForm(s, after, back) {
  drawer({
    title: `Cancel ${s.sale_no}?`,
    body: html`<form id="cancel-form" novalidate>
      <p>The books reserved for this order go back to available stock. This cannot be undone.</p>
      ${raw(s.amount_received > 0 ? `<div class="notice warn">${esc(inr(s.amount_received))} has been received on this order. Refund it to the customer outside the app; the payment stays on record.</div>` : '')}
      <div class="field"><span class="label">Why?</span><div class="btn-row">${raw(['Duplicate entry', 'Customer cancelled', 'Wrong order'].map(r => `<button class="btn small" type="button" data-reason="${r}">${r}</button>`).join(''))}</div></div>
      <div class="field"><label for="c-r">Reason *</label><textarea id="c-r" name="reason" maxlength="300" required placeholder="Pick one above or type the reason"></textarea></div></form>`,
    foot: `<button class="btn" type="button" id="c-back">Keep order</button><button class="btn danger" type="submit" form="cancel-form">Cancel order</button>`,
    onMount: d => {
      d.querySelector('#c-back').addEventListener('click', back);
      d.querySelectorAll('[data-reason]').forEach(b => b.addEventListener('click', () => { const t = d.querySelector('#c-r'); t.value = b.dataset.reason; t.focus(); }));
      onSubmit(d.querySelector('#cancel-form'), async v => { await api('POST', `/api/sales/${s.id}/cancel`, v); toast(`${s.sale_no} cancelled`); after(); back(); });
    },
  });
}

/** Admin: correct a payment. */
function editPaymentForm(s, p, done, back) {
  drawer({
    title: `Edit payment on ${s.sale_no}`,
    body: html`<form id="pe-form" novalidate>
      <div class="grid2">
        <div class="field"><label for="pe-a">Amount *</label><div class="money"><span>₹</span><input id="pe-a" name="amount" type="number" inputmode="numeric" min="1" step="1" value="${p.amount}" required></div><div class="hint">At most ${inr(s.balance + p.amount)}, the amount still owed plus this payment.</div></div>
        <div class="field"><label for="pe-m">Payment method *</label><select id="pe-m" name="method">${raw(options([...new Set([...payMethods(), p.method])], p.method))}</select></div>
      </div>
      <div class="grid2">
        <div class="field"><label for="pe-d">Payment date *</label><input id="pe-d" name="paid_on" type="date" max="${todayLocal()}" value="${p.paid_on}"></div>
        <div class="field"><label for="pe-n">Note</label><input id="pe-n" name="note" maxlength="300" value="${p.note}"></div>
      </div>
      <div class="field"><label for="pe-r">Reason for the change *</label><textarea id="pe-r" name="reason" maxlength="300" required></textarea></div></form>`,
    foot: `<button class="btn" type="button" id="pe-back">Back</button><button class="btn primary" type="submit" form="pe-form">Save payment</button>`,
    onMount: d => {
      d.querySelector('#pe-back').addEventListener('click', back);
      onSubmit(d.querySelector('#pe-form'), async v => { await api('PATCH', `/api/payments/${p.id}`, v); toast('Payment changed'); done(); });
    },
  });
}

/** Admin: correct a saved sale — its details and its books. Stock and totals follow. */
function editSaleForm(s, done, back) {
  const books = state.books.filter(b => b.active || s.items.some(i => i.book_id === b.id)).sort((a, b) => a.name.localeCompare(b.name));
  const isOther = id => !!books.find(b => String(b.id) === String(id))?.no_stock;
  const line = i => `<tr><td class="c-book"><select aria-label="Book">${options(books.map(b => [b.id, b.name + (b.kind === 'Pack' ? ' (set)' : '')]), i?.book_id, 'Select book or set')}</select>
    <input data-title class="other-title${isOther(i?.book_id) ? '' : ' hidden'}" aria-label="Which book? (Other titles)" maxlength="120" placeholder="Which book? Type its name" value="${esc(i?.title || '')}"></td>
    <td class="c-qty"><input data-qty aria-label="Quantity" type="number" inputmode="numeric" min="1" step="1" value="${i?.qty ?? 1}"></td>
    <td class="c-price"><input data-price aria-label="Unit price" type="number" inputmode="numeric" min="0" step="1" value="${i?.unit_price ?? ''}"></td>
    <td class="c-total"></td><td class="c-x"><button class="btn small" type="button" data-remove aria-label="Remove this book">×</button></td></tr>`;
  drawer({
    wide: true, title: `Edit ${s.sale_no}`,
    body: html`<form id="es-form" novalidate>
      ${raw(s.imported ? '<div class="notice info">This order came from the old order sheet. Changing its books does not change stock.</div>' : `<div class="notice info">Changing the books also corrects stock for this ${esc(s.status.toLowerCase())} sale.</div>`)}
      ${raw(isAdmin() ? `<div class="grid2">
        <div class="field"><label for="es-date">${s.channel === 'Onsite' ? 'Visit date' : 'Sales date'}</label><input id="es-date" name="sale_date" type="date" max="${todayLocal()}" value="${esc(s.sale_date)}"></div>
        <div class="field"><label for="es-sp">Sales person</label><select id="es-sp" name="salesperson_id">${options(state.people.map(p => [p.id, p.name + (p.active ? '' : ' (inactive)')]), s.salesperson_id)}</select></div>
      </div>` : '<div class="notice info">You can change this order until it is dispatched. Its date and sales person stay as they are.</div>')}
      <div class="grid2">
        <div class="field"><label for="es-name">Customer name *</label><input id="es-name" name="customer_name" maxlength="150" value="${s.customer_name}"></div>
        <div class="field"><label for="es-phone">Customer contact number</label><input id="es-phone" name="customer_phone" type="tel" maxlength="30" value="${s.customer_phone}">
          ${raw(s.channel === 'Onsite' ? '' : '<div class="hint">A different number moves the sale to that customer.</div>')}</div>
      </div>
      <div class="field"><label for="es-addr">Address</label><textarea id="es-addr" name="address" maxlength="500">${s.address}</textarea></div>
      ${raw(s.channel === 'Online' ? `<div class="field"><label for="es-oid">Order ID *</label><input id="es-oid" name="platform_order_id" maxlength="80" value="${esc(s.platform_order_id)}"></div>` : '')}
      <fieldset><legend>Books</legend>
        <table class="lines"><thead><tr><th scope="col">Book</th><th scope="col">Quantity</th><th scope="col">Unit price (₹)</th><th scope="col" class="c-total">Total</th><th scope="col"><span class="sr-only">Remove</span></th></tr></thead><tbody id="es-lines">${raw(s.items.map(line).join(''))}</tbody></table>
        <div class="btn-row"><button class="btn small" type="button" id="es-add">Add another book</button></div>
        ${raw(s.channel === 'Onsite' ? '' : `<div class="grid2">
          <div class="field"><label for="es-dc">Delivery charge</label><div class="money"><span>₹</span><input id="es-dc" name="delivery_charge" type="number" inputmode="numeric" min="0" step="1" value="${s.delivery_charge || 0}"></div></div>
          <div class="field"><label for="es-cc">COD charge</label><div class="money"><span>₹</span><input id="es-cc" name="cod_charge" type="number" inputmode="numeric" min="0" step="1" value="${s.cod_charge || 0}"></div><div class="hint">Only for a COD order.</div></div>
        </div>`)}
        <dl class="totals"><dt>New total</dt><dd class="big" id="es-total"></dd><dt>Already received</dt><dd>${inr(s.amount_received)}</dd><dt>New balance</dt><dd id="es-bal"></dd></dl>
      </fieldset>
      <div class="grid2">
        <div class="field"><label for="es-pm">Payment method</label><select id="es-pm" name="payment_method">${raw(options([...new Set([...state.lists.payment_methods, ...(s.payment_method ? [s.payment_method] : [])])], s.payment_method, 'Not set'))}</select></div>
        <div class="field"><label for="es-due">Due date</label><input id="es-due" name="due_date" type="date" value="${s.due_date}"></div>
      </div>
      <div class="field"><label for="es-rem">Remarks</label><textarea id="es-rem" name="remarks" maxlength="1000">${s.remarks}</textarea></div>
      <div class="field"><label for="es-reason">Reason for the change *</label><textarea id="es-reason" name="reason" maxlength="300" required></textarea><div class="hint">Kept in the sale's history with your name and the time.</div></div>
    </form>`,
    foot: `<button class="btn" type="button" id="es-back">Back</button><button class="btn primary" type="submit" form="es-form">Save changes</button>`,
    onMount: d => {
      const lines = d.querySelector('#es-lines');
      const recalc = () => {
        let total = 0;
        for (const r of lines.querySelectorAll('tr')) { const t = (Number(r.querySelector('[data-qty]').value) || 0) * (Number(r.querySelector('[data-price]').value) || 0); total += t; r.querySelector('.c-total').textContent = inr(t); }
        total += (Number(d.querySelector('#es-dc')?.value) || 0) + (Number(d.querySelector('#es-cc')?.value) || 0);
        d.querySelector('#es-total').textContent = inr(total); const bal = total - s.amount_received;
        d.querySelector('#es-bal').textContent = bal < 0 ? `${inr(-bal)} less than was received` : inr(bal); d.querySelector('#es-bal').classList.toggle('due', bal !== 0);
      };
      lines.addEventListener('input', recalc); d.querySelector('#es-dc')?.addEventListener('input', recalc); d.querySelector('#es-cc')?.addEventListener('input', recalc);
      lines.addEventListener('change', e => {
        if (e.target.tagName !== 'SELECT') return;
        const b = books.find(x => String(x.id) === e.target.value); const tr = e.target.closest('tr'); const p = tr.querySelector('[data-price]');
        if (b && !b.no_stock && !p.value) p.value = b.price;
        tr.querySelector('[data-title]').classList.toggle('hidden', !b?.no_stock); recalc();
      });
      lines.addEventListener('click', e => { const x = e.target.closest('[data-remove]'); if (x && lines.querySelectorAll('tr').length > 1) { x.closest('tr').remove(); recalc(); } });
      d.querySelector('#es-add').addEventListener('click', () => { lines.insertAdjacentHTML('beforeend', line(null)); recalc(); });
      d.querySelector('#es-back').addEventListener('click', back);
      recalc();
      onSubmit(d.querySelector('#es-form'), async v => {
        const items = [...lines.querySelectorAll('tr')].map(r => ({ book_id: r.querySelector('select').value, qty: r.querySelector('[data-qty]').value, unit_price: r.querySelector('[data-price]').value,
          title: isOther(r.querySelector('select').value) ? r.querySelector('[data-title]').value.trim() || undefined : undefined })).filter(i => i.book_id);
        await api('PATCH', `/api/sales/${s.id}`, { ...v, items });
        toast(`${s.sale_no} changed`); window.dispatchEvent(new Event('nm:changed')); done();
      });
    },
  });
}

/** Mark an order Dispatched: courier and tracking number, then the WhatsApp message to the customer. */
function dispatchForm(s, done, back) {
  const couriers = state.shipping.couriers;
  drawer({
    wide: true,
    title: `Mark ${s.sale_no} as Dispatched`,
    body: html`<form id="dp-form" novalidate><div class="grid2">
        <div class="field"><label for="dp-c">Courier *</label><select id="dp-c" name="courier">${raw(options(couriers.map(c => c.name), s.courier || couriers[0]?.name))}</select></div>
        <div class="field"><label for="dp-t">Tracking number</label><input id="dp-t" name="tracking_no" maxlength="40" autocomplete="off" value="${s.tracking_no || ''}" placeholder="Type or scan"></div></div>
      <div class="field"><span class="label">Message to the customer</span><div class="wa-preview" id="dp-msg"></div></div>
      ${raw(waLink(s.customer_phone) ? '<label class="check"><input type="checkbox" name="send" checked> Open WhatsApp with this message after saving</label>' : '<p class="muted">This order has no number WhatsApp can use.</p>')}
      </form>`,
    foot: '<button class="btn" type="button" id="dp-back">Back</button><button class="btn primary" type="submit" form="dp-form">Mark as Dispatched</button>',
    onMount: (d, close) => {
      const f = d.querySelector('#dp-form');
      const preview = () => { d.querySelector('#dp-msg').textContent = orderMessage({ ...s, courier: f.courier.value, tracking_no: f.tracking_no.value.trim().toUpperCase() }, 'dispatched'); };
      f.addEventListener('input', preview); f.addEventListener('change', preview); preview();
      d.querySelector('#dp-back').addEventListener('click', back);
      onSubmit(f, async v => {
        // The WhatsApp tab is opened now, while this is still the click, and filled in once the order is saved
        // (browsers block windows opened later).
        const w = v.send ? window.open('about:blank', '_blank') : null;
        if (w) w.opener = null;
        try {
          const r = await api('POST', `/api/sales/${s.id}/status`, { status: 'Dispatched', courier: v.courier, tracking_no: v.tracking_no });
          if (w) { w.location.href = waLink(r.customer_phone, orderMessage(r, 'dispatched')); logOrderMessage(r, 'dispatched'); }
        } catch (err) { if (w) w.close(); throw err; }
        close(); toast(`${s.sale_no} is now Dispatched`); done();
      });
    },
  });
}
