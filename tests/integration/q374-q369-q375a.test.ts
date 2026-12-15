// Q374: POST /api/driver-check-in takes the route (routes.driverId) FIRST; if
// that fails it answers 500 and writes nothing, so the driver is never on
// duty on a route that still names the old driver.
// Q378: the route, bus and duty writes are now ONE call
// (storage.checkInDriverAssignments, one transaction); these tests mock its
// failure (null, or a throw).
// Q369: an impersonating master going off duty (PATCH /api/driver/duty-status)
// writes no shift report and no journey completion in the school.
// Q375a: cancelling a skip that has already started names only the days from
// the school's today; GET /api/driver/route-skips gives a master [].
// Real HTTP + real Postgres; the push sender is the integration mock.
// 3 logins (MAX_LOGINS_PER_FILE is 8).
//
// Each title names the clause whose change turns it red.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { busJourneys, buses, driverShiftReports, parentNotifications, routeSkips, users } from '@shared/schema';
import { storage } from '../../server/storage';
import { routeSkipDateLabel } from '../../server/pushEvents';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let driverA: Agent;
let master: Agent;
let adminA: Agent;

const A_TZ = 'America/Chicago';
function aDay(offsetDays = 0): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: A_TZ }).format(new Date());
  const t = new Date(`${today}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + offsetDays);
  return t.toISOString().slice(0, 10);
}
const userRow = async (id: string) => (await h.db.select().from(users).where(eq(users.id, id)))[0];
const busRow = async (id: string) => (await h.db.select().from(buses).where(eq(buses.id, id)))[0];

beforeAll(async () => {
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null }).where(eq(users.id, h.ids.driverA));
  const d = await userRow(h.ids.driverA);
  expect(d.assignedRouteId).toBe(h.ids.routeA);
  expect((await busRow(h.ids.busA)).driverId).toBe(h.ids.driverA);
  driverA = await h.loginAs('driverA');
  master = await h.loginAs('master');
  adminA = await h.loginAs('adminA');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Q374 check-in takes the route first', () => {
  it('Q374b/Q378: checkInDriverAssignments returns null (its real failure shape) → 500 and nothing is written: not on duty, assignedRouteId and the bus unchanged (red if the `!updatedDriver` result check is dropped)', async () => {
    const busBefore = await busRow(h.ids.busA);
    const spy = vi.spyOn(storage, 'checkInDriverAssignments').mockResolvedValueOnce(null);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await driverA.post('/api/driver-check-in').send({
      driverId: h.ids.driverA, routeId: h.ids.routeA, busId: h.ids.busA,
      fuelLevel: 'Full', interiorClean: true, exteriorClean: true,
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: "Couldn't complete check-in. Please try again." });
    const d = await userRow(h.ids.driverA);
    expect(d.isOnDuty).toBe(false);
    expect(d.dutyStartTime).toBeNull();
    expect(d.assignedRouteId).toBe(h.ids.routeA);
    expect(d.lastCheckInTime).toBeNull();
    const busAfter = await busRow(h.ids.busA);
    expect(busAfter.driverId).toBe(busBefore.driverId);
    expect(busAfter.currentRouteId).toBe(busBefore.currentRouteId);
    expect(busAfter.fuelLevel).toBe(busBefore.fuelLevel);
    expect(busAfter.status).toBe(busBefore.status);
  });

  it('checkInDriverAssignments throws (unexpected) → the same 500 and nothing is written: not on duty, assignedRouteId and the bus unchanged (red if the catch around checkInDriverAssignments stops returning the 500)', async () => {
    const busBefore = await busRow(h.ids.busA);
    const spy = vi.spyOn(storage, 'checkInDriverAssignments').mockRejectedValueOnce(Object.assign(new Error('q374 made-up failure'), { code: 'XX000' }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await driverA.post('/api/driver-check-in').send({
      driverId: h.ids.driverA, routeId: h.ids.routeA, busId: h.ids.busA,
      fuelLevel: 'Full', interiorClean: true, exteriorClean: true,
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: "Couldn't complete check-in. Please try again." });
    const d = await userRow(h.ids.driverA);
    expect(d.isOnDuty).toBe(false);
    expect(d.dutyStartTime).toBeNull();
    expect(d.assignedRouteId).toBe(h.ids.routeA);
    expect(d.lastCheckInTime).toBeNull();
    const busAfter = await busRow(h.ids.busA);
    expect(busAfter.driverId).toBe(busBefore.driverId);
    expect(busAfter.currentRouteId).toBe(busBefore.currentRouteId);
    expect(busAfter.fuelLevel).toBe(busBefore.fuelLevel);
    expect(busAfter.status).toBe(busBefore.status);
  });
});

// Q374c: the bus assignment also runs before the driver goes on duty, and a
// failure stops the check-in with a 500. Q378: the bus writes are inside
// checkInDriverAssignments; its null or a throw stops the check-in.
describe('Q374c check-in takes the bus before going on duty', () => {
  const CHECK_IN_BODY = () => ({
    driverId: h.ids.driverA, routeId: h.ids.routeA, busId: h.ids.busA,
    fuelLevel: 'Full', interiorClean: true, exteriorClean: true,
  });
  const BUS_FAIL = { message: "Couldn't complete check-in. Please try again." };

  async function expectNothingWritten(busBefore: typeof buses.$inferSelect): Promise<void> {
    const d = await userRow(h.ids.driverA);
    expect(d.isOnDuty).toBe(false);
    expect(d.dutyStartTime).toBeNull();
    expect(d.assignedRouteId).toBe(h.ids.routeA);
    expect(d.lastCheckInTime).toBeNull();
    const busAfter = await busRow(h.ids.busA);
    expect(busAfter.driverId).toBe(busBefore.driverId);
    expect(busAfter.currentRouteId).toBe(busBefore.currentRouteId);
    expect(busAfter.status).toBe(busBefore.status);
    expect(busAfter.fuelLevel).toBe(busBefore.fuelLevel);
  }

  it('checkInDriverAssignments returns null → 500, the driver is NOT on duty, assignedRouteId and the bus unchanged (red if the `!updatedDriver` result check is dropped, or the bus writes move out of checkInDriverAssignments)', async () => {
    const busBefore = await busRow(h.ids.busA);
    const spy = vi.spyOn(storage, 'checkInDriverAssignments').mockResolvedValueOnce(null);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await driverA.post('/api/driver-check-in').send(CHECK_IN_BODY());
    expect(spy).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(500);
    expect(res.body).toEqual(BUS_FAIL);
    await expectNothingWritten(busBefore);
  });

  it('checkInDriverAssignments throws (unexpected) → the same 500, nothing written (red if the catch around checkInDriverAssignments stops returning the 500)', async () => {
    const busBefore = await busRow(h.ids.busA);
    vi.spyOn(storage, 'checkInDriverAssignments').mockRejectedValueOnce(Object.assign(new Error('q374c made-up failure'), { code: 'XX000' }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await driverA.post('/api/driver-check-in').send(CHECK_IN_BODY());
    expect(res.status).toBe(500);
    expect(res.body).toEqual(BUS_FAIL);
    await expectNothingWritten(busBefore);
  });

  it('a normal check-in still gives 200 and the bus names the driver, on the route (control)', async () => {
    const res = await driverA.post('/api/driver-check-in').send(CHECK_IN_BODY());
    expect(res.status).toBe(200);
    const d = await userRow(h.ids.driverA);
    expect(d.isOnDuty).toBe(true);
    expect(d.assignedRouteId).toBe(h.ids.routeA);
    const bus = await busRow(h.ids.busA);
    expect(bus.driverId).toBe(h.ids.driverA);
    expect(bus.currentRouteId).toBe(h.ids.routeA);
    expect(bus.status).toBe('on_route');
  });
});

describe('Q369 a master going off duty writes no shift report', () => {
  it('an impersonating master on → off: no shift report, no journey completion in the school (red if the `!masterCaller` check on the off path is removed)', async () => {
    expect((await master.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({})).status).toBe(200);
    // A bus of company A on the master's id with today's journey, so the
    // journey-completion branch is reachable.
    const [bus] = await h.db.insert(buses)
      .values({ companyId: h.ids.companyA, busNumber: 'Q369-BUS', make: 'Q369-Make', driverId: h.ids.master })
      .returning({ id: buses.id });
    const journey = await storage.createBusJourney(bus.id, h.ids.master, h.ids.routeA, h.ids.companyA);
    const reportsBefore = (await h.db.select().from(driverShiftReports).where(eq(driverShiftReports.companyId, h.ids.companyA))).length;

    const on = await master.patch('/api/driver/duty-status').send({ isOnDuty: true });
    expect(on.status).toBe(200);
    expect(on.body.isOnDuty).toBe(true);
    const off = await master.patch('/api/driver/duty-status').send({ isOnDuty: false });
    expect(off.status).toBe(200);
    expect(off.body.isOnDuty).toBe(false);
    expect(off.body.shiftSummary).toBeUndefined();

    const masterReports = await h.db.select().from(driverShiftReports).where(eq(driverShiftReports.driverId, h.ids.master));
    expect(masterReports).toHaveLength(0);
    expect((await h.db.select().from(driverShiftReports).where(eq(driverShiftReports.companyId, h.ids.companyA))).length).toBe(reportsBefore);
    const [j] = await h.db.select().from(busJourneys).where(eq(busJourneys.id, journey.id));
    expect(j.arriveHomebaseAt).toBeNull();

    // The master's own row keeps no company (getCaller's overlay is never written back).
    const m = await userRow(h.ids.master);
    expect(m.companyId).toBeNull();
    expect(m.isOnDuty).toBe(false);
  });

  it("an impersonating master whose row has assignedRouteId = route A, with a current skip on route A → 200 [] (red if the `if (isMasterAdminUser(user)) return res.json([])` line on GET /api/driver/route-skips is removed: the shift route's skip would leak in)", async () => {
    // Reachable: route A is the master's "shift route" in the impersonated
    // school, and it has a skip running today.
    await h.db.update(users).set({ assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.master));
    const [skip] = await h.db.insert(routeSkips)
      .values({ companyId: h.ids.companyA, routeId: h.ids.routeA, startDate: aDay(0), endDate: aDay(0) })
      .returning({ id: routeSkips.id });
    try {
      const res = await master.get('/api/driver/route-skips');
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    } finally {
      await h.db.delete(routeSkips).where(eq(routeSkips.id, skip.id));
      await h.db.update(users).set({ assignedRouteId: null }).where(eq(users.id, h.ids.master));
    }
  });

  it('an unscoped master on the driver skip list → 200 [] (never 403)', async () => {
    expect((await master.post('/api/master-admin/stop-impersonating').send({})).status).toBe(200);
    const res = await master.get('/api/driver/route-skips');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

describe('Q375a cancelling a skip that has already started', () => {
  it('a skip from yesterday to tomorrow cancelled today → the "back on" notice names today to tomorrow only (red if the label uses the skip\'s own startDate)', async () => {
    const [skip] = await h.db.insert(routeSkips)
      .values({ companyId: h.ids.companyA, routeId: h.ids.routeA, startDate: aDay(-1), endDate: aDay(1) })
      .returning({ id: routeSkips.id });
    const res = await adminA.delete(`/api/route-skips/${skip.id}`);
    expect(res.status).toBe(200);
    const notices = await h.db.select().from(parentNotifications).where(and(
      eq(parentNotifications.routeId, h.ids.routeA),
      eq(parentNotifications.title, 'Bus service is back on'),
    ));
    expect(notices).toHaveLength(1);
    expect(notices[0].message).toBe(`A-Route is running again on the dates that were cancelled (${routeSkipDateLabel(aDay(0), aDay(1))}).`);
    expect(notices[0].message).not.toContain(routeSkipDateLabel(aDay(-1), aDay(-1)));
  });
});
