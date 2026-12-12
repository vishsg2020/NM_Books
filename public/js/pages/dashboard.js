import { get, esc, html, raw, inr, fmtDate, fmtMonth, pill, state, table, options, parseHash, setQuery, formData, qs, addDays, canEdit, canView } from '../core.js';
import { columnChart, barList, areaChart } from '../charts.js';
import { raceCard, teamCard, placeAll } from './targets.js';

const metric = (label, value, href, tone = '') =>
  `<a class="metric ${tone}" href="${href}"><span class="metric-label">${esc(label)}</span><span class="metric-value">${esc(value)}</span></a>`;
const group = (title, items) => `<section class="metric-group" aria-label="${esc(title)}"><h2>${esc(title)}</h2>${items.join('')}</section>`;

const recentTable = (rows, showPerson) => table([
  { label: 'Sale', cell: r => `<a href="#/sales?open=${r.id}">${esc(r.sale_no)}</a><span class="sub">${esc(fmtDate(r.sale_date))}</span>` },
  { label: 'Customer', cell: r => `${esc(r.customer_name)}<span class="sub">${esc(r.channel)}${showPerson ? ' · ' + esc(r.salesperson_name) : ''}</span>` },
  { label: 'Amount', cls: 'num', cell: r => esc(inr(r.total_amount)) },
  { label: 'Payment', cell: r => pill(r.payment_status).__raw },
], rows, { empty: 'No sales yet', emptyHint: 'Sales appear here as soon as they are recorded.' });

const lowStockTable = rows => table([
  { label: 'Book', cell: b => `${esc(b.name)}<span class="sub">${esc(b.sku)}</span>` },
  { label: 'Available', cls: 'num', cell: b => `${b.available}${b.reserved ? `<span class="sub">${b.reserved} reserved</span>` : ''}` },
  { label: 'Minimum', cls: 'num', cell: b => String(b.min_stock) },
  { label: 'Status', cell: b => pill(b.available <= 0 ? 'Out of stock' : 'Low stock').__raw },
], rows, { empty: 'No books are running low' });

