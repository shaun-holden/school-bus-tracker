// Q452 (role sweep): a parent of company A is refused on every staff and
// driver route in server/routes.ts. The route list is read from routes.ts as
// text and every route sits in exactly one list below:
//   PARENT_OPEN - open to parents on purpose (reason from the code);
//   REFUSED     - called here as parentA with real company-A ids;
//   COVERED     - the parent case is already held by q430 / q437 (file named);
//   GAPS        - open to a parent with no reason found: it.todo, see the report.
// Each REFUSED case also has a caller who gets through (an admin, driver or
// master of the same school), so a mistyped or missing route can't pass as
// "refused". After the parent's writes, the company's rows read back unchanged.
// Real HTTP + real Postgres. Logins: 4 (cap 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  adminRequests,
  buses,
  busJourneys,
  deviceTokens,
  directMessages,
  driverShiftReports,
  driverTasks,
  routeStopCompletions,
  routeStops,
  routes,
  schoolVisits,
  studentAttendance,
  studentCheckIns,
  systemNotifications,
  tripEvents,
  trips,
  users,
  vehicleIssues,
} from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

type Who = 'admin' | 'driver' | 'master';
type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
interface Case {
  /** "METHOD /path" exactly as in server/routes.ts. */
  route: string;
  path: () => string;
  body?: () => Record<string, unknown>;
  /** The parent's refusal (default 403; 'empty' = 200 with [] on purpose). */
  refusal?: number | 'empty';
  /** The clause whose removal lets the parent in. */
  guard: string;
  /** Who gets through, and with what body (writes: an invalid one, so nothing changes). */
  control: Who;
  controlBody?: () => Record<string, unknown>;
  /** The control's status (default: 200 for a GET, anything but 401/403 for a write). */
  controlStatus?: number;
  /** A control 403 that is past the role check (a later rule), told apart by its text. */
  controlText?: string;
}

const NO_ID = '00000000-0000-4000-8000-000000000452';
const DAY = '2031-01-06';
let requestA = ''; // a company-A admin request to all drivers (beforeAll)
const A = () => h.ids.companyA;
const D = 'isDriverRole(user.role)';
const ADM = 'isAdminRole(user.role)';
const TRIP_DRIVER = 'tripDriverCaller (isDriverRole)';
const TRIP_REPORT = "tripReportReader (role === 'admin' | 'driver_admin')";
const MASTER_MW = 'the isMasterAdmin middleware';

