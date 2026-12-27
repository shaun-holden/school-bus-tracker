// Q137r: driver shift writes check the route's company before any other
// record, so a caller can't learn whether a route exists from which 404 it
// gets (the Q134-1 kind of leak). driverX is the q8 seed's company-A driver
// whose assignedRouteId is company B's route (bad data). Real HTTP + real
// Postgres. Each title names the clause whose deletion or move turns it red.
import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { routeStopCompletions, routeStops, routes, schoolVisits, schools, systemNotifications, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { seedQ8Extras, Q8_EMAILS, SEED_PASSWORD, type Q8Ids } from './seed';

const h = useIntegrationHarness();
const MARK_STOP = '/api/driver/mark-stop-completed';
const ARRIVAL = '/api/driver-school-arrival';

let q8: Q8Ids;
let driverA: Agent;
let driverX: Agent;

async function login(email: string): Promise<Agent> {
  const agent = h.anon();
  const res = await h.loginAttempt(email, SEED_PASSWORD, agent);
  expect(res.status).toBe(200);
  return agent;
}

const completionsOf = (stopId: string) =>
  h.db.select().from(routeStopCompletions).where(eq(routeStopCompletions.routeStopId, stopId));
const visitsFor = (driverId: string, schoolId: string) =>
  h.db.select().from(schoolVisits).where(and(eq(schoolVisits.driverId, driverId), eq(schoolVisits.schoolId, schoolId)));

beforeAll(async () => {
  q8 = await seedQ8Extras(h.ids);
  // Q114: shift writes require isOnDuty (seeded off duty).
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date() }).where(inArray(users.role, ['driver', 'driver_admin']));
  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  driverA = await h.loginAs('driverA');
  driverX = await login(Q8_EMAILS.driverX);
});

describe('Q137r shift writes: the route\'s company is checked first', () => {
  it('pre-check: driverX is company A\'s, on duty, assigned company B\'s routeB; stopA1 is on routeA (company A); schoolA3 is company A\'s', async () => {
    const [x] = await h.db.select().from(users).where(eq(users.id, q8.driverX));
    expect(x).toMatchObject({ companyId: h.ids.companyA, assignedRouteId: h.ids.routeB, isOnDuty: true });
    const [rb] = await h.db.select().from(routes).where(eq(routes.id, h.ids.routeB));
    expect(rb.companyId).toBe(h.ids.companyB);
    const [stop] = await h.db.select().from(routeStops).where(eq(routeStops.id, h.ids.stopA1));
    expect(stop.routeId).toBe(h.ids.routeA);
    expect((await h.db.select().from(schools).where(eq(schools.id, q8.schoolA3)))[0].companyId).toBe(h.ids.companyA);
    expect(await completionsOf(h.ids.stopA1)).toHaveLength(0);
  });

  it('mark-stop: driverX with company B\'s routeB and company A\'s own stopA1 → 404 "Route not found", not "Stop not found"; no completion (red if the routeStop.routeId === routeId stop check is moved above the isOutsideCallerTenant route check)', async () => {
    const res = await driverX.post(MARK_STOP).send({ routeId: h.ids.routeB, routeStopId: h.ids.stopA1, stopSequence: 1 });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Route not found' });
    expect(await completionsOf(h.ids.stopA1)).toHaveLength(0);
  });

  it('school arrival: driverX at schoolA3 (on no route) → 404 "School not found"; no visit (red if the "School not found" text of the route check changes)', async () => {
    const res = await driverX.post(ARRIVAL).send({ schoolId: q8.schoolA3 });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'School not found' });
    expect(await visitsFor(q8.driverX, q8.schoolA3)).toHaveLength(0);
  });

  it('the caller\'s own route still works: driverA marks stopA1 on routeA → 200, one completion (the seed doesn\'t break the happy path)', async () => {
    try {
      const res = await driverA.post(MARK_STOP).send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1, stopSequence: 1 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(await completionsOf(h.ids.stopA1)).toHaveLength(1);
    } finally {
      await h.db.delete(routeStopCompletions).where(eq(routeStopCompletions.routeStopId, h.ids.stopA1));
      await h.db.delete(systemNotifications).where(eq(systemNotifications.title, 'Bus Arrived at Stop'));
    }
  });
});
