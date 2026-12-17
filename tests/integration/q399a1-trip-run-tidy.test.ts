// Q399a1: trip and run tidy. recordedAt of a guarded trip event is taken
// after the trip lock (item 1); the parent's stop progress uses the run of the
// open trip on the child's route, in the route's company (item 10); an office
// fix keeps the trip's start before its end (item 13). Real HTTP + real
// Postgres; company A (and B) is America/Chicago. Each title names the clause
// whose deletion turns it red; company-B rows are seeded so they are reachable.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { routeStopCompletions, tripEvents, trips } from '@shared/schema';
import { storage } from '../../server/storage';
import { tripLocalDate } from '../../server/tripDay';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const TZ = 'America/Chicago';
const DAY = '2026-05-05'; // a past day, CDT (UTC-5)

type Run = 'am' | 'pm';

let adminA: Agent;
let parentA: Agent;

beforeAll(async () => {
  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  parentA = await h.loginAs('parentA');
});

async function clearTrips(): Promise<void> {
  await h.db.delete(tripEvents);
  await h.db.delete(trips);
}

beforeEach(async () => {
  await h.db.delete(routeStopCompletions);
  await clearTrips();
});

afterEach(async () => {
  await h.db.delete(routeStopCompletions);
  await clearTrips();
});

// A trip of driverA on DAY: 07:00-08:00 CDT, or still open (no end).
async function pastTrip(open = false): Promise<{ tripId: string; departId: string; arriveId: string | null }> {
  const A = h.ids.companyA;
  const [trip] = await h.db.insert(trips).values({
    companyId: A,
    driverId: h.ids.driverA,
    routeId: h.ids.routeA,
    run: 'am',
    localDate: DAY,
    startedAt: new Date(`${DAY}T12:00:00Z`),
    endedAt: open ? null : new Date(`${DAY}T13:00:00Z`),
    status: open ? 'open' : 'closed',
  }).returning({ id: trips.id });
  const [depart] = await h.db.insert(tripEvents).values({
    tripId: trip.id, companyId: A, eventType: 'depart_homebase', occurredAt: new Date(`${DAY}T12:00:00Z`), source: 'tap',
  }).returning({ id: tripEvents.id });
  let arriveId: string | null = null;
  if (!open) {
    const [arrive] = await h.db.insert(tripEvents).values({
      tripId: trip.id, companyId: A, eventType: 'arrive_homebase', occurredAt: new Date(`${DAY}T13:00:00Z`), source: 'tap',
    }).returning({ id: tripEvents.id });
    arriveId = arrive.id;
  }
  return { tripId: trip.id, departId: depart.id, arriveId };
}

const fix = (tripId: string, replacesEventId: string, occurredAt: string) =>
  adminA.post(`/api/admin/trips/${tripId}/events`).send({ replacesEventId, occurredAt, reason: 'Clock was off' });
const eventCount = async (tripId: string) => (await h.db.select().from(tripEvents).where(eq(tripEvents.tripId, tripId))).length;

describe('Q399a1 item 1: recordedAt after the trip lock', () => {
  it('two office fixes of the start in a row: the second has recordedAt >= the first, and the trip start is the second', async () => {
    const { tripId, departId } = await pastTrip();
    const first = await fix(tripId, departId, `${DAY}T11:50:00Z`);
    expect(first.status).toBe(201);
    const second = await fix(tripId, departId, `${DAY}T11:55:00Z`);
    expect(second.status).toBe(201);
    expect(Date.parse(second.body.event.recordedAt)).toBeGreaterThanOrEqual(Date.parse(first.body.event.recordedAt));
    const detail = await adminA.get(`/api/reports/trips/${tripId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.trip.startedAt).toBe(`${DAY}T11:55:00.000Z`);
  });

  it('a fix that waited on the trip lock is stamped after the lock was released (red if recordedAt falls back to the transaction-start column default)', async () => {
    const { tripId, departId } = await pastTrip();
    let releasedAt = 0;
    let pending: ReturnType<typeof storage.addTripEventGuarded> | undefined;
    await h.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`trip-events:${tripId}`}))`);
      pending = storage.addTripEventGuarded(tripId, h.ids.companyA, 'depart_homebase', {
        routeStopId: null, schoolId: null, placeName: null, plannedOrder: null,
        occurredAt: new Date(`${DAY}T11:40:00Z`), recordedById: h.ids.adminA, recordedByName: 'Test Admin',
        source: 'admin_fix', reason: 'Clock was off', replacesEventId: departId,
      });
      await new Promise((r) => setTimeout(r, 300));
      releasedAt = Date.now();
    });
    const result = await pending;
    expect(result?.result).toBe('added');
    if (result?.result !== 'added') return;
    expect(result.event.recordedAt.getTime()).toBeGreaterThanOrEqual(releasedAt);
  });
});

