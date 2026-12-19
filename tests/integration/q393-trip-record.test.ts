// Q393a: the per-trip record (trips + append-only trip_events), the trip
// endpoints, the I3 child check on Arrived at Homebase and going off duty,
// decision A (stop notices once) and decision J (clear-company refuses a
// school with trip records). Real HTTP + real Postgres. Each guard test names
// the clause whose deletion turns it red; foreign rows are seeded so they are
// reachable. Q393f adds: only today's open trip is current, the route match,
// the late-event assigned route, another same-company driver's trip, no
// self-close and the child check failing closed.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  trips,
  tripEvents,
  users,
  routes,
  routeStops,
  students,
  busJourneys,
  buses,
  driverShiftReports,
  systemNotifications,
  routeStopCompletions,
  type Trip,
} from '@shared/schema';
import { storage } from '../../server/storage';
import { db } from '../../server/db';
import { useIntegrationHarness, type Agent } from './harness';
import { clearCompanyData, TRIP_RECORD_REFUSAL } from '../../scripts/clear-company-data';
import { tripLocalDate } from '../../server/tripDay';

const h = useIntegrationHarness();
const TZ = 'America/Chicago'; // the seeded companies' zone
const STOP_TITLE = 'Bus Arrived at Stop';

type EventJson = {
  id: string;
  eventType: string;
  routeStopId: string | null;
  schoolId: string | null;
  placeName: string | null;
  source: string;
  reason: string | null;
  recordedByName: string | null;
};
type TripJson = {
  id: string;
  run: string;
  localDate: string;
  routeId: string;
  status: string;
  endedAt: string | null;
  childrenCheckedAt: string | null;
  childrenCheckedByName: string | null;
  events: EventJson[];
};

let driverA: Agent;
let adminA: Agent;
let adminB: Agent;
let master: Agent;
let routeA2: string;
let stopA2x: string;

