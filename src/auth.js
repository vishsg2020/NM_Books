'use strict';
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { HttpError } = require('./util');

const COOKIE = 'nmb_session';
// A sign-in lasts while it is used: each use renews it (at most once an hour, to spare the database), and it ends
// after SESSION_DAYS without use. Signing out, a password change, deactivation, a role change or "Sign out
// everywhere" end it at once.
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 30);
const SESSION_MS = SESSION_DAYS * 864e5;
const RENEW_MS = 3600e3;
const MAX_FAILURES = 10;
const WINDOW_MIN = 15;
// HTTPS-only cookie on Netlify (always HTTPS) or when NODE_ENV=production; plain cookie for http://localhost.
const SECURE_COOKIE = process.env.NODE_ENV === 'production' || !!process.env.NETLIFY || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
const hashToken = t => crypto.createHash('sha256').update(t).digest('hex');

/** Every role in the system. Channel roles record sales for one channel only. */
const { ROLES } = require('./access');
const SALES_ROLES = ['telesales', 'online', 'onsite'];
/** The sales channel a channel role works in. */
const CHANNEL_OF = { telesales: 'Tele-sales', online: 'Online', onsite: 'Onsite' };

function hashPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  if (pw.length > 200) throw new HttpError(400, 'Password is too long');
  return bcrypt.hashSync(pw, 10);
}

const setCookie = (res, token, maxAge = SESSION_MS) => res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: SECURE_COOKIE, maxAge: Math.max(maxAge, 0), path: '/' });
const sso = require('./sso');

