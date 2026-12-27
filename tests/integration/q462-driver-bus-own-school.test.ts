// Q462: storage.getBusByDriverId(driverId, companyId) keeps a driver's own-bus
// lookup to the driver's school (or a bus with no school, as old rows may be).
// A second lock on the door: if a wrong row puts company A's driver on company
// B's bus, the driver's taps must not move or name that bus. The bad row is
// put straight in the test database and pre-checked. Real HTTP + real Postgres.
// Each title names the clause whose deletion turns it red.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { buses, tripEvents, trips, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let driverA: Agent;
let busBDriver: string | null = null;
let busAStatus: string | null = null;
let busBRow = '';
let oldBusId = '';

const busRow = async (id: string) => (await h.db.select().from(buses).where(eq(buses.id, id)))[0];
const json = async (id: string) => JSON.stringify(await busRow(id));

/** Bad data: driverA on company B's bus, A's own bus with no driver. */
async function driverAOnBusB(): Promise<void> {
  await h.db.update(buses).set({ driverId: null }).where(eq(buses.id, h.ids.busA));
  await h.db.update(buses).set({ driverId: h.ids.driverA }).where(eq(buses.id, h.ids.busB));
  busBRow = await json(h.ids.busB);
}

beforeAll(async () => {
  const [a] = await h.db.select().from(buses).where(eq(buses.id, h.ids.busA));
  const [b] = await h.db.select().from(buses).where(eq(buses.id, h.ids.busB));
  busAStatus = a.status;
  busBDriver = b.driverId;
  // Shift writes require isOnDuty (seeded off duty).
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date() }).where(eq(users.id, h.ids.driverA));
  // 1 login (MAX_LOGINS_PER_FILE is 8).
  driverA = await h.loginAs('driverA');
});

afterEach(async () => {
  // Put both seeded buses back and remove what a case added.
  await h.db.update(buses).set({ driverId: h.ids.driverA, status: busAStatus as typeof buses.$inferSelect.status }).where(eq(buses.id, h.ids.busA));
  await h.db.update(buses).set({ driverId: busBDriver }).where(eq(buses.id, h.ids.busB));
  if (oldBusId) {
    await h.db.delete(buses).where(eq(buses.id, oldBusId));
    oldBusId = '';
  }
  const tripIds = (await h.db.select({ id: trips.id }).from(trips).where(eq(trips.driverId, h.ids.driverA))).map((t) => t.id);
  if (tripIds.length) {
    await h.db.delete(tripEvents).where(inArray(tripEvents.tripId, tripIds));
    await h.db.delete(trips).where(inArray(trips.id, tripIds));
  }
});

describe('Q462 a driver on another school\'s bus (bad data) never reaches it', () => {
  it('pre-check: driverA is company A\'s and assigned routeA; with the bad row, B\'s bus names driverA and A\'s bus has no driver', async () => {
    const [d] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
    expect(d).toMatchObject({ companyId: h.ids.companyA, assignedRouteId: h.ids.routeA, isOnDuty: true });
    await driverAOnBusB();
    expect(await busRow(h.ids.busB)).toMatchObject({ companyId: h.ids.companyB, driverId: h.ids.driverA });
    expect((await busRow(h.ids.busA)).driverId).toBeNull();
  });

  it('GET /api/buses as driverA → [] (red if getBusByDriverId drops eq(buses.companyId, companyId), or GET /api/buses stops passing user.companyId)', async () => {
    await driverAOnBusB();
    const res = await driverA.get('/api/buses');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('POST /api/driver/activate-route → 404 "No bus assigned to driver", B\'s bus unchanged (red if getBusByDriverId drops eq(buses.companyId, companyId), or activate-route stops passing user.companyId)', async () => {
    await driverAOnBusB();
    const res = await driverA.post('/api/driver/activate-route').send({});
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'No bus assigned to driver' });
    expect(await json(h.ids.busB)).toBe(busBRow);
  });

  it('POST /api/driver/deactivate-bus → 404 "No assigned bus found", B\'s bus unchanged (red if getBusByDriverId drops eq(buses.companyId, companyId), or deactivate-bus stops passing user.companyId)', async () => {
    await driverAOnBusB();
    const res = await driverA.post('/api/driver/deactivate-bus').send({});
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'No assigned bus found' });
    expect(await json(h.ids.busB)).toBe(busBRow);
  });

  it('POST /api/driver/trips/start → the trip names no bus, and never B\'s; B\'s bus unchanged (red if getBusByDriverId drops eq(buses.companyId, companyId), or trips/start stops passing user.companyId)', async () => {
    await driverAOnBusB();
    const [b] = await h.db.select({ busNumber: buses.busNumber }).from(buses).where(eq(buses.id, h.ids.busB));
    const res = await driverA.post('/api/driver/trips/start').send({ routeId: h.ids.routeA, run: 'am' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(JSON.stringify(res.body)).not.toContain(h.ids.busB);
    expect(JSON.stringify(res.body)).not.toContain(b.busNumber);
    const rows = await h.db.select().from(trips).where(eq(trips.driverId, h.ids.driverA));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ busId: null, busNumber: null, companyId: h.ids.companyA });
    expect(await json(h.ids.busB)).toBe(busBRow);
  });
});

describe('Q462 which bus the lookup finds', () => {
  it('driverA on both A\'s and B\'s bus → GET /api/buses gives A\'s bus only, never B\'s (red if the companyId filter is dropped from getBusByDriverId; own-bus-wins is in q479)', async () => {
    await h.db.update(buses).set({ driverId: h.ids.driverA }).where(inArray(buses.id, [h.ids.busA, h.ids.busB]));
    const res = await driverA.get('/api/buses');
    expect(res.status).toBe(200);
    expect((res.body as { id: string }[]).map((x) => x.id)).toEqual([h.ids.busA]);
  });

  it('driverA on a bus with no school (an old row), A\'s bus unassigned → still found by GET /api/buses (red if isNull(buses.companyId) is dropped from getBusByDriverId)', async () => {
    await h.db.update(buses).set({ driverId: null }).where(eq(buses.id, h.ids.busA));
    [{ id: oldBusId }] = await h.db
      .insert(buses)
      .values({ busNumber: 'Q462-OLD', companyId: null, driverId: h.ids.driverA })
      .returning({ id: buses.id });
    expect((await busRow(oldBusId)).companyId).toBeNull();
    const res = await driverA.get('/api/buses');
    expect(res.status).toBe(200);
    expect((res.body as { id: string }[]).map((x) => x.id)).toEqual([oldBusId]);
  });

  it('the normal case: driverA on A\'s bus → GET /api/buses gives it and deactivate-bus sets it idle', async () => {
    const list = await driverA.get('/api/buses');
    expect(list.status).toBe(200);
    expect((list.body as { id: string }[]).map((x) => x.id)).toEqual([h.ids.busA]);
    const res = await driverA.post('/api/driver/deactivate-bus').send({});
    expect(res.status).toBe(200);
    expect(res.body.bus).toMatchObject({ id: h.ids.busA, status: 'idle' });
  });
});
