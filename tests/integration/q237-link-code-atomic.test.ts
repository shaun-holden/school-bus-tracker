// Q237: link-code follow-ups. A dead code (not active, past expiry, used up)
// answers 400 "Invalid or expired code" BEFORE the portal gate, so only a
// usable code can reach the portal 403. Redeem claims a use and inserts the
// link in one transaction (maxUses holds under parallel redeems). The code
// clash retry matches the code's unique constraint by name. Regenerate
// revokes and inserts in one transaction. Real HTTP + real Postgres. Each
// title names the clause whose removal turns it red; seeds are asserted first
// (X-1/X-2).
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { ipKeyGenerator } from 'express-rate-limit';
import { and, eq, sql } from 'drizzle-orm';
import { companies, linkCodes, parentChildLinks, students, users } from '@shared/schema';
import { linkCodeLimiter, linkRedeemIpLimiter, linkRedeemUserLimiter } from '../../server/routes';
import { LINK_CODE_UNIQUE_CONSTRAINT, PARENT_CHILD_UNIQUE_CONSTRAINT, storage } from '../../server/storage';
import { pgError } from '../../server/dbErrors';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

// generateUniqueCode is private on DatabaseStorage; this narrow view lets the
// tests spy on it without making it public (Q264).
const codeGen = storage as unknown as { generateUniqueCode: (prefix?: string) => string };

const h = useIntegrationHarness();
const URL = '/api/link-child';
const INVALID = { message: 'Invalid or expired code' };
const PORTAL_MESSAGE = "Parent portal is not available on this company's plan.";
const ALREADY = 'You are already linked to this child';
const CODE_FORMAT = /^TNT-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;
const IP_KEYS = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].map((ip) => ipKeyGenerator(ip));

let adminA: Agent;
let parentB: Agent;
let p1: { id: string; agent: Agent };
let p2: { id: string; agent: Agent };
let userIds: string[] = [];

let seq = 0;
async function newStudent(companyId: string): Promise<string> {
  seq += 1;
  const [s] = await h.db.insert(students)
    .values({ companyId, firstName: `Q237-Kid-${seq}`, lastName: 'Seed', parentId: h.ids.adminA })
    .returning({ id: students.id });
  return s.id;
}
async function insertCode(code: string, studentId: string, companyId: string, over: Partial<typeof linkCodes.$inferInsert> = {}) {
  const [row] = await h.db.insert(linkCodes)
    .values({
      code, studentId, companyId, createdById: h.ids.adminA,
      status: 'active', maxUses: 2, usesCount: 0, expiresAt: new Date('2099-01-01T00:00:00Z'), ...over,
    })
    .returning({ id: linkCodes.id });
  return row.id;
}
const codeRow = async (id: string) => (await h.db.select().from(linkCodes).where(eq(linkCodes.id, id)))[0];
const linksForStudent = (studentId: string) =>
  h.db.select().from(parentChildLinks).where(eq(parentChildLinks.studentId, studentId));
const activeCodesFor = (studentId: string) =>
  h.db.select().from(linkCodes).where(and(eq(linkCodes.studentId, studentId), eq(linkCodes.status, 'active')));

async function resetLimiters() {
  for (const id of userIds) {
    await linkRedeemUserLimiter.resetKey(`user:${id}`);
    await linkCodeLimiter.resetKey(`user:${id}`);
  }
  for (const key of IP_KEYS) await linkRedeemIpLimiter.resetKey(key);
}

beforeAll(async () => {
  const mk = (n: number) => insertUser(
    { email: `q237-parent-${n}@sbt.test`, firstName: `Q237-P${n}`, lastName: 'Seed', role: 'parent', companyId: h.ids.companyA },
    { password: true },
  );
  const id1 = await mk(1);
  const id2 = await mk(2);
  // 4 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  parentB = await h.loginAs('parentB');
  const a1 = h.anon();
  expect((await h.loginAttempt('q237-parent-1@sbt.test', SEED_PASSWORD, a1)).status).toBe(200);
  const a2 = h.anon();
  expect((await h.loginAttempt('q237-parent-2@sbt.test', SEED_PASSWORD, a2)).status).toBe(200);
  p1 = { id: id1, agent: a1 };
  p2 = { id: id2, agent: a2 };
  userIds = [h.ids.adminA, h.ids.parentB, id1, id2];
});