describe('Q399a1 item 10: parent stop progress uses the open trip\'s run', () => {
  async function openTripOn(run: Run, companyId: string, driverId: string, startedAt: Date = new Date(Date.now() - 60_000)): Promise<void> {
    await h.db.insert(trips).values({
      companyId,
      driverId,
      routeId: h.ids.routeA,
      run,
      localDate: tripLocalDate(TZ),
      startedAt,
    });
  }
  async function completion(run: Run): Promise<void> {
    const at = new Date();
    await h.db.insert(routeStopCompletions).values({
      companyId: h.ids.companyA, routeStopId: h.ids.stopA1, routeId: h.ids.routeA, driverId: h.ids.driverA, busId: h.ids.busA,
      stopSequence: 1, completionDate: at, arrivedAt: at, run,
    });
  }
  const progress = () => parentA.get(`/api/parent/stop-progress/${h.ids.studentA}`);

  it('an open AM trip on route A and an AM completion → the parent sees it whatever the clock; with a PM trip instead, it is no longer counted (red if the handler uses the clock run)', async () => {
    await openTripOn('am', h.ids.companyA, h.ids.driverA);
    await completion('am');
    const am = await progress();
    expect(am.status).toBe(200);
    expect(am.body.hasArrived).toBe(true);
    expect(am.body.completedStopsCount).toBe(1);

    await clearTrips();
    await openTripOn('pm', h.ids.companyA, h.ids.driverA);
    const pm = await progress();
    expect(pm.status).toBe(200);
    expect(pm.body.hasArrived).toBe(false);
    expect(pm.body.completedStopsCount).toBe(0);
  });

  it('X-1: a company-B open trip seeded with company A\'s route id does not change company A\'s parent\'s run (red if getOpenTripRunForRoute drops eq(trips.companyId, companyId))', async () => {
    // Q56b: clock-free. Company A's AM trip, then a NEWER company-B PM trip on
    // route A's id: without the company filter the newest (B, PM) wins.
    await openTripOn('am', h.ids.companyA, h.ids.driverA, new Date(Date.now() - 120_000));
    await openTripOn('pm', h.ids.companyB, h.ids.driverB, new Date(Date.now() - 60_000));
    await completion('am');
    const res = await progress();
    expect(res.status).toBe(200);
    expect(res.body.hasArrived).toBe(true);
    expect(res.body.completedStopsCount).toBe(1);
  });
});

describe('Q399a1 item 13: an office fix keeps the start before the end', () => {
  it('a start fixed after the end → 400 TIME_ORDER and no new row (red if the TIME_ORDER check is removed)', async () => {
    const { tripId, departId } = await pastTrip();
    const before = await eventCount(tripId);
    const res = await fix(tripId, departId, `${DAY}T13:30:00Z`);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: 'TIME_ORDER', message: 'The start must be before the end' });
    expect(await eventCount(tripId)).toBe(before);
    // Equal to the end is refused too.
    expect((await fix(tripId, departId, `${DAY}T13:00:00Z`)).status).toBe(400);
    expect(await eventCount(tripId)).toBe(before);
  });

  it('an end fixed before the start → 400 TIME_ORDER and no new row', async () => {
    const { tripId, arriveId } = await pastTrip();
    const before = await eventCount(tripId);
    const res = await fix(tripId, arriveId!, `${DAY}T11:30:00Z`);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('TIME_ORDER');
    expect((await fix(tripId, arriveId!, `${DAY}T12:00:00Z`)).status).toBe(400);
    expect(await eventCount(tripId)).toBe(before);
  });

  it('the check uses the effective (fixed) end: after the end is fixed to 07:30, a start at 07:45 → 400', async () => {
    const { tripId, departId, arriveId } = await pastTrip();
    expect((await fix(tripId, arriveId!, `${DAY}T12:30:00Z`)).status).toBe(201);
    expect((await fix(tripId, departId, `${DAY}T12:45:00Z`)).status).toBe(400);
  });

  it('a valid start fix → 201', async () => {
    const { tripId, departId } = await pastTrip();
    expect((await fix(tripId, departId, `${DAY}T11:50:00Z`)).status).toBe(201);
  });

  it('a start fix on an open trip (no end) → 201', async () => {
    const { tripId, departId } = await pastTrip(true);
    expect((await fix(tripId, departId, `${DAY}T14:00:00Z`)).status).toBe(201);
  });
});
