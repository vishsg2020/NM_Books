'use strict';
// Puts a backup made by scripts/backup.js back into a database, all or nothing.
//
// Steps (write them down when you do it):
//  1. Download the backup: GitHub → Actions → "Nightly database backup" → the run of the day you want → Artifacts.
//  2. Check out the code of that date and run its migrations on the target database:  DATABASE_URL=... npm run migrate
//     (the database must have exactly the backup's migrations; the script says which differ).
//  3. Restore:  DATABASE_URL=... node scripts/restore.js path/to/nm-books-<date>.json
//     It refuses a database that already holds data; add --wipe to replace what is there.
//  4. Everyone signs in again (sign-in sessions are not in backups).
// Try it on a local or spare database first. Restoring the live database replaces everything entered since the backup.
require('./load-env');
const fs = require('fs');
const { databasePool } = require('../src/db');
const { restoreAll } = require('../src/backup');

(async () => {
  const args = process.argv.slice(2);
  const file = args.find(a => !a.startsWith('--'));
  if (!file) { console.error('Usage: DATABASE_URL=... node scripts/restore.js <backup.json> [--wipe]'); process.exit(1); }
  if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL to the database to restore into.'); process.exit(1); }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const pool = databasePool({ max: 1 });
  const client = await pool.connect();
  try {
    const counts = await restoreAll(client, data, { wipe: args.includes('--wipe') });
    console.log(`Restored the backup of ${data.exported_at}: ${Object.entries(counts).map(([t, n]) => `${t} ${n}`).join(', ')}`);
  } finally { client.release(); await pool.end(); }
})().catch(e => { console.error(e.message); process.exit(1); });
