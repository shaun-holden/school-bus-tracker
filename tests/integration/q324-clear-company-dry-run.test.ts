// Q324: scripts/clear-company-data.ts without --execute, the refusals, the
// output, and a forced failure. Nothing in this file may change any row.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  clearCompanyData,
  parseClearArgs,
  main,
  Refusal,
  STEPS,
  errorSummary,
  ReportWriteError,
  reportFailureLine,
  type ClearOptions,
} from '../../scripts/clear-company-data';
import { eq } from 'drizzle-orm';
import { attendance } from '@shared/schema';
import { useIntegrationHarness } from './harness';
import { seedQ324, snapshotAll, seededPii, type Q324Ids, type Snapshot } from './q324-seed';

// Q324b: the billing client is a fake here (never a real call). A's stored
// subscription (and its customer's one subscription) reads as canceled, so
// --clear-billing may run.
const stripeFake = vi.hoisted(() => ({
  retrieve: vi.fn(async () => ({ status: 'canceled' })),
  list: vi.fn(async () => ({ data: [{ status: 'canceled' }], has_more: false })),
}));
vi.mock('../../server/stripeClient', () => ({
  getUncachableStripeClient: vi.fn(async () => ({ subscriptions: { retrieve: stripeFake.retrieve, list: stripeFake.list } })),
  getStripePublishableKey: vi.fn(async () => 'pk_test_fake_q324'),
  getStripeSecretKey: vi.fn(async () => 'sk_test_fake_q324'),
}));

const h = useIntegrationHarness();
let q: Q324Ids;
let tmp: string;
let spies: MockInstance[] = [];

beforeAll(async () => {
  q = await seedQ324(h.ids);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'q324-'));
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  spies = [
    vi.spyOn(console, 'log').mockImplementation(() => {}),
    vi.spyOn(console, 'error').mockImplementation(() => {}),
  ];
});

afterEach(() => {
  for (const s of spies) s.mockRestore();
});

const printed = () => spies.flatMap((s) => s.mock.calls.flat().map((a) => String(a))).join('\n');

const optsA = (over: Partial<ClearOptions> = {}): ClearOptions => ({
  companyId: h.ids.companyA,
  confirmName: 'A-Company',
  clearBilling: false,
  execute: false,
  ...over,
});

function expectSame(before: Snapshot, after: Snapshot) {
  expect(Array.from(after.keys()).sort()).toEqual(Array.from(before.keys()).sort());
  for (const [table, rows] of Array.from(before)) {
    expect(after.get(table), `${table} changed`).toEqual(rows);
  }
}

describe('Q324 clear-company-data: dry run (red if the dry run commits)', () => {
  it('prints a count per table, ends "DRY RUN: rolled back", and every row of every table is unchanged', async () => {
    const before = await snapshotAll();
    // X-3: the target data is reachable, so a commit would show.
    expect(before.get('students')!.has(h.ids.studentA)).toBe(true);
    expect(before.get('attendance')!.has(q.legacyAttendanceA)).toBe(true);

    const res = await clearCompanyData(h.pool, optsA({ clearBilling: true }));

    expect(res.committed).toBe(false);
    expect(res.lines.at(-1)).toBe('DRY RUN: rolled back');
    for (const step of STEPS) {
      expect(res.lines).toContainEqual(expect.stringMatching(new RegExp(`^${step.table}: would delete \\d+$`)));
    }
    // The counts are the real ones (seeded A rows are found).
    expect(res.lines).toContain('students: would delete 1');
    expect(res.lines).toContain('attendance: would delete 2');
    expect(res.lines).toContain('admin users kept: 1');
    expect(res.lines).toContain('kept admins able to log in: 1');
    expect(res.lines).toContain('deleted driver_admins: 1');
    expect(res.lines).toContain('billing check: canceled');
    expect(res.lines).toContain('company_settings: kept 1');
    expect(res.lines).toContain('no-company parents kept (linked to another school too; only their links here removed): 1');
    expect(res.lines).toContain('billing cleared: yes (would)');
    expect(printed()).toContain('DRY RUN: rolled back');

    expectSame(before, await snapshotAll());
  });
});

