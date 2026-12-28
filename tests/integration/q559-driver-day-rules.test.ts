// Q559: driver-day rules in server/routes.ts that no test guarded. Each rule
// below was taken out for a moment (Q559 report, mutation table) and every
// test file naming its handler stayed green; each case here turns red with it.
// Every case title names that rule. Where the rule keeps another school's (or
// another route's) row out, that row is seeded and first shown to be
// reachable, and a control shows the good request still works.
// Real HTTP + real Postgres. Logins: 3 (cap 8). The file's rows go with the
// per-file reset; seeded rows changed here are put back in afterAll.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import {
  busJourneys, buses, driverShiftReports, routes, routeStops, students, studentAttendance, systemNotifications, tripEvents, users, vehicleIssues,
} from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();

let driverA: Agent;
let looseDriver: Agent; // company A, no bus of its own; wrongly named on a company B bus
let otherRouteDriver: Agent; // company A, on duty on another route of the same school
let looseId = '';
let otherRouteDriverId = '';
let routeA2 = '';
let stopA2x = '';
let studentOnA2 = '';
let busBWrong = '';
let busAState: typeof buses.$inferSelect;
let driverAState: typeof users.$inferSelect;

const busRow = async (id: string) => (await h.db.select().from(buses).where(eq(buses.id, id)))[0];
const journeyFor = async (busId: string) => (await h.db.select().from(busJourneys).where(eq(busJourneys.busId, busId)))[0];

async function loginNew(email: string): Promise<Agent> {
  const agent = h.anon();
  expect((await h.loginAttempt(email, SEED_PASSWORD, agent)).status).toBe(200);
  return agent;
}

beforeAll(async () => {
  [busAState] = await h.db.select().from(buses).where(eq(buses.id, h.ids.busA));
  [driverAState] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
  // driverA is mid-shift on routeA with busA (seeded off duty).
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date() }).where(eq(users.id, h.ids.driverA));

  // A second route of company A, with its own stop and child, and its own on-duty driver.
  const [r2] = await h.db.insert(routes).values({ companyId: h.ids.companyA, name: 'A-Route-Q559', schoolId: h.ids.schoolA }).returning({ id: routes.id });
  routeA2 = r2.id;
  const [s2] = await h.db.insert(routeStops).values({ routeId: routeA2, schoolId: h.ids.schoolA, name: 'A-Q559-Stop', address: 'A-559 Stop St', order: 1 }).returning({ id: routeStops.id });
  stopA2x = s2.id;
  otherRouteDriverId = await insertUser(
    { email: 'q559-other-route-driver@sbt.test', firstName: 'A-Other', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA, assignedRouteId: routeA2, isOnDuty: true, dutyStartTime: new Date() },
    { password: true },
  );
  await h.db.update(routes).set({ driverId: otherRouteDriverId }).where(eq(routes.id, routeA2));
  await h.db.insert(buses).values({ companyId: h.ids.companyA, busNumber: 'A-Q559', make: 'A-Make', driverId: otherRouteDriverId, currentRouteId: routeA2 });
  const [kid] = await h.db.insert(students).values({ companyId: h.ids.companyA, firstName: 'A-Kid559', lastName: 'Seed', parentId: h.ids.parentA, schoolId: h.ids.schoolA, routeId: routeA2, stopId: stopA2x }).returning({ id: students.id });
  studentOnA2 = kid.id;

  // Bad data on purpose: a company A driver with no bus of their own is named
  // as the driver of a company B bus (on route, with today's journey).
  looseId = await insertUser(
    { email: 'q559-loose-driver@sbt.test', firstName: 'A-Loose', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA, isOnDuty: true, dutyStartTime: new Date() },
    { password: true },
  );
  const [bb] = await h.db.insert(buses).values({ companyId: h.ids.companyB, busNumber: 'B-Q559', make: 'B-Make', driverId: looseId, currentRouteId: h.ids.routeB, status: 'on_route' }).returning({ id: buses.id });
  busBWrong = bb.id;
  await h.db.insert(busJourneys).values({ companyId: h.ids.companyB, busId: busBWrong, driverId: h.ids.driverB, routeId: h.ids.routeB, journeyDate: new Date(), departHomebaseAt: new Date() });
  // driverA's own journey of today.
  await h.db.insert(busJourneys).values({ companyId: h.ids.companyA, busId: h.ids.busA, driverId: h.ids.driverA, routeId: h.ids.routeA, journeyDate: new Date(), departHomebaseAt: new Date() });

  // 3 logins (MAX_LOGINS_PER_FILE is 8).
  driverA = await h.loginAs('driverA');
  looseDriver = await loginNew('q559-loose-driver@sbt.test');
  otherRouteDriver = await loginNew('q559-other-route-driver@sbt.test');
});

