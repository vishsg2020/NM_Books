// Settings (Admin): theme, discounts, charges, and the choices offered in the app's dropdown lists.
import { api, get, esc, html, raw, onSubmit, toast, state, applyTheme, options } from '../core.js';
import * as users from './users.js';
import * as accessPage from './access.js';

const TABS = [['general', 'General'], ['users', 'Users'], ['access', 'Roles & access']];

const THEME_NAMES = { green: 'Nalla Malayalam green', blue: 'Blue', teal: 'Teal', maroon: 'Maroon', purple: 'Purple', orange: 'Orange', charcoal: 'Charcoal' };

const ORDER = ['payment_methods', 'call_statuses', 'call_outcomes', 'location_types', 'customer_types'];
const HELP = {
  payment_methods: 'Offered when a sale or a payment is recorded.',
  call_statuses: 'Offered when a call is logged. Every status except Answered counts as not answered in the report.',
  call_outcomes: 'Offered for an answered call.',
  location_types: 'Offered when a visit is recorded: every type except Exhibition, which has its own option on Record a sale.',
  customer_types: 'Offered on a customer\'s details. Onsite location types are added here automatically.',
};

const AMOUNTS = [
  ['delivery_charge', 'Delivery charge (₹)', 'Added to a tele-sales order. 0 switches delivery charges off.'],
  ['free_delivery_above', 'Free delivery above (₹)', 'No delivery charge when the books come to more than this. 0: always charge.'],
  ['cod_charge', 'COD charge (₹)', 'Added when the payment method is COD. 0 switches it off.'],
  ['bulk_min_copies', 'Bulk order: copies in one order', 'A customer with an order of this many copies or more is a bulk order customer.'],
  ['bulk_min_amount', 'Bulk order: order amount (₹)', 'An order of this amount or more also counts. 0 switches the amount rule off.'],
];

// Settings (Admin only) in three tabs: General, Users, Roles & access.
export async function render(page, ctx = {}) {
  const q = ctx.query || {};
  const tab = TABS.some(([k]) => k === q.tab) ? q.tab : 'general';
  page.innerHTML = html`<div class="page-head"><div><h1>Settings</h1><div class="sub">Changes apply for everyone at once.</div></div></div>
    <nav class="tabs" aria-label="Settings">${raw(TABS.map(([k, l]) => `<a href="#/settings${k === 'general' ? '' : '?tab=' + k}" ${k === tab ? 'aria-current="page"' : ''}>${esc(l)}</a>`).join(''))}</nav>
    <div id="set-tab"></div>`;
  const sub = page.querySelector('#set-tab');
  await ({ general: renderGeneral, users: users.render, access: accessPage.render })[tab](sub, ctx);
  if (state.demo && tab !== 'general') sub.insertAdjacentHTML('afterbegin', '<div class="notice warn"><b>Demo time is on.</b> Users and Roles & access cannot be changed until the Admin stops it (Settings → General → Demo time).</div>');
}