describe('Q324 clear-company-data: refusals change nothing', () => {
  it('a wrong name is refused (red if the name check is removed)', async () => {
    const before = await snapshotAll();
    await expect(clearCompanyData(h.pool, optsA({ confirmName: 'a-company', execute: true }))).rejects.toBeInstanceOf(Refusal);
    await expect(clearCompanyData(h.pool, optsA({ confirmName: 'A-Company ', execute: true }))).rejects.toBeInstanceOf(Refusal);
    expectSame(before, await snapshotAll());
  });

  it('an unknown id is refused', async () => {
    const before = await snapshotAll();
    await expect(
      clearCompanyData(h.pool, optsA({ companyId: '00000000-0000-0000-0000-000000000000', execute: true })),
    ).rejects.toBeInstanceOf(Refusal);
    expectSame(before, await snapshotAll());
  });

  it('a school with no admin is refused', async () => {
    const before = await snapshotAll();
    await expect(
      clearCompanyData(h.pool, { companyId: q.companyE, confirmName: 'E-Company', clearBilling: false, execute: true }),
    ).rejects.toThrow(/no active admin with a password/);
    expectSame(before, await snapshotAll());
  });

  it('a school whose only admin is inactive is refused (red if inactive admins count)', async () => {
    const before = await snapshotAll();
    await expect(
      clearCompanyData(h.pool, { companyId: q.companyF, confirmName: 'F-Company', clearBilling: false, execute: true }),
    ).rejects.toThrow(/no active admin with a password/);
    expectSame(before, await snapshotAll());
  });

  it('a school whose only admin has no password row is refused (red if the password row is not required)', async () => {
    const before = await snapshotAll();
    await expect(
      clearCompanyData(h.pool, { companyId: q.companyG, confirmName: 'G-Company', clearBilling: false, execute: true }),
    ).rejects.toThrow(/no active admin with a password/);
    expectSame(before, await snapshotAll());
  });

  it('a missing or unknown argument is refused before the database is used', async () => {
    expect(() => parseClearArgs(['--confirm-name', 'A-Company', '--execute'])).toThrow(/--company-id is missing/);
    expect(() => parseClearArgs(['--company-id', 'x', '--execute'])).toThrow(/--confirm-name is missing/);
    expect(() => parseClearArgs(['--company-id', 'x', '--confirm-name', 'y', '--force'])).toThrow(Refusal);
    expect(() => parseClearArgs(['--company-id', 'x', '--confirm-name', 'y', 'extra'])).toThrow(Refusal);
    expect(() => parseClearArgs(['--company-id', 'x', '--confirm-name', 'y', '--report'])).toThrow(Refusal);
    expect(parseClearArgs(['--company-id', 'x', '--confirm-name', 'y z'])).toEqual({
      companyId: 'x', confirmName: 'y z', clearBilling: false, execute: false, reportPath: undefined,
    });

    const before = await snapshotAll();
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    try {
      await expect(main(['--confirm-name', 'A-Company', '--execute'])).rejects.toThrow('exit 2');
    } finally {
      exit.mockRestore();
    }
    expect(printed()).toMatch(/Refused: --company-id is missing/);
    expectSame(before, await snapshotAll());
  });
});

describe('Q324 clear-company-data: output is counts only', () => {
  it('no seeded email, name or phone appears in stdout or the report file', async () => {
    const report = path.join(tmp, 'dry-run-report.txt');
    const res = await clearCompanyData(h.pool, optsA({ reportPath: report, clearBilling: true }));
    const file = fs.readFileSync(report, 'utf8');
    expect(file).toBe(res.lines.join('\n') + '\n');
    expect(file.trimEnd().split('\n').at(-1)).toBe('DRY RUN: rolled back');

    const pii = await seededPii();
    expect(pii).toContain('A-Company');
    expect(pii).toContain('parent-a@sbt.test');
    expect(pii).toContain('555-324-A01');
    const out = `${printed()}\n${file}`;
    for (const s of pii) expect(out.includes(s), `output contains seeded value "${s}"`).toBe(false);
    // The only id printed is the school's own.
    const ids = out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [];
    expect(new Set(ids)).toEqual(new Set([h.ids.companyA]));
  });

  it('a refusal prints no name either', async () => {
    await expect(clearCompanyData(h.pool, optsA({ confirmName: 'Wrong Name Q324' }))).rejects.toThrow(Refusal);
    await expect(clearCompanyData(h.pool, optsA({ confirmName: 'Wrong Name Q324' }))).rejects.not.toThrow(/Wrong Name|A-Company/);
  });
});

describe('Q324 clear-company-data: a failure mid-way rolls everything back', () => {
  it('an error after the students delete (with --execute) leaves every table unchanged', async () => {
    const before = await snapshotAll();
    const boom = Object.assign(new Error('forced'), { code: 'Q324_FORCED' });
    await expect(
      clearCompanyData(h.pool, optsA({ execute: true, clearBilling: true }), {
        afterStep: (table) => {
          if (table === 'students') throw boom;
        },
      }),
    ).rejects.toBe(boom);
    expectSame(before, await snapshotAll());
  });

  it('an error is logged by name and code only, never its message', () => {
    const err = Object.assign(new Error('parent-a@sbt.test violates a key'), { code: '23503' });
    expect(errorSummary(err)).toBe('Error (code 23503)');
    expect(errorSummary('text')).toBe('Error (code none)');
  });
});

describe('Q324 clear-company-data: a row of another school pointing at A blocks the run', () => {
  it('refuses (naming the table and column, not the row) and changes nothing', async () => {
    const [bad] = await h.db
      .insert(attendance)
      .values({ companyId: h.ids.companyB, studentId: h.ids.studentA, routeId: h.ids.routeB, date: new Date('2026-11-03T13:00:00Z') })
      .returning({ id: attendance.id });
    try {
      const before = await snapshotAll();
      await expect(clearCompanyData(h.pool, optsA({ execute: true }))).rejects.toThrow(
        /Rows outside this school point at its data: attendance\.student_id \(1\)/,
      );
      expectSame(before, await snapshotAll());
    } finally {
      await h.db.delete(attendance).where(eq(attendance.id, bad.id));
    }
  });
});

