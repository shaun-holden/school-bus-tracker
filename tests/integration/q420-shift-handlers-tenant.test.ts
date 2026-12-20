// Q420 (Q137 rest): the shift handlers keep to the caller's school. A plain
// company-A driver, on duty, whose shift route (users.assignedRouteId) is
// company B's routeB, reads and writes nothing of B's. The handlers already
// covered elsewhere (arrival, departure, mark-stop, trips/start, late-event,
// driver notices, messaging, clock-off report, check-in reads) are listed in
// dev1-q420-report.md; this file covers the rest. Real HTTP + real Postgres.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { users, routes, students, routeStops, routeSchools, schoolVisits, busJourneys } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let driverA: Agent;

async function onDutyOnRouteB(): Promise<void> {
  // Precondition: routeB is company B's, so only a tenant check can refuse it.
  expect((await h.db.select().from(routes).where(eq(routes.id, h.ids.routeB)))[0].companyId).toBe(h.ids.companyB);
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date(), assignedRouteId: h.ids.routeB }).where(eq(users.id, h.ids.driverA));
}

beforeAll(async () => {
  // 1 login (MAX_LOGINS_PER_FILE is 8).
  driverA = await h.loginAs('driverA');
});

afterEach(async () => {
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null, assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
});

describe('Q420 driver-route reads, plain company-A driver on company B\'s routeB (X-1)', () => {
  it('GET /api/driver-route-students → 200 [] though studentB is on routeB (red if shiftRouteInTenant is dropped from driver-route-students)', async () => {
    expect((await h.db.select().from(students).where(eq(students.id, h.ids.studentB)))[0].routeId).toBe(h.ids.routeB);
    await onDutyOnRouteB();
    const res = await driverA.get('/api/driver-route-students');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('GET /api/driver-route-stops → 200 [] though stopB1 is on routeB (red if shiftRouteInTenant is dropped from driver-route-stops)', async () => {
    expect((await h.db.select().from(routeStops).where(eq(routeStops.id, h.ids.stopB1)))[0].routeId).toBe(h.ids.routeB);
    await onDutyOnRouteB();
    const res = await driverA.get('/api/driver-route-stops');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('GET /api/driver-route-schools → 200 [] though routeB is linked to schoolB (red if shiftRouteInTenant is dropped from driver-route-schools)', async () => {
    // The base harness seeds no routeSchools rows, so link routeB → schoolB.
    const [link] = await h.db.insert(routeSchools).values({ routeId: h.ids.routeB, schoolId: h.ids.schoolB, order: 0 }).returning({ id: routeSchools.id });
    try {
      expect(await h.db.select().from(routeSchools).where(eq(routeSchools.id, link.id))).toHaveLength(1);
      await onDutyOnRouteB();
      const res = await driverA.get('/api/driver-route-schools');
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    } finally {
      await h.db.delete(routeSchools).where(eq(routeSchools.id, link.id));
    }
  });

  it('positive control: on duty on routeA the same reads return company-A rows', async () => {
    await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date(), assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
    const studentsRes = await driverA.get('/api/driver-route-students');
    expect(studentsRes.status).toBe(200);
    expect((studentsRes.body as { id: string }[]).map((s) => s.id)).toContain(h.ids.studentA);
    const stopsRes = await driverA.get('/api/driver-route-stops');
    expect(stopsRes.status).toBe(200);
    expect((stopsRes.body as { id: string }[]).map((s) => s.id)).toContain(h.ids.stopA1);
  });
});

describe('Q420 shift handlers that never read the shift route, same caller (X-1)', () => {
  it("GET /api/driver-school-visits → only driverA's own visit, never company B's visit of today (red if getTodaysSchoolVisits stops filtering by the caller's driverId)", async () => {
    const rows = await h.db
      .insert(schoolVisits)
      .values([
        { companyId: h.ids.companyB, driverId: h.ids.driverB, schoolId: h.ids.schoolB, routeId: h.ids.routeB, arrivedAt: new Date(), visitDate: new Date() },
        { companyId: h.ids.companyA, driverId: h.ids.driverA, schoolId: h.ids.schoolA, routeId: h.ids.routeA, arrivedAt: new Date(), visitDate: new Date() },
      ])
      .returning({ id: schoolVisits.id });
    const [visitB, visitA] = rows.map((r) => r.id);
    try {
      await onDutyOnRouteB();
      const res = await driverA.get('/api/driver-school-visits');
      expect(res.status).toBe(200);
      const ids = (res.body as { id: string }[]).map((v) => v.id);
      expect(ids).toContain(visitA);
      expect(ids).not.toContain(visitB);
    } finally {
      await h.db.delete(schoolVisits).where(inArray(schoolVisits.id, [visitA, visitB]));
    }
  });

  it("POST /api/driver/arrive-homebase → stamps driverA's own bus journey, never company B's journey of today (red if the journey is looked up through anything but getBusByDriverId(userId))", async () => {
    const rows = await h.db
      .insert(busJourneys)
      .values([
        { companyId: h.ids.companyB, busId: h.ids.busB, driverId: h.ids.driverB, routeId: h.ids.routeB, journeyDate: new Date(), departHomebaseAt: new Date() },
        { companyId: h.ids.companyA, busId: h.ids.busA, driverId: h.ids.driverA, routeId: h.ids.routeA, journeyDate: new Date(), departHomebaseAt: new Date() },
      ])
      .returning({ id: busJourneys.id });
    const [journeyB, journeyA] = rows.map((r) => r.id);
    try {
      await onDutyOnRouteB();
      const res = await driverA.post('/api/driver/arrive-homebase').send({});
      expect(res.status).toBe(200);
      const [afterB] = await h.db.select().from(busJourneys).where(eq(busJourneys.id, journeyB));
      const [afterA] = await h.db.select().from(busJourneys).where(eq(busJourneys.id, journeyA));
      expect(afterB.arriveHomebaseAt).toBeNull();
      expect(afterA.arriveHomebaseAt).not.toBeNull();
    } finally {
      await h.db.delete(busJourneys).where(inArray(busJourneys.id, [journeyA, journeyB]));
    }
  });
});
