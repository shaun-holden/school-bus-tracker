// Q229 + Q230: link-code hardening. Redeem (POST /api/link-child) refuses a
// code that isn't a non-empty string of at most 32 characters with a 400 and
// no lookup or write. Generate and regenerate share one limiter, 30 requests
// per 15 minutes per signed-in user. POST /api/link-codes caps studentId at
// 64 characters and refuses null / missing. End to end, a master's code
// carries the student's school and links a parent with no school to it.
// Real HTTP + real Postgres. Each title names the clause whose removal turns
// it red; seeds are asserted first (X-1/X-2).
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { linkCodes, parentChildLinks, students, users } from '@shared/schema';
import { linkCodeLimiter } from '../../server/routes';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const LIMIT_MESSAGE = 'Too many link codes, please try again in 15 minutes';
const NEW_PARENT_EMAIL = 'q230-parent-null@sbt.test';

let adminA: Agent;
let driverAdminA: Agent;
let master: Agent;
let parentA: Agent;
let newParent: Agent;
let newParentId: string;
const created: string[] = [];

const codesBy = async (creatorId: string) =>
  (await h.db.select({ id: linkCodes.id }).from(linkCodes).where(eq(linkCodes.createdById, creatorId))).length;
const linksOf = (parentId: string) =>
  h.db.select().from(parentChildLinks).where(eq(parentChildLinks.parentId, parentId));
const track = (res: { status: number; body: any }) => {
  if (res.status === 200 && res.body?.id) created.push(res.body.id);
};
const resetLimiter = async (...userIds: string[]) => {
  for (const id of userIds) await linkCodeLimiter.resetKey(`user:${id}`);
};

beforeAll(async () => {
  newParentId = await insertUser(
    { email: NEW_PARENT_EMAIL, firstName: 'Q230-NoSchool', lastName: 'Seed', role: 'parent', companyId: null },
    { password: true },
  );
  // 5 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  driverAdminA = await h.loginAs('driverAdminA');
  master = await h.loginAs('master');
  parentA = await h.loginAs('parentA');
  const agent = h.anon();
  expect((await h.loginAttempt(NEW_PARENT_EMAIL, SEED_PASSWORD, agent)).status).toBe(200);
  newParent = agent;
  await resetLimiter(h.ids.adminA, h.ids.driverAdminA, h.ids.master);
});

afterAll(async () => {
  // Rows that point at the new parent and at the created codes go first.
  await h.db.delete(parentChildLinks).where(eq(parentChildLinks.parentId, newParentId));
  if (created.length) await h.db.delete(linkCodes).where(inArray(linkCodes.id, created));
  await h.db.delete(users).where(eq(users.id, newParentId));
  await resetLimiter(h.ids.adminA, h.ids.driverAdminA, h.ids.master);
});

describe('Q229/Q230 seed', () => {
  it('studentA is in company A; driverAdminA is a company-A driver_admin; the new parent has no company and no links', async () => {
    const [s] = await h.db.select().from(students).where(eq(students.id, h.ids.studentA));
    expect(s.companyId).toBe(h.ids.companyA);
    const [da] = await h.db.select().from(users).where(eq(users.id, h.ids.driverAdminA));
    expect(da).toMatchObject({ role: 'driver_admin', companyId: h.ids.companyA });
    const [np] = await h.db.select().from(users).where(eq(users.id, newParentId));
    expect(np).toMatchObject({ role: 'parent', companyId: null });
    expect(await linksOf(newParentId)).toHaveLength(0);
  });
});

describe('Q229 redeem refuses a code that is not a short non-empty string', () => {
  const bad: Array<[string, unknown]> = [
    ['123 (a number)', 123],
    ['{} (an object)', {}],
    ['["x"] (an array)', ['x']],
    ['"" (empty)', ''],
    ['"   " (spaces only)', '   '],
    ['a 33-character string', 'T'.repeat(33)],
  ];
  for (const [label, code] of bad) {
    it(`code ${label} → 400 "Link code is required", no link row (red if the typeof code / 32-character check on /api/link-child is dropped)`, async () => {
      const before = (await linksOf(h.ids.parentA)).length;
      const res = await parentA.post('/api/link-child').send({ code });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: 'Link code is required' });
      expect(await linksOf(h.ids.parentA)).toHaveLength(before);
    });
  }
});

describe('Q230 studentId on POST /api/link-codes', () => {
  const bad: Array<[string, Record<string, unknown>]> = [
    ['65 characters', { studentId: 'a'.repeat(65) }],
    ['null', { studentId: null }],
    ['missing', {}],
  ];
  for (const [label, body] of bad) {
    it(`studentId ${label} → 400 "Student ID is required", no row (red if the studentId string / 64-character check is dropped)`, async () => {
      const before = await codesBy(h.ids.adminA);
      const res = await adminA.post('/api/link-codes').send({ ...body, maxUses: 2, expiresInDays: 7 });
      track(res);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: 'Student ID is required' });
      expect(await codesBy(h.ids.adminA)).toBe(before);
    });
  }
});

