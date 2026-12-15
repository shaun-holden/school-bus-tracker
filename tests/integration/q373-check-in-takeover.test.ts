// Q373: POST /api/driver-check-in on a route that already belongs to another
// driver asks first. Without takeOver: true it replies 409 ROUTE_HAS_DRIVER
// with the current driver's first name only, and writes nothing (not the
// driver's duty fields, not the route, not the bus). With takeOver: true, on
// an unassigned route, or on the driver's own route it behaves as before.
// Real HTTP + real Postgres; the foreign rows (company B's route and driver)
// are seeded and asserted reachable (checklist X-1/X-2).
//
// Each title names the clause whose change turns it red.
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { buses, routes, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const CHECK_IN = '/api/driver-check-in';
const TAKER_EMAIL = 'q373-taker@sbt.test';

let taker: Agent;
let driverA: Agent;
let takerId: string;
let ownRouteId: string;
let ownBusId: string;
let freeRouteId: string;
let freeBusId: string;
let oddRouteId: string;

const routeRow = async (id: string) => (await h.db.select().from(routes).where(eq(routes.id, id)))[0];
const userRow = async (id: string) => (await h.db.select().from(users).where(eq(users.id, id)))[0];
const busRow = async (id: string) => (await h.db.select().from(buses).where(eq(buses.id, id)))[0];

const body = (driverId: string, routeId: string, busId: string, extra: { takeOver?: boolean } = {}) => ({
  driverId, routeId, busId, fuelLevel: 'Full', interiorClean: true, exteriorClean: true, ...extra,
});

async function addBus(busNumber: string): Promise<string> {
  const [b] = await h.db
    .insert(buses)
    .values({ companyId: h.ids.companyA, busNumber, make: 'Q373-Make' })
    .returning({ id: buses.id });
  return b.id;
}

async function addRoute(name: string, driverId: string | null): Promise<string> {
  const [r] = await h.db
    .insert(routes)
    .values({ companyId: h.ids.companyA, name, driverId, schoolId: h.ids.schoolA, busNumber: `${name}-1` })
    .returning({ id: routes.id });
  return r.id;
}

beforeAll(async () => {
  takerId = await insertUser(
    { email: TAKER_EMAIL, firstName: 'Q373-Taker', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA },
    { password: true },
  );
  ownRouteId = await addRoute('Q373-Own', h.ids.driverA);
  ownBusId = await addBus('Q373-OWN-BUS');
  freeRouteId = await addRoute('Q373-Free', null);
  freeBusId = await addBus('Q373-FREE-BUS');
  // Bad data: a company-A route whose driverId is company B's driver.
  oddRouteId = await addRoute('Q373-Odd', h.ids.driverB);

  // Preconditions: routeA and busA are driverA's; routeB is company B's and driverB's.
  expect((await routeRow(h.ids.routeA)).driverId).toBe(h.ids.driverA);
  expect((await busRow(h.ids.busA)).driverId).toBe(h.ids.driverA);
  const routeB = await routeRow(h.ids.routeB);
  expect(routeB.companyId).toBe(h.ids.companyB);
  expect(routeB.driverId).toBe(h.ids.driverB);
  expect((await userRow(h.ids.driverB)).companyId).toBe(h.ids.companyB);
  const t = await userRow(takerId);
  expect(t.isOnDuty).toBeFalsy();
  expect(t.assignedRouteId).toBeNull();

  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  taker = h.anon();
  expect((await h.loginAttempt(TAKER_EMAIL, SEED_PASSWORD, taker)).status).toBe(200);
  driverA = await h.loginAs('driverA');
});

describe('Q373 check-in on another driver\'s route asks first', () => {
  it('409 ROUTE_HAS_DRIVER with nothing written (red if the `takeOver !== true` check is removed, or moved after checkInDriverAssignments (the route, bus and duty transaction) / the journey writes)', async () => {
    const busBefore = await busRow(h.ids.busA);
    const res = await taker.post(CHECK_IN).send(body(takerId, h.ids.routeA, h.ids.busA));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ROUTE_HAS_DRIVER');

    expect((await routeRow(h.ids.routeA)).driverId).toBe(h.ids.driverA);
    const t = await userRow(takerId);
    expect(t.isOnDuty).toBeFalsy();
    expect(t.dutyStartTime).toBeNull();
    expect(t.assignedRouteId).toBeNull();
    const busAfter = await busRow(h.ids.busA);
    expect(busAfter.driverId).toBe(busBefore.driverId);
    expect(busAfter.currentRouteId).toBe(busBefore.currentRouteId);
    expect(busAfter.fuelLevel).toBe(busBefore.fuelLevel);
    expect(busAfter.status).toBe(busBefore.status);
  });

  it("the 409 names the current driver by first name only (red if it sends the email, the last name or an id)", async () => {
    const res = await taker.post(CHECK_IN).send(body(takerId, h.ids.routeA, h.ids.busA));
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      code: 'ROUTE_HAS_DRIVER',
      message: 'This route belongs to A-Driver. Take it over?',
      currentDriverFirstName: 'A-Driver',
    });
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain('@');
    expect(raw).not.toContain('Seed');
    expect(raw).not.toContain(h.ids.driverA);
  });

  it("a route whose driver is in another company says \"another driver\" (red if the `currentDriver.companyId === checkInRoute.companyId` check is dropped)", async () => {
    const busBefore = await busRow(freeBusId);
    const res = await taker.post(CHECK_IN).send(body(takerId, oddRouteId, freeBusId));
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      code: 'ROUTE_HAS_DRIVER',
      message: 'This route belongs to another driver. Take it over?',
      currentDriverFirstName: null,
    });
    expect(JSON.stringify(res.body)).not.toContain('B-Driver');
    expect((await routeRow(oddRouteId)).driverId).toBe(h.ids.driverB);
    expect((await busRow(freeBusId)).driverId).toBe(busBefore.driverId);
  });

  it("company B's route stays 404, never 409 (red if the 409 check runs before the tenant check, which would leak company B's driver name)", async () => {
    const res = await taker.post(CHECK_IN).send(body(takerId, h.ids.routeB, h.ids.busA));
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('B-Driver');
    expect(res.body.code).toBeUndefined();
    expect((await routeRow(h.ids.routeB)).driverId).toBe(h.ids.driverB);
  });
});

