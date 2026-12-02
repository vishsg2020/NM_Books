// Feature use tracker (ported from the Online school, 3 Dec 2026): counts what is opened and used, sent to the server about once a minute.
// It never sends who it is (the server counts by role), never anything typed, and never text from records:
// buttons are named by their fixed label, table cells by their column heading, fields by their label.
const IDLE_MS = 60000; const TICK_MS = 5000; const FLUSH_MS = 60000; const RAGE_MS = 1000;
const RECORD_LINK = /^#\/(customer|stockcount)\/[^/?]+/;

export function createTracker({ url, tasks = [] }) {
  const TASKS = new Set(tasks);
  const buf = new Map();
  let page = null; let lastActive = Date.now(); let task = null; let chain = null;
  const hist = [];

  const add = (k, name, detail = '', n = 1, secs = 0, extra = 0) => {
    if (!name) return;
    const key = `${k}|${name}|${detail}`;
    const e = buf.get(key) || { k, name, detail, n: 0, secs: 0, extra: 0 };
    e.n += n; e.secs += secs; e.extra += extra;
    buf.set(key, e);
  };
  const device = () => (window.matchMedia('(max-width: 760px)').matches ? 'phone' : 'desktop');
  function flush() {
    if (!buf.size) return;
    const events = [...buf.values()].slice(0, 300); buf.clear();
    try {
      fetch(url, { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' },
        body: JSON.stringify({ device: device(), events: events.map(e => ({ ...e, secs: Math.round(e.secs * 10) / 10 })) }) }).catch(() => {});
    } catch { /* counting is optional */ }
  }

  // ---- Labels (fixed text only) ----
  const clean = t => String(t || '').replace(/\s+/g, ' ').replace(/[*✓›‹×]/g, '').trim();
  const fixedText = t => { t = clean(t); return t && t.length <= 30 && !/[0-9@₹]/.test(t) ? t : ''; };
  function labelOf(field) {
    const l = field.id && document.querySelector(`label[for="${CSS.escape(field.id)}"]`);
    return clean(l ? l.textContent : field.getAttribute('aria-label') || field.name || field.type).slice(0, 40);
  }
  function buttonKey(el) {
    if (el.dataset.track) return el.dataset.track;
    if (el.matches('input, select, textarea')) return 'Field: ' + labelOf(el);
    const href = el.getAttribute('href') || '';
    const rec = RECORD_LINK.exec(href);
    if (rec) return `Open ${rec[1]}`;
    const t = fixedText(el.getAttribute('aria-label') || el.textContent);
    if (t) return t;
    if (href.startsWith('#/')) return 'Link to ' + href.slice(2).split(/[/?]/)[0];
    if (el.dataset.act) return el.dataset.act;
    const d = Object.keys(el.dataset)[0];
    return d || (el.id && !/\d/.test(el.id) ? el.id : el.tagName.toLowerCase());
  }
  function textKey(el) {
    const cell = el.closest('td, th');
    if (cell) {
      const tbl = cell.closest('table'); const i = [...cell.parentElement.children].indexOf(cell);
      const th = tbl && tbl.querySelectorAll('thead th')[i];
      const h = th && fixedText(th.textContent);
      return h ? `${h} column` : 'table cell';
    }
    const named = el.closest('[class]');
    if (!named) return null;
    const tag = named.tagName.toLowerCase();
    if (['main', 'body', 'html', 'section', 'form', 'ul', 'ol', 'table'].includes(tag) || named.id === 'page' || named.children.length > 3) return null;
    return `${tag}.${named.classList[0]}`;
  }

  // ---- Pages ----
  function setPage(name) {
    const now = Date.now();
    if (page === name) return;
    hist.push({ name, at: now }); if (hist.length > 3) hist.shift();
    if (hist.length === 3 && hist[0].name === name && hist[1].name !== name && now - hist[1].at < 30000) add('bounce', name, hist[1].name);
    if (task && task.inline) taskClose(); // an inline form (payment, upload, a stock line) is left when the page changes
    page = name; add('page', name); lastActive = now;
  }
  setInterval(() => {
    if (page && document.visibilityState === 'visible' && Date.now() - lastActive < IDLE_MS) add('page', page, '', 0, TICK_MS / 1000);
  }, TICK_MS);
  ['pointerdown', 'keydown', 'scroll', 'input'].forEach(ev => window.addEventListener(ev, () => { lastActive = Date.now(); }, { passive: true, capture: true }));
  setInterval(flush, FLUSH_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  window.addEventListener('pagehide', flush);

  /** Buttons and links shown on the page (for "not used" suggestions). */
  function seen(root) {
    if (!page || !root) return;
    const keys = new Set();
    root.querySelectorAll('button, a[href]').forEach(el => { if (keys.size < 80 && !el.closest('nav')) keys.add(buttonKey(el)); });
    keys.forEach(k => add('seen', page, k));
  }

  // ---- Clicks ----
  document.addEventListener('click', e => {
    if (!page || !(e.target instanceof Element)) return;
    const el = e.target;
    const act = el.closest('a[href], button, input, select, textarea, label, summary, [role=button], [data-act]');
    let key = null; let dead = false;
    if (act) key = act.matches('label') ? null : buttonKey(act);
    else if (el.closest('#page, .drawer') && !String(window.getSelection && window.getSelection()).trim() && getComputedStyle(el).cursor !== 'pointer') { key = textKey(el); dead = !!key; }
    if (!key) return;
    add(dead ? 'dead' : 'click', page, key);
    const now = Date.now();
    if (chain && chain.key === key && now - chain.at < RAGE_MS) { chain.n++; chain.at = now; if (chain.n === 3) add('rage', page, key); }
    else chain = { key, at: now, n: 1 };
  }, true);

  // ---- Searches that find nothing ----
  let searchTimer = null; let lastSearch = '';
  document.addEventListener('input', e => {
    const s = e.target;
    if (!(s instanceof HTMLInputElement) || s.type !== 'search') return;
    clearTimeout(searchTimer);
    const p = page;
    searchTimer = setTimeout(() => {
      const v = s.value.trim();
      if (!v || v === lastSearch || p !== page) return;
      lastSearch = v;
      const empty = !!document.querySelector('#page .state:not(.error) strong');
      add('search', p, '', 1, 0, empty ? 1 : 0);
    }, 2000);
  }, true);

  // ---- Forms (tasks) ----
  // A form usually closes its drawer before the save finishes, so a form closed while saving waits for the answer.
  let pending = null;
  const left = t => add('task_left', t.id, t.last || '(nothing filled)');
  function taskOpen(id, root, inline = false) {
    if (!TASKS.has(id)) return;
    if (task && task.id === id && task.root === root && !task.saved) return; // already timing this one
    if (task && task.inline && task.root !== root) taskClose();
    task = { id, at: Date.now(), first: false, last: '', saved: false, submitting: false, root, inline };
  }
  const find = id => (task && task.id === id ? task : pending && pending.id === id ? pending : null);
  function taskSubmit(id) { const t = find(id); if (t) t.submitting = true; }
  function taskSaved(id) {
    const t = find(id);
    if (!t || t.saved) return;
    t.saved = true;
    add('task_done', id, '', 1, Math.min((Date.now() - t.at) / 1000, 3600));
    if (t === pending) pending = null;
  }
  function taskFailed(id) {
    const t = find(id); if (!t) return;
    t.submitting = false;
    if (t === pending) { left(t); pending = null; }
  }
  function taskClose() {
    if (task && !task.saved) { if (task.submitting) { if (pending && !pending.saved) left(pending); pending = task; } else left(task); }
    task = null;
  }
  const inTask = el => task && task.root && task.root.contains(el);
  document.addEventListener('focusin', e => { if (inTask(e.target) && e.target.matches('input, select, textarea')) task.last = labelOf(e.target); }, true);
  ['input', 'change'].forEach(ev => document.addEventListener(ev, e => {
    if (!inTask(e.target) || task.first) return;
    task.first = true; add('task_wait', task.id, '', 1, Math.min((Date.now() - task.at) / 1000, 3600));
  }, true));
  window.addEventListener('nm:drawer-open', e => { const f = e.detail.el.querySelector('form[id]'); if (f) taskOpen(f.id, e.detail.el); });
  window.addEventListener('nm:drawer-close', () => { if (task && (!task.inline || !task.root.isConnected)) taskClose(); });
  // Forms that are not in a drawer (the payment form, the website upload, a stock count line) say when they open.
  window.addEventListener('nm:form-open', e => taskOpen(e.detail.id, e.detail.el, true));
  window.addEventListener('nm:form-submit', e => taskSubmit(e.detail.id));
  window.addEventListener('nm:form-saved', e => taskSaved(e.detail.id));
  window.addEventListener('nm:form-error', e => {
    if (!TASKS.has(e.detail.id)) return;
    add('field_error', e.detail.id, clean(e.detail.field || 'whole form').slice(0, 40));
    taskFailed(e.detail.id);
  });
  window.addEventListener('nm:api-error', e => {
    const { status, code } = e.detail;
    if ([400, 401, 422, 503].includes(status) || !page) return;
    add('error', page, String(code || status).slice(0, 40));
  });

  return { page: setPage, load: (name, ms) => add('load', name, '', 1, Math.min(ms / 1000, 120)), seen, taskOpen, taskSubmit, taskSaved, taskFailed, taskClose, flush };
}
