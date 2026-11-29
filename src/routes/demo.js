'use strict';
// Settings → General → Demo time (Admin): start, stop and reset the practice copy. These always use the real data
// (see src/demo.js). Starting builds or updates the practice copy, checks it, fills it the first time, and brings in
// everyone's login and access rules.
const demo = require('../demo');
const { audit } = require('../audit');
const { conflict } = require('../util');

module.exports = (app, { db, requireAdmin }) => {
  const live = db.live; const practice = db.demo;
  const payload = async () => {
    const st = await demo.getState(live);
    return { ...st, counts: await demo.practiceCounts(practice) };
  };

  app.get('/api/demo', requireAdmin, async (_req, res) => res.json(await payload()));

  app.post('/api/demo/start', requireAdmin, async (req, res) => {
    const st = await demo.getState(live);
    if (st.on) throw conflict('Demo time is already on');
    await demo.prepare(live, practice);
    await demo.syncPeople(live, practice);
    await demo.seed(live, practice, req.user.id);
    const now = new Date().toISOString();
    await demo.setState(live, { ...st, on: true, started_at: now, started_by: req.user.id, started_by_name: req.user.name, seeded_at: st.seeded_at || now });
    await audit(live, req.user, 'settings', null, 'demo_time_started', null, { started_at: now });
    res.json(await payload());
  });

  app.post('/api/demo/stop', requireAdmin, async (req, res) => {
    const st = await demo.getState(live);
    if (!st.on) throw conflict('Demo time is already off');
    const now = new Date().toISOString();
    const last = { started_at: st.started_at, stopped_at: now, started_by_name: st.started_by_name, stopped_by_name: req.user.name };
    await demo.setState(live, { on: false, last, seeded_at: st.seeded_at });
    await audit(live, req.user, 'settings', null, 'demo_time_stopped', null, last);
    res.json(await payload());
  });

  // Puts the sample back as it was at the first demo: what was practised is cleared.
  app.post('/api/demo/reset', requireAdmin, async (req, res) => {
    const st = await demo.getState(live);
    await demo.prepare(live, practice);
    await demo.empty(practice);
    await demo.prepare(live, practice);        // the marker row was cleared with the settings
    await demo.syncPeople(live, practice);
    await demo.seed(live, practice, req.user.id);
    await demo.setState(live, { ...st, seeded_at: new Date().toISOString() });
    await audit(live, req.user, 'settings', null, 'demo_data_reset', null, null);
    res.json(await payload());
  });
};