const REFUSED: Case[] = [
  // ---- admin reads ----
  { route: 'GET /api/company-users', path: () => '/api/company-users', guard: ADM, control: 'admin' },
  { route: 'GET /api/my-company', path: () => '/api/my-company', guard: ADM, control: 'admin' },
  { route: 'GET /api/drivers', path: () => '/api/drivers', guard: ADM, control: 'admin' },
  { route: 'GET /api/drivers/active', path: () => '/api/drivers/active', guard: ADM, control: 'admin' },
  { route: 'GET /api/drivers/archived', path: () => '/api/drivers/archived', guard: ADM, control: 'admin' },
  { route: 'GET /api/admin/parents', path: () => '/api/admin/parents', guard: ADM, control: 'admin' },
  { route: 'GET /api/drivers/:id/invitation-status', path: () => `/api/drivers/${h.ids.driverA2}/invitation-status`, guard: ADM, control: 'admin' },
  { route: 'GET /api/admin-requests', path: () => '/api/admin-requests', guard: `${ADM} || ${D}`, control: 'admin' },
  { route: 'GET /api/route-skips', path: () => '/api/route-skips', guard: ADM, control: 'admin' },
  { route: 'GET /api/attendance', path: () => '/api/attendance', guard: ADM, control: 'admin' },
  { route: 'GET /api/buses', path: () => '/api/buses', refusal: 'empty', guard: 'the Q390 allow-list (a parent gets [])', control: 'admin' },
  { route: 'GET /api/routes', path: () => '/api/routes', refusal: 'empty', guard: "Q470 user.role === 'parent' (a parent gets [])", control: 'admin' },
  { route: 'GET /api/schools', path: () => '/api/schools', refusal: 'empty', guard: "Q503 user.role === 'parent' (a parent gets [])", control: 'admin' },
  { route: 'GET /api/driver-names', path: () => '/api/driver-names', guard: "Q503 user?.role === 'parent'", control: 'driver' },
  { route: 'GET /api/routes/:routeId/completed-stops', path: () => `/api/routes/${h.ids.routeA}/completed-stops`, guard: "Q503 user.role === 'parent'", control: 'driver' },
  { route: 'GET /api/gps-simulator', path: () => '/api/gps-simulator', guard: ADM, control: 'admin' },
  { route: 'GET /api/driver-tasks', path: () => '/api/driver-tasks', guard: ADM, control: 'admin' },
  { route: 'GET /api/driver-shift-reports', path: () => '/api/driver-shift-reports', guard: ADM, control: 'admin' },
  { route: 'GET /api/on-duty-drivers', path: () => '/api/on-duty-drivers', guard: ADM, control: 'admin' },
  { route: 'GET /api/routes/:routeId/stops', path: () => `/api/routes/${h.ids.routeA}/stops`, guard: `${ADM} || ${D}`, control: 'admin' },
  { route: 'GET /api/routes/:routeId/schools', path: () => `/api/routes/${h.ids.routeA}/schools`, guard: ADM, control: 'admin' },
  { route: 'GET /api/student-attendance', path: () => '/api/student-attendance', guard: `${ADM} || ${D}`, control: 'admin' },
  { route: 'GET /api/attendance/route/:routeId', path: () => `/api/attendance/route/${h.ids.routeA}`, guard: ADM, control: 'admin' },
  { route: 'GET /api/notifications', path: () => '/api/notifications', guard: ADM, control: 'admin' },
  { route: 'GET /api/students/:studentId/link-codes', path: () => `/api/students/${h.ids.studentA}/link-codes`, guard: ADM, control: 'admin' },
  { route: 'GET /api/students/:studentId/linked-parents', path: () => `/api/students/${h.ids.studentA}/linked-parents`, guard: ADM, control: 'admin' },
  { route: 'GET /api/reports/trips', path: () => `/api/reports/trips?date=${DAY}`, guard: TRIP_REPORT, control: 'admin' },
  { route: 'GET /api/reports/trips.csv', path: () => `/api/reports/trips.csv?date=${DAY}`, guard: TRIP_REPORT, control: 'admin' },
  { route: 'GET /api/reports/trips/:id', path: () => `/api/reports/trips/${NO_ID}`, guard: TRIP_REPORT, control: 'admin', controlStatus: 404 },
  { route: 'GET /api/reports/journeys', path: () => '/api/reports/journeys', guard: ADM, control: 'admin' },
  // ---- master-only reads ----
  { route: 'GET /api/master-admin/companies', path: () => '/api/master-admin/companies', guard: MASTER_MW, control: 'master' },
  { route: 'GET /api/master-admin/companies/status/:status', path: () => '/api/master-admin/companies/status/approved', guard: MASTER_MW, control: 'master' },
  { route: 'GET /api/master-admin/companies/:id', path: () => `/api/master-admin/companies/${h.ids.companyA}`, guard: MASTER_MW, control: 'master' },
  { route: 'GET /api/master-admin/stats', path: () => '/api/master-admin/stats', guard: MASTER_MW, control: 'master' },
  // ---- driver reads ----
  { route: 'GET /api/driver-profiles-checkin', path: () => '/api/driver-profiles-checkin', guard: D, control: 'driver' },
  { route: 'GET /api/available-routes', path: () => '/api/available-routes', guard: D, control: 'driver' },
  { route: 'GET /api/available-buses', path: () => '/api/available-buses', guard: D, control: 'driver' },
  { route: 'GET /api/driver-route-students', path: () => '/api/driver-route-students', guard: D, control: 'driver' },
  { route: 'GET /api/driver-route-stops', path: () => '/api/driver-route-stops', guard: D, control: 'driver' },
  { route: 'GET /api/driver-route-schools', path: () => '/api/driver-route-schools', guard: D, control: 'driver' },
  { route: 'GET /api/driver/route-skips', path: () => '/api/driver/route-skips', guard: D, control: 'driver' },
  { route: 'GET /api/driver-school-visits', path: () => '/api/driver-school-visits', guard: D, control: 'driver' },
  { route: 'GET /api/driver/today-journey', path: () => '/api/driver/today-journey', guard: D, control: 'driver' },
  { route: 'GET /api/driver/my-bus', path: () => '/api/driver/my-bus', guard: D, control: 'driver' },
  { route: 'GET /api/driver/trips/current', path: () => '/api/driver/trips/current', guard: TRIP_DRIVER, control: 'driver' },
  { route: 'GET /api/check-in/waiting/:routeId', path: () => `/api/check-in/waiting/${h.ids.routeA}`, guard: D, control: 'driver', controlStatus: 404 }, // driverA is off duty: past the role check, "Route not found"
  // ---- staff writes not in q430 ----
  // A real company-A row: the role rule answers 404 (masks the row), after the tenant check.
  { route: 'PATCH /api/admin-requests/:id/acknowledge', path: () => `/api/admin-requests/${requestA}/acknowledge`, refusal: 404, guard: `const allowed = ${ADM} || (isDriverRole(user) && …)`, control: 'admin' },
  { route: 'PATCH /api/admin-requests/:id/complete', path: () => `/api/admin-requests/${requestA}/complete`, refusal: 404, guard: `const allowed = ${ADM} || (isDriverRole(user) && …)`, control: 'admin' },
  { route: 'PUT /api/driver-tasks/:taskId/complete', path: () => `/api/driver-tasks/${NO_ID}/complete`, guard: `${ADM} || ${D}`, control: 'admin' },
  { route: 'POST /api/business/create-checkout-session', path: () => '/api/business/create-checkout-session', body: () => ({ planType: 'starter' }), guard: ADM, control: 'admin', controlBody: () => ({ planType: 'not-a-plan' }) },
  { route: 'POST /api/master-admin/stop-impersonating', path: () => '/api/master-admin/stop-impersonating', guard: "realUser.role !== 'master_admin'", control: 'master' },
  // ---- driver writes ----
  { route: 'POST /api/driver/deactivate-bus', path: () => '/api/driver/deactivate-bus', body: () => ({ busId: h.ids.busA }), guard: D, control: 'driver', controlBody: () => ({}) },
  { route: 'POST /api/driver/activate-route', path: () => '/api/driver/activate-route', body: () => ({ routeId: h.ids.routeA, busId: h.ids.busA }), guard: D, control: 'driver', controlBody: () => ({}), controlStatus: 403, controlText: 'Not on duty' },
  { route: 'POST /api/driver/deactivate-route', path: () => '/api/driver/deactivate-route', body: () => ({ routeId: h.ids.routeA }), guard: D, control: 'driver', controlBody: () => ({ routeId: NO_ID }) },
  { route: 'POST /api/vehicle-issues', path: () => '/api/vehicle-issues', body: () => ({ busId: h.ids.busA, issueType: 'other', description: 'Q452', severity: 'low' }), guard: D, control: 'driver', controlBody: () => ({}) },
  { route: 'PUT /api/driver/profile', path: () => '/api/driver/profile', body: () => ({ firstName: 'Q452' }), guard: D, control: 'driver', controlBody: () => ({ firstName: 42 }) },
  { route: 'PATCH /api/driver/duty-status', path: () => '/api/driver/duty-status', body: () => ({ isOnDuty: true }), guard: D, control: 'driver', controlBody: () => ({ isOnDuty: 'yes' }) },
  { route: 'POST /api/driver-check-in', path: () => '/api/driver-check-in', body: () => ({ busId: h.ids.busA, routeId: h.ids.routeA }), guard: D, control: 'driver', controlBody: () => ({}) },
  { route: 'POST /api/driver-school-arrival', path: () => '/api/driver-school-arrival', body: () => ({ schoolId: h.ids.schoolA, routeId: h.ids.routeA }), guard: D, control: 'driver', controlBody: () => ({}) },
  { route: 'POST /api/driver-school-departure', path: () => '/api/driver-school-departure', body: () => ({ schoolId: h.ids.schoolA, routeId: h.ids.routeA }), guard: D, control: 'driver', controlBody: () => ({}) },
  { route: 'POST /api/driver/arrive-homebase', path: () => '/api/driver/arrive-homebase', body: () => ({ routeId: h.ids.routeA }), guard: D, control: 'driver', controlBody: () => ({ routeId: NO_ID }) },
  { route: 'POST /api/student-attendance', path: () => '/api/student-attendance', body: () => ({ studentId: h.ids.studentA, status: 'present' }), guard: D, control: 'driver', controlBody: () => ({}) },
  { route: 'POST /api/driver/student-dropoff', path: () => '/api/driver/student-dropoff', body: () => ({ studentId: h.ids.studentA }), guard: D, control: 'driver', controlBody: () => ({}) },
  { route: 'POST /api/driver/system-notifications', path: () => '/api/driver/system-notifications', body: () => ({ title: 'Q452', message: 'Q452', type: 'info' }), guard: D, control: 'driver', controlBody: () => ({}) },
  { route: 'POST /api/driver/update-location', path: () => '/api/driver/update-location', body: () => ({ latitude: 40.1, longitude: -75.1 }), guard: D, control: 'driver', controlBody: () => ({ latitude: 'north' }) },
  { route: 'POST /api/driver/mark-stop-completed', path: () => '/api/driver/mark-stop-completed', body: () => ({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1 }), guard: D, control: 'driver', controlBody: () => ({}) },
  { route: 'POST /api/driver/trips/start', path: () => '/api/driver/trips/start', body: () => ({ routeId: h.ids.routeA, run: 'am' }), guard: TRIP_DRIVER, control: 'driver', controlBody: () => ({}) },
  { route: 'POST /api/driver/stop-skip', path: () => '/api/driver/stop-skip', body: () => ({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1, reason: 'Q452' }), guard: TRIP_DRIVER, control: 'driver', controlBody: () => ({}) },
  { route: 'POST /api/driver/stop-departure', path: () => '/api/driver/stop-departure', body: () => ({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1 }), guard: TRIP_DRIVER, control: 'driver', controlBody: () => ({}) },
  { route: 'POST /api/driver/trips/:id/children-checked', path: () => `/api/driver/trips/${NO_ID}/children-checked`, guard: TRIP_DRIVER, control: 'driver' },
  { route: 'POST /api/driver/trips/:id/late-event', path: () => `/api/driver/trips/${NO_ID}/late-event`, body: () => ({ eventType: 'stop_completed', routeStopId: h.ids.stopA1, occurredAt: new Date().toISOString(), reason: 'Q452' }), guard: TRIP_DRIVER, control: 'driver', controlBody: () => ({}) },
  { route: 'POST /api/check-in/confirm-boarded', path: () => '/api/check-in/confirm-boarded', body: () => ({ studentId: h.ids.studentA }), guard: D, control: 'driver', controlBody: () => ({}) },
  { route: 'POST /api/check-in/confirm-dropoff', path: () => '/api/check-in/confirm-dropoff', body: () => ({ studentId: h.ids.studentA }), guard: D, control: 'driver', controlBody: () => ({}) },
];

