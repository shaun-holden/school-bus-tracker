// Q453 (role sweep): a plain driver of company A is refused on every office,
// parent and master route in server/routes.ts, on duty and off duty. The
// route list is read from routes.ts as text and every route sits in exactly
// one list below:
//   DRIVER_OPEN - open to a plain driver on purpose (reason from the code);
//   REFUSED     - called here as driverA, with real company-A ids;
//   COVERED     - the driver case is already held by another file (named);
//   GAPS        - open to a driver with no reason found: it.todo, see the report.
// Each REFUSED case has a caller who gets through (an admin, parent or master
// of the same school), so a mistyped route can't pass as "refused", and five
// office reads are opened by a Driver + Admin (positive control). The
// refusal text is pinned per route, so a later rule can't stand in for the
// role check. After the driver's calls, the rows read back unchanged.
// Real HTTP + real Postgres. Logins: 5 (cap 8).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import {
  adminRequests,
  buses,
  companies,
  driverTasks,
  linkCodes,
  notificationReads,
  parentChildLinks,
  parentNotifications,
  routeSkips,
  routeStops,
  routes,
  schools,
  studentAttendance,
  studentCheckIns,
  students,
  systemNotifications,
  trips,
  users,
} from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

type Who = 'admin' | 'parent' | 'master';
type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
interface Case {
  /** "METHOD /path" exactly as in server/routes.ts. */
  route: string;
  path: () => string;
  body?: () => Record<string, unknown>;
  /** The driver's refusal text (the role check's own message). */
  text: string;
  /** The driver's refusal status (default 403). */
  status?: number;
  /** The clause whose removal lets the driver in. */
  guard: string;
  /** Who gets through, and with what body (writes: an invalid one, so nothing changes). */
  control: Who;
  controlBody?: () => Record<string, unknown>;
  /** The control's status (default: 200 for a GET, anything but 401/403 for a write). */
  controlStatus?: number;
}

const NO_ID = '00000000-0000-4000-8000-000000000453';
const A = () => h.ids.companyA;
const ADM = 'isAdminRole(user.role)';
const PAR = 'isParentRole(user.role)';
const MASTER_MW = 'the isMasterAdmin middleware';

