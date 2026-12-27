// Q451: a double tap or a retry from a phone on a weak signal never writes
// twice. Each driver write is sent twice in a row and/or twice at the same
// moment (Promise.all), as the same driver: one row and one set of notices
// (or the handler's documented repeat answer), never a 500, and the first
// time stays as it was. Sequential repeats already tested elsewhere are
// listed in dev1-q451-report.md and sent here only at the same moment.
// Real HTTP + real Postgres. Each title names what turns it red.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import {
  buses, busJourneys, driverShiftReports, parentNotifications, routeStopCompletions, routeStops, schoolVisits,
  studentAttendance, studentCheckIns, systemNotifications, tripEvents, trips, users,
} from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let driverA: Agent;
let stopA3 = '';
let tripId = '';
let driverBefore: typeof users.$inferSelect;
let busBefore: typeof buses.$inferSelect;

type Res = { status: number; body: Record<string, unknown> };
const both = <T>(f: () => Promise<T>) => Promise.all([f(), f()]);
const no5xx = (...rs: Res[]) => { for (const r of rs) expect(r.status, JSON.stringify(r.body)).toBeLessThan(500); };
const eventsOf = async (type: string) => (await h.db.select().from(tripEvents)
  .where(and(eq(tripEvents.tripId, tripId), eq(tripEvents.eventType, type))));
const parentANotices = async () => {
  const sys = await h.db.select().from(systemNotifications).where(eq(systemNotifications.recipientId, h.ids.parentA));
  const par = await h.db.select().from(parentNotifications).where(eq(parentNotifications.targetParentId, h.ids.parentA));
  return [...sys.map((n) => `${n.title}`), ...par.map((n) => `${n.title}`)];
};
const newSince = (before: string[], after: string[]) => {
  const left = [...before];
  return after.filter((t) => { const i = left.indexOf(t); if (i >= 0) { left.splice(i, 1); return false; } return true; });
};

beforeAll(async () => {
  // 1 login (MAX_LOGINS_PER_FILE is 8).
  driverA = await h.loginAs('driverA');
  [driverBefore] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
  [busBefore] = await h.db.select().from(buses).where(eq(buses.id, h.ids.busA));
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date(), assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
  const [s3] = await h.db.insert(routeStops)
    .values({ routeId: h.ids.routeA, schoolId: h.ids.schoolA, name: 'A-Q451-Stop', address: '451 Test St', order: 3 })
    .returning({ id: routeStops.id });
  stopA3 = s3.id;
  await h.db.insert(busJourneys).values({
    companyId: h.ids.companyA, busId: h.ids.busA, driverId: h.ids.driverA, routeId: h.ids.routeA,
    journeyDate: new Date(), departHomebaseAt: new Date(),
  });
});

afterAll(async () => {
  const tripIds = (await h.db.select({ id: trips.id }).from(trips).where(eq(trips.driverId, h.ids.driverA))).map((t) => t.id);
  if (tripIds.length) {
    await h.db.delete(tripEvents).where(inArray(tripEvents.tripId, tripIds));
    await h.db.delete(trips).where(inArray(trips.id, tripIds));
  }
  await h.db.delete(studentCheckIns).where(eq(studentCheckIns.studentId, h.ids.studentA));
  await h.db.delete(studentAttendance).where(eq(studentAttendance.driverId, h.ids.driverA));
  await h.db.delete(schoolVisits).where(eq(schoolVisits.driverId, h.ids.driverA));
  await h.db.delete(busJourneys).where(eq(busJourneys.driverId, h.ids.driverA));
  await h.db.delete(driverShiftReports).where(eq(driverShiftReports.driverId, h.ids.driverA));
  await h.db.delete(routeStops).where(eq(routeStops.id, stopA3));
  await h.db.update(buses).set({ status: busBefore.status, currentRouteId: busBefore.currentRouteId, driverId: busBefore.driverId }).where(eq(buses.id, h.ids.busA));
  await h.db.update(users).set({
    isOnDuty: driverBefore.isOnDuty, dutyStartTime: driverBefore.dutyStartTime, assignedRouteId: driverBefore.assignedRouteId,
  }).where(eq(users.id, h.ids.driverA));
});