export async function render(page) {
  const d = await get('/api/dashboard');
  // Monthly reminder: the website's orders are due for upload until someone uploads them this month.
  const due = canEdit('webimport') ? await get('/api/imports/website').catch(() => null) : null;
  const reminder = due && due.due ? `<div class="notice warn"><strong>Monthly reminder.</strong> Download the ${esc(due.month)} orders from the website and upload them here. Orders already in the app are ignored. <a href="#/webimport">Upload website orders</a></div>` : '';
  // Monthly stock count (30 Nov 2026): from the 1st until this month's count is saved; refunds waiting for the Admin or a Manager.
  const sc = canEdit('stockcount') ? await get('/api/stock-counts').catch(() => null) : null;
  const scNote = !sc ? '' : sc.open && sc.open.status === 'Checking' && sc.can_confirm
    ? `<div class="notice warn"><strong>The ${esc(sc.open.month)} stock count is waiting for you.</strong> Check the differences and save them. <a href="#/stockcount">Stock count</a></div>`
    : sc.due ? `<div class="notice warn"><strong>The ${esc(sc.month)} stock count is due.</strong> ${sc.open ? 'It has been started.' : 'Count every book on the shelf.'} <a href="#/stockcount">${sc.open ? 'Continue the count' : 'Start the count'}</a></div>` : '';
  const rf = ['admin', 'manager'].includes(state.me.role) && canEdit('sales') ? await get('/api/refunds/waiting').catch(() => []) : [];
  const rfNote = rf.length ? `<div class="notice warn"><strong>${rf.length} refund${rf.length === 1 ? '' : 's'} to confirm.</strong> Books came back on orders that were paid. <a href="#/sales?payment_status=refund">See them</a></div>` : '';
  const m = d.metrics; const month = fmtMonth(d.month); const m1 = `${d.month}-01`;
  // Targets and bonus (3 Dec 2026): the person's own race, at the top when they have a target this month.
  const race = (await get('/api/targets/me').catch(() => ({ race: null }))).race;
  const raceHtml = race ? raceCard(race) : '';
  const team = ['admin', 'manager'].includes(state.me.role) && canEdit('targets');
  const head = `<div class="page-head"><div><h1>Good to see you, ${esc(state.me.name.split(' ')[0])}</h1><div class="sub">${esc(fmtDate(d.today))}</div></div>
    ${canEdit('sales') && !['dispatch', 'online'].includes(state.me.role) ? '<div class="actions"><a class="btn primary" href="#/sales?new=1">Record a sale</a></div>' : ''}</div>` + reminder + scNote + rfNote + raceHtml + (team ? '<div id="team-race"></div>' : '');
  const dispatchGroup = () => group('Orders to dispatch', [
    metric('Awaiting packing', m.awaiting_packing, '#/sales?status=Confirmed', m.awaiting_packing ? 'attention' : ''),
    metric('Packing', m.packing, '#/sales?status=Packing'),
    metric('Ready to dispatch', m.ready, '#/sales?status=Ready%20to%20Dispatch', m.ready ? 'attention' : ''),
    metric('Dispatched, not yet delivered', m.dispatched, '#/sales?status=Dispatched'),
  ]);

  if (d.role === 'dispatch') {
    page.innerHTML = head + `<div class="metric-groups">${dispatchGroup()}
      ${group('Stock', [metric('Books at or below minimum', m.low_stock, '#/books?low=1', m.low_stock ? 'attention' : '')])}</div>
      <section class="panel"><h2>Low stock</h2>${lowStockTable(d.low_stock)}</section>`;
    placeAll(page);
    return;
  }

  const mine = !d.channels; // a sales team member sees their own figures
  const salesGroups = [
    group(mine ? 'My sales' : 'Sales', [
      metric('Today', inr(m.sales_today), `#/sales?date_from=${d.today}&date_to=${d.today}`),
      metric('Orders today', m.orders_today, `#/sales?date_from=${d.today}&date_to=${d.today}`),
      metric(`${month}`, inr(m.sales_month), `#/sales?date_from=${m1}`),
      metric(`Orders in ${month}`, m.orders_month, `#/sales?date_from=${m1}`),
      metric(`Books sold in ${month}`, m.books_month, `#/sales?date_from=${m1}`),
    ]),
    group('Collections', [
      metric(`Collected in ${month}`, inr(m.collected_month), `#/sales?date_from=${m1}`),
      metric('Outstanding', inr(m.outstanding), '#/sales?payment_status=outstanding', m.outstanding ? 'attention' : ''),
      metric('Orders with a balance', m.outstanding_orders, '#/sales?payment_status=outstanding'),
      metric('Overdue orders', m.overdue_orders, '#/sales?payment_status=overdue', m.overdue_orders ? 'alert' : ''),
    ]),
  ];
  if (mine) {
    page.innerHTML = head + `<div class="metric-groups">${salesGroups.join('')}</div>
      <section class="panel"><h2>My recent sales</h2>${recentTable(d.recent, false)}</section>`;
    placeAll(page);
    return;
  }
  page.innerHTML = head + `<div class="metric-groups">${salesGroups.join('')}
      ${group(`Channels in ${month}`, d.channels.map(c => metric(`${c.channel} · ${c.orders} order${c.orders === 1 ? '' : 's'}`, inr(c.amount), `#/sales?channel=${encodeURIComponent(c.channel)}&date_from=${m1}`)))}
      ${dispatchGroup()}
      ${group('Books & customers', [
        metric('Books at or below minimum', m.low_stock, '#/books?low=1', m.low_stock ? 'attention' : ''),
        metric('Customers', m.customers, '#/customers'),
      ])}
    </div>
    <div id="trends"></div>
    <div class="cols top-gap">
      <section class="panel"><h2>Recent sales</h2>${recentTable(d.recent, true)}</section>
      <section class="panel"><h2>Low stock</h2>${lowStockTable(d.low_stock)}</section>
    </div>`;
  placeAll(page);
  if (team) await teamCard(page.querySelector('#team-race'));
  if (canView('reports')) await renderTrends(page.querySelector('#trends'), d.today);
}

// ---------- Business KPIs (12 Dec 2026) ----------
const ICON = {
  cash: '<path d="M3 7h18v10H3z M7 12h.01 M17 12h.01"/><circle cx="12" cy="12" r="2.5"/>',
  bag: '<path d="M6 8h12l-1 12H7z M9 8V6a3 3 0 0 1 6 0v2"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6 M16 4.5a3 3 0 0 1 0 5.5 M18 14.5c1.8.8 3 2.6 3 4.5"/>',
  trend: '<path d="M4 18l5-6 4 3 7-8 M14 7h6v6"/>',
};
const icon = (k, tone = '') => `<span class="kc-icon ${tone}" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON[k]}</svg></span>`;
const money = v => (v < 0 ? '−' + inr(-v) : inr(v));
const fmtN = v => Number(v || 0).toLocaleString('en-IN');
const chg = (v, label = 'vs previous') => (v === null || v === undefined ? `<span class="kc-note">none in the period before</span>`
  : `<span class="kc-chg ${v >= 0 ? 'up' : 'down'}">${v >= 0 ? '↑' : '↓'} ${Math.abs(v).toLocaleString('en-IN')}% ${label}</span>`);
const pctTxt = v => (v === null || v === undefined ? '—' : `${v.toLocaleString('en-IN')}%`);

function kpiCards(k) {
  const g = k.growth; const c = g.change || {};
  const card = (label, value, ic, tone, ch, note) => `<article class="kc"><div class="kc-top"><span class="kc-label">${esc(label)}</span>${icon(ic, tone)}</div>
    <div class="kc-val">${esc(value)}</div>${g.change ? chg(ch) : `<span class="kc-note">${esc(note)}</span>`}</article>`;
  return `<div class="kc-row">
    ${card('Net revenue', inr(g.net), 'cash', '', c.net, 'after returns')}
    ${card('Orders', fmtN(g.orders), 'bag', '', c.orders, 'not cancelled')}
    ${card('New customers', fmtN(g.new_customers), 'users', 'blue', c.new_customers, 'first order in this period')}
    ${card('Avg. order value', inr(g.aov), 'trend', 'grey', c.aov, 'net revenue per order')}
  </div>`;
}

function revenuePanel(k, link) {
  const MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const lab = p => (k.group === 'month' ? { label: MONS[Number(p.slice(5, 7)) - 1], sub: p.slice(2, 4) === k.to.slice(2, 4) && k.from.slice(0, 4) === k.to.slice(0, 4) ? '' : `'${p.slice(2, 4)}` }
    : { label: `${Number(p.slice(8))} ${MONS[Number(p.slice(5, 7)) - 1]}`, sub: '' });
  const rows = k.series.map(r => {
    const a = k.group === 'month' ? `${r.period}-01` : r.period;
    const b = k.group === 'month' ? addDays(monthStart(a, -1), -1) : k.group === 'week' ? addDays(a, 6) : a;
    const { label, sub } = lab(r.period);
    return { label, sub, value: r.net, prev: r.prev, href: link({ date_from: a < k.from ? k.from : a, date_to: b > k.to ? k.to : b }),
      tip: `${k.group === 'week' ? 'Week of ' : ''}${label}${sub ? ' ' + sub : ''}: ${inr(r.net)} · ${r.orders} order${r.orders === 1 ? '' : 's'}${r.prev !== null ? ` (before: ${inr(r.prev)})` : ''}` };
  });
  const f = k.forecast;
  const fc = f ? `<p class="rev-fc">At this pace, <b>${inr(f.net)}</b> and <b>${fmtN(f.orders)} orders</b> by the end of the month${f.target_orders ? ` · team target ${fmtN(f.target_orders)} orders (on pace for ${fmtN(f.target_forecast)})` : ''}.</p>` : '';
  return `<section class="panel rev-panel"><div class="rev-head"><h2>Revenue</h2><span class="rev-legend"><span class="lg-now"></span>This period${k.previous ? '<span class="lg-prev"></span>Previous period' : ''}</span></div>
    <div class="rev-total"><b>${inr(k.growth.net)}</b><span class="muted">across ${fmtN(k.growth.orders)} orders in this period</span></div>${fc}
    ${areaChart(rows, { title: 'Net revenue by ' + k.group, cls: 'area-wide' })}${areaChart(rows, { title: 'Net revenue by ' + k.group, width: 360, height: 230, cls: 'area-narrow' })}
    <p class="muted small">Net revenue: order totals less what came back; cancelled orders are left out. Tap a point to see its orders.</p></section>`;
}

