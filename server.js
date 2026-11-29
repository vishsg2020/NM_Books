'use strict';
// Local server. In production on Netlify, netlify/functions/api.js is used instead.
//   npm start                  -> a local Postgres stored in ./data/pg (no install needed)
//   DATABASE_URL=postgresql://... npm start -> any Postgres (e.g. your Supabase project); pending migrations are applied
require('./scripts/load-env');
const path = require('path');
const pg = require('pg');
const { createDb, databasePool } = require('./src/db');
const { applyMigrations } = require('./src/migrate');
const { createApp } = require('./src/app');
const { ensureInitialAdmin } = require('./scripts/bootstrap');

async function main() {
  let devDb = null;
  let connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    const { NetlifyDB } = await import('@netlify/database-dev');
    devDb = new NetlifyDB({ directory: process.env.LOCAL_DB_DIR || path.join(__dirname, 'data', 'pg'), logger: () => {} });
    connectionString = await devDb.start();
  }
  // The built-in local database is one shared session, so it gets a single connection: requests take
  // turns and transactions cannot overlap. A real Postgres (DATABASE_URL) uses a normal pool.
  const pool = devDb ? new pg.Pool({ connectionString, max: 1 }) : databasePool({ max: 5 });
  const applied = await applyMigrations(pool);
  if (applied.length) console.log('Applied migrations:', applied.join(', '));
  // The Demo time practice copy gets the same updates, in its own schema.
  const appliedDemo = await applyMigrations(pool, undefined, undefined, { schema: 'demo' });
  if (appliedDemo.length) console.log('Applied to the practice copy:', appliedDemo.length, 'migrations');
  const db = createDb(pool);
  await ensureInitialAdmin(db);
  const port = Number(process.env.PORT || 3000);
  const server = createApp(db).listen(port, () => console.log(`Nalla Malayalam book sales app on http://localhost:${port}`));
  const shutdown = () => server.close(async () => { await pool.end(); if (devDb) await devDb.stop(); process.exit(0); });
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch(e => { console.error(e); process.exit(1); });
