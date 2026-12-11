// Q324: scripts/clear-company-data.ts --execute on school A (without
// --clear-billing). A's data goes; the companies row, A's admin (who can still
// log in) and A's config rows stay; every other row is unchanged.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { clearCompanyData, KEPT_CONFIG_TABLES, type ClearResult } from '../../scripts/clear-company-data';
import { useIntegrationHarness } from './harness';
import { EMAILS } from './seed';
import { seedQ324, snapshotAll, schemaTables, seededPii, BILLING, type Q324Ids, type Snapshot } from './q324-seed';

// Q324b: no --clear-billing in this file, so the billing client must never be used.
const stripeFake = vi.hoisted(() => ({ retrieve: vi.fn(async () => { throw new Error('unexpected billing lookup'); }) }));
vi.mock('../../server/stripeClient', () => ({
  getUncachableStripeClient: vi.fn(async () => ({ subscriptions: { retrieve: stripeFake.retrieve } })),
  getStripePublishableKey: vi.fn(async () => 'pk_test_fake_q324'),
  getStripeSecretKey: vi.fn(async () => 'sk_test_fake_q324'),
}));

const h = useIntegrationHarness();
let q: Q324Ids;
let before: Snapshot;
let after: Snapshot;
let res: ClearResult;
let tmp: string;
let report: string;
let pii: string[];

/** Rows (parsed) of one table in a snapshot. */
const rowsOf = (snap: Snapshot, table: string) =>
  Array.from(snap.get(table)!.values()).map((j) => JSON.parse(j) as Record<string, unknown>);

