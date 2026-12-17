// Q395a: the driver screen fixes, server half. The check-in list (a plain
// driver sees only its own row), the duty no-op flag, stop-skip on another
// route's open trip, trips/current failing closed on a failed read, and tests
// for three tenant clauses that had none (isSchoolInCompany in isSchoolOnRoute,
// the late-event route check, the tripDriverRoute check). Real HTTP + real
// Postgres. Each title names the clause whose deletion turns it red; foreign
// rows are seeded so they are reachable.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { trips, tripEvents, users, routes, routeStops, routeSchools, schools } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';
import { tripLocalDate } from '../../server/tripDay';

const h = useIntegrationHarness();
const TZ = 'America/Chicago'; // the seeded companies' zone

type CheckInItem = { id: string; firstName: string | null; lastName: string | null; isOnDuty: boolean };

let driverA: Agent;
let driverAdminA: Agent;
let master: Agent; // not impersonating
let masterImp: Agent; // impersonating company A
let routeA2: string;

const today = () => tripLocalDate(TZ);
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

async function seedOpenTrip(routeId: string, startedAt: Date = minutesAgo(10)): Promise<string> {
  const [row] = await h.db.insert(trips).values({
    companyId: h.ids.companyA,
    driverId: h.ids.driverA,
    routeId,
    run: 'am',
    localDate: today(),
    startedAt,
    status: 'open',
  }).returning({ id: trips.id });
  return row.id;
}

const driverATrips = () => h.db.select().from(trips).where(eq(trips.driverId, h.ids.driverA));
async function driverAEvents() {
  const ids = (await driverATrips()).map(t => t.id);
  return ids.length ? h.db.select().from(tripEvents).where(inArray(tripEvents.tripId, ids)) : [];
}

beforeAll(async () => {
  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  driverA = await h.loginAs('driverA');
  driverAdminA = await h.loginAs('driverAdminA');
  master = await h.loginAs('master');
  masterImp = await h.loginAs('master');
  expect((await masterImp.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({})).status).toBe(200);

  // driverA is mid-shift on routeA (seeded off duty).
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date() }).where(eq(users.id, h.ids.driverA));
  // A second company-A route, not driverA's assigned one, with its own stop.
  const [r2] = await h.db.insert(routes)
    .values({ companyId: h.ids.companyA, name: 'A-Route-Q395', schoolId: h.ids.schoolA, busNumber: 'A-395' })
    .returning({ id: routes.id });
  routeA2 = r2.id;
  await h.db.insert(routeStops)
    .values({ routeId: routeA2, schoolId: h.ids.schoolA, name: 'A-Q395-Stop', address: 'A-395 Stop St', order: 1 });
});

afterEach(async () => {
  vi.restoreAllMocks();
  const ids = (await driverATrips()).map(t => t.id);
  if (ids.length) {
    await h.db.delete(tripEvents).where(inArray(tripEvents.tripId, ids));
    await h.db.delete(trips).where(inArray(trips.id, ids));
  }
  await h.db.delete(routeSchools).where(eq(routeSchools.routeId, h.ids.routeA));
  await h.db.update(users).set({ isOnDuty: true, assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
});

describe('Q395a check-in list', () => {
  it('a plain driver\'s list holds only its own row (red if the role === \'driver\' self-only branch is deleted)', async () => {
    const res = await driverA.get('/api/driver-profiles-checkin');
    expect(res.status).toBe(200);
    const list = res.body as CheckInItem[];
    expect(list.map(d => d.id)).toEqual([h.ids.driverA]);
    expect(Object.keys(list[0]).sort()).toEqual(['firstName', 'id', 'isOnDuty', 'lastName']);
    expect(list[0].isOnDuty).toBe(true);
  });

  it('a Driver + Admin\'s list holds every same-company active driver and no other company\'s (red if the driver_admin gets the self-only branch, or the companyId filter is dropped)', async () => {
    const res = await driverAdminA.get('/api/driver-profiles-checkin');
    expect(res.status).toBe(200);
    const ids = (res.body as CheckInItem[]).map(d => d.id);
    expect(ids).toEqual(expect.arrayContaining([h.ids.driverA, h.ids.driverA2, h.ids.driverAdminA]));
    expect(ids).not.toContain(h.ids.driverB);
    expect(ids).not.toContain(h.ids.driverB2);
    expect(ids).not.toContain(h.ids.driverA_archived);
  });
});

describe('Q393n1 check-in list for a master admin', () => {
  it('an impersonating master gets only the impersonated company\'s drivers (red if the list is not scoped to user.companyId)', async () => {
    const res = await masterImp.get('/api/driver-profiles-checkin');
    expect(res.status).toBe(200);
    const ids = (res.body as CheckInItem[]).map((d) => d.id);
    expect(ids).toEqual(expect.arrayContaining([h.ids.driverA, h.ids.driverA2, h.ids.driverAdminA]));
    expect(ids).not.toContain(h.ids.driverB);
    expect(ids).not.toContain(h.ids.driverB2);
  });

  it('a master who is not impersonating gets 400 "No company associated with user" (red if the no-company check is dropped)', async () => {
    const res = await master.get('/api/driver-profiles-checkin');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('No company associated with user');
  });
});

describe('Q395a duty no-op flag', () => {
  it('duty-status to the current state answers 200 with unchanged: true and keeps dutyStartTime (red if unchanged: true is dropped from the no-op guard reply)', async () => {
    const start = new Date('2026-01-05T13:00:00.000Z');
    await h.db.update(users).set({ isOnDuty: true, dutyStartTime: start }).where(eq(users.id, h.ids.driverAdminA));
    const res = await driverAdminA.patch('/api/driver/duty-status').send({ isOnDuty: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: h.ids.driverAdminA, isOnDuty: true, dutyStartTime: start.toISOString(), unchanged: true });
    const [row] = await h.db.select().from(users).where(eq(users.id, h.ids.driverAdminA));
    expect(row.dutyStartTime?.toISOString()).toBe(start.toISOString());
  });

  it('a real duty change has no unchanged flag (red if unchanged is sent on every reply)', async () => {
    await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null }).where(eq(users.id, h.ids.driverAdminA));
    const res = await driverAdminA.patch('/api/driver/duty-status').send({ isOnDuty: true });
    expect(res.status).toBe(200);
    expect(res.body.isOnDuty).toBe(true);
    expect(res.body.unchanged).toBeUndefined();
  });
});