/** The role check's own refusal text, so a later rule ("Not on duty", a body check) can't pass for it. */
const REFUSAL_TEXT: Record<string, string> = {
  'GET /api/admin-requests': 'Unauthorized',
  'GET /api/admin/parents': 'Unauthorized - admin required',
  'GET /api/attendance': 'Unauthorized - admin required',
  'GET /api/attendance/route/:routeId': 'Unauthorized - admin required',
  'GET /api/available-buses': 'Unauthorized - drivers only',
  'GET /api/available-routes': 'Unauthorized - drivers only',
  'GET /api/check-in/waiting/:routeId': 'Only drivers can view waiting check-ins',
  'GET /api/company-users': 'Unauthorized',
  'GET /api/driver-profiles-checkin': 'Unauthorized - driver access required',
  'GET /api/driver-names': 'Unauthorized - staff only',
  'GET /api/routes/:routeId/completed-stops': 'Unauthorized - staff only',
  'GET /api/driver-route-schools': 'Unauthorized - drivers only',
  'GET /api/driver-route-stops': 'Unauthorized - drivers only',
  'GET /api/driver-route-students': 'Unauthorized - drivers only',
  'GET /api/driver-school-visits': 'Unauthorized - driver required',
  'GET /api/driver-shift-reports': 'Unauthorized - admin or driver access required',
  'GET /api/driver-tasks': 'Unauthorized',
  'GET /api/driver/my-bus': 'Only drivers can access this',
  'GET /api/driver/route-skips': 'Unauthorized',
  'GET /api/driver/today-journey': 'Unauthorized - drivers only',
  'GET /api/driver/trips/current': 'Only drivers can record trips',
  'GET /api/drivers': 'Unauthorized - admin required',
  'GET /api/drivers/:id/invitation-status': 'Unauthorized - admin required',
  'GET /api/drivers/active': 'Unauthorized - admin required',
  'GET /api/drivers/archived': 'Unauthorized - admin required',
  'GET /api/gps-simulator': 'Unauthorized - admin required',
  'GET /api/master-admin/companies': 'Forbidden - master admin access required',
  'GET /api/master-admin/companies/:id': 'Forbidden - master admin access required',
  'GET /api/master-admin/companies/status/:status': 'Forbidden - master admin access required',
  'GET /api/master-admin/stats': 'Forbidden - master admin access required',
  'GET /api/my-company': 'Unauthorized',
  'GET /api/notifications': 'Unauthorized - admin required',
  'GET /api/on-duty-drivers': 'Unauthorized - admins only',
  'GET /api/reports/journeys': 'Only admins can view journey reports',
  'GET /api/reports/trips': 'Admins only',
  'GET /api/reports/trips.csv': 'Admins only',
  'GET /api/reports/trips/:id': 'Admins only',
  'GET /api/route-skips': 'Unauthorized - admin required',
  'GET /api/routes/:routeId/schools': 'Unauthorized - admin access required',
  'GET /api/routes/:routeId/stops': 'Unauthorized - admin or driver access required',
  'GET /api/student-attendance': 'Unauthorized - driver or admin required',
  'GET /api/students/:studentId/link-codes': 'Unauthorized - admin required',
  'GET /api/students/:studentId/linked-parents': 'Unauthorized - admin required',
  'PATCH /api/admin-requests/:id/acknowledge': 'Request not found',
  'PATCH /api/admin-requests/:id/complete': 'Request not found',
  'PATCH /api/driver/duty-status': 'Unauthorized - drivers only',
  'POST /api/business/create-checkout-session': 'Only company admins can create checkout sessions',
  'POST /api/check-in/confirm-boarded': 'Only drivers can confirm boarding',
  'POST /api/check-in/confirm-dropoff': 'Only drivers can confirm drop-off',
  'POST /api/driver-check-in': 'Unauthorized - drivers only',
  'POST /api/driver-school-arrival': 'Unauthorized - driver required',
  'POST /api/driver-school-departure': 'Unauthorized - driver required',
  'POST /api/driver/activate-route': 'Unauthorized - driver access required',
  'POST /api/driver/arrive-homebase': 'Unauthorized - drivers only',
  'POST /api/driver/deactivate-bus': 'Unauthorized - driver required',
  'POST /api/driver/deactivate-route': 'Unauthorized - driver access required',
  'POST /api/driver/mark-stop-completed': 'Only drivers can mark stops',
  'POST /api/driver/stop-departure': 'Only drivers can record trips',
  'POST /api/driver/stop-skip': 'Only drivers can record trips',
  'POST /api/driver/student-dropoff': 'Unauthorized - driver required',
  'POST /api/driver/system-notifications': 'Unauthorized - driver required',
  'POST /api/driver/trips/:id/children-checked': 'Only drivers can record trips',
  'POST /api/driver/trips/:id/late-event': 'Only drivers can record trips',
  'POST /api/driver/trips/start': 'Only drivers can record trips',
  'POST /api/driver/update-location': 'Only drivers can update location',
  'POST /api/master-admin/stop-impersonating': 'Forbidden',
  'POST /api/student-attendance': 'Unauthorized - driver required',
  'POST /api/vehicle-issues': 'Unauthorized',
  'PUT /api/driver-tasks/:taskId/complete': 'Unauthorized',
  'PUT /api/driver/profile': 'Unauthorized - drivers only',
};