describe('Q451 pre-checks', () => {
  it('driverA is on duty on routeA and drives busA; stopA2 and the new stop are on routeA', async () => {
    expect((await h.db.select().from(users).where(eq(users.id, h.ids.driverA)))[0]).toMatchObject({ isOnDuty: true, assignedRouteId: h.ids.routeA });
    expect((await h.db.select().from(buses).where(eq(buses.id, h.ids.busA)))[0].driverId).toBe(h.ids.driverA);
    const stops = await h.db.select().from(routeStops).where(inArray(routeStops.id, [h.ids.stopA2, stopA3]));
    expect(stops.map((s) => s.routeId)).toEqual([h.ids.routeA, h.ids.routeA]);
  });
});

describe('Q451 shift start', () => {
  it('activate-route twice in a row and twice at once → all 200, busA on_route on routeA, the only company bus on routeA', async () => {
    const seq = [await driverA.post('/api/driver/activate-route').send({}), await driverA.post('/api/driver/activate-route').send({})];
    const par = await both(() => driverA.post('/api/driver/activate-route').send({}));
    for (const r of [...seq, ...par]) expect(r.status).toBe(200);
    const onRoute = await h.db.select().from(buses).where(eq(buses.currentRouteId, h.ids.routeA));
    expect(onRoute.map((b) => b.id)).toEqual([h.ids.busA]);
    expect(onRoute[0].status).toBe('on_route');
  });

  it('trip start twice at once, then again → exactly one open AM trip, never a 500 (red if createTrip stops taking the per-driver lock)', async () => {
    const par = await both(() => driverA.post('/api/driver/trips/start').send({ routeId: h.ids.routeA, run: 'am' }));
    const again = await driverA.post('/api/driver/trips/start').send({ routeId: h.ids.routeA, run: 'am' });
    no5xx(...par, again);
    expect(par.map((r) => r.status)).toContain(201);
    const open = await h.db.select().from(trips).where(and(eq(trips.driverId, h.ids.driverA), eq(trips.status, 'open')));
    expect(open).toHaveLength(1);
    tripId = open[0].id;
    expect(await eventsOf('depart_homebase')).toHaveLength(1);
  });
});

