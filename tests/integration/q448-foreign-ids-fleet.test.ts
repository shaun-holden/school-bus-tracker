// Q448: ids sent in a body for fleet and student writes must be the caller's
// own school's (storage methods take raw ids and never check the school).
// Covers the body ids not tested elsewhere (see dev1-q448-report.md for the
// ones that are): a student created with company B's school or route, a body
// companyId on the four create routes, a reorder naming company B's school,
// and three cases as a master impersonating company A. Each refusal reads
// back that nothing was written, and is paired with a caller who gets
// through. Real HTTP + real Postgres. Each title names what turns it red.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq, inArray, like } from 'drizzle-orm';
import { buses, routeSchools, routes, schools, students, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let adminA: Agent;
let impersonator: Agent;
let extraSchoolA = '';

const studentsNamed = (firstName: string) => h.db.select().from(students).where(eq(students.firstName, firstName));
const ok = (status: number) => expect([200, 201]).toContain(status);

beforeAll(async () => {
  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  impersonator = await h.loginAs('master');
  expect((await impersonator.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({})).status).toBe(200);
});

afterAll(async () => {
  await impersonator.post('/api/master-admin/stop-impersonating').send({});
  await h.db.delete(routeSchools).where(eq(routeSchools.routeId, h.ids.routeA));
  await h.db.delete(buses).where(like(buses.busNumber, 'Q448-%'));
  await h.db.delete(routes).where(like(routes.name, 'Q448-%'));
});

describe('Q448 pre-checks', () => {
  it('company B\'s school, route and driver are company B\'s; company A\'s are A\'s', async () => {
    expect((await h.db.select().from(schools).where(eq(schools.id, h.ids.schoolB)))[0].companyId).toBe(h.ids.companyB);
    expect((await h.db.select().from(routes).where(eq(routes.id, h.ids.routeB)))[0].companyId).toBe(h.ids.companyB);
    expect((await h.db.select().from(users).where(eq(users.id, h.ids.driverB)))[0]).toMatchObject({ companyId: h.ids.companyB, role: 'driver' });
    expect((await h.db.select().from(schools).where(eq(schools.id, h.ids.schoolA)))[0].companyId).toBe(h.ids.companyA);
  });
});

describe('Q448 POST /api/students with company B\'s ids', () => {
  it('schoolId = company B\'s school → 404 "School not found", no student (red if the isSchoolInCompany check in checkStudentForeignKeys is dropped)', async () => {
    const res = await adminA.post('/api/students').send({ firstName: 'Q448-SchoolB', lastName: 'Kid', schoolId: h.ids.schoolB });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'School not found' });
    expect(await studentsNamed('Q448-SchoolB')).toHaveLength(0);
  });

  it('routeId = company B\'s route → 404 "Route not found", no student (red if the getRouteInCompany check in checkStudentForeignKeys is dropped)', async () => {
    const res = await adminA.post('/api/students').send({ firstName: 'Q448-RouteB', lastName: 'Kid', routeId: h.ids.routeB });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Route not found' });
    expect(await studentsNamed('Q448-RouteB')).toHaveLength(0);
  });

  it('the same create with company A\'s school and route gets through → the student is in company A', async () => {
    const res = await adminA.post('/api/students').send({ firstName: 'Q448-Own', lastName: 'Kid', schoolId: h.ids.schoolA, routeId: h.ids.routeA });
    ok(res.status);
    const [row] = await studentsNamed('Q448-Own');
    expect(row).toMatchObject({ companyId: h.ids.companyA, schoolId: h.ids.schoolA, routeId: h.ids.routeA });
  });
});

