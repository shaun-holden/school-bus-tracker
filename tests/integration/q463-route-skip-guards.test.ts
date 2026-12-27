// Q463: DELETE /api/route-skips/:id has two company guards, and each one is
// proven here on its own (Q434's X-1 case only goes red when both are gone):
// - storage: cancelRouteSkipWithNotice deletes only a skip of the given company;
// - handler: another school's skip is 404 before the "already over" 409.
// Real Postgres (+ real HTTP for the handler). Each title names the clause
// whose deletion turns it red.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { parentNotifications, routeSkips, routes } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const NOTICE_TITLE = 'Q463 made-up notice';

let adminA: Agent;
let skipIds: string[] = [];

async function seedBSkip(startDate: string, endDate: string) {
  const [skip] = await h.db
    .insert(routeSkips)
    .values({ companyId: h.ids.companyB, routeId: h.ids.routeB, startDate, endDate, reason: 'Q463', createdById: h.ids.adminB })
    .returning();
  skipIds.push(skip.id);
  return skip;
}

const skipRow = async (id: string) => (await h.db.select().from(routeSkips).where(eq(routeSkips.id, id)))[0];
const notices = () => h.db.select().from(parentNotifications).where(eq(parentNotifications.title, NOTICE_TITLE));

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
});

afterEach(async () => {
  for (const id of skipIds) await h.db.delete(routeSkips).where(eq(routeSkips.id, id));
  skipIds = [];
  await h.db.delete(parentNotifications).where(eq(parentNotifications.title, NOTICE_TITLE));
});

describe('Q463 DELETE /api/route-skips/:id guards, each alone', () => {
  it('storage: cancelRouteSkipWithNotice(B\'s skip, company A) → deleted false, the skip still there, no notice (red if eq(routeSkips.companyId, companyId) is dropped from cancelRouteSkipWithNotice)', async () => {
    const skip = await seedBSkip('2031-03-03', '2031-03-04');
    expect(skip.companyId).toBe(h.ids.companyB);
    expect((await h.db.select().from(routes).where(eq(routes.id, h.ids.routeB)))[0].companyId).toBe(h.ids.companyB);

    const result = await storage.cancelRouteSkipWithNotice(skip.id, h.ids.companyA, {
      type: 'route_change', title: NOTICE_TITLE, message: 'Q463 made-up body', routeId: h.ids.routeA, busId: null,
      createdById: h.ids.adminA, companyId: h.ids.companyA, isGlobal: false,
    });
    expect(result).toEqual({ deleted: false });
    expect(await skipRow(skip.id)).toEqual(skip);
    expect(await notices()).toHaveLength(0);
  });

  it('handler: adminA on company B\'s skip that is already over → 404 "Not found", not the 409 for a finished one; the skip unchanged (red if skip.companyId !== user.companyId is dropped from DELETE /api/route-skips/:id)', async () => {
    const skip = await seedBSkip('2020-01-06', '2020-01-07');
    expect(skip.companyId).toBe(h.ids.companyB);

    const res = await adminA.delete(`/api/route-skips/${skip.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(res.body).toEqual({ message: 'Not found' });
    expect(await skipRow(skip.id)).toEqual(skip);
  });
});
