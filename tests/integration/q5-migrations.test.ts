// Q5: database changes are SQL files in migrations/ (0000_baseline generated
// from shared/schema.ts, 0001_trip_record_locks written by hand), and
// scripts/schema-compare.sql lists every difference between a database and
// those files (0 rows = match).
//
// This file builds its OWN throwaway local database from the files
// (TEST_DATABASE_URL's name with `_migrations_test` in place of `_test`,
// guard-checked before every create or drop) and drops it afterwards. The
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
  ROOT, MIGRATIONS_DIR, COMPARE_SQL_PATH,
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
      expect(before).toEqual(['0000_baseline.sql', '0001_trip_record_locks.sql']);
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
  });

  it('6. the committed file is what scripts/build-schema-compare.ts makes now, and holds exactly one ";" (red if it is out of date or edited by hand)', async () => {
    const committed = fs.readFileSync(COMPARE_SQL_PATH, 'utf8');
    expect(committed).toBe(buildCompareSql(await readCatalog(files)));
    expect(committed.split(';')).toHaveLength(2);
  });
});