afterAll(async () => {
  await h.db.update(buses).set({ status: busAState.status, currentRouteId: busAState.currentRouteId, currentLatitude: busAState.currentLatitude, currentLongitude: busAState.currentLongitude, speed: busAState.speed }).where(eq(buses.id, h.ids.busA));
  await h.db.update(users).set({ isOnDuty: driverAState.isOnDuty, dutyStartTime: driverAState.dutyStartTime }).where(eq(users.id, h.ids.driverA));
});

describe('Q559 the location: a bus in the shop stays in the shop', () => {
  it.each(['maintenance', 'emergency'] as const)('a bus in status %s keeps it when the driver sends a location (red if the maintenance/emergency exception is taken out of the on_route switch)', async (status) => {
    await h.db.update(buses).set({ status }).where(eq(buses.id, h.ids.busA));
    const res = await driverA.post('/api/driver/update-location').send({ latitude: 41.88, longitude: -87.63, speed: 0 });
    expect(res.status).toBe(200);
    expect((await busRow(h.ids.busA)).status).toBe(status);
  });

  it('control: an idle bus becomes on_route', async () => {
    await h.db.update(buses).set({ status: 'idle' }).where(eq(buses.id, h.ids.busA));
    expect((await driverA.post('/api/driver/update-location').send({ latitude: 41.88, longitude: -87.63 })).status).toBe(200);
    expect((await busRow(h.ids.busA)).status).toBe('on_route');
  });
});

describe('Q559 ending the route', () => {
  it('the bus goes idle and loses its route link (red if currentRouteId: null is taken out of deactivate-route)', async () => {
    await h.db.update(buses).set({ status: 'on_route', currentRouteId: h.ids.routeA }).where(eq(buses.id, h.ids.busA));
    expect((await busRow(h.ids.busA)).currentRouteId).toBe(h.ids.routeA);
    const res = await driverA.post('/api/driver/deactivate-route').send({});
    expect(res.status).toBe(200);
    const after = await busRow(h.ids.busA);
    expect(after.status).toBe('idle');
    expect(after.currentRouteId).toBeNull();
  });
});

describe('Q559 the driver\'s own bus is looked up in the driver\'s own school', () => {
  it('pre-check: the company B bus names the company A driver, is on route and has today\'s journey', async () => {
    const b = await busRow(busBWrong);
    expect(b).toMatchObject({ companyId: h.ids.companyB, driverId: looseId, status: 'on_route', currentRouteId: h.ids.routeB });
    const j = await journeyFor(busBWrong);
    expect(j).toBeDefined();
    expect(j.arriveHomebaseAt).toBeNull();
    const own = await h.db.select().from(buses).where(and(eq(buses.driverId, looseId), eq(buses.companyId, h.ids.companyA)));
    expect(own).toHaveLength(0);
  });

  it('deactivate-route: 404, and company B\'s bus keeps its status and route (red if ownBusScope is taken out of deactivate-route\'s bus lookup)', async () => {
    const before = await busRow(busBWrong);
    const res = await looseDriver.post('/api/driver/deactivate-route').send({});
    expect(res.status).toBe(404);
    expect(res.text).not.toContain('B-Q559');
    const after = await busRow(busBWrong);
    expect(after).toMatchObject({ status: before.status, currentRouteId: before.currentRouteId });
    expect(after.lastUpdated).toEqual(before.lastUpdated);
  });

  it('today-journey: null, never company B\'s journey (red if ownBusScope is taken out of today-journey\'s bus lookup)', async () => {
    const res = await looseDriver.get('/api/driver/today-journey');
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
  });

  it('control: driverA gets its own journey of today', async () => {
    const res = await driverA.get('/api/driver/today-journey');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ busId: h.ids.busA, companyId: h.ids.companyA });
  });

  it('arrive-homebase: 400 and company B\'s journey gets no homebase time (red if ownBusScope is taken out of arrive-homebase\'s bus lookup)', async () => {
    const res = await looseDriver.post('/api/driver/arrive-homebase').send({});
    expect(res.status).toBe(400);
    expect((await journeyFor(busBWrong)).arriveHomebaseAt).toBeNull();
  });

  it('control: driverA\'s homebase stamps its own journey', async () => {
    const res = await driverA.post('/api/driver/arrive-homebase').send({});
    expect(res.status).toBe(200);
    expect((await journeyFor(h.ids.busA)).arriveHomebaseAt).not.toBeNull();
  });
});

