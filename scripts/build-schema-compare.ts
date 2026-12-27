// Q5: builds scripts/schema-compare.sql, the one read-only statement that
// lists every difference between a database's `public` schema and the
// migrations/ files (0 rows = match).
//
// How: build a throwaway LOCAL database from migrations/ (applied in journal
// order, split on `--> statement-breakpoint`, never drizzle's migrate(), which
// adds its own bookkeeping table), read its catalog with CATALOG_SQL, and
// write those rows as the statement's expected list. The statement runs the
// same CATALOG_SQL on the connected database and compares.
//
// Run: npx tsx scripts/build-schema-compare.ts
// It uses the tests' local-only guard (tests/integration/db-guard.ts): the
// throwaway database is TEST_DATABASE_URL's name with `_<random>_migrations_test`
// in place of the final `_test` (a new random piece each run, so two runs
// never share one), on a local host only. It is dropped at the end.
// tests/integration/q5-migrations.test.ts imports the helpers below and fails
// if the committed file is out of date. It never prints a database URL.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import pg from 'pg';
import { assertTestDatabaseUrl } from '../tests/integration/db-guard';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const MIGRATIONS_DIR = path.join(ROOT, 'migrations');
export const COMPARE_SQL_PATH = path.join(ROOT, 'scripts', 'schema-compare.sql');
export const BREAKPOINT = '--> statement-breakpoint';

/**
 * Q537: the script's own refusals. Their text is printed as is; any other
 * error (a database connection or query) prints a fixed text and its code
 * only, since a raw message can hold a host or user name.
 */
export class ScriptRefusal extends Error {}

const errorCodeOf = (err: unknown): string => {
  const code = (err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined);
  return typeof code === 'string' && code !== '' ? code : 'none';
};

/** The one line main() prints for a failure. */
export function scriptErrorText(err: unknown): string {
  if (err instanceof ScriptRefusal) return err.message;
  return `schema compare build failed: a database connection or query failed (code ${errorCodeOf(err)})`;
}

/** Only a throwaway migrations database is ever created or dropped here. */
export const MIGRATIONS_TEST_NAME = /^[A-Za-z0-9_]+_migrations_test$/;
/** Postgres cuts a database name at 63 bytes. */
export const MAX_DB_NAME = 63;

/**
 * TEST_DATABASE_URL with `_<8 random hex>_migrations_test` in place of the
 * final `_test`, guard-checked. A new name on every call.
 */
export function migrationsTestUrl(testUrl: string | undefined): string {
  const dbName = assertTestDatabaseUrl(testUrl);
  const name = `${dbName.replace(/_test$/, '')}_${crypto.randomBytes(4).toString('hex')}_migrations_test`;
  if (name.length > MAX_DB_NAME) {
    throw new ScriptRefusal(`the throwaway database name would be ${name.length} characters, over ${MAX_DB_NAME}: use a shorter test database name`);
  }
  if (!MIGRATIONS_TEST_NAME.test(name)) throw new ScriptRefusal('the throwaway database name must end in _migrations_test');
  const u = new URL(testUrl as string);
  u.pathname = '/' + name;
  const out = u.toString();
  assertTestDatabaseUrl(out);
  return out;
}

function adminClient(url: string): { client: pg.Client; dbName: string } {
  const dbName = assertTestDatabaseUrl(url);
  const admin = new URL(url);
  admin.pathname = '/postgres';
  return { client: new pg.Client({ connectionString: admin.toString() }), dbName };
}

/** Drops (if there) and creates the throwaway database. Local `_migrations_test` names only. */
export async function recreateDatabase(url: string): Promise<void> {
  const { client, dbName } = adminClient(url);
  await client.connect();
  try {
    // Re-check the name right before the DDL (it is interpolated).
    if (!MIGRATIONS_TEST_NAME.test(dbName)) throw new ScriptRefusal('Refusing DDL on a database not named *_migrations_test');
    await client.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    if (!MIGRATIONS_TEST_NAME.test(dbName)) throw new ScriptRefusal('Refusing DDL on a database not named *_migrations_test');
    await client.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await client.end();
  }
}

/** Drops the throwaway database and checks it is gone. Local `_migrations_test` names only. */
export async function dropDatabase(url: string): Promise<void> {
  const { client, dbName } = adminClient(url);
  await client.connect();
  try {
    if (!MIGRATIONS_TEST_NAME.test(dbName)) throw new ScriptRefusal('Refusing DDL on a database not named *_migrations_test');
    await client.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (rowCount) throw new ScriptRefusal('the throwaway migrations database is still there after the drop');
  } finally {
    await client.end();
  }
}

