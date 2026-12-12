'use strict';
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const { createAuth, requireAuth } = require('./auth');
const { HttpError } = require('./util');
const { createAccess } = require('./access');
const demo = require('./demo');
const sso = require('./sso');

/** A small page of its own for the /sso landing (no app shell): a title, a line and one link. */
function ssoPage(res, status, title, text, link) {
  const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  res.status(status).set({ 'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8' }).send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · Nalla Malayalam</title><meta name="robots" content="noindex">
<link rel="icon" href="/img/favicon.png" type="image/png"><link rel="stylesheet" href="/styles.css"></head>
<body><main class="sso-page"><img src="/img/logo-green.png" alt="Nalla Malayalam" width="96" height="118"><h1>${esc(title)}</h1><p>${esc(text)}</p>
${link ? `<p><a class="btn primary" href="${esc(link.href)}">${esc(link.label)}</a></p>` : ''}<p class="small"><a href="/#/sign-in">Sign in with a Books password</a></p></main></body></html>`);
}

/**
 * /sso?ticket=…&back=… — NM Office sends the browser here with a one-time pass. The pass is checked with NM Office
 * (server to server), the person's own active Books login is found by email, and a session starts that follows the
 * NM Office session. The pass is never logged or kept; no login is ever created here.
 */
async function ssoLanding(req, res, db, auth) {
  res.set('Referrer-Policy', 'no-referrer'); // the pass is in this address
  const back = sso.safeBack(req.query.back);
  if (!sso.enabled()) return res.redirect(302, back);
  const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
  if (!ticket) return res.redirect(302, sso.startUrl(back));
  let r;
  try { r = await sso.exchange(ticket); } catch { r = null; }
  if (r && r.status === 401) return ssoPage(res, 401, 'This sign-in link has expired', 'It was used already or is more than a minute old. Sign in again.', { href: sso.startUrl(back), label: 'Sign in again' });
  if (!r || r.status !== 200 || !r.data || !r.data.email || !r.data.session_id || isNaN(new Date(r.data.expires_at))) {
    return ssoPage(res, 502, 'Could not reach NM Office', 'Please try again in a moment.', { href: sso.startUrl(back), label: 'Try again' });
  }
  const u = await db.get('SELECT id FROM users WHERE lower(email) = lower(?) AND active = 1', [String(r.data.email)]);
  if (!u) return ssoPage(res, 403, 'No access', 'You have no access to this app. Ask the Owner.', null);
  await auth.startSession(res, u.id, { session_id: String(r.data.session_id), expires_at: r.data.expires_at, check_after_seconds: Number(r.data.check_after_seconds) || 300 });
  res.redirect(302, back);
}

function createApp(db) {
  const app = express();
  // Demo time: the routes get a db that is the practice copy during Demo time and the real data otherwise.
  // Signing in, sessions and access rules always use the real data (db).
  const practice = demo.createDemoDb(db.pool);
  const sdb = demo.switchableDb(db, practice);
  app.disable('x-powered-by');
  // Netlify (and most hosts) sit behind a proxy; trust it so req.ip is the visitor's address.
  if (process.env.TRUST_PROXY || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME) app.set('trust proxy', process.env.TRUST_PROXY || true);

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'",
    });
    next();
  });
  app.use('/api/imports', express.json({ limit: '6mb' })); // an uploaded order file
  app.use(express.json({ limit: '200kb' }));
  app.use(cookieParser());

  const auth = createAuth(db);
  app.use(auth.loadUser);

  // CSRF defence: state-changing API calls must be JSON and carry a custom header,
  // which browsers will not send cross-site without a CORS preflight (none is allowed).
  app.use('/api', (req, _res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (req.get('X-Requested-With') !== 'nm-app') return next(new HttpError(403, 'Missing request header'));
    }
    next();
  });
  app.use(demo.middleware(db, practice));

  const access = createAccess(db);
  const ctx = { db: sdb, auth, access, perm: access.perm, requireAdmin: access.requireAdmin, requireWide: access.requireWide };
  app.post('/api/login', async (req, res) => {
    const body = req.body || {};
    const user = await auth.login(req, res, body.email, body.password);
    res.json({ user });
  });
  app.post('/api/logout', async (req, res) => { await auth.logout(req, res); res.json({ ok: true }); });
  // Single sign-in through NM Office (30 Nov 2026): whether it is on, and where to send someone to sign in.
  app.get('/api/sso', (_req, res) => { res.set('Cache-Control', 'no-store'); res.json(sso.enabled() ? { enabled: true, start: sso.startUrl('/') } : { enabled: false }); });
  app.get('/sso', (req, res, next) => ssoLanding(req, res, db, auth).catch(next));
  app.get('/api/health', async (_req, res) => { await db.get('SELECT 1 AS ok'); res.json({ ok: true }); });
  // The colour theme, before sign-in too (the sign-in page uses it). Not secret.
  app.get('/api/theme', async (_req, res) => { res.set('Cache-Control', 'no-cache'); res.json({ name: await require('./routes/settings').getTheme(db) }); });

  // The customer feedback page: public, no sign-in. Each link carries one customer's random token.
  require('./routes/followups').publicRoutes(app, sdb);
  app.get('/f/:token', (_req, res) => { res.set('Cache-Control', 'no-cache'); res.set('X-Robots-Tag', 'noindex, nofollow'); res.sendFile(path.join(__dirname, '..', 'public', 'feedback.html')); });
  app.use('/api', requireAuth);
  app.use('/api', (req, _res, next) => { if (req.body === undefined) req.body = {}; next(); });
  require('./routes/users')(app, ctx);
  require('./routes/books')(app, ctx);
  require('./routes/inventory')(app, ctx);
  require('./routes/customers')(app, ctx);
  require('./routes/sales')(app, ctx);
  require('./routes/returns')(app, ctx);
  require('./routes/stockcount')(app, ctx);
  require('./routes/dashboard')(app, ctx);
  require('./routes/trends')(app, ctx);
  require('./routes/kpis')(app, ctx);
  require('./routes/calls')(app, ctx);
  require('./routes/profit')(app, ctx);
  require('./routes/settings')(app, ctx);
  require('./routes/edits')(app, ctx);
  require('./routes/dispatch-report')(app, ctx);
  require('./routes/dispatch-work')(app, ctx);
  require('./routes/imports')(app, ctx);
  require('./routes/access')(app, ctx);
  require('./routes/insights')(app, ctx);
  require('./routes/pricelist')(app, ctx);
  require('./routes/delivery')(app, ctx);
  require('./routes/reviews')(app, ctx);
  require('./routes/counts')(app, ctx);
  require('./routes/targets')(app, ctx);
  require('./routes/usage')(app, ctx);
  require('./routes/demo')(app, ctx);

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));
  // Code and pages are re-checked on every load, so an update shows up at once; fonts and images can be kept.
  app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', setHeaders: (res, file) => {
    res.set('Cache-Control', /\.(woff2|png|jpg|svg)$/.test(file) ? 'public, max-age=86400' : 'no-cache');
  } }));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.extra });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    if (err.code === '22P02' || err.code === '22007' || err.code === '22008') return res.status(400).json({ error: 'A value has the wrong format' });
    if (err.code === '23505') return res.status(409).json({ error: 'This record already exists' });
    if (['23503', '23514', '23502'].includes(err.code)) return res.status(400).json({ error: 'The data violates a database rule: ' + err.message });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server' });
  });
  return app;
}

module.exports = { createApp };
