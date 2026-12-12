// Q336 (Q326 item 2): deactivateDriver's bus and route writes are scoped to
// the driver's school. A stray row in school B whose driverId points at A's
// driver (seeded directly, the app never writes it) keeps that driverId when
// A's admin deactivates the driver; A's own bus and route are cleared as
// before. Real HTTP + real Postgres. 1 login (MAX_LOGINS_PER_FILE is 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { buses, routes } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser } from './seed';

const h = useIntegrationHarness();

let adminA: Agent;
let driverD: string; // school A
let busA: string; // A, driven by D
let routeA: string; // A, driven by D
let busB: string; // B, stray driverId = D
let routeB: string; // B, stray driverId = D

const busRow = async (id: string) => (await h.db.select().from(buses).where(eq(buses.id, id)))[0];
const routeRow = async (id: string) => (await h.db.select().from(routes).where(eq(routes.id, id)))[0];

beforeAll(async () => {
  driverD = await insertUser(
    { email: 'q336-driver-d@sbt.test', firstName: 'Q336-D', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA },
    { password: false },
  );
  const [ra] = await h.db.insert(routes).values({ companyId: h.ids.companyA, name: 'Q336-RA', schoolId: h.ids.schoolA, driverId: driverD }).returning({ id: routes.id });
  const [rb] = await h.db.insert(routes).values({ companyId: h.ids.companyB, name: 'Q336-RB', schoolId: h.ids.schoolB, driverId: driverD }).returning({ id: routes.id });
  routeA = ra.id;
  routeB = rb.id;
  const [ba] = await h.db.insert(buses).values({ companyId: h.ids.companyA, busNumber: 'Q336-A', driverId: driverD, currentRouteId: routeA, status: 'idle' }).returning({ id: buses.id });
  const [bb] = await h.db.insert(buses).values({ companyId: h.ids.companyB, busNumber: 'Q336-B', driverId: driverD, currentRouteId: routeB, status: 'idle' }).returning({ id: buses.id });
  busA = ba.id;
  busB = bb.id;

  adminA = await h.loginAs('adminA');
  expect((await adminA.post(`/api/drivers/${driverD}/deactivate`).send({})).status).toBe(200);
});

describe('Q336 deactivateDriver writes stay in the driver\'s school', () => {
  it("school B's bus keeps driverId = D (red if `eq(buses.companyId, companyId)` is dropped from the buses update)", async () => {
    const b = await busRow(busB);
    expect(b.driverId).toBe(driverD);
    expect(b.currentRouteId).toBe(routeB);
  });

  it("school B's route keeps driverId = D (red if `eq(routes.companyId, companyId)` is dropped from the routes update)", async () => {
    expect((await routeRow(routeB)).driverId).toBe(driverD);
  });

  it("school A's own bus and route are cleared as before", async () => {
    const a = await busRow(busA);
    expect(a.driverId).toBeNull();
    expect(a.currentRouteId).toBeNull();
    expect((await routeRow(routeA)).driverId).toBeNull();
  });
});
