// Q233 + Q234: POST /api/link-child counts FAILED redeems only, 10 per 15
// minutes per signed-in user and 50 per 15 minutes per IP (backstop), then
// answers 429. Every code that can't be used answers one 400 "Invalid or
// expired code" ("already linked" keeps its own text). New codes are TNT- plus
// 8 characters from crypto.randomInt over a 31-letter alphabet, and a clash on
// the unique code is retried. regenerate-code caps studentId at 64 characters.
// Real HTTP + real Postgres. Each title names the clause whose removal turns
// it red; seeds are asserted first (X-1/X-2).
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { ipKeyGenerator } from 'express-rate-limit';
import { and, eq, inArray } from 'drizzle-orm';
import { linkCodes, parentChildLinks, students, users } from '@shared/schema';
import { linkRedeemIpLimiter, linkRedeemUserLimiter } from '../../server/routes';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const URL = '/api/link-child';
const LIMIT_MESSAGE = 'Too many tries, please try again in 15 minutes';
const INVALID = { message: 'Invalid or expired code' };
const CODE_FORMAT = /^TNT-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;
// Candidate addresses the server can see for a supertest request; resetting a
// key that was never used is harmless.
const IP_KEYS = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].map((ip) => ipKeyGenerator(ip));

// generateUniqueCode is private on DatabaseStorage; this narrow view lets the
// tests spy on it without making it public (Q264).
const codeGen = storage as unknown as { generateUniqueCode: (prefix?: string) => string };

let adminA: Agent;
let parentA: Agent;
let parentB: Agent;
let parentNull: Agent;
type ExtraParent = { id: string; agent: Agent };
// Set in beforeAll once all four extra parents are logged in.
let extra: Record<'p1' | 'p2' | 'p3' | 'p4', ExtraParent>;
let parentIds: string[] = [];

const linksOf = (parentId: string) =>
  h.db.select().from(parentChildLinks).where(eq(parentChildLinks.parentId, parentId));
const linkFor = (parentId: string, studentId: string) =>
  h.db.select().from(parentChildLinks)
    .where(and(eq(parentChildLinks.parentId, parentId), eq(parentChildLinks.studentId, studentId)));

let seq = 0;
async function newStudent(): Promise<string> {
  seq += 1;
  const [s] = await h.db.insert(students)
    .values({ companyId: h.ids.companyA, firstName: `Q233-Kid-${seq}`, lastName: 'Seed', parentId: h.ids.adminA })
    .returning({ id: students.id });
  return s.id;
}
async function insertCode(
  code: string,
  studentId: string,
  over: Partial<typeof linkCodes.$inferInsert> = {},
): Promise<string> {
  const [row] = await h.db.insert(linkCodes)
    .values({
      code, studentId, companyId: h.ids.companyA, createdById: h.ids.adminA,
      status: 'active', maxUses: 2, usesCount: 0, expiresAt: new Date('2099-01-01T00:00:00Z'), ...over,
    })
    .returning({ id: linkCodes.id });
  return row.id;
}
async function resetAll() {
  for (const id of parentIds) await linkRedeemUserLimiter.resetKey(`user:${id}`);
  for (const key of IP_KEYS) await linkRedeemIpLimiter.resetKey(key);
}
async function failOnce(agent: Agent, n: number) {
  return agent.post(URL).send({ code: `NOPE-${String(n).padStart(6, '0')}` });
}

beforeAll(async () => {
  const mk = (n: number) => insertUser(
    { email: `q233-parent-${n}@sbt.test`, firstName: `Q233-P${n}`, lastName: 'Seed', role: 'parent', companyId: h.ids.companyA },
    { password: true },
  );
  const ids = [await mk(1), await mk(2), await mk(3), await mk(4)];
  // 8 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  parentA = await h.loginAs('parentA');
  parentB = await h.loginAs('parentB');
  parentNull = await h.loginAs('parentNull');
  const logIn = async (i: number): Promise<ExtraParent> => {
    const agent = h.anon();
    expect((await h.loginAttempt(`q233-parent-${i + 1}@sbt.test`, SEED_PASSWORD, agent)).status).toBe(200);
    return { id: ids[i], agent };
  };
  extra = { p1: await logIn(0), p2: await logIn(1), p3: await logIn(2), p4: await logIn(3) };
  parentIds = [h.ids.parentA, h.ids.parentB, h.ids.parentNull, ...ids];
});

beforeEach(resetAll);
afterAll(resetAll);
afterEach(() => vi.restoreAllMocks());

describe('Q233 seed', () => {
  it('the four extra parents are company-A parents with no links; parentA is linked to studentA; studentB is company B', async () => {
    const rows = await h.db.select().from(users).where(inArray(users.id, Object.values(extra).map((p) => p.id)));
    expect(rows).toHaveLength(4);
    for (const r of rows) expect(r).toMatchObject({ role: 'parent', companyId: h.ids.companyA });
    for (const p of Object.values(extra)) expect(await linksOf(p.id)).toHaveLength(0);
    expect(await linkFor(h.ids.parentA, h.ids.studentA)).toHaveLength(1);
    const [b] = await h.db.select().from(students).where(eq(students.id, h.ids.studentB));
    expect(b.companyId).toBe(h.ids.companyB);
  });
});