const REFUSED: Case[] = [
  // ---- office reads ----
  { route: 'GET /api/company-users', path: () => '/api/company-users', text: 'Unauthorized', guard: ADM, control: 'admin' },
  { route: 'GET /api/my-company', path: () => '/api/my-company', text: 'Unauthorized', guard: ADM, control: 'admin' },
  { route: 'GET /api/drivers', path: () => '/api/drivers', text: 'Unauthorized - admin required', guard: ADM, control: 'admin' },
  { route: 'GET /api/drivers/active', path: () => '/api/drivers/active', text: 'Unauthorized - admin required', guard: ADM, control: 'admin' },
  { route: 'GET /api/drivers/archived', path: () => '/api/drivers/archived', text: 'Unauthorized - admin required', guard: ADM, control: 'admin' },
  { route: 'GET /api/admin/parents', path: () => '/api/admin/parents', text: 'Unauthorized - admin required', guard: ADM, control: 'admin' },
  { route: 'GET /api/drivers/:id/invitation-status', path: () => `/api/drivers/${h.ids.driverA2}/invitation-status`, text: 'Unauthorized - admin required', guard: ADM, control: 'admin' },
  { route: 'GET /api/students', path: () => '/api/students', text: 'Unauthorized', guard: `else if (${ADM}) … else 403`, control: 'admin' },
  { route: 'GET /api/students/:id', path: () => `/api/students/${h.ids.studentA}`, text: 'Unauthorized access', guard: ADM, control: 'admin' },
  { route: 'GET /api/route-skips', path: () => '/api/route-skips', text: 'Unauthorized - admin required', guard: ADM, control: 'admin' },
  { route: 'GET /api/attendance', path: () => '/api/attendance', text: 'Unauthorized - admin required', guard: ADM, control: 'admin' },
  { route: 'GET /api/gps-simulator', path: () => '/api/gps-simulator', text: 'Unauthorized - admin required', guard: ADM, control: 'admin' },
  { route: 'GET /api/on-duty-drivers', path: () => '/api/on-duty-drivers', text: 'Unauthorized - admins only', guard: ADM, control: 'admin' },
  { route: 'GET /api/routes/:routeId/schools', path: () => `/api/routes/${h.ids.routeA}/schools`, text: 'Unauthorized - admin access required', guard: ADM, control: 'admin' },
  { route: 'GET /api/attendance/route/:routeId', path: () => `/api/attendance/route/${h.ids.routeA}`, text: 'Unauthorized - admin required', guard: ADM, control: 'admin' },
  { route: 'GET /api/notifications', path: () => '/api/notifications', text: 'Unauthorized - admin required', guard: ADM, control: 'admin' },
  { route: 'GET /api/students/:studentId/link-codes', path: () => `/api/students/${h.ids.studentA}/link-codes`, text: 'Unauthorized - admin required', guard: ADM, control: 'admin' },
  { route: 'GET /api/students/:studentId/linked-parents', path: () => `/api/students/${h.ids.studentA}/linked-parents`, text: 'Unauthorized - admin required', guard: ADM, control: 'admin' },
  { route: 'GET /api/reports/journeys', path: () => '/api/reports/journeys', text: 'Only admins can view journey reports', guard: ADM, control: 'admin' },
  // ---- master-only ----
  { route: 'GET /api/master-admin/companies', path: () => '/api/master-admin/companies', text: 'Forbidden - master admin access required', guard: MASTER_MW, control: 'master' },
  { route: 'GET /api/master-admin/companies/status/:status', path: () => '/api/master-admin/companies/status/approved', text: 'Forbidden - master admin access required', guard: MASTER_MW, control: 'master' },
  { route: 'GET /api/master-admin/companies/:id', path: () => `/api/master-admin/companies/${h.ids.companyA}`, text: 'Forbidden - master admin access required', guard: MASTER_MW, control: 'master' },
  { route: 'GET /api/master-admin/stats', path: () => '/api/master-admin/stats', text: 'Forbidden - master admin access required', guard: MASTER_MW, control: 'master' },
  { route: 'POST /api/master-admin/stop-impersonating', path: () => '/api/master-admin/stop-impersonating', text: 'Forbidden', guard: "realUser.role !== 'master_admin'", control: 'master' },
  // ---- office writes not in q430 ----
  { route: 'POST /api/business/create-checkout-session', path: () => '/api/business/create-checkout-session', body: () => ({ planType: 'starter' }), text: 'Only company admins can create checkout sessions', guard: ADM, control: 'admin', controlBody: () => ({ planType: 'not-a-plan' }) },
  // ---- parent-only ----
  { route: 'GET /api/parent/route-skips', path: () => '/api/parent/route-skips', text: 'Unauthorized', guard: PAR, control: 'parent' },
  { route: 'POST /api/students/:studentId/absence', path: () => `/api/students/${h.ids.studentA}/absence`, body: () => ({ date: '2031-01-06', reason: 'Q453' }), text: 'Unauthorized', guard: PAR, control: 'parent', controlBody: () => ({}) },
  { route: 'GET /api/parent-notifications', path: () => '/api/parent-notifications', text: 'Unauthorized - parent required', guard: PAR, control: 'parent' },
  { route: 'GET /api/parent-notifications/unread-count', path: () => '/api/parent-notifications/unread-count', text: 'Unauthorized - parent required', guard: PAR, control: 'parent' },
  { route: 'GET /api/parent/children-buses', path: () => '/api/parent/children-buses', text: 'Unauthorized - parent required', guard: PAR, control: 'parent' },
  { route: 'POST /api/notifications/:id/read', path: () => `/api/notifications/${h.ids.noticeA}/read`, text: 'Unauthorized - parent required', guard: PAR, control: 'parent', controlStatus: 200 },
  { route: 'POST /api/notifications/mark-all-read', path: () => '/api/notifications/mark-all-read', text: 'Unauthorized - parent required', guard: PAR, control: 'parent', controlStatus: 200 },
  { route: 'POST /api/link-child', path: () => '/api/link-child', body: () => ({ code: 'TNT-ZZZZZZZZ' }), text: 'Unauthorized - parent role required', guard: PAR, control: 'parent', controlBody: () => ({}) },
  { route: 'GET /api/my-children', path: () => '/api/my-children', text: 'Unauthorized - parent role required', guard: PAR, control: 'parent' },
  { route: 'GET /api/parent/stop-progress/:studentId', path: () => `/api/parent/stop-progress/${h.ids.studentA}`, text: 'Only parents can access this', guard: PAR, control: 'parent' },
  { route: 'POST /api/check-in/enable', path: () => '/api/check-in/enable', body: () => ({ studentId: h.ids.studentA }), text: 'Only parents can enable check-in', guard: PAR, control: 'parent', controlBody: () => ({}) },
  { route: 'POST /api/check-in/disable', path: () => '/api/check-in/disable', body: () => ({ studentId: h.ids.studentA }), text: 'Only parents can disable check-in', guard: PAR, control: 'parent', controlBody: () => ({}) },
  { route: 'GET /api/check-in/status', path: () => '/api/check-in/status', text: 'Only parents can view check-in status', guard: PAR, control: 'parent' },
  { route: 'GET /api/parent/children-attendance', path: () => '/api/parent/children-attendance', text: 'Only parents can view attendance', guard: PAR, control: 'parent' },
  { route: 'POST /api/parent/set-check-in', path: () => '/api/parent/set-check-in', body: () => ({ studentId: h.ids.studentA, enabled: true }), text: 'Only parents can set check-in status', guard: PAR, control: 'parent', controlBody: () => ({}) },
];

