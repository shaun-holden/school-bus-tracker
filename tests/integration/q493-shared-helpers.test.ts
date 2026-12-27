// Q493: one copy of repeated code. (1) hashToken (server/tokenHash.ts) is the
// one sha256-hex token hash; the stored hashes are unchanged, so an invite
// stored with the plain sha256 still sets a password. (2) The parent child
// lookup shared by GET /api/students (parent) and GET /api/parent/children-buses
// keeps both Q155 rules: a bus counts only if it is the route's company's AND
// the child's company's. Real HTTP + real Postgres; made-up data only. Each
// title names what turns it red.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { buses, passwordCredentials, students, users } from '@shared/schema';
import { hashToken } from '../../server/tokenHash';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';
import { seedQ8Extras, type Q8Ids } from './seed';

const h = useIntegrationHarness();

type SavedBus = Pick<typeof buses.$inferSelect, 'currentRouteId' | 'driverId' | 'status'>;
type ChildRow = { id?: string; student?: { id: string }; bus: { id: string } | null };
let parentA: Agent;
let parentB: Agent;
let q8: Q8Ids;
let savedBusA: SavedBus;
let savedBusB: SavedBus;

const pickBus = async (id: string): Promise<SavedBus> => {
  const [b] = await h.db.select().from(buses).where(eq(buses.id, id));
  return { currentRouteId: b.currentRouteId, driverId: b.driverId, status: b.status };
};
const setRoute = (busId: string, routeId: string | null) => h.db.update(buses).set({ currentRouteId: routeId }).where(eq(buses.id, busId));
const busOf = (body: ChildRow[], studentId: string) => body.find((r) => (r.student?.id ?? r.id) === studentId)?.bus ?? null;
const READS = ['/api/students', '/api/parent/children-buses'] as const;

beforeAll(async () => {
  q8 = await seedQ8Extras(h.ids);
  savedBusA = await pickBus(h.ids.busA);
  savedBusB = await pickBus(h.ids.busB);
  // 2 logins (MAX_LOGINS_PER_FILE is 8; the invite case adds one attempt).
  parentA = await h.loginAs('parentA');
  parentB = await h.loginAs('parentB');
});

afterEach(async () => {
  await h.db.update(buses).set(savedBusA).where(eq(buses.id, h.ids.busA));
  await h.db.update(buses).set(savedBusB).where(eq(buses.id, h.ids.busB));
});

afterAll(async () => {
  await h.db.delete(passwordCredentials).where(eq(passwordCredentials.userId, h.ids.driverA2));
});

describe('Q493 one token hash', () => {
  it('hashToken gives the fixed sha256 hex of a made-up token (red if the hash changes, e.g. to base64)', () => {
    expect(hashToken('q493-made-up-token')).toBe('cd52f89242219713e55d0c0c6a2567ffc4e6b92374a70a90ada1e47cd9495e32');
  });

  it('an invite stored with the plain sha256 (as before the helper) still sets a password (red if hashToken stops matching stored hashes)', async () => {
    const [d] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA2));
    const email = d.email ?? '';
    const raw = `q493-invite-${crypto.randomUUID()}`;
    await storage.createDriverInvitation(h.ids.driverA2, email, h.ids.companyA, crypto.createHash('sha256').update(raw).digest('hex'), new Date(Date.now() + 3_600_000));
    const password = 'Q493-made-up-pass-1';
    expect((await h.anon().post('/api/driver-invitation/complete').send({ token: raw, password })).status).toBe(200);
    expect((await h.loginAttempt(email, password)).status).toBe(200);
  });
});

describe('Q493 the shared child bus lookup', () => {
  it('pre-check: studentA (A) is on routeA and parentA\'s; studentBx (company B) rides A\'s routeA and is parentB\'s', async () => {
    const [sA] = await h.db.select().from(students).where(eq(students.id, h.ids.studentA));
    const [sBx] = await h.db.select().from(students).where(eq(students.id, q8.studentBx));
    expect(sA).toMatchObject({ companyId: h.ids.companyA, routeId: h.ids.routeA });
    expect(sBx).toMatchObject({ companyId: h.ids.companyB, routeId: h.ids.routeA });
  });

  it('busA on routeA: both endpoints name busA for parentA\'s child', async () => {
    await setRoute(h.ids.busA, h.ids.routeA);
    for (const url of READS) {
      const res = await parentA.get(url);
      expect(res.status).toBe(200);
      expect(busOf(res.body as ChildRow[], h.ids.studentA)?.id).toBe(h.ids.busA);
    }
  });

  it('company B\'s bus put on A\'s routeA (A\'s bus off it) shows in neither endpoint, for A\'s child or for the company-B child on that route (red if the route-company rule is dropped from the helper)', async () => {
    await setRoute(h.ids.busA, null);
    await setRoute(h.ids.busB, h.ids.routeA);
    const [b] = await h.db.select().from(buses).where(eq(buses.id, h.ids.busB));
    expect(b).toMatchObject({ companyId: h.ids.companyB, currentRouteId: h.ids.routeA }); // the bad row exists
    for (const url of READS) {
      const resA = await parentA.get(url);
      expect(resA.status).toBe(200);
      expect((resA.body as ChildRow[]).some((r) => (r.student?.id ?? r.id) === h.ids.studentA)).toBe(true);
      expect(busOf(resA.body as ChildRow[], h.ids.studentA)).toBeNull();
      // studentBx is company B like busB, so only the route rule drops busB here.
      const resB = await parentB.get(url);
      expect(resB.status).toBe(200);
      expect((resB.body as ChildRow[]).some((r) => (r.student?.id ?? r.id) === q8.studentBx)).toBe(true);
      expect(busOf(resB.body as ChildRow[], q8.studentBx)).toBeNull();
    }
  });

  it('A\'s bus on routeA, child of company B on that route → no bus for that child in either endpoint (red if the child-company rule is dropped from the helper)', async () => {
    await setRoute(h.ids.busA, h.ids.routeA);
    for (const url of READS) {
      const res = await parentB.get(url);
      expect(res.status).toBe(200);
      expect((res.body as ChildRow[]).some((r) => (r.student?.id ?? r.id) === q8.studentBx)).toBe(true);
      expect(busOf(res.body as ChildRow[], q8.studentBx)).toBeNull();
    }
  });
});
