// Q5: database changes are SQL files in migrations/ (0000_baseline generated
// from shared/schema.ts, 0001_trip_record_locks written by hand), and
// scripts/schema-compare.sql lists every difference between a database and
// those files (0 rows = match).
//
// This file builds its OWN throwaway local database from the files
// (TEST_DATABASE_URL's name with `_<random>_migrations_test` in place of
// `_test`, new each run, guard-checked before every create or drop) and
// drops it afterwards. The
// normal test database stays on push (global-setup.ts). Catalog only: it
// never reads the push database's rows. It never prints a database URL.
// Each title names what turns it red.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawnSync } from 'child_process';
import pg from 'pg';
import {
  ROOT, MIGRATIONS_DIR, COMPARE_SQL_PATH, MIGRATIONS_TEST_NAME, MAX_DB_NAME,
  migrationsTestUrl, recreateDatabase, dropDatabase, applyMigrations, migrationFiles,
  readCatalog, buildCompareSql, type CatalogRow,
} from '../../scripts/build-schema-compare';
import { assertTestDatabaseUrl } from './db-guard';

const LOCKS = [
  'function||trip_record_refuse_change()',
  'trigger|trip_events|trip_events_no_change',
  'trigger|trip_events|trip_events_no_truncate',
  'trigger|trips|trips_no_delete',
  'trigger|trips|trips_no_truncate',
];
const key = (r: CatalogRow) => `${r.kind}|${r.table}|${r.name}`;
type DiffRow = { kind: string; table: string; name: string; expected: string | null; actual: string | null };

let filesUrl = '';
let files: pg.Client;
let pushed: pg.Client;

const compare = async (): Promise<DiffRow[]> =>
  (await files.query<DiffRow>(fs.readFileSync(COMPARE_SQL_PATH, 'utf8'))).rows;
/** One statement of a migration file, found by a unique piece of its text. */
const statementWith = (piece: string): string => {
  const hits = migrationFiles().flatMap((f) => f.statements).filter((s) => s.includes(piece));
  expect(hits).toHaveLength(1);
  return hits[0];
};

beforeAll(async () => {
  assertTestDatabaseUrl(process.env.TEST_DATABASE_URL);
  filesUrl = migrationsTestUrl(process.env.TEST_DATABASE_URL);
  await recreateDatabase(filesUrl);
  files = new pg.Client({ connectionString: filesUrl });
  await files.connect();
  await applyMigrations(files);
  pushed = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await pushed.connect();
});

afterAll(async () => {
  await files?.end();
  await pushed?.end();
  if (filesUrl) await dropDatabase(filesUrl);
});