/** Open to a plain driver on purpose: the reason is in the code. */
const DRIVER_OPEN: Record<string, string> = {
  'POST /api/device-tokens': 'any signed-in user registers their own phone (masters refused)',
  'DELETE /api/device-tokens': "turns off only the caller's own token",
  'GET /api/driver-profiles-checkin': 'isDriverRole',
  'POST /api/driver/deactivate-bus': 'isDriverRole',
  'GET /api/available-routes': 'isDriverRole',
  'GET /api/available-buses': 'isDriverRole',
  'GET /api/driver-route-students': 'isDriverRole',
  'GET /api/driver-route-stops': 'isDriverRole',
  'GET /api/driver-route-schools': 'isDriverRole',
  'GET /api/driver/route-skips': 'isDriverRole',
  'GET /api/routes': "has a driver branch: getRoutesByDriverId (own routes, plus today's shift route)",
  'GET /api/buses': 'Q390: a driver gets its own bus',
  'GET /api/admin-requests': 'isDriverRole: requests to this driver or to all drivers',
  'PATCH /api/admin-requests/:id/acknowledge': 'a driver may acknowledge a request to them or to all drivers',
  'PATCH /api/admin-requests/:id/complete': 'a driver may complete a request to them or to all drivers',
  'GET /api/routes/:routeId/stops': 'isAdminRole || isDriverRole',
  'GET /api/student-attendance': 'isAdminRole || isDriverRole',
  'GET /api/driver-shift-reports': "isDriverRole: the driver's own shift reports",
  'GET /api/driver-tasks': "wantsDriverView: the driver's own tasks (getTasksByDriverId)",
  'PUT /api/driver-tasks/:taskId/complete': "isDriverRole: the driver's own task",
  'POST /api/driver/activate-route': 'isDriverRole',
  'POST /api/driver/deactivate-route': 'isDriverRole',
  'POST /api/vehicle-issues': 'isDriverRole',
  'PUT /api/driver/profile': 'isDriverRole',
  'PATCH /api/driver/duty-status': 'isDriverRole',
  'POST /api/driver-check-in': 'isDriverRole',
  'GET /api/driver-school-visits': 'isDriverRole',
  'POST /api/driver-school-arrival': 'isDriverRole',
  'POST /api/driver-school-departure': 'isDriverRole',
  'GET /api/driver/today-journey': 'isDriverRole',
  'POST /api/driver/arrive-homebase': 'isDriverRole',
  'POST /api/student-attendance': 'isDriverRole',
  'POST /api/driver/student-dropoff': 'isDriverRole',
  'POST /api/driver/system-notifications': 'isDriverRole',
  'GET /api/system-notifications': 'has a driver branch: getSystemNotificationsForDriver',
  'GET /api/system-notifications/unread-count': 'has a driver branch',
  'PATCH /api/system-notifications/:id/read': 'marks a notice the caller can see; others 404',
  'GET /api/driver-names': "the driver dashboard's driver list (same school)",
  'GET /api/messages/contacts': "canAccessMessaging: a driver's contacts",
  'GET /api/messages/conversations': 'canAccessMessaging',
  'GET /api/messages/conversation/:recipientId': 'canAccessMessaging',
  'POST /api/messages': 'canAccessMessaging, to a contact only (Q305)',
  'GET /api/messages/unread-count': "the caller's own unread count",
  'PATCH /api/messages/:messageId/read': "markMessageAsRead(messageId, userId): only the caller's own messages",
  'POST /api/driver/update-location': 'isDriverRole',
  'GET /api/driver/my-bus': 'isDriverRole',
  'POST /api/driver/mark-stop-completed': 'isDriverRole',
  'POST /api/driver/trips/start': 'tripDriverCaller',
  'GET /api/driver/trips/current': 'tripDriverCaller',
  'POST /api/driver/stop-skip': 'tripDriverCaller',
  'POST /api/driver/stop-departure': 'tripDriverCaller',
  'POST /api/driver/trips/:id/children-checked': 'tripDriverCaller',
  'POST /api/driver/trips/:id/late-event': 'tripDriverCaller',
  'GET /api/routes/:routeId/completed-stops': 'the driver run screen (RunView) reads it; tenant-checked',
  'POST /api/check-in/confirm-boarded': 'isDriverRole',
  'POST /api/check-in/confirm-dropoff': 'isDriverRole',
  'GET /api/check-in/waiting/:routeId': 'isDriverRole',
  'GET /api/company/features': "the caller's own company's feature flags (no people or rows)",
  'GET /api/business/status': "the caller's own company's status (App routing)",
  // Public / before sign-in:
  'GET /api/driver-invitation/verify': 'public: invitation token',
  'POST /api/driver-invitation/complete': 'public: invitation token',
  'POST /api/business/register': 'public: sign-up',
  'GET /api/stripe/publishable-key': 'public',
  'GET /api/subscription-plans': 'public',
};

