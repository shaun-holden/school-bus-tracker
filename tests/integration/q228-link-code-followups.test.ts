// Q228: POST /api/link-codes follow-ups. Pins the check order (the range 400
// answers before the student lookup and the tenant 404), refuses a studentId
// that isn't a non-empty string, answers 401 with no session, and writes the
// code with the STUDENT's school (a non-impersonating master used to write
// none). Real HTTP + real Postgres. Each title names the clause whose removal
// or move turns it red; seeds are asserted first (X-1/X-2).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { linkCodes, students, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const RANGE_MESSAGE = 'Max uses must be 1 to 5 and days 1 to 30.';

let adminA: Agent;
let master: Agent;
const created: string[] = [];

const codesFor = (studentId: string) => h.db.select().from(linkCodes).where(eq(linkCodes.studentId, studentId));
// Q230: counts are scoped to the creator (or the student), never the whole
// table, so another test's rows can't change them.
const codesBy = async (creatorId: string) =>
  (await h.db.select({ id: linkCodes.id }).from(linkCodes).where(eq(linkCodes.createdById, creatorId))).length;

beforeAll(async () => {
  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  master = await h.loginAs('master');
});

afterAll(async () => {
  if (created.length) await h.db.delete(linkCodes).where(inArray(linkCodes.id, created));
});

const track = (res: { status: number; body: any }) => {
  if (res.status === 200 && res.body?.id) created.push(res.body.id);
};

describe('Q228 seed', () => {
  it('studentA is in company A, studentB in company B; the master has no company', async () => {
    const [a] = await h.db.select().from(students).where(eq(students.id, h.ids.studentA));
    const [b] = await h.db.select().from(students).where(eq(students.id, h.ids.studentB));
    expect(a.companyId).toBe(h.ids.companyA);
    expect(b.companyId).toBe(h.ids.companyB);
    const [m] = await h.db.select().from(users).where(eq(users.id, h.ids.master));
    expect(m).toMatchObject({ role: 'master_admin', companyId: null });
  });
});

describe('Q228 check order', () => {
  it('adminA, company-B studentB, maxUses 9999 → 400 range message, no row for studentB (red if the range check moves after the student lookup / isOutsideCallerTenant 404)', async () => {
    const before = (await codesFor(h.ids.studentB)).length;
    const res = await adminA.post('/api/link-codes').send({ studentId: h.ids.studentB, maxUses: 9999, expiresInDays: 7 });
    track(res);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: RANGE_MESSAGE });
    expect(await codesFor(h.ids.studentB)).toHaveLength(before);
  });
});

describe('Q228 studentId must be a non-empty string', () => {
  const bad: Array<[string, unknown]> = [
    ['123 (a number)', 123],
    ['{} (an object)', {}],
    ['["x"] (an array)', ['x']],
    ['"" (empty)', ''],
  ];
  for (const [label, studentId] of bad) {
    it(`studentId ${label} → 400 "Student ID is required", no row (red if the typeof studentId !== 'string' check goes back to truthy only)`, async () => {
      const before = await codesBy(h.ids.adminA);
      const res = await adminA.post('/api/link-codes').send({ studentId, maxUses: 2, expiresInDays: 7 });
      track(res);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: 'Student ID is required' });
      expect(await codesBy(h.ids.adminA)).toBe(before);
    });
  }
});

describe('Q228 signed out (X-4)', () => {
  it('no session → 401, no row (red if isAuthenticated is dropped from POST /api/link-codes)', async () => {
    const before = (await codesFor(h.ids.studentA)).length;
    const res = await h.anon().post('/api/link-codes').send({ studentId: h.ids.studentA, maxUses: 2, expiresInDays: 7 });
    track(res);
    expect(res.status).toBe(401);
    expect(await codesFor(h.ids.studentA)).toHaveLength(before);
  });
});

describe("Q228 the code carries the student's school", () => {
  it("a non-impersonating master makes a code for studentA → 200, row companyId = company A (red if the code is written with user.companyId || undefined again)", async () => {
    const me = await master.get('/api/auth/user');
    expect(me.body._masterAdminImpersonating).not.toBe(true);
    const res = await master.post('/api/link-codes').send({ studentId: h.ids.studentA, maxUses: 2, expiresInDays: 7 });
    track(res);
    expect(res.status).toBe(200);
    const [row] = await h.db.select().from(linkCodes).where(eq(linkCodes.id, res.body.id));
    expect(row).toMatchObject({ studentId: h.ids.studentA, companyId: h.ids.companyA, createdById: h.ids.master });
  });

  it('adminA makes a code for studentA → 200, row companyId = company A, as before (pins the school-admin case)', async () => {
    const res = await adminA.post('/api/link-codes').send({ studentId: h.ids.studentA, maxUses: 2, expiresInDays: 7 });
    track(res);
    expect(res.status).toBe(200);
    const [row] = await h.db.select().from(linkCodes).where(eq(linkCodes.id, res.body.id));
    expect(row).toMatchObject({ studentId: h.ids.studentA, companyId: h.ids.companyA, createdById: h.ids.adminA });
  });
});