function kpiGroups(k) {
  const tile = (label, value, note, tip = '', tone = '') => `<div class="mini ${tone}"${tip ? ` title="${esc(tip)}"` : ''}><span class="mini-l">${esc(label)}</span><b>${esc(value)}</b><span class="mini-n">${note}</span></div>`;
  const p = k.profit, c = k.customers, o = k.operations, t = k.team;
  const best = p.channels.filter(x => x.contribution_per_order !== null).slice(0, 2).map(x => `${esc(x.name)} ${esc(money(x.contribution_per_order))}`).join(' · ');
  const mix = p.channels.slice(0, 3).map(x => `${esc(x.name)} ${x.share}%`).join(' · ');
  const costNote = p.costed_share === null ? 'no sales in this period' : p.costed_share < 100 ? `costs set for ${p.costed_share}% of sales · <a href="#/profit">Profit page</a>` : 'after book, packing, postage, fees';
  const sect = (title, q, tiles) => `<section class="kgroup"><h2>${esc(title)}</h2><p class="muted small">${esc(q)}</p><div class="mini-grid">${tiles.join('')}</div></section>`;
  return `<div class="kgroups">
    ${sect('Profit and cash', 'Are we making money, and is it coming in?', [
      tile('Gross margin', pctTxt(p.margin), costNote, 'What is left of each rupee of sales after printing, packing, postage, royalty, commission and marketplace fees (the Profit page costs). An estimate.'),
      tile('Contribution per order', p.contribution_per_order === null ? '—' : money(p.contribution_per_order), best || 'set costs on the Profit page', 'Average order value times gross margin: what one order leaves to pay salaries, rent and profit.'),
      tile('Collected', pctTxt(p.collected), p.to_collect ? `${esc(inr(p.to_collect))} still to come` : 'all paid', 'Money received (less refunds) against net revenue of the period.'),
      tile(`COD late (over ${p.cod_days} days)`, fmtN(p.cod_late), p.cod_late ? `${esc(inr(p.cod_late_amount))} waiting · <a href="#/cod">COD to collect</a>` : 'none waiting', 'COD orders sent more than 4 days ago and not yet paid (all dates).', p.cod_late ? 'warn' : ''),
    ])}
    ${sect('Customers', 'Are they coming back and buying more?', [
      tile('Repeat customers', pctTxt(c.repeat_rate), `${fmtN(c.repeat_buyers)} of ${fmtN(c.buyers)} buyers had ordered before`, 'Buyers in this period who had ordered before. Amazon and website buyers without a phone number are not counted.'),
      tile('Revenue from repeat buyers', pctTxt(c.repeat_revenue_share), c.repeat_revenue_change === null ? 'of revenue from known customers' : `${c.repeat_revenue_change >= 0 ? '↑' : '↓'} ${Math.abs(c.repeat_revenue_change)} pts vs previous`, 'Share of revenue (from customers with a phone number) that came from people who had ordered before.'),
      tile('Multi-series orders', pctTxt(c.multi_series), 'of orders · 2+ series or 2+ sets', 'Orders with a two- or three-series set, or two or more sets: the upsell rate.'),
      tile('Value per customer', c.value_per_customer === null ? '—' : inr(c.value_per_customer), 'lifetime, all their orders', 'All net revenue from known customers divided by the number of customers: what a customer is worth over time.'),
    ])}
    ${sect('Operations and stock', 'Is the engine keeping up?', [
      tile('Order to dispatch', o.dispatch_median_days === null ? '—' : `${o.dispatch_median_days.toLocaleString('en-IN')} day${o.dispatch_median_days === 1 ? '' : 's'}`, o.dispatched ? `median · ${o.dispatch_within_2}% within 2 days` : 'no orders sent from the app yet', 'Days from the order to its books leaving the shelf, for orders dispatched in the app.'),
      tile('Returned (RTO)', pctTxt(o.returned_rate), `${fmtN(o.returned)} order${o.returned === 1 ? '' : 's'} came back`, 'Posted orders where books came back, against posted orders that went out. Each costs postage both ways.', o.returned_rate > 5 ? 'warn' : ''),
      tile('Cancelled', pctTxt(o.cancelled_rate), `${fmtN(o.cancelled)} order${o.cancelled === 1 ? '' : 's'}`, 'Cancelled orders against all orders placed in the period.'),
      tile('Stock cover', o.stock_cover_days === null ? '—' : `${fmtN(o.stock_cover_days)} days`, o.lowest ? `lowest: ${esc(o.lowest.name)} ${fmtN(o.lowest.days)} days` : 'no books went out in 30 days', 'Free stock against what went out a day over the last 30 days: how long the shelf lasts at this pace.', o.lowest && o.lowest.days < 15 ? 'warn' : ''),
    ])}
    ${sect('Sales team', 'Is the team converting?', [
      tile('Calls to orders', pctTxt(t.call_conversion), `${fmtN(t.call_sales)} sales from ${fmtN(t.calls)} calls`, 'Calls in the period that ended in a sale.'),
      tile('Revenue per salesperson', t.per_person === null ? '—' : inr(t.per_person), t.pace ? `${t.pace.on_pace} of ${t.pace.people} on target pace` : `${fmtN(t.people)} tele-sales ${t.people === 1 ? 'person' : 'people'}`, 'Net revenue of tele-sales orders divided by the number of tele-sales people who sold.'),
      tile('Channel mix', p.channels.length ? `${p.channels[0].share}%` : '—', mix || 'no sales', 'Share of sales by channel, largest first.'),
      tile('Discount given', pctTxt(t.discount), 'off MRP, on average', 'How far below MRP books and sets sold, on average (offers, coupons and set prices).'),
    ])}
  </div>`;
}