describe("Q230 end to end: a master's code links a parent with no school", () => {
  it("a non-impersonating master makes a code for studentA (row companyId = company A), the new parent redeems it → linked, parent's company = company A (red if generateLinkCode is passed user.companyId instead of student.companyId)", async () => {
    const me = await master.get('/api/auth/user');
    expect(me.body._masterAdminImpersonating).not.toBe(true);
    const gen = await master.post('/api/link-codes').send({ studentId: h.ids.studentA, maxUses: 2, expiresInDays: 7 });
    track(gen);
    expect(gen.status).toBe(200);
    const [row] = await h.db.select().from(linkCodes).where(eq(linkCodes.id, gen.body.id));
    expect(row).toMatchObject({ studentId: h.ids.studentA, companyId: h.ids.companyA });

    const res = await newParent.post('/api/link-child').send({ code: ` ${gen.body.code.toLowerCase()} ` });
    expect(res.status).toBe(200);
    const links = await h.db.select().from(parentChildLinks)
      .where(and(eq(parentChildLinks.parentId, newParentId), eq(parentChildLinks.studentId, h.ids.studentA)));
    expect(links).toHaveLength(1);
    const [np] = await h.db.select().from(users).where(eq(users.id, newParentId));
    expect(np.companyId).toBe(h.ids.companyA);
  });
});

describe('Q230 one limiter for generating codes: 30 per 15 minutes per user', () => {
  beforeEach(async () => {
    await resetLimiter(h.ids.adminA, h.ids.driverAdminA);
  });

  it('adminA: 30 generations OK, the 31st → 429 with the fixed message and no row (red if linkCodeLimiter is removed from POST /api/link-codes)', async () => {
    for (let i = 0; i < 30; i++) {
      const res = await adminA.post('/api/link-codes').send({ studentId: h.ids.studentA, maxUses: 2, expiresInDays: 7 });
      track(res);
      expect(res.status, `request ${i + 1}`).toBe(200);
    }
    const before = await codesBy(h.ids.adminA);
    const res = await adminA.post('/api/link-codes').send({ studentId: h.ids.studentA, maxUses: 2, expiresInDays: 7 });
    track(res);
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ message: LIMIT_MESSAGE });
    expect(res.headers['ratelimit-limit']).toBe('30');
    expect(await codesBy(h.ids.adminA)).toBe(before);
  });

  it("a second company-A admin isn't blocked by adminA's count (red if the limiter is keyed by IP instead of the user id)", async () => {
    for (let i = 0; i < 30; i++) {
      const res = await adminA.post('/api/link-codes').send({ studentId: h.ids.studentA, maxUses: 2, expiresInDays: 7 });
      track(res);
      expect(res.status, `request ${i + 1}`).toBe(200);
    }
    const blocked = await adminA.post('/api/link-codes').send({ studentId: h.ids.studentA, maxUses: 2, expiresInDays: 7 });
    track(blocked);
    expect(blocked.status).toBe(429);
    const res = await driverAdminA.post('/api/link-codes').send({ studentId: h.ids.studentA, maxUses: 2, expiresInDays: 7 });
    track(res);
    expect(res.status).toBe(200);
  });

  it('regenerate shares the count: 15 generations + 15 regenerations OK, then both answer 429 (red if linkCodeLimiter is removed from regenerate-code)', async () => {
    for (let i = 0; i < 15; i++) {
      const res = await driverAdminA.post('/api/link-codes').send({ studentId: h.ids.studentA, maxUses: 2, expiresInDays: 7 });
      track(res);
      expect(res.status, `generate ${i + 1}`).toBe(200);
    }
    for (let i = 0; i < 15; i++) {
      const res = await driverAdminA.post(`/api/students/${h.ids.studentA}/regenerate-code`).send({});
      track(res);
      expect(res.status, `regenerate ${i + 1}`).toBe(200);
    }
    const regen = await driverAdminA.post(`/api/students/${h.ids.studentA}/regenerate-code`).send({});
    track(regen);
    expect(regen.status).toBe(429);
    expect(regen.body).toEqual({ message: LIMIT_MESSAGE });
    const gen = await driverAdminA.post('/api/link-codes').send({ studentId: h.ids.studentA, maxUses: 2, expiresInDays: 7 });
    track(gen);
    expect(gen.status).toBe(429);
  });
});
