// Q378: check-in's route, bus and duty writes run in ONE transaction
// (storage.checkInDriverAssignments). A write that hits no row throws inside
// the callback, so everything rolls back and the method returns null; the
// handler answers 500 and runs no other write.
// The storage tests use the harness's real Postgres (no mocks), so the
// transaction commits and rolls back for real (precedent: q84-sessions-end).
// 1 login (MAX_LOGINS_PER_FILE is 8).
//
// Each title names the clause whose deletion (or change) turns it red.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { buses, routes, users } from '@shared/schema';
import { storage, type CheckInProfile } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let driverA: Agent;

const userRow = async (id: string) => (await h.db.select().from(users).where(eq(users.id, id)))[0];
const busRow = async (id: string) => (await h.db.select().from(buses).where(eq(buses.id, id)))[0];
const routeRow = async (id: string) => (await h.db.select().from(routes).where(eq(routes.id, id)))[0];

const profile = (routeId: string): CheckInProfile => ({
  isOnDuty: true,
  dutyStartTime: new Date(),
  lastCheckInFuelLevel: 'Full',
  lastCheckInInteriorClean: true,
  lastCheckInExteriorClean: true,
  lastCheckInTime: new Date(),
  assignedRouteId: routeId,
});

async function insertBus(companyId: string, busNumber: string): Promise<string> {
  const [bus] = await h.db.insert(buses)
    .values({ companyId, busNumber, make: 'Q378-Make' })
    .returning({ id: buses.id });
  return bus.id;
}

async function offDuty(driverId: string): Promise<void> {
  await h.db.update(users)
    .set({ isOnDuty: false, dutyStartTime: null, lastCheckInTime: null })
    .where(eq(users.id, driverId));
}

beforeAll(async () => {
  driverA = await h.loginAs('driverA');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Q378 checkInDriverAssignments (real database)', () => {
  it('success: the route, the new bus (driver, route link, on_route) and the driver (on duty, assignedRouteId) are written; the driver\'s old bus is cleared; another company-A bus on this route loses it (red if the clear-all or the route-clear step is dropped)', async () => {
    // driverA2 holds oldBus; busA (driverA) carries routeA; newBus is free.
    const oldBus = await insertBus(h.ids.companyA, 'Q378-OLD');
    const newBus = await insertBus(h.ids.companyA, 'Q378-NEW');
    await h.db.update(buses).set({ driverId: h.ids.driverA2, status: 'on_route', currentRouteId: h.ids.routeB }).where(eq(buses.id, oldBus));
    await h.db.update(buses).set({ currentRouteId: h.ids.routeA }).where(eq(buses.id, h.ids.busA));
    await offDuty(h.ids.driverA2);

    const result = await storage.checkInDriverAssignments(h.ids.driverA2, h.ids.routeA, newBus, h.ids.companyA, profile(h.ids.routeA));

    expect(result?.id).toBe(h.ids.driverA2);
    expect(result?.isOnDuty).toBe(true);
    expect((await routeRow(h.ids.routeA)).driverId).toBe(h.ids.driverA2);
    const nb = await busRow(newBus);
    expect(nb.driverId).toBe(h.ids.driverA2);
    expect(nb.currentRouteId).toBe(h.ids.routeA);
    expect(nb.status).toBe('on_route');
    const d = await userRow(h.ids.driverA2);
    expect(d.isOnDuty).toBe(true);
    expect(d.assignedRouteId).toBe(h.ids.routeA);
    expect(d.lastCheckInFuelLevel).toBe('Full');
    const ob = await busRow(oldBus);
    expect(ob.driverId).toBeNull();
    expect(ob.currentRouteId).toBeNull();
    expect(ob.status).toBe('idle');
    const other = await busRow(h.ids.busA);
    expect(other.currentRouteId).toBeNull();
    expect(other.driverId).toBe(h.ids.driverA);
  });

  it('rollback: a re-check-in of driverA (holding busA) onto a missing bus id fails at the bus UPDATE (0 rows) → null and nothing written: the route keeps its old driver, driverA is not on duty, busA still has driverA and its route link (red if the route update runs on db, the 0-row bus check is dropped, or the driver clear-all runs on db)', async () => {
    await h.db.update(routes).set({ driverId: h.ids.driverA2 }).where(eq(routes.id, h.ids.routeA));
    await h.db.update(buses).set({ driverId: h.ids.driverA, status: 'on_route', currentRouteId: h.ids.routeA }).where(eq(buses.id, h.ids.busA));
    await offDuty(h.ids.driverA);
    const before = await userRow(h.ids.driverA);
    const missingBus = crypto.randomUUID();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const result = await storage.checkInDriverAssignments(h.ids.driverA, h.ids.routeA, missingBus, h.ids.companyA, profile(h.ids.routeA));

    expect(result).toBeNull();
    expect((await routeRow(h.ids.routeA)).driverId).toBe(h.ids.driverA2);
    const d = await userRow(h.ids.driverA);
    expect(d.isOnDuty).toBe(false);
    expect(d.dutyStartTime).toBeNull();
    expect(d.lastCheckInTime).toBeNull();
    expect(d.assignedRouteId).toBe(before.assignedRouteId);
    const bus = await busRow(h.ids.busA);
    expect(bus.driverId).toBe(h.ids.driverA);
    expect(bus.currentRouteId).toBe(h.ids.routeA);
    expect(bus.status).toBe('on_route');
  });

  it('cross-tenant: company B\'s bus that (bad data) points at company A\'s route keeps that link after a company-A check-in (red if `eq(buses.companyId, companyId)` is dropped from the route-clear)', async () => {
    await h.db.update(buses).set({ currentRouteId: h.ids.routeA }).where(eq(buses.id, h.ids.busB));
    await offDuty(h.ids.driverA);

    const result = await storage.checkInDriverAssignments(h.ids.driverA, h.ids.routeA, h.ids.busA, h.ids.companyA, profile(h.ids.routeA));

    expect(result?.id).toBe(h.ids.driverA);
    expect((await busRow(h.ids.busA)).currentRouteId).toBe(h.ids.routeA);
    const busB = await busRow(h.ids.busB);
    expect(busB.currentRouteId).toBe(h.ids.routeA);
    expect(busB.companyId).toBe(h.ids.companyB);
  });
});

