import { api, get, esc, html, raw, pill, table, drawer, onSubmit, options, toast, roleName, ROLES, state, fmtStamp } from '../core.js';

const OLD = u => /@imported\.invalid$/i.test(u.email || '');
const devices = n => `${n} ${n === 1 ? 'device' : 'devices'}`;
/** "Signed in on 2 devices · last used today, 7:40 pm" */
const signedInLine = (n, last) => (n ? `On <b>${devices(n)}</b>${last ? ` · last used ${esc(fmtStamp(last))}` : ''}.` : 'Not signed in anywhere.');

export async function render(page) {
  const users = await get('/api/users');
  // Shown as the Users tab of Settings.
  page.innerHTML = `<div class="tab-bar"><p class="muted small">Who can sign in, and with which role. What each role can see and change is on <a href="#/settings?tab=access">Roles &amp; access</a>.</p>
    <button class="btn primary" type="button" id="add-u">Add user</button></div><div id="u-list"></div>`;
  page.querySelector('#u-list').innerHTML = table([
    { label: 'Name', cell: u => `${esc(u.name)}${u.id === state.me.id ? ' <span class="muted">(you)</span>' : ''}<span class="sub">${esc(u.email)}</span>${u.old_names ? `<span class="sub">Old order-sheet name: ${esc(u.old_names)}</span>` : ''}${OLD(u) && u.orders ? `<span class="sub">Old order-sheet name · ${Number(u.orders).toLocaleString('en-IN')} orders</span>` : ''}` },
    { label: 'Role', cell: u => esc(roleName(u.role)) },
    { label: 'Created', cell: u => esc(fmtStamp(u.created_at)) },
    { label: 'Status', cell: u => pill(u.active ? 'Active' : 'Inactive').__raw },
    { label: 'Actions', cls: 'cell-actions', cell: u => `<button class="btn small" type="button" data-edit="${u.id}">Edit</button>` },
  ], users);
  const reload = () => { window.dispatchEvent(new Event('nm:changed')); render(page); };
  page.querySelector('#add-u').addEventListener('click', () => userForm(null, reload));
  page.querySelector('#u-list').addEventListener('click', e => {
    const b = e.target.closest('[data-edit]');
    if (b) userForm(users.find(u => String(u.id) === b.dataset.edit), reload);
  });
}

