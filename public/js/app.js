import { state, api, get, esc, html, raw, roleName, parseHash, loadLookups, toast, onSubmit, stateBox, closeDrawer, startTheme, canView, canEdit, isAdmin } from './core.js';
import * as dashboard from './pages/dashboard.js';
import * as sales from './pages/sales.js';
import * as customers from './pages/customers.js';
import * as calls from './pages/calls.js';
import * as profit from './pages/profit.js';
import * as settings from './pages/settings.js';
import * as dispatch from './pages/dispatch.js';
import * as webimport from './pages/webimport.js';
import * as books from './pages/books.js';
import * as inventory from './pages/inventory.js';
import * as stockcount from './pages/stockcount.js';
import * as users from './pages/users.js';
import * as followups from './pages/followups.js';
import * as insights from './pages/insights.js';
import * as pricelist from './pages/pricelist.js';
import * as delivery from './pages/delivery.js';
import * as dispatchWork from './pages/dispatch-work.js';
import * as targets from './pages/targets.js';
import * as usagePage from './pages/usage.js';
import { createTracker } from './usage.js';

// Feature use: counts per role and phone/computer, never per person (see public/js/usage.js).
const tracker = createTracker({ url: '/api/usage', tasks: ['s-form', 'pay-form', 'r-form', 'rf-form', 'call-form', 'dc-form', 'sc-line', 'rv-form', 'wi-form', 'c-form', 'fl-form', 'aw-form', 'cod-form', 'az-form'] });

const app = document.getElementById('app');
// Each menu item shows when the role can view one of its areas (Settings → Roles & access). Settings is Admin only.
const NAV = [
  { group: null, items: [{ path: 'dashboard', label: 'Dashboard', area: 'dashboard' }] },
  { group: 'Sales', items: [
    { path: 'sales', label: 'Sales', area: 'sales', not: 'dispatch' },
    { path: 'sales', label: 'Orders', area: 'sales', only: 'dispatch' },
    { path: 'customers', label: 'Customers', area: 'customers' },
    { path: 'followups', label: 'Follow-up lists', area: 'customers' },
    { path: 'prices', label: 'Prices & links', area: 'prices' },
    { path: 'webimport', label: 'Online uploads', area: 'webimport' },
  ] },
  { group: 'Dispatch', items: [
    { path: 'packing', label: 'To pack', area: 'dispatch' },
    { path: 'cod', label: 'COD to collect', area: 'dispatch' },
    { path: 'delivery', label: 'Delivery check', area: 'delivery' },
    { path: 'dispatch', label: 'Dispatch report', area: ['dispatch', 'reports'] },
  ] },
  { group: 'Tele-sales', items: [
    { path: 'calls', label: 'Calls', area: 'calls' },
    { path: 'callreport', label: 'Tele-sales report', area: ['calls', 'reports'] },
    { path: 'insights', label: 'Insights', area: 'insights' },
    { path: 'targets', label: 'Targets & bonus', area: 'targets' },
  ] },
  { group: 'Books', items: [
    { path: 'books', label: 'Book Master', area: 'books' },
    { path: 'inventory', label: 'Stock movements', area: 'stock' },
    { path: 'stockcount', label: 'Stock count', area: 'stockcount' },
    // Costs & profit is hidden for now; the page still works at #/profit.
  ] },
  { group: 'Manage', items: [
    { path: 'usage', label: 'Feature use', area: 'usage' },
    { path: 'settings', label: 'Settings', admin: true },
  ] },
];
const showItem = i => (i.admin ? isAdmin() : canView(i.area)) && (!i.only || state.me.role === i.only) && (!i.not || state.me.role !== i.not);

// The area each page belongs to. `edits`: the page has something to change, so View alone gets the view-only note.
const PAGE_AREA = {
  dashboard: { area: 'dashboard' }, sales: { area: 'sales', edits: true }, customers: { area: 'customers', edits: true }, customer: { area: 'customers', edits: true }, followups: { area: 'customers', edits: true }, insights: { area: 'insights' }, prices: { area: 'prices' }, delivery: { area: 'delivery', edits: true },
  dispatch: { area: ['dispatch', 'reports'], edits: 'dispatch' }, packing: { area: 'dispatch', edits: true }, cod: { area: 'dispatch', edits: true }, webimport: { area: 'webimport', edits: true }, calls: { area: 'calls', edits: true },
  callreport: { area: ['calls', 'reports'] }, targets: { area: 'targets' }, usage: { area: 'usage' }, books: { area: 'books', edits: true },
  inventory: { area: 'stock', edits: true }, stockcount: { area: 'stockcount', edits: true }, profit: { area: 'profit', edits: true }, settings: { admin: true }, users: { admin: true },
};