beforeEach(resetLimiters);
afterAll(resetLimiters);
afterEach(() => vi.restoreAllMocks());

describe('Q237 seed', () => {
  it('constraint names match the constants; p1/p2 are company-A parents; parentB is company B; both companies have the portal on', async () => {
    const { rows } = await h.pool.query<{ conname: string }>(
      "SELECT conname FROM pg_constraint WHERE contype = 'u' AND conrelid::regclass::text IN ('link_codes', 'parent_child_links') ORDER BY 1",
    );
    expect(rows.map((r) => r.conname)).toEqual([LINK_CODE_UNIQUE_CONSTRAINT, PARENT_CHILD_UNIQUE_CONSTRAINT].sort());
    for (const id of [p1.id, p2.id]) {
      const [u] = await h.db.select().from(users).where(eq(users.id, id));
      expect(u).toMatchObject({ role: 'parent', companyId: h.ids.companyA });
    }
    const [pb] = await h.db.select().from(users).where(eq(users.id, h.ids.parentB));
    expect(pb.companyId).toBe(h.ids.companyB);
    for (const id of [h.ids.companyA, h.ids.companyB]) {
      const [c] = await h.db.select().from(companies).where(eq(companies.id, id));
      expect(c.parentPortalEnabled).toBe(true);
    }
  });
});

describe('Q237 (a) a dead code never reaches the portal 403', () => {
  let kidB: string;
  beforeAll(async () => {
    await h.db.update(companies).set({ parentPortalEnabled: false }).where(eq(companies.id, h.ids.companyB));
    kidB = await newStudent(h.ids.companyB);
  });
  afterAll(async () => {
    await h.db.update(companies).set({ parentPortalEnabled: true }).where(eq(companies.id, h.ids.companyB));
  });

  const dead: Array<[string, string, Partial<typeof linkCodes.$inferInsert>]> = [
    ['revoked', 'Q237-DEAD-REVOKED', { status: 'revoked' }],
    ['expired by date', 'Q237-DEAD-EXPDATE', { expiresAt: new Date('2020-01-01T00:00:00Z') }],
    ['expired by status', 'Q237-DEAD-EXPSTAT', { status: 'expired' }],
    ['used up (status still active)', 'Q237-DEAD-USEDUP', { maxUses: 2, usesCount: 2 }],
  ];
  for (const [label, code, over] of dead) {
    it(`portal off, ${label} code → 400 "Invalid or expired code", not 403, no link row, code row unchanged (red if the usability check runs after the portal gate)`, async () => {
      const id = await insertCode(code, kidB, h.ids.companyB, over);
      const before = await codeRow(id);
      const res = await parentB.post(URL).send({ code });
      expect(res.status).toBe(400);
      expect(res.body).toEqual(INVALID);
      expect(await linksForStudent(kidB)).toHaveLength(0);
      expect(await codeRow(id)).toEqual(before);
    });
  }

  it('portal off, a usable code → 403 with the portal text as today, no link row', async () => {
    await insertCode('Q237-LIVE-PORTALOFF', kidB, h.ids.companyB);
    const res = await parentB.post(URL).send({ code: 'Q237-LIVE-PORTALOFF' });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: PORTAL_MESSAGE });
    expect(await linksForStudent(kidB)).toHaveLength(0);
  });
});