describe('Q559 shift reports and vehicle issues are the driver\'s own', () => {
  it('a driver sees only their own shift reports, never a colleague\'s (red if getDriverShiftReports(userId) loses the driver id)', async () => {
    const [other] = await h.db.insert(driverShiftReports).values({
      companyId: h.ids.companyA, driverId: h.ids.driverA2, driverName: 'A-Driver2 Seed', busId: h.ids.busA, routeId: h.ids.routeA,
      shiftStartTime: new Date(Date.now() - 3_600_000), shiftEndTime: new Date(), totalDurationMinutes: 60,
    }).returning({ id: driverShiftReports.id });
    expect(await h.db.select().from(driverShiftReports).where(eq(driverShiftReports.id, other.id))).toHaveLength(1);
    const res = await driverA.get('/api/driver-shift-reports');
    expect(res.status).toBe(200);
    const rows = res.body as { id: string; driverId: string }[];
    expect(rows.map((r) => r.id)).toContain(h.ids.shiftA);
    expect(rows.map((r) => r.id)).not.toContain(other.id);
    expect(rows.every((r) => r.driverId === h.ids.driverA)).toBe(true);
  });

  it('a vehicle issue is always the caller\'s, whatever driverId the body names (red if the body can override driverId)', async () => {
    const res = await driverA.post('/api/vehicle-issues').send({
      busId: h.ids.busA, issueType: 'Tire', description: 'Q559 low tire', severity: 'normal', driverId: h.ids.driverA2,
    });
    expect(res.status, res.text.slice(0, 160)).toBe(200);
    const [row] = await h.db.select().from(vehicleIssues).where(eq(vehicleIssues.id, res.body.id));
    expect(row.driverId).toBe(h.ids.driverA);
    expect(row.companyId).toBe(h.ids.companyA);
  });
});

describe('Q559 a driver on another route of the same school', () => {
  it('pre-check: that driver is on duty on routeA2; studentA and stopA1 are on routeA, in the same school', async () => {
    const [u] = await h.db.select().from(users).where(eq(users.id, otherRouteDriverId));
    expect(u).toMatchObject({ isOnDuty: true, assignedRouteId: routeA2, companyId: h.ids.companyA });
    const [s] = await h.db.select().from(students).where(eq(students.id, h.ids.studentA));
    expect(s).toMatchObject({ routeId: h.ids.routeA, companyId: h.ids.companyA });
    const [stop] = await h.db.select().from(routeStops).where(eq(routeStops.id, h.ids.stopA1));
    expect(stop.routeId).toBe(h.ids.routeA);
  });

  it('cannot mark routeA\'s child: 404, no mark and no notice (red if student.routeId !== routeId is taken out of student-attendance)', async () => {
    const res = await otherRouteDriver.post('/api/student-attendance').send({ studentId: h.ids.studentA, status: 'present' });
    expect(res.status).toBe(404);
    expect(await h.db.select().from(studentAttendance).where(eq(studentAttendance.studentId, h.ids.studentA))).toHaveLength(0);
    expect(await h.db.select().from(systemNotifications).where(eq(systemNotifications.recipientId, h.ids.parentA))).toHaveLength(0);
  });

  it('control: marks its own route\'s child', async () => {
    const res = await otherRouteDriver.post('/api/student-attendance').send({ studentId: studentOnA2, status: 'present' });
    expect(res.status).toBe(200);
    expect(await h.db.select().from(studentAttendance).where(eq(studentAttendance.studentId, studentOnA2))).toHaveLength(1);
  });

  it('cannot skip routeA\'s stop on its own trip: 404, no trip event (red if stop.routeId !== routeId is taken out of stop-skip)', async () => {
    const start = await otherRouteDriver.post('/api/driver/trips/start').send({ routeId: routeA2, run: 'am' });
    expect(start.status, start.text.slice(0, 160)).toBe(201);
    const tripId = start.body.trip.id as string;
    const before = await h.db.select().from(tripEvents).where(eq(tripEvents.tripId, tripId));
    const res = await otherRouteDriver.post('/api/driver/stop-skip').send({ routeId: routeA2, routeStopId: h.ids.stopA1 });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Stop not found' });
    const after = await h.db.select().from(tripEvents).where(eq(tripEvents.tripId, tripId));
    expect(after).toHaveLength(before.length);
    expect(after.filter((e) => e.routeStopId === h.ids.stopA1)).toHaveLength(0);
  });

  it('control: skips its own route\'s stop', async () => {
    const res = await otherRouteDriver.post('/api/driver/stop-skip').send({ routeId: routeA2, routeStopId: stopA2x });
    expect(res.status, res.text.slice(0, 160)).toBe(200);
    const events = await h.db.select().from(tripEvents).where(inArray(tripEvents.routeStopId, [stopA2x]));
    expect(events.length).toBeGreaterThanOrEqual(1);
  });
});