describe('Q378 POST /api/driver-check-in when the transaction fails', () => {
  const BODY = () => ({
    driverId: h.ids.driverA, routeId: h.ids.routeA, busId: h.ids.busA,
    fuelLevel: 'Full', interiorClean: true, exteriorClean: true,
  });
  const FAIL = { message: "Couldn't complete check-in. Please try again." };

  function spyOtherWrites() {
    return [
      vi.spyOn(storage, 'updateBusFuelLevel'),
      vi.spyOn(storage, 'createBusJourney'),
      vi.spyOn(storage, 'getTodayBusJourney'),
      vi.spyOn(storage, 'updateDriverProfile'),
      vi.spyOn(storage, 'assignDriverToRoute'),
      vi.spyOn(storage, 'assignDriverToBus'),
      vi.spyOn(storage, 'clearRouteFromOtherBuses'),
      vi.spyOn(storage, 'updateBus'),
    ];
  }

  it('checkInDriverAssignments returns null → 500 and no other write call runs (red if the handler ignores the `!updatedDriver` result)', async () => {
    await h.db.update(routes).set({ driverId: h.ids.driverA }).where(eq(routes.id, h.ids.routeA));
    const spy = vi.spyOn(storage, 'checkInDriverAssignments').mockResolvedValueOnce(null);
    const others = spyOtherWrites();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const res = await driverA.post('/api/driver-check-in').send(BODY());

    expect(spy).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(500);
    expect(res.body).toEqual(FAIL);
    for (const o of others) expect(o).not.toHaveBeenCalled();
  });

  it('checkInDriverAssignments throws → the same 500 and no other write call runs (red if the catch around checkInDriverAssignments is removed or stops returning)', async () => {
    await h.db.update(routes).set({ driverId: h.ids.driverA }).where(eq(routes.id, h.ids.routeA));
    const spy = vi.spyOn(storage, 'checkInDriverAssignments').mockRejectedValueOnce(Object.assign(new Error('q378 made-up failure'), { code: 'XX000' }));
    const others = spyOtherWrites();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const res = await driverA.post('/api/driver-check-in').send(BODY());

    expect(spy).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(500);
    expect(res.body).toEqual(FAIL);
    for (const o of others) expect(o).not.toHaveBeenCalled();
  });
});