/** The plain-driver case is already held elsewhere. */
const COVERED: Record<string, string> = {
  'POST /api/master-admin/impersonate/:companyId': 'q437-master-admin-roles',
  'POST /api/master-admin/companies/:id/approve': 'q437-master-admin-roles',
  'POST /api/master-admin/companies/:id/suspend': 'q437-master-admin-roles',
  'POST /api/master-admin/companies/:id/reject': 'q437-master-admin-roles',
  'GET /api/reports/trips': 'q393r-trip-reports',
  'GET /api/reports/trips.csv': 'q393r-trip-reports',
  'GET /api/reports/trips/:id': 'q393r-trip-reports',
  'POST /api/admin/trips/:id/close': 'q393-trip-record',
  'POST /api/admin/trips/:id/events': 'q430-admin-only-roles',
  'PUT /api/buses/:busId/location': 'q145-bus-location-admin-only',
  'POST /api/routes/:id/archive': 'q170-route-archive',
  'POST /api/routes/:id/restore': 'q170-route-archive',
  'DELETE /api/routes/:id': 'q170-route-archive',
  'POST /api/link-codes': 'q174-link-code-range',
  'PATCH /api/my-company': 'q430-admin-only-roles',
  'PATCH /api/users/:id/role': 'q430-admin-only-roles',
  'POST /api/drivers/:id/deactivate': 'q430-admin-only-roles',
  'POST /api/drivers/:id/reactivate': 'q430-admin-only-roles',
  'POST /api/admin/parents/:id/remove': 'q430-admin-only-roles',
  'POST /api/drivers': 'q430-admin-only-roles',
  'POST /api/employees/invite': 'q430-admin-only-roles',
  'PATCH /api/drivers/:id': 'q430-admin-only-roles',
  'POST /api/drivers/:id/send-invitation': 'q430-admin-only-roles',
  'POST /api/admin-requests': 'q430-admin-only-roles',
  'PATCH /api/buses/:id': 'q430-admin-only-roles',
  'DELETE /api/buses/:id': 'q430-admin-only-roles',
  'POST /api/routes': 'q430-admin-only-roles',
  'PATCH /api/routes/:id': 'q430-admin-only-roles',
  'POST /api/route-skips': 'q430-admin-only-roles',
  'DELETE /api/route-skips/:id': 'q430-admin-only-roles',
  'POST /api/routes/:routeId/stops': 'q430-admin-only-roles',
  'POST /api/schools': 'q430-admin-only-roles',
  'PATCH /api/schools/:id': 'q430-admin-only-roles',
  'DELETE /api/schools/:id': 'q430-admin-only-roles',
  'POST /api/buses': 'q430-admin-only-roles',
  'POST /api/driver-tasks': 'q430-admin-only-roles',
  'PUT /api/routes/:routeId/schools/reorder': 'q430-admin-only-roles',
  'POST /api/routes/:routeId/schools/:schoolId': 'q430-admin-only-roles',
  'DELETE /api/routes/:routeId/schools/:schoolId': 'q430-admin-only-roles',
  'POST /api/notifications': 'q430-admin-only-roles',
  'DELETE /api/notifications/:id': 'q430-admin-only-roles',
  'POST /api/system-notifications': 'q430-admin-only-roles',
  'DELETE /api/system-notifications/:id': 'q430-admin-only-roles',
  'DELETE /api/link-codes/:id': 'q430-admin-only-roles',
  'POST /api/students/:studentId/regenerate-code': 'q430-admin-only-roles',
  'DELETE /api/students/:studentId/parents/:parentId': 'q430-admin-only-roles',
  'POST /api/students': 'q430-admin-only-roles',
  'PUT /api/students/:id': 'q430-admin-only-roles',
  'DELETE /api/students/:id': 'q430-admin-only-roles',
};