const ROUTES = {
  dashboard: dashboard.render,
  sales: sales.renderList,
  customers: customers.renderList,
  customer: customers.renderProfile,
  followups: followups.render,
  insights: insights.render,
  prices: pricelist.render,
  delivery: delivery.render,
  packing: dispatchWork.renderPacking,
  cod: dispatchWork.renderCod,
  targets: targets.render,
  usage: usagePage.render,
  calls: calls.renderList,
  profit: profit.render,
  settings: settings.render,
  dispatch: dispatch.render,
  webimport: webimport.render,
  callreport: calls.renderReport,
  books: books.render,
  inventory: inventory.render,
  stockcount: stockcount.render,
  users: () => { location.replace('#/settings?tab=users'); }, // Users now lives in Settings
  account: users.renderAccount,
};

// Single sign-in through NM Office (30 Nov 2026): when it is on, signing in happens at NM Office and Books' own
// password page stays at #/sign-in as a fallback.
let ssoInfo = null;
const ssoConfig = async () => (ssoInfo ??= await get('/api/sso').catch(() => ({ enabled: false })));
const toNmOffice = () => { location.assign(ssoInfo.start.replace(/back=[^&]*/, 'back=' + encodeURIComponent('/' + (location.hash && location.hash !== '#/sign-in' ? location.hash : '')))); };

/** Not signed in: with single sign-in on, go to NM Office, unless the person chose the Books password page or just signed out. */
async function signIn(message) {
  const c = await ssoConfig();
  if (c.enabled && !message && location.hash !== '#/sign-in') return toNmOffice();
  renderLogin(message, c.enabled && location.hash !== '#/sign-in');
}

function renderLogin(message, offerSso = false) {
  document.title = 'Sign in · Nalla Malayalam';
  if (offerSso) {
    app.innerHTML = html`<div class="login-wrap">
      <div class="login-art"><img class="login-logo" src="img/logo-white.png" alt="" width="640" height="784"><h1 class="sr-only">Nalla Malayalam</h1><p>Books, stock, sales and customers, in one place.</p></div>
      <main class="login-form"><div class="sso-login">
        <h2>Sign in</h2>
        ${raw(message ? `<div class="notice info">${esc(message)}</div>` : '')}
        <p class="muted">Sign in once with NM Office for Books and Online school.</p>
        <p><button class="btn primary" type="button" id="sso-go">Sign in with NM Office</button></p>
        <p class="small"><a href="#/sign-in" id="sso-local">Sign in with a Books password</a></p>
      </div></main></div>`;
    document.getElementById('sso-go').addEventListener('click', () => { history.replaceState(null, '', '#/dashboard'); toNmOffice(); });
    document.getElementById('sso-local').addEventListener('click', e => { e.preventDefault(); history.replaceState(null, '', '#/sign-in'); renderLogin(message, false); });
    return;
  }
  app.innerHTML = html`<div class="login-wrap">
    <div class="login-art">
      <img class="login-logo" src="img/logo-white.png" alt="" width="640" height="784">
      <h1 class="sr-only">Nalla Malayalam</h1>
      <p>Books, stock, sales and customers, in one place.</p>
    </div>
    <main class="login-form">
      <form id="login" novalidate>
        <h2>Sign in</h2>
        ${raw(ssoInfo && ssoInfo.enabled ? '<button class="btn primary sso-top" type="button" id="sso-back">Sign in with NM Office</button><p class="or-line"><span>or with a Books password</span></p>' : '')}
        <p class="muted">Use the account your Admin created for you.</p>
        ${raw(message ? `<div class="notice info">${esc(message)}</div>` : '')}
        <div class="field"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required></div>
        <div class="field"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required></div>
        <button class="btn${ssoInfo && ssoInfo.enabled ? '' : ' primary'}" type="submit">Sign in</button>
      </form>
    </main></div>`;
  const form = document.getElementById('login');
  // NM Office signs the person in and sends them back to the page they were on (the Dashboard from the sign-in page itself).
  document.getElementById('sso-back')?.addEventListener('click', () => toNmOffice());
  onSubmit(form, async d => {
    if (!d.email || !d.password) throw new Error('Enter your email and password');
    const r = await api('POST', '/api/login', d);
    state.me = r.user;
    if (location.hash === '#/sign-in') history.replaceState(null, '', '#/dashboard');
    await boot();
  });
}

