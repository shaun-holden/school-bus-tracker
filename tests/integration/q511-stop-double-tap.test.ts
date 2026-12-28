// Q511 (Q451 gap 3): POST /api/driver/mark-stop-completed saves one arrival
// per tap only when there is no open one. A repeat tap (same driver, stop,
// route, day and run, no departure yet) returns that row and adds nothing, so
// the first arrival time stays and the parents' notice goes out once. Every
// other case still adds a row: another driver (a cover), a new arrival after the
// bus departed, another run. Two departures at once: exactly one is departed.
// Real HTTP + real Postgres. Logins: 2 (cap 8).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { buses, routeStopCompletions, systemNotifications, tripEvents, trips, users } from '@shared/schema';
import { tripLocalDate } from '../../server/tripDay';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const TZ = 'America/Chicago'; // company A's zone in the seed
const STOP = '/api/driver/mark-stop-completed';
const LEFT = '/api/driver/stop-departure';

type Run = 'am' | 'pm';
type Completion = { id: string; arrivedAt: string; driverId: string; run: string | null };

let driverA: Agent;
let driverA2: Agent;
let driverA2Id = ''; // a second company-A driver with a password (the cover)
let busA2 = '';
let before: Record<string, typeof users.$inferSelect> = {};

const tap = (agent: Agent) => agent.post(STOP).send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1, stopSequence: 1 });
const leave = (agent: Agent) => agent.post(LEFT).send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1 });
const both = <T>(f: () => Promise<T>) => Promise.all([f(), f()]);

/** One open trip today for each driver, in the given run (sets the run every tap uses). */
async function openTrips(runA: Run, runA2: Run): Promise<void> {
  await h.db.delete(tripEvents);
  await h.db.delete(trips);
  const startedAt = new Date(Date.now() - 60_000);
  await h.db.insert(trips).values([
    { companyId: h.ids.companyA, driverId: h.ids.driverA, routeId: h.ids.routeA, run: runA, localDate: tripLocalDate(TZ), startedAt },
    { companyId: h.ids.companyA, driverId: driverA2Id, routeId: h.ids.routeA, run: runA2, localDate: tripLocalDate(TZ), startedAt },
  ]);
}

const rowsOf = async (driverId: string, run?: Run) =>
  (await h.db.select().from(routeStopCompletions).where(and(
    eq(routeStopCompletions.routeStopId, h.ids.stopA1),
    eq(routeStopCompletions.driverId, driverId),
  ))).filter((r) => run === undefined || r.run === run);

const stopNoticesToParentA = async () =>
  (await h.db.select().from(systemNotifications).where(and(
    eq(systemNotifications.recipientId, h.ids.parentA),
    eq(systemNotifications.title, 'Bus Arrived at Stop'),
  ))).length;

beforeAll(async () => {
  driverA2Id = await insertUser(
    { email: 'q511-cover-driver@sbt.test', firstName: 'A-Cover', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA, assignedRouteId: h.ids.routeA },
    { password: true },
  );
  for (const id of [h.ids.driverA, driverA2Id]) {
    const [u] = await h.db.select().from(users).where(eq(users.id, id));
    before[id] = u;
    await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date(), assignedRouteId: h.ids.routeA }).where(eq(users.id, id));
  }
  // driverA drives busA (seed); driverA2 gets its own bus for the cover case.
  const [b] = await h.db.insert(buses).values({ companyId: h.ids.companyA, busNumber: 'A-Q511', make: 'A-Make', driverId: driverA2Id, currentRouteId: h.ids.routeA })
    .returning({ id: buses.id });
  busA2 = b.id;
  await openTrips('am', 'am');
  driverA = await h.loginAs('driverA');
  driverA2 = h.anon();
  expect((await h.loginAttempt('q511-cover-driver@sbt.test', SEED_PASSWORD, driverA2)).status).toBe(200);
});

afterAll(async () => {
  await h.db.delete(tripEvents);
  await h.db.delete(trips).where(inArray(trips.driverId, [h.ids.driverA, driverA2Id]));
  await h.db.delete(routeStopCompletions).where(eq(routeStopCompletions.routeStopId, h.ids.stopA1));
  await h.db.delete(buses).where(eq(buses.id, busA2));
  for (const id of [h.ids.driverA]) {
    const u = before[id];
    await h.db.update(users).set({ isOnDuty: u.isOnDuty, dutyStartTime: u.dutyStartTime, assignedRouteId: u.assignedRouteId }).where(eq(users.id, id));
  }
});

