// Q430 (role sweep): admin-only MUTATING endpoints refuse a plain driver and a
// parent of the same school. Each case calls the handler on a company-A row (or
// creates into company A) as driverA and as parentA of company A, expects the
// handler's own non-admin refusal (403), and reads the affected rows back
// unchanged. Only the role clause can refuse here: same company, real rows.
// Endpoints already covered elsewhere for a driver/parent are listed in
// dev2-q430-report.md and not repeated. Real HTTP + real Postgres.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import {
  adminRequests,
  buses,
  companies,
  driverTasks,
  linkCodes,
  parentChildLinks,
  parentNotifications,
  routeSchools,
  routeSkips,
  routeStops,
  routes,
  schools,
  students,
  systemNotifications,
  trips,
  users,
} from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let driverA: Agent;
let parentA: Agent;
let adminA: Agent;
let driverAdminA: Agent;
let staffLimitA: number | null = null;
let skipA = '';
let sysNoticeA = '';
let ROUTE_A_NAME = '';
const NO_TRIP = '00000000-0000-4000-8000-000000000430';

// Rows of `table` where `col` = `value`, sorted, as JSON: "unchanged" means equal JSON.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const snap = async (table: any, col: any, value: string) => {
  const rows = await h.db.select().from(table).where(eq(col, value));
  return JSON.stringify(rows.map((r) => JSON.stringify(r)).sort());
};

type Method = 'post' | 'patch' | 'put' | 'delete';
interface Case {
  /** The handler, as it appears in server/routes.ts. */
  name: string;
  method: Method;
  path: () => string;
  body?: () => Record<string, unknown>;
  /** The rows the call would change (a create: the company's rows in that table). */
  rows: () => Promise<string>;
  /** Roles to check (default both). PUT/DELETE /api/students/:id have their own parent branch. */
  roles?: Array<'driver' | 'parent'>;
}

const A = () => h.ids.companyA;