describe('Q237 (b) redeem is one transaction', () => {
  it('maxUses 1, two parents redeem at once (5 rounds) → one 200 and one 400 "Invalid or expired code", one link row, usesCount 1, status used (red if the claim\'s WHERE stops refusing a code that is no longer usable: the status = active and uses_count < max_uses conditions)', async () => {
    for (let round = 0; round < 5; round++) {
      const kid = await newStudent(h.ids.companyA);
      const code = `Q237-ONEUSE-${round}`;
      const id = await insertCode(code, kid, h.ids.companyA, { maxUses: 1 });
      const [r1, r2] = await Promise.all([
        p1.agent.post(URL).send({ code }),
        p2.agent.post(URL).send({ code }),
      ]);
      const statuses = [r1.status, r2.status].sort();
      expect(statuses, `round ${round + 1}`).toEqual([200, 400]);
      expect((r1.status === 400 ? r1 : r2).body).toEqual(INVALID);
      expect(await linksForStudent(kid), `round ${round + 1}`).toHaveLength(1);
      expect(await codeRow(id)).toMatchObject({ usesCount: 1, status: 'used' });
    }
  });

  it('the same parent redeems one code twice at once (3 rounds) → one 200, the other "already linked" or "Invalid or expired code", never a 500; one link row; usesCount 1 (the losing claim is rolled back)', async () => {
    for (let round = 0; round < 3; round++) {
      const kid = await newStudent(h.ids.companyA);
      const code = `Q237-TWICE-${round}`;
      const id = await insertCode(code, kid, h.ids.companyA, { maxUses: 2 });
      const [r1, r2] = await Promise.all([
        p1.agent.post(URL).send({ code }),
        p1.agent.post(URL).send({ code }),
      ]);
      expect([r1.status, r2.status].sort(), `round ${round + 1}`).toEqual([200, 400]);
      const loser = r1.status === 400 ? r1 : r2;
      expect([ALREADY, INVALID.message]).toContain(loser.body.message);
      expect(await linksForStudent(kid)).toHaveLength(1);
      expect(await codeRow(id)).toMatchObject({ usesCount: 1, status: 'active' });
    }
  });

  it('storage: the claim refuses a code whose status still says active but whose uses are full, even when the early read was stale (red if the uses_count < max_uses condition is dropped from the claim)', async () => {
    const kid = await newStudent(h.ids.companyA);
    const id = await insertCode('Q237-FULL-ACTIVE', kid, h.ids.companyA, { maxUses: 1, usesCount: 1 });
    // The early read sees the row as it was before another redeem committed.
    const stale = { ...(await codeRow(id)), usesCount: 0 };
    vi.spyOn(storage, 'getLinkCodeByCode').mockResolvedValueOnce(stale);
    const result = await storage.useLinkCode('Q237-FULL-ACTIVE', p1.id, h.ids.companyA);
    expect(result).toMatchObject({ success: false });
    expect(result.alreadyLinked).toBeUndefined();
    expect(await linksForStudent(kid)).toHaveLength(0);
    expect(await codeRow(id)).toMatchObject({ usesCount: 1, status: 'active' });
  });

  it('storage: a link clash on the (parent, student) constraint inside the transaction → alreadyLinked, and the claimed use is rolled back', async () => {
    const kid = await newStudent(h.ids.companyA);
    const id = await insertCode('Q237-ROLLBACK', kid, h.ids.companyA, { maxUses: 2 });
    // Make the early existing-link check miss once, so the insert hits the constraint.
    await h.db.insert(parentChildLinks).values({ parentId: p2.id, studentId: kid });
    vi.spyOn(storage, 'getParentChildLink').mockResolvedValueOnce(undefined);
    const result = await storage.useLinkCode('Q237-ROLLBACK', p2.id, h.ids.companyA);
    expect(result).toMatchObject({ success: false, alreadyLinked: true, error: ALREADY });
    expect(await codeRow(id)).toMatchObject({ usesCount: 0, status: 'active' });
    expect(await linksForStudent(kid)).toHaveLength(1);
  });
});

