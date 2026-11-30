// Q174: POST /api/link-codes checks maxUses (whole number 1-5, default 2) and
// expiresInDays (whole number 1-30, default 7) on the server, the same limits
// as the admin screen. Anything else is a 400 with the fixed message and no
// link code row. The role check and the tenant 404 are unchanged. Real HTTP +
// real Postgres. Each title names the clause whose removal turns it red; seeds
// are asserted first (X-1/X-2).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { companies, linkCodes, students } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const RANGE_MESSAGE = 'Max uses must be 1 to 5 and days 1 to 30.';
const DAY_MS = 24 * 60 * 60 * 1000;

let adminA: Agent;
let driverA: Agent;
const created: string[] = [];

const codesFor = (studentId: string) => h.db.select().from(linkCodes).where(eq(linkCodes.studentId, studentId));

beforeAll(async () => {
  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  driverA = await h.loginAs('driverA');
});

afterAll(async () => {
  if (created.length) await h.db.delete(linkCodes).where(inArray(linkCodes.id, created));
});

describe('Q174 seed', () => {
  it('studentA is in company A (parent portal on), studentB is in company B', async () => {
    const [a] = await h.db.select().from(students).where(eq(students.id, h.ids.studentA));
    const [b] = await h.db.select().from(students).where(eq(students.id, h.ids.studentB));
    expect(a.companyId).toBe(h.ids.companyA);
    expect(b.companyId).toBe(h.ids.companyB);
    const [coA] = await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA));
    expect(coA.parentPortalEnabled).toBe(true);
  });
});

describe('Q174 POST /api/link-codes refuses out-of-range limits', () => {
  const bad: Array<[string, Record<string, unknown>, string]> = [
    ['maxUses 0', { maxUses: 0, expiresInDays: 7 }, 'min(1)'],
    ['maxUses 6', { maxUses: 6, expiresInDays: 7 }, 'max(5)'],
    ['maxUses 9999', { maxUses: 9999, expiresInDays: 7 }, 'the Zod parse'],
    ['maxUses 1.5', { maxUses: 1.5, expiresInDays: 7 }, 'the whole-number rule'],
    ['maxUses "abc"', { maxUses: 'abc', expiresInDays: 7 }, 'the Zod parse'],
    ['expiresInDays 0', { maxUses: 2, expiresInDays: 0 }, 'min(1)'],
    ['expiresInDays 31', { maxUses: 2, expiresInDays: 31 }, 'max(30)'],
    ['expiresInDays 2.5', { maxUses: 2, expiresInDays: 2.5 }, 'the whole-number rule'],
    ['expiresInDays "7days"', { maxUses: 2, expiresInDays: '7days' }, 'the Zod parse'],
  ];
  for (const [label, limits, clause] of bad) {
    it(`${label} → 400 "${RANGE_MESSAGE}", no row for studentA (red if ${clause} is dropped from linkCodeLimitsSchema)`, async () => {
      const before = (await codesFor(h.ids.studentA)).length;
      const res = await adminA.post('/api/link-codes').send({ studentId: h.ids.studentA, ...limits });
      if (res.status === 200 && res.body?.id) created.push(res.body.id);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: RANGE_MESSAGE });
      expect(await codesFor(h.ids.studentA)).toHaveLength(before);
    });
  }
});

describe('Q174 POST /api/link-codes accepts the edges and the defaults', () => {
  const ok: Array<[string, Record<string, unknown>, number, number]> = [
    ['(1 use, 1 day)', { maxUses: 1, expiresInDays: 1 }, 1, 1],
    ['(5 uses, 30 days)', { maxUses: 5, expiresInDays: 30 }, 5, 30],
    ['both missing → 2 uses, about 7 days', {}, 2, 7],
  ];
  for (const [label, limits, uses, days] of ok) {
    it(`${label} → 200, the row stores them (red if the range is narrowed or the defaults change)`, async () => {
      const t0 = Date.now();
      const res = await adminA.post('/api/link-codes').send({ studentId: h.ids.studentA, ...limits });
      expect(res.status).toBe(200);
      created.push(res.body.id);
      const [row] = await h.db.select().from(linkCodes).where(eq(linkCodes.id, res.body.id));
      expect(row).toMatchObject({ studentId: h.ids.studentA, companyId: h.ids.companyA, maxUses: uses });
      const delta = row.expiresAt.getTime() - t0;
      // About N days: allow a little either way for clock and DST.
      expect(delta).toBeGreaterThan(days * DAY_MS - 2 * 60 * 60 * 1000);
      expect(delta).toBeLessThan(days * DAY_MS + 2 * 60 * 60 * 1000);
    });
  }
});

describe('Q174 the other guards are unchanged', () => {
  it('adminA, company-B studentB, valid range (2, 7) → 404 "Student not found", no row for studentB (red if the isOutsideCallerTenant(user, student.companyId) 404 is removed from POST /api/link-codes)', async () => {
    const before = await codesFor(h.ids.studentB);
    const res = await adminA.post('/api/link-codes').send({ studentId: h.ids.studentB, maxUses: 2, expiresInDays: 7 });
    if (res.status === 200 && res.body?.id) created.push(res.body.id);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Student not found' });
    expect(await codesFor(h.ids.studentB)).toHaveLength(before.length);
  });

  it('a driver (non-admin) with a valid range → 403 "Unauthorized - admin required", no row (red if the isAdminRole check is removed)', async () => {
    const before = (await codesFor(h.ids.studentA)).length;
    const res = await driverA.post('/api/link-codes').send({ studentId: h.ids.studentA, maxUses: 2, expiresInDays: 7 });
    if (res.status === 200 && res.body?.id) created.push(res.body.id);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: 'Unauthorized - admin required' });
    expect(await codesFor(h.ids.studentA)).toHaveLength(before);
  });

  it('a driver with an out-of-range limit still gets the role 403, not the range 400 (red if the range check moves before the role check)', async () => {
    const res = await driverA.post('/api/link-codes').send({ studentId: h.ids.studentA, maxUses: 9999 });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: 'Unauthorized - admin required' });
  });
});
