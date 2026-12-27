// Q480: two server guards. (1) If the user lookup fails inside the
// isMasterAdmin middleware, the request is answered 500 "Failed to check
// access" with no data (it used to hang) and never reaches the handler.
// (2) GET /api/driver-school-visits lists only the caller's own school's
// visits of today: a visit of A's driver stored under company B is left out.
// Real HTTP + real Postgres. Each title names what turns it red.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { schoolVisits, users } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let master: Agent;
let driverA: Agent;
let driverBefore: typeof users.$inferSelect;
let visitA = '';
let visitB = '';

beforeAll(async () => {
  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  master = await h.loginAs('master');
  driverA = await h.loginAs('driverA');
  [driverBefore] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date(), assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
  const now = new Date();
  const [a] = await h.db.insert(schoolVisits).values({
    companyId: h.ids.companyA, driverId: h.ids.driverA, schoolId: h.ids.schoolA, routeId: h.ids.routeA, arrivedAt: now, visitDate: now,
  }).returning({ id: schoolVisits.id });
  // Bad data: driverA's visit of today, stored under company B.
  const [b] = await h.db.insert(schoolVisits).values({
    companyId: h.ids.companyB, driverId: h.ids.driverA, schoolId: h.ids.schoolB, routeId: h.ids.routeB, arrivedAt: now, visitDate: now,
  }).returning({ id: schoolVisits.id });
  visitA = a.id;
  visitB = b.id;
});

afterEach(() => { vi.restoreAllMocks(); });

afterAll(async () => {
  await h.db.delete(schoolVisits).where(inArray(schoolVisits.id, [visitA, visitB].filter(Boolean)));
  await h.db.update(users).set({
    isOnDuty: driverBefore.isOnDuty, dutyStartTime: driverBefore.dutyStartTime, assignedRouteId: driverBefore.assignedRouteId,
  }).where(eq(users.id, h.ids.driverA));
});

describe('Q480 the master-admin check answers when the database fails', () => {
  it('the user lookup throws inside isMasterAdmin → 500 "Failed to check access", no data, the handler never runs (red if the catch is removed)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const handlerRead = vi.spyOn(storage, 'getAllCompanies');
    vi.spyOn(storage, 'getUser').mockRejectedValueOnce(Object.assign(new Error('made-up connection drop'), { code: '08006' }));
    const res = await master.get('/api/master-admin/companies').timeout({ response: 5000 });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to check access' });
    expect(handlerRead).not.toHaveBeenCalled();
  });

  it('a normal master call still works: GET /api/master-admin/companies → 200 with both schools', async () => {
    const res = await master.get('/api/master-admin/companies');
    expect(res.status).toBe(200);
    expect((res.body as { id: string }[]).map((c) => c.id)).toEqual(expect.arrayContaining([h.ids.companyA, h.ids.companyB]));
  });
});

describe('Q480 GET /api/driver-school-visits keeps to the driver\'s school', () => {
  it('pre-check: both of driverA\'s visits of today exist, one under company A and one under company B', async () => {
    const rows = await h.db.select().from(schoolVisits).where(inArray(schoolVisits.id, [visitA, visitB]));
    expect(rows.map((r) => r.companyId).sort()).toEqual([h.ids.companyA, h.ids.companyB].sort());
    expect(rows.every((r) => r.driverId === h.ids.driverA)).toBe(true);
  });

  it('driverA\'s list has the A visit and not the visit stored under company B (red if the companyId filter is dropped in getTodaysSchoolVisits)', async () => {
    const res = await driverA.get('/api/driver-school-visits');
    expect(res.status).toBe(200);
    const ids = (res.body as { id: string }[]).map((v) => v.id);
    expect(ids).toContain(visitA);
    expect(ids).not.toContain(visitB);
  });

  it('without a companyId the storage method is as before: both visits', async () => {
    const all = await storage.getTodaysSchoolVisits(h.ids.driverA, 'America/Chicago');
    expect(all.map((v) => v.id)).toEqual(expect.arrayContaining([visitA, visitB]));
  });
});