/** Open to a parent on purpose: the reason is in the code. */
const PARENT_OPEN: Record<string, string> = {
  'POST /api/device-tokens': 'any signed-in user registers their own phone (masters refused)',
  'DELETE /api/device-tokens': "turns off only the caller's own token",
  'GET /api/students': 'has a parent branch: getParentChildren (linked children only)',
  'PUT /api/students/:id': 'has a parent branch (linked child, parent fields): q173',
  'DELETE /api/students/:id': 'has a parent branch (unlinks their own child)',
  'GET /api/students/:id': 'has a parent branch: getParentLinkedStudent, else 404',
  'GET /api/system-notifications': "has a parent branch: getSystemNotificationsForParent (the parent's own notices)",
  'GET /api/system-notifications/unread-count': 'has a parent branch: getUnreadNotificationCountForParent',
  'POST /api/students': 'a parent adds a child: q192 / q196',
  'GET /api/parent/route-skips': 'isParentRole',
  'POST /api/students/:studentId/absence': 'isParentRole, own linked child',
  'GET /api/parent-notifications': 'isParentRole',
  'GET /api/parent-notifications/unread-count': 'isParentRole',
  'GET /api/parent/children-buses': 'isParentRole',
  'POST /api/notifications/:id/read': 'isParentRole',
  'POST /api/notifications/mark-all-read': 'isParentRole',
  'PATCH /api/system-notifications/:id/read': 'marks a notice the caller can see (all_parents notices); others 404',
  'POST /api/link-child': 'isParentRole: a parent redeems a link code',
  'GET /api/my-children': 'isParentRole',
  'GET /api/messages/contacts': "canAccessMessaging: a parent's contacts",
  'GET /api/messages/conversations': 'canAccessMessaging',
  'GET /api/messages/conversation/:recipientId': 'canAccessMessaging',
  'POST /api/messages': 'canAccessMessaging, to a contact only (Q305)',
  'GET /api/messages/unread-count': "the caller's own unread count",
  'PATCH /api/messages/:messageId/read': "markMessageAsRead(messageId, userId): only the caller's own messages",
  'GET /api/parent/stop-progress/:studentId': 'isParentRole, own linked child',
  'POST /api/check-in/enable': 'isParentRole',
  'POST /api/check-in/disable': 'isParentRole',
  'GET /api/check-in/status': 'isParentRole',
  'GET /api/parent/children-attendance': 'isParentRole',
  'POST /api/parent/set-check-in': 'isParentRole',
  'GET /api/company/features': "the caller's own company's feature flags (no people or rows)",
  'GET /api/business/status': "the caller's own company's status (App routing)",
  // Public / before sign-in:
  'GET /api/driver-invitation/verify': 'public: invitation token',
  'POST /api/driver-invitation/complete': 'public: invitation token',
  'POST /api/business/register': 'public: sign-up',
  'GET /api/stripe/publishable-key': 'public',
  'GET /api/subscription-plans': 'public',
};