describe('Q5 migrations/ and shared/schema.ts', () => {
  it('1. schema.ts and migrations/ agree: generate in a scratch copy adds no new .sql file (red if schema.ts changes without a new migration)', () => {
    // A scratch copy under node_modules/.cache (git-ignored), removed afterwards.
    const scratch = path.join(ROOT, 'node_modules', '.cache', `q5-generate-${crypto.randomUUID()}`);
    const out = path.join(scratch, 'migrations');
    fs.mkdirSync(scratch, { recursive: true });
    try {
      fs.cpSync(MIGRATIONS_DIR, out, { recursive: true });
      const sqlFiles = () => fs.readdirSync(out).filter((f) => f.endsWith('.sql')).sort();
      const before = sqlFiles();
      expect(before).toEqual(['0000_baseline.sql', '0001_trip_record_locks.sql', '0002_bus_numbers_per_school.sql']);
      // CLI options only, never with --config: no database address is read.
      // --out must be relative: drizzle-kit puts "./" in front of it, fails to
      // read an absolute path's snapshot, and still exits 0.
      const env = { ...process.env };
      delete env.DATABASE_URL;
      const run = spawnSync('npx', ['drizzle-kit', 'generate', '--dialect', 'postgresql', '--schema', './shared/schema.ts', '--out', path.relative(ROOT, out)], {
        cwd: ROOT, env, encoding: 'utf8',
      });
      expect(run.status).toBe(0);
      expect(`${run.stdout ?? ''}\n${run.stderr ?? ''}`).not.toMatch(/error|ENOENT/i);
      expect(sqlFiles()).toEqual(before);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('Q5 a database built from the files', () => {
  it('2. equals the push-built test database, plus exactly the 1 lock function and 4 lock triggers (red if a file and schema.ts disagree, or a lock is missing)', async () => {
    const fromFiles = new Map((await readCatalog(files)).map((r) => [key(r), r.definition]));
    const fromPush = new Map((await readCatalog(pushed)).map((r) => [key(r), r.definition]));
    const onlyInFiles = [...fromFiles.keys()].filter((k) => !fromPush.has(k)).sort();
    const onlyInPush = [...fromPush.keys()].filter((k) => !fromFiles.has(k)).sort();
    const different = [...fromFiles.keys()].filter((k) => fromPush.has(k) && fromPush.get(k) !== fromFiles.get(k)).sort();
    expect(onlyInPush).toEqual([]);
    expect(different).toEqual([]);
    expect(onlyInFiles).toEqual([...LOCKS].sort());
    expect(fromFiles.size).toBeGreaterThan(600); // the whole schema, not an empty read
  });

  it('3. the trip-record locks hold: deleting a trip, and updating or deleting a trip event, are refused; updating a trip and adding an event work (red if a lock trigger is missing from 0001)', async () => {
    const [{ id: companyId }] = (await files.query<{ id: string }>(
      "INSERT INTO companies (name, slug) VALUES ('Q5 School', 'q5-school') RETURNING id")).rows;
    const [{ id: driverId }] = (await files.query<{ id: string }>(
      "INSERT INTO users (email, role, company_id) VALUES ('q5-driver@sbt.test', 'driver', $1) RETURNING id", [companyId])).rows;
    const [{ id: tripId }] = (await files.query<{ id: string }>(
      `INSERT INTO trips (company_id, driver_id, route_id, run, local_date, started_at)
       VALUES ($1, $2, 'q5-route', 'am', '2026-12-27', now()) RETURNING id`, [companyId, driverId])).rows;
    const addEvent = () => files.query<{ id: string }>(
      `INSERT INTO trip_events (trip_id, company_id, event_type, occurred_at, source)
       VALUES ($1, $2, 'depart_homebase', now(), 'driver') RETURNING id`, [tripId, companyId]);
    const [{ id: eventId }] = (await addEvent()).rows;

    await expect(files.query('DELETE FROM trips WHERE id = $1', [tripId])).rejects.toThrow(/add-only/);
    await expect(files.query("UPDATE trip_events SET source = 'admin' WHERE id = $1", [eventId])).rejects.toThrow(/add-only/);
    await expect(files.query('DELETE FROM trip_events WHERE id = $1', [eventId])).rejects.toThrow(/add-only/);

    await files.query("UPDATE trips SET status = 'closed' WHERE id = $1", [tripId]);
    expect((await files.query('SELECT status FROM trips WHERE id = $1', [tripId])).rows[0].status).toBe('closed');
    expect((await addEvent()).rows).toHaveLength(1);
    expect((await files.query('SELECT count(*)::int AS n FROM trip_events WHERE trip_id = $1', [tripId])).rows[0].n).toBe(2);
  });
});

describe('Q5 scripts/schema-compare.sql', () => {
  it('4. gives 0 rows on the database built from the files (red if an expected line is wrong)', async () => {
    expect(await compare()).toEqual([]);
  });

  it('5. reports a dropped trigger, a changed default, a missing index and an extra column, one at a time (red if the compare stops seeing one of them)', async () => {
    // A dropped trigger.
    await files.query('DROP TRIGGER trips_no_delete ON trips');
    try {
      expect(await compare()).toMatchObject([{ kind: 'trigger', table: 'trips', name: 'trips_no_delete', actual: null }]);
    } finally {
      await files.query(statementWith('"trips_no_delete"'));
    }
    expect(await compare()).toEqual([]);

    // A changed default.
    await files.query("ALTER TABLE trips ALTER COLUMN status SET DEFAULT 'closed'");
    try {
      const rows = await compare();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind: 'column', table: 'trips', name: 'status' });
      expect(rows[0].expected).toContain("'open'");
      expect(rows[0].actual).toContain("'closed'");
    } finally {
      await files.query("ALTER TABLE trips ALTER COLUMN status SET DEFAULT 'open'");
    }
    expect(await compare()).toEqual([]);

    // A missing index.
    await files.query('DROP INDEX "UQ_trips_driver_open"');
    try {
      expect(await compare()).toMatchObject([{ kind: 'index', table: 'trips', name: 'UQ_trips_driver_open', actual: null }]);
    } finally {
      await files.query(statementWith('"UQ_trips_driver_open"'));
    }
    expect(await compare()).toEqual([]);

    // An extra column.
    await files.query('ALTER TABLE trips ADD COLUMN q5_extra text');
    try {
      expect(await compare()).toEqual([{ kind: 'column', table: 'trips', name: 'q5_extra', expected: null, actual: 'text' }]);
    } finally {
      await files.query('ALTER TABLE trips DROP COLUMN q5_extra');
    }
    expect(await compare()).toEqual([]);

    // Q533: a switched-off lock trigger.
    await files.query('ALTER TABLE trips DISABLE TRIGGER trips_no_delete');
    try {
      const rows = await compare();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind: 'trigger', table: 'trips', name: 'trips_no_delete' });
      expect(rows[0].expected).not.toContain('DISABLED');
      expect(rows[0].actual).toBe(`${rows[0].expected} [DISABLED]`);
    } finally {
      await files.query('ALTER TABLE trips ENABLE TRIGGER trips_no_delete');
    }
    expect(await compare()).toEqual([]);

    // Q533: an extra view.
    await files.query('CREATE VIEW q533_extra_view AS SELECT id FROM trips');
    try {
      expect(await compare()).toMatchObject([{ kind: 'view', table: '', name: 'q533_extra_view', expected: null }]);
    } finally {
      await files.query('DROP VIEW q533_extra_view');
    }
    expect(await compare()).toEqual([]);

    // Q533: row security switched on.
    await files.query('ALTER TABLE trips ENABLE ROW LEVEL SECURITY');
    try {
      expect(await compare()).toEqual([{ kind: 'table', table: 'trips', name: '', expected: 'table', actual: 'table ROW SECURITY ON' }]);
    } finally {
      await files.query('ALTER TABLE trips DISABLE ROW LEVEL SECURITY');
    }
    expect(await compare()).toEqual([]);

    // Q533: an extra sequence.
    await files.query('CREATE SEQUENCE q533_extra_seq');
    try {
      expect(await compare()).toMatchObject([{ kind: 'sequence', table: '', name: 'q533_extra_seq', expected: null }]);
    } finally {
      await files.query('DROP SEQUENCE q533_extra_seq');
    }
    expect(await compare()).toEqual([]);
  });

  it('6. the committed file is what scripts/build-schema-compare.ts makes now, and holds exactly one ";" (red if it is out of date or edited by hand)', async () => {
    const committed = fs.readFileSync(COMPARE_SQL_PATH, 'utf8');
    expect(committed).toBe(buildCompareSql(await readCatalog(files)));
    expect(committed.split(';')).toHaveLength(2);
    // Q533: small enough to paste, in short lines.
    const bytes = Buffer.byteLength(committed);
    expect(bytes, `scripts/schema-compare.sql is ${bytes} bytes, over 50,000: shrink it before it is pasted anywhere`).toBeLessThanOrEqual(50_000);
    const longest = Math.max(...committed.split('\n').map((l) => l.length));
    expect(longest, `a line of scripts/schema-compare.sql has ${longest} characters, over 8,000`).toBeLessThanOrEqual(8_000);
  });
});

const LOCKS_SQL_PATH = path.join(ROOT, 'scripts', 'trip-locks-after-reset.sql');
const squash = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/;$/, '');