describe('Q448 a companyId in the body never wins', () => {
  it('POST /api/schools with companyId = B → the school lands in A (red if validatedData.companyId = user.companyId is dropped from POST /api/schools)', async () => {
    const res = await adminA.post('/api/schools').send({ name: 'Q448-School', address: '1 Test Way', companyId: h.ids.companyB });
    ok(res.status);
    const [row] = await h.db.select().from(schools).where(eq(schools.name, 'Q448-School'));
    expect(row.companyId).toBe(h.ids.companyA);
    extraSchoolA = row.id;
  });

  it('POST /api/buses with companyId = B → the bus lands in A (red if validatedData.companyId = user.companyId is dropped from POST /api/buses)', async () => {
    const res = await adminA.post('/api/buses').send({ busNumber: 'Q448-BUS-1', companyId: h.ids.companyB });
    ok(res.status);
    const [row] = await h.db.select().from(buses).where(eq(buses.busNumber, 'Q448-BUS-1'));
    expect(row.companyId).toBe(h.ids.companyA);
  });

  it('POST /api/routes with companyId = B → the route lands in A (red if validatedData.companyId = user.companyId is dropped from POST /api/routes)', async () => {
    const res = await adminA.post('/api/routes').send({ name: 'Q448-Route-1', companyId: h.ids.companyB });
    ok(res.status);
    const [row] = await h.db.select().from(routes).where(eq(routes.name, 'Q448-Route-1'));
    expect(row.companyId).toBe(h.ids.companyA);
  });

  it('POST /api/students with companyId = B → the student lands in A (red if validatedData.companyId = user.companyId is dropped from POST /api/students)', async () => {
    const res = await adminA.post('/api/students').send({ firstName: 'Q448-CoB', lastName: 'Kid', companyId: h.ids.companyB });
    ok(res.status);
    const [row] = await studentsNamed('Q448-CoB');
    expect(row.companyId).toBe(h.ids.companyA);
  });
});

describe('Q448 PUT /api/routes/:routeId/schools/reorder naming company B\'s school', () => {
  it('routeA with schoolA and a second A school; schoolId = company B\'s school → 404 "School not found on this route", orders unchanged; A\'s own school moves (red if the linked-school check is dropped)', async () => {
    expect(extraSchoolA).not.toBe('');
    await h.db.insert(routeSchools).values([
      { routeId: h.ids.routeA, schoolId: h.ids.schoolA, order: 0 },
      { routeId: h.ids.routeA, schoolId: extraSchoolA, order: 1 },
    ]);
    const orders = async () => JSON.stringify((await h.db.select({ s: routeSchools.schoolId, o: routeSchools.order }).from(routeSchools)
      .where(eq(routeSchools.routeId, h.ids.routeA))).sort((a, b) => a.o - b.o));
    const before = await orders();

    const res = await adminA.put(`/api/routes/${h.ids.routeA}/schools/reorder`).send({ schoolId: h.ids.schoolB, direction: 'up' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'School not found on this route' });
    expect(await orders()).toBe(before);
    expect(await h.db.select().from(routeSchools).where(and(eq(routeSchools.routeId, h.ids.routeA), eq(routeSchools.schoolId, h.ids.schoolB)))).toHaveLength(0);

    const own = await adminA.put(`/api/routes/${h.ids.routeA}/schools/reorder`).send({ schoolId: extraSchoolA, direction: 'up' });
    expect(own.status).toBe(200);
    expect(await orders()).not.toBe(before);
  });
});

describe('Q448 a master impersonating A', () => {
  it('POST /api/students with company B\'s school → 404 "School not found", no student (red if the isSchoolInCompany check in checkStudentForeignKeys is dropped)', async () => {
    const res = await impersonator.post('/api/students').send({ firstName: 'Q448-ImpSchoolB', lastName: 'Kid', schoolId: h.ids.schoolB });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'School not found' });
    expect(await studentsNamed('Q448-ImpSchoolB')).toHaveLength(0);
  });

  it('POST /api/routes with company B\'s driver → 404 "Driver not found", no route; the same with no driver gets through into A (red if the isDriverInCompany check in POST /api/routes is dropped)', async () => {
    const res = await impersonator.post('/api/routes').send({ name: 'Q448-Imp-DriverB', driverId: h.ids.driverB });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Driver not found' });
    expect(await h.db.select().from(routes).where(eq(routes.name, 'Q448-Imp-DriverB'))).toHaveLength(0);

    const own = await impersonator.post('/api/routes').send({ name: 'Q448-Imp-Own' });
    ok(own.status);
    expect((await h.db.select().from(routes).where(eq(routes.name, 'Q448-Imp-Own')))[0].companyId).toBe(h.ids.companyA);
  });

  it('POST /api/buses with companyId = B → the bus lands in the impersonated A (red if validatedData.companyId = user.companyId is dropped from POST /api/buses)', async () => {
    const res = await impersonator.post('/api/buses').send({ busNumber: 'Q448-BUS-IMP', companyId: h.ids.companyB });
    ok(res.status);
    const rows = await h.db.select().from(buses).where(inArray(buses.busNumber, ['Q448-BUS-IMP']));
    expect(rows).toHaveLength(1);
    expect(rows[0].companyId).toBe(h.ids.companyA);
  });
});
