'use strict';
// Applies db/migrations/<number>_<slug>.sql files in name order, once each, recording them in schema_migrations.
// Each file runs in its own transaction; a failing file is rolled back and stops the run.
//
// With { schema: 'demo' } the same files build the Demo time practice copy in its own schema: every statement runs
// with search_path set to that schema only, so tables, sequences and functions are created there, and nothing can
// reach the real tables in "public".
const fs = require('fs');
const path = require('path');

const DEFAULT_DIR = path.join(__dirname, '..', 'db', 'migrations');
const SCHEMA = /^[a-z][a-z0-9_]{0,30}$/;

async function applyMigrations(pool, dir = DEFAULT_DIR, log = () => {}, { schema = null } = {}) {
  if (schema !== null && (!SCHEMA.test(schema) || schema === 'public')) throw new Error(`Not a practice schema: ${schema}`);
  const files = fs.readdirSync(dir).filter(f => /^\d+_[a-z0-9_-]+\.sql$/.test(f)).sort();
  const begin = schema ? `BEGIN; SET LOCAL search_path TO ${schema}` : 'BEGIN';
  const prep = await pool.connect();
  try {
    if (schema) await prep.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
    await prep.query(begin);
    await prep.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await prep.query('COMMIT');
  } catch (e) {
    await prep.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    prep.release();
  }
  const applied = [];
  for (const file of files) {
    const client = await pool.connect();
    try {
      await client.query(begin);
      // Serialise concurrent runs (e.g. two deploys at once): the second waits, then sees the file as applied.
      await client.query('LOCK TABLE schema_migrations IN SHARE ROW EXCLUSIVE MODE');
      const done = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [file]);
      if (done.rowCount) { await client.query('COMMIT'); continue; }
      await client.query(fs.readFileSync(path.join(dir, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
      applied.push(file);
      log(`Applied ${schema ? schema + '/' : ''}${file}`);
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw new Error(`Migration ${schema ? schema + '/' : ''}${file} failed: ${e.message}`);
    } finally {
      client.release();
    }
  }
  return applied;
}

module.exports = { applyMigrations, DEFAULT_DIR };