const CASES: Case[] = [
  {
    name: 'PATCH /api/my-company',
    method: 'patch', path: () => '/api/my-company',
    body: () => ({ name: 'Q430 Renamed' }),
    rows: () => snap(companies, companies.id, A()),
  },
  {
    name: 'POST /api/drivers/:id/deactivate',
    method: 'post', path: () => `/api/drivers/${h.ids.driverA2}/deactivate`,
    rows: () => snap(users, users.id, h.ids.driverA2),
  },
  {
    name: 'POST /api/drivers/:id/reactivate',
    method: 'post', path: () => `/api/drivers/${h.ids.driverA_archived}/reactivate`,
    rows: () => snap(users, users.id, h.ids.driverA_archived),
  },
  {
    name: 'POST /api/drivers',
    method: 'post', path: () => '/api/drivers',
    body: () => ({ email: 'q430-new-driver@example.test', firstName: 'Q', lastName: 'Four', password: 'q430-Pass-123' }),
    rows: () => snap(users, users.companyId, A()),
  },
  {
    name: 'POST /api/employees/invite',
    method: 'post', path: () => '/api/employees/invite',
    body: () => ({ email: 'q430-invite@example.test', firstName: 'Q', lastName: 'Four', role: 'driver' }),
    rows: () => snap(users, users.companyId, A()),
  },
  {
    name: 'PATCH /api/drivers/:id',
    method: 'patch', path: () => `/api/drivers/${h.ids.driverA2}`,
    body: () => ({ firstName: 'Q430' }),
    rows: () => snap(users, users.id, h.ids.driverA2),
  },
  {
    name: 'POST /api/drivers/:id/send-invitation',
    method: 'post', path: () => `/api/drivers/${h.ids.driverA2}/send-invitation`,
    rows: () => snap(users, users.id, h.ids.driverA2),
  },
  {
    name: 'POST /api/admin-requests',
    method: 'post', path: () => '/api/admin-requests',
    body: () => ({ driverId: h.ids.driverA, title: 'Q430', description: 'Q430', priority: 'low' }),
    rows: () => snap(adminRequests, adminRequests.companyId, A()),
  },
  {
    name: 'POST /api/buses',
    method: 'post', path: () => '/api/buses',
    body: () => ({ busNumber: 'Q430-1', capacity: 40 }),
    rows: () => snap(buses, buses.companyId, A()),
  },
  {
    name: 'PATCH /api/buses/:id',
    method: 'patch', path: () => `/api/buses/${h.ids.busA}`,
    body: () => ({ make: 'Q430-Changed' }),
    rows: () => snap(buses, buses.id, h.ids.busA),
  },
  {
    name: 'DELETE /api/buses/:id',
    method: 'delete', path: () => `/api/buses/${h.ids.busA}`,
    rows: () => snap(buses, buses.id, h.ids.busA),
  },
  {
    name: 'PUT /api/buses/:busId/location',
    method: 'put', path: () => `/api/buses/${h.ids.busA}/location`,
    body: () => ({ latitude: '40.3', longitude: '-75.3', speed: '10' }),
    rows: () => snap(buses, buses.id, h.ids.busA),
    roles: ['parent'], // the driver case is q145-bus-location-admin-only
  },
  {
    name: 'POST /api/routes',
    method: 'post', path: () => '/api/routes',
    body: () => ({ name: 'Q430 Route' }),
    rows: () => snap(routes, routes.companyId, A()),
  },
  {
    name: 'PATCH /api/routes/:id',
    method: 'patch', path: () => `/api/routes/${h.ids.routeA}`,
    body: () => ({ name: 'Q430 Renamed' }),
    rows: () => snap(routes, routes.id, h.ids.routeA),
  },
  {
    name: 'POST /api/route-skips',
    method: 'post', path: () => '/api/route-skips',
    body: () => ({ routeId: h.ids.routeA, startDate: '2031-01-06', endDate: '2031-01-06', reason: 'Q430' }),
    rows: () => snap(routeSkips, routeSkips.companyId, A()),
  },
  {
    name: 'DELETE /api/route-skips/:id',
    method: 'delete', path: () => `/api/route-skips/${skipA}`,
    rows: () => snap(routeSkips, routeSkips.companyId, A()),
  },
  {
    name: 'POST /api/routes/:routeId/stops',
    method: 'post', path: () => `/api/routes/${h.ids.routeA}/stops`,
    body: () => ({ name: 'Q430 Stop', address: '1 Q430 Way', order: 9 }),
    rows: () => snap(routeStops, routeStops.routeId, h.ids.routeA),
  },
  {
    name: 'PUT /api/routes/:routeId/schools/reorder',
    method: 'put', path: () => `/api/routes/${h.ids.routeA}/schools/reorder`,
    body: () => ({ schoolIds: [h.ids.schoolA] }),
    rows: () => snap(routeSchools, routeSchools.routeId, h.ids.routeA),
  },
  {
    name: 'POST /api/routes/:routeId/schools/:schoolId',
    method: 'post', path: () => `/api/routes/${h.ids.routeA}/schools/${h.ids.schoolA}`,
    rows: () => snap(routeSchools, routeSchools.routeId, h.ids.routeA),
  },
  {
    name: 'DELETE /api/routes/:routeId/schools/:schoolId',
    method: 'delete', path: () => `/api/routes/${h.ids.routeA}/schools/${h.ids.schoolA}`,
    rows: () => snap(routeSchools, routeSchools.routeId, h.ids.routeA),
  },
  {
    name: 'POST /api/schools',
    method: 'post', path: () => '/api/schools',
    body: () => ({ name: 'Q430 School', address: '2 Q430 Way' }),
    rows: () => snap(schools, schools.companyId, A()),
  },
  {
    name: 'PATCH /api/schools/:id',
    method: 'patch', path: () => `/api/schools/${h.ids.schoolA}`,
    body: () => ({ name: 'Q430 Renamed' }),
    rows: () => snap(schools, schools.id, h.ids.schoolA),
  },
  {
    name: 'DELETE /api/schools/:id',
    method: 'delete', path: () => `/api/schools/${h.ids.schoolA}`,
    rows: () => snap(schools, schools.id, h.ids.schoolA),
  },
  {
    name: 'POST /api/driver-tasks',
    method: 'post', path: () => '/api/driver-tasks',
    body: () => ({ assignedToId: h.ids.driverA, title: 'Q430', description: 'Q430', priority: 'low' }),
    rows: () => snap(driverTasks, driverTasks.companyId, A()),
  },
  {
    name: 'PUT /api/students/:id',
    method: 'put', path: () => `/api/students/${h.ids.studentA}`,
    body: () => ({ firstName: 'Q430' }),
    rows: () => snap(students, students.id, h.ids.studentA),
    roles: ['driver'], // a parent takes the parent branch (q173-parent-student-edit)
  },
  {
    name: 'DELETE /api/students/:id',
    method: 'delete', path: () => `/api/students/${h.ids.studentA}`,
    rows: () => snap(students, students.id, h.ids.studentA),
    roles: ['driver'], // a parent takes the parent branch
  },
  {
    name: 'POST /api/notifications',
    method: 'post', path: () => '/api/notifications',
    body: () => ({ title: 'Q430', message: 'Q430', type: 'info' }),
    rows: () => snap(parentNotifications, parentNotifications.companyId, A()),
  },
  {
    name: 'DELETE /api/notifications/:id',
    method: 'delete', path: () => `/api/notifications/${h.ids.noticeA}`,
    rows: () => snap(parentNotifications, parentNotifications.id, h.ids.noticeA),
  },
  {
    name: 'POST /api/system-notifications',
    method: 'post', path: () => '/api/system-notifications',
    body: () => ({ title: 'Q430', message: 'Q430', recipientRole: 'all_parents', type: 'info' }),
    rows: () => snap(systemNotifications, systemNotifications.companyId, A()),
  },
  {
    name: 'DELETE /api/system-notifications/:id',
    method: 'delete', path: () => `/api/system-notifications/${sysNoticeA}`,
    rows: () => snap(systemNotifications, systemNotifications.companyId, A()),
  },
  {
    name: 'DELETE /api/link-codes/:id',
    method: 'delete', path: () => `/api/link-codes/${h.ids.linkCodeA}`,
    rows: () => snap(linkCodes, linkCodes.id, h.ids.linkCodeA),
  },
  {
    name: 'POST /api/students/:studentId/regenerate-code',
    method: 'post', path: () => `/api/students/${h.ids.studentA}/regenerate-code`,
    rows: () => snap(linkCodes, linkCodes.studentId, h.ids.studentA),
  },
  {
    name: 'DELETE /api/students/:studentId/parents/:parentId',
    method: 'delete', path: () => `/api/students/${h.ids.studentA}/parents/${h.ids.parentA}`,
    rows: () => snap(parentChildLinks, parentChildLinks.studentId, h.ids.studentA),
  },
  {
    name: 'PATCH /api/users/:id/role',
    method: 'patch', path: () => `/api/users/${h.ids.driverA2}/role`,
    body: () => ({ role: 'parent' }),
    rows: () => snap(users, users.id, h.ids.driverA2),
  },
  {
    name: 'POST /api/admin/parents/:id/remove',
    method: 'post', path: () => `/api/admin/parents/${h.ids.parentA}/remove`,
    rows: () => snap(users, users.id, h.ids.parentA),
  },
  {
    // No trip row is needed: the role check runs before the trip is loaded.
    name: 'POST /api/admin/trips/:id/events',
    method: 'post', path: () => `/api/admin/trips/${NO_TRIP}/events`,
    body: () => ({ type: 'note', note: 'Q430' }),
    rows: () => snap(trips, trips.companyId, A()),
  },
  // Below: covered for a driver elsewhere (see the report); the parent case is new here.
  {
    name: 'POST /api/admin/trips/:id/close',
    method: 'post', path: () => `/api/admin/trips/${NO_TRIP}/close`,
    body: () => ({ reason: 'Q430' }),
    rows: () => snap(trips, trips.companyId, A()),
    roles: ['parent'], // driver: q393-trip-record
  },
  {
    name: 'POST /api/routes/:id/archive',
    method: 'post', path: () => `/api/routes/${h.ids.routeA}/archive`,
    rows: () => snap(routes, routes.id, h.ids.routeA),
    roles: ['parent'], // driver: q170-route-archive
  },
  {
    name: 'POST /api/routes/:id/restore',
    method: 'post', path: () => `/api/routes/${h.ids.routeA}/restore`,
    rows: () => snap(routes, routes.id, h.ids.routeA),
    roles: ['parent'], // driver: q170-route-archive
  },
  {
    name: 'DELETE /api/routes/:id',
    method: 'delete', path: () => `/api/routes/${h.ids.routeA}`,
    body: () => ({ confirmName: ROUTE_A_NAME }),
    rows: () => snap(routes, routes.id, h.ids.routeA),
    roles: ['parent'], // driver: q170-route-archive
  },
  {
    name: 'POST /api/link-codes',
    method: 'post', path: () => '/api/link-codes',
    body: () => ({ studentId: h.ids.studentA, maxUses: 2, expiresInDays: 7 }),
    rows: () => snap(linkCodes, linkCodes.studentId, h.ids.studentA),
    roles: ['parent'], // driver: q174-link-code-range
  },
  {
    name: 'POST /api/students',
    method: 'post', path: () => '/api/students',
    body: () => ({ firstName: 'Q430', lastName: 'Driver' }),
    rows: () => snap(students, students.companyId, A()),
    roles: ['driver'], // parent: q192-parent-links-only, q196-student-parent-default
  },
];