/** The migration files in journal order, each split into its statements. */
export function migrationFiles(dir: string = MIGRATIONS_DIR): { tag: string; statements: string[] }[] {
  const journal = JSON.parse(fs.readFileSync(path.join(dir, 'meta', '_journal.json'), 'utf8')) as { entries: { idx: number; tag: string }[] };
  return [...journal.entries]
    .sort((a, b) => a.idx - b.idx)
    .map(({ tag }) => ({
      tag,
      statements: fs.readFileSync(path.join(dir, `${tag}.sql`), 'utf8')
        .split(BREAKPOINT)
        .map((s) => s.trim())
        .filter((s) => s.replace(/^--.*$/gm, '').trim() !== ''),
    }));
}

/** Applies the files in order, one transaction per file. */
export async function applyMigrations(client: pg.Client, dir: string = MIGRATIONS_DIR): Promise<void> {
  const [{ db }] = (await client.query<{ db: string }>('SELECT current_database() AS db')).rows;
  if (!/_migrations_test$/.test(db)) throw new ScriptRefusal('Refusing to apply migrations outside a _migrations_test database');
  for (const file of migrationFiles(dir)) {
    await client.query('BEGIN');
    try {
      for (const statement of file.statements) await client.query(statement);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw new ScriptRefusal(`migration ${file.tag} failed (code ${errorCodeOf(err)})`);
    }
  }
}

// The catalog of `public`: names and definitions only, never a row of a
// public table. Objects owned by an extension are left out. NOT NULL comes
// from pg_attribute (Postgres 18 also stores it as constraints of type 'n',
// which are left out), so 17 and 18 read the same. A function is compared by
// the md5 of its definition, and so is a view, which keeps every `;` out of
// the statement. A table's row says whether row security is on (Q533), a
// trigger's says when it is not plainly enabled (tgenabled other than 'O'),
// and a column's says identity and generated. Grants, owners and row
// security policies are not compared.
// No `;` may appear in this text.
export const CATALOG_SQL = `  SELECT 'table'::text AS kind, c.relname::text AS "table", ''::text AS name,
    'table'
      || CASE WHEN c.relrowsecurity THEN ' ROW SECURITY ON' ELSE '' END
      || CASE WHEN c.relforcerowsecurity THEN ' FORCED' ELSE '' END AS definition
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    AND NOT EXISTS (SELECT 1 FROM pg_depend x WHERE x.classid = 'pg_class'::regclass AND x.objid = c.oid AND x.deptype = 'e')
  UNION ALL
  SELECT CASE c.relkind WHEN 'm' THEN 'materialized view' ELSE 'view' END, ''::text, c.relname::text,
    'md5 ' || md5(pg_get_viewdef(c.oid))
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')
    AND NOT EXISTS (SELECT 1 FROM pg_depend x WHERE x.classid = 'pg_class'::regclass AND x.objid = c.oid AND x.deptype = 'e')
  UNION ALL
  SELECT 'sequence'::text, ''::text, c.relname::text,
    format_type(s.seqtypid, NULL) || ' start ' || s.seqstart || ' increment ' || s.seqincrement
      || ' min ' || s.seqmin || ' max ' || s.seqmax || ' cache ' || s.seqcache
      || CASE WHEN s.seqcycle THEN ' cycle' ELSE '' END
  FROM pg_sequence s
  JOIN pg_class c ON c.oid = s.seqrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND NOT EXISTS (SELECT 1 FROM pg_depend x WHERE x.classid = 'pg_class'::regclass AND x.objid = c.oid AND x.deptype = 'e')
  UNION ALL
  SELECT 'column'::text, c.relname::text, a.attname::text,
    format_type(a.atttypid, a.atttypmod)
      || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END
      || CASE a.attidentity WHEN 'a' THEN ' GENERATED ALWAYS AS IDENTITY' WHEN 'd' THEN ' GENERATED BY DEFAULT AS IDENTITY' ELSE '' END
      || CASE WHEN a.attgenerated = 's' THEN COALESCE(' GENERATED ALWAYS AS (' || pg_get_expr(d.adbin, d.adrelid) || ') STORED', '')
              ELSE COALESCE(' DEFAULT ' || pg_get_expr(d.adbin, d.adrelid), '') END
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
    AND NOT EXISTS (SELECT 1 FROM pg_depend x WHERE x.classid = 'pg_class'::regclass AND x.objid = c.oid AND x.deptype = 'e')
  UNION ALL
  SELECT 'constraint'::text, c.relname::text, con.conname::text, pg_get_constraintdef(con.oid)
  FROM pg_constraint con
  JOIN pg_class c ON c.oid = con.conrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND con.contype IN ('p', 'f', 'u', 'c')
    AND NOT EXISTS (SELECT 1 FROM pg_depend x WHERE x.classid = 'pg_class'::regclass AND x.objid = c.oid AND x.deptype = 'e')
  UNION ALL
  SELECT 'index'::text, c.relname::text, ic.relname::text, pg_get_indexdef(i.indexrelid)
  FROM pg_index i
  JOIN pg_class ic ON ic.oid = i.indexrelid
  JOIN pg_class c ON c.oid = i.indrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    AND NOT EXISTS (SELECT 1 FROM pg_depend x WHERE x.classid = 'pg_class'::regclass AND x.objid = c.oid AND x.deptype = 'e')
  UNION ALL
  SELECT 'enum'::text, ''::text, t.typname::text, string_agg(e.enumlabel::text, ', ' ORDER BY e.enumsortorder)
  FROM pg_type t
  JOIN pg_namespace n ON n.oid = t.typnamespace
  JOIN pg_enum e ON e.enumtypid = t.oid
  WHERE n.nspname = 'public'
    AND NOT EXISTS (SELECT 1 FROM pg_depend x WHERE x.classid = 'pg_type'::regclass AND x.objid = t.oid AND x.deptype = 'e')
  GROUP BY t.typname
  UNION ALL
  SELECT 'function'::text, ''::text, (p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')')::text,
    'md5 ' || md5(pg_get_functiondef(p.oid))
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prokind = 'f'
    AND NOT EXISTS (SELECT 1 FROM pg_depend x WHERE x.classid = 'pg_proc'::regclass AND x.objid = p.oid AND x.deptype = 'e')
  UNION ALL
  SELECT 'trigger'::text, c.relname::text, t.tgname::text,
    pg_get_triggerdef(t.oid)
      || CASE t.tgenabled WHEN 'O' THEN '' WHEN 'D' THEN ' [DISABLED]' WHEN 'R' THEN ' [ENABLED REPLICA ONLY]'
           WHEN 'A' THEN ' [ENABLED ALWAYS]' ELSE ' [tgenabled ' || t.tgenabled::text || ']' END
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND NOT t.tgisinternal`;