function userForm(u, after) {
  const editing = !!u; const self = editing && u.id === state.me.id;
  drawer({
    title: editing ? `Edit ${u.name}` : 'Add user',
    body: html`<form id="u-form" novalidate>
      <div class="field"><label for="u-name">Name *</label><input id="u-name" name="name" required maxlength="100" value="${u?.name}"></div>
      ${raw(editing ? `<p class="muted">${esc(u.email)}</p>` : `<div class="field"><label for="u-email">Email *</label><input id="u-email" name="email" type="email" required autocomplete="off"></div>`)}
      ${raw(self ? `<p class="muted">Role: ${esc(roleName(u.role))}. You cannot change your own role.</p>` : `<div class="field"><label for="u-role">Role *</label><select id="u-role" name="role">${options(ROLES, u?.role || 'telesales')}</select>
        <div class="hint">What each role can see and change is set on Roles &amp; access. Tele-sales see their own orders and customers, or the whole channel, as set there; Online and Onsite see their own channel's sales.</div></div>
        ${editing ? '<div class="notice warn hidden" id="u-role-warn"></div>' : ''}`)}
      <div class="field"><label for="u-pw">${editing ? 'New password' : 'Password *'}</label><input id="u-pw" name="password" type="password" minlength="8" autocomplete="new-password">
        <div class="hint">${editing ? 'Leave blank to keep the current password. ' : ''}At least 8 characters. Share it privately.</div></div>
      ${raw(editing && !self ? `<label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Can sign in</label>` : '')}
      ${raw(editing && !OLD(u) ? '<div class="field top-gap" id="u-old-f"></div>' : '')}
    </form>
    ${raw(editing ? `<section class="signed-in" aria-labelledby="u-si-h"><h3 id="u-si-h">Signed in</h3><p class="small" id="u-si">${signedInLine(Number(u.devices || 0), u.last_used)}<br><span class="muted">Stays signed in while in use; signed out after 30 days without opening the app.</span></p>
      ${u.devices ? `<button class="btn" type="button" id="u-out">${self ? 'Sign out my other devices' : 'Sign out everywhere'}</button>` : ''}<p class="muted small">For a lost phone or a shared computer. ${self ? 'You stay signed in here.' : 'They sign in again with their password.'} A new password also signs them out everywhere.</p></section>` : '')}`,
    foot: `<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="u-form">${editing ? 'Save user' : 'Add user'}</button>`,
    onMount: (d, close) => {
      const sel = d.querySelector('#u-role'); const warn = d.querySelector('#u-role-warn');
      // Old order-sheet names (inactive placeholders from the imports) that can be linked to this login.
      const oldBox = d.querySelector('#u-old-f'); let olds = [];
      if (oldBox) get('/api/users/old-names').then(list => {
        olds = list; if (!list.length) { oldBox.remove(); return; }
        oldBox.innerHTML = `<label for="u-old">Old order-sheet name</label><select id="u-old" name="old_id"><option value="">None</option>${list.map(o => `<option value="${o.id}">${esc(o.name)} (${Number(o.orders).toLocaleString('en-IN')} orders${o.calls ? `, ${Number(o.calls).toLocaleString('en-IN')} calls` : ''})</option>`).join('')}</select>
          <div class="hint">The name this person had in the old order sheets. Their old orders and calls move to this login and count as theirs (Own only).</div><div class="notice warn hidden" id="u-old-warn"></div>`;
        oldBox.querySelector('#u-old').addEventListener('change', e => {
          const o = olds.find(x => String(x.id) === e.target.value); const w = oldBox.querySelector('#u-old-warn');
          w.textContent = o ? `Saving moves ${o.name}'s ${Number(o.orders).toLocaleString('en-IN')} old orders${o.calls ? ` and ${o.calls} calls` : ''} to ${u.name}. This cannot be undone here.` : '';
          w.classList.toggle('hidden', !o);
        });
      }).catch(() => oldBox.remove());
      d.querySelector('#u-out')?.addEventListener('click', async e => {
        e.target.disabled = true;
        try {
          const r = await api('POST', `/api/users/${u.id}/sign-out-everywhere`);
          toast(r.signed_out ? `${u.name} signed out on ${devices(r.signed_out)}` : 'Nothing to sign out');
          d.querySelector('#u-si').innerHTML = `${signedInLine(self ? 1 : 0, self ? new Date().toISOString() : null)}`; e.target.remove(); after();
        } catch (err) { toast(err.message, 'error'); e.target.disabled = false; }
      });
      sel?.addEventListener('change', () => { if (!warn) return;
        warn.textContent = `Changing the role from ${roleName(u.role)} to ${roleName(sel.value)} signs ${u.name} out. They sign in again with the same password.`;
        warn.classList.toggle('hidden', sel.value === u.role); });
      onSubmit(d.querySelector('#u-form'), async v => {
        if (editing) {
          const body = { name: v.name };
          if (v.role && v.role !== u.role) body.role = v.role;
          if (v.password) body.password = v.password;
          if (v.active !== undefined) body.active = v.active;
          const old = v.old_id ? olds.find(o => String(o.id) === v.old_id) : null;
          await api('PATCH', `/api/users/${u.id}`, body);
          if (old) { const r = await api('POST', `/api/users/${u.id}/link-old-name`, { old_id: old.id }); toast(`${r.old_name}: ${r.orders.toLocaleString('en-IN')} orders moved to ${v.name}`); }
        } else await api('POST', '/api/users', v);
        close(); toast(editing ? 'User saved' : 'User added'); after();
      });
    },
  });
}

export async function renderAccount(page) {
  page.innerHTML = `<div class="page-head"><div><h1>Change password</h1><div class="sub">${esc(state.me.email)}</div></div></div>
    <section class="panel"><form id="pw-form" novalidate>
      <div class="field"><label for="pw-c">Current password</label><input id="pw-c" name="current_password" type="password" autocomplete="current-password"></div>
      <div class="field"><label for="pw-n">New password</label><input id="pw-n" name="new_password" type="password" minlength="8" autocomplete="new-password"><div class="hint">At least 8 characters.</div></div>
      <p class="muted small">Changing your password signs you out on your other phones and computers. You stay signed in here.</p>
      <button class="btn primary" type="submit">Change password</button></form></section>
    <section class="panel" aria-labelledby="me-si-h"><h2 id="me-si-h">Signed in</h2><div id="me-si"><p class="muted">Loading…</p></div></section>`;
  const form = page.querySelector('#pw-form');
  const box = page.querySelector('#me-si');
  const show = async () => {
    const s = await get('/api/me/sessions');
    box.innerHTML = `<p class="small">On <b>${devices(s.devices)}</b>${s.devices > 1 ? ' (this one included)' : ''}. You stay signed in while you use the app, and are signed out after ${s.days} days without opening it.</p>
      ${s.devices > 1 ? '<button class="btn" type="button" id="me-out">Sign out my other devices</button>' : ''}`;
    box.querySelector('#me-out')?.addEventListener('click', async e => {
      e.target.disabled = true;
      try { const r = await api('POST', '/api/me/sign-out-others'); toast(`Signed out on ${devices(r.signed_out)}`); show(); } catch (err) { toast(err.message, 'error'); e.target.disabled = false; }
    });
  };
  show().catch(err => { box.innerHTML = `<div class="notice error">${esc(err.message)}</div>`; });
  onSubmit(form, async v => { await api('POST', '/api/me/password', v); form.reset(); toast('Password changed. Your other devices are signed out.'); show().catch(() => {}); });
}