describe('Q373 check-in that needs no question behaves as before', () => {
  it('driverA on their own route → 200 with no flag (red if the `checkInRoute.driverId !== driverId` check is dropped)', async () => {
    const res = await driverA.post(CHECK_IN).send(body(h.ids.driverA, ownRouteId, ownBusId));
    expect(res.status).toBe(200);
    expect((await routeRow(ownRouteId)).driverId).toBe(h.ids.driverA);
    expect((await userRow(h.ids.driverA)).assignedRouteId).toBe(ownRouteId);
  });

  it('the taker on an unassigned route → 200 with no flag (red if the `checkInRoute.driverId &&` check is dropped)', async () => {
    const res = await taker.post(CHECK_IN).send(body(takerId, freeRouteId, freeBusId));
    expect(res.status).toBe(200);
    expect((await routeRow(freeRouteId)).driverId).toBe(takerId);
    const t = await userRow(takerId);
    expect(t.isOnDuty).toBe(true);
    expect(t.assignedRouteId).toBe(freeRouteId);
  });

  it('takeOver: true takes routeA from driverA → 200 (red if the `takeOver !== true` condition is dropped)', async () => {
    const res = await taker.post(CHECK_IN).send(body(takerId, h.ids.routeA, h.ids.busA, { takeOver: true }));
    expect(res.status).toBe(200);
    expect((await routeRow(h.ids.routeA)).driverId).toBe(takerId);
    expect((await userRow(takerId)).assignedRouteId).toBe(h.ids.routeA);
    expect((await busRow(h.ids.busA)).driverId).toBe(takerId);
  });
});