export type CatalogRow = { kind: string; table: string; name: string; definition: string };

/** Fixed order (kind, table, name), by code point, so the file never changes from run to run. */
export function sortRows(rows: CatalogRow[]): CatalogRow[] {
  const key = (r: CatalogRow) => [r.kind, r.table, r.name];
  return [...rows].sort((a, b) => {
    const ka = key(a); const kb = key(b);
    for (let i = 0; i < 3; i++) {
      if (ka[i] < kb[i]) return -1;
      if (ka[i] > kb[i]) return 1;
    }
    return 0;
  });
}

export async function readCatalog(client: pg.Client): Promise<CatalogRow[]> {
  const { rows } = await client.query<CatalogRow>(`SELECT kind, "table", name, definition FROM (\n${CATALOG_SQL}\n) cat`);
  return sortRows(rows);
}

/** The dollar-quote tag around the expected JSON (no escaping of `'` or `\` needed inside). */
const JSON_TAG = '$expected$';

/**
 * The expected rows as one JSON text, kind → table → name → definition, one
 * name per line, so a kind or table name is written once, not on every row
 * (Q533: the file stays well under 64 KiB). Keys are written in sortRows
 * order by hand, never through a JS object (which would move number-like keys).
 */
function expectedJson(rows: CatalogRow[]): string {
  const q = (s: string) => JSON.stringify(s);
  const lines: string[] = ['{'];
  let kind: string | null = null;
  let table: string | null = null;
  let first = true;
  for (const r of rows) {
    if (r.kind !== kind) {
      if (kind !== null) lines.push('}},');
      lines.push(`${q(r.kind)}:{`);
      kind = r.kind; table = null;
    }
    if (r.table !== table) {
      if (table !== null) lines.push('},');
      lines.push(`${q(r.table)}:{`);
      table = r.table; first = true;
    }
    if (!first) lines[lines.length - 1] += ',';
    lines.push(`${q(r.name)}:${q(r.definition)}`);
    first = false;
  }
  lines.push(kind === null ? '}' : '}}}');
  return lines.join('\n');
}