describe('Q533 scripts/trip-locks-after-reset.sql', () => {
  it('7. its DO block holds exactly the 5 statements of 0001 and, with the locks dropped, puts all 5 back so the compare gives 0 rows (red if the block and 0001 differ)', async () => {
    const text = fs.readFileSync(LOCKS_SQL_PATH, 'utf8');
    const blocks = text.match(/^DO \$\$\n[\s\S]*?^END \$\$;/gm) ?? [];
    expect(blocks).toHaveLength(1);
    const doBlock = blocks[0] ?? '';
    const body = doBlock.replace(/^DO \$\$\nBEGIN\n/, '').replace(/\nEND \$\$;$/, '').replace(/^\s*IF [\s\S]*?END IF;\n/, '');
    const inner = [
      ...(body.match(/CREATE OR REPLACE FUNCTION[\s\S]*?\$fn\$[\s\S]*?\$fn\$;/g) ?? []),
      ...(body.match(/CREATE TRIGGER [^;]*;/g) ?? []),
    ];
    const lockFile = migrationFiles().find((f) => f.tag === '0001_trip_record_locks');
    expect(lockFile).toBeDefined();
    const fromFile = (lockFile?.statements ?? []).map((st) => squash(st.replace(/^--.*$/gm, '')));
    expect(fromFile).toHaveLength(5);
    expect(inner.map(squash)).toEqual(fromFile);
    // Nothing else in the body.
    let rest = body;
    for (const st of inner) rest = rest.replace(st, '');
    expect(rest.trim()).toBe('');

    const parts = text.split(/^-- PART \d.*$/m);
    const part1 = parts[1].replace(/^--.*$/gm, '').trim();
    const part3 = parts[3].replace(/^--.*$/gm, '').trim();
    const dropLocks = async () => {
      for (const [table, name] of [['trip_events', 'trip_events_no_change'], ['trip_events', 'trip_events_no_truncate'], ['trips', 'trips_no_delete'], ['trips', 'trips_no_truncate']]) {
        await files.query(`DROP TRIGGER IF EXISTS "${name}" ON "${table}"`);
      }
      await files.query('DROP FUNCTION IF EXISTS trip_record_refuse_change()');
    };
    await dropLocks();
    try {
      expect((await compare()).map((r) => `${r.kind}|${r.table}|${r.name}`).sort()).toEqual([...LOCKS].sort());
      expect((await files.query(part1)).rows).toEqual([{ trips_exists: true, trip_events_exists: true, triggers: '0' }]);
      await files.query(doBlock);
      expect(await compare()).toEqual([]);
      const [after] = (await files.query(part3)).rows;
      expect(after).toMatchObject({ trips_columns: '17', trip_events_columns: '15', constraints: '8', indexes: '7', triggers: '4', triggers_on: '4' });
    } finally {
      // Put the locks back from 0001 whatever happened above.
      await dropLocks();
      for (const st of lockFile?.statements ?? []) await files.query(st);
    }
    expect(await compare()).toEqual([]);
  });
});