describe('Q395a stop-skip on another route\'s trip', () => {
  it('today\'s open trip on another route gives 409 TRIP_OTHER_ROUTE and no event (red if the open.routeId !== routeId check is merged back into NO_TRIP)', async () => {
    const tripId = await seedOpenTrip(routeA2);
    const res = await driverA.post('/api/driver/stop-skip').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1 });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      code: 'TRIP_OTHER_ROUTE',
      message: 'Your open trip is on another route. Do the bus check and Arrived at Homebase first.',
    });
    expect(await h.db.select().from(tripEvents).where(eq(tripEvents.tripId, tripId))).toHaveLength(0);
  });

  it('no open trip still gives 409 NO_TRIP (red if !open stops answering NO_TRIP)', async () => {
    const res = await driverA.post('/api/driver/stop-skip').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NO_TRIP');
    expect(await driverAEvents()).toHaveLength(0);
  });
});

describe('Q395a trips/current on a failed read', () => {
  it('today\'s open trip whose events cannot be read gives 500 (red if a null tripDtoById answers { trip: null } again)', async () => {
    await seedOpenTrip(h.ids.routeA);
    vi.spyOn(storage, 'getTripWithEvents').mockResolvedValue(null);
    const res = await driverA.get('/api/driver/trips/current');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to load the trip' });
  });
});

describe('Q395a tenant clauses', () => {
  it('stop-skip with a company-B school linked to route A gives 404 (red if isSchoolInCompany is deleted from isSchoolOnRoute)', async () => {
    const tripId = await seedOpenTrip(h.ids.routeA);
    const [schoolB] = await h.db.select().from(schools).where(eq(schools.id, h.ids.schoolB));
    expect(schoolB.companyId).toBe(h.ids.companyB);
    await h.db.insert(routeSchools).values({ routeId: h.ids.routeA, schoolId: h.ids.schoolB, order: 9 });
    const res = await driverA.post('/api/driver/stop-skip').send({ routeId: h.ids.routeA, schoolId: h.ids.schoolB });
    expect(res.status).toBe(404);
    expect(res.body.message).toBe('School not found');
    expect(await h.db.select().from(tripEvents).where(eq(tripEvents.tripId, tripId))).toHaveLength(0);
  });

  it('late-event on a company-A trip row whose route is company B gives 404 (red if isOutsideCallerTenant is deleted from the late-event route check)', async () => {
    await h.db.update(users).set({ assignedRouteId: h.ids.routeB }).where(eq(users.id, h.ids.driverA));
    const tripId = await seedOpenTrip(h.ids.routeB);
    const res = await driverA.post(`/api/driver/trips/${tripId}/late-event`).send({
      eventType: 'stop_arrive',
      routeStopId: h.ids.stopB1,
      occurredAt: minutesAgo(5).toISOString(),
      reason: 'Missed the tap',
    });
    expect(res.status).toBe(404);
    expect(res.body.message).toBe('Route not found');
    expect(await h.db.select().from(tripEvents).where(eq(tripEvents.tripId, tripId))).toHaveLength(0);
  });

  it('trips/start with the caller\'s assigned route in company B gives 404 (red if isOutsideCallerTenant is deleted from tripDriverRoute)', async () => {
    await h.db.update(users).set({ assignedRouteId: h.ids.routeB }).where(eq(users.id, h.ids.driverA));
    const res = await driverA.post('/api/driver/trips/start').send({ routeId: h.ids.routeB, run: 'am' });
    expect(res.status).toBe(404);
    expect(res.body.message).toBe('Route not found');
    expect(await driverATrips()).toHaveLength(0);
  });
});
