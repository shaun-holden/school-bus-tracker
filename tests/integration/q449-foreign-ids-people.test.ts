// Q449: ids sent in a body for people and trip writes must be the caller's
// own school's. Covers the body ids not tested elsewhere (the covered ones
// are listed with file:line in dev1-q449-report.md): a stop departure naming
// company B's stop, a school departure for a visit on company B's route, an
// admin trip-time fix naming company B's event, and a body companyId on new
// drivers and invited employees. The driver is on duty on company A's route,
// so the foreign id is what gets refused, not the duty check. Each refusal
// reads back that nothing was written, no notice was made for company B and
// no push was sent, and is paired with a caller who gets through. Real HTTP +
// real Postgres; the push sender is the global mock from setup.ts.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { and, eq, inArray, or } from 'drizzle-orm';
import { routeStops, routes, schoolVisits, systemNotifications, tripEvents, trips, users } from '@shared/schema';
import { pushService } from '../../server/pushService';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

const DAY = '2026-03-10'; // a past day; company A is America/Chicago (CDT, UTC-5)

let adminA: Agent;
let driverA: Agent;
let driverBefore: { isOnDuty: boolean | null; assignedRouteId: string | null };
let tripA = '';
let tripB = '';
let eventA = '';
let eventB = '';
let visitOwn = '';
let visitB = '';

const sends = vi.mocked(pushService.sendToDevices);
const pushCalls = () => sends.mock.calls.length + vi.mocked(pushService.sendToUser).mock.calls.length + vi.mocked(pushService.sendToUsers).mock.calls.length;
const bNotices = async () => (await h.db.select().from(systemNotifications).where(or(
  eq(systemNotifications.companyId, h.ids.companyB),
  inArray(systemNotifications.recipientId, [h.ids.parentB, h.ids.driverB, h.ids.adminB]),
))).length;

async function insertTrip(companyId: string, driverId: string, routeId: string): Promise<string> {
  const [row] = await h.db.insert(trips).values({
    companyId, driverId, routeId, run: 'am', localDate: DAY,
    startedAt: new Date(`${DAY}T12:00:00Z`), endedAt: new Date(`${DAY}T13:00:00Z`), status: 'closed',
    driverName: 'Test Driver', routeName: 'Test Route',
  }).returning({ id: trips.id });
  return row.id;
}
async function insertEvent(tripId: string, companyId: string): Promise<string> {
  const [row] = await h.db.insert(tripEvents).values({
    tripId, companyId, eventType: 'stop_arrive', occurredAt: new Date(`${DAY}T12:10:00Z`),
    placeName: 'Test Stop', source: 'tap', recordedByName: 'Test Driver',
  }).returning({ id: tripEvents.id });
  return row.id;
}
const eventRow = async (id: string) => (await h.db.select().from(tripEvents).where(eq(tripEvents.id, id)))[0];
const eventsOf = async (tripId: string) => (await h.db.select().from(tripEvents).where(eq(tripEvents.tripId, tripId))).length;

beforeAll(async () => {
  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  driverA = await h.loginAs('driverA');

  const [d] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
  driverBefore = { isOnDuty: d.isOnDuty, assignedRouteId: d.assignedRouteId };
  await h.db.update(users).set({ isOnDuty: true, assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));

  tripA = await insertTrip(h.ids.companyA, h.ids.driverA, h.ids.routeA);
  tripB = await insertTrip(h.ids.companyB, h.ids.driverB, h.ids.routeB);
  eventA = await insertEvent(tripA, h.ids.companyA);
  eventB = await insertEvent(tripB, h.ids.companyB);

  const now = new Date();
  const [own] = await h.db.insert(schoolVisits).values({
    companyId: h.ids.companyA, driverId: h.ids.driverA, schoolId: h.ids.schoolA, routeId: h.ids.routeA, arrivedAt: now, visitDate: now,
  }).returning({ id: schoolVisits.id });
  // Bad data: driverA's own visit, but on company B's route and school.
  const [foreign] = await h.db.insert(schoolVisits).values({
    companyId: h.ids.companyA, driverId: h.ids.driverA, schoolId: h.ids.schoolB, routeId: h.ids.routeB, arrivedAt: now, visitDate: now,
  }).returning({ id: schoolVisits.id });
  visitOwn = own.id;
  visitB = foreign.id;
});

afterAll(async () => {
  await h.db.update(users).set(driverBefore).where(eq(users.id, h.ids.driverA));
  await h.db.delete(schoolVisits).where(inArray(schoolVisits.id, [visitOwn, visitB].filter(Boolean)));
  await h.db.delete(tripEvents).where(inArray(tripEvents.tripId, [tripA, tripB].filter(Boolean)));
  await h.db.delete(trips).where(inArray(trips.id, [tripA, tripB].filter(Boolean)));
});

describe('Q449 pre-checks', () => {
  it('company B\'s route, stop, school, trip and event are company B\'s; driverA is on duty on routeA', async () => {
    expect((await h.db.select().from(routes).where(eq(routes.id, h.ids.routeB)))[0].companyId).toBe(h.ids.companyB);
    const [stopB] = await h.db.select().from(routeStops).where(eq(routeStops.id, h.ids.stopB1));
    expect(stopB.routeId).toBe(h.ids.routeB);
    expect((await h.db.select().from(trips).where(eq(trips.id, tripB)))[0].companyId).toBe(h.ids.companyB);
    expect((await eventRow(eventB)).companyId).toBe(h.ids.companyB);
    expect((await h.db.select().from(users).where(eq(users.id, h.ids.driverA)))[0]).toMatchObject({ isOnDuty: true, assignedRouteId: h.ids.routeA, companyId: h.ids.companyA });
  });
});

