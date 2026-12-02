'use strict';
// Whole-database backup and restore, used by scripts/backup.js (the nightly GitHub workflow) and scripts/restore.js.
//
// A backup is one JSON file: { exported_at, migrations: [file names], tables: { name: [rows] } }.
// It holds every table in the "public" schema except sign-in sessions (secret tokens; after a restore everyone
// signs in again) and schema_migrations (kept as the `migrations` list instead). New tables are included
// automatically. The Demo time practice copy (schema "demo") is not backed up: it is made-up data.
// Backups hold customers' names and phone numbers: keep them private.

const SKIP = new Set(['sessions', 'schema_migrations']);

/** Base tables in "public", parents before the tables that point at them (foreign keys). */
async function tablesInOrder(q) {
  const tables = (await q(`SELECT table_name AS t FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`)).map(r => r.t).filter(t => !SKIP.has(t));
  const fks = await q(`SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent
    FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE c.contype = 'f' AND n.nspname = 'public'`);
  const strip = s => s.replace(/^public\./, '').replace(/"/g, '');
  const deps = new Map(tables.map(t => [t, new Set()]));
  for (const f of fks) {
    const child = strip(f.child), parent = strip(f.parent);
    if (deps.has(child) && deps.has(parent) && child !== parent) deps.get(child).add(parent);
  }
  const out = [], done = new Set();
  const visit = (t, path = new Set()) => {
    if (done.has(t) || path.has(t)) return;
    path.add(t);
    for (const p of deps.get(t)) visit(p, path);
    done.add(t); out.push(t);
  };
  tables.forEach(t => visit(t));
  return out;
}

const runner = client => async (sql, params) => (await client.query(sql, params)).rows;

/** Every table, read in one consistent snapshot. `client` is a pg client (not a pool). */
async function exportAll(client) {
  const q = runner(client);
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const out = { exported_at: new Date().toISOString(), migrations: (await q('SELECT name FROM schema_migrations ORDER BY name')).map(r => r.name), tables: {} };
    for (const t of await tablesInOrder(q)) out.tables[t] = await q(`SELECT * FROM "${t}" ORDER BY 1`);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  }
}

/**
 * Puts a backup back, all or nothing, in one transaction.
 * The target must already have the same migrations (run `npm run migrate` first, from the code of that date).
 * Without { wipe: true } it refuses a database that already holds data. Sign-in sessions are cleared.
 */
async function restoreAll(client, data, { wipe = false } = {}) {
  if (!data || typeof data.tables !== 'object' || !Array.isArray(data.migrations)) throw new Error('This is not a Books backup file.');
  const q = runner(client);
  const have = (await q('SELECT name FROM schema_migrations ORDER BY name')).map(r => r.name);
  const missing = data.migrations.filter(m => !have.includes(m)), extra = have.filter(m => !data.migrations.includes(m));
  if (missing.length || extra.length) {
    throw new Error(`The database's migrations differ from the backup's (missing: ${missing.join(', ') || 'none'}; extra: ${extra.join(', ') || 'none'}). Use the code from the backup's date, run its migrations, then restore.`);
  }
  const order = await tablesInOrder(q);
  const unknown = Object.keys(data.tables).filter(t => !order.includes(t));
  if (unknown.length) throw new Error(`The backup has tables this database does not: ${unknown.join(', ')}`);
  await client.query('BEGIN');
  try {
    if (!wipe) {
      for (const t of order) {
        if ((await q(`SELECT 1 FROM "${t}" LIMIT 1`)).length) throw new Error(`The database already holds data (table ${t}). Restore with --wipe to replace it.`);
      }
    }
    await client.query(`TRUNCATE ${[...order, 'sessions'].map(t => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
    const counts = {};
    for (const t of order) {
      const rows = data.tables[t] || [];
      counts[t] = rows.length;
      for (let i = 0; i < rows.length; i += 2000) {
        await client.query(`INSERT INTO "${t}" SELECT * FROM json_populate_recordset(NULL::"${t}", $1::json)`, [JSON.stringify(rows.slice(i, i + 2000))]);
      }
      // Serial ids carry on after the highest restored id.
      for (const s of await q(`SELECT a.attname AS col, pg_get_serial_sequence($1, a.attname) AS seq FROM pg_attribute a
          WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped`, [`public."${t}"`])) {
        if (!s.seq) continue;
        await client.query(`SELECT setval($1, COALESCE((SELECT MAX("${s.col}") FROM "${t}"), 0) + 1, false)`, [s.seq]);
      }
    }
    await client.query('COMMIT');
    return counts;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  }
}

module.exports = { exportAll, restoreAll, tablesInOrder };