/** Open to a plain driver with no reason found in the code: see "Gaps found" in dev2-q453-report.md. */
const GAPS: Record<string, string> = {
  'GET /api/schools': "companyScope only: a plain driver gets the school's whole school list (no driver screen uses it)",
};

/** Five office reads a Driver + Admin opens (positive control for the admin-role branch). */
const DRIVER_ADMIN_OPENS = [
  'GET /api/company-users',
  'GET /api/drivers',
  'GET /api/students',
  'GET /api/attendance',
  'GET /api/notifications',
];

let agents: Record<Who | 'driver' | 'driverAdmin', Agent>;

const call = (agent: Agent, method: Method, path: string, body?: Record<string, unknown>) => {
  const req = agent[method](path);
  return method === 'get' ? req : req.send(body ?? {});
};
const methodOf = (c: Case) => c.route.split(' ')[0].toLowerCase() as Method;
const byRoute = (route: string) => {
  const c = REFUSED.find((x) => x.route === route);
  if (!c) throw new Error(`no REFUSED case for ${route}`);
  return c;
};

// Every row a driver's call here could reach: these whole tables, as sorted JSON.
const TABLES = [
  adminRequests, buses, companies, driverTasks, linkCodes, notificationReads, parentChildLinks,
  parentNotifications, routeSkips, routeStops, routes, schools, studentAttendance, studentCheckIns,
  students, systemNotifications, trips, users,
];
async function snapshot(): Promise<string> {
  const parts: string[] = [];
  for (const t of TABLES) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = await h.db.select().from(t as any);
    parts.push(JSON.stringify(rows.map((r) => JSON.stringify(r)).sort()));
  }
  return parts.join('\n');
}

type Duty = 'on duty' | 'off duty';
const results: Record<Duty, Map<string, { status: number; body: unknown }>> = { 'on duty': new Map(), 'off duty': new Map() };
const unchanged: Record<Duty, [string, string]> = { 'on duty': ['', ''], 'off duty': ['', ''] };
let dutyBefore: boolean | null = null;

const setDuty = (on: boolean) => h.db.update(users).set({ isOnDuty: on }).where(eq(users.id, h.ids.driverA));