describe('Q451 stops', () => {
  it('mark-stop-completed twice at once on stopA2 → one stop_arrive, and no parent gets the stop notice twice (red if addTripEventOnce inserts always)', async () => {
    const before = await h.db.select().from(systemNotifications);
    const par = await both(() => driverA.post('/api/driver/mark-stop-completed').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA2, stopSequence: 2 }));
    no5xx(...par);
    expect(par.map((r) => r.status)).toContain(200);
    expect((await eventsOf('stop_arrive')).filter((e) => e.routeStopId === h.ids.stopA2)).toHaveLength(1);
    const ids = new Set(before.map((n) => n.id));
    const added = (await h.db.select().from(systemNotifications)).filter((n) => !ids.has(n.id));
    const keys = added.map((n) => `${n.recipientId}|${n.title}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('mark-stop-completed twice at once on stopA2 → one route_stop_completions row (Q511: red if markStopCompleted inserts on every tap)', async () => {
    const rows = await h.db.select().from(routeStopCompletions).where(and(
      eq(routeStopCompletions.routeStopId, h.ids.stopA2),
      eq(routeStopCompletions.driverId, h.ids.driverA),
    ));
    expect(rows).toHaveLength(1);
  });

  it('stop-departure twice at once on stopA2 → one stop_depart and exactly one departed answer (Q511), never a 500 (red if addTripEventOnce inserts always)', async () => {
    const par = await both(() => driverA.post('/api/driver/stop-departure').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA2 }));
    no5xx(...par);
    // Q511: one arrival row, so exactly one answer is departed.
    const results = par.map((r) => (r.body as { result?: string }).result);
    expect([...results].sort()).toEqual(['already', 'departed']);
    expect((await eventsOf('stop_depart')).filter((e) => e.routeStopId === h.ids.stopA2)).toHaveLength(1);
  });

  it('stop-skip twice at once on the new stop → one stop_skip and both answers carry the same event', async () => {
    const par = await both(() => driverA.post('/api/driver/stop-skip').send({ routeId: h.ids.routeA, routeStopId: stopA3 }));
    no5xx(...par);
    const skips = (await eventsOf('stop_skip')).filter((e) => e.routeStopId === stopA3);
    expect(skips).toHaveLength(1);
    for (const r of par) expect((r.body as { event?: { id: string } }).event?.id).toBe(skips[0].id);
  });
});

describe('Q451 school', () => {
  it('school arrival twice in a row and twice at once → one visit today and one school_arrive (red if recordSchoolArrival stops finding the day\'s visit)', async () => {
    const seq = [await driverA.post('/api/driver-school-arrival').send({ schoolId: h.ids.schoolA }), await driverA.post('/api/driver-school-arrival').send({ schoolId: h.ids.schoolA })];
    const par = await both(() => driverA.post('/api/driver-school-arrival').send({ schoolId: h.ids.schoolA }));
    no5xx(...seq, ...par);
    expect(seq[0].status).toBe(200);
    const visits = await h.db.select().from(schoolVisits).where(and(eq(schoolVisits.driverId, h.ids.driverA), eq(schoolVisits.schoolId, h.ids.schoolA)));
    expect(visits).toHaveLength(1);
    expect(await eventsOf('school_arrive')).toHaveLength(1);
  });

  it('school departure twice at once → departedAt set once and kept by a third tap; one school_depart', async () => {
    const [visit] = await h.db.select().from(schoolVisits).where(eq(schoolVisits.driverId, h.ids.driverA));
    const par = await both(() => driverA.post('/api/driver-school-departure').send({ visitId: visit.id }));
    no5xx(...par);
    expect(par.map((r) => r.status)).toContain(200);
    const first = (await h.db.select().from(schoolVisits).where(eq(schoolVisits.id, visit.id)))[0].departedAt;
    expect(first).not.toBeNull();
    no5xx(await driverA.post('/api/driver-school-departure').send({ visitId: visit.id }));
    expect((await h.db.select().from(schoolVisits).where(eq(schoolVisits.id, visit.id)))[0].departedAt).toEqual(first);
    expect(await eventsOf('school_depart')).toHaveLength(1);
  });
});

describe('Q451 children', () => {
  it('attendance present twice at once → one row for studentA today, and parentA gets one boarded notice', async () => {
    const before = await parentANotices();
    const par = await both(() => driverA.post('/api/student-attendance').send({ studentId: h.ids.studentA, status: 'present' }));
    no5xx(...par);
    expect(par.map((r) => r.status)).toContain(200);
    expect(await h.db.select().from(studentAttendance).where(eq(studentAttendance.studentId, h.ids.studentA))).toHaveLength(1);
    expect(newSince(before, await parentANotices())).toHaveLength(1);
  });

  it('student drop-off twice at once → droppedOffAt set once and kept by a third tap, and parentA gets one drop-off notice', async () => {
    const before = await parentANotices();
    const par = await both(() => driverA.post('/api/driver/student-dropoff').send({ studentId: h.ids.studentA }));
    no5xx(...par);
    expect(par.map((r) => r.status)).toContain(200);
    const [row] = await h.db.select().from(studentAttendance).where(eq(studentAttendance.studentId, h.ids.studentA));
    expect(row.droppedOffAt).not.toBeNull();
    no5xx(await driverA.post('/api/driver/student-dropoff').send({ studentId: h.ids.studentA }));
    expect((await h.db.select().from(studentAttendance).where(eq(studentAttendance.studentId, h.ids.studentA)))[0].droppedOffAt).toEqual(row.droppedOffAt);
    expect(newSince(before, await parentANotices())).toHaveLength(1);
  });

  it.todo('POST /api/check-in/confirm-boarded: two taps at the same moment both pass the "waiting" check, so the parent gets the "Child Boarded" notice twice (Q451 report)');
  it.todo('POST /api/check-in/confirm-dropoff: no repeat guard; a second tap (in a row or at once) writes the drop-off again and sends the parent a second notice (Q451 report)');

  it('check-in confirm boarded twice in a row → the second is the documented 400 "not waiting" and parentA gets one "Child Boarded" notice (red if the status !== waiting check is dropped)', async () => {
    const [ci] = await h.db.insert(studentCheckIns).values({
      companyId: h.ids.companyA, studentId: h.ids.studentA, parentId: h.ids.parentA, routeId: h.ids.routeA, status: 'waiting',
    }).returning({ id: studentCheckIns.id });
    const before = await parentANotices();
    const send = () => driverA.post('/api/check-in/confirm-boarded').send({ checkInId: ci.id, busId: h.ids.busA, routeId: h.ids.routeA });
    const first = await send();
    expect(first.status).toBe(200);
    const second = await send();
    expect(second.status).toBe(400);
    expect(second.body).toEqual({ message: 'Student is not waiting to be checked in' });
    expect(newSince(before, await parentANotices())).toHaveLength(1);
    expect((await h.db.select().from(studentCheckIns).where(eq(studentCheckIns.id, ci.id)))[0].status).toBe('boarded');

    // Safe part of the drop-off gap above: a repeat is never a 500 and the row stays dropped off.
    const dropped = [await driverA.post('/api/check-in/confirm-dropoff').send({ checkInId: ci.id }), await driverA.post('/api/check-in/confirm-dropoff').send({ checkInId: ci.id })];
    no5xx(...dropped);
    expect(dropped[0].status).toBe(200);
    expect((await h.db.select().from(studentCheckIns).where(eq(studentCheckIns.id, ci.id)))[0].status).toBe('dropped_off');
  });

  it('children-checked twice in a row and twice at once → childrenCheckedAt from the first tap stays', async () => {
    const first = await driverA.post(`/api/driver/trips/${tripId}/children-checked`).send({});
    expect(first.status).toBe(200);
    const stamp = (await h.db.select().from(trips).where(eq(trips.id, tripId)))[0].childrenCheckedAt;
    expect(stamp).not.toBeNull();
    const more = [await driverA.post(`/api/driver/trips/${tripId}/children-checked`).send({}), ...await both(() => driverA.post(`/api/driver/trips/${tripId}/children-checked`).send({}))];
    no5xx(...more);
    expect((await h.db.select().from(trips).where(eq(trips.id, tripId)))[0].childrenCheckedAt).toEqual(stamp);
  });

  it('arrive homebase twice in a row and twice at once → the trip closes once with one homebase event, arriveHomebaseAt from the first tap stays', async () => {
    const first = await driverA.post('/api/driver/arrive-homebase').send({});
    expect(first.status).toBe(200);
    const [j] = await h.db.select().from(busJourneys).where(eq(busJourneys.driverId, h.ids.driverA));
    expect(j.arriveHomebaseAt).not.toBeNull();
    const more = [await driverA.post('/api/driver/arrive-homebase').send({}), ...await both(() => driverA.post('/api/driver/arrive-homebase').send({}))];
    no5xx(...more);
    expect((await h.db.select().from(busJourneys).where(eq(busJourneys.id, j.id)))[0].arriveHomebaseAt).toEqual(j.arriveHomebaseAt);
    expect((await h.db.select().from(trips).where(eq(trips.id, tripId)))[0].status).toBe('closed');
    expect(await eventsOf('arrive_homebase')).toHaveLength(1);
  });
});

describe('Q451 shift end', () => {
  it('end-of-shift check-in twice in a row → never a 500 and one shift report', async () => {
    const body = { driverId: h.ids.driverA, routeId: h.ids.routeA, busId: h.ids.busA, fuelLevel: 'Full', interiorClean: true, exteriorClean: true };
    const before = (await h.db.select().from(driverShiftReports).where(eq(driverShiftReports.driverId, h.ids.driverA))).length;
    const seq = [await driverA.post('/api/driver-check-in').send(body), await driverA.post('/api/driver-check-in').send(body)];
    no5xx(...seq);
    expect(seq[0].status).toBe(200);
    expect((await h.db.select().from(driverShiftReports).where(eq(driverShiftReports.driverId, h.ids.driverA))).length - before).toBeLessThanOrEqual(1);
  });

  it('duty on → on twice in a row and twice at once keeps the first dutyStartTime; off twice at once → off, never a 500 (red if the isOnDuty === desired guard is dropped)', async () => {
    const start = (await h.db.select().from(users).where(eq(users.id, h.ids.driverA)))[0].dutyStartTime;
    const on = [await driverA.patch('/api/driver/duty-status').send({ isOnDuty: true }), ...await both(() => driverA.patch('/api/driver/duty-status').send({ isOnDuty: true }))];
    for (const r of on) expect(r.status).toBe(200);
    expect((await h.db.select().from(users).where(eq(users.id, h.ids.driverA)))[0].dutyStartTime).toEqual(start);

    const off = await both(() => driverA.patch('/api/driver/duty-status').send({ isOnDuty: false }));
    for (const r of off) expect(r.status).toBe(200);
    expect((await h.db.select().from(users).where(eq(users.id, h.ids.driverA)))[0].isOnDuty).toBe(false);
  });
});
