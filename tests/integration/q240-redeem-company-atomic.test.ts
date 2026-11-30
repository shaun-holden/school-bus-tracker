// Q240: a parent's company is set inside the redeem transaction, once, with
// a condition (company_id IS NULL OR = the code's company). A parent with no
// company who redeems codes from two companies at once ends up linked in ONE
// company only: the loser's claimed use, link and company write all roll
// back, and it answers 400 "Invalid or expired code". Real HTTP + real
// Postgres. Each title names the clause whose removal turns it red; seeds are
// asserted first (X-1/X-2).
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { ipKeyGenerator } from 'express-rate-limit';
import { eq, inArray } from 'drizzle-orm';
import { companies, linkCodes, parentChildLinks, students, users } from '@shared/schema';
import { linkRedeemIpLimiter, linkRedeemUserLimiter } from '../../server/routes';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const URL = '/api/link-child';
const INVALID = { message: 'Invalid or expired code' };
const ALREADY = 'You are already linked to this child';
const IP_KEYS = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].map((ip) => ipKeyGenerator(ip));
// HTTP race rounds: one fresh parent (one login) each. With parentA and the
// single no-company parent that makes 7 of the 8 logins a file may use.
const HTTP_RACE_ROUNDS = 5;
// Storage-level race rounds: fresh parents, no login needed.
const STORAGE_RACE_ROUNDS = 20;

let parentA: Agent;
let raceParents: Array<{ id: string; agent: Agent }> = [];
let soloParent: { id: string; agent: Agent };
let userIds: string[] = [];

let seq = 0;
async function newStudent(companyId: string): Promise<string> {
  seq += 1;
  const [s] = await h.db.insert(students)
    .values({ companyId, firstName: `Q240-Kid-${seq}`, lastName: 'Seed', parentId: h.ids.adminA })
    .returning({ id: students.id });
  return s.id;
}
async function insertCode(code: string, studentId: string, companyId: string) {
  const [row] = await h.db.insert(linkCodes)
    .values({
      code, studentId, companyId, createdById: h.ids.adminA,
      status: 'active', maxUses: 2, usesCount: 0, expiresAt: new Date('2099-01-01T00:00:00Z'),
    })
    .returning({ id: linkCodes.id });
  return row.id;
}
async function newNoCompanyParent(tag: string, password: boolean): Promise<string> {
  return insertUser(
    { email: `q240-${tag}@sbt.test`, firstName: `Q240-${tag}`, lastName: 'Seed', role: 'parent', companyId: null },
    { password },
  );
}
const codeRow = async (id: string) => (await h.db.select().from(linkCodes).where(eq(linkCodes.id, id)))[0];
const companyOf = async (userId: string) =>
  (await h.db.select({ companyId: users.companyId }).from(users).where(eq(users.id, userId)))[0].companyId;
const linksOfParent = (parentId: string) =>
  h.db.select().from(parentChildLinks).where(eq(parentChildLinks.parentId, parentId));
const linksForStudent = (studentId: string) =>
  h.db.select().from(parentChildLinks).where(eq(parentChildLinks.studentId, studentId));
async function companyOfStudent(studentId: string) {
  return (await h.db.select({ companyId: students.companyId }).from(students).where(eq(students.id, studentId)))[0].companyId;
}

async function resetLimiters() {
  for (const id of userIds) await linkRedeemUserLimiter.resetKey(`user:${id}`);
  for (const key of IP_KEYS) await linkRedeemIpLimiter.resetKey(key);
}

beforeAll(async () => {
  parentA = await h.loginAs('parentA');
  for (let i = 0; i < HTTP_RACE_ROUNDS; i++) {
    const id = await newNoCompanyParent(`race-${i}`, true);
    const agent = h.anon();
    expect((await h.loginAttempt(`q240-race-${i}@sbt.test`, SEED_PASSWORD, agent)).status).toBe(200);
    raceParents.push({ id, agent });
  }
  const soloId = await newNoCompanyParent('solo', true);
  const soloAgent = h.anon();
  expect((await h.loginAttempt('q240-solo@sbt.test', SEED_PASSWORD, soloAgent)).status).toBe(200);
  soloParent = { id: soloId, agent: soloAgent };
  userIds = [h.ids.parentA, soloId, ...raceParents.map((p) => p.id)];
});

