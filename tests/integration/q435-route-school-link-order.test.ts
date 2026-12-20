// Q435: POST /api/routes/:routeId/schools/:schoolId checks the route's school
// before it looks at the school id, so an admin of school A can't tell a
// school-B route id from a missing one by the reply. Real HTTP + real Postgres.
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { routeSchools, routes, schools } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let adminA: Agent;
const MISSING_SCHOOL = '00000000-0000-4000-8000-000000000435';
const MISSING_ROUTE = '00000000-0000-4000-8000-000000000436';

const linksOf = (routeId: string) => h.db.select().from(routeSchools).where(eq(routeSchools.routeId, routeId));

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
});

describe('Q435 route-school link: the route\'s tenant check comes first', () => {
  it('pre-check: routeB is company B\'s, routeA is company A\'s, the made-up ids don\'t exist', async () => {
    const [rb] = await h.db.select().from(routes).where(eq(routes.id, h.ids.routeB));
    const [ra] = await h.db.select().from(routes).where(eq(routes.id, h.ids.routeA));
    expect(rb.companyId).toBe(h.ids.companyB);
    expect(ra.companyId).toBe(h.ids.companyA);
    expect(await h.db.select().from(schools).where(eq(schools.id, MISSING_SCHOOL))).toHaveLength(0);
    expect(await h.db.select().from(routes).where(eq(routes.id, MISSING_ROUTE))).toHaveLength(0);
  });

  it('adminA, company B\'s route + a missing school → 404 "Route not found", the same as a missing route; no link (red if the route tenant check moves back after the school lookup)', async () => {
    const before = await linksOf(h.ids.routeB);
    const res = await adminA.post(`/api/routes/${h.ids.routeB}/schools/${MISSING_SCHOOL}`).send({});
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Route not found' });

    const missing = await adminA.post(`/api/routes/${MISSING_ROUTE}/schools/${MISSING_SCHOOL}`).send({});
    expect(missing.status).toBe(404);
    expect(res.body).toEqual(missing.body);

    expect(await linksOf(h.ids.routeB)).toEqual(before);
  });

  it('adminA, own route + a missing school → 404 "School not found" (unchanged); no link', async () => {
    const before = await linksOf(h.ids.routeA);
    const res = await adminA.post(`/api/routes/${h.ids.routeA}/schools/${MISSING_SCHOOL}`).send({});
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'School not found' });
    expect(await linksOf(h.ids.routeA)).toEqual(before);
  });
});