beforeAll(async () => {
  // Q433: lift company A's staff cap (the seeded Professional cap is 5 and A is
  // at it), so the plan cap can't refuse POST /api/drivers or
  // /api/employees/invite before the admin check does. Put back in afterAll.
  staffLimitA = (await h.db.select({ v: companies.staffUserLimit }).from(companies).where(eq(companies.id, h.ids.companyA)))[0].v;
  await h.db.update(companies).set({ staffUserLimit: null }).where(eq(companies.id, h.ids.companyA));

  // Company-A rows the seed doesn't have: a route-school link, a route skip and a
  // company-wide system notice, so the deletes/reorder target a real A row.
  await h.db.insert(routeSchools).values({ routeId: h.ids.routeA, schoolId: h.ids.schoolA, order: 0 });
  [{ id: skipA }] = await h.db
    .insert(routeSkips)
    .values({ companyId: h.ids.companyA, routeId: h.ids.routeA, startDate: '2031-01-05', endDate: '2031-01-05', reason: 'Q430', createdById: h.ids.adminA })
    .returning({ id: routeSkips.id });
  [{ id: sysNoticeA }] = await h.db
    .insert(systemNotifications)
    .values({ companyId: h.ids.companyA, senderId: h.ids.adminA, senderRole: 'admin', recipientRole: 'all_parents', title: 'Q430', message: 'Q430' })
    .returning({ id: systemNotifications.id });

  ROUTE_A_NAME = (await h.db.select({ name: routes.name }).from(routes).where(eq(routes.id, h.ids.routeA)))[0].name ?? '';

  // 4 logins (MAX_LOGINS_PER_FILE is 8).
  driverA = await h.loginAs('driverA');
  parentA = await h.loginAs('parentA');
  adminA = await h.loginAs('adminA');
  driverAdminA = await h.loginAs('driverAdminA');
});

