'use strict';
// Fills every table of a database with a few rows, whatever its columns, for the migration-on-data test.
// Values follow each column's type, its CHECK list (col IN (...) / BETWEEN) and its foreign key (a parent row).
const { tablesInOrder } = require('../../src/backup');

async function fillEveryTable(pool, rowsPerTable = 2) {
  const c = await pool.connect();
  const q = async (sql, p) => (await c.query(sql, p)).rows;
  try {
    const order = await tablesInOrder(q);
    const cols = await q(`SELECT table_name AS t, column_name AS col, data_type AS type, is_nullable = 'YES' AS nullable, column_default AS def
      FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`);
    const fks = await q(`SELECT c.conrelid::regclass::text AS t, a.attname AS col, c.confrelid::regclass::text AS parent, pa.attname AS pcol
      FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = c.confkey[1]
      WHERE c.contype = 'f' AND n.nspname = 'public'`);
    const checks = await q(`SELECT c.conrelid::regclass::text AS t, pg_get_constraintdef(c.oid) AS def
      FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE c.contype = 'c' AND n.nspname = 'public'`);
    const strip = s => s.replace(/^public\./, '').replace(/"/g, '');
    const counts = {};
    for (const t of order) {
      const mine = cols.filter(x => x.t === t);
      const defs = checks.filter(x => strip(x.t) === t).map(x => x.def);
      for (let n = 1; n <= rowsPerTable; n++) {
        const names = [], vals = [];
        let k = 0;
        for (const col of mine) {
          if (col.def && /nextval\(/.test(col.def)) continue; // serial id
          const fk = fks.find(f => strip(f.t) === t && f.col === col.col);
          let v;
          if (fk) {
            const pr = await q(`SELECT "${fk.pcol}" AS v FROM ${fk.parent} ORDER BY 1 LIMIT 1 OFFSET ${(n - 1 + k++) % 2}`);
            v = pr.length ? pr[0].v : (await q(`SELECT "${fk.pcol}" AS v FROM ${fk.parent} ORDER BY 1 LIMIT 1`))[0]?.v;
            if (v === undefined) { if (col.nullable) continue; throw new Error(`${t}.${col.col}: parent ${fk.parent} is empty`); }
          } else {
            const inList = defs.map(d => d.match(new RegExp(`\\(?${col.col}\\)?(?:::text)? = ANY \\(\\(?ARRAY\\[([^\\]]+)\\]`))).find(Boolean);
            const between = defs.map(d => d.match(new RegExp(`\\(?${col.col} >= (\\d+)\\)`))).find(Boolean);
            if (inList) v = inList[1].split(',')[0].trim().replace(/^'|'(::[a-z ]+)?$/g, '');
            else if (between) v = Math.max(1, Number(between[1]));
            else if (col.def || col.nullable) continue; // a default, or empty: leave it
            else if (/int|numeric|double|real/.test(col.type)) v = 1;
            else if (col.type === 'boolean') v = false;
            else if (col.type === 'date') v = `2026-11-1${n}`;
            else if (/timestamp/.test(col.type)) v = `2026-11-1${n}T06:00:00Z`;
            else if (/json/.test(col.type)) v = '{}';
            else if (/email/.test(col.col)) v = `${t}${n}@x.in`;
            else if (/phone/.test(col.col)) v = `98000000${String(n).padStart(2, '0')}`;
            else if (/(_at|_on|date|day)$/.test(col.col)) v = `2026-11-1${n}T06:00:00.000Z`;
            else v = `${t} ${col.col} ${n}`;
          }
          names.push(`"${col.col}"`); vals.push(v);
        }
        await c.query(`INSERT INTO "${t}" (${names.join(', ')}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(', ')})`, vals);
      }
      counts[t] = Number((await q(`SELECT COUNT(*) AS n FROM "${t}"`))[0].n);
    }
    return counts;
  } finally { c.release(); }
}

module.exports = { fillEveryTable };
