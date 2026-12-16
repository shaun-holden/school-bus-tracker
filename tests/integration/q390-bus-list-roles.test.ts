// Q390: GET /api/buses is a role allow-list. A driver gets its own bus; an
// admin role (admin, driver_admin, master_admin) or an impersonating master
// gets the company list; anyone else (a parent) gets 200 []. Parents read
// buses only through GET /api/parent/children-buses.
// Q387b M3: children-buses calls getAllDrivers only when a shown bus has a
// driver (this needs HTTP, so it lives here, not in the unit q387 file).
// Real HTTP + real Postgres. 5 logins (MAX_LOGINS_PER_FILE is 8).
// Seed: busA (company A, driverA's bus), busB (company B); this file adds a
// second company-A bus with no driver.
//
// Each title names the clause whose deletion (or change) turns it red.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { buses } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let parentA: Agent;
let adminA: Agent;
let driverAdminA: Agent;
let driverA: Agent;
let impersonator: Agent;
let extraBusA: string;

const idsOf = (body: unknown): string[] => (body as Array<{ id: string }>).map((b) => b.id).sort();

beforeAll(async () => {
  const [row] = await h.db
    .insert(buses)
    .values({ companyId: h.ids.companyA, busNumber: 'A-390', make: 'A-Make-390' })
    .returning({ id: buses.id });
  extraBusA = row.id;

  parentA = await h.loginAs('parentA');
  adminA = await h.loginAs('adminA');
  driverAdminA = await h.loginAs('driverAdminA');
  driverA = await h.loginAs('driverA');
  impersonator = await h.loginAs('master');
  const imp = await impersonator.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({});
  expect(imp.status).toBe(200);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Q390 GET /api/buses by role', () => {
  it('parent with a company → 200 [] while company A has buses (red if a parent falls through to the companyScope list: the else → [] clause)', async () => {
    const res = await parentA.get('/api/buses');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('admin → company A\'s buses only, never busB (red if isAdminRole is dropped from the allow-list, or companyScope is skipped)', async () => {
    const res = await adminA.get('/api/buses');
    expect(res.status).toBe(200);
    expect(idsOf(res.body)).toEqual([h.ids.busA, extraBusA].sort());
  });

  it('driver_admin → company A\'s buses (red if the allow-list stops counting driver_admin as an admin role)', async () => {
    const res = await driverAdminA.get('/api/buses');
    expect(res.status).toBe(200);
    expect(idsOf(res.body)).toEqual([h.ids.busA, extraBusA].sort());
  });

  it('driver → its own bus only, not the other company-A bus (red if the role === driver branch is removed)', async () => {
    const res = await driverA.get('/api/buses');
    expect(res.status).toBe(200);
    expect(idsOf(res.body)).toEqual([h.ids.busA]);
  });

  it('impersonating master → the impersonated company A\'s buses, never company B\'s busB (red if isMasterAdminUser is dropped from the allow-list or companyScope stops scoping the impersonator)', async () => {
    const res = await impersonator.get('/api/buses');
    expect(res.status).toBe(200);
    const ids = idsOf(res.body);
    expect(ids).toEqual([h.ids.busA, extraBusA].sort());
    expect(ids).not.toContain(h.ids.busB);
  });
});

describe('Q387b M3: children-buses driver lookup', () => {
  it('no shown bus has a driver → no getAllDrivers call (red if the driverIds.length === 0 short-circuit is removed)', async () => {
    const before = (await h.db.select().from(buses).where(eq(buses.id, h.ids.busA)))[0];
    await h.db.update(buses).set({ driverId: null, currentRouteId: h.ids.routeA }).where(eq(buses.id, h.ids.busA));
    try {
      const spy = vi.spyOn(storage, 'getAllDrivers');
      const res = await parentA.get('/api/parent/children-buses');
      expect(res.status).toBe(200);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      await h.db.update(buses).set({ driverId: before.driverId, currentRouteId: before.currentRouteId }).where(eq(buses.id, h.ids.busA));
    }
  });

  it('positive control: a shown bus with a driver → getAllDrivers called once for the bus\'s company', async () => {
    await h.db.update(buses).set({ currentRouteId: h.ids.routeA }).where(eq(buses.id, h.ids.busA));
    const spy = vi.spyOn(storage, 'getAllDrivers');
    const res = await parentA.get('/api/parent/children-buses');
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(h.ids.companyA);
  });
});
