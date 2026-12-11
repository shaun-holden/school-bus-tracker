// Q322: archiving a driver frees its bus (no driver → no route link; on_route
// → idle, other statuses kept), and the bus PATCH never leaves a driverless
// bus on a route. Q323: an admin's student edit that sends back the stored
// routeId / stopId no longer 404s when that id is missing or another
// school's: it is cleared instead; a CHANGED id keeps the 404.
// Real HTTP + real Postgres. 1 login (MAX_LOGINS_PER_FILE is 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { buses, routes, students, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser } from './seed';

const h = useIntegrationHarness();

let adminA: Agent;
let routeR1: string; // A, no students: archived after its bus is freed
let routeR2: string; // A
let driverX: string; // A, bus on R1, on_route
let driverY: string; // A, bus on R2, maintenance
let busX: string;
let busY: string;
let busNoDriver1: string; // A, no driver, still linked to R2
let busNoDriver2: string; // A, no driver, still linked to R2
let busBOnR1: string; // B, no driver, linked to A's R1 (old data)
let busBDriven: string; // B, driverB2, on routeB, on_route

let stuForeignRoute: string; // A, routeId = routeB, stopId = stopB1
let stuGoneRoute: string; // A, routeId points at no route
let stuForeignStop: string; // A, routeId = routeA, stopId = stopB1
let stuGoneStop: string; // A, routeId = routeA, stopId points at no stop
let stuPlain: string; // A, routeA / stopA1

const busRow = async (id: string) => (await h.db.select().from(buses).where(eq(buses.id, id)))[0];
const stuRow = async (id: string) => (await h.db.select().from(students).where(eq(students.id, id)))[0];
const routeRow = async (id: string) => (await h.db.select().from(routes).where(eq(routes.id, id)))[0];

async function insertBus(values: typeof buses.$inferInsert): Promise<string> {
  const [b] = await h.db.insert(buses).values(values).returning({ id: buses.id });
  return b.id;
}

async function insertStudent(firstName: string, routeId: string | null, stopId: string | null): Promise<string> {
  const [s] = await h.db.insert(students)
    .values({ companyId: h.ids.companyA, firstName, lastName: 'Q323', parentId: h.ids.parentA, schoolId: h.ids.schoolA, routeId, stopId })
    .returning({ id: students.id });
  return s.id;
}

// Old data the foreign keys would refuse today: a student whose stored route
// or stop no longer exists. FK triggers are off for this one insert only.
async function insertDanglingStudent(firstName: string, routeId: string, stopId: string | null): Promise<string> {
  return await h.db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    const [s] = await tx.insert(students)
      .values({ companyId: h.ids.companyA, firstName, lastName: 'Q323', parentId: h.ids.parentA, schoolId: h.ids.schoolA, routeId, stopId })
      .returning({ id: students.id });
    return s.id;
  });
}