describe('Q324d clear-company-data: a no-company row tied to A AND to another school blocks the run', () => {
  it('(C) refuses (naming the table and a count, not the row) and changes nothing (red if the other-school ref check is dropped)', async () => {
    const [mixed] = await h.db
      .insert(attendance)
      .values({ companyId: null, studentId: h.ids.studentA, routeId: h.ids.routeB, date: new Date('2026-11-04T13:00:00Z') })
      .returning({ id: attendance.id });
    try {
      const before = await snapshotAll();
      // X-3: the row is reachable (the legacy row tied only to A is there too).
      expect(before.get('attendance')!.has(mixed.id)).toBe(true);
      expect(before.get('attendance')!.has(q.legacyAttendanceA)).toBe(true);
      const err = await clearCompanyData(h.pool, optsA({ execute: true })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Refusal);
      expect((err as Error).message).toBe(
        'Rows with no school point at this school AND at another school: attendance (1). Nothing was changed.',
      );
      expectSame(before, await snapshotAll());
      expect(printed()).not.toMatch(/A-Company|B-Company|sbt\.test/);
    } finally {
      await h.db.delete(attendance).where(eq(attendance.id, mixed.id));
    }
  });

  it('a no-company row tied only to A still goes (the legacy row is counted in the dry run)', async () => {
    const res = await clearCompanyData(h.pool, optsA());
    const before = await snapshotAll();
    expect(before.get('attendance')!.has(q.legacyAttendanceA)).toBe(true);
    // A's seeded attendance plus the legacy row: the legacy row is in the count.
    const { rows } = await h.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM attendance WHERE company_id = $1 OR id = $2',
      [h.ids.companyA, q.legacyAttendanceA],
    );
    expect(res.lines).toContain(`attendance: would delete ${rows[0].n}`);
  });
});

describe('Q324b clear-company-data: the report path is checked before the transaction', () => {
  const refusedWith = async (reportPath: string) => {
    const before = await snapshotAll();
    await expect(clearCompanyData(h.pool, optsA({ execute: true, reportPath }))).rejects.toThrow(/--report cannot be used/);
    expectSame(before, await snapshotAll());
  };

  it('a missing folder is refused and nothing changes (red if the path is not checked first)', async () => {
    const p = path.join(tmp, 'no-such-folder', 'report.txt');
    await refusedWith(p);
    expect(fs.existsSync(path.dirname(p))).toBe(false);
  });

  it('an existing file is refused, left as it was, and nothing changes', async () => {
    const p = path.join(tmp, 'existing.txt');
    fs.writeFileSync(p, 'keep me\n');
    await refusedWith(p);
    expect(fs.readFileSync(p, 'utf8')).toBe('keep me\n');
  });

  it('a symlink (to a file, or dangling) is refused and nothing changes', async () => {
    const target = path.join(tmp, 'link-target.txt');
    fs.writeFileSync(target, 'target\n');
    const link = path.join(tmp, 'link.txt');
    fs.symlinkSync(target, link);
    await refusedWith(link);
    expect(fs.readFileSync(target, 'utf8')).toBe('target\n');
    const dangling = path.join(tmp, 'dangling.txt');
    fs.symlinkSync(path.join(tmp, 'not-there.txt'), dangling);
    await refusedWith(dangling);
    expect(fs.existsSync(path.join(tmp, 'not-there.txt'))).toBe(false);
  });

  it('a refusal inside the transaction removes the empty report file it created', async () => {
    const p = path.join(tmp, 'refused-run.txt');
    await expect(clearCompanyData(h.pool, { companyId: q.companyF, confirmName: 'F-Company', clearBilling: false, execute: true, reportPath: p })).rejects.toThrow(Refusal);
    expect(fs.existsSync(p)).toBe(false);
  });

  it('if the final write still fails, the error says whether the run committed (never "rolled back" after a commit)', async () => {
    const p = path.join(tmp, 'removed-mid-run.txt');
    const err = await clearCompanyData(h.pool, optsA({ reportPath: p }), {
      afterStep: (table) => {
        if (table === 'users') fs.rmSync(p);
      },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReportWriteError);
    expect((err as ReportWriteError).committed).toBe(false);
    expect((err as Error).message).toMatch(/dry run: nothing was changed/);
    expect(printed()).toMatch(/report file could not be written \(Error \(code ENOENT\)\)/);

    const committed = reportFailureLine(true, Object.assign(new Error('x'), { code: 'EACCES' }));
    expect(committed).toMatch(/WERE COMMITTED/);
    expect(committed).not.toMatch(/rolled back/i);
  });
});