beforeEach(resetLimiters);
afterAll(resetLimiters);
afterEach(() => vi.restoreAllMocks());

describe('Q240 seed', () => {
  it('race and solo parents are parents with NULL companyId and no links; parentA is company A; parentB is company B; both companies have the portal on', async () => {
    for (const id of [soloParent.id, ...raceParents.map((p) => p.id)]) {
      const [u] = await h.db.select().from(users).where(eq(users.id, id));
      expect(u).toMatchObject({ role: 'parent', companyId: null });
      expect(await linksOfParent(id)).toHaveLength(0);
    }
    expect(await companyOf(h.ids.parentA)).toBe(h.ids.companyA);
    expect(await companyOf(h.ids.parentB)).toBe(h.ids.companyB);
    for (const id of [h.ids.companyA, h.ids.companyB]) {
      const [c] = await h.db.select().from(companies).where(eq(companies.id, id));
      expect(c.parentPortalEnabled).toBe(true);
    }
  });
});

describe('Q240 the two-company race', () => {
  it(`HTTP: a no-company parent redeems a company-A and a company-B code at once (${HTTP_RACE_ROUNDS} rounds, a fresh parent each) → one 200, one 400 "Invalid or expired code", one link, companyId = that link's company, the losing code's usesCount unchanged (red if the users update drops "company_id IS NULL OR company_id = code company", or runs after the transaction)`, async () => {
    for (let round = 0; round < HTTP_RACE_ROUNDS; round++) {
      const p = raceParents[round];
      const kidA = await newStudent(h.ids.companyA);
      const kidB = await newStudent(h.ids.companyB);
      const codeA = `Q240-RACE-A-${round}`;
      const codeB = `Q240-RACE-B-${round}`;
      const idA = await insertCode(codeA, kidA, h.ids.companyA);
      const idB = await insertCode(codeB, kidB, h.ids.companyB);
      const [rA, rB] = await Promise.all([
        p.agent.post(URL).send({ code: codeA }),
        p.agent.post(URL).send({ code: codeB }),
      ]);
      const msg = `round ${round + 1}`;
      expect([rA.status, rB.status].sort(), msg).toEqual([200, 400]);
      const loser = rA.status === 400 ? rA : rB;
      expect(loser.body, msg).toEqual(INVALID);

      const links = await linksOfParent(p.id);
      expect(links, msg).toHaveLength(1);
      const winnerKid = links[0].studentId;
      expect(await companyOf(p.id), msg).toBe(await companyOfStudent(winnerKid));

      const [winId, loseId] = rA.status === 200 ? [idA, idB] : [idB, idA];
      expect((await codeRow(winId)).usesCount, msg).toBe(1);
      expect((await codeRow(loseId)).usesCount, msg).toBe(0);
    }
  });

  it(`storage: a no-company parent's two useLinkCode calls with codes from A and B at once (${STORAGE_RACE_ROUNDS} rounds) → exactly one success, one link, companyId = that link's company, the loser's usesCount 0 (red if the condition is dropped or the update moves out of the transaction)`, async () => {
    for (let round = 0; round < STORAGE_RACE_ROUNDS; round++) {
      const parentId = await newNoCompanyParent(`srace-${round}`, false);
      const kidA = await newStudent(h.ids.companyA);
      const kidB = await newStudent(h.ids.companyB);
      const idA = await insertCode(`Q240-SRACE-A-${round}`, kidA, h.ids.companyA);
      const idB = await insertCode(`Q240-SRACE-B-${round}`, kidB, h.ids.companyB);
      const [ra, rb] = await Promise.all([
        storage.useLinkCode(`Q240-SRACE-A-${round}`, parentId, h.ids.companyA),
        storage.useLinkCode(`Q240-SRACE-B-${round}`, parentId, h.ids.companyB),
      ]);
      const msg = `round ${round + 1}`;
      expect([ra.success, rb.success].filter(Boolean), msg).toHaveLength(1);
      const loser = ra.success ? rb : ra;
      expect(loser.alreadyLinked, msg).toBeUndefined();
      const links = await linksOfParent(parentId);
      expect(links, msg).toHaveLength(1);
      expect(await companyOf(parentId), msg).toBe(await companyOfStudent(links[0].studentId));
      const usesBy = (await h.db.select().from(linkCodes).where(inArray(linkCodes.id, [idA, idB])))
        .map((c) => c.usesCount).sort();
      expect(usesBy, msg).toEqual([0, 1]);
    }
  });
});