function renderShell() {
  const me = state.me;
  document.title = 'Nalla Malayalam · Book sales';
  const nav = NAV.map(g => {
    const items = g.items.filter(showItem);
    if (!items.length) return '';
    return (g.group ? `<li class="nav-group" aria-hidden="true">${esc(g.group)}</li>` : '') +
      items.map(i => `<li><a href="#/${i.path}" data-nav="${i.path}">${esc(i.label)}</a></li>`).join('');
  }).join('');
  const demo = state.demo;
  app.innerHTML = `${demo ? `<div class="demo-bar" role="status"><b class="demo-tag">DEMO TIME</b><span><b>Practice data.</b> Nothing you do now is saved to the real books, stock, customers or orders.</span>
      <span class="demo-sp"></span><span class="small">Started${demo.started_by_name ? ' by ' + esc(demo.started_by_name) : ''}${demo.started_at ? ' · ' + esc(new Date(demo.started_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })) : ''}</span>
      ${isAdmin() ? '<button class="btn small" type="button" id="demo-stop">Stop demo</button>' : ''}</div>` : ''}
    <div class="topbar"><button type="button" id="menu-btn" aria-expanded="false" aria-controls="side">Menu</button>
      <span class="brand-mark logo-mask" aria-hidden="true"></span><strong>Nalla Malayalam</strong></div>
    <div class="shell">
      <nav class="side" id="side" aria-label="Main">
        <a class="brand" href="#/dashboard" aria-label="Nalla Malayalam, go to dashboard">
          <span class="brand-logo logo-mask" aria-hidden="true"></span>
          <span class="brand-sub">Book sales &amp; inventory</span></a>
        <ul class="nav">${nav}</ul>
        <div class="side-foot">
          <div class="who">${esc(me.name)}</div><div class="role">${esc(roleName(me.role))}</div>
          <a href="#/account">Change password</a> · <button class="linkbtn" type="button" id="logout">Sign out</button>
        </div>
      </nav>
      <main class="main" id="page" tabindex="-1"></main>
    </div>`;
  document.getElementById('demo-stop')?.addEventListener('click', async e => {
    e.target.disabled = true; e.target.textContent = 'Stopping…';
    try { await api('POST', '/api/demo/stop'); window.dispatchEvent(new Event('nm:demo')); } catch (err) { toast(err.message, 'error'); e.target.disabled = false; e.target.textContent = 'Stop demo'; }
  });
  document.getElementById('logout').addEventListener('click', async () => {
    await api('POST', '/api/logout').catch(() => {});
    state.me = null; history.replaceState(null, '', '#/dashboard'); signIn('You have signed out.');
  });
  const side = document.getElementById('side'); const mb = document.getElementById('menu-btn');
  mb.addEventListener('click', () => { const o = side.classList.toggle('open'); mb.setAttribute('aria-expanded', o); });
  side.addEventListener('click', e => { if (e.target.closest('a')) { side.classList.remove('open'); mb.setAttribute('aria-expanded', 'false'); } });
}

// Counts next to menu items: what is waiting for this person (worked out on the server for their role and records).
const COUNT_HINT = { calls: 'follow-ups due', delivery: 'orders to call', customers: 'website reviews waiting', sales: 'refunds to confirm', stockcount: 'stock count waiting', webimport: 'upload due' };
let countSeq = 0;
async function updateCounts() {
  const seq = ++countSeq;
  const c = await get('/api/menu-counts').catch(() => null);
  if (!c || seq !== countSeq) return;
  document.querySelectorAll('[data-nav]').forEach(a => {
    const k = a.dataset.nav, n = c[k];
    let b = a.querySelector('.nav-count');
    if (!n) { b?.remove(); return; }
    if (!b) { b = document.createElement('span'); b.className = 'nav-count'; a.append(b); }
    b.textContent = n > 99 ? '99+' : String(n);
    b.setAttribute('aria-label', `${n} ${COUNT_HINT[k] || 'waiting'}`); b.title = `${n} ${COUNT_HINT[k] || 'waiting'}`;
  });
}

/** A change in Roles & access shows on the person's next page open: their access is read again each time. */
async function refreshAccess() {
  const r = await get('/api/me').catch(() => null);
  if (!r || !r.user || !state.me) return;
  const key = u => JSON.stringify([u.role, u.perms, u.own]);
  if (key(r.user) !== key(state.me)) { state.me = r.user; renderShell(); }
}