describe('Q233 per-user limit on failed redeems (10 per 15 minutes)', () => {
  it('p1: 10 failed redeems → 400 each, the 11th (a valid code) → 429 with the fixed text and no link row (red if linkRedeemUserLimiter is removed from /api/link-child)', async () => {
    for (let i = 0; i < 10; i++) {
      const res = await failOnce(extra.p1.agent, i);
      expect(res.status, `try ${i + 1}`).toBe(400);
      expect(res.body).toEqual(INVALID);
    }
    const kid = await newStudent();
    await insertCode('TNT-P1VALID2', kid);
    const res = await extra.p1.agent.post(URL).send({ code: 'TNT-P1VALID2' });
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ message: LIMIT_MESSAGE });
    expect(res.headers['ratelimit-limit']).toBe('10');
    expect(await linkFor(extra.p1.id, kid)).toHaveLength(0);
  });

  it("p2, from the same test IP, isn't blocked by p1's count: its failed try → 400 and a valid code → 200 (red if the per-user limiter is keyed by IP)", async () => {
    for (let i = 0; i < 11; i++) await failOnce(extra.p1.agent, i);
    expect((await failOnce(extra.p1.agent, 99)).status).toBe(429);

    const miss = await failOnce(extra.p2.agent, 0);
    expect(miss.status).toBe(400);
    const kid = await newStudent();
    await insertCode('TNT-P2VALID2', kid);
    const ok = await extra.p2.agent.post(URL).send({ code: 'TNT-P2VALID2' });
    expect(ok.status).toBe(200);
    expect(await linkFor(extra.p2.id, kid)).toHaveLength(1);
  });

  it('successful redeems don\'t count: p3 links 12 children with 3 failures mixed in (15 tries) and never gets a 429 (red if skipSuccessfulRequests is dropped)', async () => {
    let failures = 0;
    for (let i = 0; i < 12; i++) {
      const kid = await newStudent();
      const code = `TNT-OK${String(i).padStart(2, '0')}ZZZZ`.slice(0, 12);
      await insertCode(code, kid);
      const res = await extra.p3.agent.post(URL).send({ code });
      expect(res.status, `success ${i + 1}`).toBe(200);
      if (i % 4 === 3) {
        const miss = await failOnce(extra.p3.agent, i);
        expect(miss.status, `failure ${failures + 1}`).toBe(400);
        failures += 1;
      }
    }
    expect(failures).toBe(3);
    expect(await linksOf(extra.p3.id)).toHaveLength(12);
  });
});

describe('Q233 per-IP backstop on failed redeems (50 per 15 minutes)', () => {
  it('50 failed redeems spread over 5 parents (10 each, none over its own limit) → the next one, from a 6th parent, → 429 with the fixed text (red if linkRedeemIpLimiter is removed from /api/link-child)', async () => {
    const five = [extra.p1.agent, extra.p3.agent, extra.p4.agent, parentB, parentNull];
    let n = 0;
    for (const agent of five) {
      for (let i = 0; i < 10; i++) {
        const res = await failOnce(agent, n++);
        expect(res.status, `failure ${n}`).toBe(400);
      }
    }
    // The IP key the server used is one of the candidates (so resets work).
    const counts = await Promise.all(IP_KEYS.map((k) => linkRedeemIpLimiter.getKey(k)));
    expect(counts.some((c) => c?.totalHits === 50)).toBe(true);

    const res = await failOnce(extra.p2.agent, n);
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ message: LIMIT_MESSAGE });
    expect(res.headers['ratelimit-limit']).toBe('50');
  });
});

describe('Q233 one reply for a code that cannot be used', () => {
  const cases: Array<[string, (kid: string) => Promise<string>]> = [
    ['not found', async () => 'TNT-NOSUCH22'],
    ['revoked', async (kid) => { await insertCode('TNT-REVOKED2', kid, { status: 'revoked' }); return 'TNT-REVOKED2'; }],
    ['expired by date', async (kid) => { await insertCode('TNT-EXPDATE2', kid, { expiresAt: new Date('2020-01-01T00:00:00Z') }); return 'TNT-EXPDATE2'; }],
    ['expired by status', async (kid) => { await insertCode('TNT-EXPSTAT2', kid, { status: 'expired' }); return 'TNT-EXPSTAT2'; }],
    ['used up', async (kid) => { await insertCode('TNT-USEDUP22', kid, { maxUses: 2, usesCount: 2 }); return 'TNT-USEDUP22'; }],
  ];
  for (const [label, make] of cases) {
    it(`${label} → 400 "Invalid or expired code", no link row (red if useLinkCode's own text reaches the client again)`, async () => {
      const kid = await newStudent();
      const code = await make(kid);
      const res = await extra.p4.agent.post(URL).send({ code });
      expect(res.status).toBe(400);
      expect(res.body).toEqual(INVALID);
      expect(await linkFor(extra.p4.id, kid)).toHaveLength(0);
    });
  }

  it("parentA (company A) redeeming company B's seeded code → the same 400 \"Invalid or expired code\", no link row (red if the codeCompanyId !== user.companyId check is dropped)", async () => {
    const [codeB] = await h.db.select().from(linkCodes).where(eq(linkCodes.id, h.ids.linkCodeB));
    const res = await parentA.post(URL).send({ code: codeB.code });
    expect(res.status).toBe(400);
    expect(res.body).toEqual(INVALID);
    expect(await linkFor(h.ids.parentA, h.ids.studentB)).toHaveLength(0);
  });

  it('"already linked" keeps its own text: parentA redeeming a fresh code for studentA → 400 "You are already linked to this child"', async () => {
    await insertCode('TNT-ALREADY2', h.ids.studentA);
    const res = await parentA.post(URL).send({ code: 'TNT-ALREADY2' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'You are already linked to this child' });
  });
});