const today = () => tripLocalDate(TZ);
function yesterday(): string {
  const t = new Date(`${today()}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}

const tripRow = async (id: string): Promise<Trip> => (await h.db.select().from(trips).where(eq(trips.id, id)))[0];
const eventsOf = (id: string) => h.db.select().from(tripEvents).where(eq(tripEvents.tripId, id));
const openTrips = () => h.db.select().from(trips).where(and(eq(trips.driverId, h.ids.driverA), eq(trips.status, 'open')));
const stopNotices = () => h.db.select().from(systemNotifications).where(eq(systemNotifications.title, STOP_TITLE));

async function startTrip(run: 'am' | 'pm' = 'am'): Promise<TripJson> {
  const res = await driverA.post('/api/driver/trips/start').send({ routeId: h.ids.routeA, run });
  expect(res.status).toBe(201);
  return res.body.trip as TripJson;
}

async function checkAndCloseAtHomebase(tripId: string): Promise<void> {
  expect((await driverA.post(`/api/driver/trips/${tripId}/children-checked`).send({})).status).toBe(200);
  expect((await driverA.post('/api/driver/arrive-homebase').send({})).status).toBe(200);
  expect((await tripRow(tripId)).status).toBe('closed');
}

beforeAll(async () => {
  // 4 logins (MAX_LOGINS_PER_FILE is 8).
  driverA = await h.loginAs('driverA');
  adminA = await h.loginAs('adminA');
  adminB = await h.loginAs('adminB');
  master = await h.loginAs('master');
  expect((await master.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({})).status).toBe(200);

  // driverA is mid-shift on routeA with busA (seeded off duty).
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date() }).where(eq(users.id, h.ids.driverA));
  // A second company-A route (not driverA's assigned one) with its own stop.
  const [r2] = await h.db.insert(routes)
    .values({ companyId: h.ids.companyA, name: 'A-Route-Q393', schoolId: h.ids.schoolA, busNumber: 'A-393' })
    .returning({ id: routes.id });
  routeA2 = r2.id;
  const [s2] = await h.db.insert(routeStops)
    .values({ routeId: routeA2, schoolId: h.ids.schoolA, name: 'A-Q393-Stop', address: 'A-393 Stop St', order: 1 })
    .returning({ id: routeStops.id });
  stopA2x = s2.id;
  // Today's journey for busA, so arrive-homebase has something to stamp.
  await h.db.insert(busJourneys).values({
    companyId: h.ids.companyA,
    busId: h.ids.busA,
    driverId: h.ids.driverA,
    routeId: h.ids.routeA,
    journeyDate: new Date(),
    departHomebaseAt: new Date(),
  });
});

describe('Q393a guards', () => {
  it('a master admin impersonating the school gets 403 (red if the isMasterAdminUser refusal in tripDriverCaller is deleted)', async () => {
    expect((await master.post('/api/driver/trips/start').send({ routeId: h.ids.routeA, run: 'am' })).status).toBe(403);
    expect((await master.get('/api/driver/trips/current')).status).toBe(403);
    expect(await h.db.select().from(trips)).toHaveLength(0);
  });

  it('start on a same-company route that is not the caller\'s assigned one gives 404 (red if routeId !== user.assignedRouteId is deleted)', async () => {
    const res = await driverA.post('/api/driver/trips/start').send({ routeId: routeA2, run: 'am' });
    expect(res.status).toBe(404);
    expect(await h.db.select().from(trips)).toHaveLength(0);
  });

  it('stop-skip on a route that is not the caller\'s assigned one gives 404 (red if routeId !== user.assignedRouteId is deleted)', async () => {
    const res = await driverA.post('/api/driver/stop-skip').send({ routeId: routeA2, routeStopId: stopA2x });
    expect(res.status).toBe(404);
  });

  it('stop-departure on a route that is not the caller\'s assigned one gives 404 (red if routeId !== user.assignedRouteId is deleted)', async () => {
    const res = await driverA.post('/api/driver/stop-departure').send({ routeId: routeA2, routeStopId: stopA2x });
    expect(res.status).toBe(404);
  });

  it('bodies are strict: an extra field gives 400', async () => {
    const res = await driverA.post('/api/driver/trips/start').send({ routeId: h.ids.routeA, run: 'am', companyId: h.ids.companyB });
    expect(res.status).toBe(400);
  });

  it('stop-skip with no open trip gives 409 NO_TRIP', async () => {
    const res = await driverA.post('/api/driver/stop-skip').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA2 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NO_TRIP');
  });
});

describe('Q393a start, stale trip, trip JSON', () => {
  let first: TripJson;

  it('start writes the trip and its depart_homebase event (201)', async () => {
    first = await startTrip('am');
    expect(first.status).toBe('open');
    expect(first.run).toBe('am');
    expect(first.localDate).toBe(today());
    expect(first.events.map((e) => e.eventType)).toEqual(['depart_homebase']);
    const row = await tripRow(first.id);
    expect(row.companyId).toBe(h.ids.companyA);
    expect(row.busId).toBe(h.ids.busA);
    expect(row.driverName).toBeTruthy();
  });

  it('a second start the same day gives 409 TRIP_OPEN with the open trip', async () => {
    const res = await driverA.post('/api/driver/trips/start').send({ routeId: h.ids.routeA, run: 'pm' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('TRIP_OPEN');
    expect(res.body.trip.id).toBe(first.id);
    expect(await openTrips()).toHaveLength(1);
  });

  it('the trip JSON holds no companyId and no user id (GET current)', async () => {
    const res = await driverA.get('/api/driver/trips/current');
    expect(res.status).toBe(200);
    expect(res.body.trip.id).toBe(first.id);
    const text = JSON.stringify(res.body);
    for (const key of ['companyId', 'driverId', 'recordedById', 'childrenCheckedById', 'driverName']) {
      expect(text).not.toContain(`"${key}"`);
    }
    expect(text).not.toContain(h.ids.companyA);
    expect(text).not.toContain(h.ids.driverA);
  });

  it('a stale open trip from yesterday becomes incomplete with auto_closed on the next start (red if the stale-trip auto close is removed)', async () => {
    await h.db.update(trips).set({ localDate: yesterday() }).where(eq(trips.id, first.id));
    const next = await startTrip('am');
    expect(next.id).not.toBe(first.id);
    const old = await tripRow(first.id);
    expect(old.status).toBe('incomplete');
    const auto = (await eventsOf(first.id)).filter((e) => e.eventType === 'auto_closed');
    expect(auto).toHaveLength(1);
    expect(auto[0].reason).toBe('Not closed by the driver');
    expect(auto[0].source).toBe('tap');
    // Leave the new trip for the next block.
  });
});

describe('Q393a Goal 4 and decision A (one open AM trip)', () => {
  let am: TripJson;
  beforeAll(async () => {
    const res = await driverA.get('/api/driver/trips/current');
    am = res.body.trip as TripJson;
  });

  it('a repeat mark-stop-completed adds no second stop_arrive and no second notice (red if addTripEventOnce inserts always, or notices are written on every tap)', async () => {
    const url = '/api/driver/mark-stop-completed';
    expect((await driverA.post(url).send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1, stopSequence: 1 })).status).toBe(200);
    const afterFirst = (await stopNotices()).length;
    expect(afterFirst).toBeGreaterThan(0);
    expect((await driverA.post(url).send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1, stopSequence: 1 })).status).toBe(200);
    expect((await stopNotices()).length).toBe(afterFirst);
    const arrive = (await eventsOf(am.id)).filter((e) => e.eventType === 'stop_arrive');
    expect(arrive).toHaveLength(1);
    expect(arrive[0].routeStopId).toBe(h.ids.stopA1);
    expect(arrive[0].placeName).toBe('A-Stop-1');
    expect(arrive[0].plannedOrder).toBe(1);
  });

  it('stop-departure stamps once (departed, then already) and adds one stop_depart', async () => {
    const url = '/api/driver/stop-departure';
    const a = await driverA.post(url).send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1 });
    expect(a.status).toBe(200);
    expect(a.body).toEqual({ success: true, result: 'departed' });
    const b = await driverA.post(url).send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1 });
    expect(b.body).toEqual({ success: true, result: 'already' });
    expect((await eventsOf(am.id)).filter((e) => e.eventType === 'stop_depart')).toHaveLength(1);
  });

  it('stop-departure before any arrival at that stop gives 409 NOT_ARRIVED', async () => {
    const res = await driverA.post('/api/driver/stop-departure').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA2 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NOT_ARRIVED');
  });

  it('stop-skip saves a stop_skip once; a school not on the route gives 404', async () => {
    const res = await driverA.post('/api/driver/stop-skip').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA2 });
    expect(res.status).toBe(200);
    expect(res.body.event.eventType).toBe('stop_skip');
    expect(res.body.event.placeName).toBe('A-Stop-2');
    const again = await driverA.post('/api/driver/stop-skip').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA2 });
    expect(again.body.event.id).toBe(res.body.event.id);
    expect((await eventsOf(am.id)).filter((e) => e.eventType === 'stop_skip')).toHaveLength(1);
    expect((await driverA.post('/api/driver/stop-skip').send({ routeId: h.ids.routeA, schoolId: h.ids.schoolB })).status).toBe(404);
  });

  it('school arrival adds school_arrive to the AM trip', async () => {
    expect((await driverA.post('/api/driver-school-arrival').send({ schoolId: h.ids.schoolA })).status).toBe(200);
    expect((await eventsOf(am.id)).filter((e) => e.eventType === 'school_arrive')).toHaveLength(1);
  });
});

describe('Q393a I3 child check', () => {
  let am: TripJson;
  beforeAll(async () => {
    am = (await driverA.get('/api/driver/trips/current')).body.trip as TripJson;
  });

  it('going off duty with an open unchecked trip of today gives 409 CHILD_CHECK_REQUIRED and writes nothing (red if the I3 check in duty-status is deleted)', async () => {
    const reports = (await h.db.select().from(driverShiftReports)).length;
    const res = await driverA.patch('/api/driver/duty-status').send({ isOnDuty: false });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ code: 'CHILD_CHECK_REQUIRED', message: 'Check the bus for children first' });
    const [me] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
    expect(me.isOnDuty).toBe(true);
    expect(me.assignedRouteId).toBe(h.ids.routeA);
    expect((await h.db.select().from(driverShiftReports)).length).toBe(reports);
    expect((await tripRow(am.id)).status).toBe('open');
  });

  it('arrive-homebase with an open unchecked trip of today gives 409 CHILD_CHECK_REQUIRED and writes nothing (red if the I3 check in arrive-homebase is deleted)', async () => {
    const res = await driverA.post('/api/driver/arrive-homebase').send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CHILD_CHECK_REQUIRED');
    const [journey] = await h.db.select().from(busJourneys).where(eq(busJourneys.busId, h.ids.busA));
    expect(journey.arriveHomebaseAt).toBeNull();
    expect((await tripRow(am.id)).status).toBe('open');
  });

  it('after the child check, arrive-homebase closes the trip (arrive_homebase event, endedAt) and stamps the journey', async () => {
    const res = await driverA.post(`/api/driver/trips/${am.id}/children-checked`).send({});
    expect(res.status).toBe(200);
    expect(res.body.trip.childrenCheckedAt).toBeTruthy();
    expect(res.body.trip.childrenCheckedByName).toBeTruthy();
    expect(res.body.trip.events.map((e: EventJson) => e.eventType)).toContain('children_checked');
    expect((await driverA.post('/api/driver/arrive-homebase').send({})).status).toBe(200);
    const row = await tripRow(am.id);
    expect(row.status).toBe('closed');
    expect(row.endedAt).not.toBeNull();
    expect((await eventsOf(am.id)).filter((e) => e.eventType === 'arrive_homebase')).toHaveLength(1);
    const [journey] = await h.db.select().from(busJourneys).where(eq(busJourneys.busId, h.ids.busA));
    expect(journey.arriveHomebaseAt).not.toBeNull();
  });

  it('an open unchecked trip of an EARLIER day never blocks going off duty', async () => {
    const old = await startTrip('am');
    await h.db.update(trips).set({ localDate: yesterday() }).where(eq(trips.id, old.id));
    // Back on duty afterwards, so the next blocks still run mid-shift.
    expect((await driverA.patch('/api/driver/duty-status').send({ isOnDuty: false })).status).toBe(200);
    await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date(), assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
    await h.db.update(buses).set({ driverId: h.ids.driverA }).where(eq(buses.id, h.ids.busA));
    await h.db.update(trips).set({ status: 'incomplete' }).where(eq(trips.id, old.id));
  });
});

describe('Q393a PM trip', () => {
  it('the PM trip gets its own school_arrive although today\'s school visit already exists', async () => {
    const pm = await startTrip('pm');
    expect((await driverA.post('/api/driver-school-arrival').send({ schoolId: h.ids.schoolA })).status).toBe(200);
    const arrive = (await eventsOf(pm.id)).filter((e) => e.eventType === 'school_arrive');
    expect(arrive).toHaveLength(1);
    expect(arrive[0].schoolId).toBe(h.ids.schoolA);
  });

  it('a PM trip closes on arrive-homebase although the journey\'s homebase time was already stamped in the AM', async () => {
    const pm = (await driverA.get('/api/driver/trips/current')).body.trip as TripJson;
    const [before] = await h.db.select().from(busJourneys).where(eq(busJourneys.busId, h.ids.busA));
    expect(before.arriveHomebaseAt).not.toBeNull();
    await checkAndCloseAtHomebase(pm.id);
    expect((await eventsOf(pm.id)).filter((e) => e.eventType === 'arrive_homebase')).toHaveLength(1);
  });
});

describe('Q393a children-checked after a mid-trip route change', () => {
  it('children-checked still works after the route was reassigned mid-trip (red if an assignedRouteId check is added to children-checked)', async () => {
    const t = await startTrip('am');
    await h.db.update(users).set({ assignedRouteId: routeA2 }).where(eq(users.id, h.ids.driverA));
    try {
      const res = await driverA.post(`/api/driver/trips/${t.id}/children-checked`).send({});
      expect(res.status).toBe(200);
      expect(res.body.trip.childrenCheckedAt).toBeTruthy();
    } finally {
      await h.db.update(users).set({ assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
    }
    // A second check changes nothing (already).
    const again = await driverA.post(`/api/driver/trips/${t.id}/children-checked`).send({});
    expect(again.status).toBe(200);
    expect((await eventsOf(t.id)).filter((e) => e.eventType === 'children_checked')).toHaveLength(1);
  });
});

describe('Q393a late-event (I4)', () => {
  let open: TripJson;
  let startedAt: Date;
  beforeAll(async () => {
    open = (await driverA.get('/api/driver/trips/current')).body.trip as TripJson;
    startedAt = (await tripRow(open.id)).startedAt;
  });
  const body = (occurredAt: Date) => ({
    eventType: 'stop_arrive',
    routeStopId: h.ids.stopA2,
    occurredAt: occurredAt.toISOString(),
    reason: 'Forgot to tap',
  });

  it('refuses a time before the trip start (400)', async () => {
    const res = await driverA.post(`/api/driver/trips/${open.id}/late-event`).send(body(new Date(startedAt.getTime() - 60_000)));
    expect(res.status).toBe(400);
  });

  it('refuses a future time (400)', async () => {
    const res = await driverA.post(`/api/driver/trips/${open.id}/late-event`).send(body(new Date(Date.now() + 10 * 60_000)));
    expect(res.status).toBe(400);
  });

  it('refuses a reason under 3 characters and a school field on a stop event (400)', async () => {
    const short = { ...body(new Date()), reason: 'x' };
    expect((await driverA.post(`/api/driver/trips/${open.id}/late-event`).send(short)).status).toBe(400);
    const mixed = { ...body(new Date()), schoolId: h.ids.schoolA };
    expect((await driverA.post(`/api/driver/trips/${open.id}/late-event`).send(mixed)).status).toBe(400);
  });

  it('adds a late_driver row with the reason (201) and never changes another row', async () => {
    const beforeRows = await eventsOf(open.id);
    const res = await driverA.post(`/api/driver/trips/${open.id}/late-event`).send(body(new Date()));
    expect(res.status).toBe(201);
    expect(res.body.event.source).toBe('late_driver');
    expect(res.body.event.reason).toBe('Forgot to tap');
    const afterRows = await eventsOf(open.id);
    expect(afterRows).toHaveLength(beforeRows.length + 1);
    for (const row of beforeRows) expect(afterRows.find((r) => r.id === row.id)).toEqual(row);
  });

  it('refuses a trip of yesterday with 409 NOT_TODAY (red if the localDate = today check is dropped)', async () => {
    const start = new Date(Date.now() - 26 * 3_600_000);
    const [old] = await h.db.insert(trips).values({
      companyId: h.ids.companyA,
      driverId: h.ids.driverA,
      routeId: h.ids.routeA,
      run: 'pm',
      localDate: yesterday(),
      startedAt: start,
      status: 'closed',
    }).returning();
    const res = await driverA.post(`/api/driver/trips/${old.id}/late-event`).send(body(new Date(start.getTime() + 60_000)));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NOT_TODAY');
    expect(await eventsOf(old.id)).toHaveLength(0);
  });
});

describe('Q393a another company\'s trip', () => {
  let foreignTrip: string;
  beforeAll(async () => {
    // A company-B trip row whose driver id and route are the caller's (bad
    // data), so only the company check stands between the caller and it.
    const [t] = await h.db.insert(trips).values({
      companyId: h.ids.companyB,
      driverId: h.ids.driverA,
      routeId: h.ids.routeA,
      run: 'am',
      localDate: today(),
      startedAt: new Date(Date.now() - 3_600_000),
      status: 'closed',
    }).returning();
    foreignTrip = t.id;
  });

  it('children-checked on another company\'s trip gives 404 (red if the trip.companyId !== user.companyId check is deleted)', async () => {
    const res = await driverA.post(`/api/driver/trips/${foreignTrip}/children-checked`).send({});
    expect(res.status).toBe(404);
    expect(await eventsOf(foreignTrip)).toHaveLength(0);
  });

  it('late-event on another company\'s trip gives 404 (red if the company check in callerTrip is deleted)', async () => {
    const res = await driverA.post(`/api/driver/trips/${foreignTrip}/late-event`).send({
      eventType: 'stop_arrive',
      routeStopId: h.ids.stopA2,
      occurredAt: new Date(Date.now() - 60_000).toISOString(),
      reason: 'Forgot to tap',
    });
    expect(res.status).toBe(404);
    expect(await eventsOf(foreignTrip)).toHaveLength(0);
  });
});

describe('Q393a admin close (5b)', () => {
  let open: TripJson;
  beforeAll(async () => {
    open = (await driverA.get('/api/driver/trips/current')).body.trip as TripJson;
  });

  it('an admin of another company gets 404 and nothing changes (red if the trip.companyId !== user.companyId check is deleted)', async () => {
    const res = await adminB.post(`/api/admin/trips/${open.id}/close`).send({ reason: 'Phone died' });
    expect(res.status).toBe(404);
    expect((await tripRow(open.id)).status).toBe('open');
  });

  it('a driver or an impersonating master gets 403', async () => {
    expect((await driverA.post(`/api/admin/trips/${open.id}/close`).send({ reason: 'Phone died' })).status).toBe(403);
    expect((await master.post(`/api/admin/trips/${open.id}/close`).send({ reason: 'Phone died' })).status).toBe(403);
  });

  it('the school\'s admin closes it as incomplete with an admin_fix auto_closed and the reason; a closed trip gives 409', async () => {
    const res = await adminA.post(`/api/admin/trips/${open.id}/close`).send({ reason: 'Phone died' });
    expect(res.status).toBe(200);
    expect(res.body.trip.status).toBe('incomplete');
    const fix = (await eventsOf(open.id)).filter((e) => e.eventType === 'auto_closed');
    expect(fix).toHaveLength(1);
    expect(fix[0].source).toBe('admin_fix');
    expect(fix[0].reason).toBe('Phone died');
    expect(fix[0].recordedById).toBe(h.ids.adminA);
    expect((await adminA.post(`/api/admin/trips/${open.id}/close`).send({ reason: 'Phone died' })).status).toBe(409);
    expect((await driverA.get('/api/driver/trips/current')).body).toEqual({ trip: null, currentRun: expect.stringMatching(/^(am|pm)$/), today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  });
});

// Q393f. On entry driverA (on duty, routeA, busA) has no open trip.
async function insertTrip(values: Partial<typeof trips.$inferInsert> & { driverId: string }): Promise<Trip> {
  const [t] = await h.db.insert(trips).values({
    companyId: h.ids.companyA,
    routeId: h.ids.routeA,
    run: 'am',
    localDate: today(),
    startedAt: new Date(Date.now() - 3_600_000),
    status: 'open',
    ...values,
  }).returning();
  return t;
}
const endTrip = (id: string) => h.db.update(trips).set({ status: 'incomplete' }).where(eq(trips.id, id));

describe('Q393f I1: an open trip of an earlier day is not current', () => {
  let old: Trip;
  beforeAll(async () => {
    expect(await openTrips()).toHaveLength(0);
    old = await insertTrip({ driverId: h.ids.driverA, localDate: yesterday(), startedAt: new Date(Date.now() - 26 * 3_600_000) });
  });
  afterAll(async () => { await endTrip(old.id); });

  it('trips/current gives null (red if todaysOpenTrip stops comparing localDate with today)', async () => {
    const res = await driverA.get('/api/driver/trips/current');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ trip: null, currentRun: expect.stringMatching(/^(am|pm)$/), today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  });

  it('mark-stop-completed adds no event to it (red if appendToOpenTrip uses any open trip)', async () => {
    const res = await driverA.post('/api/driver/mark-stop-completed').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1, stopSequence: 1 });
    expect(res.status).toBe(200);
    expect(await eventsOf(old.id)).toHaveLength(0);
  });

  it('stop-skip gives 409 NO_TRIP (red if stop-skip uses any open trip)', async () => {
    const res = await driverA.post('/api/driver/stop-skip').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA2 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NO_TRIP');
    expect(await eventsOf(old.id)).toHaveLength(0);
  });

  it('children-checked gives 409 NOT_TODAY (red if the children-checked localDate check is deleted)', async () => {
    const res = await driverA.post(`/api/driver/trips/${old.id}/children-checked`).send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NOT_TODAY');
    expect((await tripRow(old.id)).childrenCheckedAt).toBeNull();
    expect(await eventsOf(old.id)).toHaveLength(0);
  });
});

describe('Q393f a route change mid-trip', () => {
  let t: TripJson;
  beforeAll(async () => {
    t = await startTrip('am');
    await h.db.update(users).set({ assignedRouteId: routeA2 }).where(eq(users.id, h.ids.driverA));
  });
  afterAll(async () => {
    await h.db.update(users).set({ assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
    await endTrip(t.id);
  });

  it('a stop of another route adds no event to today\'s trip (red if the stop.routeId !== trip.routeId match in appendToOpenTrip is deleted)', async () => {
    const res = await driverA.post('/api/driver/mark-stop-completed').send({ routeId: routeA2, routeStopId: stopA2x, stopSequence: 1 });
    expect(res.status).toBe(200);
    expect((await eventsOf(t.id)).filter((e) => e.routeStopId === stopA2x)).toHaveLength(0);
  });

  it('late-event on a trip whose route is not the assigned one gives 404 (red if trip.routeId !== user.assignedRouteId in late-event is deleted)', async () => {
    const before = (await eventsOf(t.id)).length;
    const res = await driverA.post(`/api/driver/trips/${t.id}/late-event`).send({
      eventType: 'stop_arrive',
      routeStopId: h.ids.stopA2,
      occurredAt: new Date().toISOString(),
      reason: 'Forgot to tap',
    });
    expect(res.status).toBe(404);
    expect(await eventsOf(t.id)).toHaveLength(before);
  });
});

describe('Q393f another same-company driver\'s trip', () => {
  let other: Trip;
  beforeAll(async () => {
    expect(await openTrips()).toHaveLength(0);
    other = await insertTrip({ driverId: h.ids.driverA2 });
  });
  afterAll(async () => { await endTrip(other.id); });

  it('children-checked gives 404 (red if found.trip.driverId !== user.id in children-checked is deleted)', async () => {
    const res = await driverA.post(`/api/driver/trips/${other.id}/children-checked`).send({});
    expect(res.status).toBe(404);
    expect((await tripRow(other.id)).childrenCheckedAt).toBeNull();
  });

  it('late-event gives 404 (red if the driverId check in callerTrip is deleted)', async () => {
    const res = await driverA.post(`/api/driver/trips/${other.id}/late-event`).send({
      eventType: 'stop_arrive',
      routeStopId: h.ids.stopA2,
      occurredAt: new Date(Date.now() - 60_000).toISOString(),
      reason: 'Forgot to tap',
    });
    expect(res.status).toBe(404);
    expect(await eventsOf(other.id)).toHaveLength(0);
  });

  it('trips/current never returns it (red if the driverId filter of readOpenTripForDriver and the driverId check in todaysOpenTrip are deleted)', async () => {
    const res = await driverA.get('/api/driver/trips/current');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ trip: null, currentRun: expect.stringMatching(/^(am|pm)$/), today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  });
});

describe('Q393f admin close: no self-close', () => {
  let driverAdmin: Agent;
  let own: Trip;
  beforeAll(async () => {
    driverAdmin = await h.loginAs('driverAdminA'); // 5th login
    own = await insertTrip({ driverId: h.ids.driverAdminA });
  });
  afterAll(async () => { await endTrip(own.id); });

  it('a Driver + Admin closing their own trip gets 403 and nothing changes (red if the trip.driverId === user.id refusal is deleted)', async () => {
    const res = await driverAdmin.post(`/api/admin/trips/${own.id}/close`).send({ reason: 'Phone died' });
    expect(res.status).toBe(403);
    expect((await tripRow(own.id)).status).toBe('open');
    expect(await eventsOf(own.id)).toHaveLength(0);
    // Another admin of the school can.
    expect((await adminA.post(`/api/admin/trips/${own.id}/close`).send({ reason: 'Phone died' })).status).toBe(200);
  });
});

describe('Q393f the child check fails closed', () => {
  afterAll(() => { vi.restoreAllMocks(); });

  it('when the open-trip read fails, arrive-homebase and going off duty answer 500 and write nothing (red if a failed read counts as "no trip")', async () => {
    vi.spyOn(storage, 'readOpenTripForDriver').mockResolvedValue(null);
    const [journeyBefore] = await h.db.select().from(busJourneys).where(eq(busJourneys.busId, h.ids.busA));
    const reports = (await h.db.select().from(driverShiftReports)).length;

    const home = await driverA.post('/api/driver/arrive-homebase').send({});
    expect(home.status).toBe(500);
    expect(home.body).toEqual({ message: 'Could not check the trip. Try again.' });
    const [journeyAfter] = await h.db.select().from(busJourneys).where(eq(busJourneys.busId, h.ids.busA));
    expect(journeyAfter).toEqual(journeyBefore);

    const off = await driverA.patch('/api/driver/duty-status').send({ isOnDuty: false });
    expect(off.status).toBe(500);
    expect(off.body).toEqual({ message: 'Could not check the trip. Try again.' });
    const [me] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
    expect(me.isOnDuty).toBe(true);
    expect(me.assignedRouteId).toBe(h.ids.routeA);
    expect((await h.db.select().from(driverShiftReports)).length).toBe(reports);
  });
});

// Q393h. On entry driverA (on duty, routeA, busA) has no open trip.
describe('Q393h closing at homebase never closes an earlier day\'s trip', () => {
  let old: Trip;
  beforeAll(async () => {
    expect(await openTrips()).toHaveLength(0);
    old = await insertTrip({
      driverId: h.ids.driverA,
      localDate: yesterday(),
      startedAt: new Date(Date.now() - 26 * 3_600_000),
      childrenCheckedAt: new Date(Date.now() - 25 * 3_600_000),
    });
  });
  afterAll(async () => { await endTrip(old.id); });

  it('after arrive-homebase yesterday\'s checked trip is still open with no arrive_homebase (red if closeOpenTripAtHomebase reads any day\'s open trip)', async () => {
    expect((await driverA.post('/api/driver/arrive-homebase').send({})).status).toBe(200);
    expect((await tripRow(old.id)).status).toBe('open');
    expect((await eventsOf(old.id)).filter((e) => e.eventType === 'arrive_homebase')).toHaveLength(0);
  });

  it('after going off duty yesterday\'s checked trip is still open with no arrive_homebase (red if closeOpenTripAtHomebase reads any day\'s open trip)', async () => {
    try {
      expect((await driverA.patch('/api/driver/duty-status').send({ isOnDuty: false })).status).toBe(200);
      expect((await tripRow(old.id)).status).toBe('open');
      expect((await eventsOf(old.id)).filter((e) => e.eventType === 'arrive_homebase')).toHaveLength(0);
    } finally {
      // Back on duty, so the next blocks still run mid-shift.
      await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date(), assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
      await h.db.update(buses).set({ driverId: h.ids.driverA }).where(eq(buses.id, h.ids.busA));
    }
  });
});

describe('Q393h today\'s trip at homebase, and a missed time inside the trip', () => {
  let t: TripJson;
  let startedAt: Date;
  let endedAt: Date;
  beforeAll(async () => {
    expect(await openTrips()).toHaveLength(0);
    t = await startTrip('am');
  });

  it('today\'s checked open trip still closes at arrive-homebase', async () => {
    await checkAndCloseAtHomebase(t.id);
    expect((await eventsOf(t.id)).filter((e) => e.eventType === 'arrive_homebase')).toHaveLength(1);
    // A run of an hour that ended half an hour ago.
    startedAt = new Date(Date.now() - 90 * 60_000);
    endedAt = new Date(Date.now() - 30 * 60_000);
    await h.db.update(trips).set({ startedAt, endedAt }).where(eq(trips.id, t.id));
  });

  const late = (at: Date) => ({
    eventType: 'stop_arrive',
    routeStopId: h.ids.stopA2,
    occurredAt: at.toISOString(),
    reason: 'Forgot to tap',
  });

  it('late-event on today\'s closed trip with a time after endedAt gives 400 and adds no row (red if the endedAt limit is dropped)', async () => {
    const before = (await eventsOf(t.id)).length;
    const res = await driverA.post(`/api/driver/trips/${t.id}/late-event`).send(late(new Date(endedAt.getTime() + 10 * 60_000)));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: 'TIME_OUTSIDE_TRIP', message: 'The time must be between the trip start and its end' });
    expect(await eventsOf(t.id)).toHaveLength(before);
  });

  it('late-event on today\'s closed trip with a time between start and end gives 201', async () => {
    const res = await driverA.post(`/api/driver/trips/${t.id}/late-event`).send(late(new Date(startedAt.getTime() + 10 * 60_000)));
    expect(res.status).toBe(201);
    expect(res.body.event.source).toBe('late_driver');
  });
});

describe('Q393h no silent UTC day', () => {
  afterAll(() => { vi.restoreAllMocks(); });

  it('trips/start with the company row missing gives 500 and writes no trip (red if a missing company falls back to UTC)', async () => {
    expect(await openTrips()).toHaveLength(0);
    const before = (await h.db.select().from(trips).where(eq(trips.driverId, h.ids.driverA))).length;
    vi.spyOn(storage, 'getCompanyById').mockResolvedValue(undefined);
    const res = await driverA.post('/api/driver/trips/start').send({ routeId: h.ids.routeA, run: 'am' });
    vi.restoreAllMocks();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to start the trip' });
    expect(await h.db.select().from(trips).where(eq(trips.driverId, h.ids.driverA))).toHaveLength(before);
  });
});

// Q393l. On entry driverA (on duty, routeA, busA) has no open trip.
const lateBody = (at: Date) => ({
  eventType: 'stop_arrive',
  routeStopId: h.ids.stopA2,
  occurredAt: at.toISOString(),
  reason: 'Forgot to tap',
});
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

describe('Q393l every close sets the end time', () => {
  it('the admin close sets endedAt, and a late-event after the close gives 400 TIME_OUTSIDE_TRIP with no row (red if endedAt is dropped from closeTripIncomplete)', async () => {
    expect(await openTrips()).toHaveLength(0);
    const t = await startTrip('am');
    expect((await adminA.post(`/api/admin/trips/${t.id}/close`).send({ reason: 'Phone died' })).status).toBe(200);
    const row = await tripRow(t.id);
    expect(row.status).toBe('incomplete');
    expect(row.endedAt).not.toBeNull();
    await pause(20);
    const before = (await eventsOf(t.id)).length;
    const res = await driverA.post(`/api/driver/trips/${t.id}/late-event`).send(lateBody(new Date()));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: 'TIME_OUTSIDE_TRIP', message: 'The time must be between the trip start and its end' });
    expect(await eventsOf(t.id)).toHaveLength(before);
  });

  it('the startTrip auto-close of yesterday\'s trip sets endedAt', async () => {
    const old = await insertTrip({ driverId: h.ids.driverA, localDate: yesterday(), startedAt: new Date(Date.now() - 26 * 3_600_000) });
    const next = await startTrip('am');
    const row = await tripRow(old.id);
    expect(row.status).toBe('incomplete');
    expect(row.endedAt).not.toBeNull();
    await endTrip(next.id);
  });

  it('late-event on a trip that is not open and has no endedAt gives 409 NOT_OPEN with no row (red if the NOT_OPEN refusal is dropped)', async () => {
    const legacy = await insertTrip({ driverId: h.ids.driverA, status: 'incomplete' });
    const res = await driverA.post(`/api/driver/trips/${legacy.id}/late-event`).send(lateBody(new Date(Date.now() - 10 * 60_000)));
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ code: 'NOT_OPEN', message: 'This trip has no end time' });
    expect(await eventsOf(legacy.id)).toHaveLength(0);
  });
});

describe('Q393l no UTC day: a missing company row', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('stop-departure gives 500 and writes nothing (red if stop-departure falls back to UTC)', async () => {
    const before = await h.db.select().from(routeStopCompletions).where(eq(routeStopCompletions.driverId, h.ids.driverA));
    vi.spyOn(storage, 'getCompanyById').mockResolvedValue(undefined);
    const res = await driverA.post('/api/driver/stop-departure').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1 });
    vi.restoreAllMocks();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to record the departure' });
    expect(await h.db.select().from(routeStopCompletions).where(eq(routeStopCompletions.driverId, h.ids.driverA))).toEqual(before);
  });

  it('late-event gives 500 and writes nothing (red if the late-event company check is deleted)', async () => {
    const t = await insertTrip({ driverId: h.ids.driverA });
    try {
      vi.spyOn(storage, 'getCompanyById').mockResolvedValue(undefined);
      const res = await driverA.post(`/api/driver/trips/${t.id}/late-event`).send(lateBody(new Date(Date.now() - 10 * 60_000)));
      vi.restoreAllMocks();
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Failed to add the time' });
      expect(await eventsOf(t.id)).toHaveLength(0);
    } finally {
      await endTrip(t.id);
    }
  });
});

describe('Q393l going off duty closes the trip only after the duty update', () => {
  afterAll(async () => {
    vi.restoreAllMocks();
    await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date(), assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
    await h.db.update(buses).set({ driverId: h.ids.driverA }).where(eq(buses.id, h.ids.busA));
  });

  it('when the duty update fails, today\'s checked trip stays open (red if the close runs before updateDriverProfile)', async () => {
    expect(await openTrips()).toHaveLength(0);
    const t = await startTrip('am');
    expect((await driverA.post(`/api/driver/trips/${t.id}/children-checked`).send({})).status).toBe(200);
    vi.spyOn(storage, 'updateDriverProfile').mockResolvedValue(undefined);
    const res = await driverA.patch('/api/driver/duty-status').send({ isOnDuty: false });
    vi.restoreAllMocks();
    expect(res.status).toBe(404);
    expect((await tripRow(t.id)).status).toBe('open');
    expect((await eventsOf(t.id)).filter((e) => e.eventType === 'arrive_homebase')).toHaveLength(0);
    await endTrip(t.id);
  });
});

describe('Q393l an event is added only to an open trip', () => {
  it('addTripEventOnce on a trip that is not open gives not_open and adds no row (red if the status check in addTripEventOnce is dropped)', async () => {
    const closed = await insertTrip({ driverId: h.ids.driverA, status: 'closed', endedAt: new Date() });
    const res = await storage.addTripEventOnce(closed.id, 'stop_skip', { routeStopId: h.ids.stopA2 }, { source: 'tap' });
    expect(res).toEqual({ result: 'not_open' });
    expect(await eventsOf(closed.id)).toHaveLength(0);
  });
});

describe('Q393l the missed-time cap, codes and the 23505 fallback', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('late-event with 100 late_driver rows already on the trip gives 409 TOO_MANY with no row (red if the 100-row cap is dropped)', async () => {
    expect(await openTrips()).toHaveLength(0);
    const t = await startTrip('am');
    try {
      const at = new Date((await tripRow(t.id)).startedAt.getTime() + 1_000);
      await h.db.insert(tripEvents).values(Array.from({ length: 100 }, () => ({
        tripId: t.id,
        companyId: h.ids.companyA,
        eventType: 'stop_arrive',
        routeStopId: h.ids.stopA2,
        occurredAt: at,
        source: 'late_driver',
        reason: 'Seeded',
      })));
      const before = (await eventsOf(t.id)).length;
      await pause(20);
      const res = await driverA.post(`/api/driver/trips/${t.id}/late-event`).send(lateBody(new Date()));
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ code: 'TOO_MANY', message: 'Too many missed times on this trip' });
      expect(await eventsOf(t.id)).toHaveLength(before);
    } finally {
      await endTrip(t.id);
    }
  });

  it('two parallel late-events at 99 late_driver rows give exactly 100 rows, one 201 and one 409 TOO_MANY (red if the cap is counted outside the trip lock)', async () => {
    expect(await openTrips()).toHaveLength(0);
    const t = await startTrip('am');
    try {
      const at = new Date((await tripRow(t.id)).startedAt.getTime() + 1_000);
      await h.db.insert(tripEvents).values(Array.from({ length: 99 }, () => ({
        tripId: t.id,
        companyId: h.ids.companyA,
        eventType: 'stop_arrive',
        routeStopId: h.ids.stopA2,
        occurredAt: at,
        source: 'late_driver',
        reason: 'Seeded',
      })));
      await pause(20);
      const body = lateBody(new Date());
      // Both posts are held where the guarded write starts its transaction
      // until both have arrived, so they truly overlap: anything counted
      // before the trip lock would see 99 in both.
      const realTx = db.transaction.bind(db);
      let arrived = 0;
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const fallback = setTimeout(() => release(), 3_000);
      vi.spyOn(db, 'transaction').mockImplementation(async (...args: Parameters<typeof db.transaction>) => {
        arrived += 1;
        if (arrived >= 2) release();
        await gate;
        return realTx(...args);
      });
      const replies = await Promise.all([
        driverA.post(`/api/driver/trips/${t.id}/late-event`).send(body),
        driverA.post(`/api/driver/trips/${t.id}/late-event`).send(body),
      ]);
      clearTimeout(fallback);
      vi.restoreAllMocks();
      expect(arrived).toBe(2);
      expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
      expect((await eventsOf(t.id)).filter((e) => e.source === 'late_driver')).toHaveLength(100);
    } finally {
      vi.restoreAllMocks();
      await endTrip(t.id);
    }
  });

  it('two parallel late-events held after the count and before the insert give exactly 100 rows, the insert reached once (red if pg_advisory_xact_lock is dropped from addTripEventGuarded)', async () => {
    expect(await openTrips()).toHaveLength(0);
    const t = await startTrip('am');
    type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
    type EventRow = typeof tripEvents.$inferInsert;
    let atInsert = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fallback = setTimeout(() => release(), 800);
    // Wraps ONLY tx.insert(...).values(...).returning(): the chain the guarded
    // write uses, after its count. Everything else passes straight through.
    const holdInsert = (tx: Tx): Tx => new Proxy(tx, {
      get(target, prop, receiver) {
        if (prop !== 'insert') return Reflect.get(target, prop, receiver);
        return (table: typeof tripEvents) => ({
          values: (v: EventRow) => ({
            returning: async () => {
              atInsert += 1;
              if (atInsert >= 2) release();
              await gate;
              return target.insert(table).values(v).returning();
            },
          }),
        });
      },
    });
    try {
      const at = new Date((await tripRow(t.id)).startedAt.getTime() + 1_000);
      await h.db.insert(tripEvents).values(Array.from({ length: 99 }, () => ({
        tripId: t.id,
        companyId: h.ids.companyA,
        eventType: 'stop_arrive',
        routeStopId: h.ids.stopA2,
        occurredAt: at,
        source: 'late_driver',
        reason: 'Seeded',
      })));
      await pause(20);
      const body = lateBody(new Date());
      const realTx = db.transaction.bind(db);
      vi.spyOn(db, 'transaction').mockImplementation(async (...args: Parameters<typeof db.transaction>) => {
        const [cb, config] = args;
        return realTx((tx) => cb(holdInsert(tx)), config);
      });
      const replies = await Promise.all([
        driverA.post(`/api/driver/trips/${t.id}/late-event`).send(body),
        driverA.post(`/api/driver/trips/${t.id}/late-event`).send(body),
      ]);
      vi.restoreAllMocks();
      expect(atInsert).toBe(1);
      expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
      expect((await eventsOf(t.id)).filter((e) => e.source === 'late_driver')).toHaveLength(100);
    } finally {
      clearTimeout(fallback);
      release();
      vi.restoreAllMocks();
      await endTrip(t.id);
    }
  });

  it('a bad trips/start body gives 400 with code BAD_INPUT', async () => {
    const res = await driverA.post('/api/driver/trips/start').send({ routeId: h.ids.routeA, run: 'noon' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('BAD_INPUT');
  });

  it('startTrip\'s 23505 fallback with a failed open-trip read gives null and never starts a trip (red if a failed read counts as "no trip")', async () => {
    expect(await openTrips()).toHaveLength(0);
    const before = (await h.db.select().from(trips).where(eq(trips.driverId, h.ids.driverA))).length;
    vi.spyOn(db, 'transaction').mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: '23505' }));
    vi.spyOn(storage, 'readOpenTripForDriver').mockResolvedValue(null);
    const res = await storage.startTrip({
      companyId: h.ids.companyA,
      driverId: h.ids.driverA,
      driverName: null,
      busId: null,
      busNumber: null,
      routeId: h.ids.routeA,
      routeName: null,
      run: 'am',
      localDate: today(),
    });
    vi.restoreAllMocks();
    expect(res).toBeNull();
    expect(await h.db.select().from(trips).where(eq(trips.driverId, h.ids.driverA))).toHaveLength(before);
  });
});

describe('Q393a decision J: clear-company keeps trip records', () => {
  it('a company with a trip row is refused by clear-company (dry run and execute) and nothing is deleted', async () => {
    const count = async () => ({
      students: (await h.db.select().from(students).where(eq(students.companyId, h.ids.companyA))).length,
      users: (await h.db.select().from(users).where(eq(users.companyId, h.ids.companyA))).length,
      trips: (await h.db.select().from(trips).where(eq(trips.companyId, h.ids.companyA))).length,
      events: (await h.db.select().from(tripEvents).where(eq(tripEvents.companyId, h.ids.companyA))).length,
    });
    const before = await count();
    expect(before.trips).toBeGreaterThan(0);
    for (const execute of [false, true]) {
      await expect(clearCompanyData(
        h.pool,
        { companyId: h.ids.companyA, confirmName: 'A-Company', clearBilling: false, execute },
        { log: () => {} },
      )).rejects.toThrow(TRIP_RECORD_REFUSAL);
    }
    expect(await count()).toEqual(before);
  });
});