// ---------- Sales trends (charts) ----------
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const RANGES = [['month', 'This month'], ['last_month', 'Last month'], ['3m', 'Last 3 months'], ['12m', 'Last 12 months'], ['all', 'All time'], ['custom', 'Custom dates']];
const monthStart = (date, back = 0) => { let [y, m] = date.split('-').map(Number); m -= back; while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; } return `${y}-${String(m).padStart(2, '0')}-01`; };
function rangeDates(range, today, q) {
  if (range === 'month') return [monthStart(today), today];
  if (range === 'last_month') return [monthStart(today, 1), addDays(monthStart(today), -1)];
  if (range === '3m') return [monthStart(today, 2), today];
  if (range === '12m') return [monthStart(today, 11), today];
  if (range === 'custom') return [q.date_from || '', q.date_to || ''];
  return ['', ''];
}

async function renderTrends(box, today) {
  const q = parseHash().query; const range = q.range || '12m';
  box.innerHTML = html`<form class="filters top-gap" id="t-filters">
      <div class="field"><label for="t-range">Period</label><select id="t-range" name="range">${raw(options(RANGES, range))}</select></div>
      <div class="field ${range === 'custom' ? '' : 'hidden'}" data-custom><label for="t-from">From</label><input id="t-from" name="date_from" type="date" value="${q.date_from}"></div>
      <div class="field ${range === 'custom' ? '' : 'hidden'}" data-custom><label for="t-to">To</label><input id="t-to" name="date_to" type="date" value="${q.date_to}"></div>
      <div class="field"><label for="t-group">Show by</label><select id="t-group" name="group">${raw(options([['day', 'Day'], ['week', 'Week'], ['month', 'Month']], q.group, 'Automatic'))}</select></div>
      <div class="field"><label for="t-ch">Channel</label><select id="t-ch" name="channel">${raw(options(['Tele-sales', 'Online', 'Onsite'], q.channel, 'All channels'))}</select></div>
      <div class="field"><label for="t-sp">Sales person</label><select id="t-sp" name="salesperson">${raw(options(state.people.map(p => [p.id, p.name]), q.salesperson, 'Everyone'))}</select></div>
      <div class="field"><label for="t-b">Book or set</label><select id="t-b" name="book_id">${raw(options(state.books.map(b => [b.id, b.name]), q.book_id, 'All'))}</select></div>
    </form><div id="t-body"></div>`;
  const form = box.querySelector('#t-filters'); const body = box.querySelector('#t-body');
  let seq = 0;
  const load = async () => {
    const f = formData(form); const mine = ++seq;
    box.querySelectorAll('[data-custom]').forEach(el => el.classList.toggle('hidden', f.range !== 'custom'));
    const [from, to] = rangeDates(f.range, today, f);
    // Only while the Dashboard is still the page shown: a slow first load must not wipe the filters of the page opened since.
    if ((parseHash().parts[0] || 'dashboard') === 'dashboard') setQuery({ ...f, range: f.range === '12m' ? '' : f.range, date_from: f.range === 'custom' ? f.date_from : '', date_to: f.range === 'custom' ? f.date_to : '' });
    const common = { channel: f.channel, salesperson: f.salesperson, book_id: f.book_id };
    let t, k;
    try { [t, k] = await Promise.all([get('/api/dashboard/trends' + qs({ date_from: from, date_to: to, group: f.group, ...common })), get('/api/dashboard/kpis' + qs({ date_from: from, date_to: to, ...common }))]); }
    catch (e) { if (mine === seq) body.innerHTML = `<div class="notice error">${esc(e.message)}</div>`; return; }
    if (mine !== seq) return; // a newer choice was made while this was loading
    const link = extra => '#/sales' + qs({ date_from: from, date_to: to, ...common, ...extra });
    const tt = t.totals;
    const periodRow = r => {
      const p = r.period; let label, sub = '', a, b;
      if (t.group === 'month') { const [y, m] = p.split('-').map(Number); label = MON[m - 1]; sub = String(y); a = p + '-01'; b = addDays(monthStart(a, -1), -1); }
      else if (t.group === 'week') { const [, m, dd] = p.split('-').map(Number); label = `${dd} ${MON[m - 1]}`; a = p; b = addDays(p, 6); }
      else { const [, m, dd] = p.split('-').map(Number); label = String(dd); sub = MON[m - 1]; a = b = p; }
      if (from && a < from) a = from; if (to && b > to) b = to;
      return { label, sub, value: r.amount, tip: `${t.group === 'week' ? 'Week of ' : ''}${label} ${t.group === 'day' ? sub : t.group === 'month' ? sub : ''}: ${inr(r.amount)} · ${r.orders} order${r.orders === 1 ? '' : 's'}`, href: link({ date_from: a, date_to: b }) };
    };
    const unit = { day: 'day', week: 'week', month: 'month' }[t.group];
    const kpi = (l, v, s2 = '') => `<div class="kpi"><span class="l">${esc(l)}</span><span class="v">${esc(v)}</span><span class="s">${esc(s2)}</span></div>`;
    const orders = r => `${r.orders} order${r.orders === 1 ? '' : 's'}`;
    body.innerHTML = `${kpiCards(k)}${revenuePanel(k, link)}${kpiGroups(k)}
      <div class="chart-grid">
        <section class="panel"><h2>Sales by product</h2>${barList(t.byProduct.map(r => ({ label: r.label, value: r.amount, note: `${r.qty} sold`, href: link({ book_id: r.id }) })), { title: 'Sales by product' })}</section>
        <section class="panel"><h2>Sales by person</h2>${barList(t.byPerson.map(r => ({ label: r.label, value: r.amount, note: orders(r), href: link({ salesperson: r.id }) })), { title: 'Sales by person' })}</section>
        <section class="panel"><h2>Sales by district</h2>${barList(t.byLocation.map(r => ({ label: r.label, value: r.amount, note: orders(r) })), { title: 'Sales by district' })}</section>
        <section class="panel"><h2>Sales by channel</h2>${barList(t.byChannel.map(r => ({ label: r.label, value: r.amount, note: orders(r), href: link({ channel: r.label }) })), { title: 'Sales by channel' })}
          <h2 class="top-gap">Payment</h2>${barList(t.byPayment.map(r => ({ label: r.label, value: r.amount, note: orders(r) })), { title: 'Payment' })}</section>
      </div>`;
  };
  form.addEventListener('change', load);
  form.addEventListener('submit', e => e.preventDefault());
  await load();
}