function createAuth(db) {
  // Throttle failed sign-ins per email + IP. Stored in the database so it holds across serverless instances.
  async function isThrottled(key) {
    const f = await db.get(`SELECT count, first_at > now() - interval '${WINDOW_MIN} minutes' AS recent FROM login_failures WHERE key = ?`, [key]);
    return !!(f && f.recent && f.count >= MAX_FAILURES);
  }
  async function noteFailure(key) {
    await db.run(`INSERT INTO login_failures (key) VALUES (?)
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN login_failures.first_at > now() - interval '${WINDOW_MIN} minutes' THEN login_failures.count + 1 ELSE 1 END,
        first_at = CASE WHEN login_failures.first_at > now() - interval '${WINDOW_MIN} minutes' THEN login_failures.first_at ELSE now() END`, [key]);
  }

  async function login(req, res, email, password) {
    email = String(email || '').trim();
    const key = `${req.ip}|${email.toLowerCase()}`;
    if (await isThrottled(key)) throw new HttpError(429, `Too many failed attempts. Try again in ${WINDOW_MIN} minutes.`);
    const u = await db.get('SELECT * FROM users WHERE lower(email) = lower(?)', [email]);
    const ok = u && u.active === 1 && (await bcrypt.compare(String(password || ''), u.password_hash));
    if (!ok) { await noteFailure(key); throw new HttpError(401, 'Incorrect email or password'); }
    await db.run('DELETE FROM login_failures WHERE key = ? OR first_at < now() - interval \'1 day\'', [key]);
    await startSession(res, u.id);
    return { id: u.id, name: u.name, email: u.email, role: u.role };
  }

  /** A new sign-in. `nm`: the NM Office session it came from (single sign-in), which then decides when it ends. */
  async function startSession(res, userId, nm = null) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = new Date();
    const expires = nm ? new Date(nm.expires_at) : new Date(now.getTime() + SESSION_MS);
    await db.run(`INSERT INTO sessions (token_hash, user_id, expires_at, last_used_at, nm_session_id, nm_expires_at, nm_checked_at, nm_check_after) VALUES (?,?,?,?,?,?,?,?)`,
      [hashToken(token), userId, expires.toISOString(), now.toISOString(), nm ? nm.session_id : null, nm ? expires.toISOString() : null, nm ? now.toISOString() : null, nm ? nm.check_after_seconds : null]);
    await db.run('DELETE FROM sessions WHERE expires_at < ?', [now.toISOString()]);
    setCookie(res, token, expires.getTime() - now.getTime());
  }

  async function logout(req, res) {
    const t = req.cookies && req.cookies[COOKIE];
    if (t) {
      const s = await db.get('SELECT nm_session_id FROM sessions WHERE token_hash = ?', [hashToken(t)]);
      // A sign-in from NM Office ends there too; the other apps find out at their next check.
      if (s && s.nm_session_id && sso.enabled()) await sso.signout(s.nm_session_id).catch(() => {});
      await db.run('DELETE FROM sessions WHERE token_hash = ?', [hashToken(t)]);
    }
    res.clearCookie(COOKIE, { path: '/' });
  }

  // Attaches req.user when a valid session cookie is present, and renews the sign-in while it is used.
  async function loadUser(req, res, next) {
    try {
      const t = req.cookies && req.cookies[COOKIE];
      if (t) {
        const hash = hashToken(t);
        const s = await db.get(`SELECT u.id, u.name, u.email, u.role, u.active, s.expires_at, s.last_used_at,
            s.nm_session_id, s.nm_checked_at, s.nm_check_after
          FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, [hash]);
        const now = new Date();
        if (s && s.active === 1 && s.expires_at > now.toISOString() && s.nm_session_id) {
          // Single sign-in: follow the NM Office session (at most every check_after_seconds).
          if (await followNmOffice(res, t, hash, s, now)) { req.user = { id: s.id, name: s.name, email: s.email, role: s.role }; req.sessionHash = hash; }
        } else if (s && s.active === 1 && s.expires_at > now.toISOString()) {
          req.user = { id: s.id, name: s.name, email: s.email, role: s.role };
          req.sessionHash = hash;
          if (!s.last_used_at || now - Date.parse(s.last_used_at) >= RENEW_MS) {
            await db.run('UPDATE sessions SET expires_at = ?, last_used_at = ? WHERE token_hash = ?', [new Date(now.getTime() + SESSION_MS).toISOString(), now.toISOString(), hash]);
            setCookie(res, t);
          }
        }
      }
      next();
    } catch (e) { next(e); }
  }

  /**
   * Asks NM Office whether its session is still good, when the last check is older than check_after_seconds.
   * Only one request does the check (the others go on with the stored figures). Returns false when the
   * Books session has ended. "Could not check" keeps the session until its stored end.
   */
  async function followNmOffice(res, token, hash, s, now) {
    const every = Math.max(Number(s.nm_check_after) || 300, 30) * 1000;
    if (s.nm_checked_at && now - Date.parse(s.nm_checked_at) < every) return true;
    if (!sso.enabled()) return true; // settings removed: keep the session until it ends
    const claimed = await db.run('UPDATE sessions SET nm_checked_at = ? WHERE token_hash = ? AND nm_checked_at = ?', [now.toISOString(), hash, s.nm_checked_at]);
    if (!claimed.rowCount) return true; // another request is checking just now
    let r;
    try { r = await sso.check(s.nm_session_id); } catch { r = null; }
    if (!r || r.status !== 200 || !r.data) return true; // could not check: try again at the next request; the stored end still applies
    const sameEmail = r.data.email && String(r.data.email).toLowerCase() === String(s.email).toLowerCase();
    if (r.data.valid !== true || !sameEmail) {
      await db.run('DELETE FROM sessions WHERE token_hash = ?', [hash]);
      res.clearCookie(COOKIE, { path: '/' });
      return false;
    }
    const ends = new Date(r.data.expires_at);
    if (!isNaN(ends)) {
      await db.run('UPDATE sessions SET expires_at = ?, nm_expires_at = ?, nm_check_after = ?, last_used_at = ? WHERE token_hash = ?',
        [ends.toISOString(), ends.toISOString(), Number(r.data.check_after_seconds) || s.nm_check_after || 300, now.toISOString(), hash]);
      setCookie(res, token, ends.getTime() - now.getTime());
    }
    return true;
  }

  return { login, logout, loadUser, startSession };
}

function requireAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'Please sign in'));
  next();
}

module.exports = { createAuth, requireAuth, hashPassword, COOKIE, SESSION_DAYS, ROLES, SALES_ROLES, CHANNEL_OF };
