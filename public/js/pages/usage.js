// Feature use (ported from the Online school, 3 Dec 2026): which features each role uses, how long tasks take, and suggestions on usage and screens.
// Counted by role and phone/desktop only, never by person.
import { get, api, esc, html, raw, go, toast, stateBox, canView } from '../core.js';

const TONE = { bad: ['!', 'Needs a look'], warn: ['⏱', 'Worth checking'], info: ['◌', 'For information'], ok: ['↑', 'Going well'] };
const GROUPS = [['forms', 'Forms & errors'], ['clicks', 'Clicks'], ['nav', 'Navigation & search'], ['speed', 'Phone & speed']];
function dur(s) {
  if (s == null) return '—';
  s = Math.round(s);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`;
}
const hours = s => (s >= 36000 ? Math.round(s / 3600) : (s / 3600).toFixed(1)) + ' h';
const n0 = n => Number(n || 0).toLocaleString('en-IN');

export async function render(page, { query }) {
  if (!canView('usage')) { page.innerHTML = stateBox('error', 'You do not have access to this page', 'Feature use is for the Admin, Manager and Report Viewer.'); return; }
  const days = [7, 30, 90].includes(Number(query.days)) ? Number(query.days) : 30;
  const metric = query.m === 'time' ? 'time' : 'visits';
  const showHandled = query.handled === '1';
  const r = await get('/api/feature-use?days=' + days);
  const link = o => '/usage?' + new URLSearchParams({ days, m: metric, ...(showHandled ? { handled: '1' } : {}), ...o }).toString();
  const val = c => (c == null ? null : metric === 'time' ? c.secs : c.n);
  const max = Math.max(1, ...r.features.flatMap(f => r.roles.map(x => val(f.by_role[x.key]) || 0)));
  const level = v => (v == null ? 'x' : !v ? 0 : Math.max(1, Math.ceil((v / max) * 4)));
  const cell = v => (v == null ? '–' : metric === 'time' ? (v ? dur(v) : '0') : n0(v));
  const rows = [...r.features].sort((a, b) => (metric === 'time' ? b.secs - a.secs : b.n - a.n) || a.label.localeCompare(b.label));
  const sug = [...r.suggestions.usage, ...GROUPS.flatMap(([g]) => r.suggestions[g])];
  const handledN = sug.filter(s => s.handled).length;
  const tip = s => `<div class="fu-tip${s.handled ? ' done' : ''}"><span class="fu-ic t-${s.tone}" title="${esc(TONE[s.tone][1])}" aria-label="${esc(TONE[s.tone][1])}">${TONE[s.tone][0]}</span>
    <div><b>${esc(s.title)}</b><div class="small muted">${esc(s.text)}</div></div>
    <button class="btn small" type="button" data-handle="${esc(s.key)}" data-value="${s.value}" ${s.handled ? 'data-undo="1"' : ''}>${s.handled ? 'Show again' : 'Mark as handled'}</button></div>`;
  const list = (items, empty) => {
    const vis = items.filter(s => showHandled || !s.handled);
    return vis.length ? vis.map(tip).join('') : `<p class="small muted fu-none">${esc(empty)}</p>`;
  };

  page.classList.add('fu-page');
  page.innerHTML = html`<div class="page-head"><div><h1>Feature use</h1>
      <div class="sub">Counted by role and phone or computer, never by person · ${esc(r.from)} to ${esc(r.to)}</div></div>
    </div>
    <div class="fu-bar">
      <div class="seg" role="radiogroup" aria-label="Period">${raw([7, 30, 90].map(d => `<label><input type="radio" name="fu-days" value="${d}" ${d === days ? 'checked' : ''}><span>${d} days</span></label>`).join(''))}</div>
      <div class="seg" role="radiogroup" aria-label="Show">${raw([['visits', 'Visits'], ['time', 'Time spent']].map(([v, l]) => `<label><input type="radio" name="fu-m" value="${v}" ${v === metric ? 'checked' : ''}><span>${l}</span></label>`).join(''))}</div>
    </div>
    ${raw(!r.has_data ? '<div class="notice info">No use counted in this period yet. Counting starts when people use the app after this update; suggestions need about two weeks of use.</div>' : '')}
    <div class="fu-cards">
      ${raw(r.top.map((t, i) => `<div class="fu-card"><span class="small muted">${i ? '#' + (i + 1) : '#1 most used'}</span><b>${esc(t.label)}</b><span class="small muted">${n0(t.n)} visits · ${dur(t.avg)} avg</span></div>`).join(''))}
      <div class="fu-card"><span class="small muted">Active time</span><b>${hours(r.total_secs)}</b><span class="small muted">all roles${r.busiest_day ? ` · busiest: ${esc(r.busiest_day)}` : ''}</span></div>
    </div>
    <section class="panel"><h2>Heatmap · ${metric === 'time' ? 'time spent' : 'visits'} by role</h2>
      <div class="table-wrap fu-heat"><table><thead><tr><th scope="col">Feature</th>${raw(r.roles.map(x => `<th scope="col">${esc(x.label)}</th>`).join(''))}</tr></thead>
      <tbody>${raw(rows.map(f => `<tr><th scope="row">${esc(f.label)}</th>${r.roles.map(x => { const v = val(f.by_role[x.key]); return `<td class="h h${level(v)}">${cell(v)}</td>`; }).join('')}</tr>`).join(''))}</tbody></table></div>
      <div class="fu-legend small muted">Less <i class="h h0"></i><i class="h h1"></i><i class="h h2"></i><i class="h h3"></i><i class="h h4"></i> More · “–” this role can't open it · “0” can open it but didn't</div>
    </section>
    <div class="fu-two">
      <section class="panel"><h2>How long tasks take</h2>
        ${raw(r.tasks.length ? `<div class="table-wrap"><table><thead><tr><th scope="col">Task</th><th scope="col">Done</th><th scope="col">Avg time</th><th scope="col">Phone / computer</th><th scope="col">Left unsaved</th></tr></thead><tbody>
          ${r.tasks.map(t => `<tr><th scope="row">${esc(t.label)}</th><td>${n0(t.done)}</td><td>${dur(t.avg)}</td><td>${dur(t.phone_avg)} / ${dur(t.desktop_avg)}</td><td><span class="pill ${t.left_pct >= 0.2 ? 'red' : 'green'}">${Math.round(t.left_pct * 100)}%</span></td></tr>`).join('')}
          </tbody></table></div>` : '<p class="small muted">No forms saved in this period yet.</p>')}
        <p class="small muted">Timed from opening the form to a successful save. “Left unsaved” = opened and closed without saving.</p>
      </section>
      <section class="panel"><h2>Usage suggestions</h2>${raw(list(r.suggestions.usage, 'Nothing stands out yet.'))}</section>
    </div>
    <section class="panel"><div class="row"><h2>UX suggestions</h2><span class="spacer"></span>
      ${raw(handledN ? `<a class="small" href="#${link({ handled: showHandled ? '0' : '1' })}">${showHandled ? 'Hide handled' : `Show handled (${handledN})`}</a>` : '')}</div>
      <p class="small muted">Where screens may be confusing. Each points to where to look, not why: ask the people who use it.</p>
      <div class="fu-groups">${raw(GROUPS.map(([g, l]) => `<div><h3 class="fu-gh">${esc(l)}</h3>${list(r.suggestions[g], 'Nothing stands out.')}</div>`).join(''))}</div>
    </section>
    <section class="panel"><h2>Active hours per week</h2>
      <div class="fu-weeks" role="img" aria-label="Active hours per week, last 13 weeks">${raw(r.weekly.map(w => `<div class="fu-wk"><span class="fu-wv">${!w.hours ? '' : w.hours >= 10 ? Math.round(w.hours) : w.hours.toFixed(1)}</span><i data-h="${w.hours}"></i><span class="fu-wl">${esc(w.week.slice(8, 10) + '/' + w.week.slice(5, 7))}</span></div>`).join(''))}</div>
    </section>`;

  const wmax = Math.max(0.1, ...r.weekly.map(w => w.hours));
  page.querySelectorAll('.fu-weeks i').forEach(b => { b.style.height = `${Math.max(2, (Number(b.dataset.h) / wmax) * 100)}%`; });
  page.querySelectorAll('[name=fu-days]').forEach(i => i.addEventListener('change', () => go(link({ days: i.value }))));
  page.querySelectorAll('[name=fu-m]').forEach(i => i.addEventListener('change', () => go(link({ m: i.value }))));
  page.onclick = async e => {
    const b = e.target.closest('[data-handle]'); if (!b) return;
    b.disabled = true;
    try {
      await api('POST', '/api/feature-use/handled', { key: b.dataset.handle, value: Number(b.dataset.value), undo: !!b.dataset.undo });
      toast(b.dataset.undo ? 'Shown again' : 'Marked as handled: hidden until the numbers change');
      render(page, { query });
    } catch (err) { toast(err.message, 'error'); b.disabled = false; }
  };
}