let renderSeq = 0;
async function route() {
  if (!state.me) return;
  await refreshAccess();
  if (!state.me) return;
  closeDrawer();
  const { parts, query } = parseHash();
  const name = parts[0] || 'dashboard';
  const page = document.getElementById('page');
  if (!page) return; // signing in: the menu is not drawn yet (boot() routes once it is)
  document.querySelectorAll('[data-nav]').forEach(a => a.toggleAttribute('aria-current', false));
  const navName = { customer: 'customers' }[name] || name;
  document.querySelector(`[data-nav="${navName}"]`)?.setAttribute('aria-current', 'page');
  const fn = ROUTES[name];
  const seq = ++renderSeq;
  const started = performance.now();
  if (fn) tracker.page(name);
  updateCounts();
  if (!fn) { page.innerHTML = stateBox('error', 'Page not found', 'Use the menu to find what you need.'); return; }
  const pa = PAGE_AREA[name];
  if (pa && (pa.admin ? !isAdmin() : !canView(pa.area))) { page.innerHTML = stateBox('error', 'You do not have access', 'Ask the Admin if you need this page.'); return; }
  const editArea = pa && pa.edits ? (pa.edits === true ? pa.area : pa.edits) : null;
  const viewOnly = !!(editArea && !pa.admin && !canEdit(editArea));
  page.innerHTML = stateBox('loading');
  // Render into a detached container and swap it in only if this is still the latest navigation,
  // so a slow page can never overwrite the page the user moved on to.
  const view = document.createElement('div');
  try {
    await fn(view, { id: parts[1], query, isCurrent: () => seq === renderSeq });
    if (seq !== renderSeq) return;
    if (viewOnly) view.querySelector('.page-head')?.insertAdjacentHTML('afterend', '<div class="notice info view-only">You have view-only access to this page.</div>');
    page.replaceChildren(view);
    page.focus({ preventScroll: true });
    tracker.load(name, performance.now() - started); tracker.seen(view);
  } catch (err) {
    if (seq !== renderSeq) return;
    if (err.status === 403) page.innerHTML = stateBox('error', 'You do not have access', 'Ask the Admin if you need this page.');
    else if (err.status === 404) page.innerHTML = stateBox('error', 'Not found', err.message);
    else page.innerHTML = stateBox('error', 'Could not load this page', err.message);
  }
}

async function boot() {
  try {
    const r = await get('/api/me');
    state.me = r.user; state.demo = r.demo || null;
  } catch { state.me = null; }
  if (!state.me) return signIn();
  if (location.hash === '#/sign-in') history.replaceState(null, '', '#/dashboard');
  await loadLookups();
  renderShell();
  if (!location.hash || location.hash === '#/') history.replaceState(null, '', '#/dashboard');
  await route();
}

startTheme();
window.addEventListener('hashchange', route);
// The session ended while in use: with single sign-in on, NM Office signs the person in again (and brings them back here).
window.addEventListener('nm:signed-out', async () => { if (state.me) { state.me = null; const c = await ssoConfig(); if (c.enabled) toNmOffice(); else renderLogin('Your session has ended. Please sign in again.'); } });
window.addEventListener('nm:changed', () => { loadLookups().catch(() => {}); updateCounts(); });
// After Roles & access is saved: fetch this user's access again and redraw the menu and page.
window.addEventListener('nm:access', async () => { try { state.me = (await get('/api/me')).user; renderShell(); await route(); } catch { /* next load */ } });
// Demo time started or stopped (here, or by the Admin elsewhere): reload everything on the other data, and say so.
let demoSwitching = false;
window.addEventListener('nm:demo', async () => {
  if (demoSwitching || !state.me) return; demoSwitching = true;
  try {
    const was = !!state.demo; const r = await get('/api/me'); state.me = r.user; state.demo = r.demo || null;
    if (was !== !!state.demo) {
      await loadLookups(); renderShell(); await route();
      toast(state.demo ? 'Demo time has started: you are now on practice data. Nothing you do is saved to the real data.' : 'Demo time has ended: you are back on the real data.');
    } else { renderShell(); await route(); }
  } catch { /* next request tries again */ } finally { demoSwitching = false; }
});
window.addEventListener('unhandledrejection', e => { toast(e.reason?.message || 'Something went wrong', 'error'); });
boot();
