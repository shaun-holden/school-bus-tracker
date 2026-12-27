// Q479: POST /api/driver/update-location, GET /api/driver/my-bus and
// POST /api/driver/mark-stop-completed find the driver's bus with
// storage.getBusByDriverId(userId, companyId) instead of loading the whole
// fleet. A driver of A on A's bus works as before; with the bad row (A's
// driver on B's bus only) each answers as with no bus and B's bus is
// unchanged; no full bus list is read. Plus, for Q462: on both the school's
// own bus and a no-school bus, the school's own bus wins. Real HTTP + real
// Postgres. Each title names what turns it red.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { buses, users } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

type BusRow = typeof buses.$inferSelect;
let driverA: Agent;
let busABefore: BusRow;
let busBBefore: BusRow;
let driverBefore: typeof users.$inferSelect;
let oldBusId = '';

const busRow = async (id: string): Promise<BusRow> => (await h.db.select().from(buses).where(eq(buses.id, id)))[0];
const restore = async (row: BusRow) => {
  const { id, ...rest } = row;
  await h.db.update(buses).set(rest).where(eq(buses.id, id));
};
/** Bad data: driverA on company B's bus only; A's own bus has no driver. */
async function driverAOnBusBOnly(): Promise<string> {
  await h.db.update(buses).set({ driverId: null }).where(eq(buses.id, h.ids.busA));
  await h.db.update(buses).set({ driverId: h.ids.driverA }).where(eq(buses.id, h.ids.busB));
  return JSON.stringify(await busRow(h.ids.busB));
}

const LOCATION = { latitude: 41.881, longitude: -87.623 };
const STOP = () => ({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1, stopSequence: 1 });

beforeAll(async () => {
  busABefore = await busRow(h.ids.busA);
  busBBefore = await busRow(h.ids.busB);
  [driverBefore] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date(), assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
  // 1 login (MAX_LOGINS_PER_FILE is 8).
  driverA = await h.loginAs('driverA');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await restore(busABefore);
  await restore(busBBefore);
  if (oldBusId) {
    await h.db.delete(buses).where(eq(buses.id, oldBusId));
    oldBusId = '';
  }
});

afterAll(async () => {
  await h.db.update(users).set({
    isOnDuty: driverBefore.isOnDuty, dutyStartTime: driverBefore.dutyStartTime, assignedRouteId: driverBefore.assignedRouteId,
  }).where(eq(users.id, h.ids.driverA));
});

describe('Q479 the normal case: driverA on A\'s bus, and no fleet list is read', () => {
  it('pre-check: busA is company A\'s and names driverA; busB is company B\'s', async () => {
    expect(busABefore).toMatchObject({ companyId: h.ids.companyA, driverId: h.ids.driverA });
    expect(busBBefore.companyId).toBe(h.ids.companyB);
  });

  it('update-location → 200 with busA and its new position; getAllBuses is never called (red if update-location goes back to the fleet list)', async () => {
    const spy = vi.spyOn(storage, 'getAllBuses');
    const res = await driverA.post('/api/driver/update-location').send(LOCATION);
    expect(res.status).toBe(200);
    expect((res.body as { bus: { id: string } }).bus.id).toBe(h.ids.busA);
    expect(spy).not.toHaveBeenCalled();
  });

  it('my-bus → 200 with busA; getAllBuses is never called (red if my-bus goes back to the fleet list)', async () => {
    const spy = vi.spyOn(storage, 'getAllBuses');
    const res = await driverA.get('/api/driver/my-bus');
    expect(res.status).toBe(200);
    expect((res.body as { id: string }).id).toBe(h.ids.busA);
    expect(spy).not.toHaveBeenCalled();
  });

  it('mark-stop-completed → 200; getAllBuses is never called (red if the stop handler goes back to the fleet list)', async () => {
    const spy = vi.spyOn(storage, 'getAllBuses');
    const res = await driverA.post('/api/driver/mark-stop-completed').send(STOP());
    expect(res.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('Q479 bad data: driverA on company B\'s bus only', () => {
  it('update-location → 400 "No bus assigned to you…", B\'s bus unchanged (red if update-location stops passing user.companyId)', async () => {
    const before = await driverAOnBusBOnly();
    const res = await driverA.post('/api/driver/update-location').send(LOCATION);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'No bus assigned to you. Please check in first.' });
    expect(JSON.stringify(await busRow(h.ids.busB))).toBe(before);
  });

  it('my-bus → 200 null, never B\'s bus (red if my-bus stops passing user.companyId)', async () => {
    await driverAOnBusBOnly();
    const res = await driverA.get('/api/driver/my-bus');
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
  });

  it('mark-stop-completed → 400 "No bus assigned…", B\'s bus unchanged (red if the stop handler stops passing user.companyId)', async () => {
    const before = await driverAOnBusBOnly();
    const res = await driverA.post('/api/driver/mark-stop-completed').send(STOP());
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'No bus assigned. Please check in first.' });
    expect(JSON.stringify(await busRow(h.ids.busB))).toBe(before);
  });
});

describe('Q479 (for Q462) which bus wins', () => {
  it('a bus with no school (an old row) is found too: my-bus gives it when A\'s bus has no driver', async () => {
    await h.db.update(buses).set({ driverId: null }).where(eq(buses.id, h.ids.busA));
    [{ id: oldBusId }] = await h.db.insert(buses).values({ busNumber: 'Q479-OLD', companyId: null, driverId: h.ids.driverA }).returning({ id: buses.id });
    const res = await driverA.get('/api/driver/my-bus');
    expect(res.status).toBe(200);
    expect((res.body as { id: string }).id).toBe(oldBusId);
  });

  it('driverA on the school\'s own bus AND on a no-school bus that the database returns first → the school\'s own bus wins (red if the first row wins in getBusByDriverId)', async () => {
    await h.db.update(buses).set({ driverId: null }).where(eq(buses.id, h.ids.busA));
    [{ id: oldBusId }] = await h.db.insert(buses).values({ busNumber: 'Q479-OLD2', companyId: null, driverId: h.ids.driverA }).returning({ id: buses.id });
    // Updating busA after the insert puts its row after the old one in the table.
    await h.db.update(buses).set({ driverId: h.ids.driverA }).where(eq(buses.id, h.ids.busA));
    const raw = await h.db.select({ id: buses.id }).from(buses).where(eq(buses.driverId, h.ids.driverA));
    expect(raw.map((r) => r.id)).toEqual([oldBusId, h.ids.busA]); // the no-school row really comes first

    expect((await storage.getBusByDriverId(h.ids.driverA, h.ids.companyA))?.id).toBe(h.ids.busA);
    const res = await driverA.get('/api/driver/my-bus');
    expect(res.status).toBe(200);
    expect((res.body as { id: string }).id).toBe(h.ids.busA);
  });
});