describe('Q237 (c) the clash retry matches the code constraint by name (storage level)', () => {
  it('a 23505 on the code constraint is retried: the first code exists, the second try returns a fresh code', async () => {
    const kid = await newStudent(h.ids.companyA);
    await insertCode('TNT-Q237CLSH', kid, h.ids.companyA);
    const real = codeGen.generateUniqueCode.bind(storage);
    const spy = vi.spyOn(codeGen, 'generateUniqueCode')
      .mockImplementationOnce(() => 'TNT-Q237CLSH')
      .mockImplementation(() => real());
    const row = await storage.generateLinkCode(kid, h.ids.adminA);
    expect(row.code).toMatch(CODE_FORMAT);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('a 23505 on any other constraint is thrown at once, with one try (red if the retry goes back to "any 23505 that isn\'t the pkey")', async () => {
    const kid = await newStudent(h.ids.companyA);
    const spy = vi.spyOn(codeGen, 'generateUniqueCode');
    const ROLLBACK = new Error('q237 rollback');
    let caught: unknown;
    // A temporary unique index, inside a transaction that is always rolled
    // back (DDL is transactional), gives a 23505 on a constraint that isn't
    // the code's.
    await expect(h.db.transaction(async (tx) => {
      // Partial, so other students' existing rows don't block the build. The
      // id is a generated UUID (checked), so inlining it is safe.
      expect(kid).toMatch(/^[0-9a-f-]{36}$/);
      await tx.execute(sql.raw(`CREATE UNIQUE INDEX q237_tmp_one_per_student ON link_codes (student_id) WHERE student_id = '${kid}'`));
      await storage.generateLinkCode(kid, h.ids.adminA, 2, 7, h.ids.companyA, tx);
      caught = await storage.generateLinkCode(kid, h.ids.adminA, 2, 7, h.ids.companyA, tx).catch((e) => e);
      throw ROLLBACK;
    })).rejects.toBe(ROLLBACK);
    expect(pgError(caught)).toMatchObject({ code: '23505', constraint: 'q237_tmp_one_per_student' });
    expect(spy).toHaveBeenCalledTimes(2); // one for the first insert, one for the refused one
    const { rows } = await h.pool.query("SELECT 1 FROM pg_indexes WHERE indexname = 'q237_tmp_one_per_student'");
    expect(rows).toHaveLength(0);
    expect(await activeCodesFor(kid)).toHaveLength(0);
  });
});

describe('Q237 (d) regenerate is one transaction', () => {
  it('the insert fails (every try clashes) → 500, and the old code is still active (red if the revoke runs outside the transaction)', async () => {
    const kid = await newStudent(h.ids.companyA);
    const oldId = await insertCode('TNT-Q237OLD2', kid, h.ids.companyA);
    vi.spyOn(codeGen, 'generateUniqueCode').mockImplementation(() => 'TNT-Q237OLD2');
    const res = await adminA.post(`/api/students/${kid}/regenerate-code`).send({});
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to regenerate link code' });
    expect(await codeRow(oldId)).toMatchObject({ status: 'active' });
    expect(await activeCodesFor(kid)).toHaveLength(1);
  });

  it('when it works, exactly one active code is left (the new one); the old code then answers "Invalid or expired code" and the new one links', async () => {
    const kid = await newStudent(h.ids.companyA);
    const old1 = await insertCode('Q237-REGEN-OLD1', kid, h.ids.companyA);
    const old2 = await insertCode('Q237-REGEN-OLD2', kid, h.ids.companyA);
    const res = await adminA.post(`/api/students/${kid}/regenerate-code`).send({});
    expect(res.status).toBe(200);
    expect(res.body.code).toMatch(CODE_FORMAT);
    const active = await activeCodesFor(kid);
    expect(active.map((c) => c.id)).toEqual([res.body.id]);
    expect((await codeRow(old1)).status).toBe('revoked');
    expect((await codeRow(old2)).status).toBe('revoked');

    const stale = await p2.agent.post(URL).send({ code: 'Q237-REGEN-OLD1' });
    expect(stale.status).toBe(400);
    expect(stale.body).toEqual(INVALID);
    const fresh = await p2.agent.post(URL).send({ code: res.body.code });
    expect(fresh.status).toBe(200);
    expect(await linksForStudent(kid)).toHaveLength(1);
  });
});