// ---------- Demo time ----------
const when = iso => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
async function renderDemo(box) {
  const d = await get('/api/demo');
  const c = d.counts;
  const lastLine = d.last ? `Last demo: ${esc(when(d.last.started_at))} to ${esc(when(d.last.stopped_at))}, by ${esc(d.last.started_by_name || '—')}.` : 'No demo yet.';
  const kept = c && c.customers ? `The practice data carries on from the last demo: ${c.sales} orders (${c.sales_added} added in demos), ${c.customers} customers, ${c.calls} calls.` : 'The first demo fills the practice data: your Book Master, prices and settings, with made-up customers, orders and calls.';
  box.innerHTML = `<h2>Demo time</h2>
    <p class="muted">For training or showing the app. While Demo time is on, <b>everyone</b> works on practice data: your Book Master, prices and settings, with made-up customers, orders and calls. Nothing done then reaches the real data. Everyone keeps their own login, password and access.</p>
    ${d.on ? `<div class="demo-state on" role="status"><span class="dot" aria-hidden="true"></span><div><b>Demo time is on</b> — started by ${esc(d.started_by_name || '—')} at ${esc(when(d.started_at))}.<br><span class="muted small">No real work can be recorded until you stop it. Customers' own feedback links still save to the real data.</span></div></div>
      <div class="btn-row"><button class="btn primary" type="button" data-demo="stop">Stop demo — back to real data</button><button class="btn" type="button" data-demo="ask-reset">Reset practice data</button></div>`
    : `<div class="demo-state" role="status"><span class="dot" aria-hidden="true"></span><div><b>Demo time is off.</b> Everyone is working on the real data.<br><span class="muted small">${kept} ${lastLine}</span></div></div>
      <p class="small"><b>When you start it:</b></p><ul class="small demo-list"><li>Everyone signed in moves to the practice data straight away; a yellow DEMO TIME band shows at the top of every page.</li>
        <li>Settings → Users and Roles & access are locked; they stay as they are in the real app.</li><li>It stays on until you press <b>Stop demo</b>.</li></ul>
      <div class="btn-row"><button class="btn primary" type="button" data-demo="ask-start">Start Demo time…</button>${c && c.customers ? '<button class="btn" type="button" data-demo="ask-reset">Reset practice data</button>' : ''}</div>`}
    <div id="demo-confirm"></div>`;
  const confirmBox = box.querySelector('#demo-confirm');
  box.onclick = async e => {
    const b = e.target.closest('[data-demo]'); if (!b) return;
    const what = b.dataset.demo;
    if (what === 'ask-start') { confirmBox.innerHTML = '<div class="notice warn"><b>Start Demo time for everyone?</b> Anyone recording real orders or calls right now moves to the practice data, and what they save will not count. <div class="btn-row top-gap"><button class="btn primary" type="button" data-demo="start">Yes, start Demo time</button><button class="btn" type="button" data-demo="cancel">Cancel</button></div></div>'; confirmBox.querySelector('[data-demo="start"]').focus(); return; }
    if (what === 'ask-reset') { confirmBox.innerHTML = '<div class="notice warn"><b>Reset the practice data?</b> Everything practised in demos is cleared, and the sample orders, customers and calls come back as at the first demo. The real data is not touched. <div class="btn-row top-gap"><button class="btn primary" type="button" data-demo="reset">Yes, reset</button><button class="btn" type="button" data-demo="cancel">Cancel</button></div></div>'; return; }
    if (what === 'cancel') { confirmBox.innerHTML = ''; return; }
    const label = { start: 'Starting Demo time…', stop: 'Stopping…', reset: 'Resetting the practice data…' }[what];
    box.querySelectorAll('button').forEach(x => { x.disabled = true; }); b.textContent = label;
    try {
      await api('POST', `/api/demo/${what}`);
      // Start and stop: the app switches over and says so (app.js). Reset: just redraw.
      if (what === 'reset') { toast('Practice data reset'); renderDemo(box); } else window.dispatchEvent(new Event('nm:demo'));
    } catch (err) { toast(err.message, 'error'); renderDemo(box); }
  };
}