/** The parent case is already held elsewhere. */
const COVERED: Record<string, string> = {
  'POST /api/master-admin/impersonate/:companyId': 'q437-master-admin-roles',
  'POST /api/master-admin/companies/:id/approve': 'q437-master-admin-roles',
  'POST /api/master-admin/companies/:id/suspend': 'q437-master-admin-roles',
  'POST /api/master-admin/companies/:id/reject': 'q437-master-admin-roles',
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
  'POST /api/routes/:id/archive': 'q430-admin-only-roles',
  'POST /api/routes/:id/restore': 'q430-admin-only-roles',
  'DELETE /api/routes/:id': 'q430-admin-only-roles',
  'POST /api/route-skips': 'q430-admin-only-roles',
  'DELETE /api/route-skips/:id': 'q430-admin-only-roles',
  'POST /api/routes/:routeId/stops': 'q430-admin-only-roles',
  'POST /api/schools': 'q430-admin-only-roles',
  'PATCH /api/schools/:id': 'q430-admin-only-roles',
  'DELETE /api/schools/:id': 'q430-admin-only-roles',
  'POST /api/buses': 'q430-admin-only-roles',
  'PUT /api/buses/:busId/location': 'q430-admin-only-roles',
  'POST /api/driver-tasks': 'q430-admin-only-roles',
  'PUT /api/routes/:routeId/schools/reorder': 'q430-admin-only-roles',
  'POST /api/routes/:routeId/schools/:schoolId': 'q430-admin-only-roles',
  'DELETE /api/routes/:routeId/schools/:schoolId': 'q430-admin-only-roles',
  'POST /api/notifications': 'q430-admin-only-roles',
  'DELETE /api/notifications/:id': 'q430-admin-only-roles',
  'POST /api/system-notifications': 'q430-admin-only-roles',
  'DELETE /api/system-notifications/:id': 'q430-admin-only-roles',
  'POST /api/link-codes': 'q430-admin-only-roles',
  'DELETE /api/link-codes/:id': 'q430-admin-only-roles',
  'POST /api/students/:studentId/regenerate-code': 'q430-admin-only-roles',
  'DELETE /api/students/:studentId/parents/:parentId': 'q430-admin-only-roles',
  'POST /api/admin/trips/:id/close': 'q430-admin-only-roles',
  'POST /api/admin/trips/:id/events': 'q430-admin-only-roles',
};

