'use strict';
// Single sign-in through NM Office, version 1 (30 Nov 2026). NM Office is where people sign in; Books accepts a
// one-time pass from it, then follows the NM Office session. Books keeps its own logins and roles; people are
// matched by email (letter case ignored). On only when both settings are present:
//   NM_OFFICE_URL       NM Office's address, no slash at the end
//   NM_OFFICE_SSO_KEY   Books' key; stays on the server
// Books' own email-and-password sign-in stays at /#/sign-in as a fallback; a session started there is not followed.
const TIMEOUT_MS = 5000;

const config = () => ({ url: String(process.env.NM_OFFICE_URL || '').trim().replace(/\/+$/, ''), key: String(process.env.NM_OFFICE_SSO_KEY || '').trim() });
const enabled = () => { const c = config(); return !!(c.url && c.key); };

/** `back` must be a path inside Books (one leading slash); anything else goes to the start page. */
function safeBack(b) {
  const s = typeof b === 'string' ? b : '';
  return /^\/(?![/\\])/.test(s) && !/[\r\n\\]/.test(s) && s.length <= 300 ? s : '/';
}

/** Where to send someone who needs to sign in. */
const startUrl = back => `${config().url}/sso/start?app=books&back=${encodeURIComponent(safeBack(back))}`;

/**
 * One server call to NM Office. Returns { status, data }; throws on a network failure or time-out
 * ("could not check"). The key is sent only here, never to the browser, and nothing here is logged.
 */
async function call(path, body) {
  const c = config();
  const r = await fetch(c.url + path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.key}`, 'Content-Type': 'application/json', 'X-Requested-With': 'nm-app' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let data = null;
  try { data = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, data };
}

const exchange = ticket => call('/api/ext/v1/sso/exchange', { ticket });
const check = sessionId => call('/api/ext/v1/sso/session', { session_id: sessionId });
const signout = sessionId => call('/api/ext/v1/sso/signout', { session_id: sessionId });

module.exports = { enabled, config, safeBack, startUrl, exchange, check, signout };