afterAll(async () => {
  // Remove the rows this file made (the next file resets the database anyway).
  await h.db.delete(systemNotifications).where(inArray(systemNotifications.id, [sysNoticeA].filter(Boolean)));
  await h.db.delete(routeSkips).where(inArray(routeSkips.id, [skipA].filter(Boolean)));
  await h.db.delete(routeSchools).where(eq(routeSchools.routeId, h.ids.routeA));
  // Q433: company A's staff cap back.
  await h.db.update(companies).set({ staffUserLimit: staffLimitA }).where(eq(companies.id, h.ids.companyA));
});

describe('Q430 admin-only actions refuse a driver and a parent of the same school', () => {
  it('the callers are company A\'s plain driver and parent', async () => {
    const rows = await h.db.select({ id: users.id, role: users.role, companyId: users.companyId })
      .from(users).where(inArray(users.id, [h.ids.driverA, h.ids.parentA]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(h.ids.driverA)).toMatchObject({ role: 'driver', companyId: h.ids.companyA });
    expect(byId.get(h.ids.parentA)).toMatchObject({ role: 'parent', companyId: h.ids.companyA });
  });

  for (const c of CASES) {
    for (const role of c.roles ?? (['driver', 'parent'] as const)) {
      it(`${role} → 403, rows unchanged (red if the admin check is dropped from ${c.name})`, async () => {
        const agent = role === 'driver' ? driverA : parentA;
        const before = await c.rows();
        let req = agent[c.method](c.path());
        if (c.body) req = req.send(c.body());
        const res = await req;
        expect(res.status, `${c.name} as ${role}: ${JSON.stringify(res.body)}`).toBe(403);
        expect(await c.rows()).toBe(before);
      });
    }
  }
});

// Q433 (DeShaun 20 Dec, "Keep it"): a Driver + Admin may start a subscription
// checkout, like a plain admin; a driver and a parent may not. Company A is set
// up as already subscribed, so a caller the role check lets through gets the
// 409 ALREADY_SUBSCRIBED refusal, which the handler sends before any outside
// payment call.
describe('Q433 POST /api/business/create-checkout-session roles', () => {
  const CHECKOUT = '/api/business/create-checkout-session';
  let billingBefore: { stripeSubscriptionId: string | null; billingStatus: string | null };

  beforeAll(async () => {
    const [row] = await h.db
      .select({ stripeSubscriptionId: companies.stripeSubscriptionId, billingStatus: companies.billingStatus })
      .from(companies)
      .where(eq(companies.id, A()));
    billingBefore = row;
    await h.db.update(companies).set({ stripeSubscriptionId: 'sub_q433_made_up', billingStatus: 'active' }).where(eq(companies.id, A()));
  });

  afterAll(async () => {
    await h.db
      .update(companies)
      .set({ stripeSubscriptionId: billingBefore.stripeSubscriptionId, billingStatus: billingBefore.billingStatus as 'active' | null })
      .where(eq(companies.id, A()));
  });

  it('company A is set up as subscribed, and the callers are its admin and Driver + Admin', async () => {
    const [company] = await h.db.select().from(companies).where(eq(companies.id, A()));
    expect(company).toMatchObject({ stripeSubscriptionId: 'sub_q433_made_up', billingStatus: 'active' });
    const rows = await h.db.select({ id: users.id, role: users.role, companyId: users.companyId })
      .from(users).where(inArray(users.id, [h.ids.adminA, h.ids.driverAdminA]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(h.ids.adminA)).toMatchObject({ role: 'admin', companyId: A() });
    expect(byId.get(h.ids.driverAdminA)).toMatchObject({ role: 'driver_admin', companyId: A() });
  });

  for (const role of ['admin', 'driver_admin'] as const) {
    it(`${role} → 409 ALREADY_SUBSCRIBED, so the isAdminRole check in create-checkout-session let it through (red if that check allows only role admin)`, async () => {
      const agent = role === 'admin' ? adminA : driverAdminA;
      const before = await snap(companies, companies.id, A());
      const res = await agent.post(CHECKOUT).send({ priceId: 'price_q433_made_up' });
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body.code).toBe('ALREADY_SUBSCRIBED');
      expect(await snap(companies, companies.id, A())).toBe(before);
    });
  }

  for (const role of ['driver', 'parent'] as const) {
    it(`${role} → 403, company unchanged (red if the isAdminRole check in create-checkout-session is dropped)`, async () => {
      const agent = role === 'driver' ? driverA : parentA;
      const before = await snap(companies, companies.id, A());
      const res = await agent.post(CHECKOUT).send({ priceId: 'price_q433_made_up' });
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      expect(res.body).toEqual({ message: 'Only company admins can create checkout sessions' });
      expect(await snap(companies, companies.id, A())).toBe(before);
    });
  }
});
