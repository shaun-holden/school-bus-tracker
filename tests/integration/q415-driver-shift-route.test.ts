// Q415 (Q161 M1): a plain driver's GET /api/routes adds the shift route
// (users.assignedRouteId) while on duty, when it is another driver's usual
// route (covering), and only when shiftRouteIfInTenant finds it in the
// driver's own school. Real HTTP + real Postgres.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { users, routes } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let driverA: Agent;
let coverRoute: string;

async function setDuty(isOnDuty: boolean, assignedRouteId: string | null): Promise<void> {
  await h.db
    .update(users)
    .set({ isOnDuty, dutyStartTime: isOnDuty ? new Date() : null, assignedRouteId })
    .where(eq(users.id, h.ids.driverA));
}

async function routeIds(): Promise<string[]> {
  const res = await driverA.get('/api/routes');
  expect(res.status).toBe(200);
  expect(Array.isArray(res.body)).toBe(true);
  return (res.body as { id: string }[]).map((r) => r.id);
}

beforeAll(async () => {
  // A company-A route whose usual driver is another company-A driver, so
  // driverA can only reach it as a shift route (covering).
  const [route] = await h.db
    .insert(routes)
    .values({ companyId: h.ids.companyA, name: 'Q415-Cover-Route', driverId: h.ids.driverA2, schoolId: h.ids.schoolA })
    .returning({ id: routes.id });
  coverRoute = route.id;

  // 1 login (MAX_LOGINS_PER_FILE is 8).
  driverA = await h.loginAs('driverA');
});

afterEach(async () => {
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null, assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
});

describe('Q415 GET /api/routes for a covering driver (X-1)', () => {
  it('on duty covering a company-A route driven by another driver → the list has the usual route and the covering route, once each (positive control)', async () => {
    const [cover] = await h.db.select().from(routes).where(eq(routes.id, coverRoute));
    expect(cover.companyId).toBe(h.ids.companyA);
    expect(cover.driverId).toBe(h.ids.driverA2);
    await setDuty(true, coverRoute);

    const list = await routeIds();
    expect(list).toContain(h.ids.routeA);
    expect(list.filter((id) => id === coverRoute)).toHaveLength(1);
  });

  it('on duty on the usual route → that route once, no duplicate', async () => {
    await setDuty(true, h.ids.routeA);
    const list = await routeIds();
    expect(list.filter((id) => id === h.ids.routeA)).toHaveLength(1);
    expect(list).not.toContain(coverRoute);
  });

  it("on duty with a company-B shift route → not in the list (red if shiftRouteIfInTenant is dropped from the GET /api/routes driver branch)", async () => {
    // Precondition: routeB is company B's and exists, so only the tenant check can drop it.
    const [routeB] = await h.db.select().from(routes).where(eq(routes.id, h.ids.routeB));
    expect(routeB.companyId).toBe(h.ids.companyB);
    await setDuty(true, h.ids.routeB);

    const list = await routeIds();
    expect(list).not.toContain(h.ids.routeB);
    expect(list).toContain(h.ids.routeA);
  });

  it('off duty with a stale shift route id → the covering route is not in the list (red if the isOnDuty check is dropped from the GET /api/routes driver branch)', async () => {
    await setDuty(false, coverRoute);
    const list = await routeIds();
    expect(list).not.toContain(coverRoute);
    expect(list).toContain(h.ids.routeA);
  });

  it('Q421: on duty covering a company-A route that is archived → not in the list (red if the isActive check is dropped from the GET /api/routes driver branch)', async () => {
    await h.db.update(routes).set({ isActive: false }).where(eq(routes.id, coverRoute));
    try {
      const [cover] = await h.db.select().from(routes).where(eq(routes.id, coverRoute));
      expect(cover.isActive).toBe(false);
      expect(cover.companyId).toBe(h.ids.companyA);
      await setDuty(true, coverRoute);

      const list = await routeIds();
      expect(list).not.toContain(coverRoute);
      expect(list).toContain(h.ids.routeA);
    } finally {
      await h.db.update(routes).set({ isActive: true }).where(eq(routes.id, coverRoute));
    }
  });
});