beforeAll(async () => {
  agents = {
    driver: await h.loginAs('driverA'),
    admin: await h.loginAs('adminA'),
    parent: await h.loginAs('parentA'),
    master: await h.loginAs('master'),
    driverAdmin: await h.loginAs('driverAdminA'),
  };
  dutyBefore = (await h.db.select({ d: users.isOnDuty }).from(users).where(eq(users.id, h.ids.driverA)))[0].d;
  for (const [duty, on] of [['on duty', true], ['off duty', false]] as const) {
    await setDuty(on);
    const before = await snapshot();
    for (const c of REFUSED) {
      const res = await call(agents.driver, methodOf(c), c.path(), c.body?.());
      results[duty].set(c.route, { status: res.status, body: res.body });
    }
    unchanged[duty] = [before, await snapshot()];
  }
});

afterAll(async () => {
  await h.db.update(users).set({ isOnDuty: dutyBefore ?? false }).where(eq(users.id, h.ids.driverA));
});

describe('Q453 a plain driver is refused on every office, parent and master route', () => {
  it('pre-check: driverA is a plain driver of company A', async () => {
    const res = await agents.driver.get('/api/auth/user');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ role: 'driver', companyId: A() });
  });

  for (const duty of ['on duty', 'off duty'] as const) {
    it.each(REFUSED.map((c) => [c.route, c] as const))(`%s: driverA ${duty} is refused with the role check's own text (red if the guard is dropped)`, (_route, c) => {
      expect(results[duty].get(c.route), `${c.route} as driverA ${duty} (guard: ${c.guard})`).toEqual({
        status: c.status ?? 403,
        body: { message: c.text },
      });
    });

    it(`${duty}: every row in the company's tables reads back unchanged after the driver's calls`, () => {
      expect(unchanged[duty][1]).toBe(unchanged[duty][0]);
    });
  }
});

describe('Q453 controls: a caller of the same school gets through each refused route', () => {
  it.each(REFUSED.map((c) => [c.route, c] as const))('%s: the control caller gets past the role check', async (_route, c) => {
    const m = methodOf(c);
    const res = await call(agents[c.control], m, c.path(), (c.controlBody ?? c.body)?.());
    const label = `${c.route} as ${c.control}: ${res.status} ${res.text.slice(0, 120)}`;
    if (c.controlStatus !== undefined) expect(res.status, label).toBe(c.controlStatus);
    else if (m === 'get') expect(res.status, label).toBe(200);
    else expect([401, 403], label).not.toContain(res.status);
  });

  it.each(DRIVER_ADMIN_OPENS)('%s: a Driver + Admin gets 200 where the plain driver is refused (red if the admin branch stops taking driver_admin)', async (route) => {
    const c = byRoute(route);
    const res = await agents.driverAdmin.get(c.path());
    expect(res.status, `${route} as driverAdminA: ${res.text.slice(0, 120)}`).toBe(200);
  });
});

describe('Q453 gaps (open to a plain driver with no reason found)', () => {
  for (const [route, why] of Object.entries(GAPS)) it.todo(`${route}: ${why} (Q453 report)`);
});

describe('Q453 every route in server/routes.ts is sorted exactly once', () => {
  it('each route is in exactly one of REFUSED, DRIVER_OPEN, COVERED, GAPS (red when a new route is added until it is sorted)', () => {
    const src = readFileSync(resolve(__dirname, '../../server/routes.ts'), 'utf8');
    const found = [...src.matchAll(/^\s*app\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/gm)].map(
      (m) => `${m[1].toUpperCase()} ${m[2]}`,
    );
    expect(found.length).toBeGreaterThan(100);
    const lists: Array<[string, string[]]> = [
      ['REFUSED', REFUSED.map((c) => c.route)],
      ['DRIVER_OPEN', Object.keys(DRIVER_OPEN)],
      ['COVERED', Object.keys(COVERED)],
      ['GAPS', Object.keys(GAPS)],
    ];
    for (const route of found) {
      const homes = lists.filter(([, names]) => names.includes(route)).map(([n]) => n);
      expect(homes, `${route} is in ${homes.length} lists`).toHaveLength(1);
    }
    for (const [list, names] of lists) {
      for (const name of names) expect(found, `${list} names ${name}, which is not in routes.ts`).toContain(name);
      expect(new Set(names).size, `${list} has a duplicate`).toBe(names.length);
    }
  });
});