describe('Q240 the company is set once, in the transaction', () => {
  it('HTTP: a no-company parent redeems a company-A code → 200, the link is written and companyId = A (red if the in-transaction users update is removed)', async () => {
    const kid = await newStudent(h.ids.companyA);
    const id = await insertCode('Q240-SOLO-A', kid, h.ids.companyA);
    const res = await soloParent.agent.post(URL).send({ code: 'Q240-SOLO-A' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, message: 'Successfully linked to child' });
    expect(await linksForStudent(kid)).toHaveLength(1);
    expect(await companyOf(soloParent.id)).toBe(h.ids.companyA);
    expect((await codeRow(id)).usesCount).toBe(1);
  });

  it('HTTP: a company-A parent redeems a second company-A code for another child → 200, and companyId stays A (red if the condition refuses company_id = code company)', async () => {
    const kid1 = await newStudent(h.ids.companyA);
    const kid2 = await newStudent(h.ids.companyA);
    await insertCode('Q240-SAME-A-1', kid1, h.ids.companyA);
    await insertCode('Q240-SAME-A-2', kid2, h.ids.companyA);
    expect((await parentA.post(URL).send({ code: 'Q240-SAME-A-1' })).status).toBe(200);
    expect((await parentA.post(URL).send({ code: 'Q240-SAME-A-2' })).status).toBe(200);
    expect(await linksForStudent(kid1)).toHaveLength(1);
    expect(await linksForStudent(kid2)).toHaveLength(1);
    expect(await companyOf(h.ids.parentA)).toBe(h.ids.companyA);
  });

  it('HTTP: a company-A parent with a company-B code → 400 "Invalid or expired code" from the route\'s tenant guard, no link, no claimed use, companyId stays A', async () => {
    const kid = await newStudent(h.ids.companyB);
    const id = await insertCode('Q240-CROSS-B', kid, h.ids.companyB);
    const res = await parentA.post(URL).send({ code: 'Q240-CROSS-B' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual(INVALID);
    expect(await linksForStudent(kid)).toHaveLength(0);
    expect((await codeRow(id)).usesCount).toBe(0);
    expect(await companyOf(h.ids.parentA)).toBe(h.ids.companyA);
  });
});

describe('Q240 the losing redeem leaves nothing behind (storage level)', () => {
  it('a company-B parent past the route guard with a company-A code → not a success, no link, no claimed use, companyId stays B (red if a no-row users update does not roll back the claim and the link)', async () => {
    const kid = await newStudent(h.ids.companyA);
    const id = await insertCode('Q240-LOSE-MISMATCH', kid, h.ids.companyA);
    const result = await storage.useLinkCode('Q240-LOSE-MISMATCH', h.ids.parentB, h.ids.companyA);
    expect(result).toMatchObject({ success: false });
    expect(result.alreadyLinked).toBeUndefined();
    expect(await linksForStudent(kid)).toHaveLength(0);
    expect(await codeRow(id)).toMatchObject({ usesCount: 0, status: 'active' });
    expect(await companyOf(h.ids.parentB)).toBe(h.ids.companyB);
  });

  it('a no-company parent losing on the "already linked" path (link clash inside the transaction) → alreadyLinked, no claimed use, and companyId still NULL (red if the users update is not in the same transaction as the link)', async () => {
    const parentId = await newNoCompanyParent('lose-already', false);
    const kid = await newStudent(h.ids.companyA);
    const id = await insertCode('Q240-LOSE-ALREADY', kid, h.ids.companyA);
    // An existing link, and the early existing-link check made to miss once,
    // so the insert inside the transaction hits the (parent, student) constraint.
    await h.db.insert(parentChildLinks).values({ parentId, studentId: kid });
    vi.spyOn(storage, 'getParentChildLink').mockResolvedValueOnce(undefined);
    const result = await storage.useLinkCode('Q240-LOSE-ALREADY', parentId, h.ids.companyA);
    expect(result).toMatchObject({ success: false, alreadyLinked: true, error: ALREADY });
    expect(await codeRow(id)).toMatchObject({ usesCount: 0, status: 'active' });
    expect(await linksForStudent(kid)).toHaveLength(1);
    expect(await companyOf(parentId)).toBeNull();
  });
});
