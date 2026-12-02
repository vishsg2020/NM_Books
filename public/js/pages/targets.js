// Monthly targets and bonus (3 Dec 2026): the race on a person's Dashboard, the team race and award suggestions for the
// Admin and Managers, and the Targets & bonus page (race board, setting targets, month results, the bonus plan).
import { api, get, esc, inr, fmtDate, state, table, options, parseHash, setQuery, toast, isAdmin, canEdit, canView } from '../core.js';

const pctText = n => `${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;
const thisMonth = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7);
const addMonth = (m, n) => { let [y, mo] = m.split('-').map(Number); mo += n; while (mo > 12) { mo -= 12; y++; } while (mo < 1) { mo += 12; y--; } return `${y}-${String(mo).padStart(2, '0')}`; };
const monthLabel = m => new Date(m + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const BADGE_ICON = { 50: '🥉', 75: '🥈', 100: '🥇', 120: '🏆' };

/** Positions and widths are set through the DOM (the page's security policy allows no inline styles). */
export function placeAll(root) {
  root.querySelectorAll('[data-pos]').forEach(el => { el.style.left = `${Math.max(0, Math.min(100, Number(el.dataset.pos)))}%`; });
  root.querySelectorAll('[data-w]').forEach(el => { el.style.width = `${Math.max(0, Math.min(100, Number(el.dataset.w)))}%`; });
}

/** The race track: 0 to a little past the target (or the last bonus step), the finish line at 100%, a flag per step. */
function track(r, { small = false } = {}) {
  const last = r.steps.length ? r.steps[r.steps.length - 1][0] : r.target;
  const scale = Math.max(last, Math.ceil(r.target * 1.2), r.orders, 1);
  const at = n => (100 * n) / scale;
  return `<div class="track${small ? ' small' : ''}" role="img" aria-label="${esc(`${r.orders} of ${r.target} paid orders, ${pctText(r.pct)} of target`)}">
    <div class="track-lane"><div class="track-fill" data-w="${at(r.orders)}"></div></div>
    ${small ? '' : r.steps.map(([o, a]) => `<div class="track-step${r.orders >= o ? ' on' : ''}" data-pos="${at(o)}"><span class="o">${o}</span><span class="a">${esc(inr(a))}</span></div>`).join('')}
    <div class="track-finish" data-pos="${at(r.target)}" aria-hidden="true">🏁</div>
    <div class="track-runner" data-pos="${at(r.orders)}" aria-hidden="true">🏃</div>
  </div>`;
}

/** The person's own race, at the top of their Dashboard. */
export function raceCard(r) {
  const e = r.earnings;
  const badges = [50, 75, 100, 120].map(p => { const b = r.badges.find(x => x.pct === p); return `<div class="badge${b ? ' on' : ''}"><span class="c" aria-hidden="true">${BADGE_ICON[p]}</span><span class="t">${p}%</span><span class="d">${b ? esc(fmtDate(b.on)) : 'to win'}</span></div>`; }).join('');
  const shelf = [...r.awards.map(a => `<div class="trophy" title="${esc(a.note || '')}"><span class="i" aria-hidden="true">${a.icon}</span><span>${esc(a.title)}</span><span class="muted">${esc(monthLabel(a.month))}</span></div>`),
    ...r.shelf.map(s => `<div class="trophy"><span class="i" aria-hidden="true">${BADGE_ICON[Math.max(...s.badges)]}</span><span>${esc(pctText(s.pct))}</span><span class="muted">${esc(s.month_name)}</span></div>`)].join('');
  return `<section class="panel race" aria-labelledby="race-h">
    <div class="race-top"><div><h2 id="race-h">${esc(r.month_name)} race</h2><div class="sub">${r.days_left} day${r.days_left === 1 ? '' : 's'} left · target ${r.target} paid orders</div></div>
      ${r.streak ? `<span class="streak">🔥 ${r.streak}-day streak</span>` : ''}</div>
    ${track(r)}
    <p class="race-line"><b>${r.orders}</b> paid order${r.orders === 1 ? '' : 's'} · <b>${pctText(r.pct)}</b> of ${r.target}${r.orders < r.target && r.pace_per_day ? ` · about <b>${r.pace_per_day} a day</b> to finish` : r.orders >= r.target ? ' · <b>target reached</b>' : ''}</p>
    ${r.hold ? `<div class="notice warn"><strong>Bonus waiting:</strong> ${esc(r.hold.why)}. It is paid once that money comes in.</div>` : ''}
    <div class="earn">
      <div class="earn-card"><span class="k">Bonus so far</span><span class="v">${esc(inr(r.hold ? e.bonus_waiting : e.bonus))}</span><span class="h">${r.hold ? 'Waiting (see above)' : r.step ? `${r.step.orders}-order step reached` : `First step at ${r.steps[0] ? r.steps[0][0] : '—'} orders`}</span></div>
      <div class="earn-card"><span class="k">Next jump</span><span class="v">${e.next ? `+${esc(inr(e.next.amount))}` : 'Top step!'}</span><span class="h">${e.next ? `at ${e.next.orders} orders · ${e.next.to_go} to go` : 'Every step reached this month'}</span></div>
      <div class="earn-card"><span class="k">Big-order extras</span><span class="v">${esc(inr(e.extras))}</span><span class="h">${r.extras_count} big order${r.extras_count === 1 ? '' : 's'}${r.last_extra ? ` · last: ${esc(r.last_extra.label)} +${esc(inr(r.last_extra.amount))}` : ''}</span></div>
    </div>
    <div class="race-cols"><div><h3>Milestones</h3><div class="badges">${badges}</div></div>
      <div><h3>Trophy shelf</h3>${shelf ? `<div class="shelf">${shelf}</div>` : '<p class="muted small">Badges and awards you win stay here.</p>'}</div></div>
  </section>`;
}

/** Award suggestions with Give award / Not this time (Dashboard card and the Race tab). */
function suggestionList(sug) {
  if (!sug.length) return '<p class="muted small">No award suggestions right now.</p>';
  return `<ul class="award-list">${sug.map((s, i) => `<li><span class="i" aria-hidden="true">${s.icon}</span><div><b>${esc(s.title)}</b> · ${esc(s.name)}<span class="sub">${esc(s.why)}${s.month !== thisMonth() ? ` · ${esc(monthLabel(s.month))}` : ''}</span></div>
    <div class="btn-row"><button class="btn small primary" type="button" data-give="${i}">Give award</button><button class="btn small" type="button" data-skip="${i}">Not this time</button></div></li>`).join('')}</ul>`;
}
function wireSuggestions(box, sug, after) {
  box.addEventListener('click', async e => {
    const g = e.target.closest('[data-give]'), k = e.target.closest('[data-skip]');
    if (!g && !k) return;
    const s = sug[Number((g || k).dataset.give ?? (g || k).dataset.skip)];
    (g || k).disabled = true;
    try {
      await api('POST', g ? '/api/targets/awards' : '/api/targets/awards/skip', { user_id: s.user_id, month: s.month, kind: s.kind });
      toast(g ? `${s.title}: given to ${s.name}` : 'Suggestion passed over'); after();
    } catch (x) { (g || k).disabled = false; toast(x.message, 'error'); }
  });
}

const boardTable = rows => table([
  { label: 'Person', cell: r => `${esc(r.name)}${r.hold ? '<span class="sub warn-text">Bonus waiting</span>' : ''}` },
  { label: 'Race', cls: 'race-cell', cell: r => track({ ...r, steps: [] }, { small: true }) },
  { label: 'Paid orders', cls: 'num', cell: r => `${r.orders} / ${r.target}<span class="sub">${esc(pctText(r.pct))}</span>` },
  { label: 'Bonus', cls: 'num', cell: r => `${esc(inr(r.bonus))}${r.extras_amount ? `<span class="sub">+${esc(inr(r.extras_amount))} extras</span>` : ''}` },
], rows, { empty: 'Nobody has a target this month', emptyHint: isAdmin() ? 'Set targets on Targets & bonus → Targets.' : 'The Admin sets targets.' });

/** The Admin's and a Manager's Dashboard card: everyone's race and the award suggestions. */
export async function teamCard(box) {
  const b = await get('/api/targets/board').catch(() => null);
  if (!b || (!b.rows.length && !b.suggestions.length)) { box.innerHTML = ''; return; }
  box.innerHTML = `<section class="panel race-team"><div class="race-top"><h2>Team race · ${esc(b.month_name)}</h2><a class="btn small" href="#/targets">Targets & bonus</a></div>
    ${boardTable(b.rows)}<h3 class="top-gap">Award suggestions</h3><div id="sug">${suggestionList(b.suggestions)}</div></section>`;
  placeAll(box);
  wireSuggestions(box.querySelector('#sug'), b.suggestions, () => teamCard(box));
}

/** Straight after a sale: the big-order extra it earned (if the person has a target). */
export async function extraToast(saleId) {
  const r = await get(`/api/targets/extra/${saleId}`).catch(() => null);
  if (r && r.extra) toast(`Big order! +${inr(r.extra.amount)} for you (${r.extra.label})`);
}

// ---------- The Targets & bonus page ----------
const TABS = () => [
  ...(['admin', 'manager'].includes(state.me.role) ? [['race', 'Race'], ['set', 'Targets']] : []),
  ['results', 'Month results'], ['plan', 'Bonus plan'],
];
export async function render(page, { query }) {
  const tabs = TABS(); const tab = tabs.some(t => t[0] === query.tab) ? query.tab : tabs[0][0];
  const month = /^\d{4}-\d{2}$/.test(query.month || '') ? query.month : thisMonth();
  page.innerHTML = `<div class="page-head"><div><h1>Targets &amp; bonus</h1><div class="sub">Paid orders each month, bonus steps and big-order extras. Each person sees their own race on their Dashboard.</div></div></div>
    <nav class="tabs" aria-label="Targets">${tabs.map(([k, l]) => `<a href="#/targets?tab=${k}${tab !== 'plan' ? `&month=${month}` : ''}" class="tab"${k === tab ? ' aria-current="page"' : ''}>${esc(l)}</a>`).join('')}</nav>
    ${tab === 'plan' ? '' : `<form class="filters" id="tg-month"><div class="field"><label for="tg-m">Month</label><input id="tg-m" name="month" type="month" value="${month}"></div></form>`}
    <div id="tg-body" class="top-gap"></div>`;
  page.querySelector('#tg-m')?.addEventListener('change', e => { setQuery({ tab, month: e.target.value || thisMonth() }); render(page, { query: parseHash().query }); });
  const body = page.querySelector('#tg-body');
  if (tab === 'race') await raceTab(body, month, () => render(page, { query: parseHash().query }));
  if (tab === 'set') await setTab(body, month);
  if (tab === 'results') await resultsTab(body, month);
  if (tab === 'plan') await planTab(body);
}

async function raceTab(body, month, again) {
  const b = await get(`/api/targets/board?month=${month}`);
  const { plan, awards } = await get('/api/targets/plan');
  body.innerHTML = `${month < plan.start_month ? `<div class="notice info">Targets start counting in ${esc(monthLabel(plan.start_month))}.</div>` : ''}
    <section class="panel"><h2>${esc(b.month_name)}${b.final ? '' : ' · not final yet'}</h2>${boardTable(b.rows)}</section>
    <div class="cols top-gap">
      <section class="panel"><h2>Award suggestions</h2><div id="sug">${suggestionList(b.suggestions)}</div></section>
      <section class="panel"><h2>Give an award</h2>
        <form id="aw-form" novalidate>
          <div class="field"><label for="aw-p">Person</label><select id="aw-p" name="user_id" required>${options(b.rows.map(r => [r.user_id, r.name]), '', 'Choose')}</select></div>
          <div class="field"><label for="aw-k">Award</label><select id="aw-k" name="kind" required>${options(Object.entries(awards).filter(([, a]) => a.manual).map(([k, a]) => [k, `${a.icon} ${a.title}`]), '', 'Choose')}</select></div>
          <div class="field"><label for="aw-n">Note (shown to the person)</label><input id="aw-n" name="note" maxlength="300"></div>
          <button class="btn primary" type="submit">Give award</button>
        </form>
        <h3 class="top-gap">Given</h3>${b.given.length ? `<ul class="award-list">${b.given.map(a => `<li><span class="i" aria-hidden="true">${(awards[a.kind.split(':')[0]] || {}).icon || '🏆'}</span><div><b>${esc(a.title)}</b> · ${esc(a.name)}<span class="sub">${esc(monthLabel(a.month))} · by ${esc(a.by_name)}${a.note ? ' · ' + esc(a.note) : ''}</span></div></li>`).join('')}</ul>` : '<p class="muted small">None yet.</p>'}
      </section></div>`;
  placeAll(body);
  wireSuggestions(body.querySelector('#sug'), b.suggestions, again);
  body.querySelector('#aw-form').addEventListener('submit', async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    if (!f.user_id || !f.kind) { toast('Choose the person and the award', 'error'); return; }
    try { await api('POST', '/api/targets/awards', { ...f, user_id: Number(f.user_id), month }); toast('Award given'); again(); } catch (x) { toast(x.message, 'error'); }
  });
}

async function setTab(body, month) {
  const d = await get(`/api/targets?month=${month}`);
  const admin = isAdmin() && d.can_change;
  body.innerHTML = `${d.before_start ? '<div class="notice info">Targets set for a month before the plan starts are kept but do not count.</div>' : ''}
    ${!d.can_change ? '<div class="notice info">This month is over: its targets can no longer change.</div>' : !isAdmin() ? '<div class="notice info">Only the Admin sets targets.</div>' : ''}
    <section class="panel"><div class="race-top"><h2>Targets for ${esc(d.month_name)}</h2>${admin ? `<button class="btn small" type="button" id="tg-fill">Fill empty with ${d.default_target}</button>` : ''}</div>
    ${table([
      { label: 'Person', cell: p => `${esc(p.name)}${p.active ? '' : '<span class="sub">Inactive</span>'}` },
      { label: 'Target (paid orders)', cell: p => (admin ? `<label class="sr-only" for="tg-${p.id}">Target for ${esc(p.name)}</label><input id="tg-${p.id}" class="tg-in" type="number" min="1" max="5000" inputmode="numeric" data-id="${p.id}" data-was="${p.target ?? ''}" value="${p.target ?? ''}" placeholder="No target">` : esc(p.target ?? '—')) },
      { label: 'Set by', cell: p => (p.target ? `${esc(p.set_by_name || '')}<span class="sub">${esc(fmtDate(p.set_at))}</span>` : '') },
    ], d.people, { empty: 'No Tele-sales logins' })}
    ${admin ? '<div class="btn-row top-gap"><button class="btn primary" type="button" id="tg-save">Save targets</button></div>' : ''}</section>`;
  body.querySelector('#tg-fill')?.addEventListener('click', () => body.querySelectorAll('.tg-in').forEach(i => { if (!i.value) i.value = d.default_target; }));
  body.querySelector('#tg-save')?.addEventListener('click', async e => {
    const changed = [...body.querySelectorAll('.tg-in')].filter(i => i.value !== i.dataset.was);
    if (!changed.length) { toast('Nothing changed'); return; }
    e.target.disabled = true;
    try {
      for (const i of changed) await api('PUT', `/api/targets/${i.dataset.id}/${month}`, { orders: i.value === '' ? null : Number(i.value) });
      toast(`${changed.length} target${changed.length === 1 ? '' : 's'} saved`); await setTab(body, month);
    } catch (x) { e.target.disabled = false; toast(x.message, 'error'); }
  });
}

async function resultsTab(body, month) {
  const r = await get(`/api/targets/results?month=${month}`);
  body.innerHTML = `<section class="panel"><div class="race-top"><h2>Results · ${esc(r.month_name)}</h2><button class="btn small" type="button" id="tg-dl">Download Excel</button></div>
    ${r.final ? '<p class="muted small">Final.</p>' : `<div class="notice info">Not final yet: COD orders placed this month can still be paid. Final on ${esc(fmtDate(r.final_on))}.</div>`}
    ${table([
      { label: 'Person', cell: x => esc(x.name) },
      { label: 'Paid orders', cls: 'num', cell: x => `${x.orders} / ${x.target}<span class="sub">${esc(pctText(x.pct))}</span>` },
      { label: 'Step', cls: 'num', cell: x => esc(x.step ?? '—') },
      { label: 'Bonus', cls: 'num', cell: x => esc(inr(x.bonus)) },
      { label: 'Extras', cls: 'num', cell: x => `${esc(inr(x.extras))}<span class="sub">${x.extras_count} order${x.extras_count === 1 ? '' : 's'}</span>` },
      { label: 'To pay with salary', cls: 'num', cell: x => `<b>${esc(inr(x.to_pay))}</b>` },
      { label: 'Waiting', cell: x => (x.waiting ? `${esc(inr(x.waiting))}<span class="sub">${esc(x.why)}</span>` : '—') },
    ], r.rows, { empty: 'Nobody had a target this month' })}
    <p class="muted small top-gap">The app pays nobody: bonuses are paid with salary.</p></section>`;
  body.querySelector('#tg-dl').addEventListener('click', async () => {
    const res = await fetch(`/api/targets/results.xlsx?month=${month}`, { credentials: 'same-origin' });
    if (!res.ok) { toast('Could not download', 'error'); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(await res.blob()); a.download = `bonus-${month}.xlsx`; a.click();
  });
}

async function planTab(body) {
  const { plan, extra_names: names } = await get('/api/targets/plan');
  const admin = isAdmin();
  const dis = admin ? '' : ' disabled';
  body.innerHTML = `<section class="panel"><h2>Bonus plan</h2>
    <p class="muted">An order counts when it is fully paid, in the month it was placed. Cancelled, returned or refunded orders never count. The bonus is the amount of the highest step reached; big-order extras come on top, one per order.</p>
    <form id="pl-form" novalidate>
      <div class="grid2">
        <div class="field"><label for="pl-start">Counting starts in</label><input id="pl-start" name="start_month" type="month" value="${plan.start_month}"${dis}></div>
        <div class="field"><label for="pl-def">Default target (paid orders)</label><input id="pl-def" name="default_target" type="number" min="1" value="${plan.default_target}"${dis}></div>
        <div class="field"><label for="pl-od">Bonus waits while money is owed on an order older than (days)</label><input id="pl-od" name="overdue_days" type="number" min="1" value="${plan.overdue_days}"${dis}></div>
      </div>
      <h3>Bonus steps</h3>
      <div class="pl-steps">${plan.steps.map((s, i) => `<div class="grid2"><div class="field"><label for="ps-o${i}">Paid orders</label><input id="ps-o${i}" data-step="o" type="number" min="1" value="${s[0]}"${dis}></div><div class="field"><label for="ps-a${i}">Bonus ₹</label><input id="ps-a${i}" data-step="a" type="number" min="0" value="${s[1]}"${dis}></div></div>`).join('')}</div>
      <h3>Big-order extras (₹ per order)</h3>
      <div class="grid2">${Object.entries(names).map(([k, l]) => `<div class="field"><label for="px-${k}">${esc(l)}</label><input id="px-${k}" data-extra="${k}" type="number" min="0" value="${plan.extras[k]}"${dis}></div>`).join('')}</div>
      <p class="muted small">An order's books decide its extra (a set counts as its books): all of Nalla Malayalam Part 1 &amp; 2 and the three Kuttivayana series is the Complete library; the three series alone, Nalla Malayalam with any series, or any two series come next. A normal sale (one series, or Part 1 &amp; 2) has no extra.</p>
      ${admin ? '<button class="btn primary" type="submit">Save the plan</button>' : '<p class="muted small">Only the Admin changes the plan.</p>'}
    </form></section>`;
  if (!admin) return;
  body.querySelector('#pl-form').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const os = [...f.querySelectorAll('[data-step="o"]')], as = [...f.querySelectorAll('[data-step="a"]')];
    const out = { start_month: f.start_month.value, default_target: Number(f.default_target.value), overdue_days: Number(f.overdue_days.value),
      steps: os.map((o, i) => [Number(o.value), Number(as[i].value)]), extras: Object.fromEntries([...f.querySelectorAll('[data-extra]')].map(i => [i.dataset.extra, Number(i.value)])) };
    try { await api('PUT', '/api/targets/plan', out); toast('Bonus plan saved'); } catch (x) { toast(x.message, 'error'); }
  });
}

export const canSeeTargets = () => canView('targets') || canEdit('targets');