describe('Q511 a double tap on a stop saves one arrival', () => {
  let firstRow: Completion;

  it('pre-check: no arrival of stopA1 yet, and driverA2 has its own bus', async () => {
    expect(await rowsOf(h.ids.driverA)).toHaveLength(0);
    expect(await rowsOf(driverA2Id)).toHaveLength(0);
    const [b] = await h.db.select().from(buses).where(eq(buses.id, busA2));
    expect(b.driverId).toBe(driverA2Id);
  });

  it('two taps at the same moment → one row, one notice, both 200 with the same row (red if markStopCompleted inserts on every tap)', async () => {
    const res = await both(() => tap(driverA));
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    const ids = res.map((r) => (r.body.completion as Completion).id);
    expect(ids[0]).toBe(ids[1]);
    const rows = await rowsOf(h.ids.driverA, 'am');
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(ids[0]);
    firstRow = res[0].body.completion as Completion;
    expect(await stopNoticesToParentA()).toBe(1);
  });

  it('two taps in a row → still one row, the same row back, the first arrival time kept, no second notice', async () => {
    const res = await tap(driverA);
    expect(res.status).toBe(200);
    expect((res.body.completion as Completion).id).toBe(firstRow.id);
    expect((res.body.completion as Completion).arrivedAt).toBe(firstRow.arrivedAt);
    const rows = await rowsOf(h.ids.driverA, 'am');
    expect(rows).toHaveLength(1);
    expect(rows[0].arrivedAt.toISOString()).toBe(new Date(firstRow.arrivedAt).toISOString());
    expect(await stopNoticesToParentA()).toBe(1);
  });

  it("a second driver's arrival (a cover) adds its own row (red if the check ignores the driver)", async () => {
    const res = await tap(driverA2);
    expect(res.status).toBe(200);
    const mine = await rowsOf(driverA2Id, 'am');
    expect(mine).toHaveLength(1);
    expect((res.body.completion as Completion).id).toBe(mine[0].id);
    expect(mine[0].id).not.toBe(firstRow.id);
    expect(await rowsOf(h.ids.driverA, 'am')).toHaveLength(1);
    // Q557: not the first arrival of this stop in this day and run, so no second notice.
    expect(await stopNoticesToParentA()).toBe(1);
  });

  it('two departures at the same moment → exactly one says departed', async () => {
    const res = await both(() => leave(driverA));
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    expect(res.map((r) => (r.body as { result?: string }).result).sort()).toEqual(['already', 'departed']);
    const rows = await rowsOf(h.ids.driverA, 'am');
    expect(rows).toHaveLength(1);
    expect(rows[0].departedAt).not.toBeNull();
  });

  it('after the departure, a new arrival adds a row (red if the check ignores the departure)', async () => {
    const res = await tap(driverA);
    expect(res.status).toBe(200);
    const rows = await rowsOf(h.ids.driverA, 'am');
    expect(rows).toHaveLength(2);
    const fresh = rows.find((r) => r.id !== firstRow.id)!;
    expect((res.body.completion as Completion).id).toBe(fresh.id);
    expect(fresh.departedAt).toBeNull();
  });

  it('the other run adds a row', async () => {
    await openTrips('pm', 'am');
    const res = await tap(driverA);
    expect(res.status).toBe(200);
    const pm = await rowsOf(h.ids.driverA, 'pm');
    expect(pm).toHaveLength(1);
    expect((res.body.completion as Completion).id).toBe(pm[0].id);
    expect(await rowsOf(h.ids.driverA, 'am')).toHaveLength(2);
  });

  it('Q557: an open arrival from another day does not count: a tap today adds a row (red if the same-day rule is dropped from the repeat-tap check)', async () => {
    const [pmRow] = await rowsOf(h.ids.driverA, 'pm');
    expect(pmRow.departedAt).toBeNull();
    const yesterday = new Date(pmRow.completionDate.getTime() - 24 * 3_600_000);
    await h.db.update(routeStopCompletions).set({ completionDate: yesterday, arrivedAt: yesterday }).where(eq(routeStopCompletions.id, pmRow.id));
    const notices = await stopNoticesToParentA();
    const res = await tap(driverA);
    expect(res.status).toBe(200);
    const pm = await rowsOf(h.ids.driverA, 'pm');
    expect(pm).toHaveLength(2);
    const fresh = pm.find((r) => r.id !== pmRow.id)!;
    expect((res.body.completion as Completion).id).toBe(fresh.id);
    expect(fresh.departedAt).toBeNull();
    // The first arrival of today's run: its notice goes out.
    expect(await stopNoticesToParentA()).toBe(notices + 1);
  });
});