describe('Q573 scripts/q573-bus-numbers-per-school.sql', () => {
  const RULE_SQL_PATH = path.join(ROOT, 'scripts', 'q573-bus-numbers-per-school.sql');
  const rules = async () => (await files.query<{ conname: string }>(
    "SELECT conname FROM pg_constraint WHERE conrelid = 'public.buses'::regclass AND conname IN ('buses_bus_number_unique', 'buses_company_id_bus_number_unique') ORDER BY conname",
  )).rows.map((r) => r.conname);
  const putNewRuleBack = async () => {
    await files.query('ALTER TABLE "buses" DROP CONSTRAINT IF EXISTS "buses_bus_number_unique"');
    await files.query('ALTER TABLE "buses" DROP CONSTRAINT IF EXISTS "buses_company_id_bus_number_unique"');
    await files.query('ALTER TABLE "buses" ADD CONSTRAINT "buses_company_id_bus_number_unique" UNIQUE NULLS NOT DISTINCT ("company_id", "bus_number")');
  };

  it('9. with the old rule put back, PART 1, PART 2 and PART 3 move it to the per-school rule so the compare gives 0 rows; PART 2 a second time is refused and changes nothing (red if PART 2 skips the DROP or the ADD)', async () => {
    const text = fs.readFileSync(RULE_SQL_PATH, 'utf8');
    const blocks = text.match(/^DO \$\$\n[\s\S]*?^END \$\$;/gm) ?? [];
    expect(blocks).toHaveLength(1);
    const doBlock = blocks[0] ?? '';
    const parts = text.split(/^-- PART \d.*$/m);
    expect(parts).toHaveLength(4);
    const part1 = parts[1].replace(/^--.*$/gm, '').trim();
    const part3 = parts[3].replace(/^--.*$/gm, '').trim();
    // The files' database has the new rule (0002); put the old one back.
    expect(await rules()).toEqual(['buses_company_id_bus_number_unique']);
    await files.query('ALTER TABLE "buses" DROP CONSTRAINT "buses_company_id_bus_number_unique"');
    await files.query('ALTER TABLE "buses" ADD CONSTRAINT "buses_bus_number_unique" UNIQUE ("bus_number")');
    try {
      expect((await compare()).length).toBeGreaterThan(0);
      expect((await files.query(part1)).rows).toEqual([{ old_rule: true, new_rule: false, same_number_pairs: '0' }]);
      await files.query(doBlock);
      expect((await files.query(part3)).rows).toEqual([{ old_rule: false, new_rule: true, same_number_pairs: '0' }]);
      expect(await compare()).toEqual([]);
      // A second run is refused and changes nothing.
      await expect(files.query(doBlock)).rejects.toThrow(/Q573: the old rule buses_bus_number_unique is missing/);
      expect(await rules()).toEqual(['buses_company_id_bus_number_unique']);
      expect(await compare()).toEqual([]);
    } finally {
      await putNewRuleBack();
    }
    expect(await compare()).toEqual([]);
  });
});

describe('Q533 the throwaway database name', () => {
  it('8. two calls give two different names, both passing the guard and ending in _migrations_test, within 63 characters (red if the name is fixed again)', () => {
    const base = 'postgres://localhost:5433/sbt_example_test';
    const names = [migrationsTestUrl(base), migrationsTestUrl(base)].map((u) => assertTestDatabaseUrl(u));
    expect(names[0]).not.toBe(names[1]);
    for (const n of names) {
      expect(n).toMatch(MIGRATIONS_TEST_NAME);
      expect(n.startsWith('sbt_example_')).toBe(true);
      expect(n.length).toBeLessThanOrEqual(MAX_DB_NAME);
    }
    // A test database name too long to fit is refused, never cut.
    expect(() => migrationsTestUrl(`postgres://localhost:5433/${'a'.repeat(40)}_test`)).toThrow(/over 63/);
    // The guard still refuses a non-local host.
    expect(() => migrationsTestUrl('postgres://db.example.test:5432/sbt_example_test')).toThrow(/not local/);
  });
});