async function renderGeneral(page) {
  const { lists, locked, listNames } = state; const ch = state.charges || {};
  const d = state.discounts || {}; const groups = state.discountGroups || []; const chans = state.discountChannels || [];
  const current = document.documentElement.dataset.theme || 'green';
  page.innerHTML = html`<section class="panel demo-panel" id="demo-panel"><h2>Demo time</h2><p class="muted">Loading…</p></section>
    <section class="panel"><h2>Theme</h2><p class="muted">The colours of the whole app, the logo and the sign-in page included, for everyone. Others see it the next time they open the app.</p>
      <form id="f-theme" novalidate><div class="swatches" role="radiogroup" aria-label="Theme">${raw((state.themes || Object.keys(THEME_NAMES)).map(t => `<label class="swatch t-${t}"><input type="radio" name="name" value="${t}" ${t === current ? 'checked' : ''}><span class="chip-colour" aria-hidden="true"></span><span>${esc(THEME_NAMES[t] || t)}</span></label>`).join(''))}</div>
        <button class="btn primary" type="submit">Use this theme</button></form></section>
    <section class="panel"><h2>Discounts</h2><p class="muted">Percent off the MRP for each kind of set and channel. Single books, single series and onsite or exhibition sales sell at MRP. Which set belongs to which group is set in the Book Master.</p>
      <form id="f-disc" novalidate><div class="table-wrap"><table class="responsive"><thead><tr><th scope="col">Set</th>${raw(chans.map(([, l]) => `<th scope="col" class="num">${esc(l)} (%)</th>`).join(''))}</tr></thead>
        <tbody>${raw(groups.map(([g, gl]) => `<tr><td data-label="Set"><div>${esc(gl)}</div></td>${chans.map(([c, cl]) => `<td class="num" data-label="${esc(cl)}"><div><input class="pct" name="${g}:${c}" type="number" inputmode="decimal" min="0" max="90" step="0.5" aria-label="${esc(gl)}, ${esc(cl)}" value="${d[g] ? d[g][c] : ''}"></div></td>`).join('')}</tr>`).join(''))}</tbody></table></div>
        <button class="btn primary top-gap" type="submit">Save discounts</button></form></section>
    <section class="panel"><h2>Customer messages</h2><p class="muted">The WhatsApp messages the team sends from Customers and Follow-up lists. In a message, these are filled in for each customer: {name} their first name, {link} their own feedback link, {review_link}, {website}, {coupon}, {product} and {price} (the book chosen, at the WhatsApp price), {academy_text}, {academy_link}. In the order messages also {order_no}, {date}, {items}, {charges}, {total}, {payment} (how to pay, from the UPI ID), {courier}, {tracking}, {tracking_link}.</p>
      <form id="f-msg" novalidate>
        <div class="grid2">${raw((state.messageFields || []).map(([k, l]) => `<div class="field${k === 'academy_text' ? ' span2' : ''}"><label for="m-${k}">${esc(l)}</label>${k === 'academy_text' ? `<textarea id="m-${k}" name="${k}" rows="2" maxlength="600">${esc(state.messages[k] || '')}</textarea>` : `<input id="m-${k}" name="${k}" maxlength="600" value="${esc(state.messages[k] || '')}" ${k.endsWith('_url') ? 'type="url" placeholder="https://…"' : ''}>`}
          ${k === 'coupon' ? '<div class="hint">Sent once a customer shows their website review. For example: THANKYOU10 (10% off your next order on the website).</div>' : k === 'review_url' ? '<div class="hint">Where customers write a review. Empty: the website address is used.</div>' : ''}</div>`).join(''))}</div>
        ${raw([...(state.messageKinds || []), ...(state.orderKinds || [])].map(([k, l, h]) => `<div class="field"><label for="mt-${k}">${esc(l)}</label><textarea id="mt-${k}" name="t:${k}" rows="3" maxlength="1000">${esc(state.messages.templates[k] || '')}</textarea><div class="hint">${esc(h)}</div></div>`).join(''))}
        <button class="btn primary" type="submit">Save customer messages</button></form></section>
    <section class="panel"><h2>Feedback page</h2><p class="muted">How the page looks when a customer opens their feedback link. It opens in Malayalam with an English switch. A customer who already answered keeps the look they answered in. "Your child's story" and the chat also ask what changed for the child and the child's age.</p>
      <form id="f-fbp" novalidate><fieldset class="msg-types"><legend class="sr-only">Page style</legend>${raw((state.feedbackStyles || []).map(([k, l, h]) => `<label class="msg-type"><input type="radio" name="style" value="${k}" ${k === state.feedbackPage.style ? 'checked' : ''}><span><b>${esc(l)}</b><small>${esc(h)}</small></span></label>`).join(''))}</fieldset>
        <button class="btn primary" type="submit">Save feedback page</button></form></section>
    <section class="panel"><h2>Labels and bills</h2><p class="muted">Printed on every address label and bill.</p>
      <form id="f-ship" novalidate><div class="grid2">${raw((state.shippingFields || []).map(([k, l]) => `<div class="field${k === 'from_address' ? ' span2' : ''}"><label for="sh-${k}">${esc(l)}</label><input id="sh-${k}" name="${k}" maxlength="300" value="${esc(state.shipping[k] || '')}"></div>`).join(''))}</div>
        <div class="field"><label for="sh-cour">Couriers, one per line: name | tracking page</label><textarea id="sh-cour" name="couriers" rows="3">${esc(state.shipping.couriers.map(c => `${c.name} | ${c.url}`).join('\n'))}</textarea>
          <div class="hint">The tracking page is sent in the Dispatched message.</div></div>
        <button class="btn primary" type="submit">Save label details</button></form></section>
    <section class="panel"><h2>Delivery check</h2><p class="muted">Dispatch → Delivery check lists our own parcels (not Amazon or Flipkart) this many days after they are marked Dispatched, for the dispatch team to call.</p>
      <form id="f-dc" novalidate><div class="field"><label for="dc-days">Days after dispatch</label><select id="dc-days" name="days">${raw(state.deliveryCheck.day_choices.map(n => `<option value="${n}" ${n === state.deliveryCheck.days ? 'selected' : ''}>${n} days</option>`).join(''))}</select></div>
        <button class="btn primary" type="submit">Save</button></form></section>
    <section class="panel"><h2>Next book</h2><p class="muted">Customers → Next book lists customers who have the first book of a step but not the next one, and have bought nothing for the waiting time.</p>
      <form id="f-next" novalidate>
        <div class="field"><label for="nb-m">Waiting time after their last purchase</label><select id="nb-m" name="months">${raw([1, 2, 3, 6].map(m => `<option value="${m}" ${m === state.nextBook.months ? 'selected' : ''}>${m} month${m === 1 ? '' : 's'}</option>`).join(''))}</select></div>
        <div id="nb-steps"></div>
        <div class="btn-row"><button class="btn small" type="button" id="nb-add">Add a step</button><button class="btn primary" type="submit">Save next-book steps</button></div></form></section>
    <section class="panel"><h2>Order charges and bulk orders</h2><p class="muted">The charges are added to a tele-sales order when ticked on the sale form. The bulk rule drives the "Bulk order customers" filter on the Customers page.</p>
      <form id="f-charges" novalidate><div class="grid2">${raw(AMOUNTS.map(([k, l, h]) => `<div class="field"><label for="a-${k}">${esc(l)}</label><input id="a-${k}" name="${k}" type="number" inputmode="numeric" min="0" step="1" value="${ch[k] ?? 0}"><div class="hint">${esc(h)}</div></div>`).join(''))}</div>
        <button class="btn primary" type="submit">Save charges and bulk rule</button></form></section>
    ${raw(ORDER.map(k => `<section class="panel"><h2>${esc(listNames[k])}</h2><p class="muted">${esc(HELP[k])}</p>
      <form id="f-${k}" data-list="${k}" novalidate>
        <div class="field"><label for="t-${k}">One choice per line</label><textarea id="t-${k}" name="values" rows="${Math.max(lists[k].length + 1, 4)}">${esc(lists[k].join('\n'))}</textarea>
          <div class="hint">Needed by the app and cannot be removed: ${esc(locked[k].join(', '))}. Removing a choice does not change records that already use it.</div></div>
        <button class="btn primary" type="submit">Save ${esc(listNames[k].toLowerCase())}</button></form></section>`).join(''))}
`;
  renderDemo(page.querySelector('#demo-panel')).catch(err => { page.querySelector('#demo-panel').innerHTML = `<h2>Demo time</h2><div class="notice error">${esc(err.message)}</div>`; });
  onSubmit(page.querySelector('#f-theme'), async v => { const r = await api('PUT', '/api/settings/theme', { name: v.name }); applyTheme(r.name); toast('Theme changed'); renderGeneral(page); });
  page.querySelector('#f-theme').addEventListener('change', e => { if (e.target.name === 'name') applyTheme(e.target.value); }); // a preview; saved with the button
  onSubmit(page.querySelector('#f-disc'), async v => {
    const body = {}; for (const [k, val] of Object.entries(v)) { const [g, c] = k.split(':'); (body[g] = body[g] || {})[c] = val; }
    state.discounts = await api('PUT', '/api/settings/discounts', body); window.dispatchEvent(new Event('nm:changed')); toast('Discounts saved'); renderGeneral(page);
  });
  onSubmit(page.querySelector('#f-fbp'), async v => { state.feedbackPage = await api('PUT', '/api/settings/feedback-page', { style: v.style }); toast('Feedback page saved'); renderGeneral(page); });
  onSubmit(page.querySelector('#f-dc'), async v => { state.deliveryCheck = await api('PUT', '/api/settings/delivery-check', { days: Number(v.days) }); toast('Delivery check saved'); renderGeneral(page); });
  onSubmit(page.querySelector('#f-ship'), async v => { state.shipping = await api('PUT', '/api/settings/shipping', v); toast('Label details saved'); renderGeneral(page); });
  // Next-book steps: a row per step, "first book → next book".
  const books = state.books.filter(b => b.active && b.sku !== 'OTHER').map(b => [b.sku, b.name]);
  const stepsBox = page.querySelector('#nb-steps');
  const stepRow = ([a, b] = ['', '']) => `<div class="nb-row"><label class="sr-only">First book</label><select data-a>${options(books, a, 'Choose')}</select><span aria-hidden="true">→</span><label class="sr-only">Next book</label><select data-b>${options(books, b, 'Choose')}</select><button class="btn small" type="button" data-del aria-label="Remove this step">×</button></div>`;
  stepsBox.innerHTML = state.nextBook.steps.map(stepRow).join('');
  page.querySelector('#nb-add').addEventListener('click', () => stepsBox.insertAdjacentHTML('beforeend', stepRow()));
  stepsBox.addEventListener('click', e => { if (e.target.closest('[data-del]')) e.target.closest('.nb-row').remove(); });
  onSubmit(page.querySelector('#f-next'), async v => {
    const steps = [...stepsBox.querySelectorAll('.nb-row')].map(r => [r.querySelector('[data-a]').value, r.querySelector('[data-b]').value]).filter(([a, b]) => a || b);
    state.nextBook = await api('PUT', '/api/settings/next-book', { months: Number(v.months), steps }); toast('Next-book steps saved'); renderGeneral(page);
  });
  onSubmit(page.querySelector('#f-msg'), async v => {
    const body = { templates: {} };
    for (const [k, val] of Object.entries(v)) { if (k.startsWith('t:')) body.templates[k.slice(2)] = val; else body[k] = val; }
    state.messages = await api('PUT', '/api/settings/messages', body); toast('Customer messages saved'); renderGeneral(page);
  });
  onSubmit(page.querySelector('#f-charges'), async v => { state.charges = await api('PUT', '/api/settings/charges', v); toast('Saved'); renderGeneral(page); });
  page.querySelectorAll('form[data-list]').forEach(form => onSubmit(form, async v => {
    const r = await api('PUT', '/api/settings/lists', { [form.dataset.list]: v.values.split('\n') });
    state.lists = r.lists; toast('Saved'); renderGeneral(page);
  }));
}
