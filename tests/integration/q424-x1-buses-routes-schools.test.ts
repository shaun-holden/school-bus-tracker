// Q424 (X-1 sweep A): record-by-id guards for buses, routes and schools. An
// admin of company A calls each handler on a company-B row; the B row is
// pre-checked as B's, the reply is the masked 404, and the row is read back
// unchanged. q40 already calls these with a company-B id but checks the reply
// only; route archive/restore/delete, route-school reorder and link are fully
// covered elsewhere (listed in dev1-q424-report.md). Real HTTP + real Postgres.
import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { buses, routes, routeStops, routeSchools, schools } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let adminA: Agent;

const busB = async () => (await h.db.select().from(buses).where(eq(buses.id, h.ids.busB)))[0];
const routeB = async () => (await h.db.select().from(routes).where(eq(routes.id, h.ids.routeB)))[0];
const schoolB = async () => (await h.db.select().from(schools).where(eq(schools.id, h.ids.schoolB)))[0];

beforeAll(async () => {
  // 1 login (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
});

describe('Q424 buses: adminA on company B\'s bus (X-1)', () => {
  it('PATCH /api/buses/:id → 404 "Bus not found", busB unchanged (red if isOutsideCallerTenant(user, existingBus.companyId) is dropped from PATCH /api/buses/:id)', async () => {
    const before = await busB();
    expect(before.companyId).toBe(h.ids.companyB);
    const res = await adminA.patch(`/api/buses/${h.ids.busB}`).send({ make: 'Q424-Changed' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Bus not found' });
    expect(await busB()).toEqual(before);
  });

  it('DELETE /api/buses/:id → 404 "Bus not found", busB still there (red if isOutsideCallerTenant(user, bus.companyId) is dropped from DELETE /api/buses/:id)', async () => {
    const before = await busB();
    expect(before.companyId).toBe(h.ids.companyB);
    const res = await adminA.delete(`/api/buses/${h.ids.busB}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Bus not found' });
    expect(await busB()).toEqual(before);
  });

  it('PUT /api/buses/:busId/location → 404 "Bus not found", busB\'s position unchanged (red if isOutsideCallerTenant(user, existingBus.companyId) is dropped from PUT /api/buses/:busId/location)', async () => {
    const before = await busB();
    expect(before.companyId).toBe(h.ids.companyB);
    const res = await adminA.put(`/api/buses/${h.ids.busB}/location`).send({ latitude: 1, longitude: 1 });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Bus not found' });
    const after = await busB();
    expect(after.currentLatitude).toBe(before.currentLatitude);
    expect(after.currentLongitude).toBe(before.currentLongitude);
  });
});

describe('Q424 routes: adminA on company B\'s route (X-1)', () => {
  it('PATCH /api/routes/:id → 404 "Route not found", routeB unchanged (red if isOutsideCallerTenant(user, existingRoute.companyId) is dropped from PATCH /api/routes/:id)', async () => {
    const before = await routeB();
    expect(before.companyId).toBe(h.ids.companyB);
    const res = await adminA.patch(`/api/routes/${h.ids.routeB}`).send({ name: 'Q424-Changed' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Route not found' });
    expect(await routeB()).toEqual(before);
  });

  it('POST /api/routes/:routeId/stops → 404 "Route not found", no stop added to routeB (red if isOutsideCallerTenant(user, route.companyId) is dropped from POST /api/routes/:routeId/stops)', async () => {
    expect((await routeB()).companyId).toBe(h.ids.companyB);
    const stopsBefore = await h.db.select().from(routeStops).where(eq(routeStops.routeId, h.ids.routeB));
    expect(stopsBefore.length).toBeGreaterThan(0);
    const res = await adminA.post(`/api/routes/${h.ids.routeB}/stops`).send({ name: 'Q424 stop', address: 'Q424 Rd', order: 9 });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Route not found' });
    expect(await h.db.select().from(routeStops).where(eq(routeStops.routeId, h.ids.routeB))).toEqual(stopsBefore);
  });

  it('DELETE /api/routes/:routeId/schools/:schoolId → 404 "Route not found", routeB keeps its school link (red if isOutsideCallerTenant(user, route.companyId) is dropped from DELETE /api/routes/:routeId/schools/:schoolId)', async () => {
    // The base harness seeds no routeSchools rows, so link routeB → schoolB.
    const [link] = await h.db.insert(routeSchools).values({ routeId: h.ids.routeB, schoolId: h.ids.schoolB, order: 0 }).returning({ id: routeSchools.id });
    try {
      expect((await routeB()).companyId).toBe(h.ids.companyB);
      const res = await adminA.delete(`/api/routes/${h.ids.routeB}/schools/${h.ids.schoolB}`);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ message: 'Route not found' });
      const links = await h.db
        .select()
        .from(routeSchools)
        .where(and(eq(routeSchools.routeId, h.ids.routeB), eq(routeSchools.schoolId, h.ids.schoolB)));
      expect(links.map((l) => l.id)).toEqual([link.id]);
    } finally {
      await h.db.delete(routeSchools).where(eq(routeSchools.id, link.id));
    }
  });
});

describe('Q424 schools: adminA on company B\'s school (X-1)', () => {
  it('PATCH /api/schools/:id → 404 "School not found", schoolB unchanged (red if isOutsideCallerTenant(user, existing.companyId) is dropped from PATCH /api/schools/:id)', async () => {
    const before = await schoolB();
    expect(before.companyId).toBe(h.ids.companyB);
    const res = await adminA.patch(`/api/schools/${h.ids.schoolB}`).send({ name: 'Q424-Changed' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'School not found' });
    expect(await schoolB()).toEqual(before);
  });

  it('DELETE /api/schools/:id → 404 "School not found", schoolB still there (red if isOutsideCallerTenant(user, school.companyId) is dropped from DELETE /api/schools/:id)', async () => {
    const before = await schoolB();
    expect(before.companyId).toBe(h.ids.companyB);
    const res = await adminA.delete(`/api/schools/${h.ids.schoolB}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'School not found' });
    expect(await schoolB()).toEqual(before);
  });
});
