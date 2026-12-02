'use strict';
// Off-site safety copy: exports every table to one JSON file (see src/backup.js for what is in it).
// Supabase's Free plan has no automatic backups; the nightly GitHub workflow (.github/workflows/backup.yml) runs this
// at about 1:47 AM India time and keeps each file 90 days as a private workflow artifact.
//
// Usage: DATABASE_URL="postgresql://..." npm run backup     (the same Supabase connection string the app uses)
// Writes ./backups/nm-books-<timestamp>.json and keeps the newest BACKUP_KEEP files there (default 30).
// Put a backup back with scripts/restore.js. Backups hold customers' names and phone numbers: keep them private.
require('./load-env');
const fs = require('fs');
const path = require('path');
const { databasePool } = require('../src/db');
const { exportAll } = require('../src/backup');

(async () => {
  if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL to the database connection string.'); process.exit(1); }
  const dir = process.env.BACKUP_DIR || './backups';
  const keep = Number(process.env.BACKUP_KEEP || 30);
  fs.mkdirSync(dir, { recursive: true });
  const pool = databasePool({ max: 1 });
  const client = await pool.connect();
  let out;
  try { out = await exportAll(client); } finally { client.release(); await pool.end(); }
  const file = path.join(dir, `nm-books-${out.exported_at.replace(/[:.]/g, '-').slice(0, 19)}.json`);
  fs.writeFileSync(file, JSON.stringify(out), { mode: 0o600 });
  const files = fs.readdirSync(dir).filter(f => /^nm-books-.*\.json$/.test(f)).sort();
  for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.unlinkSync(path.join(dir, f));
  const tables = Object.keys(out.tables);
  console.log(`Backup written: ${file} (${tables.length} tables, latest migration ${out.migrations[out.migrations.length - 1]}): ${tables.map(t => `${t} ${out.tables[t].length}`).join(', ')}`);
})().catch(e => { console.error(e.message); process.exit(1); });