/** The whole read-only statement, from the expected rows. */
export function buildCompareSql(expectedRows: CatalogRow[]): string {
  const rows = sortRows(expectedRows);
  const seen = new Set<string>();
  for (const r of rows) {
    if ([r.kind, r.table, r.name, r.definition].some((v) => v.includes(';'))) {
      throw new ScriptRefusal(`a ";" in the catalog (${r.kind} ${r.table} ${r.name}) would split the statement`);
    }
    if ([r.kind, r.table, r.name, r.definition].some((v) => v.includes('$'))) {
      throw new ScriptRefusal(`a "$" in the catalog (${r.kind} ${r.table} ${r.name}) could end the ${JSON_TAG} quote`);
    }
    const k = JSON.stringify([r.kind, r.table, r.name]);
    if (seen.has(k)) throw new ScriptRefusal(`two catalog rows for ${r.kind} ${r.table} ${r.name}`);
    seen.add(k);
  }
  return [
    '-- Q5: schema compare. ONE read-only statement: paste it whole into the Railway Query tab.',
    '-- It lists every difference between the connected database\'s public schema and the',
    '-- migrations/ files. 0 rows = match. Columns: kind, table, name, expected, actual.',
    '-- It reads catalog names and definitions only, never a row of a public table.',
    '-- It compares tables (and whether row security is on), columns, constraints, indexes,',
    '-- enums, functions and views (by the md5 of their definition), sequences and triggers',
    '-- (and whether each is switched off). Permissions (grants), owners and row security',
    '-- policies are NOT compared.',
    '-- On a database built by `drizzle-kit push` it reports the 5 trip-record lock objects',
    '-- (trip_record_refuse_change and its 4 triggers) as missing. That is expected: push',
    '-- can\'t make them (they come from migrations/0001_trip_record_locks.sql).',
    '-- GENERATED by scripts/build-schema-compare.ts from a database built from migrations/.',
    '-- Never edit by hand: change the files, then run npx tsx scripts/build-schema-compare.ts',
    `WITH doc (j) AS (SELECT ${JSON_TAG}${expectedJson(rows)}${JSON_TAG}::jsonb),`,
    'expected (kind, "table", name, definition) AS (',
    '  SELECT k.key, t.key, d.key, d.value',
    '  FROM doc, jsonb_each(doc.j) k, jsonb_each(k.value) t, jsonb_each_text(t.value) d',
    '),',
    'actual AS (',
    CATALOG_SQL,
    ')',
    'SELECT COALESCE(e.kind, a.kind) AS kind, COALESCE(e."table", a."table") AS "table",',
    '  COALESCE(e.name, a.name) AS name, e.definition AS expected, a.definition AS actual',
    'FROM expected e',
    'FULL JOIN actual a ON a.kind = e.kind AND a."table" = e."table" AND a.name = e.name',
    'WHERE e.definition IS DISTINCT FROM a.definition',
    'ORDER BY 1, 2, 3;',
    '',
  ].join('\n');
}

/** Builds the throwaway database from the files and returns its catalog. Drops it afterwards. */
export async function catalogFromFiles(testUrl: string | undefined): Promise<CatalogRow[]> {
  const url = migrationsTestUrl(testUrl);
  await recreateDatabase(url);
  try {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await applyMigrations(client);
      return await readCatalog(client);
    } finally {
      await client.end();
    }
  } finally {
    await dropDatabase(url);
  }
}

async function main(): Promise<void> {
  dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });
  // The guard's own texts name the host and database only, never the URL.
  try {
    assertTestDatabaseUrl(process.env.TEST_DATABASE_URL);
  } catch (err) {
    throw new ScriptRefusal((err as Error).message);
  }
  const rows = await catalogFromFiles(process.env.TEST_DATABASE_URL);
  const sql = buildCompareSql(rows);
  fs.writeFileSync(COMPARE_SQL_PATH, sql);
  const count = (kind: string) => rows.filter((r) => r.kind === kind).length;
  console.log(`wrote scripts/schema-compare.sql: ${rows.length} rows (tables ${count('table')}, columns ${count('column')}, constraints ${count('constraint')}, indexes ${count('index')}, enums ${count('enum')}, functions ${count('function')}, triggers ${count('trigger')}, views ${count('view') + count('materialized view')}, sequences ${count('sequence')}), ${Buffer.byteLength(sql)} bytes, longest line ${Math.max(...sql.split('\n').map((l) => l.length))} characters`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(scriptErrorText(err));
    process.exit(1);
  });
}