/** Open to a parent with no reason found in the code: see "Gaps found" in dev2-q452-report.md. */
// Q503: the four gaps found here (driver-names, routes, schools, completed-stops)
// are closed (Q470, Q503) and moved to REFUSED; none is left.
const GAPS: Record<string, string> = {};

let agents: Record<Who | 'parent', Agent>;

const call = (agent: Agent, method: Method, path: string, body?: Record<string, unknown>) => {
  const req = agent[method](path);
  return method === 'get' ? req : req.send(body ?? {});
};
const methodOf = (c: Case) => c.route.split(' ')[0].toLowerCase() as Method;

// Every row a parent's write could reach: these whole tables, as sorted JSON.
const TABLES = [
  adminRequests, buses, busJourneys, deviceTokens, directMessages, driverShiftReports, driverTasks,
  routeStopCompletions, routeStops, routes, schoolVisits, studentAttendance, studentCheckIns,
  systemNotifications, tripEvents, trips, users, vehicleIssues,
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

const parentResults = new Map<string, { status: number; body: unknown }>();
let before = '';
let after = '';

beforeAll(async () => {
  const [parent, admin, driver, master] = [
    await h.loginAs('parentA'),
    await h.loginAs('adminA'),
    await h.loginAs('driverA'),
    await h.loginAs('master'),
  ];
  agents = { parent, admin, driver, master };
  [{ id: requestA }] = await h.db
    .insert(adminRequests)
    .values({ companyId: A(), title: 'Q452', description: 'Q452', priority: 'low', driverId: null })
    .returning({ id: adminRequests.id });
  before = await snapshot();
  for (const c of REFUSED) {
    const res = await call(parent, methodOf(c), c.path(), c.body?.());
    parentResults.set(c.route, { status: res.status, body: res.body });
  }
  after = await snapshot();
});

describe('Q452 a parent is refused on every staff and driver route', () => {
  it('pre-check: parentA is a parent of company A', async () => {
    const res = await agents.parent.get('/api/auth/user');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ role: 'parent', companyId: A() });
  });

  it.each(REFUSED.map((c) => [c.route, c] as const))('%s: parentA is refused (red if the guard is dropped)', (_route, c) => {
    const got = parentResults.get(c.route);
    const label = `${c.route} as parentA (guard: ${c.guard})`;
    if (c.refusal === 'empty') expect(got, label).toEqual({ status: 200, body: [] });
    else expect(got, label).toEqual({ status: c.refusal ?? 403, body: { message: REFUSAL_TEXT[c.route] } });
  });

  it('every refused route but the empty-list ones has its refusal text', () => {
    const want = REFUSED.filter((c) => c.refusal !== 'empty').map((c) => c.route).sort();
    expect(Object.keys(REFUSAL_TEXT).sort()).toEqual(want);
  });

  it("after the parent's writes, every row in the company's tables reads back unchanged", () => {
    expect(after).toBe(before);
  });
});

