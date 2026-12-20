// Q434 (X-3 + X-1, gaps from the Q424/Q427 sweeps): more reads keep to the
// caller's school, and DELETE /api/route-skips/:id refuses another school's
// skip. Each read gets a company-B row it would return without its company
// filter (pre-checked), then: A's row present, B's absent, for the right
// caller, and for a master impersonating A where the read serves one.
// Real HTTP + real Postgres.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { users, buses, routes, routeSkips, systemNotifications } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let adminA: Agent;
let driverA: Agent;
let driverAdminA: Agent;
let impersonator: Agent; // master admin impersonating company A

async function listIds(agent: Agent, path: string): Promise<string[]> {
  const res = await agent.get(path);
  expect(res.status, `${path} ${res.text}`).toBe(200);
  expect(Array.isArray(res.body)).toBe(true);
  return (res.body as { id: string }[]).map((r) => r.id);
}

/** Each caller sees A's row and never B's. */
async function expectScoped(callers: Array<[string, Agent]>, path: string, rowA: string, rowB: string): Promise<void> {
  for (const [who, agent] of callers) {
    const ids = await listIds(agent, path);
    expect(ids, `${who}: ${path} has A's row`).toContain(rowA);
    expect(ids, `${who}: ${path} leaks B's row`).not.toContain(rowB);
  }
}

const companyOf = async (id: string) => (await h.db.select({ c: users.companyId }).from(users).where(eq(users.id, id)))[0].c;

beforeAll(async () => {
  // 4 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  driverA = await h.loginAs('driverA');
  driverAdminA = await h.loginAs('driverAdminA');
  impersonator = await h.loginAs('master');
  const imp = await impersonator.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({});
  expect(imp.status).toBe(200);
});

afterAll(async () => {
  await impersonator.post('/api/master-admin/stop-impersonating').send({});
});

describe('Q434 X-3 reads keep to the school', () => {
  it('pre-check: driverA and driverAdminA are company A\'s, driverB is company B\'s and active', async () => {
    expect(await companyOf(h.ids.driverA)).toBe(h.ids.companyA);
    expect(await companyOf(h.ids.driverAdminA)).toBe(h.ids.companyA);
    const [b] = await h.db.select().from(users).where(eq(users.id, h.ids.driverB));
    expect(b).toMatchObject({ companyId: h.ids.companyB, role: 'driver', isActive: true });
  });

  it('GET /api/company-users: adminA and the impersonator see driverA, not driverB (red if getUsersByCompanyId(user.companyId) loses its companyId filter)', async () => {
    await expectScoped([['adminA', adminA], ['impersonator', impersonator]], '/api/company-users', h.ids.driverA, h.ids.driverB);
  });

  it('GET /api/driver-names: adminA and the impersonator see driverA, not driverB (red if getActiveDrivers drops eq(users.companyId, companyId))', async () => {
    await expectScoped([['adminA', adminA], ['impersonator', impersonator]], '/api/driver-names', h.ids.driverA, h.ids.driverB);
  });

  it('GET /api/driver-profiles-checkin: driverAdminA and the impersonator see driverA, not driverB (red if getActiveDrivers drops eq(users.companyId, companyId))', async () => {
    await expectScoped([['driverAdminA', driverAdminA], ['impersonator', impersonator]], '/api/driver-profiles-checkin', h.ids.driverA, h.ids.driverB);
  });

  it('GET /api/system-notifications (admin list): adminA and the impersonator see A\'s notice, not B\'s (red if getSystemNotificationsForAdmin drops eq(systemNotifications.companyId, companyId))', async () => {
    const rows = await h.db
      .insert(systemNotifications)
      .values([
        { companyId: h.ids.companyA, senderId: h.ids.adminA, senderRole: 'admin', recipientRole: 'all_drivers', title: 'Q434-A', message: 'Q434 notice A' },
        { companyId: h.ids.companyB, senderId: h.ids.adminB, senderRole: 'admin', recipientRole: 'all_drivers', title: 'Q434-B', message: 'Q434 notice B' },
      ])
      .returning({ id: systemNotifications.id, companyId: systemNotifications.companyId });
    const [noticeA, noticeB] = rows;
    try {
      expect(noticeA.companyId).toBe(h.ids.companyA);
      expect(noticeB.companyId).toBe(h.ids.companyB);
      await expectScoped([['adminA', adminA], ['impersonator', impersonator]], '/api/system-notifications', noticeA.id, noticeB.id);
    } finally {
      await h.db.delete(systemNotifications).where(inArray(systemNotifications.id, [noticeA.id, noticeB.id]));
    }
  });

  it('GET /api/driver/my-bus: driverA gets busA; with busA unassigned and company B\'s busB (bad data) naming driverA, null, never busB (red if companyScope is bypassed in GET /api/driver/my-bus)', async () => {
    const [busB] = await h.db.select().from(buses).where(eq(buses.id, h.ids.busB));
    expect(busB.companyId).toBe(h.ids.companyB);
    const busBDriver = busB.driverId;

    const own = await driverA.get('/api/driver/my-bus');
    expect(own.status).toBe(200);
    expect(own.body?.id).toBe(h.ids.busA);

    try {
      await h.db.update(buses).set({ driverId: null }).where(eq(buses.id, h.ids.busA));
      await h.db.update(buses).set({ driverId: h.ids.driverA }).where(eq(buses.id, h.ids.busB));
      const res = await driverA.get('/api/driver/my-bus');
      expect(res.status).toBe(200);
      expect(res.body).toBeNull();
    } finally {
      await h.db.update(buses).set({ driverId: h.ids.driverA }).where(eq(buses.id, h.ids.busA));
      await h.db.update(buses).set({ driverId: busBDriver }).where(eq(buses.id, h.ids.busB));
    }
  });
});

describe('Q434 X-1 DELETE /api/route-skips/:id', () => {
  // Two guards: the handler's company check and the company filter in the
  // storage delete (cancelRouteSkipWithNotice). Either alone still refuses.
  it('adminA on company B\'s skip → 404 "Not found", the skip unchanged (red only if both skip.companyId !== user.companyId in DELETE /api/route-skips/:id and eq(routeSkips.companyId, companyId) in cancelRouteSkipWithNotice are dropped)', async () => {
    expect((await h.db.select().from(routes).where(eq(routes.id, h.ids.routeB)))[0].companyId).toBe(h.ids.companyB);
    const [skip] = await h.db
      .insert(routeSkips)
      .values({ companyId: h.ids.companyB, routeId: h.ids.routeB, startDate: '2031-02-03', endDate: '2031-02-04', reason: 'Q434', createdById: h.ids.adminB })
      .returning();
    try {
      expect(skip.companyId).toBe(h.ids.companyB);
      const res = await adminA.delete(`/api/route-skips/${skip.id}`);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ message: 'Not found' });
      expect((await h.db.select().from(routeSkips).where(eq(routeSkips.id, skip.id)))[0]).toEqual(skip);
    } finally {
      await h.db.delete(routeSkips).where(eq(routeSkips.id, skip.id));
    }
  });
});