beforeAll(async () => {
  const [r1] = await h.db.insert(routes).values({ companyId: h.ids.companyA, name: 'Q322-R1', schoolId: h.ids.schoolA }).returning({ id: routes.id });
  const [r2] = await h.db.insert(routes).values({ companyId: h.ids.companyA, name: 'Q322-R2', schoolId: h.ids.schoolA }).returning({ id: routes.id });
  routeR1 = r1.id;
  routeR2 = r2.id;

  driverX = await insertUser(
    { email: 'q322-driver-x@sbt.test', firstName: 'Q322-X', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA, isOnDuty: true, assignedRouteId: routeR1 },
    { password: true },
  );
  driverY = await insertUser(
    { email: 'q322-driver-y@sbt.test', firstName: 'Q322-Y', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA },
    { password: true },
  );
  busX = await insertBus({ companyId: h.ids.companyA, busNumber: 'Q322-X', driverId: driverX, currentRouteId: routeR1, status: 'on_route' });
  busY = await insertBus({ companyId: h.ids.companyA, busNumber: 'Q322-Y', driverId: driverY, currentRouteId: routeR2, status: 'maintenance' });
  busNoDriver1 = await insertBus({ companyId: h.ids.companyA, busNumber: 'Q322-N1', driverId: null, currentRouteId: routeR2, status: 'idle' });
  busNoDriver2 = await insertBus({ companyId: h.ids.companyA, busNumber: 'Q322-N2', driverId: null, currentRouteId: routeR2, status: 'idle' });
  busBOnR1 = await insertBus({ companyId: h.ids.companyB, busNumber: 'Q322-B-R1', driverId: null, currentRouteId: routeR1, status: 'on_route' });
  busBDriven = await insertBus({ companyId: h.ids.companyB, busNumber: 'Q322-B-D', driverId: h.ids.driverB2, currentRouteId: h.ids.routeB, status: 'on_route' });

  stuForeignRoute = await insertStudent('ForeignRoute', h.ids.routeB, h.ids.stopB1);
  stuGoneRoute = await insertDanglingStudent('GoneRoute', 'q323-no-such-route', null);
  stuForeignStop = await insertStudent('ForeignStop', h.ids.routeA, h.ids.stopB1);
  stuGoneStop = await insertDanglingStudent('GoneStop', h.ids.routeA, 'q323-no-such-stop');
  stuPlain = await insertStudent('Plain', h.ids.routeA, h.ids.stopA1);

  adminA = await h.loginAs('adminA');
});

describe('Q322a archiving a driver frees its bus', () => {
  it('a driver whose bus is on_route on R1 → bus driverId, currentRouteId null and idle; then archiving R1 succeeds (red if currentRouteId: null is dropped from deactivateDriver)', async () => {
    expect((await adminA.post(`/api/drivers/${driverX}/deactivate`).send({})).status).toBe(200);
    const bus = await busRow(busX);
    expect(bus.driverId).toBeNull();
    expect(bus.currentRouteId).toBeNull();
    expect(bus.status).toBe('idle');
    const [driver] = await h.db.select().from(users).where(eq(users.id, driverX));
    expect(driver.isOnDuty).toBe(false);
    expect(driver.assignedRouteId).toBeNull();

    const res = await adminA.post(`/api/routes/${routeR1}/archive`).send({});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ archived: true });
  });

  it('a driver whose bus is in maintenance → bus status stays maintenance, link cleared (red if every bus is set idle)', async () => {
    expect((await adminA.post(`/api/drivers/${driverY}/deactivate`).send({})).status).toBe(200);
    const bus = await busRow(busY);
    expect(bus.status).toBe('maintenance');
    expect(bus.driverId).toBeNull();
    expect(bus.currentRouteId).toBeNull();
  });
});

describe('Q322b bus PATCH: no driver, no route link', () => {
  it('driverId: null on a bus whose driver is already null but still linked → link cleared (red if the Q322b "no driver, no link" clause is removed)', async () => {
    const res = await adminA.patch(`/api/buses/${busNoDriver1}`).send({ driverId: null });
    expect(res.status).toBe(200);
    expect(res.body.currentRouteId).toBeNull();
    expect((await busRow(busNoDriver1)).currentRouteId).toBeNull();
  });

  it('status: inactive on such a bus → link cleared, status inactive', async () => {
    const res = await adminA.patch(`/api/buses/${busNoDriver2}`).send({ status: 'inactive' });
    expect(res.status).toBe(200);
    const bus = await busRow(busNoDriver2);
    expect(bus.currentRouteId).toBeNull();
    expect(bus.status).toBe('inactive');
  });

  it('a PATCH that keeps a real driver (no change, or no driverId sent) leaves the link (Q160 unchanged)', async () => {
    expect((await adminA.patch(`/api/buses/${h.ids.busA}`).send({ driverId: h.ids.driverA })).status).toBe(200);
    expect((await busRow(h.ids.busA)).currentRouteId).toBe(h.ids.routeA);
    expect((await adminA.patch(`/api/buses/${h.ids.busA}`).send({ make: 'Q322-Make' })).status).toBe(200);
    const bus = await busRow(h.ids.busA);
    expect(bus.currentRouteId).toBe(h.ids.routeA);
    expect(bus.driverId).toBe(h.ids.driverA);
  });
});