describe('Q449 POST /api/driver/stop-departure', () => {
  it('routeStopId = company B\'s stop on driverA\'s own routeA → 404 "Stop not found", no trip event, no B notice, no push (red if the stop.routeId !== routeId check is dropped)', async () => {
    const [notices, pushes, events] = [await bNotices(), pushCalls(), await eventsOf(tripA)];
    const res = await driverA.post('/api/driver/stop-departure').send({ routeStopId: h.ids.stopB1, routeId: h.ids.routeA });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Stop not found' });
    expect(await bNotices()).toBe(notices);
    expect(pushCalls()).toBe(pushes);
    expect(await eventsOf(tripA)).toBe(events);
    expect(await h.db.select().from(tripEvents).where(eq(tripEvents.routeStopId, h.ids.stopB1))).toHaveLength(0);
  });

  it('routeId = company B\'s route → 404 "Route not found" (red if the tripDriverRoute check is dropped)', async () => {
    const res = await driverA.post('/api/driver/stop-departure').send({ routeStopId: h.ids.stopB1, routeId: h.ids.routeB });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Route not found' });
  });

  it('driverA\'s own stop on routeA gets past the id checks → 409 NOT_ARRIVED (no arrival yet), not a 404', async () => {
    const res = await driverA.post('/api/driver/stop-departure').send({ routeStopId: h.ids.stopA1, routeId: h.ids.routeA });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NOT_ARRIVED');
  });
});

describe('Q449 POST /api/driver-school-departure', () => {
  it('visitId = driverA\'s visit on company B\'s route → 404 "Visit not found", departedAt stays null, no B notice, no push (red if isOutsideCallerTenant on the visit\'s route is dropped)', async () => {
    const [notices, pushes] = [await bNotices(), pushCalls()];
    const res = await driverA.post('/api/driver-school-departure').send({ visitId: visitB });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Visit not found' });
    expect((await h.db.select().from(schoolVisits).where(eq(schoolVisits.id, visitB)))[0].departedAt).toBeNull();
    expect(await bNotices()).toBe(notices);
    expect(pushCalls()).toBe(pushes);
  });

  it('driverA\'s visit on routeA → 200 and departedAt is set; still no company-B notice', async () => {
    const notices = await bNotices();
    const res = await driverA.post('/api/driver-school-departure').send({ visitId: visitOwn });
    expect(res.status).toBe(200);
    expect((await h.db.select().from(schoolVisits).where(eq(schoolVisits.id, visitOwn)))[0].departedAt).not.toBeNull();
    expect(await bNotices()).toBe(notices);
  });
});

describe('Q449 POST /api/admin/trips/:id/events', () => {
  it('company A\'s trip, replacesEventId = company B\'s event → 404 "Event not found", both trips keep their one event and B\'s is unchanged (red if the event lookup leaves the trip\'s own events)', async () => {
    const before = await eventRow(eventB);
    const res = await adminA.post(`/api/admin/trips/${tripA}/events`)
      .send({ replacesEventId: eventB, occurredAt: `${DAY}T12:11:00Z`, reason: 'Clock was off' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Event not found' });
    expect(await eventsOf(tripA)).toBe(1);
    expect(await eventsOf(tripB)).toBe(1);
    expect(await eventRow(eventB)).toEqual(before);
  });

  it('the same fix naming company A\'s own event gets through → 200 and a new event on trip A', async () => {
    const res = await adminA.post(`/api/admin/trips/${tripA}/events`)
      .send({ replacesEventId: eventA, occurredAt: `${DAY}T12:11:00Z`, reason: 'Clock was off' });
    expect(res.status).toBe(201);
    expect(await eventsOf(tripA)).toBe(2);
    expect(await eventsOf(tripB)).toBe(1);
  });
});

describe('Q449 a companyId in the body never wins', () => {
  // Company A is at its seeded driver cap; the plan check is let through here
  // (as q256 does) so the write reaches the companyId it is about.
  const allowed: Awaited<ReturnType<typeof storage.canCreateUser>> = { allowed: true };
  beforeAll(() => { vi.spyOn(storage, 'canCreateUser').mockResolvedValue(allowed); });
  afterAll(() => { vi.mocked(storage.canCreateUser).mockRestore(); });

  it('POST /api/drivers with companyId = B → the driver lands in A (red if the session companyId is replaced by the body\'s)', async () => {
    const email = 'q449-driver@sbt.test';
    const res = await adminA.post('/api/drivers').send({ firstName: 'Q449', lastName: 'Driver', email, companyId: h.ids.companyB });
    expect([200, 201]).toContain(res.status);
    const [row] = await h.db.select().from(users).where(eq(users.email, email));
    expect(row).toMatchObject({ companyId: h.ids.companyA, role: 'driver' });
  });

  it('POST /api/employees/invite with companyId = B → the employee lands in A (red if the session companyId is replaced by the body\'s)', async () => {
    const email = 'q449-invite@sbt.test';
    const res = await adminA.post('/api/employees/invite').send({ firstName: 'Q449', lastName: 'Invite', email, role: 'driver', companyId: h.ids.companyB });
    expect([200, 201]).toContain(res.status);
    const [row] = await h.db.select().from(users).where(and(eq(users.email, email)));
    expect(row.companyId).toBe(h.ids.companyA);
  });
});