beforeAll(async () => {
  q = await seedQ324(h.ids);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'q324-'));
  report = path.join(tmp, 'execute-report.txt');
  pii = await seededPii();
  before = await snapshotAll();
  res = await clearCompanyData(
    h.pool,
    { companyId: h.ids.companyA, confirmName: 'A-Company', clearBilling: false, execute: true, reportPath: report },
    { log: () => {} },
  );
  after = await snapshotAll();
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('Q324 clear-company-data --execute on A', () => {
  it('commits and ends "EXECUTED: committed"', () => {
    expect(res.committed).toBe(true);
    expect(res.lines.at(-1)).toBe('EXECUTED: committed');
    expect(res.lines).toContain('students: deleted 1');
    expect(res.lines).toContain('users: deleted 6');
    expect(res.lines).toContain('admin users kept: 1');
    expect(res.lines).toContain('kept admins able to log in: 1');
    expect(res.lines).toContain('deleted driver_admins: 1');
    expect(stripeFake.retrieve).not.toHaveBeenCalled();
    expect(res.lines).toContain('billing cleared: no');
  });

  it('no row is added and every surviving row is unchanged (red if one delete loses its company filter)', () => {
    for (const [table, rows] of Array.from(after)) {
      const old = before.get(table)!;
      for (const [key, json] of Array.from(rows)) {
        expect(old.get(key), `${table}: row added or changed`).toBe(json);
      }
    }
  });

  it("every row of B (and of C, D, A2, E) in a company table is still there", () => {
    const others = new Set([h.ids.companyB, h.ids.companyC, h.ids.companyD, h.ids.companyA2, q.companyE]);
    for (const [table, cols] of Array.from(schemaTables())) {
      if (!cols.includes('company_id')) continue;
      for (const row of rowsOf(before, table)) {
        if (!others.has(row.company_id as string)) continue;
        expect(after.get(table)!.has(String(row.id)), `${table}: a row of another school was deleted`).toBe(true);
      }
    }
    // B's own seeded rows, table by table (X-3: they existed).
    for (const [table, ids] of Object.entries(q.bRows)) {
      for (const id of ids) {
        expect(before.get(table)!.has(id), `${table} B row seeded`).toBe(true);
        expect(after.get(table)!.has(id), `${table}: B row deleted`).toBe(true);
      }
    }
  });

  it("B's rows in tables without a company column are still there", () => {
    const bStudents = [h.ids.studentB];
    const bRoutes = [h.ids.routeB];
    const keepRow = (table: string, pred: (r: Record<string, unknown>) => boolean) => {
      const wanted = rowsOf(before, table).filter(pred);
      expect(wanted.length, `${table}: B rows seeded`).toBeGreaterThan(0);
      for (const r of wanted) expect(after.get(table)!.has(String(r.id ?? r.sid)), `${table}: B row deleted`).toBe(true);
    };
    keepRow('parent_child_links', (r) => bStudents.includes(r.student_id as string));
    keepRow('emergency_contacts', (r) => bStudents.includes(r.student_id as string));
    keepRow('route_stops', (r) => bRoutes.includes(r.route_id as string));
    keepRow('route_schools', (r) => bRoutes.includes(r.route_id as string));
    keepRow('notification_reads', (r) => r.notification_id === h.ids.noticeB);
    keepRow('password_credentials', (r) => r.user_id === h.ids.parentB || r.user_id === h.ids.master);
    keepRow('device_tokens', (r) => r.user_id === h.ids.driverB);
    keepRow('sessions', (r) => String(r.sid).startsWith('q324-B-'));
  });

  it('the master admin is unchanged', () => {
    expect(after.get('users')!.get(h.ids.master)).toBe(before.get('users')!.get(h.ids.master));
  });

  it('the shared no-company parent still exists and keeps the B link; the A link is gone (red if the shared parent is deleted)', () => {
    expect(after.get('users')!.get(q.sharedParent)).toBe(before.get('users')!.get(q.sharedParent));
    const links = rowsOf(after, 'parent_child_links').filter((r) => r.parent_id === q.sharedParent);
    expect(links.map((r) => r.student_id)).toEqual([h.ids.studentB]);
    expect(res.lines).toContain('no-company parents kept (linked to another school too; only their links here removed): 1');
  });

  it('the no-company parent linked only to A is deleted with its login, token and session', () => {
    expect(before.get('users')!.has(q.onlyAParent)).toBe(true);
    expect(after.get('users')!.has(q.onlyAParent)).toBe(false);
    expect(rowsOf(after, 'password_credentials').some((r) => r.user_id === q.onlyAParent)).toBe(false);
    expect(rowsOf(after, 'device_tokens').some((r) => r.user_id === q.onlyAParent)).toBe(false);
    expect(after.get('sessions')!.has('q324-only-a')).toBe(false);
  });

  it("A's no-company legacy rows are gone (old attendance, old shift report)", () => {
    expect(after.get('attendance')!.has(q.legacyAttendanceA)).toBe(false);
    expect(after.get('driver_shift_reports')!.has(h.ids.shiftA)).toBe(false);
    expect(after.get('driver_shift_reports')!.has(h.ids.shiftB)).toBe(true);
  });

  it('completeness: every schema table with a company column has 0 rows of A, except the kept ones (red if a table is skipped)', () => {
    const tables = Array.from(schemaTables()).filter(([, cols]) => cols.includes('company_id'));
    expect(tables.length).toBeGreaterThanOrEqual(25);
    for (const [table] of tables) {
      const aBefore = rowsOf(before, table).filter((r) => r.company_id === h.ids.companyA);
      const aAfter = rowsOf(after, table).filter((r) => r.company_id === h.ids.companyA);
      if ((KEPT_CONFIG_TABLES as readonly string[]).includes(table)) {
        expect(aBefore.length, `${table}: A config seeded`).toBeGreaterThan(0);
        expect(aAfter.length, `${table}: A config kept`).toBe(aBefore.length);
      } else if (table === 'users') {
        expect(aAfter.map((r) => r.role)).toEqual(['admin']);
      } else {
        expect(aAfter.length, `${table}: A rows left`).toBe(0);
      }
    }
    // A's rows in tables without a company column are gone too.
    for (const table of ['parent_child_links', 'emergency_contacts', 'route_stops', 'route_schools', 'notification_reads']) {
      const aRows = rowsOf(after, table).filter(
        (r) => r.student_id === h.ids.studentA || r.route_id === h.ids.routeA || r.notification_id === h.ids.noticeA,
      );
      expect(aRows.length, `${table}: A rows left`).toBe(0);
    }
  });

  it("the companies row stays with its billing unchanged (no --clear-billing); A's admin keeps password, token and session", () => {
    expect(after.get('companies')!.get(h.ids.companyA)).toBe(before.get('companies')!.get(h.ids.companyA));
    const a = rowsOf(after, 'companies').find((r) => r.id === h.ids.companyA)!;
    expect(a.stripe_customer_id).toBe(BILLING.A.stripeCustomerId);
    expect(a.billing_status).toBe('active');
    expect(rowsOf(after, 'password_credentials').some((r) => r.user_id === h.ids.adminA)).toBe(true);
    expect(rowsOf(after, 'device_tokens').some((r) => r.user_id === h.ids.adminA)).toBe(true);
    expect(after.get('sessions')!.has('q324-A-admin')).toBe(true);
    expect(after.get('sessions')!.has('q324-A-parent')).toBe(false);
  });

  it("A's admin can still log in; A's driver cannot", async () => {
    await h.loginAs('adminA');
    const res2 = await h.loginAttempt(EMAILS.driverA);
    expect(res2.status).toBe(401);
  });

  it('no seeded email, name or phone appears in the report file', () => {
    const file = fs.readFileSync(report, 'utf8');
    expect(file).toBe(res.lines.join('\n') + '\n');
    expect(pii.length).toBeGreaterThan(20);
    for (const s of pii) expect(file.includes(s), `report contains seeded value "${s}"`).toBe(false);
  });
});