describe('Q322 cross-tenant (X-1)', () => {
  it("school B's buses are untouched by A's paths: deactivate driverB2 → 404 (driver.companyId !== companyId in deactivateDriver), PATCH B's bus → 404 (isOutsideCallerTenant on the bus PATCH); B's bus on A's R1 kept", async () => {
    const beforeDriven = await busRow(busBDriven);
    const beforeOnR1 = await busRow(busBOnR1);
    expect((await adminA.post(`/api/drivers/${h.ids.driverB2}/deactivate`).send({})).status).toBe(404);
    expect((await adminA.patch(`/api/buses/${busBDriven}`).send({ driverId: null })).status).toBe(404);
    expect((await adminA.patch(`/api/buses/${busBOnR1}`).send({ driverId: null })).status).toBe(404);
    expect(await busRow(busBDriven)).toEqual(beforeDriven);
    expect(await busRow(busBOnR1)).toEqual(beforeOnR1);
    expect(beforeOnR1.currentRouteId).toBe(routeR1);
    const [driverB2] = await h.db.select().from(users).where(eq(users.id, h.ids.driverB2));
    expect(driverB2.isActive).not.toBe(false);
  });
});

describe('Q323 student edit with a stored route/stop that is gone or foreign', () => {
  it("stored routeId is school B's route, sent back unchanged with isActive false → 200, routeId and stopId null; B's route unchanged (red if the clearing ignores the company, i.e. any existing route counts as fine)", async () => {
    const routeBBefore = await routeRow(h.ids.routeB);
    const res = await adminA.put(`/api/students/${stuForeignRoute}`).send({ routeId: h.ids.routeB, stopId: h.ids.stopB1, isActive: false });
    expect(res.status).toBe(200);
    expect(res.body.routeId).toBeNull();
    expect(res.body.stopId).toBeNull();
    expect(res.body.isActive).toBe(false);
    const row = await stuRow(stuForeignRoute);
    expect(row.routeId).toBeNull();
    expect(row.stopId).toBeNull();
    expect(row.isActive).toBe(false);
    expect(await routeRow(h.ids.routeB)).toEqual(routeBBefore);
  });

  it('stored routeId no longer exists, sent back unchanged → 200, cleared', async () => {
    const res = await adminA.put(`/api/students/${stuGoneRoute}`).send({ routeId: 'q323-no-such-route', isActive: false });
    expect(res.status).toBe(200);
    expect(res.body.routeId).toBeNull();
    expect(res.body.stopId).toBeNull();
    expect((await stuRow(stuGoneRoute)).isActive).toBe(false);
  });

  it('only the stored stopId is foreign or missing (route fine), sent back unchanged → 200, stopId null, routeId kept', async () => {
    for (const [id, stopId] of [[stuForeignStop, h.ids.stopB1], [stuGoneStop, 'q323-no-such-stop']] as const) {
      const res = await adminA.put(`/api/students/${id}`).send({ routeId: h.ids.routeA, stopId, firstName: 'Saved' });
      expect(res.status).toBe(200);
      expect(res.body.stopId).toBeNull();
      expect(res.body.routeId).toBe(h.ids.routeA);
      expect(res.body.firstName).toBe('Saved');
    }
  });

  it("changing to school B's route (or stop) → still 404 with the old message, student unchanged (red if the clearing also applies to CHANGED ids)", async () => {
    const before = await stuRow(stuPlain);
    const r = await adminA.put(`/api/students/${stuPlain}`).send({ routeId: h.ids.routeB, isActive: false });
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ message: 'Route not found' });
    const s = await adminA.put(`/api/students/${stuPlain}`).send({ routeId: h.ids.routeA, stopId: h.ids.stopB1 });
    expect(s.status).toBe(404);
    expect(s.body).toEqual({ message: 'Stop not found' });
    expect(await stuRow(stuPlain)).toEqual(before);
  });
});