describe('Q233 stronger codes', () => {
  it('200 codes from generateLinkCode, plus one from POST /api/link-codes, all match TNT- plus 8 from the 31-letter alphabet (red if generateUniqueCode goes back to Math.random / 6 characters)', async () => {
    const kid = await newStudent();
    const codes: string[] = [];
    for (let i = 0; i < 200; i++) codes.push((await storage.generateLinkCode(kid, h.ids.adminA)).code);
    for (const c of codes) expect(c).toMatch(CODE_FORMAT);
    expect(new Set(codes).size).toBe(200);

    const res = await adminA.post('/api/link-codes').send({ studentId: kid, maxUses: 2, expiresInDays: 7 });
    expect(res.status).toBe(200);
    expect(res.body.code).toMatch(CODE_FORMAT);
  });

  it('source pin: generateUniqueCode uses crypto randomInt and no Math.random', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../server/storage.ts'), 'utf8');
    const start = src.indexOf('private generateUniqueCode(');
    const end = src.indexOf('async generateLinkCode(', start);
    expect(start, 'generateUniqueCode found').toBeGreaterThan(-1);
    expect(end, 'generateLinkCode found after it').toBeGreaterThan(start);
    const body = src.slice(start, end);
    expect(body).toMatch(/crypto\.randomInt\(/);
    expect(body).not.toMatch(/Math\.random/);
  });

  it('a code made before this change (TNT- plus 6) still redeems: p4 → 200 and a link row', async () => {
    const kid = await newStudent();
    await insertCode('TNT-AB12CD', kid);
    const res = await extra.p4.agent.post(URL).send({ code: 'tnt-ab12cd' });
    expect(res.status).toBe(200);
    expect(await linkFor(extra.p4.id, kid)).toHaveLength(1);
  });
});

describe('Q233 code clash retry (spy on storage.generateUniqueCode; the 23505 comes from the real unique index)', () => {
  it('first generated code already exists → the insert is retried with a fresh code → 200 (red if generateLinkCode stops retrying on 23505)', async () => {
    const kid = await newStudent();
    await insertCode('TNT-CLASH222', kid);
    const real = codeGen.generateUniqueCode.bind(storage);
    const spy = vi.spyOn(codeGen, 'generateUniqueCode')
      .mockImplementationOnce(() => 'TNT-CLASH222')
      .mockImplementation(() => real());
    const res = await adminA.post('/api/link-codes').send({ studentId: kid, maxUses: 2, expiresInDays: 7 });
    expect(res.status).toBe(200);
    expect(res.body.code).toMatch(CODE_FORMAT);
    expect(res.body.code).not.toBe('TNT-CLASH222');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('every try clashes → 4 tries (1 + 3 retries), then the existing 500 and no new row', async () => {
    const kid = await newStudent();
    await insertCode('TNT-CLASH333', kid);
    const spy = vi.spyOn(codeGen, 'generateUniqueCode').mockImplementation(() => 'TNT-CLASH333');
    const res = await adminA.post('/api/link-codes').send({ studentId: kid, maxUses: 2, expiresInDays: 7 });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to generate link code' });
    expect(spy).toHaveBeenCalledTimes(4);
    expect(await h.db.select().from(linkCodes).where(eq(linkCodes.studentId, kid))).toHaveLength(1);
  });
});

describe('Q234 regenerate-code studentId cap', () => {
  it('adminA, a 65-character studentId → 400 "Student ID is required", no code revoked (red if the 64-character check on regenerate-code is dropped)', async () => {
    const activeA = async () => (await h.db.select().from(linkCodes)
      .where(and(eq(linkCodes.studentId, h.ids.studentA), eq(linkCodes.status, 'active')))).length;
    const before = await activeA();
    expect(before).toBeGreaterThan(0);
    const res = await adminA.post(`/api/students/${'a'.repeat(65)}/regenerate-code`).send({});
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'Student ID is required' });
    expect(await activeA()).toBe(before);
  });
});