describe('Q452 controls: a caller of the same school gets through each refused route', () => {
  it.each(REFUSED.map((c) => [c.route, c] as const))('%s: the control caller gets past the role check', async (_route, c) => {
    const m = methodOf(c);
    const res = await call(agents[c.control], m, c.path(), (c.controlBody ?? c.body)?.());
    const label = `${c.route} as ${c.control}: ${res.status} ${res.text.slice(0, 120)}`;
    if (c.controlText !== undefined) expect(res.text, label).toContain(c.controlText);
    if (c.controlStatus !== undefined) expect(res.status, label).toBe(c.controlStatus);
    else if (m === 'get') expect(res.status, label).toBe(200);
    else expect([401, 403], label).not.toContain(res.status);
  });
});

describe('Q452 gaps (open to a parent with no reason found)', () => {
  for (const [route, why] of Object.entries(GAPS)) it.todo(`${route}: ${why} (Q452 report)`);
  it('the gap count is 0 (Q503 closed the last four)', () => {
    expect(Object.keys(GAPS)).toHaveLength(0);
  });
});

describe('Q452 every route in server/routes.ts is sorted exactly once', () => {
  it('each route is in exactly one of REFUSED, PARENT_OPEN, COVERED, GAPS (red when a new route is added until it is sorted)', () => {
    const src = readFileSync(resolve(__dirname, '../../server/routes.ts'), 'utf8');
    const found = [...src.matchAll(/^\s*app\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/gm)].map(
      (m) => `${m[1].toUpperCase()} ${m[2]}`,
    );
    expect(found.length).toBeGreaterThan(100);
    const lists: Array<[string, string[]]> = [
      ['REFUSED', REFUSED.map((c) => c.route)],
      ['PARENT_OPEN', Object.keys(PARENT_OPEN)],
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
