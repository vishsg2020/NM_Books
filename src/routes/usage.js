'use strict';
// Feature use (3 Dec 2026): the app sends counts (POST /api/usage); Feature use reads them. Per role only, never per person.
// Under Demo time the counts go to the practice copy (ctx.db is the practice database then), so training changes nothing.
const FU = require('../feature-use');
const { bad, str } = require('../util');

module.exports = (app, { db, access, perm }) => {
  app.post('/api/usage', async (req, res) => {
    const n = await FU.ingest(db, req.user.role, req.body);
    res.json({ ok: true, n });
  });

  app.get('/api/feature-use', perm('usage'), async (req, res) => {
    const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    res.json(await FU.report(db, access, days));
  });

  // Mark a suggestion as handled (or show it again). View is enough.
  app.post('/api/feature-use/handled', perm('usage', { level: 'view' }), async (req, res) => {
    const key = str(req.body.key, { required: true, name: 'Suggestion', max: 200 });
    if (req.body.undo) { await db.run('DELETE FROM feature_use_handled WHERE key = ?', [key]); return res.json({ ok: true }); }
    const value = Number(req.body.value);
    if (!Number.isFinite(value)) throw bad('Value is not valid');
    await db.run(`INSERT INTO feature_use_handled (key, value, handled_by) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, handled_by = EXCLUDED.handled_by, handled_at = now_iso()`, [key, value, req.user.id]);
    res.json({ ok: true });
  });
};
