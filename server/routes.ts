import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage, isPerParentCopy, emailBeforeArchive, type CheckInProfile } from "./storage";
import { setupCustomAuth, isAuthenticated, authLimiter, registerLimiter, hashPassword } from "./customAuth";
import { 
  insertStudentSchema,
  insertRouteSchema,
  updateRouteSchema,
  insertRouteStopSchema,
  insertSchoolSchema,
  insertBusSchema,
  insertVehicleIssueSchema,
  insertDriverTaskSchema,
  insertEmergencyContactSchema,
  updateDriverProfileSchema,
  registerDeviceTokenSchema,
  recipientRoleEnum,
  notificationTypeEnum,
  createRouteSkipBodySchema,
  type RouteSkip,
  type User,
  type Bus,
  type Company,
  type Trip,
  type TripEvent,
  type TripEventType,
  TRIP_EVENT_TYPES,
  companyStatusEnum,
} from "@shared/schema";
import { tripLocalDate, companyZone, runForTime } from "./tripDay";
import { buildTripCsv, effectiveTripTimes } from "./tripCsv";
import { z } from "zod";
import crypto from "crypto";
import { hashToken } from "./tokenHash";
import { appBaseUrl, buildPasswordSetupUrl } from "./appUrl";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { sendDriverInvitationEmail, sendEmployeeInvitationEmail, sendSchoolApprovedEmail } from "./emailService";
import { pushToRecipients, logParentSkip, staleBusView, targetsPerParent, stopArrivalPayload, schoolArrivalPayload, schoolDeparturePayload, boardedPayload, droppedOffPayload, messagePayload, alertPayload, routeSkipNoticeText, routeSkipCancelNoticeText, routeSkipPayload, routeSkipCancelPayload } from "./pushEvents";
import { isMasterAdminUser, isUnscopedMaster, companyScope, isOutsideCallerTenant, hasId, isAdminRole, isDriverRole, isParentRole, canAccessMessaging, isMessagingDriverRole } from "./tenant";
import { errorCode, isDbQueryError, pgError } from "./dbErrors";
import { safeIssues } from "./zodIssues";
import { parentStudentView } from "./parentStudentView";
import { parentAttendanceView, parentBusView, parentCheckInView } from "./parentCheckInView";
import { gpsSimulatorEnabled } from "./gpsSimulator";
import { setupLinkForReply } from "./stagingInviteLinks";

// Re-fetch the CALLER (never another user). Keeps the fresh DB row (current
// role and isActive) and re-applies the impersonation overlay for a master
// admin who is impersonating, reading the same session field the overlay
// middleware uses. Without this, a re-fetch drops the overlay and an
// impersonating master looks unscoped (SEC-45/DUP-2).
// The result is a view of the caller: NEVER pass it (or a spread of it) to a
// storage.update* call — the master's own row must keep companyId null.
async function getCaller(req: any) {
  const fresh = await storage.getUser(req.user?.id);
  if (!fresh) return fresh;
  if (fresh.role === 'master_admin' && req.session?.impersonatedCompanyId) {
    return { ...fresh, companyId: req.session.impersonatedCompanyId as string, _masterAdminImpersonating: true };
  }
  return fresh;
}

// FK tenant checks. Each returns false (caller answers 404) when the record is
// missing or not in `companyId`. A null/empty `companyId` matches nothing.
async function isDriverInCompany(driverId: string, companyId: string | null | undefined): Promise<boolean> {
  if (!companyId) return false;
  const driver = await storage.getUser(driverId);
  return !!driver && driver.companyId === companyId && (driver.role === 'driver' || driver.role === 'driver_admin');
}

async function isSchoolInCompany(schoolId: string, companyId: string | null | undefined): Promise<boolean> {
  if (!companyId) return false;
  const school = await storage.getSchoolById(schoolId);
  return !!school && school.companyId === companyId;
}

// System-notification bodies (Q69). recipientId / routeId stay outside these
// schemas: Q65's hasId checks own them. Admin caps match the admin form; the
// driver form has no max, so its caps sit above any real use.
const adminNotificationBodySchema = z.object({
  title: z.string().trim().min(1).max(100),
  message: z.string().trim().min(1).max(300),
  recipientRole: z.enum(recipientRoleEnum.enumValues),
  type: z.enum(notificationTypeEnum.enumValues).default('info'),
});
const driverNotificationBodySchema = z.object({
  title: z.string().trim().min(1).max(200),
  message: z.string().trim().min(1).max(2000),
  type: z.enum(notificationTypeEnum.enumValues).default('info'),
});

// PUT /api/routes/:routeId/schools/reorder body (Q70).
const reorderRouteSchoolBodySchema = z.object({
  schoolId: z.string().min(1).max(64),
  direction: z.enum(['up', 'down']),
});

// POST /api/messages body (Q65).
// Q88: the most items GET /api/parent-notifications returns (each source is
// also capped at this before the merge). Counts and mark-all are uncapped.
const PARENT_NOTICE_LIST_CAP = 200;

// Q403: PATCH /api/my-company. Unknown keys are dropped (Zod's default
// strip). timezone is checked by hand below, so every bad zone of any type
// gets the same reply.
const myCompanyBodySchema = z.object({
  homebaseAddress: z.string().max(500).nullable().optional(),
  timezone: z.unknown().optional(),
});
const TIME_ZONE_MESSAGE = "Use a full time zone name such as America/Chicago";
// Q405: GET and PATCH /api/my-company reply with this fixed pick, never the
// whole row (payment ids, owner and suspension fields stay on the server).
// The client reads id, homebaseAddress and timezone (admin-dashboard,
// GettingStarted); name is added for the settings screen.
function myCompanyReply(company: Company | undefined): Pick<Company, 'id' | 'name' | 'homebaseAddress' | 'timezone'> | undefined {
  if (!company) return company;
  return {
    id: company.id,
    name: company.name,
    homebaseAddress: company.homebaseAddress,
    timezone: company.timezone,
  };
}

const sendMessageBodySchema = z.object({
  recipientId: z.string().min(1),
  content: z.string().min(1).max(5000),
  studentId: z.string().min(1).max(64).nullish(),
});

// Q134: true only when the caller's shift route exists and is in the caller's
// tenant (isOutsideCallerTenant, so an impersonating master or a no-company
// driver with a stale route from another company gets false). One indexed read.
// Q139: the caller fields the two helpers read (getCaller's row, impersonation
// overlay included).
type ShiftCaller = Pick<User, 'role' | 'companyId' | 'assignedRouteId'> & { _masterAdminImpersonating?: boolean };

async function shiftRouteInTenant(user: ShiftCaller | null | undefined): Promise<boolean> {
  return !!(await shiftRouteIfInTenant(user));
}

// Q155: the caller's shift route when it exists and is in the caller's tenant
// (the same test as shiftRouteInTenant), else null. One indexed read.
async function shiftRouteIfInTenant(user: ShiftCaller | null | undefined) {
  if (!user?.assignedRouteId) return null;
  const shiftRoute = await storage.getRouteById(user.assignedRouteId);
  return shiftRoute && !isOutsideCallerTenant(user, shiftRoute.companyId) ? shiftRoute : null;
}

// Q170: the record-by-id guards for the route archive / restore / delete
// endpoints, in order: admin (403) → the route exists → in the caller's tenant
// (404, same text). Sends the error and returns null, or returns the route.
async function loadAdminRoute(req: any, res: any) {
  const user = await getCaller(req);
  if (!user || !isAdminRole(user.role)) {
    res.status(403).json({ message: "Unauthorized" });
    return null;
  }
  const route = await storage.getRouteById(req.params.id);
  if (!route || isOutsideCallerTenant(user, route.companyId)) {
    res.status(404).json({ message: "Route not found" });
    return null;
  }
  return route;
}

// Q170: "This route still has 2 students, 1 bus on it now and 1 driver on a
// shift on it. Move them first." Parts that are 0 are left out. Numbers only.
function routeInUseMessage(c: { students: number; buses: number; drivers: number }): string {
  const parts: string[] = [];
  if (c.students > 0) parts.push(`${c.students} ${c.students === 1 ? 'student' : 'students'}`);
  if (c.buses > 0) parts.push(`${c.buses} ${c.buses === 1 ? 'bus' : 'buses'} on it now`);
  if (c.drivers > 0) parts.push(`${c.drivers} ${c.drivers === 1 ? 'driver' : 'drivers'} on a shift on it`);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return `This route still has ${list}. Move them first.`;
}
const ROUTE_HAS_HISTORY = "This route has past trips or records. Archive it instead.";

// Q172: the 409 for a write that attaches something to the caller's own
// archived route (isActive === false; NULL counts as active).
const ROUTE_ARCHIVED_MESSAGE = "This route is archived. Restore it first.";

// Q516: a caller with no school (an admin moved out while signed in) can't
// create rows; an unscoped master creates as before.
const NO_COMPANY_MESSAGE = "No company assigned";
function hasNoCompany(user: { role?: string | null; companyId?: string | null }): boolean {
  return !isUnscopedMaster(user) && !user.companyId;
}

// Q516: the school to look up the CALLER's own bus in: an unscoped master
// anywhere (as before); anyone else their school, or null = only a bus with
// no school (never another school's bus).
function ownBusScope(user: { role?: string | null; companyId?: string | null }): string | null | undefined {
  return isUnscopedMaster(user) ? undefined : (user.companyId ?? null);
}

// Q516: the duplicate-driver 400 names the bus only inside the caller's school.
const DRIVER_ON_OTHER_BUS = "Driver is already assigned to another bus. Please unassign from that bus first.";
function driverOnBusReply(user: unknown, bus: Bus) {
  if (isOutsideCallerTenant(user, bus.companyId)) return { message: DRIVER_ON_OTHER_BUS };
  return {
    message: `Driver is already assigned to Bus #${bus.busNumber}. Please unassign from that bus first.`,
    conflictingBus: { id: bus.id, busNumber: bus.busNumber },
  };
}

// Q515: the driver date fields. A value that is given but isn't a date would
// become an Invalid Date and fail at the database (a 500); the caller gets a
// 400 instead, before anything is written. Empty and missing work as before.
const DRIVER_DATE_FIELDS = ['licenseExpiryDate', 'dateOfBirth', 'hireDate'] as const;
const INVALID_DATE_MESSAGE = "Enter a valid date";
function hasInvalidDriverDate(data: Record<string, unknown>): boolean {
  return DRIVER_DATE_FIELDS.some((f) => {
    const v = data[f];
    return typeof v === 'string' && v !== '' && Number.isNaN(new Date(v).getTime());
  });
}

// Q515: POST /api/admin-requests. Title and description are text that isn't
// blank (stored as sent), priority one of the three when given; driverId is
// checked by the handler as before.
const notBlank = (s: string) => s.trim().length > 0;
const adminRequestBodySchema = z.object({
  title: z.string().max(200).refine(notBlank),
  description: z.string().max(5000).refine(notBlank),
  priority: z.union([z.enum(['low', 'medium', 'high']), z.literal(''), z.null()]).optional(),
});

// Q515: POST /api/employees/invite. Names are text that isn't blank, the email
// a valid address (the handler's own 400 otherwise).
const inviteFieldsSchema = z.object({
  firstName: z.string().refine(notBlank),
  lastName: z.string().refine(notBlank),
  email: z.string().email(),
});

// The route when it exists and is in companyId, else null. One read.
async function getRouteInCompany(routeId: string, companyId: string | null | undefined) {
  if (!companyId) return null;
  const route = await storage.getRouteById(routeId);
  return route && route.companyId === companyId ? route : null;
}

// Q359: today's date in the company's zone as 'YYYY-MM-DD' (the en-CA
// pattern). A NULL or bad timezone falls back to UTC.
function companyToday(company: { timezone?: string | null } | null | undefined): string {
  const tz = companyZone(company?.timezone);
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  } catch (e) {
    if (e instanceof RangeError) return new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }).format(new Date());
    throw e;
  }
}

// ============ Q393a: trip record helpers ============

// The one log line of the trip record (where + an error code, nothing else).
function logTripFailure(where: string, code: string): void {
  console.error("Trip record write failed:", where, code);
}

// A copy of the person's name for the record (first + last), or null.
function tripPersonName(u: { firstName?: string | null; lastName?: string | null }): string | null {
  const name = `${u.firstName || ''} ${u.lastName || ''}`.trim();
  return name ? name.slice(0, 200) : null;
}

type TripEventDto = Pick<TripEvent,
  'id' | 'eventType' | 'routeStopId' | 'schoolId' | 'placeName' | 'plannedOrder' | 'occurredAt'
  | 'recordedAt' | 'recordedByName' | 'source' | 'reason' | 'replacesEventId'>;
type TripDto = Pick<Trip,
  'id' | 'run' | 'localDate' | 'routeId' | 'busId' | 'status' | 'startedAt' | 'endedAt'
  | 'childrenCheckedAt' | 'childrenCheckedByName'> & { events: TripEventDto[] };

// Never companyId, and no user id other than the event ids.
function toTripEventDto(e: TripEvent): TripEventDto {
  return {
    id: e.id,
    eventType: e.eventType,
    routeStopId: e.routeStopId,
    schoolId: e.schoolId,
    placeName: e.placeName,
    plannedOrder: e.plannedOrder,
    occurredAt: e.occurredAt,
    recordedAt: e.recordedAt,
    recordedByName: e.recordedByName,
    source: e.source,
    reason: e.reason,
    replacesEventId: e.replacesEventId,
  };
}
function toTripDto(trip: Trip, events: TripEvent[]): TripDto {
  const sorted = [...events].sort((a, b) =>
    a.occurredAt.getTime() - b.occurredAt.getTime() || a.recordedAt.getTime() - b.recordedAt.getTime());
  return {
    id: trip.id,
    run: trip.run,
    localDate: trip.localDate,
    routeId: trip.routeId,
    busId: trip.busId,
    status: trip.status,
    startedAt: trip.startedAt,
    endedAt: trip.endedAt,
    childrenCheckedAt: trip.childrenCheckedAt,
    childrenCheckedByName: trip.childrenCheckedByName,
    events: sorted.map(toTripEventDto),
  };
}

// Q393r1: the office report shapes. Never companyId; the trips carry name
// copies, so no per-row reads.
type TripListItem = Pick<Trip,
  'id' | 'run' | 'localDate' | 'driverId' | 'driverName' | 'busId' | 'busNumber' | 'routeName'
  | 'startedAt' | 'endedAt' | 'status' | 'childrenCheckedAt' | 'childrenCheckedByName'> & { changed: boolean };
type TripEventItem = Pick<TripEvent,
  'id' | 'eventType' | 'placeName' | 'plannedOrder' | 'occurredAt' | 'recordedAt' | 'recordedByName'
  | 'source' | 'reason' | 'replacesEventId'>;
const CHANGED_SOURCES: readonly string[] = ['late_driver', 'admin_fix'];
// Q393n1 (decision F): the only event types the office may fix or remove.
// Never the child check, an office close (auto_closed) or an admin_fix row.
const FIXABLE_EVENT_TYPES: readonly string[] = [
  'stop_arrive', 'stop_depart', 'school_arrive', 'school_depart',
  'stop_skip', 'school_skip', 'depart_homebase', 'arrive_homebase',
];

// Q393p1: events = this trip's events. startedAt / endedAt are the EFFECTIVE
// times (the office's newest fix of the start / end), changed comes from them.
function toTripListItem(t: Trip, events: TripEvent[]): TripListItem {
  const times = effectiveTripTimes(t, events);
  return {
    id: t.id,
    run: t.run,
    localDate: t.localDate,
    driverId: t.driverId,
    driverName: t.driverName,
    busId: t.busId,
    busNumber: t.busNumber,
    routeName: t.routeName,
    startedAt: times.startedAt,
    endedAt: times.endedAt,
    status: t.status,
    childrenCheckedAt: t.childrenCheckedAt,
    childrenCheckedByName: t.childrenCheckedByName,
    changed: events.some((e) => CHANGED_SOURCES.includes(e.source)),
  };
}
function toTripEventItem(e: TripEvent): TripEventItem {
  return {
    id: e.id,
    eventType: e.eventType,
    placeName: e.placeName,
    plannedOrder: e.plannedOrder,
    occurredAt: e.occurredAt,
    recordedAt: e.recordedAt,
    recordedByName: e.recordedByName,
    source: e.source,
    reason: e.reason,
    replacesEventId: e.replacesEventId,
  };
}
function isTripEventType(t: string): t is TripEventType {
  return (TRIP_EVENT_TYPES as readonly string[]).includes(t);
}
// Q396: the journeys report covers at most this many local days.
const JOURNEY_REPORT_MAX_DAYS = 92;
// A YYYY-MM-DD day moved by n days (calendar arithmetic, no zone).
function shiftDay(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
// Q403: the trip list and CSV filters. busId and driverId are each absent or
// a string of at most 64 characters (ids are 36); an empty string means no
// filter. null = refuse (400).
const TRIP_FILTER_MAX = 64;
function tripFilters(q: { busId?: unknown; driverId?: unknown }): { busId?: string; driverId?: string } | null {
  const ok = (v: unknown) => v === undefined || (typeof v === 'string' && v.length <= TRIP_FILTER_MAX);
  if (!ok(q.busId) || !ok(q.driverId)) return null;
  return {
    busId: (q.busId as string | undefined) || undefined,
    driverId: (q.driverId as string | undefined) || undefined,
  };
}

// A real calendar day as YYYY-MM-DD, else null (it goes into a file name).
function reportDate(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}

// Q393f I1: the ONE "current trip" rule. The caller's own open trip, in the
// caller's company, of TODAY (the company's day). An open trip of an earlier
// day is not current: { trip: null }. null = the read failed (callers that
// guard something fail closed on it).
// Q421: `company` is the caller's company when it was read here (the trip's
// company, equal to user.companyId), so trips/current needn't read it again.
async function todaysOpenTrip(user: { id: string; companyId: string | null }): Promise<{ trip: Trip | null; company?: Company } | null> {
  const read = await storage.readOpenTripForDriver(user.id);
  if (!read) return null;
  const trip = read.trip;
  if (!trip || trip.driverId !== user.id || !user.companyId || trip.companyId !== user.companyId) return { trip: null };
  const company = await storage.getCompanyById(trip.companyId);
  if (!company) return null;
  return { trip: trip.localDate === tripLocalDate(company.timezone) ? trip : null, company };
}

// I3: today's open trip with no child check yet blocks Arrived at Homebase and
// going off duty; an earlier day's never does. Q393f: a failed read is
// 'error' (the caller answers 500 and writes nothing), never "no trip".
async function tripHomebaseGate(user: { id: string; companyId: string | null }): Promise<'blocked' | 'clear' | 'error'> {
  let read: { trip: Trip | null } | null;
  try {
    read = await todaysOpenTrip(user);
  } catch {
    read = null;
  }
  if (!read) {
    logTripFailure('homebase_check', 'read_failed');
    return 'error';
  }
  return read.trip && !read.trip.childrenCheckedAt ? 'blocked' : 'clear';
}
const TRIP_CHECK_FAILED = "Could not check the trip. Try again.";

// Q397 (D2): the run a shift action belongs to: today's open trip's run (even
// on another route: the run is the driver's), else the clock in the company
// zone (before 12:00 = am). A failed trip read falls back to the clock and
// never fails the action (the opposite of tripHomebaseGate, on purpose).
// Q399a1: a failed read logs one line (no ids); no trip today does not.
async function currentRun(user: { id: string; companyId: string | null }, timezone: string | null | undefined): Promise<'am' | 'pm'> {
  try {
    const read = await todaysOpenTrip(user);
    if (read === null) {
      console.warn("Trip run fallback", { code: 'read_failed' });
    } else {
      const run = read.trip?.run;
      if (run === 'am' || run === 'pm') return run;
    }
  } catch (error) {
    console.warn("Trip run fallback", { code: errorCode(error) });
  }
  return runForTime(companyZone(timezone));
}

// Q56b: a parent read of "today" for children who may be in different
// schools (a NULL-company parent links across companies, Q257). The children
// are grouped by their company; each group is read with that company's zone
// (one company read per distinct company, never per child). A child with no
// company uses the parent's company zone, else UTC. Results are concatenated.
async function readByChildCompany<T>(
  user: { companyId: string | null },
  children: Array<{ id: string; companyId: string | null }>,
  read: (studentIds: string[], timezone: string) => Promise<T[]>,
): Promise<T[]> {
  const groups = new Map<string, string[]>();
  for (const child of children) {
    const key = child.companyId ?? user.companyId ?? '';
    const ids = groups.get(key);
    if (ids) ids.push(child.id);
    else groups.set(key, [child.id]);
  }
  const parts = await Promise.all(Array.from(groups.entries()).map(async ([companyId, ids]) => {
    const company = companyId ? await storage.getCompanyById(companyId) : null;
    return read(ids, companyZone(company?.timezone));
  }));
  return parts.flat();
}

// The school is on the route (route.schoolId, routeSchools or a stop's
// schoolId) and in the route's company.
async function isSchoolOnRoute(route: { id: string; schoolId: string | null; companyId: string }, schoolId: string): Promise<boolean> {
  let onRoute = route.schoolId === schoolId;
  if (!onRoute) onRoute = (await storage.getSchoolsByRouteId(route.id)).some(s => s.id === schoolId);
  if (!onRoute) onRoute = (await storage.getStopsByRouteId(route.id)).some(s => s.schoolId === schoolId);
  return onRoute && (await isSchoolInCompany(schoolId, route.companyId));
}

// Q393f M1: the school is on the TRIP's route.
async function isSchoolOnTripRoute(trip: Trip, schoolId: string): Promise<boolean> {
  const route = await storage.getRouteById(trip.routeId);
  if (!route || route.companyId !== trip.companyId) return false;
  return isSchoolOnRoute({ id: route.id, schoolId: route.schoolId, companyId: trip.companyId }, schoolId);
}

// After the bus is back: closes the caller's open trip of TODAY when its child
// check is done (whatever the journey's homebase stamp says). Q393h: an earlier
// day's open trip is never closed here (trips/start auto-closes it; an admin
// can close it). Never fails the request.
async function closeOpenTripAtHomebase(user: { id: string; companyId: string | null; firstName?: string | null; lastName?: string | null }): Promise<void> {
  try {
    const read = await todaysOpenTrip(user);
    if (!read) {
      logTripFailure('close', 'read_failed');
      return;
    }
    const trip = read.trip;
    if (!trip || !trip.childrenCheckedAt) return;
    const closed = await storage.closeTrip(trip.id, { id: user.id, name: tripPersonName(user) });
    if (!closed) logTripFailure('close', 'no_result');
  } catch (error) {
    logTripFailure('close', errorCode(error));
  }
}

// Q393a Goal 4: an existing handler adds its event to the caller's open trip
// (only when one is open; once per stop or school per trip). The place name
// and planned order are copied now. A failure is logged and never fails the
// request. Q393f: only TODAY's open trip (I1), and only a stop or school on
// the trip's own route (M1); otherwise nothing is added.
async function appendToOpenTrip(
  user: { id: string; companyId: string | null; firstName?: string | null; lastName?: string | null },
  eventType: 'stop_arrive' | 'stop_depart' | 'school_arrive' | 'school_depart',
  place: { routeStopId?: string; schoolId?: string },
): Promise<void> {
  try {
    const read = await todaysOpenTrip(user);
    if (!read) {
      logTripFailure(eventType, 'read_failed');
      return;
    }
    const trip = read.trip;
    if (!trip) return;
    let placeName: string | null = null;
    let plannedOrder: number | null = null;
    if (place.routeStopId) {
      const stop = await storage.getRouteStopById(place.routeStopId);
      if (!stop || stop.routeId !== trip.routeId) return;
      placeName = stop.name ?? null;
      plannedOrder = stop.order ?? null;
    } else if (place.schoolId) {
      if (!(await isSchoolOnTripRoute(trip, place.schoolId))) return;
      const school = await storage.getSchoolById(place.schoolId);
      placeName = school?.name ?? null;
    }
    const added = await storage.addTripEventOnce(trip.id, eventType, place, {
      placeName: placeName ? placeName.slice(0, 200) : null,
      plannedOrder,
      recordedById: user.id,
      recordedByName: tripPersonName(user),
      source: 'tap',
    });
    if (!added) logTripFailure(eventType, 'no_result');
  } catch (error) {
    logTripFailure(eventType, errorCode(error));
  }
}

// Q359: date-only arithmetic on 'YYYY-MM-DD' strings, anchored at UTC midnight
// (no local-time Date, so no day shift).
const ROUTE_SKIP_MAX_DAYS = 120;
function addDays(d: string, n: number): string {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
function dayDiff(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

type RouteSkipDto = {
  id: string;
  routeId: string;
  routeName: string;
  startDate: string;
  endDate: string;
  reason: string | null;
  activeToday: boolean;
  createdAt: string;
};
function toRouteSkipDto(row: RouteSkip & { routeName: string }, today: string): RouteSkipDto {
  return {
    id: row.id,
    routeId: row.routeId,
    routeName: row.routeName,
    startDate: row.startDate,
    endDate: row.endDate,
    reason: row.reason ?? null,
    activeToday: row.startDate <= today && today <= row.endDate,
    createdAt: row.createdAt ? row.createdAt.toISOString() : '',
  };
}

async function isRouteInCompany(routeId: string, companyId: string | null | undefined): Promise<boolean> {
  return (await getRouteInCompany(routeId, companyId)) !== null;
}

// Student FK checks (SEC-15). routeId / schoolId must be in the student's
// company; stopId's route must be too (route_stops has no companyId) and must
// match routeId when both are given; parentId must be a user in the same
// company (any role). Ids in `alwaysAllowedParentIds` (the caller, or the
// unchanged parent on update) skip the parent check. Returns null when OK,
// else the status + message to send.
// Q172: a route (or a stop's route) that is in the company but archived is a
// 409, checked only AFTER the tenant 404 so a foreign route is never
// confirmed. On update, `existing` carries the student's current routeId /
// stopId: an unchanged one skips the archived 409 (an inactive student may
// sit on an archived route; the edit form sends it back unchanged).
async function checkStudentForeignKeys(
  studentCompanyId: string | null | undefined,
  ids: { routeId?: unknown; schoolId?: unknown; stopId?: unknown; parentId?: unknown },
  alwaysAllowedParentIds: Array<string | null | undefined> = [],
  existing: { routeId?: string | null; stopId?: string | null } = {},
): Promise<{ status: number; message: string } | null> {
  if (hasId(ids.routeId)) {
    const route = await getRouteInCompany(ids.routeId, studentCompanyId);
    if (!route) {
      return { status: 404, message: "Route not found" };
    }
    const routeUnchanged = hasId(existing.routeId) && ids.routeId === existing.routeId;
    if (route.isActive === false && !routeUnchanged) {
      return { status: 409, message: ROUTE_ARCHIVED_MESSAGE };
    }
  }
  if (hasId(ids.schoolId) && !(await isSchoolInCompany(ids.schoolId, studentCompanyId))) {
    return { status: 404, message: "School not found" };
  }
  if (hasId(ids.stopId)) {
    const stop = await storage.getRouteStopById(ids.stopId);
    const stopRoute = stop ? await getRouteInCompany(stop.routeId, studentCompanyId) : null;
    if (!stop || !stopRoute) {
      return { status: 404, message: "Stop not found" };
    }
    const stopUnchanged = hasId(existing.stopId) && ids.stopId === existing.stopId;
    if (stopRoute.isActive === false && !stopUnchanged) {
      return { status: 409, message: ROUTE_ARCHIVED_MESSAGE };
    }
    if (hasId(ids.routeId) && stop.routeId !== ids.routeId) {
      return { status: 400, message: "Stop does not belong to the selected route" };
    }
  }
  if (hasId(ids.parentId) && !alwaysAllowedParentIds.includes(ids.parentId)) {
    const parent = studentCompanyId ? await storage.getUser(ids.parentId) : undefined;
    if (!parent || parent.companyId !== studentCompanyId) {
      return { status: 404, message: "Parent not found" };
    }
  }
  return null;
}

// Q173 house rule: a parent reaches a student only through a parent-child
// link (never the students.parentId shortcut, which misses link-code
// parents), AND the student must be in the parent's company. A parent with
// no company yet (NULL) reaches a linked child of any company (the same rule
// as the push fence). Not isOutsideCallerTenant: it treats a NULL company as
// always outside. No link, no student or another company all return
// undefined, so the caller sends one 404 and existence stays masked.
async function getParentLinkedStudent(
  parent: { id: string; companyId?: string | null },
  studentId: string,
) {
  const link = await storage.getParentChildLink(parent.id, studentId);
  if (!link) return undefined;
  // Untested by design: a link always has a student (studentId is a notNull FK).
  const student = await storage.getStudentById(studentId);
  if (!student) return undefined;
  if (parent.companyId != null && parent.companyId !== student.companyId) return undefined;
  return student;
}

// Q173-1 / Q192: a parent's own children for the "my children" reads, with
// the same company rule as getParentLinkedStudent: linked children only
// (students.parentId grants nothing, Q192), then only those in the parent's
// company, or every one when the parent has no company yet. Pass the
// getCaller(req) user, so an impersonating master is held to the
// impersonated company. One bounded query (one parent's links); filtered in JS.
async function getParentChildren(parent: { id: string; companyId?: string | null }) {
  const linked = await storage.getLinkedStudentsByParentId(parent.id);
  return linked.filter((child) => parent.companyId == null || child.companyId === parent.companyId);
}

// Q257: the school of a parent with no companyId, from their linked children,
// chosen by rule and never by row order (getLinkedStudentsByParentId has no
// ORDER BY). The preferred company if a linked child is in it; else the only
// company the children share; else null (none, or several with no
// preference). Children with a null companyId are ignored. Exported only for
// the unit tests in tests/integration/q257-parent-company-order.test.ts.
export function inferParentCompanyId(
  linkedStudents: ReadonlyArray<{ companyId: string | null }>,
  preferredCompanyId?: string | null,
): string | null {
  const companies = new Set<string>();
  for (const s of linkedStudents) if (s.companyId) companies.add(s.companyId);
  if (preferredCompanyId && companies.has(preferredCompanyId)) return preferredCompanyId;
  return companies.size === 1 ? [...companies][0] : null;
}

// Q187: an admin delete refused by a foreign key (attendance and similar
// history rows). Matches the Q180 Delete permanently dialog text.
const STUDENT_HAS_HISTORY = "Students with attendance records can't be deleted; mark them inactive instead.";

// Q173: a parent may change only first name, last name and grade. Any other
// key (route, stop, school, active, parent, company, ...) is a ZodError, so
// the request is refused with 400, never silently stripped. {} is a 400 too.
// Q173 minors: names at most 100, grade at most 20 (null still clears it).
const parentStudentUpdateSchema = insertStudentSchema
  .pick({ firstName: true, lastName: true, grade: true })
  .partial()
  .extend({
    firstName: z.string().trim().min(1).max(100).optional(),
    lastName: z.string().trim().min(1).max(100).optional(),
    grade: z.string().max(20).nullable().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, { message: "Nothing to update" });

// Q540: buildPasswordSetupUrl (the invite emails' password-setup link) lives
// in server/appUrl.ts, shared with forgot-password.

// Q493: the one copy of a parent's child lookup (GET /api/students for a
// parent and GET /api/parent/children-buses). One query each for the
// children's routes, stops and buses (never one per child), and the child's
// bus under both Q155 rules: the bus must be the route's own company's AND
// the child's own company's.
type ChildRef = { routeId?: string | null; stopId?: string | null; companyId?: string | null };
async function loadChildRoutesStopsBuses<T extends ChildRef>(children: T[]) {
  const routeIds = Array.from(new Set(children.map(c => c.routeId).filter((x): x is string => !!x)));
  const stopIds = Array.from(new Set(children.map(c => c.stopId).filter((x): x is string => !!x)));
  const [routeList, stopList, busList] = await Promise.all([
    storage.getRoutesByIds(routeIds),
    storage.getRouteStopsByIds(stopIds),
    storage.getBusesByRouteIds(routeIds),
  ]);
  const routesById = new Map(routeList.map(r => [r.id, r]));
  const stopsById = new Map(stopList.map(s => [s.id, s]));
  // Q155: only a bus of the route's own company counts for that route.
  const busesByRouteId = new Map(busList
    .filter(b => b.currentRouteId && b.companyId && routesById.get(b.currentRouteId)?.companyId === b.companyId)
    .map(b => [b.currentRouteId as string, b]));
  const busForChild = (child: T) => {
    const routeBus = child.routeId ? busesByRouteId.get(child.routeId) : undefined;
    // Q155: and only when the bus is the child's own company's.
    return routeBus && routeBus.companyId === child.companyId ? routeBus : undefined;
  };
  return { routesById, stopsById, busForChild };
}

// Batch-load school + route for a list of students. Replaces the N+1 pattern
// of fetching each related record inside a Promise.all(map) loop.
async function enrichStudentsWithSchoolAndRoute(students: any[]): Promise<any[]> {
  if (!students || students.length === 0) return [];
  const schoolIds = Array.from(new Set(students.map(s => s.schoolId).filter((x: string | null): x is string => !!x)));
  const routeIds = Array.from(new Set(students.map(s => s.routeId).filter((x: string | null): x is string => !!x)));
  const [schoolList, routeList] = await Promise.all([
    storage.getSchoolsByIds(schoolIds),
    storage.getRoutesByIds(routeIds),
  ]);
  const schoolsById = new Map(schoolList.map(s => [s.id, s]));
  const routesById = new Map(routeList.map(r => [r.id, r]));
  return students.map(student => ({
    ...student,
    school: student.schoolId ? schoolsById.get(student.schoolId) ?? null : null,
    route: student.routeId ? routesById.get(student.routeId) ?? null : null,
  }));
}

// Link-code input caps (Q229 / Q230b). Student ids are UUIDs (36 chars);
// codes look like TNT- plus 8 characters.
const LINK_CODE_MAX_LENGTH = 32;
const STUDENT_ID_MAX_LENGTH = 64;

// Q230 (S-9, generate side): one shared limiter for POST /api/link-codes and
// POST /api/students/:studentId/regenerate-code. 30 requests per 15 minutes
// per signed-in user, every request counted. It runs after isAuthenticated,
// so it is keyed by user id: admins of one school don't block each other.
// Module-level and exported only so tests can call resetKey (no test skip).
export const linkCodeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 30, // 30 generations per user per window
  keyGenerator: (req: any) =>
    req.user?.id ? `user:${req.user.id}` : ipKeyGenerator(req.ip ?? ""),
  message: { message: "Too many link codes, please try again in 15 minutes" },
  standardHeaders: true,
  legacyHeaders: false,
});

// Q233 (S-9, redeem side): POST /api/link-child counts only FAILED redeems
// (skipSuccessfulRequests: answers of 400 and up), so a parent linking two
// children is never blocked. Per user: 10 per 15 minutes, keyed like
// linkCodeLimiter. Per IP (backstop for many accounts on one address): 50 per
// 15 minutes. Keys come only from the session user id and the request IP.
// Exported only so tests can call resetKey (no test skip).
// Every limiter store here is in memory, per process: revisit if Railway ever
// runs more than one replica.
const REDEEM_LIMIT_MESSAGE = { message: "Too many tries, please try again in 15 minutes" };
export const linkRedeemUserLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // 10 failed redeems per user per window
  keyGenerator: (req: any) =>
    req.user?.id ? `user:${req.user.id}` : ipKeyGenerator(req.ip ?? ""),
  skipSuccessfulRequests: true,
  message: REDEEM_LIMIT_MESSAGE,
  standardHeaders: true,
  legacyHeaders: false,
});
export const linkRedeemIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 50, // 50 failed redeems per IP per window
  keyGenerator: (req: any) => ipKeyGenerator(req.ip ?? ""),
  skipSuccessfulRequests: true,
  message: REDEEM_LIMIT_MESSAGE,
  standardHeaders: true,
  legacyHeaders: false,
});

export async function registerRoutes(app: Express): Promise<Server> {
  // Setup custom email/password authentication
  await setupCustomAuth(app);

  // Note: /api/auth/login, /api/auth/register, /api/auth/logout, /api/auth/user 
  // are defined in customAuth.ts

  // ============ MASTER ADMIN IMPERSONATION MIDDLEWARE ============
  // When a master_admin is impersonating a company, overlay their companyId and role
  // so all existing admin routes work without modification.
  app.use((req: any, res, next) => {
    const impersonatedCompanyId = req.session?.impersonatedCompanyId;
    if (req.user && req.user.role === 'master_admin' && impersonatedCompanyId) {
      req.user = {
        ...req.user,
        companyId: impersonatedCompanyId,
        // Keep role as master_admin so role checks still allow access to everything
        _masterAdminImpersonating: true,
      };
    }
    next();
  });

  // Start impersonating a company (master admin only)
  app.post('/api/master-admin/impersonate/:companyId', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const realUser = await storage.getUser(userId);
      if (!realUser || realUser.role !== 'master_admin') {
        return res.status(403).json({ message: "Only master admins can impersonate companies" });
      }
      const { companyId } = req.params;
      const company = await storage.getCompanyById(companyId);
      if (!company) return res.status(404).json({ message: "Company not found" });
      req.session.impersonatedCompanyId = companyId;
      // Q471: who switched to which school (ids only, no name or email).
      console.log("Impersonation started", { masterId: realUser.id, companyId });
      res.json({ success: true, companyId, companyName: company.name });
    } catch (error) {
      console.error("Impersonation error:", errorCode(error));
      res.status(500).json({ message: "Failed to start impersonation" });
    }
  });

  // Stop impersonating — return to master admin view
  app.post('/api/master-admin/stop-impersonating', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const realUser = await storage.getUser(userId);
      if (!realUser || realUser.role !== 'master_admin') {
        return res.status(403).json({ message: "Forbidden" });
      }
      const stoppedCompanyId = req.session.impersonatedCompanyId;
      delete req.session.impersonatedCompanyId;
      // Q471: ids only; no line when nobody was being impersonated.
      if (stoppedCompanyId) {
        console.log("Impersonation stopped", { masterId: realUser.id, companyId: stoppedCompanyId });
      }
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to stop impersonation" });
    }
  });

  // ============================================
  // DEVICE TOKEN REGISTRATION (Push Notifications)
  // ============================================

  // Register a device token for push notifications
  const PUSH_DEVICE_ROLES = ['parent', 'driver', 'driver_admin'] as const;
  app.post('/api/device-tokens', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user) {
        return res.status(401).json({ message: "Unauthorized" });
      }
      // A master admin (impersonating or not) never registers a push device.
      if (isMasterAdminUser(user)) {
        return res.status(403).json({ message: "Master admins can't register push devices" });
      }
      // Q394 (decision E): only parents, drivers and Driver + Admins get bus
      // pushes, so only they register a phone (master is refused above).
      // Q399a2: an explicit list (the role helpers also say yes to master).
      if (!(PUSH_DEVICE_ROLES as readonly string[]).includes(user.role)) {
        return res.status(403).json({ message: "This account doesn't get notifications on this device" });
      }

      const parsed = registerDeviceTokenSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid device token", details: safeIssues(parsed.error.issues) });
      }
      const { token, platform } = parsed.data;

      const deviceToken = await storage.registerDeviceToken(user.id, token, platform);
      res.json({ success: true, id: deviceToken.id });
    } catch (error) {
      console.error("Error registering device token", pgError(error)?.code);
      res.status(500).json({ message: "Failed to register device token" });
    }
  });

  // Remove a device token (on logout)
  app.delete('/api/device-tokens', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const parsed = registerDeviceTokenSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid device token", details: safeIssues(parsed.error.issues) });
      }

      // Only the caller's own row; 200 even if nothing matched (never reveal existence).
      await storage.deactivateDeviceTokenForUser(userId, parsed.data.token);
      res.json({ success: true });
    } catch (error) {
      console.error("Error removing device token", pgError(error)?.code);
      res.status(500).json({ message: "Failed to remove device token" });

    }
  });

  // Update user role — admin only
  // Get all users in the admin's company
  app.get('/api/company-users', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      if (!user.companyId) {
        return res.json([]);
      }
      const companyUsers = await storage.getUsersByCompanyId(user.companyId);
      // Q525: only what the team card reads, never address, birth date,
      // licence or emergency contacts.
      res.json(companyUsers.map((u) => ({
        id: u.id,
        firstName: u.firstName,
        lastName: u.lastName,
        email: u.email,
        role: u.role,
        isActive: u.isActive,
      })));
    } catch (error) {
      console.error("Error fetching company users:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch company users" });
    }
  });

  // Get company info for current user
  app.get('/api/my-company', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role) || !user.companyId) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      const company = await storage.getCompanyById(user.companyId);
      res.json(myCompanyReply(company));
    } catch (error) {
      console.error("Error fetching company:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch company" });
    }
  });

  // Update company settings (homebase, timezone, etc.)
  app.patch('/api/my-company', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role) || !user.companyId) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      // Q405: an array, string, number or null body isn't settings at all.
      if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        return res.status(400).json({ message: "Send the settings as an object", details: { expected: "object" } });
      }
      const parsed = myCompanyBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Check the homebase address (500 characters at most)", field: "homebaseAddress", details: { maxLength: 500 } });
      }
      const { homebaseAddress, timezone } = parsed.data;

      // Q399a2 (T2): only a full IANA name (Area/Place, known to Intl) or
      // exactly 'UTC'. companyZone gives back the same string only for those,
      // so 'EST', 'GMT', 'America/New York' (space) or a number are refused and
      // the JS and SQL days can never disagree about the zone.
      // Q403: the zone's proper name is saved ("america/chicago" → the name
      // Intl resolves it to), and Postgres must know it too (the day queries
      // use AT TIME ZONE); a failed probe is a 500 and nothing is saved.
      // Q413: every bad-zone 400 is this one FIXED body (never the input).
      const ZONE_ERROR = { message: TIME_ZONE_MESSAGE, field: "timezone", details: { example: "America/Chicago" } };
      let zone: string | undefined;
      if (timezone !== undefined) {
        if (typeof timezone !== 'string' || (timezone !== 'UTC' && companyZone(timezone) !== timezone)) {
          return res.status(400).json(ZONE_ERROR);
        }
        const canonical = new Intl.DateTimeFormat('en-US', { timeZone: timezone }).resolvedOptions().timeZone;
        if (canonical !== 'UTC' && companyZone(canonical) !== canonical) {
          return res.status(400).json(ZONE_ERROR);
        }
        const known = await storage.isKnownPgZone(canonical);
        if (known === null) {
          // isKnownPgZone has logged the error code (Q405).
          return res.status(500).json({ message: "Failed to update company" });
        }
        if (!known) {
          return res.status(400).json(ZONE_ERROR);
        }
        zone = canonical;
      }

      // Only include fields that were actually supplied — previously
      // homebaseAddress was always written, so a request with just
      // { timezone } would null out homebaseAddress.
      const updates: { homebaseAddress?: string | null; timezone?: string } = {};
      if (homebaseAddress !== undefined) updates.homebaseAddress = homebaseAddress;
      if (zone !== undefined) updates.timezone = zone;

      const updated = await storage.updateCompany(user.companyId, updates);
      res.json(myCompanyReply(updated));
    } catch (error) {
      console.error("Error updating company:", errorCode(error));
      res.status(500).json({ message: "Failed to update company" });
    }
  });

  app.patch('/api/users/:id/role', isAuthenticated, async (req: any, res) => {
    try {
      const { id } = req.params;
      const { role } = req.body;
      const requestingUser = req.user;

      // Only admins (and master_admin) may change roles
      if (!requestingUser || !isAdminRole(requestingUser.role)) {
        return res.status(403).json({ message: "Unauthorized: Only administrators can change roles" });
      }

      // Validate role
      if (!['parent', 'driver', 'admin', 'driver_admin'].includes(role)) {
        return res.status(400).json({ message: "Invalid role" });
      }

      // Check if user exists. A target in another company gets the same 404
      // as a missing one (masks existence). A scoped caller with no company
      // matches nobody. An impersonating master is scoped to the impersonated
      // company (requestingUser is req.user, which carries the overlay).
      const existingUser = await storage.getUser(id);
      // Power check only (master may grant admin roles); not a tenant bypass.
      const callerIsMaster = isMasterAdminUser(requestingUser);
      if (!existingUser) {
        return res.status(404).json({ message: "User not found" });
      }
      if (isOutsideCallerTenant(requestingUser, existingUser.companyId)) {
        return res.status(404).json({ message: "User not found" });
      }

      // Prevent changing master_admin role
      if (existingUser.role === 'master_admin') {
        return res.status(403).json({ message: "Cannot change master admin role" });
      }

      const callerIsFullAdmin = callerIsMaster || requestingUser.role === 'admin';

      // driver_admin may not change their own role (no self-escalation).
      // admin and master may (role-selection and the admin team table use it).
      if (existingUser.id === requestingUser.id && !callerIsFullAdmin) {
        return res.status(400).json({ message: "You cannot change your own role" });
      }

      // Only admin or master may grant admin / driver_admin
      if ((role === 'admin' || role === 'driver_admin') && !callerIsFullAdmin) {
        return res.status(403).json({ message: "Only administrators can grant admin roles" });
      }

      // driver_admin may not change the role of an admin or driver_admin
      if (!callerIsFullAdmin && (existingUser.role === 'admin' || existingUser.role === 'driver_admin')) {
        return res.status(403).json({ message: "You cannot change the role of an administrator" });
      }

      // CD-1: parent → staff takes a staff seat, so it respects the plan cap
      // of the TARGET's company (an unscoped master's own companyId is null).
      // Checked before the write. staff → staff / staff → parent / same role
      // aren't checked (Q51a: no parent cap in v1); a no-company target has
      // no plan.
      const isStaff = (r: string | null | undefined) => r === 'admin' || r === 'driver' || r === 'driver_admin';
      if (!isStaff(existingUser.role) && isStaff(role) && existingUser.companyId) {
        const canCreate = await storage.canCreateUser(existingUser.companyId, role);
        if (!canCreate.allowed) {
          return res.status(403).json({ message: canCreate.reason });
        }
      }

      // Q330: a school's last active admin can't be changed away from admin
      // (any caller, a master included). Count and update run in one locked
      // transaction in storage.
      const result = await storage.updateUserRoleKeepingAdmin(id, existingUser.companyId ?? null, role);
      if (result.status === 'last_admin') {
        return res.status(409).json({ message: "A school needs at least one administrator. Make someone else an administrator first." });
      }
      if (result.status === 'not_found') {
        return res.status(404).json({ message: "User not found" });
      }

      res.json(result.user);
    } catch (error) {
      console.error("Error updating user role:", errorCode(error));
      res.status(500).json({ message: "Failed to update user role" });
    }
  });

  // Driver Management Routes
  
  // Get all drivers for company (scoped by companyId for multi-tenant isolation)
  app.get('/api/drivers', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      if (!user.companyId) {
        return res.status(400).json({ message: "No company associated with user" });
      }

      // Return all drivers for company (both active and archived)
      const activeDrivers = await storage.getActiveDrivers(user.companyId);
      const archivedDrivers = await storage.getArchivedDrivers(user.companyId);
      const drivers = [...activeDrivers, ...archivedDrivers];
      res.json(drivers);
    } catch (error) {
      console.error("Error fetching drivers:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch drivers" });
    }
  });

  // Get active drivers for company
  app.get('/api/drivers/active', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      if (!user.companyId) {
        return res.status(400).json({ message: "No company associated with user" });
      }

      const drivers = await storage.getActiveDrivers(user.companyId);
      res.json(drivers);
    } catch (error) {
      console.error("Error fetching active drivers:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch active drivers" });
    }
  });

  // Get archived drivers for company
  app.get('/api/drivers/archived', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      if (!user.companyId) {
        return res.status(400).json({ message: "No company associated with user" });
      }

      const drivers = await storage.getArchivedDrivers(user.companyId);
      res.json(drivers);
    } catch (error) {
      console.error("Error fetching archived drivers:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch archived drivers" });
    }
  });

  // Deactivate driver (archive)
  app.post('/api/drivers/:id/deactivate', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      if (!user.companyId) {
        return res.status(400).json({ message: "No company associated with user" });
      }

      const { id } = req.params;
      const deactivatedDriver = await storage.deactivateDriver(id, user.companyId);
      
      if (!deactivatedDriver) {
        return res.status(404).json({ message: "Driver not found or does not belong to your company" });
      }

      res.json(deactivatedDriver);
    } catch (error) {
      console.error("Error deactivating driver", errorCode(error));
      res.status(500).json({ message: "Failed to deactivate driver" });
    }
  });

  // Reactivate driver (restore from archive)
  app.post('/api/drivers/:id/reactivate', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      if (!user.companyId) {
        return res.status(400).json({ message: "No company associated with user" });
      }

      const { id } = req.params;
      const reactivatedDriver = await storage.reactivateDriver(id, user.companyId);
      
      if (!reactivatedDriver) {
        // Q299: tell "the pre-archive email is now someone else's" apart from
        // not-found, but only for a driver of the caller's own school (same
        // tenant check as storage.reactivateDriver), so another school's
        // driver is still a plain 404 (no existence leak). storage refuses when
        // ANY other user holds the address (case-insensitive); Q345: the
        // handler uses that same lookup (storage.findOtherUserIdByEmail), so
        // the 409 matches whatever the capital letters. Anything else stays
        // the 404 as before.
        // Q343: the tenant check stays this explicit compare, not
        // isOutsideCallerTenant: that helper lets an unscoped master through,
        // while storage.reactivateDriver compares companyId for every caller.
        const driver = await storage.getUser(id);
        const sameSchoolDriver = !!driver
          && (driver.role === 'driver' || driver.role === 'driver_admin')
          && driver.companyId === user.companyId;
        const originalEmail = sameSchoolDriver ? emailBeforeArchive(driver!.email) : null;
        if (originalEmail !== null) {
          if (await storage.findOtherUserIdByEmail(originalEmail, id)) {
            return res.status(409).json({ message: "That email is now used by another account. Change it before reactivating this driver." });
          }
        }
        return res.status(404).json({ message: "Driver not found or does not belong to your company" });
      }

      res.json(reactivatedDriver);
    } catch (error) {
      console.error("Error reactivating driver", errorCode(error));
      res.status(500).json({ message: "Failed to reactivate driver" });
    }
  });

  // Q318: the school's parent accounts (admin Parents tab). A school-admin
  // screen, so an unscoped master is refused.
  app.get('/api/admin/parents', isAuthenticated, async (req: any, res) => {
    try {
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }
      const scope = companyScope(user);
      if (scope === undefined) {
        return res.status(403).json({ message: "Open a school to see its parents" });
      }
      if (scope === null) return res.json([]);
      res.json(await storage.getParentAccountsForCompany(scope));
    } catch (error) {
      console.error("Error fetching parent accounts", errorCode(error));
      res.status(500).json({ message: "Failed to fetch parents" });
    }
  });

  // Q318: an admin removes a parent account of their school, with the same
  // scrub as the parent's own delete-account, but no child is ever deleted
  // (Q318b). Every check runs inside storage.removeParentAccountByAdmin's
  // transaction, with the parent's users row locked.
  app.post('/api/admin/parents/:id/remove', isAuthenticated, async (req: any, res) => {
    try {
      const user = await getCaller(req);
      // The school's own admin does this: never a master, impersonating or not.
      if (!user || isMasterAdminUser(user)) {
        return res.status(403).json({ message: "Parent accounts are removed by the school's own admin" });
      }
      // Full admin only (a Driver + Admin may list, not remove).
      if (user.role !== 'admin') {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }
      const notFound = () => res.status(404).json({ message: "Parent not found" });
      if (!user.companyId) return notFound();

      const result = await storage.removeParentAccountByAdmin(String(req.params.id), user.companyId);
      if (result === 'other_school') {
        return res.status(409).json({
          code: 'OTHER_SCHOOL',
          message: "This parent is also linked to another school, so their account can't be removed here.",
        });
      }
      if (result !== 'removed') return notFound();

      console.log('Parent account removed by admin', { parentId: req.params.id, adminId: user.id, companyId: user.companyId });
      res.json({ removed: true });
    } catch (error) {
      console.error("Error removing parent account", errorCode(error));
      res.status(500).json({ message: "Failed to remove parent account" });
    }
  });

  // Driver names endpoint - accessible by all authenticated users for duty selection (scoped by company)
  app.get('/api/driver-names', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      // Q503: a staff list; a parent is refused before any list is read. A
      // plain role check: isParentRole also counts master_admin.
      if (user?.role === 'parent') {
        return res.status(403).json({ message: "Unauthorized - staff only" });
      }
      if (!user || !user.companyId) {
        return res.status(400).json({ message: "No company associated with user" });
      }

      const drivers = await storage.getActiveDrivers(user.companyId);
      
      // Return only basic info needed for driver selection
      const driverNames = drivers.map(driver => ({
        id: driver.id,
        firstName: driver.firstName,
        lastName: driver.lastName
      }));
      
      res.json(driverNames);
    } catch (error) {
      console.error("Error fetching driver names:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch driver names" });
    }
  });

  // Q301: the driver screen asks for its own route's data with ?view=driver
  // (GET /api/student-attendance, GET /api/driver-tasks). A plain driver always
  // gets the driver branch; a Driver + Admin only with the marker (without it,
  // the admin dashboard keeps company-wide data); every other role ignores it.
  function wantsDriverView(user: { role?: string | null }, query: unknown): boolean {
    if (user.role === 'driver') return true;
    const view = (query as { view?: unknown } | undefined)?.view;
    return user.role === 'driver_admin' && view === 'driver';
  }

  // Driver profiles for check-in (accessible by drivers during check-in process, scoped by company)
  app.get('/api/driver-profiles-checkin', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - driver access required" });
      }

      if (!user.companyId) {
        return res.status(400).json({ message: "No company associated with user" });
      }

      // Q395a: a plain driver checks in only itself, so it sees only its own
      // row. A Driver + Admin keeps the full same-company list.
      const drivers = user.role === 'driver' ? [user] : await storage.getActiveDrivers(user.companyId);
      
      // Q301: names and on-duty only. A driver checks in only itself, so it
      // never needs colleagues' email, phone or licence.
      const driverProfiles = drivers.map(driver => ({
        id: driver.id,
        firstName: driver.firstName,
        lastName: driver.lastName,
        isOnDuty: driver.isOnDuty || false,
      }));
      
      res.json(driverProfiles);
    } catch (error) {
      console.error("Error fetching driver profiles for check-in:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch driver profiles" });
    }
  });

  // Create driver
  app.post('/api/drivers', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      // Q518: a driver needs a first and last name that aren't blank, before
      // the plan check, any write and any invite.
      const isName = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
      if (!isName(req.body?.firstName) || !isName(req.body?.lastName)) {
        return res.status(400).json({ message: "First and last name are required" });
      }

      // Check plan limits before creating driver
      if (user.companyId) {
        const canCreate = await storage.canCreateUser(user.companyId, 'driver');
        if (!canCreate.allowed) {
          return res.status(403).json({ message: canCreate.reason });
        }
      }

      const validatedData = updateDriverProfileSchema.parse(req.body);
      if (hasInvalidDriverDate(validatedData)) {
        return res.status(400).json({ message: INVALID_DATE_MESSAGE });
      }
      
      // Convert date strings to Date objects for database storage
      const processedData = {
        ...validatedData,
        role: 'driver' as const,
        companyId: user.companyId,
        licenseExpiryDate: validatedData.licenseExpiryDate ? new Date(validatedData.licenseExpiryDate) : null,
        hireDate: validatedData.hireDate ? new Date(validatedData.hireDate) : null,
        dateOfBirth: validatedData.dateOfBirth ? new Date(validatedData.dateOfBirth) : null,
      };
      
      const driver = await storage.createDriver(processedData);

      // Automatically send invitation email if driver has an email address
      // Q296: the setup link, for the reply on staging only (never logged).
      let driverSetupUrl: string | null = null;
      if (driver.email && user.companyId) {
        try {
          const company = await storage.getCompanyById(user.companyId);
          const companyName = company?.name || "School Bus Service";

          // Generate secure token
          const token = crypto.randomBytes(32).toString('hex');
          const tokenHash = hashToken(token);
          const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

          // Create invitation record
          await storage.createDriverInvitation(driver.id, driver.email, user.companyId, tokenHash, expiresAt);
          driverSetupUrl = buildPasswordSetupUrl(token);

          // Send invitation email
          await sendDriverInvitationEmail(
            driver.email,
            `${driver.firstName || ''} ${driver.lastName || ''}`.trim() || 'Driver',
            companyName,
            driverSetupUrl
          );

          console.log(`Driver invitation email sent for driver ${driver.id}`);
        } catch (emailError) {
          console.error("Error sending driver invitation email:", errorCode(emailError));
          // Don't fail the request if email sending fails - driver was still created
        }
      }

      res.json({ ...driver, ...setupLinkForReply(req.get('host'), driverSetupUrl) });
    } catch (error) {
      console.error("Error creating driver:", errorCode(error));
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid driver data", details: safeIssues(error.issues) });
      }
      res.status(500).json({ message: "Failed to create driver" });
    }
  });

  // Invite employee (driver or admin) via email — admin only
  app.post('/api/employees/invite', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const requestingUser = await getCaller(req);
      if (!requestingUser || !isAdminRole(requestingUser.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const { firstName, lastName, email, role } = req.body;
      if (!inviteFieldsSchema.safeParse(req.body).success || !['driver', 'admin'].includes(role)) {
        return res.status(400).json({ message: "firstName, lastName, email, and role (driver or admin) are required" });
      }

      // Only admin or master may invite an admin (a driver_admin may not)
      if (role === 'admin' && requestingUser.role !== 'admin' && !isMasterAdminUser(requestingUser)) {
        return res.status(403).json({ message: "Only administrators can invite admins" });
      }

      // Check plan limits
      if (requestingUser.companyId) {
        const canCreate = await storage.canCreateUser(requestingUser.companyId, role);
        if (!canCreate.allowed) {
          return res.status(403).json({ message: canCreate.reason });
        }
      }

      // Create the employee user
      const newEmployee = await storage.createEmployee({
        firstName,
        lastName,
        email,
        role,
        companyId: requestingUser.companyId,
      });

      // Send invitation email
      // Q296: the setup link, for the reply on staging only (never logged).
      let inviteSetupUrl: string | null = null;
      try {
        const company = requestingUser.companyId ? await storage.getCompanyById(requestingUser.companyId) : null;
        const companyName = company?.name || "School Bus Service";
        const token = crypto.randomBytes(32).toString('hex');
        const tokenHash = hashToken(token);
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

        await storage.createDriverInvitation(newEmployee.id, email, requestingUser.companyId!, tokenHash, expiresAt);

        const setupUrl = buildPasswordSetupUrl(token);
        inviteSetupUrl = setupUrl;

        await sendEmployeeInvitationEmail(email, `${firstName} ${lastName}`.trim(), role, companyName, setupUrl);
      } catch (emailError) {
        console.error("Error sending employee invitation email:", errorCode(emailError));
      }

      res.json({ ...newEmployee, ...setupLinkForReply(req.get('host'), inviteSetupUrl) });
    } catch (error) {
      console.error("Error inviting employee:", errorCode(error));
      res.status(500).json({ message: "Failed to invite employee" });
    }
  });

  // Update driver profile
  app.patch('/api/drivers/:id', isAuthenticated, async (req: any, res) => {
    try {
      const { id } = req.params;
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const targetDriver = await storage.getUser(id);
      if (!targetDriver) {
        return res.status(404).json({ message: "Driver not found" });
      }
      if (isOutsideCallerTenant(user, targetDriver.companyId)) {
        return res.status(404).json({ message: "Driver not found" });
      }
      // Only driver profiles are editable here (not admins or parents)
      if (targetDriver.role !== 'driver' && targetDriver.role !== 'driver_admin') {
        return res.status(404).json({ message: "Driver not found" });
      }

      // Allow-listed fields only (see updateDriverProfileSchema .pick())
      const validatedData = updateDriverProfileSchema.partial().parse(req.body);
      if (hasInvalidDriverDate(validatedData)) {
        return res.status(400).json({ message: INVALID_DATE_MESSAGE });
      }

      // The schema turns email "" into null. Never clear an existing email (it
      // would lock the driver out); a null for a driver without one is a no-op.
      if ('email' in validatedData && validatedData.email === null) {
        if (targetDriver.email) {
          return res.status(400).json({ message: "A driver's email can't be removed" });
        }
        delete (validatedData as { email?: unknown }).email;
      }

      // Convert date strings to Date objects for database storage
      const processedData = {
        ...validatedData,
        licenseExpiryDate: validatedData.licenseExpiryDate ? new Date(validatedData.licenseExpiryDate) : undefined,
        hireDate: validatedData.hireDate ? new Date(validatedData.hireDate) : undefined,
        dateOfBirth: validatedData.dateOfBirth ? new Date(validatedData.dateOfBirth) : undefined,
      };

      const updatedDriver = await storage.updateDriverProfile(id, processedData);
      
      if (!updatedDriver) {
        return res.status(404).json({ message: "Driver not found" });
      }
      
      res.json(updatedDriver);
    } catch (error: any) {
      console.error("Error updating driver:", errorCode(error));
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid driver data", details: safeIssues(error.issues) });
      }
      // Handle duplicate email constraint violation
      const pg = pgError(error);
      if (pg?.code === '23505' && pg?.constraint === 'users_email_unique') {
        return res.status(400).json({ message: "This email address is already in use by another user" });
      }
      res.status(500).json({ message: "Failed to update driver" });
    }
  });

  // Send driver invitation email (admin only)
  app.post('/api/drivers/:id/send-invitation', isAuthenticated, async (req: any, res) => {
    try {
      const { id } = req.params;
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const driver = await storage.getUser(id);
      if (!driver || driver.role !== 'driver') {
        return res.status(404).json({ message: "Driver not found" });
      }

      // Driver must be in the caller's tenant (an unscoped master may invite any
      // company's driver). 404 (not 403) masks existence. A null-company driver
      // can't be invited: the invitation is bound to the driver's company.
      if (!driver.companyId || isOutsideCallerTenant(user, driver.companyId)) {
        return res.status(404).json({ message: "Driver not found" });
      }
      const driverCompanyId = driver.companyId;

      if (!driver.email) {
        return res.status(400).json({ message: "Driver does not have an email address" });
      }

      // Check if driver already has password set up
      const hasPassword = await storage.hasDriverSetupPassword(id);
      if (hasPassword) {
        return res.status(400).json({ message: "Driver has already set up their password" });
      }

      // Get company name for the invitation email
      const company = await storage.getCompanyById(driverCompanyId);
      const companyName = company?.name || "School Bus Service";

      // Generate secure token
      const token = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashToken(token);
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

      // Create invitation record
      await storage.createDriverInvitation(id, driver.email, driverCompanyId, tokenHash, expiresAt);
      const setupUrl = buildPasswordSetupUrl(token);

      // Send invitation email
      await sendDriverInvitationEmail(
        driver.email,
        `${driver.firstName || ''} ${driver.lastName || ''}`.trim() || 'Driver',
        companyName,
        setupUrl
      );

      // Q296: plus the setup link on staging only (never logged).
      res.json({ message: "Invitation sent successfully", ...setupLinkForReply(req.get('host'), setupUrl) });
    } catch (error) {
      console.error("Error sending driver invitation:", errorCode(error));
      res.status(500).json({ message: "Failed to send invitation" });
    }
  });

  // Verify driver invitation token (public endpoint for password setup page)
  app.get('/api/driver-invitation/verify', authLimiter, async (req, res) => {
    try {
      const { token } = req.query;
      if (!token || typeof token !== 'string') {
        return res.status(400).json({ message: "Token is required" });
      }

      const tokenHash = hashToken(token);
      const invitation = await storage.getDriverInvitationByTokenHash(tokenHash);

      if (!invitation) {
        return res.status(404).json({ message: "Invalid or expired invitation" });
      }

      if (new Date() > invitation.expiresAt) {
        return res.status(400).json({ message: "Invitation has expired" });
      }

      // Get driver info to show on the setup page
      const driver = await storage.getUser(invitation.driverId);
      if (!driver) {
        return res.status(404).json({ message: "Driver account not found" });
      }

      res.json({
        valid: true,
        email: invitation.email,
        firstName: driver.firstName,
        lastName: driver.lastName,
      });
    } catch (error) {
      console.error("Error verifying driver invitation:", errorCode(error));
      res.status(500).json({ message: "Failed to verify invitation" });
    }
  });

  // Complete driver password setup (public endpoint)
  app.post('/api/driver-invitation/complete', authLimiter, async (req, res) => {
    try {
      const { token, password } = req.body;
      if (!token || !password) {
        return res.status(400).json({ message: "Token and password are required" });
      }

      if (password.length < 8) {
        return res.status(400).json({ message: "Password must be at least 8 characters" });
      }

      const tokenHash = hashToken(token);
      const invitation = await storage.getDriverInvitationByTokenHash(tokenHash);

      if (!invitation) {
        return res.status(404).json({ message: "Invalid or expired invitation" });
      }

      if (new Date() > invitation.expiresAt) {
        return res.status(400).json({ message: "Invitation has expired" });
      }

      // Check if password is already set
      const hasPassword = await storage.hasDriverSetupPassword(invitation.driverId);
      if (hasPassword) {
        return res.status(400).json({ message: "Password has already been set up" });
      }

      // Hash password and create credentials
      // Q472: the one hash helper (cost 12), like every other new password.
      const passwordHash = await hashPassword(password);
      await storage.createPasswordCredentials(invitation.driverId, passwordHash);

      // Mark invitation as accepted
      await storage.acceptDriverInvitation(invitation.id);

      res.json({ message: "Password set up successfully. You can now log in." });
    } catch (error) {
      console.error("Error completing driver invitation:", errorCode(error));
      res.status(500).json({ message: "Failed to complete password setup" });
    }
  });

  // Check driver invitation status (admin only)
  app.get('/api/drivers/:id/invitation-status', isAuthenticated, async (req: any, res) => {
    try {
      const { id } = req.params;
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      // Q83: the target must be in the caller's tenant (an unscoped master may
      // check any company's user). 404 masks existence; a no-company user is 404.
      const target = await storage.getUser(id);
      if (!target || !target.companyId || isOutsideCallerTenant(user, target.companyId)) {
        return res.status(404).json({ message: "Driver not found" });
      }

      const hasPassword = await storage.hasDriverSetupPassword(id);
      const pendingInvitation = await storage.getPendingInvitationByDriverId(id);

      res.json({
        hasSetupPassword: hasPassword,
        hasPendingInvitation: !!pendingInvitation,
        invitationExpiresAt: pendingInvitation?.expiresAt,
      });
    } catch (error) {
      console.error("Error checking invitation status:", errorCode(error));
      res.status(500).json({ message: "Failed to check invitation status" });
    }
  });

  // Admin-Driver Communication Routes
  
  // Admin requests for drivers
  app.get('/api/admin-requests', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }
      if (!isAdminRole(user.role) && !isDriverRole(user)) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      const scope = companyScope(user);
      if (scope === null) return res.json([]);
      const requests = await storage.getAllAdminRequests(scope);
      // Drivers see only requests addressed to all drivers or to themselves.
      if (!isAdminRole(user.role)) {
        return res.json(requests.filter(r => r.driverId == null || r.driverId === user.id));
      }
      res.json(requests);
    } catch (error) {
      console.error("Error fetching admin requests:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch admin requests" });
    }
  });

  // Acknowledge admin request
  app.patch('/api/admin-requests/:id/acknowledge', isAuthenticated, async (req: any, res) => {
    try {
      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }
      const { id } = req.params;
      // 404 masks both other-tenant rows and requests addressed to another driver.
      const row = await storage.getAdminRequestById(id);
      if (!row || isOutsideCallerTenant(user, row.companyId)) {
        return res.status(404).json({ message: "Request not found" });
      }
      const allowed = isAdminRole(user.role)
        || (isDriverRole(user) && (row.driverId == null || row.driverId === user.id));
      if (!allowed) {
        return res.status(404).json({ message: "Request not found" });
      }
      const updatedRequest = await storage.acknowledgeAdminRequest(id);
      
      if (!updatedRequest) {
        return res.status(404).json({ message: "Request not found" });
      }
      
      res.json(updatedRequest);
    } catch (error) {
      console.error("Error acknowledging admin request:", errorCode(error));
      res.status(500).json({ message: "Failed to acknowledge request" });
    }
  });

  // Complete admin request
  app.patch('/api/admin-requests/:id/complete', isAuthenticated, async (req: any, res) => {
    try {
      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }
      const { id } = req.params;
      // 404 masks both other-tenant rows and requests addressed to another driver.
      const row = await storage.getAdminRequestById(id);
      if (!row || isOutsideCallerTenant(user, row.companyId)) {
        return res.status(404).json({ message: "Request not found" });
      }
      const allowed = isAdminRole(user.role)
        || (isDriverRole(user) && (row.driverId == null || row.driverId === user.id));
      if (!allowed) {
        return res.status(404).json({ message: "Request not found" });
      }
      const updatedRequest = await storage.completeAdminRequest(id);
      
      if (!updatedRequest) {
        return res.status(404).json({ message: "Request not found" });
      }
      
      res.json(updatedRequest);
    } catch (error) {
      console.error("Error completing admin request:", errorCode(error));
      res.status(500).json({ message: "Failed to complete request" });
    }
  });

  // Create admin request (for admins)
  app.post('/api/admin-requests', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);

      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const parsedRequest = adminRequestBodySchema.safeParse(req.body);
      if (!parsedRequest.success) {
        return res.status(400).json({ message: "Invalid request data", details: safeIssues(parsedRequest.error.issues) });
      }
      const { title, description, priority } = parsedRequest.data;
      const { driverId } = req.body;

      // If a driver is specified, verify they belong to this admin's company
      // before creating a request against them.
      if (driverId) {
        const targetDriver = await storage.getUser(driverId);
        if (!targetDriver) {
          return res.status(404).json({ message: "Driver not found" });
        }
        if (isOutsideCallerTenant(user, targetDriver.companyId)) {
          return res.status(404).json({ message: "Driver not found" });
        }
      }
      // Q516: after the driver check, so a no-school caller naming a driver
      // still gets the tenant 404 (Q40); before the write either way.
      if (hasNoCompany(user)) {
        return res.status(400).json({ message: NO_COMPANY_MESSAGE });
      }

      const newRequest = await storage.createAdminRequest({
        title,
        description,
        priority: priority || 'medium',
        status: 'pending',
        driverId: driverId || null,
        // Force tenant scope from session (was previously unset, producing
        // rows with companyId=null that bypass the new getAllAdminRequests
        // filter).
        companyId: user.companyId ?? null,
      });

      res.status(201).json(newRequest);
    } catch (error) {
      console.error("Error creating admin request:", errorCode(error));
      res.status(500).json({ message: "Failed to create admin request" });
    }
  });

  // Fleet Management Routes - REMOVED DUPLICATE MOCK ENDPOINT

  // Update bus
  app.patch('/api/buses/:id', isAuthenticated, async (req: any, res) => {
    try {
      const { id } = req.params;
      const userId = req.user?.id;

      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      // Get the current bus to check if it exists
      const existingBus = await storage.getBusById(id);
      if (!existingBus) {
        return res.status(404).json({ message: "Bus not found" });
      }
      if (isOutsideCallerTenant(user, existingBus.companyId)) {
        return res.status(404).json({ message: "Bus not found" });
      }

      // companyId and currentRouteId are never accepted from the body.
      const updateData = insertBusSchema
        .omit({ companyId: true, currentRouteId: true })
        .partial()
        .parse(req.body);

      // Q573: a changed number another bus of this bus's own school already
      // has is refused before any write. Exact text; the same number is fine.
      if (updateData.busNumber !== undefined && updateData.busNumber !== existingBus.busNumber) {
        const taken = await storage.getBusByNumber(updateData.busNumber, existingBus.companyId ?? null);
        if (taken && taken.id !== id) {
          return res.status(409).json({ message: "Bus number already exists" });
        }
      }

      // A bus must never point at another tenant's driver (master admin included).
      let newDriver: Awaited<ReturnType<typeof storage.getUser>> = undefined;
      if (updateData.driverId != null) {
        newDriver = await storage.getUser(updateData.driverId);
        if (!newDriver || !isDriverRole(newDriver.role) || newDriver.companyId !== existingBus.companyId) {
          return res.status(404).json({ message: "Driver not found" });
        }
      }

      // Check for duplicate driver assignment if driverId is being updated
      if (updateData.driverId && updateData.driverId !== existingBus.driverId) {
        // Check if the driver is already assigned to another bus
        const driverExistingBus = await storage.getBusByDriverId(updateData.driverId);
        if (driverExistingBus && driverExistingBus.id !== id) {
          return res.status(400).json(driverOnBusReply(user, driverExistingBus));
        }
      }
      
      if (updateData.status === 'inactive' && existingBus.status !== 'inactive') {
        console.log('Moving bus to inactive status');
        // Remove driver assignment when making bus inactive
        updateData.driverId = null;
      }

      // Q160: the route link follows the driver. Only when the driver actually
      // changes: link this bus to the new driver's shift route if they are on
      // duty and the route shares the bus's (non-null) company, else unlink it.
      // One bus per route: clear the route off the company's other buses first
      // (if that throws, the PATCH fails with a 500).
      const linkUpdate: { currentRouteId?: string | null } = {};
      if ('driverId' in updateData && (updateData.driverId ?? null) !== (existingBus.driverId ?? null)) {
        const driver = updateData.driverId != null ? newDriver : undefined;
        const shiftRoute =
          driver && driver.isOnDuty === true && driver.assignedRouteId
            ? await storage.getRouteById(driver.assignedRouteId)
            : undefined;
        // Q172: an archived route is never linked (falls to null).
        if (shiftRoute && existingBus.companyId && shiftRoute.companyId === existingBus.companyId && shiftRoute.isActive !== false) {
          await storage.clearRouteFromOtherBuses(shiftRoute.id, id, existingBus.companyId);
          linkUpdate.currentRouteId = shiftRoute.id;
        } else {
          linkUpdate.currentRouteId = null;
        }
      }
      // Q322b: a bus with no driver after this PATCH never keeps a route link
      // (old data, or a driver archived before Q322), even when the driver
      // did not change.
      const driverAfter = 'driverId' in updateData ? (updateData.driverId ?? null) : (existingBus.driverId ?? null);
      if (driverAfter === null && existingBus.currentRouteId) {
        linkUpdate.currentRouteId = null;
      }
      
      // Update the bus in the database
      const updatedBus = await storage.updateBus(id, {
        ...updateData,
        ...linkUpdate,
        lastUpdated: new Date(),
      });
      
      if (!updatedBus) {
        return res.status(500).json({ message: "Failed to update bus" });
      }
      
      console.log('Bus updated successfully:', updatedBus.id);
      res.json(updatedBus);

    } catch (error) {
      if (error instanceof z.ZodError) {
        // Log only the issue paths, never the submitted values
        console.error("Invalid bus update, fields:", error.issues.map(issue => issue.path.join('.')));
        return res.status(400).json({ message: "Invalid bus data", details: safeIssues(error.issues) });
      }
      // Q573: two edits racing to one number: the database refuses the second
      // (either bus-number rule, old or new); same answer as the check above.
      const dup = pgError(error);
      if (dup?.code === '23505' && (dup.constraint === 'buses_bus_number_unique' || dup.constraint === 'buses_company_id_bus_number_unique')) {
        return res.status(409).json({ message: "Bus number already exists" });
      }
      console.error("Error updating bus:", errorCode(error));
      res.status(500).json({ message: "Failed to update bus" });
    }
  });

  // Delete bus
  app.delete('/api/buses/:id', isAuthenticated, async (req: any, res) => {
    try {
      const { id } = req.params;
      const userId = req.user?.id;
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const bus = await storage.getBusById(id);
      if (!bus) {
        return res.status(404).json({ message: "Bus not found" });
      }
      if (isOutsideCallerTenant(user, bus.companyId)) {
        return res.status(404).json({ message: "Bus not found" });
      }

      console.log('=== BUS DELETE REQUEST ===');
      console.log('Bus ID:', id);

      const deleted = await storage.deleteBus(id);
      if (!deleted) {
        return res.status(404).json({ message: 'Bus not found' });
      }
      
      console.log('Bus deleted successfully:', id);
      res.json({ message: 'Bus deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting bus:', errorCode(error));
      if (error.message && error.message.includes('active route')) {
        return res.status(400).json({ message: error.message });
      }
      res.status(500).json({ message: 'Failed to delete bus' });
    }
  });

  // Driver ends their shift and deactivates bus
  app.post('/api/driver/deactivate-bus', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - driver required" });
      }

      // Find the driver's current bus
      const bus = await storage.getBusByDriverId(userId, ownBusScope(user));
      if (!bus) {
        return res.status(404).json({ message: "No assigned bus found" });
      }
      
      // Deactivate the bus (set to idle)
      const updatedBus = await storage.updateBus(bus.id, {
        status: 'idle',
        lastUpdated: new Date(),
      });
      
      res.json({
        message: "Bus deactivated successfully",
        bus: updatedBus,
        status: "inactive"
      });
      
    } catch (error) {
      console.error("Error deactivating bus:", errorCode(error));
      res.status(500).json({ message: "Failed to deactivate bus" });
    }
  });

  // Student routes
  app.get('/api/students', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      let students;
      if (user.role === 'parent') {
        // Use the linking system - only return students linked via parentChildLinks,
        // in the parent's company (Q173-1)
        const linkedStudents = await getParentChildren(user);

        // Batch-load related records: avoids N+1 by issuing one query per
        // related table instead of 4 per student.
        const schoolIds = Array.from(new Set(linkedStudents.map((s: any) => s.schoolId).filter((x: string | null): x is string => !!x)));
        // Q493: routes, stops and the child's bus through the shared helper
        // (same four queries as before, in parallel).
        const [schoolList, { routesById, stopsById, busForChild }] = await Promise.all([
          storage.getSchoolsByIds(schoolIds),
          loadChildRoutesStopsBuses(linkedStudents),
        ]);
        const schoolsById = new Map(schoolList.map(s => [s.id, s]));

        students = linkedStudents.map((student: any) => {
          const school = student.schoolId ? schoolsById.get(student.schoolId) : undefined;
          const route = student.routeId ? routesById.get(student.routeId) : undefined;
          const stop = student.stopId ? stopsById.get(student.stopId) : undefined;
          const bus = busForChild(student);

          return {
            ...parentStudentView(student),
            school: school ? { id: school.id, name: school.name } : null,
            route: route ? { id: route.id, name: route.name } : null,
            stop: stop ? { id: stop.id, name: stop.name } : null,
            bus: bus ? parentBusView(bus) : null,
          };
        });
      } else if (isAdminRole(user.role)) {
        const scope = companyScope(user);
        if (scope === null) return res.json([]);
        students = await storage.getAllStudents(scope);
      } else {
        return res.status(403).json({ message: "Unauthorized" });
      }

      res.json(students);
    } catch (error) {
      console.error("Error fetching students", pgError(error)?.code);
      res.status(500).json({ message: "Failed to fetch students" });
    }
  });

  // Route management
  app.get('/api/routes', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      // Q470: a parent gets [] before any route is read, like GET /api/buses
      // (Q390). No parent screen reads this list; parents see their child's
      // route through /api/parent/children-buses. A plain role check:
      // isParentRole also counts master_admin, who keeps the list.
      if (user.role === 'parent') {
        return res.json([]);
      }

      let routes;
      if (user.role === 'driver') {
        routes = await storage.getRoutesByDriverId(userId);
        // Q415 (Q161 M1): on duty, the shift route too when it is another
        // driver's usual route (covering). Tenant-checked like the other shift
        // reads; the reply stays an array of route rows.
        if (user.isOnDuty) {
          const shift = await shiftRouteIfInTenant(user);
          if (shift && shift.isActive !== false && !routes.some((r) => r.id === shift.id)) routes = [...routes, shift];
        }
      } else {
        const scope = companyScope(user);
        if (scope === null) return res.json([]);
        // Q170: ?archived=1 lists archived routes, for admins only; any other
        // role gets the active list whatever it sends.
        const archived = isAdminRole(user.role) && req.query.archived === '1';
        routes = await storage.getAllRoutes(scope, { archived });
      }

      res.json(routes);
    } catch (error) {
      console.error("Error fetching routes:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch routes" });
    }
  });

  // Get all available routes for driver check-in
  app.get('/api/available-routes', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - drivers only" });
      }

      // For check-in, drivers see routes within their own company only.
      const scope = companyScope(user);
      if (scope === null) return res.json([]);
      const routes = await storage.getAllRoutes(scope);
      res.json(routes);
    } catch (error) {
      console.error("Error fetching available routes:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch available routes" });
    }
  });

  // Get all available buses for driver check-in
  app.get('/api/available-buses', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - drivers only" });
      }

      // For check-in, drivers see buses within their own company only.
      const scope = companyScope(user);
      if (scope === null) return res.json([]);
      const buses = await storage.getAllBuses(scope);
      
      // Get all on-duty drivers to check if assigned buses are actively being used
      const onDutyDrivers = await storage.getOnDutyDrivers();
      const onDutyDriverIds = onDutyDrivers.map(d => d.id);
      
      const availableBuses = buses.filter((bus: any) => 
        // Include buses that are:
        // 1. Not in maintenance status and not inactive
        // 2. Either unassigned OR assigned to current driver OR assigned to driver who is not on duty
        bus.status !== 'maintenance' && 
        bus.status !== 'inactive' &&
        (!bus.driverId || bus.driverId === userId || !onDutyDriverIds.includes(bus.driverId))
      );
      res.json(availableBuses);
    } catch (error) {
      console.error("Error fetching available buses:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch available buses" });
    }
  });

  // Get students for driver's assigned route
  app.get('/api/driver-route-students', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - drivers only" });
      }

      // Q114: off duty (even with a stale assignedRouteId) reads nothing.
      if (!user.isOnDuty || !user.assignedRouteId) {
        return res.json([]);
      }

      // Q134: the shift route must be in the caller's tenant (a stale route
      // from another company reads nothing, same as no route).
      if (!(await shiftRouteInTenant(user))) {
        return res.json([]);
      }

      const students = await storage.getStudentsByRouteId(user.assignedRouteId);
      const enrichedStudents = await enrichStudentsWithSchoolAndRoute(students);

      res.json(enrichedStudents);
    } catch (error) {
      console.error("Error fetching driver route students:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch driver route students" });
    }
  });

  // Get route stops for driver's assigned route
  app.get('/api/driver-route-stops', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - drivers only" });
      }

      // Q114: off duty (even with a stale assignedRouteId) reads nothing.
      if (!user.isOnDuty || !user.assignedRouteId) {
        return res.json([]);
      }

      // Q134: the shift route must be in the caller's tenant (a stale route
      // from another company reads nothing, same as no route).
      if (!(await shiftRouteInTenant(user))) {
        return res.json([]);
      }

      const stops = await storage.getStopsByRouteId(user.assignedRouteId);
      res.json(stops);
    } catch (error) {
      console.error("Error fetching driver route stops:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch driver route stops" });
    }
  });

  // Get route schools for driver's assigned route
  app.get('/api/driver-route-schools', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - drivers only" });
      }

      // Q114: off duty (even with a stale assignedRouteId) reads nothing.
      if (!user.isOnDuty || !user.assignedRouteId) {
        return res.json([]);
      }

      // Q134: the shift route must be in the caller's tenant (a stale route
      // from another company reads nothing, same as no route).
      if (!(await shiftRouteInTenant(user))) {
        return res.json([]);
      }

      const schools = await storage.getSchoolsByRouteId(user.assignedRouteId);
      res.json(schools);
    } catch (error) {
      console.error("Error fetching driver route schools:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch driver route schools" });
    }
  });

  app.post('/api/routes', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      if (hasNoCompany(user)) {
        return res.status(400).json({ message: NO_COMPANY_MESSAGE });
      }

      try {
        const validatedData = insertRouteSchema.parse(req.body);
        // Force tenant scope from session; never trust client-supplied companyId.
        validatedData.companyId = user.companyId ?? null;

        // FK ids must belong to the route's company (404 masks foreign ids)
        if (hasId(validatedData.driverId) && !(await isDriverInCompany(validatedData.driverId, validatedData.companyId))) {
          return res.status(404).json({ message: "Driver not found" });
        }
        if (hasId(validatedData.schoolId) && !(await isSchoolInCompany(validatedData.schoolId, validatedData.companyId))) {
          return res.status(404).json({ message: "School not found" });
        }

        const route = await storage.createRoute(validatedData);
        console.log('Created route successfully:', route.id);
        
        // If a school is assigned to this route, create a route stop for it
        if (hasId(validatedData.schoolId)) {
          try {
            const school = await storage.getSchoolById(validatedData.schoolId);
            if (school) {
              const routeStop = {
                routeId: route.id,
                schoolId: school.id,
                name: school.name,
                address: school.address,
                latitude: school.latitude,
                longitude: school.longitude,
                order: 1,
                scheduledTime: '08:00', // Default pickup time
              };
              
              await storage.createRouteStop(routeStop);
              console.log('Created route stop for school:', school.id);
            }
          } catch (stopError) {
            console.error('Error creating route stop for school:', errorCode(stopError));
            // Don't fail the route creation if stop creation fails
          }
        }
        
        res.json(route);
      } catch (validationError) {
        if (isDbQueryError(validationError)) {
          console.error('Route save failed', pgError(validationError)?.code);
          return res.status(500).json({ message: "Failed to save route" });
        }
        console.error('Route validation error:', errorCode(validationError));
        // Q261/Q263: a ZodError's issues as { path, fixed message } only (never
        // Zod's own message or a received value); anything else gets no details.
        return res.status(400).json({
          message: "Invalid route data",
          ...(validationError instanceof z.ZodError
            ? { details: safeIssues(validationError.issues) }
            : {}),
        });
      }
      
    } catch (error) {
      console.error("Error creating route:", errorCode(error));
      res.status(500).json({ message: "Failed to create route" });
    }
  });

  // Update route
  app.patch('/api/routes/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized" });
      }

      const { id } = req.params;
      
      // Check if route exists
      const existingRoute = await storage.getRouteById(id);
      if (!existingRoute) {
        return res.status(404).json({ message: "Route not found" });
      }
      if (isOutsideCallerTenant(user, existingRoute.companyId)) {
        return res.status(404).json({ message: "Route not found" });
      }
      // Q170 r2: an archived route is read-only until it is restored.
      if (existingRoute.isActive === false) {
        return res.status(409).json({ message: "Restore the route before editing it." });
      }

      try {
        // Partial update; companyId is not accepted (updateRouteSchema omits it)
        // Q170 r2 / Q172: archive / restore go only through their own
        // endpoints; updateRouteSchema has no isActive, so zod drops it.
        const validatedData = updateRouteSchema.parse(req.body);
        // Q89: old app builds send driverId: null on every edit; "" is the explicit unassign.
        if (req.body?.driverId === null) delete validatedData.driverId;

        // FK ids must belong to the route's company. Checked BEFORE any school
        // data is copied into a stop. schoolId === "" still means "remove".
        if (hasId(validatedData.driverId) && !(await isDriverInCompany(validatedData.driverId, existingRoute.companyId))) {
          return res.status(404).json({ message: "Driver not found" });
        }
        if (hasId(validatedData.schoolId) && !(await isSchoolInCompany(validatedData.schoolId, existingRoute.companyId))) {
          return res.status(404).json({ message: "School not found" });
        }
        
        const updatedRoute = await storage.updateRoute(id, validatedData);
        if (!updatedRoute) {
          return res.status(500).json({ message: "Failed to update route" });
        }
        
        // Handle school assignment/reassignment
        if (hasId(validatedData.schoolId) && validatedData.schoolId !== existingRoute.schoolId) {
          try {
            // Remove old school stops if they exist
            if (existingRoute.schoolId) {
              const existingStops = await storage.getStopsByRouteId(id);
              const schoolStops = existingStops.filter(stop => stop.schoolId === existingRoute.schoolId);
              for (const stop of schoolStops) {
                await storage.deleteRouteStop(stop.id);
              }
            }
            
            // Add new school stop
            const school = await storage.getSchoolById(validatedData.schoolId);
            if (school) {
              const routeStop = {
                routeId: id,
                schoolId: school.id,
                name: school.name,
                address: school.address,
                latitude: school.latitude,
                longitude: school.longitude,
                order: 1,
                scheduledTime: '08:00',
              };
              
              await storage.createRouteStop(routeStop);
              console.log('Updated route stops for school:', school.id);
            }
          } catch (stopError) {
            console.error('Error updating route stops for school:', errorCode(stopError));
          }
        }
        // Handle school removal
        else if (req.body.schoolId === "" && existingRoute.schoolId) {
          try {
            const existingStops = await storage.getStopsByRouteId(id);
            const schoolStops = existingStops.filter(stop => stop.schoolId === existingRoute.schoolId);
            for (const stop of schoolStops) {
              await storage.deleteRouteStop(stop.id);
            }
            console.log('Removed school stops from route');
          } catch (stopError) {
            console.error('Error removing school stops:', errorCode(stopError));
          }
        }
        
        console.log('Route updated successfully:', updatedRoute.id);
        res.json(updatedRoute);
        
      } catch (validationError) {
        if (isDbQueryError(validationError)) {
          console.error('Route save failed', pgError(validationError)?.code);
          return res.status(500).json({ message: "Failed to save route" });
        }
        console.error('Route validation error:', errorCode(validationError));
        // Q261/Q263: a ZodError's issues as { path, fixed message } only (never
        // Zod's own message or a received value); anything else gets no details.
        return res.status(400).json({
          message: "Invalid route data",
          ...(validationError instanceof z.ZodError
            ? { details: safeIssues(validationError.issues) }
            : {}),
        });
      }
      
    } catch (error) {
      console.error("Error updating route:", errorCode(error));
      res.status(500).json({ message: "Failed to update route" });
    }
  });

  // Q170: archive a route. Hidden from every route list, history kept, the
  // route's own driver cleared. Refused (409, nothing written) while students,
  // buses or drivers on a shift still use it.
  app.post('/api/routes/:id/archive', isAuthenticated, async (req: any, res) => {
    try {
      const route = await loadAdminRoute(req, res);
      if (!route) return;
      if (route.isActive === false) return res.json({ archived: true });
      const counts = await storage.countRouteUsers(route.id, route.companyId);
      if (counts.students > 0 || counts.buses > 0 || counts.drivers > 0) {
        return res.status(409).json({ message: routeInUseMessage(counts), ...counts });
      }
      await storage.archiveRoute(route.id);
      res.json({ archived: true });
    } catch (error) {
      console.error("Error archiving route", pgError(error)?.code);
      res.status(500).json({ message: "Failed to archive route" });
    }
  });

  // Q170: restore an archived route to the lists (driverId stays null).
  app.post('/api/routes/:id/restore', isAuthenticated, async (req: any, res) => {
    try {
      const route = await loadAdminRoute(req, res);
      if (!route) return;
      if (route.isActive !== false) return res.json({ archived: false });
      await storage.restoreRoute(route.id);
      res.json({ archived: false });
    } catch (error) {
      console.error("Error restoring route", pgError(error)?.code);
      res.status(500).json({ message: "Failed to restore route" });
    }
  });

  // Q170: delete a route for good. Only behind the typed name, and only when
  // nothing uses it now and it has no history at all; otherwise archive it.
  app.delete('/api/routes/:id', isAuthenticated, async (req: any, res) => {
    try {
      const route = await loadAdminRoute(req, res);
      if (!route) return;
      const confirmName = req.body?.confirmName;
      if (typeof confirmName !== 'string' || confirmName.trim() !== (route.name ?? '').trim()) {
        return res.status(400).json({ message: "Type the route's name to delete it." });
      }
      const counts = await storage.countRouteUsers(route.id, route.companyId);
      if (counts.students > 0 || counts.buses > 0 || counts.drivers > 0) {
        return res.status(409).json({ message: routeInUseMessage(counts), ...counts });
      }
      const history = await storage.countRouteHistory(route.id);
      if (history > 0) {
        return res.status(409).json({ message: ROUTE_HAS_HISTORY, history });
      }
      const result = await storage.deleteRouteCompletely(route.id);
      if (result.fkBlocked) {
        console.error("Route delete blocked by a reference", { code: '23503' });
        return res.status(409).json({ message: ROUTE_HAS_HISTORY });
      }
      if (!result.deleted) {
        return res.status(404).json({ message: "Route not found" });
      }
      res.json({ deleted: true });
    } catch (error) {
      console.error("Error deleting route", { code: pgError(error)?.code });
      res.status(500).json({ message: "Failed to delete route" });
    }
  });

  // ============================================
  // Q359 route skips: an admin marks a whole route as not running for a
  // company-local date or range. Families get one notice + one push; the
  // driver sees it on the dashboard only (never blocks a driver action).
  // Every query is keyed on user.companyId (never companyScope === undefined),
  // so an unscoped master can't create (400) and lists [].
  // ============================================

  app.post('/api/route-skips', isAuthenticated, async (req: any, res) => {
    try {
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }
      const parsed = createRouteSkipBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Pick a route and real start and end dates." });
      }
      const { routeId, startDate, endDate } = parsed.data;
      const reason = parsed.data.reason ? parsed.data.reason : null;
      const companyId = user.companyId;
      if (!companyId) {
        return res.status(400).json({ message: "No company assigned" });
      }
      const route = await getRouteInCompany(routeId, companyId);
      if (!route) {
        return res.status(404).json({ message: "Route not found" });
      }
      if (route.isActive === false) {
        return res.status(409).json({ message: ROUTE_ARCHIVED_MESSAGE });
      }

      const company = await storage.getCompanyById(companyId);
      const today = companyToday(company);
      if (endDate < startDate) {
        return res.status(400).json({ message: "The end date can't be before the start date." });
      }
      if (dayDiff(startDate, endDate) + 1 > ROUTE_SKIP_MAX_DAYS) {
        return res.status(400).json({ message: `A no-bus period can be at most ${ROUTE_SKIP_MAX_DAYS} days.` });
      }
      if (startDate < today) {
        return res.status(400).json({ message: "The start date can't be in the past." });
      }
      if (startDate > addDays(today, 365)) {
        return res.status(400).json({ message: "The start date must be within the next year." });
      }

      const text = routeSkipNoticeText(route.name, startDate, endDate, reason);
      const result = await storage.createRouteSkipWithNotice(
        { companyId, routeId, startDate, endDate, reason, createdById: user.id },
        { type: 'route_change', title: text.title, message: text.body, routeId, busId: null, createdById: user.id, companyId, isGlobal: false },
      );
      if ('overlap' in result) {
        return res.status(409).json({ message: "This route already has a no-bus day in these dates." });
      }

      // A push failure must not fail the request: the skip and notice are saved.
      try {
        const recipientIds = await storage.getAlertRecipients(companyId, routeId);
        if (recipientIds.length > 0) {
          const payload = routeSkipPayload(text.title, text.body);
          await pushToRecipients('route_skip', companyId, recipientIds.map((id) => ({ userId: id, payload })));
        }
      } catch (pushError) {
        console.error("Error sending route skip push", pgError(pushError)?.code);
      }

      res.status(201).json(toRouteSkipDto({ ...result.skip, routeName: route.name }, today));
    } catch (error) {
      console.error("Error creating route skip", pgError(error)?.code);
      res.status(500).json({ message: "Failed to save the no-bus dates" });
    }
  });

  app.get('/api/route-skips', isAuthenticated, async (req: any, res) => {
    try {
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }
      const companyId = user.companyId;
      if (!companyId) return res.json([]);
      const routeIdParam = typeof req.query.routeId === 'string' && req.query.routeId.length > 0 ? req.query.routeId : undefined;
      if (routeIdParam && !(await getRouteInCompany(routeIdParam, companyId))) {
        return res.status(404).json({ message: "Route not found" });
      }
      const today = companyToday(await storage.getCompanyById(companyId));
      const rows = await storage.getUpcomingRouteSkips(companyId, today, routeIdParam ? [routeIdParam] : undefined);
      res.json(rows.map((r) => toRouteSkipDto(r, today)));
    } catch (error) {
      console.error("Error listing route skips", pgError(error)?.code);
      res.status(500).json({ message: "Failed to load the no-bus dates" });
    }
  });

  app.delete('/api/route-skips/:id', isAuthenticated, async (req: any, res) => {
    try {
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }
      const skip = await storage.getRouteSkipById(req.params.id);
      if (!skip || !user.companyId || skip.companyId !== user.companyId) {
        return res.status(404).json({ message: "Not found" });
      }
      const companyId = user.companyId;
      const today = companyToday(await storage.getCompanyById(companyId));
      if (skip.endDate < today) {
        return res.status(409).json({ message: "This no-bus period is already over." });
      }
      const route = await storage.getRouteById(skip.routeId);
      // Q375a: a skip that has already started is back on only from today.
      const backOnFrom = skip.startDate > today ? skip.startDate : today;
      const text = routeSkipCancelNoticeText(route?.name ?? 'Your route', backOnFrom, skip.endDate);
      const result = await storage.cancelRouteSkipWithNotice(skip.id, companyId, {
        type: 'route_change', title: text.title, message: text.body, routeId: skip.routeId, busId: null, createdById: user.id, companyId, isGlobal: false,
      });
      if (!result.deleted) {
        return res.status(404).json({ message: "Not found" });
      }

      try {
        const recipientIds = await storage.getAlertRecipients(companyId, skip.routeId);
        if (recipientIds.length > 0) {
          const payload = routeSkipCancelPayload(text.title, text.body);
          await pushToRecipients('route_skip_cancel', companyId, recipientIds.map((id) => ({ userId: id, payload })));
        }
      } catch (pushError) {
        console.error("Error sending route skip cancel push", pgError(pushError)?.code);
      }

      res.json({ cancelled: true });
    } catch (error) {
      console.error("Error cancelling route skip", pgError(error)?.code);
      res.status(500).json({ message: "Failed to cancel the no-bus dates" });
    }
  });

  // Parent: current + upcoming skips on the routes of the caller's linked
  // children (links only), one query per company (normally one).
  app.get('/api/parent/route-skips', isAuthenticated, async (req: any, res) => {
    try {
      const user = await getCaller(req);
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      const children = await getParentChildren(user);
      const byCompany = new Map<string, Map<string, string[]>>();
      for (const child of children) {
        if (!child.companyId || !child.routeId) continue;
        let routesOf = byCompany.get(child.companyId);
        if (!routesOf) {
          routesOf = new Map();
          byCompany.set(child.companyId, routesOf);
        }
        const names = routesOf.get(child.routeId) ?? [];
        if (!names.includes(child.firstName)) names.push(child.firstName);
        routesOf.set(child.routeId, names);
      }
      const out: Array<RouteSkipDto & { childFirstNames: string[] }> = [];
      for (const [companyId, routesOf] of Array.from(byCompany.entries())) {
        const today = companyToday(await storage.getCompanyById(companyId));
        const rows = await storage.getUpcomingRouteSkips(companyId, today, Array.from(routesOf.keys()));
        for (const r of rows) {
          out.push({ ...toRouteSkipDto(r, today), childFirstNames: routesOf.get(r.routeId) ?? [] });
        }
      }
      out.sort((a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0));
      res.json(out);
    } catch (error) {
      console.error("Error listing parent route skips", pgError(error)?.code);
      res.status(500).json({ message: "Failed to load the no-bus dates" });
    }
  });

  // Driver: current + upcoming skips on the caller's routes (routes.driverId)
  // plus the shift route. Information only.
  app.get('/api/driver/route-skips', isAuthenticated, async (req: any, res) => {
    try {
      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      // Q375a: a master admin drives no route: always an empty list.
      if (isMasterAdminUser(user)) return res.json([]);
      const companyId = user.companyId;
      if (!companyId) return res.json([]);
      const [own, shift] = await Promise.all([
        storage.getRoutesByDriverId(user.id),
        shiftRouteIfInTenant(user),
      ]);
      const routeIds = new Set<string>();
      for (const r of own) if (r.companyId === companyId) routeIds.add(r.id);
      if (shift && shift.companyId === companyId) routeIds.add(shift.id);
      const today = companyToday(await storage.getCompanyById(companyId));
      const rows = await storage.getUpcomingRouteSkips(companyId, today, Array.from(routeIds));
      res.json(rows.map((r) => toRouteSkipDto(r, today)));
    } catch (error) {
      console.error("Error listing driver route skips", pgError(error)?.code);
      res.status(500).json({ message: "Failed to load the no-bus dates" });
    }
  });

  // Route stops
  app.post('/api/routes/:routeId/stops', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);

      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized" });
      }

      const { routeId } = req.params;

      // Verify the parent route belongs to caller's company before adding a stop.
      const route = await storage.getRouteById(routeId);
      if (!route) {
        return res.status(404).json({ message: "Route not found" });
      }
      if (isOutsideCallerTenant(user, route.companyId)) {
        return res.status(404).json({ message: "Route not found" });
      }
      // Q172: an archived route is read-only (after the tenant 404).
      if (route.isActive === false) {
        return res.status(409).json({ message: ROUTE_ARCHIVED_MESSAGE });
      }

      const validatedData = insertRouteStopSchema.parse({ ...req.body, routeId });
      if (hasId(validatedData.schoolId) && !(await isSchoolInCompany(validatedData.schoolId, route.companyId))) {
        return res.status(404).json({ message: "School not found" });
      }
      const stop = await storage.createRouteStop(validatedData);
      res.json(stop);
    } catch (error) {
      // Q515: a body the schema refuses is the caller's mistake.
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid stop data", details: safeIssues(error.issues) });
      }
      console.error("Error creating route stop:", errorCode(error));
      res.status(500).json({ message: "Failed to create route stop" });
    }
  });

  // Schools
  app.get('/api/schools', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }
      // Q503: a parent gets [] before any school is read, like GET /api/buses
      // (Q390) and GET /api/routes (Q470). No parent screen reads this list.
      if (user.role === 'parent') {
        return res.json([]);
      }
      const scope = companyScope(user);
      if (scope === null) return res.json([]);
      const schools = await storage.getAllSchools(scope);
      res.json(schools);
    } catch (error) {
      console.error("Error fetching schools:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch schools" });
    }
  });

  app.post('/api/schools', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);

      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      if (hasNoCompany(user)) {
        return res.status(400).json({ message: NO_COMPANY_MESSAGE });
      }

      const validatedData = insertSchoolSchema.parse(req.body);
      // Force tenant scope from session; never trust client-supplied companyId.
      validatedData.companyId = user.companyId ?? null;
      const school = await storage.createSchool(validatedData);
      res.json(school);
    } catch (error) {
      // Q515: a body the schema refuses is the caller's mistake.
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid school data", details: safeIssues(error.issues) });
      }
      console.error("Error creating school:", errorCode(error));
      res.status(500).json({ message: "Failed to create school" });
    }
  });

  // Update school
  app.patch('/api/schools/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      const { id } = req.params;
      const existing = await storage.getSchoolById(id);
      if (!existing) {
        return res.status(404).json({ message: "School not found" });
      }
      if (isOutsideCallerTenant(user, existing.companyId)) {
        return res.status(404).json({ message: "School not found" });
      }
      // Q83: never write the raw body. companyId can't be changed here (the
      // school stays in its company); id and createdAt are already omitted by
      // insertSchoolSchema, and zod drops unknown keys.
      const validatedData = insertSchoolSchema.omit({ companyId: true }).partial().parse(req.body);
      if (Object.keys(validatedData).length === 0) {
        return res.status(400).json({ message: "Invalid school data" });
      }
      const updated = await storage.updateSchool(id, validatedData);
      if (!updated) {
        return res.status(404).json({ message: "School not found" });
      }
      res.json(updated);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid school data", details: safeIssues(error.issues) });
      }
      console.error("Error updating school:", errorCode(error));
      res.status(500).json({ message: "Failed to update school" });
    }
  });

  // Delete school
  app.delete('/api/schools/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      const { id } = req.params;
      const school = await storage.getSchoolById(id);
      if (!school) {
        return res.status(404).json({ message: "School not found" });
      }
      if (isOutsideCallerTenant(user, school.companyId)) {
        return res.status(404).json({ message: "School not found" });
      }
      await storage.deleteSchool(id);
      res.json({ message: "School deleted successfully" });
    } catch (error) {
      console.error("Error deleting school:", errorCode(error));
      res.status(500).json({ message: "Failed to delete school" });
    }
  });

  // Attendance
  app.get('/api/attendance', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }
      // Q432: the school's attendance list (parent absence notes included) is
      // for admins only (admin, driver_admin, master); parents and drivers 403.
      if (!isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      // Tenant scope: non-master-admins only see their own company's rows.
      // (Previously this endpoint was completely unscoped — any logged-in
      // user read every tenant's attendance.)
      const scope = companyScope(user);
      if (scope === null) return res.json([]);

      // Timezone for day-boundary: use the caller's company zone, default
      // UTC for master-admin requests without an explicit impersonation.
      const company = user.companyId ? await storage.getCompanyById(user.companyId) : null;
      const tz = companyZone(company?.timezone);

      // Client sends ?date=YYYY-MM-DD interpreted in the company's timezone.
      // If omitted, use today's calendar date in that zone.
      const { date } = req.query;
      const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
      let dateString: string;
      if (typeof date === 'string' && date.length > 0) {
        if (!dateRegex.test(date)) {
          return res.status(400).json({ message: "date must be in YYYY-MM-DD format" });
        }
        dateString = date;
      } else {
        // Intl 'en-CA' locale formats as YYYY-MM-DD; timeZone option anchors
        // the day boundary to the company's zone.
        dateString = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
      }

      const attendance = await storage.getAttendanceByDate(dateString, scope, tz);
      res.json(attendance);
    } catch (error) {
      console.error("Error fetching attendance:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch attendance" });
    }
  });

  // Buses
  app.get('/api/buses', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      // Q390: an allow-list. A driver gets its own bus; an admin role or a
      // master (impersonating or not) gets the company list; anyone else
      // (parent, no role) gets [] (parents use /api/parent/children-buses).
      let buses;
      if (user.role === 'driver') {
        const bus = await storage.getBusByDriverId(userId, ownBusScope(user));
        buses = bus ? [bus] : [];
      } else if (isAdminRole(user.role) || isMasterAdminUser(user)) {
        const scope = companyScope(user);
        if (scope === null) return res.json([]);
        buses = await storage.getAllBuses(scope);
      } else {
        return res.json([]);
      }

      res.json(buses);
    } catch (error) {
      console.error("Error fetching buses:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch buses" });
    }
  });

  app.post('/api/buses', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        console.error('No user ID found in request');
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user) {
        console.error('User not found:', userId);
        return res.status(401).json({ message: "User not found" });
      }
      
      if (!isAdminRole(user.role)) {
        console.error('User is not admin:', user.role);
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }
      if (hasNoCompany(user)) {
        return res.status(400).json({ message: NO_COMPANY_MESSAGE });
      }

      console.log('=== BUS CREATION REQUEST ===');
      console.log('User:', userId, 'Role:', user.role);
      
      // Validate required fields
      if (!req.body.busNumber) {
        console.error('Missing bus number in request');
        return res.status(400).json({ message: "Bus number is required" });
      }
      
      // Validate with Zod schema
      let validatedData;
      try {
        // A new bus never takes a route from the body; it gets one at driver check-in.
        validatedData = insertBusSchema.omit({ currentRouteId: true }).parse(req.body);
        // Force tenant scope from session; never trust client-supplied companyId.
        validatedData.companyId = user.companyId ?? null;
      } catch (zodError: any) {
        console.error('Validation error:', (zodError?.errors ?? []).map((i: { path: (string | number)[]; code: string }) => `${i.path.join('.')}:${i.code}`));
        // Q263: never the request body or Zod's own messages (the admin toast
        // shows the whole reply): the path and a fixed text per issue only.
        return res.status(400).json({
          message: "Invalid bus data",
          details: zodError instanceof z.ZodError ? safeIssues(zodError.issues) : [],
        });
      }

      // A new bus must never point at another school's driver (Q78 SC-3).
      // Company check first, so the duplicate 400 can't reveal another school's bus number.
      if (hasId(validatedData.driverId)) {
        if (!(await isDriverInCompany(validatedData.driverId, validatedData.companyId))) {
          return res.status(404).json({ message: "Driver not found" });
        }
        const driverExistingBus = await storage.getBusByDriverId(validatedData.driverId);
        if (driverExistingBus) {
          return res.status(400).json(driverOnBusReply(user, driverExistingBus));
        }
      }
      
      // Create the bus with comprehensive error handling
      let createdBus;
      try {
        console.log('Calling storage.createBus');
        createdBus = await storage.createBus(validatedData);
        console.log('=== BUS CREATION SUCCESS ===');
        console.log('Created bus:', createdBus.id);
        
        // Immediately verify the bus exists in database
        const verifyBus = await storage.getBusByNumber(validatedData.busNumber, validatedData.companyId ?? null);
        if (!verifyBus) {
          console.error('CRITICAL: Bus not found in database immediately after creation');
          throw new Error('Database verification failed - bus not found after creation');
        }
        console.log('Database verification SUCCESS - bus found:', verifyBus.id);
        
      } catch (createError: any) {
        console.error('=== BUS CREATION FAILED ===');
        console.error('Creation error:', errorCode(createError));
        
        if (createError.message.includes('already exists')) {
          return res.status(409).json({ 
            message: "Bus number already exists",
            busNumber: validatedData.busNumber 
          });
        }
        
        return res.status(500).json({ message: "Failed to create bus" });
      }
      
      // Final verification - fetch buses to confirm addition (scoped).
      try {
        const allBuses = await storage.getAllBuses(user.companyId ?? undefined);
        const busExists = allBuses.find(b => b.id === createdBus.id);
        if (!busExists) {
          console.error('CRITICAL: Bus not found in database after creation!');
          return res.status(500).json({ 
            message: "Bus creation verification failed - bus not found after insert" 
          });
        }
        console.log('Bus verified in database. Total buses:', allBuses.length);
      } catch (verifyError: any) {
        console.error('Bus verification failed:', errorCode(verifyError));
      }
      
      res.status(201).json(createdBus);
      
    } catch (error: any) {
      console.error("=== CRITICAL ERROR IN BUS CREATION ===");
      console.error("Error:", errorCode(error));
      
      res.status(500).json({ message: "Failed to create bus" });
    }
  });

  // Driver activates their route (updates bus to on_route status)
  app.post('/api/driver/activate-route', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;

      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - driver access required" });
      }

      // Q125: only an on-duty driver may flip the bus to on_route (a broadcast).
      if (!user.isOnDuty) {
        return res.status(403).json({ message: "Not on duty" });
      }

      // Find the bus assigned to this driver
      const driverBus = await storage.getBusByDriverId(userId, ownBusScope(user));
      if (!driverBus) {
        return res.status(404).json({ message: "No bus assigned to driver" });
      }

      // Q152a: link the bus to the shift route so the parent card finds it.
      // Fail closed: a missing or foreign shift route (or a foreign bus) writes null.
      // Q155: the route and the bus must also share a (non-null) company, which
      // covers an unscoped master, for whom isOutsideCallerTenant is always false.
      const shiftRoute = await shiftRouteIfInTenant(user);
      // Q170: a shift can't start on an archived route.
      if (shiftRoute && shiftRoute.isActive === false) {
        return res.status(404).json({ message: "Route not found" });
      }
      const busOk = !isOutsideCallerTenant(user, driverBus.companyId);
      const link =
        shiftRoute && busOk && driverBus.companyId && shiftRoute.companyId === driverBus.companyId
          ? { routeId: shiftRoute.id, companyId: driverBus.companyId }
          : null;

      // Q155: one bus per route. Clear this route off the company's other buses
      // first; if that throws, activate fails (500) rather than writing a duplicate.
      if (link) {
        await storage.clearRouteFromOtherBuses(link.routeId, driverBus.id, link.companyId);
      }

      // Update bus status to on_route
      const updatedBus = await storage.updateBus(driverBus.id, {
        status: 'on_route',
        lastUpdated: new Date(),
        currentRouteId: link ? link.routeId : null,
      });

      if (!updatedBus) {
        return res.status(500).json({ message: "Failed to activate route" });
      }

      console.log(`Driver ${userId} activated route for bus ${driverBus.busNumber}`);
      
      res.json({
        message: "Route activated successfully",
        busId: driverBus.id,
        busNumber: driverBus.busNumber,
        driverId: userId,
        activatedAt: new Date().toISOString(),
        status: 'on_route'
      });
      
    } catch (error) {
      console.error("Error activating route:", errorCode(error));
      res.status(500).json({ message: "Failed to activate route" });
    }
  });

  // Driver deactivates their route (updates bus to idle status)
  // Q125: deliberately NOT gated on isOnDuty. Idle is the safe direction, so a
  // driver can always stop a stale on_route broadcast, and the dashboard calls
  // this right AFTER toggling duty off (a gate would break going off duty).
  app.post('/api/driver/deactivate-route', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;

      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - driver access required" });
      }

      // Find the bus assigned to this driver
      const driverBus = await storage.getBusByDriverId(userId, ownBusScope(user));
      if (!driverBus) {
        return res.status(404).json({ message: "No bus assigned to driver" });
      }

      // Update bus status to idle (Q152a: and drop the route link)
      const updatedBus = await storage.updateBus(driverBus.id, {
        status: 'idle',
        lastUpdated: new Date(),
        currentRouteId: null,
      });

      if (!updatedBus) {
        return res.status(500).json({ message: "Failed to deactivate route" });
      }

      console.log(`Driver ${userId} deactivated route for bus ${driverBus.busNumber}`);
      
      res.json({
        message: "Route deactivated successfully",
        busId: driverBus.id,
        busNumber: driverBus.busNumber,
        driverId: userId,
        deactivatedAt: new Date().toISOString(),
        status: 'idle'
      });
      
    } catch (error) {
      console.error("Error deactivating route:", errorCode(error));
      res.status(500).json({ message: "Failed to deactivate route" });
    }
  });

  // Q149: whether the admin GPS simulator is switched on here (staging only).
  // Admin-only; a boolean, no tenant data.
  app.get('/api/gps-simulator', isAuthenticated, async (req: any, res) => {
    try {
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }
      res.json({ enabled: gpsSimulatorEnabled() });
    } catch (error) {
      console.error("Error reading GPS simulator flag:", errorCode(error));
      res.status(500).json({ message: "Failed to read GPS simulator flag" });
    }
  });

  // Bus location updates (for GPS simulation)
  app.put('/api/buses/:busId/location', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      // Q149: off unless GPS_SIMULATOR_ENABLED=true (staging). First, before any
      // DB read; "Not found" (not "Bus not found") so the route looks absent.
      if (!gpsSimulatorEnabled()) {
        return res.status(404).json({ message: "Not found" });
      }
      
      const user = await getCaller(req);
      
      // Q145: admin GPS simulator only (admin, driver_admin, master; same gate
      // as PATCH/DELETE buses). Drivers report location through the guarded
      // POST /api/driver/update-location (on duty, own bus).
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const { busId } = req.params;

      const locationSchema = z.object({
        latitude: z.coerce.number().min(-90).max(90),
        longitude: z.coerce.number().min(-180).max(180),
        speed: z.coerce.number().min(0).max(999).optional(), // Q133: numeric(5,2) ceiling
      });
      const parsed = locationSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid location data", details: safeIssues(parsed.error.issues) });
      }

      const existingBus = await storage.getBusById(busId);
      if (!existingBus) {
        return res.status(404).json({ message: "Bus not found" });
      }
      if (isOutsideCallerTenant(user, existingBus.companyId)) {
        return res.status(404).json({ message: "Bus not found" });
      }

      const bus = await storage.updateBusLocation(
        busId,
        String(parsed.data.latitude),
        String(parsed.data.longitude),
        parsed.data.speed !== undefined ? String(parsed.data.speed) : undefined,
      );
      res.json(bus);
    } catch (error) {
      console.error("Error updating bus location:", errorCode(error));
      res.status(500).json({ message: "Failed to update bus location" });
    }
  });

  // Vehicle issues
  app.post('/api/vehicle-issues', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized" });
      }

      // A master reports issues only while impersonating a school (Q77, Q-3).
      if (isUnscopedMaster(user)) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      if (hasNoCompany(user)) {
        return res.status(400).json({ message: NO_COMPANY_MESSAGE });
      }

      const validatedData = insertVehicleIssueSchema.parse({ ...req.body, driverId: userId });
      if (!hasId(validatedData.busId)) {
        return res.status(400).json({ message: "busId is required" });
      }
      // Tenant check on body FK before any write (CLAUDE.md cross-tenant IDs; Q77)
      const bus = await storage.getBusById(validatedData.busId);
      if (!bus || isOutsideCallerTenant(user, bus.companyId)) {
        return res.status(404).json({ message: "Bus not found" });
      }
      // Force tenant scope from session; never trust client-supplied companyId.
      validatedData.companyId = user.companyId ?? null;
      // A new issue is never saved as already resolved.
      validatedData.isResolved = false;
      const issue = await storage.createVehicleIssue(validatedData);
      res.json(issue);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid vehicle issue", details: safeIssues(error.issues) });
      }
      console.error("Error creating vehicle issue:", errorCode(error));
      res.status(500).json({ message: "Failed to create vehicle issue" });
    }
  });

  // Driver tasks
  app.get('/api/driver-tasks', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      let tasks;
      if (wantsDriverView(user, req.query)) {
        if (!user.companyId) return res.json([]);
        tasks = await storage.getTasksByDriverId(userId, user.companyId);
      } else if (isAdminRole(user.role)) {
        const scope = companyScope(user);
        if (scope === null) return res.json([]);
        tasks = await storage.getAllActiveTasks(scope);
      } else {
        return res.status(403).json({ message: "Unauthorized" });
      }

      res.json(tasks);
    } catch (error) {
      console.error("Error fetching driver tasks:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch driver tasks" });
    }
  });

  app.post('/api/driver-tasks', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized" });
      }

      if (hasNoCompany(user)) {
        return res.status(400).json({ message: NO_COMPANY_MESSAGE });
      }

      const body = { ...req.body, assignedById: userId };
      // Convert dueDate string to Date object if present
      if (body.dueDate && typeof body.dueDate === 'string') {
        body.dueDate = new Date(body.dueDate);
      }
      const validatedData = insertDriverTaskSchema.parse(body);
      // Force tenant scope from session; never trust client-supplied companyId.
      validatedData.companyId = user.companyId ?? null;
      // A new task is never saved as already completed.
      validatedData.isCompleted = false;
      // Tenant check on body FK before any write (Q78 SC-1).
      if (!(await isDriverInCompany(validatedData.assignedToId, validatedData.companyId))) {
        return res.status(404).json({ message: "Driver not found" });
      }
      const task = await storage.createDriverTask(validatedData);
      res.json(task);
    } catch (error) {
      if (error instanceof z.ZodError) {
        // Log only the issue paths, never the submitted values
        console.error("Invalid driver task, fields:", error.errors.map(e => e.path.join('.')));
        return res.status(400).json({ message: "Invalid driver task", details: safeIssues(error.issues) });
      }
      console.error("Error creating driver task:", errorCode(error));
      res.status(500).json({ message: "Failed to create driver task" });
    }
  });

  app.put('/api/driver-tasks/:taskId/complete', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !(isDriverRole(user.role) || isAdminRole(user.role))) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      // Masters act on tasks only while impersonating a school (Q78, DeShaun).
      if (isUnscopedMaster(user)) {
        return res.status(403).json({ message: "Unauthorized" });
      }

      // The live "Complete" button sends {}: a missing isCompleted means true.
      const raw = req.body?.isCompleted;
      if (raw !== undefined && typeof raw !== 'boolean') {
        return res.status(400).json({ message: "isCompleted must be true or false" });
      }
      const isCompleted: boolean = raw ?? true;

      // Tenant + owner check before the write (Q78 SC-2)
      const task = await storage.getDriverTaskById(req.params.taskId);
      const isAssignee = !!task && task.assignedToId === user.id;
      const isSchoolAdmin = !!task && isAdminRole(user.role) && !isOutsideCallerTenant(user, task.companyId);
      if (!task || (!isAssignee && !isSchoolAdmin)) {
        return res.status(404).json({ message: "Task not found" });
      }

      const updated = await storage.updateTaskCompletion(task.id, isCompleted);
      res.json(updated);
    } catch (error) {
      console.error("Error updating task completion:", errorCode(error));
      res.status(500).json({ message: "Failed to update task completion" });
    }
  });

  // Report student absence
  app.post('/api/students/:studentId/absence', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized" });
      }

      const { studentId } = req.params;

      // Verify parent owns this student (Q173-1: and in the parent's company)
      const myChildren = await getParentChildren(user);
      const student = myChildren.find(s => s.id === studentId);

      if (!student) {
        return res.status(404).json({ message: "Student not found" });
      }

      const { date, notes } = req.body;
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ message: "Invalid date" });
      }
      const [y, m, d] = date.split('-').map(Number);
      const parsed = new Date(Date.UTC(y, m - 1, d));
      if (parsed.getUTCFullYear() !== y || parsed.getUTCMonth() !== m - 1 || parsed.getUTCDate() !== d) {
        return res.status(400).json({ message: "Invalid date" });
      }

      if (!student.routeId) {
        return res.status(400).json({ message: "This student isn't on a route yet" });
      }

      // The reported day is a calendar day in the student's company zone.
      const tz = companyZone(student.companyId ? (await storage.getCompanyById(student.companyId))?.timezone : null);
      const attendance = await storage.createParentAbsence({
        studentId,
        routeId: student.routeId,
        companyId: student.companyId ?? null,
        dateString: date,
        timezone: tz,
        notes: notes || "Parent reported absence",
      });
      res.json(attendance);
    } catch (error) {
      console.error("Error reporting absence", pgError(error)?.code);
      res.status(500).json({ message: "Failed to report absence" });
    }
  });

  // Driver profile update route
  app.put('/api/driver/profile', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - drivers only" });
      }

      const validatedData = updateDriverProfileSchema.parse(req.body);
      if (hasInvalidDriverDate(validatedData)) {
        return res.status(400).json({ message: INVALID_DATE_MESSAGE });
      }

      // The schema turns email "" into null. Never clear an existing email (it
      // would lock the driver out); a null for a driver without one is a no-op.
      // Read the caller's own DB row, not the getCaller overlay.
      if ('email' in validatedData && validatedData.email === null) {
        const current = await storage.getUser(userId);
        if (current?.email) {
          return res.status(400).json({ message: "A driver's email can't be removed" });
        }
        delete (validatedData as { email?: unknown }).email;
      }
      
      // Convert date strings to Date objects if they exist
      const processedData = {
        ...validatedData,
        licenseExpiryDate: validatedData.licenseExpiryDate ? new Date(validatedData.licenseExpiryDate) : undefined,
        dateOfBirth: validatedData.dateOfBirth ? new Date(validatedData.dateOfBirth) : undefined,
        hireDate: validatedData.hireDate ? new Date(validatedData.hireDate) : undefined,
      };

      const updatedUser = await storage.updateDriverProfile(userId, processedData);
      res.json(updatedUser);
    } catch (error) {
      // Q502: a body that fails updateDriverProfileSchema is the caller's
      // mistake: 400 with the safe issues, as the other handlers here do.
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid profile data", details: safeIssues(error.issues) });
      }
      console.error("Error updating driver profile:", errorCode(error));
      res.status(500).json({ message: "Failed to update driver profile" });
    }
  });

  // Driver duty status toggle
  app.patch('/api/driver/duty-status', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - drivers only" });
      }

      const { isOnDuty } = req.body;
      const desired = Boolean(isOnDuty);
      type ShiftSummary = {
        shiftStartTime: string;
        shiftEndTime: string;
        durationMinutes: number;
        schoolsVisited: number;
        studentsPresent: number;
        studentsAbsent: number;
        studentsDroppedOff: number;
      };
      let shiftSummary: ShiftSummary | undefined;

      // Idempotency guard: if the driver is already in the requested state,
      // return without mutating. Protects against double-tap clicks that would
      // otherwise overwrite dutyStartTime (on→on) or fire the off-transition
      // cleanup + shift-report creation twice (off→off races).
      if (user.isOnDuty === desired) {
        // Trimmed response: never return the full user row.
        // Q395a: unchanged tells the app nothing was done (no shift summary).
        return res.json({ id: user.id, isOnDuty: user.isOnDuty, dutyStartTime: user.dutyStartTime, unchanged: true });
      }

      // Q393a I3: going off duty with an open trip of today needs its child
      // check first. Nothing is written.
      const goingOff = !desired && !!user.isOnDuty;
      if (goingOff && !isMasterAdminUser(user)) {
        const gate = await tripHomebaseGate(user);
        if (gate === 'error') return res.status(500).json({ message: TRIP_CHECK_FAILED });
        if (gate === 'blocked') {
          return res.status(409).json({ code: 'CHILD_CHECK_REQUIRED', message: 'Check the bus for children first' });
        }
      }

      // If driver is going off duty, create shift report
      if (!isOnDuty && user.isOnDuty && user.dutyStartTime) {
        // Hoisted out of the shift-report try below so the journey-completion
        // block can reach them. Previously these were const-scoped to the
        // first try, making the journey block's `if (assignedBus)` dead at
        // runtime — so arrive_homebase events have never been recorded on
        // off-duty transitions.
        let assignedBus: Awaited<ReturnType<typeof storage.getBusByDriverId>>;
        let tz = 'UTC';
        // Q363: the Shift Complete numbers, from the same rows as the shift
        // report. Set only once the report is saved.
        let summary: ShiftSummary | undefined;
        // Q369: a master admin (impersonating or not) is not a driver of the
        // school: no shift report and no journey completion are written for
        // them. The duty flag itself still changes below.
        const masterCaller = isMasterAdminUser(user);
        if (!masterCaller) {

          try {
            const shiftEndTime = new Date();
            const shiftStartTime = user.dutyStartTime;
            const totalDurationMinutes = Math.floor((shiftEndTime.getTime() - shiftStartTime.getTime()) / (1000 * 60));

            assignedBus = await storage.getBusByDriverId(userId, ownBusScope(user));
            const assignedRoute = user.assignedRouteId ? await storage.getRouteById(user.assignedRouteId) : null;
            // A route from another tenant (or with no company) never names this report.
            const routeOk = !!assignedRoute && !isOutsideCallerTenant(user, assignedRoute.companyId);

            // Count today's school visits and student attendance, scoped to the
            // tenant's calendar day (server-local UTC would split a late EST
            // shift across two report rows).
            const company = user.companyId ? await storage.getCompanyById(user.companyId) : null;
            tz = companyZone(company?.timezone);
            // Q363: only this school's rows count (a row of another company, or
            // with no company, never does).
            // Q397: both runs (AM and PM) are summed on purpose: each is a ride,
            // so a child on both runs counts twice and a school visited on both
            // counts twice.
            const schoolVisits = (await storage.getTodaysSchoolVisits(userId, tz))
              .filter(v => !isOutsideCallerTenant(user, v.companyId));
            const studentAttendance = (user.assignedRouteId ? await storage.getTodaysStudentAttendance(userId, user.assignedRouteId, tz) : [])
              .filter(a => !isOutsideCallerTenant(user, a.companyId));
            const issuesReported = user.companyId
              ? await storage.countTodaysVehicleIssuesForDriver(userId, user.companyId, tz)
              : 0;

            const shiftReport = {
              companyId: user.companyId ?? null,
              driverId: userId,
              driverName: `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'Unknown Driver',
              busId: assignedBus?.id || null,
              busNumber: assignedBus?.busNumber || null,
              routeId: routeOk ? user.assignedRouteId : null,
              routeName: routeOk && assignedRoute ? assignedRoute.name : null,
              shiftStartTime,
              shiftEndTime,
              totalDurationMinutes,
              startingFuelLevel: user.lastCheckInFuelLevel || null,
              endingFuelLevel: assignedBus?.fuelLevel || null,
              startingMileage: assignedBus?.mileage || null,
              endingMileage: assignedBus?.mileage || null,
              milesDriven: 0, // Could be calculated if we track mileage changes
              schoolsVisited: schoolVisits.length,
              studentsPickedUp: studentAttendance.filter(a => a.status === 'present').length,
              studentsDroppedOff: studentAttendance.filter(a => a.status === 'present' && a.droppedOffAt != null).length,
              issuesReported,
              interiorCleanStart: user.lastCheckInInteriorClean,
              exteriorCleanStart: user.lastCheckInExteriorClean,
              notes: `Shift completed. Bus status: ${assignedBus?.status || 'unknown'}`,
            };

            await storage.createDriverShiftReport(shiftReport);
            console.log(`Created shift report for driver ${userId}, duration: ${totalDurationMinutes} minutes`);
            // Counts and times only, never names. A dropped-off child stays
            // present, so they're counted in studentsPresent too.
            summary = {
              shiftStartTime: shiftStartTime.toISOString(),
              shiftEndTime: shiftEndTime.toISOString(),
              durationMinutes: totalDurationMinutes,
              schoolsVisited: shiftReport.schoolsVisited,
              studentsPresent: shiftReport.studentsPickedUp,
              studentsAbsent: studentAttendance.filter(a => a.status === 'absent').length,
              studentsDroppedOff: shiftReport.studentsDroppedOff,
            };
          } catch (reportError) {
            console.error("Error creating shift report:", errorCode(reportError));
            // Continue with duty status update even if report creation fails
          }

          // Complete bus journey tracking (driver returning to homebase)
          try {
            if (assignedBus) {
              const todayJourney = await storage.getTodayBusJourney(assignedBus.id, tz);
              if (todayJourney) {
                await storage.updateJourneyEvent(todayJourney.id, 'arrive_homebase');
                console.log(`Completed journey for bus ${assignedBus.busNumber}`);
              }
            }
          } catch (journeyError) {
            console.error("Error completing journey:", errorCode(journeyError));
          }
        }

        // Reset everything when driver logs off
        try {
          // Get current bus assignment
          const currentBus = await storage.getBusByDriverId(userId, ownBusScope(user));
          
          // Unassign driver from bus
          if (currentBus) {
            await storage.unassignDriverFromBus(userId);
            console.log(`Unassigned driver ${userId} from bus ${currentBus.busNumber}`);
          }

          // Q91: clocking off does NOT unassign routes. routes.driverId is a
          // standing assignment (a driver may hold more than one route) that
          // only an admin or another check-in changes, so the driver keeps their
          // parent contacts while off duty. The current shift route
          // (assignedRouteId) is still cleared below, so off-duty drivers can't
          // mark attendance or complete stops.

          // Clear all check-in data
          const resetData = {
            assignedRouteId: null,
            lastCheckInFuelLevel: null,
            lastCheckInInteriorClean: null,
            lastCheckInExteriorClean: null,
            lastCheckInTime: null,
          };
          await storage.updateDriverProfile(userId, resetData);
          console.log(`Reset check-in data for driver ${userId}`);

        } catch (resetError) {
          console.error("Error resetting driver data on log-off:", errorCode(resetError));
          // Continue with duty status update even if reset fails
        }
        shiftSummary = summary;
      }

      const updatedData = {
        isOnDuty: Boolean(isOnDuty),
        dutyStartTime: isOnDuty ? new Date() : null,
      };

      const updatedUser = await storage.updateDriverProfile(userId, updatedData);
      if (!updatedUser) {
        return res.status(404).json({ message: "Driver not found" });
      }
      // Q393a: going off duty is also arriving at homebase: close the checked
      // trip (the journey is stamped directly above, not through the endpoint).
      // Q393l: only after the duty update returned a row.
      if (goingOff && !isMasterAdminUser(user)) {
        await closeOpenTripAtHomebase(user);
      }
      // Trimmed response: never return the full user row. Q363: going off
      // duty adds shiftSummary (when the shift report was saved).
      res.json({
        id: updatedUser.id,
        isOnDuty: updatedUser.isOnDuty,
        dutyStartTime: updatedUser.dutyStartTime,
        ...(shiftSummary ? { shiftSummary } : {}),
      });
    } catch (error) {
      console.error("Error updating driver duty status:", errorCode(error));
      res.status(500).json({ message: "Failed to update duty status" });
    }
  });

  // Driver check-in endpoint
  // Q121: deliberately NOT gated on isOnDuty. Checking in is part of GOING on
  // duty (it precedes the duty toggle and sets isOnDuty itself), so a duty gate
  // here would be circular.
  app.post('/api/driver-check-in', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - drivers only" });
      }

      const { driverId, fuelLevel, interiorClean, exteriorClean, routeId, busId } = req.body;
      
      // Validate that driverId is provided
      if (!driverId) {
        return res.status(400).json({ message: "Driver selection is required" });
      }
      if (!routeId || !busId) {
        return res.status(400).json({ message: "Route and bus selection are required" });
      }

      // Load the driver, route and bus. Each must exist and (for non-master
      // callers) belong to the caller's company. A foreign id gets the same
      // 404 as a missing one.
      const [selectedDriver, checkInRoute, checkInBus] = await Promise.all([
        storage.getUser(driverId),
        storage.getRouteById(routeId),
        storage.getBusById(busId),
      ]);
      // Q170: an archived route counts as not found.
      if (!selectedDriver || !checkInRoute || !checkInBus || checkInRoute.isActive === false) {
        return res.status(404).json({ message: "Not found" });
      }
      if (!isUnscopedMaster(user) && (
        !user.companyId ||
        selectedDriver.companyId !== user.companyId ||
        checkInRoute.companyId !== user.companyId ||
        checkInBus.companyId !== user.companyId
      )) {
        return res.status(404).json({ message: "Not found" });
      }
      // Every caller, master included: driver, route and bus share one company
      if (
        !selectedDriver.companyId ||
        selectedDriver.companyId !== checkInRoute.companyId ||
        checkInRoute.companyId !== checkInBus.companyId
      ) {
        return res.status(404).json({ message: "Not found" });
      }

      // Verify the selected profile is a driver
      if (selectedDriver.role !== 'driver' && selectedDriver.role !== 'driver_admin') {
        return res.status(400).json({ message: "Invalid driver selection" });
      }

      // A driver checks in only themselves. A driver_admin may check in any
      // driver of their own company. A master admin (who passes isDriverRole)
      // may check in any driver, but only with a same-company route and bus
      // (enforced above for every caller).
      const isSelf = selectedDriver.id === user.id;
      const isSameCompanyDriverAdmin = user.role === 'driver_admin' && selectedDriver.companyId === user.companyId;
      if (!isSelf && !isSameCompanyDriverAdmin && !isMasterAdminUser(user)) {
        return res.status(403).json({ message: "You can only check yourself in" });
      }

      // Q373: the route already belongs to another driver. Ask before taking
      // it over; nothing is written until the caller resends with
      // takeOver: true. Only the current driver's first name is sent, and
      // only when that driver is in the route's company.
      if (checkInRoute.driverId && checkInRoute.driverId !== selectedDriver.id && req.body?.takeOver !== true) {
        const currentDriver = await storage.getUser(checkInRoute.driverId);
        const sameCompany = !!currentDriver && currentDriver.companyId === checkInRoute.companyId;
        const currentDriverFirstName = sameCompany && currentDriver.firstName ? currentDriver.firstName : null;
        const who = currentDriverFirstName ?? 'another driver';
        return res.status(409).json({
          code: 'ROUTE_HAS_DRIVER',
          message: `This route belongs to ${who}. Take it over?`,
          currentDriverFirstName,
        });
      }

      // Q378: the route, the bus (driver, route link, on_route) and the
      // driver's duty fields in ONE transaction, after every check above.
      // checkInDriverAssignments returns null on any failure and then nothing
      // was written; a throw is treated the same.
      const checkInProfile: CheckInProfile = {
        isOnDuty: true,
        dutyStartTime: new Date(),
        lastCheckInFuelLevel: fuelLevel,
        lastCheckInInteriorClean: Boolean(interiorClean),
        lastCheckInExteriorClean: Boolean(exteriorClean),
        lastCheckInTime: new Date(),
        assignedRouteId: routeId,
      };
      let updatedDriver: User | null;
      try {
        updatedDriver = await storage.checkInDriverAssignments(driverId, routeId, busId, checkInBus.companyId, checkInProfile);
      } catch (checkInError) {
        console.error("Check-in: transaction threw", { driverId, routeId, busId, code: errorCode(checkInError) });
        return res.status(500).json({ message: "Couldn't complete check-in. Please try again." });
      }
      if (!updatedDriver) {
        console.error("Check-in: transaction failed", { driverId, routeId, busId });
        return res.status(500).json({ message: "Couldn't complete check-in. Please try again." });
      }

      // Update the selected bus fuel level
      try {
        await storage.updateBusFuelLevel(busId, fuelLevel);
        console.log(`Updated fuel level for bus ${busId} to ${fuelLevel}`);
      } catch (busError) {
        console.error("Error updating bus fuel level:", errorCode(busError));
        // Continue with check-in even if bus update fails
      }
      
      // Start bus journey tracking for admin reports
      try {
        // Journey belongs to the route's company (tz and homebase from it too).
        if (checkInRoute.companyId) {
          const company = await storage.getCompanyById(checkInRoute.companyId);
          const tz = companyZone(company?.timezone);
          const existingJourney = await storage.getTodayBusJourney(busId, tz);
          if (!existingJourney) {
            await storage.createBusJourney(busId, driverId, routeId, checkInRoute.companyId, company?.homebaseAddress || undefined);
            console.log(`Started journey for bus ${busId} on route ${routeId}, ${company?.homebaseAddress ? 'homebase set' : 'homebase not set'}`);
          }
        }
      } catch (journeyError) {
        console.error("Error starting journey:", errorCode(journeyError));
      }
      
      // Trimmed driver: never return the full user row (phone, license, DOB...)
      res.json(updatedDriver ? {
        id: updatedDriver.id,
        firstName: updatedDriver.firstName,
        lastName: updatedDriver.lastName,
        assignedRouteId: updatedDriver.assignedRouteId,
        isOnDuty: updatedDriver.isOnDuty,
      } : null);
    } catch (error) {
      console.error("Error during driver check-in:", errorCode(error));
      res.status(500).json({ message: "Failed to complete check-in" });
    }
  });

  // Driver shift reports endpoints
  app.get('/api/driver-shift-reports', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      // Drivers can only see their own reports; admins see their company's
      // (scoped by the driver's company — old rows have a NULL companyId).
      let reports;
      if (isAdminRole(user.role)) {
        const scope = companyScope(user);
        if (scope === null) return res.json([]);
        reports = await storage.getDriverShiftReports(undefined, scope);
      } else if (user.role === 'driver') {
        reports = await storage.getDriverShiftReports(userId);
      } else {
        return res.status(403).json({ message: "Unauthorized - admin or driver access required" });
      }

      res.json(reports);
    } catch (error) {
      console.error("Error fetching driver shift reports:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch shift reports" });
    }
  });

  // Get on-duty drivers for admin dashboard
  app.get('/api/on-duty-drivers', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admins only" });
      }

      // Filter by admin's company for multi-tenant isolation
      const scope = companyScope(user);
      if (scope === null) return res.json([]);
      const onDutyDrivers = await storage.getOnDutyDrivers(scope);
      res.json(onDutyDrivers);
    } catch (error) {
      console.error("Error fetching on-duty drivers:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch on-duty drivers" });
    }
  });

  // Student management routes
  app.post('/api/students', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      // Q192 (2A): a parent can't add a student (access is through a link row
      // only, and a create writes none). Exactly role 'parent': isParentRole
      // is also true for masters, whose creates are unchanged.
      if (user?.role === 'parent') {
        return res.status(403).json({ message: "Parents can't add students" });
      }
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin access required" });
      }
      if (hasNoCompany(user)) {
        return res.status(400).json({ message: NO_COMPANY_MESSAGE });
      }

      // Q196: parentId is always the caller's own id; a body parentId is ignored.
      // So checkStudentForeignKeys' parentId branch can no longer fire on POST
      // (nor on PUT, which strips parentId, Q204/Q209).
      const validatedData = insertStudentSchema.parse({ ...req.body, parentId: userId });

      // Force tenant scope from session; never trust client-supplied companyId.
      // (Previously this only set companyId when absent — attacker could supply
      // a foreign companyId and have it accepted.)
      validatedData.companyId = user.companyId ?? null;

      // FK ids must belong to the student's company (404 masks foreign ids)
      const fkError = await checkStudentForeignKeys(validatedData.companyId, validatedData, [userId]);
      if (fkError) {
        return res.status(fkError.status).json({ message: fkError.message });
      }

      const student = await storage.createStudent(validatedData);
      console.log("Student created successfully:", student.id);
      
      res.status(201).json(student);
    } catch (error: any) {
      console.error("Error creating student", pgError(error)?.code);
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid student data", details: safeIssues(error.issues) });
      }
      res.status(500).json({ message: "Failed to create student" });
    }
  });

  app.put('/api/students/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      const { id } = req.params;
      
      let existingStudent;
      // Q173: parents edit only name and grade of a linked child in their own
      // company (getParentLinkedStudent). They skip the FK checks, the
      // reactivation gate and the companyId force: nothing else is written.
      if (user.role === 'parent') {
        existingStudent = await getParentLinkedStudent(user, id);
        if (!existingStudent) {
          return res.status(404).json({ message: "Student not found" });
        }
        const parentData = parentStudentUpdateSchema.parse(req.body);
        const updatedByParent = await storage.updateStudent(id, parentData);
        if (!updatedByParent) {
          return res.status(404).json({ message: "Student not found" });
        }
        return res.json(parentStudentView(updatedByParent));
      } else if (!isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized access" });
      } else {
        // Admin path: verify the student belongs to this admin's company
        existingStudent = await storage.getStudentById(id);
        if (!existingStudent) {
          return res.status(404).json({ message: "Student not found" });
        }
        if (isOutsideCallerTenant(user, existingStudent.companyId)) {
          return res.status(404).json({ message: "Student not found" });
        }
      }

      // Q204: parentId is not writable on PUT (nor on POST, which sets the
      // caller); a body parentId is stripped and the stored one is kept.
      const validatedData = insertStudentSchema.omit({ parentId: true }).partial().parse(req.body);
      // A student never moves company: force the existing record's value
      validatedData.companyId = existingStudent.companyId;

      // FK ids must belong to the student's company. parentId is no longer
      // writable on PUT or POST, so no allowed-parent list is passed here
      // (Q209: the old [existingStudent.parentId] could never fire).
      // Q172: an unchanged routeId / stopId skips the archived-route 409.
      let fkError = await checkStudentForeignKeys(
        existingStudent.companyId,
        validatedData,
        [],
        { routeId: existingStudent.routeId, stopId: existingStudent.stopId },
      );
      // Q323: the edit form sends the stored routeId / stopId back unchanged.
      // When that UNCHANGED id is not in the student's company (missing, or
      // another school's, per getRouteInCompany in the check above), it is
      // cleared instead of a 404, so the admin can still save the student.
      // A CHANGED id keeps the 404. The reply never says which case it was.
      // No extra read on the common path: this runs only after a 404.
      if (fkError?.status === 404) {
        if (
          fkError.message === 'Route not found' &&
          hasId(validatedData.routeId) &&
          validatedData.routeId === existingStudent.routeId
        ) {
          // Q339: a NEW stop picked in the same save must not be dropped
          // silently: refuse plainly (never saying whether the route was
          // missing or another school's). Unchanged or absent stop: cleared.
          if (hasId(validatedData.stopId) && validatedData.stopId !== existingStudent.stopId) {
            return res.status(400).json({ message: "This student's route no longer exists. Choose a route first, then a stop." });
          }
          // Q193: no route, no stop.
          validatedData.routeId = null;
          validatedData.stopId = null;
          // The route check failed first, so only the school check is left.
          fkError = await checkStudentForeignKeys(existingStudent.companyId, { schoolId: validatedData.schoolId });
        } else if (
          fkError.message === 'Stop not found' &&
          hasId(validatedData.stopId) &&
          validatedData.stopId === existingStudent.stopId
        ) {
          // Route and school already passed; parentId is never in a PUT body.
          validatedData.stopId = null;
          fkError = null;
        }
      }
      if (fkError) {
        return res.status(fkError.status).json({ message: fkError.message });
      }
      // Q175: a route change (or "No route") with no stop in the body clears a
      // stop that isn't on the new route, so a stale stop on an old archived
      // route no longer blocks the reactivation below. The cheap gate runs
      // first: an edit with the same route does no extra read.
      if (
        validatedData.routeId !== undefined &&
        validatedData.stopId === undefined &&
        hasId(existingStudent.stopId) &&
        (validatedData.routeId === null || validatedData.routeId !== existingStudent.routeId)
      ) {
        // Q193: "No route" clears the stop with no read.
        if (validatedData.routeId === null) {
          validatedData.stopId = null;
        } else {
          const oldStop = await storage.getRouteStopById(existingStudent.stopId);
          if (!oldStop || oldStop.routeId !== validatedData.routeId) {
            validatedData.stopId = null;
          }
        }
      }
      // Q172: reactivating a student whose route after this update is archived
      // is refused (the unchanged-route skip above does not cover it).
      // Q172b: only a real reactivation (inactive -> active) reads, and the
      // stop's route counts too. A missing or foreign stop/route counts as
      // none (no 409), so nothing reveals another company's rows.
      if (validatedData.isActive === true && existingStudent.isActive === false) {
        const routeAfterUpdate = validatedData.routeId !== undefined ? validatedData.routeId : existingStudent.routeId;
        const reactivateRoute = hasId(routeAfterUpdate)
          ? await getRouteInCompany(routeAfterUpdate, existingStudent.companyId)
          : null;
        if (reactivateRoute && reactivateRoute.isActive === false) {
          return res.status(409).json({ message: ROUTE_ARCHIVED_MESSAGE });
        }

        const stopAfterUpdate = validatedData.stopId !== undefined ? validatedData.stopId : existingStudent.stopId;
        const reactivateStop = hasId(stopAfterUpdate)
          ? await storage.getRouteStopById(stopAfterUpdate)
          : undefined;
        const stopRoute = reactivateStop && hasId(reactivateStop.routeId)
          ? await getRouteInCompany(reactivateStop.routeId, existingStudent.companyId)
          : null;
        if (stopRoute && stopRoute.isActive === false) {
          return res.status(409).json({ message: ROUTE_ARCHIVED_MESSAGE });
        }
      }

      const updatedStudent = await storage.updateStudent(id, validatedData);
      
      if (!updatedStudent) {
        return res.status(404).json({ message: "Student not found" });
      }
      
      res.json(updatedStudent);
    } catch (error: any) {
      // Never the raw error: a DB error carries the bound values (names, grade).
      console.error("Error updating student", pgError(error)?.code);
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid student data", details: safeIssues(error.issues) });
      }
      res.status(500).json({ message: "Failed to update student" });
    }
  });

  app.delete('/api/students/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      const { id } = req.params;

      // Q187: a parent only unlinks themselves (link AND company, same 404 as
      // PUT/GET); the student record stays for the school and other parents.
      if (user.role === 'parent') {
        const linked = await getParentLinkedStudent(user, id);
        if (!linked) {
          return res.status(404).json({ message: "Student not found" });
        }
        const unlinked = await storage.unlinkParentFromStudent(user.id, id);
        if (!unlinked) {
          return res.status(404).json({ message: "Student not found" });
        }
        console.log("Parent unlinked from student", { studentId: id, parentId: user.id });
        return res.json({ success: true });
      } else if (!isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin access required" });
      } else {
        // Admin path: verify the student belongs to this admin's company
        const student = await storage.getStudentById(id);
        if (!student) {
          return res.status(404).json({ message: "Student not found" });
        }
        if (isOutsideCallerTenant(user, student.companyId)) {
          return res.status(404).json({ message: "Student not found" });
        }
      }

      // Q187: a student with history rows (attendance and similar) can't be
      // deleted; one statement, so nothing is deleted on a 23503.
      let deleted: boolean;
      try {
        deleted = await storage.deleteStudent(id);
      } catch (deleteError) {
        if (pgError(deleteError)?.code === '23503') {
          console.error("Student delete blocked", { code: '23503' });
          return res.status(409).json({ message: STUDENT_HAS_HISTORY });
        }
        throw deleteError;
      }
      if (!deleted) {
        return res.status(404).json({ message: "Student not found" });
      }

      console.log("Student deleted successfully:", id);
      res.json({ message: "Student deleted successfully" });
    } catch (error) {
      console.error("Error deleting student", pgError(error)?.code);
      res.status(500).json({ message: "Failed to delete student" });
    }
  });

  app.get('/api/students/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      const { id } = req.params;

      // Q173: parents by link AND company (getParentLinkedStudent); every
      // miss is the same 404 as a missing student.
      if (user.role === 'parent') {
        const linkedStudent = await getParentLinkedStudent(user, id);
        if (!linkedStudent) {
          return res.status(404).json({ message: "Student not found" });
        }
        return res.json(parentStudentView(linkedStudent));
      }

      const student = await storage.getStudentById(id);
      
      if (!student) {
        return res.status(404).json({ message: "Student not found" });
      }

      if (!isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized access" });
      } else if (isOutsideCallerTenant(user, student.companyId)) {
        // Admin path (incl. driver_admin): record-by-id 404 masks existence
        return res.status(404).json({ message: "Student not found" });
      }
      
      res.json(student);
    } catch (error) {
      console.error("Error fetching student", pgError(error)?.code);
      res.status(500).json({ message: "Failed to fetch student" });
    }
  });

  // Get stops for a route
  app.get('/api/routes/:routeId/stops', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || (!isAdminRole(user.role) && !isDriverRole(user.role))) {
        return res.status(403).json({ message: "Unauthorized - admin or driver access required" });
      }

      const { routeId } = req.params;
      // Tenant scope on URL-supplied routeId. 404 (not 403) masks existence.
      const route = await storage.getRouteById(routeId);
      if (!route) {
        return res.status(404).json({ message: "Route not found" });
      }
      if (isOutsideCallerTenant(user, route.companyId)) {
        return res.status(404).json({ message: "Route not found" });
      }

      const stops = await storage.getStopsByRouteId(routeId);

      res.json(stops);
    } catch (error) {
      console.error("Error fetching stops by route:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch stops by route" });
    }
  });

  // Route-school relationship endpoints
  // Reorder schools in a route
  app.put('/api/routes/:routeId/schools/reorder', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      const user = await getCaller(req);
      
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized" });
      }

      const { routeId } = req.params;
      // Q70 (T-1): record-by-id tenant check. isOutsideCallerTenant, not
      // isRouteInCompany, so an unscoped master keeps this screen.
      const route = await storage.getRouteById(routeId);
      if (!route || isOutsideCallerTenant(user, route.companyId)) {
        return res.status(404).json({ message: "Route not found" });
      }
      // Q172: an archived route is read-only (after the tenant 404, before
      // anything renumbers).
      if (route.isActive === false) {
        return res.status(409).json({ message: ROUTE_ARCHIVED_MESSAGE });
      }

      const parsedBody = reorderRouteSchoolBodySchema.safeParse(req.body ?? {});
      if (!parsedBody.success) {
        return res.status(400).json({ message: "Invalid reorder request" });
      }
      const { schoolId, direction } = parsedBody.data;

      // Pre-check before reorderRouteSchool, which renumbers the route's
      // links before it can throw.
      const linked = await storage.getSchoolsByRouteId(routeId);
      const index = linked.findIndex(s => s.id === schoolId);
      if (index === -1) {
        return res.status(404).json({ message: "School not found on this route" });
      }
      if (direction === 'up' && index === 0) {
        return res.status(409).json({ message: "Already at the top" });
      }
      if (direction === 'down' && index === linked.length - 1) {
        return res.status(409).json({ message: "Already at the bottom" });
      }

      const result = await storage.reorderRouteSchool(routeId, schoolId, direction);
      res.json(result);
    } catch (error) {
      console.error("Error reordering route schools", pgError(error)?.code);
      res.status(500).json({ message: "Failed to reorder schools" });
    }
  });

  app.get('/api/routes/:routeId/schools', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin access required" });
      }

      const { routeId } = req.params;
      // Q70 (T-1): record-by-id tenant check (unscoped master allowed).
      const route = await storage.getRouteById(routeId);
      if (!route || isOutsideCallerTenant(user, route.companyId)) {
        return res.status(404).json({ message: "Route not found" });
      }
      const schools = await storage.getSchoolsByRouteId(routeId);
      
      res.json(schools);
    } catch (error) {
      console.error("Error fetching schools by route", pgError(error)?.code);
      res.status(500).json({ message: "Failed to fetch schools by route" });
    }
  });

  app.post('/api/routes/:routeId/schools/:schoolId', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin access required" });
      }

      const { routeId, schoolId } = req.params;

      // Verify both sides of the link belong to caller's company before attaching.
      const [parentRoute, parentSchool] = await Promise.all([
        storage.getRouteById(routeId),
        storage.getSchoolById(schoolId),
      ]);
      if (!parentRoute) {
        return res.status(404).json({ message: "Route not found" });
      }
      // Q435: the route's tenant check comes before the school lookup's 404,
      // so another school's route id reads exactly like a missing one.
      if (isOutsideCallerTenant(user, parentRoute.companyId)) {
        return res.status(404).json({ message: "Route not found" });
      }
      if (!parentSchool) {
        return res.status(404).json({ message: "School not found" });
      }
      if (isOutsideCallerTenant(user, parentSchool.companyId)) {
        return res.status(404).json({ message: "School not found" });
      }
      // Applies to every caller, master included: never cross-link companies.
      if (parentSchool.companyId !== parentRoute.companyId) {
        return res.status(404).json({ message: "School not found" });
      }
      // Q172: an archived route is read-only (after every 404).
      if (parentRoute.isActive === false) {
        return res.status(409).json({ message: ROUTE_ARCHIVED_MESSAGE });
      }

      // Add school to route
      const routeSchool = await storage.addSchoolToRoute(routeId, schoolId);
      
      // Get the school details to create a stop for it
      const school = await storage.getSchoolById(schoolId);
      if (school) {
        // Check if there's already a stop for this school on this route
        const existingStops = await storage.getStopsByRouteId(routeId);
        const schoolStopExists = existingStops.some(stop => stop.schoolId === schoolId);
        
        if (!schoolStopExists) {
          // Create a stop for the school
          const nextOrder = existingStops.length + 1;
          await storage.createRouteStop({
            routeId: routeId,
            schoolId: schoolId,
            name: `${school.name} Stop`,
            address: school.address,
            order: nextOrder,
            scheduledTime: '', // Can be set later
          });
        }
      }
      
      res.status(201).json(routeSchool);
    } catch (error: any) {
      console.error("Error adding school to route:", errorCode(error));
      if (pgError(error)?.code === '23505') { // Unique constraint violation
        return res.status(409).json({ message: "School already assigned to this route" });
      }
      res.status(500).json({ message: "Failed to add school to route" });
    }
  });

  app.delete('/api/routes/:routeId/schools/:schoolId', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin access required" });
      }

      const { routeId, schoolId } = req.params;

      // Verify the route belongs to this admin's company before mutating
      const route = await storage.getRouteById(routeId);
      if (!route) {
        return res.status(404).json({ message: "Route not found" });
      }
      if (isOutsideCallerTenant(user, route.companyId)) {
        return res.status(404).json({ message: "Route not found" });
      }
      // Q172: an archived route is read-only, so a detach is refused too
      // (after the route 404s, before anything is removed).
      if (route.isActive === false) {
        return res.status(409).json({ message: ROUTE_ARCHIVED_MESSAGE });
      }

      // Remove school from route
      const deleted = await storage.removeSchoolFromRoute(routeId, schoolId);
      
      if (!deleted) {
        return res.status(404).json({ message: "School not found on this route" });
      }
      
      // Also remove any stops associated with this school on this route
      await storage.removeStopsBySchoolFromRoute(routeId, schoolId);
      
      res.json({ message: "School and associated stops removed from route successfully" });
    } catch (error) {
      console.error("Error removing school from route:", errorCode(error));
      res.status(500).json({ message: "Failed to remove school from route" });
    }
  });

  // School visit tracking endpoints for driver arrivals/departures
  app.get('/api/driver-school-visits', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - driver required" });
      }

      const routeId = user.assignedRouteId;
      // Q123: off duty (even with a stale assignedRouteId) reads nothing.
      if (!user.isOnDuty || !routeId) {
        return res.json([]);
      }

      const company = user.companyId ? await storage.getCompanyById(user.companyId) : null;
      const tz = companyZone(company?.timezone);
      // Q480: only the caller's own school's visits.
      const visits = await storage.getTodaysSchoolVisits(userId, tz, user.companyId ?? undefined);
      res.json(visits);
    } catch (error) {
      console.error("Error fetching school visits:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch school visits" });
    }
  });

  const schoolArrivalBodySchema = z.object({ schoolId: z.string().min(1) });

  app.post('/api/driver-school-arrival', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - driver required" });
      }

      const routeId = user.assignedRouteId;

      // Q114: isOnDuty is the authoritative off-duty block (the clock-off
      // assignedRouteId reset can be skipped or swallowed).
      if (!user.isOnDuty || !routeId) {
        logParentSkip('E2', !user.isOnDuty ? 'not_on_duty' : 'no_route', { companyId: user.companyId, driverId: user.id, routeId });
        return res.status(400).json({ message: "No route assigned to driver" });
      }

      const parsedBody = schoolArrivalBodySchema.safeParse(req.body);
      if (!parsedBody.success) {
        return res.status(400).json({ message: "School ID is required" });
      }
      const { schoolId } = parsedBody.data;

      // The route must be in the caller's tenant, and the school must be on
      // that route (route.schoolId, routeSchools, or a stop's schoolId) and in
      // the route's company. Any failure is a 404 with nothing written.
      const route = await storage.getRouteById(routeId);
      if (!route || isOutsideCallerTenant(user, route.companyId) || !route.companyId) {
        return res.status(404).json({ message: "School not found" });
      }
      const routeCompanyId = route.companyId;

      let schoolOnRoute = route.schoolId === schoolId;
      if (!schoolOnRoute) {
        const routeSchoolList = await storage.getSchoolsByRouteId(routeId);
        schoolOnRoute = routeSchoolList.some(s => s.id === schoolId);
      }
      if (!schoolOnRoute) {
        const stops = await storage.getStopsByRouteId(routeId);
        schoolOnRoute = stops.some(s => s.schoolId === schoolId);
      }
      if (!schoolOnRoute || !(await isSchoolInCompany(schoolId, routeCompanyId))) {
        logParentSkip('E2', 'school_mismatch', { companyId: routeCompanyId, routeId });
        return res.status(404).json({ message: "School not found" });
      }

      const company = await storage.getCompanyById(routeCompanyId);
      const tz = companyZone(company?.timezone);
      // Q397: one visit (and one E2) per day and run.
      const run = await currentRun(user, company?.timezone);
      const { visit, created } = await storage.recordSchoolArrival(userId, schoolId, routeId, tz, routeCompanyId, run);

      // Q393a: the open trip (if any) gets its school_arrive once, even when
      // today's visit already existed (a PM trip).
      await appendToOpenTrip(user, 'school_arrive', { schoolId });

      // Update bus journey with arrive_school event
      try {
        const assignedBus = await storage.getBusByDriverId(userId, ownBusScope(user));
        if (assignedBus) {
          const todayJourney = await storage.getTodayBusJourney(assignedBus.id, tz);
          if (todayJourney && !todayJourney.arriveSchoolAt) {
            await storage.updateJourneyEvent(todayJourney.id, 'arrive_school', schoolId);
          }
        }
      } catch (journeyError) {
        console.error("Error updating journey on school arrival:", errorCode(journeyError));
      }

      // Notify parents of this route's students at this school (one bulk insert)
      try {
        const school = await storage.getSchoolById(schoolId);
        const recipients = await storage.getParentRecipientsForRouteEvent(routeCompanyId, routeId, { schoolId });
        if (recipients.length === 0) logParentSkip('E2', 'no_recipients', { companyId: routeCompanyId, routeId }, tz);
        // Q393a decision A: in-app notices only on the first arrival of the day.
        if (created && recipients.length > 0) {
          await storage.createSystemNotifications(recipients.map(r => ({
            companyId: routeCompanyId,
            senderId: userId,
            senderRole: 'driver' as const,
            recipientRole: 'parent' as const,
            recipientId: r.parentId,
            title: 'Bus Arrived at School',
            message: `The bus has arrived at ${school?.name || 'school'} for ${r.firstName}`,
            type: 'info' as const,
          })));
        }
        // Push only for the first arrival of the day (created).
        if (!created) logParentSkip('E2', 'already_sent', { companyId: routeCompanyId, routeId }, tz);
        if (created) {
          await pushToRecipients('school_arrival', routeCompanyId, targetsPerParent(recipients, (names) => schoolArrivalPayload(school?.name, names, schoolId)));
        }
      } catch (notifyError) {
        console.error("Error sending arrival notifications", pgError(notifyError)?.code);
      }

      res.json(visit);
    } catch (error) {
      console.error("Error recording school arrival:", errorCode(error));
      res.status(500).json({ message: "Failed to record school arrival" });
    }
  });

  const schoolDepartureBodySchema = z.object({ visitId: z.string().min(1) });

  app.post('/api/driver-school-departure', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - driver required" });
      }

      const parsedBody = schoolDepartureBodySchema.safeParse(req.body);
      if (!parsedBody.success) {
        return res.status(400).json({ message: "Visit ID is required" });
      }
      const { visitId } = parsedBody.data;

      // The visit must belong to the calling driver, who must be on duty
      // (Q114; same 404 as a missing visit).
      const existing = await storage.getSchoolVisitById(visitId);
      if (!user.isOnDuty || !existing || existing.driverId !== user.id) {
        if (!user.isOnDuty) logParentSkip('E3', 'not_on_duty', { companyId: user.companyId, driverId: user.id, routeId: existing?.routeId });
        return res.status(404).json({ message: "Visit not found" });
      }

      // Tenant check goes through the visit's route. Never use visit.companyId
      // for this check: legacy rows have NULL there.
      const route = await storage.getRouteById(existing.routeId);
      if (!route || !route.companyId || isOutsideCallerTenant(user, route.companyId)) {
        return res.status(404).json({ message: "Visit not found" });
      }
      const routeCompanyId = route.companyId;
      const company = await storage.getCompanyById(routeCompanyId);
      const tz = companyZone(company?.timezone);

      // Only a visit of today (tenant day) can depart; another day's visit is
      // the same 404 as a missing one, with nothing written.
      const { visit, today, departed } = await storage.recordSchoolDeparture(existing.id, tz);
      if (!today || !visit) {
        return res.status(404).json({ message: "Visit not found" });
      }

      // Q393a: the open trip (if any) gets its school_depart once, also on a
      // second departure of the same visit.
      await appendToOpenTrip(user, 'school_depart', { schoolId: visit.schoolId });

      // Update bus journey with depart_school event
      try {
        const assignedBus = await storage.getBusByDriverId(userId, ownBusScope(user));
        if (assignedBus) {
          const todayJourney = await storage.getTodayBusJourney(assignedBus.id, tz);
          if (todayJourney && !todayJourney.departSchoolAt) {
            await storage.updateJourneyEvent(todayJourney.id, 'depart_school');
          }
        }
      } catch (journeyError) {
        console.error("Error updating journey on school departure:", errorCode(journeyError));
      }

      // Notify parents of the visit's route students at the visit's school
      // (from the visit, not the driver's current assignedRouteId). One bulk insert.
      try {
        const school = await storage.getSchoolById(visit.schoolId);
        const recipients = await storage.getParentRecipientsForRouteEvent(routeCompanyId, visit.routeId, { schoolId: visit.schoolId });
        if (recipients.length === 0) logParentSkip('E3', 'no_recipients', { companyId: routeCompanyId, routeId: visit.routeId }, tz);
        if (recipients.length > 0) {
          await storage.createSystemNotifications(recipients.map(r => ({
            companyId: routeCompanyId,
            senderId: userId,
            senderRole: 'driver' as const,
            recipientRole: 'parent' as const,
            recipientId: r.parentId,
            title: 'Bus Departed from School',
            message: `The bus has departed from ${school?.name || 'school'}. ${r.firstName} is on the way.`,
            type: 'info' as const,
          })));
        }
        // Push only for the first departure (departed_at was NULL).
        if (!departed) logParentSkip('E3', 'already_sent', { companyId: routeCompanyId, routeId: visit.routeId }, tz);
        if (departed) {
          await pushToRecipients('school_departure', routeCompanyId, targetsPerParent(recipients, (names) => schoolDeparturePayload(school?.name, names, visit.id)));
        }
      } catch (notifyError) {
        console.error("Error sending departure notifications", pgError(notifyError)?.code);
      }

      res.json(visit);
    } catch (error) {
      console.error("Error recording school departure:", errorCode(error));
      res.status(500).json({ message: "Failed to record school departure" });
    }
  });

  // Driver: today's bus journey (used by the dashboard to know which journey
  // events have already fired, e.g. whether arriveHomebaseAt is stamped).
  app.get('/api/driver/today-journey', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - drivers only" });
      }

      const assignedBus = await storage.getBusByDriverId(userId, ownBusScope(user));
      if (!assignedBus) return res.json(null);

      const company = user.companyId ? await storage.getCompanyById(user.companyId) : null;
      const tz = companyZone(company?.timezone);
      const journey = await storage.getTodayBusJourney(assignedBus.id, tz);
      res.json(journey ?? null);
    } catch (error) {
      console.error("Error fetching today's journey:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch today's journey" });
    }
  });

  // Driver: explicit "Arrived at Homebase" — stamps arriveHomebaseAt without
  // ending the shift. Off-duty stamps the same event but is idempotent in
  // storage, so calling this first preserves the actual arrival time.
  app.post('/api/driver/arrive-homebase', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - drivers only" });
      }

      // Q393a I3: an open trip of today needs its child check first. Nothing
      // is written.
      const gate = await tripHomebaseGate(user);
      if (gate === 'error') return res.status(500).json({ message: TRIP_CHECK_FAILED });
      if (gate === 'blocked') {
        return res.status(409).json({ code: 'CHILD_CHECK_REQUIRED', message: 'Check the bus for children first' });
      }

      const assignedBus = await storage.getBusByDriverId(userId, ownBusScope(user));
      if (!assignedBus) {
        return res.status(400).json({ message: "No bus assigned to driver" });
      }

      const company = user.companyId ? await storage.getCompanyById(user.companyId) : null;
      const tz = companyZone(company?.timezone);
      // Q114: off duty there is no active journey to stamp (clock-off stamps
      // arrive_homebase itself). Same 404 as a missing journey.
      const todayJourney = await storage.getTodayBusJourney(assignedBus.id, tz);
      if (!user.isOnDuty || !todayJourney) {
        return res.status(404).json({ message: "No active journey for today" });
      }

      const updated = await storage.updateJourneyEvent(todayJourney.id, 'arrive_homebase');
      // Q393a: close the checked trip, even when the journey's homebase time
      // was already stamped (once per day, so a PM trip finds it set).
      await closeOpenTripAtHomebase(user);
      res.json(updated);
    } catch (error) {
      console.error("Error recording arrive-homebase:", errorCode(error));
      res.status(500).json({ message: "Failed to record arrival at homebase" });
    }
  });

  // Student attendance endpoints
  app.get('/api/student-attendance', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || (!isDriverRole(user.role) && !isAdminRole(user.role))) {
        return res.status(403).json({ message: "Unauthorized - driver or admin required" });
      }

      if (wantsDriverView(user, req.query)) {
        const routeId = user.assignedRouteId;
        // Q123: off duty (even with a stale assignedRouteId) reads nothing.
        if (!user.isOnDuty || !routeId) {
          return res.json([]);
        }
        // Q409 (SR-1): a shift route outside the caller's school reads nothing
        // (same as driver-route-students|stops|schools, Q134).
        if (!(await shiftRouteIfInTenant(user))) return res.json([]);
        const company = user.companyId ? await storage.getCompanyById(user.companyId) : null;
        const tz = companyZone(company?.timezone);
        // Q409: only this school's rows (the shift summary's filter). A row with
        // no company, even on the driver's own route, is dropped too.
        const attendance = (await storage.getTodaysStudentAttendance(userId, routeId, tz))
          .filter(a => !isOutsideCallerTenant(user, a.companyId));
        res.json(attendance);
      } else {
        // Admin sees attendance data for their own company only (master-admin sees all).
        const scope = companyScope(user);
        if (scope === null) return res.json([]);
        const company = user.companyId ? await storage.getCompanyById(user.companyId) : null;
        const tz = companyZone(company?.timezone);
        const attendance = await storage.getAllAttendanceData(scope, tz);
        res.json(attendance);
      }
    } catch (error) {
      console.error("Error fetching student attendance:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch student attendance" });
    }
  });

  const studentAttendanceBodySchema = z.object({
    studentId: z.string().min(1),
    status: z.enum(['present', 'absent']),
  });

  app.post('/api/student-attendance', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - driver required" });
      }

      const routeId = user.assignedRouteId;

      // Q114: off duty (even with a stale assignedRouteId) marks nothing.
      if (!user.isOnDuty || !routeId) {
        logParentSkip('E4', !user.isOnDuty ? 'not_on_duty' : 'no_route', { companyId: user.companyId, driverId: user.id, routeId });
        return res.status(400).json({ message: "No route assigned to driver" });
      }

      // Q125c: zod, same 400 messages as the old manual checks (never a 500).
      const parsedBody = studentAttendanceBodySchema.safeParse(req.body);
      if (!parsedBody.success) {
        const raw = req.body ?? {};
        const message = raw.studentId && raw.status && typeof raw.studentId === 'string'
          ? "Status must be 'present' or 'absent'"
          : "Student ID and status are required";
        return res.status(400).json({ message });
      }
      const { studentId, status } = parsedBody.data;

      // Q134/Q139: the shift route is NOT implicitly in the caller's company (an
      // impersonating master or a no-company driver can hold a stale foreign
      // route), so check its tenant FIRST (Q137): a foreign route is "Route not
      // found" whatever the student id.
      const route = await shiftRouteIfInTenant(user);
      if (!route) return res.status(404).json({ message: "Route not found" });

      // Verify the student is actually on this driver's route. Without this,
      // a driver could write bogus attendance for any student in the system
      // by POSTing an arbitrary studentId.
      const student = await storage.getStudentById(studentId);
      if (!student || student.routeId !== routeId) {
        logParentSkip('E4', 'student_not_on_route', { companyId: user.companyId, driverId: user.id, routeId, studentId });
        return res.status(404).json({ message: "Student not found on your route" });
      }

      const company = user.companyId ? await storage.getCompanyById(user.companyId) : null;
      const tz = companyZone(company?.timezone);
      // Q397: one row (and one E4) per day and run.
      const run = await currentRun(user, company?.timezone);
      const { attendance, previousStatus } = await storage.markStudentAttendance(userId, studentId, routeId, status, tz, route.companyId ?? null, run);

      // Decision 1A: notify the student's parents only on a transition to
      // present. shiftRouteIfInTenant above is the only tenant check; a route
      // with no company sends no notice and no push (the attendance write and
      // the response stay as they are). A notify failure must not fail the
      // request.
      const routeCompanyId = route.companyId;
      if (status === 'present' && previousStatus === 'present') {
        logParentSkip('E4', 'already_sent', { companyId: routeCompanyId, routeId, studentId }, tz);
      }
      if (routeCompanyId && status === 'present' && previousStatus !== 'present') {
        try {
          const recipients = await storage.getParentRecipientsForRouteEvent(routeCompanyId, routeId, { studentIds: [studentId] });
          if (recipients.length === 0) logParentSkip('E4', 'no_recipients', { companyId: routeCompanyId, routeId, studentId }, tz);
          if (recipients.length > 0) {
            await storage.createSystemNotifications(recipients.map(r => ({
              companyId: routeCompanyId,
              senderId: userId,
              senderRole: 'driver' as const,
              recipientRole: 'parent' as const,
              recipientId: r.parentId,
              title: 'On the Bus',
              message: `${r.firstName} is on the bus`,
              type: 'info' as const,
            })));
          }
          await pushToRecipients('boarded', routeCompanyId, targetsPerParent(recipients, (names) => boardedPayload(names, studentId)));
        } catch (notifyError) {
          console.error("Error sending boarded notifications", pgError(notifyError)?.code);
        }
      }

      res.json(attendance);
    } catch (error) {
      console.error("Error marking student attendance", pgError(error)?.code);
      res.status(500).json({ message: "Failed to mark student attendance" });
    }
  });

  const studentDropoffBodySchema = z.object({ studentId: z.string().min(1) }).strict();

  // Driver marks a student dropped off. Only a student on the driver's
  // assigned route, in the caller's tenant, with today's row marked present.
  app.post('/api/driver/student-dropoff', isAuthenticated, async (req: any, res) => {
    try {
      const parsedBody = studentDropoffBodySchema.safeParse(req.body);
      if (!parsedBody.success) {
        return res.status(400).json({ message: "Invalid request" });
      }
      const { studentId } = parsedBody.data;

      const user = await getCaller(req);
      if (!user || !isDriverRole(user)) {
        return res.status(403).json({ message: "Unauthorized - driver required" });
      }

      const routeId = user.assignedRouteId;
      // Q114: on duty only; same 404 as a student off the shift route.
      if (!user.isOnDuty || !routeId) {
        logParentSkip('E5', !user.isOnDuty ? 'not_on_duty' : 'no_route', { companyId: user.companyId, driverId: user.id, routeId, studentId });
        return res.status(404).json({ message: "Student not found" });
      }

      // Q139/Q137: the shift route's tenant FIRST, so a foreign route is the
      // same 404 whatever the student id; the route must also have a company.
      const route = await shiftRouteIfInTenant(user);
      if (!route || !route.companyId) {
        return res.status(404).json({ message: "Student not found" });
      }
      const routeCompanyId = route.companyId;

      const student = await storage.getStudentById(studentId);
      if (!student || student.routeId !== routeId) {
        logParentSkip('E5', 'student_not_on_route', { companyId: user.companyId, driverId: user.id, routeId, studentId });
        return res.status(404).json({ message: "Student not found" });
      }

      const company = await storage.getCompanyById(routeCompanyId);
      const tz = companyZone(company?.timezone);
      // Q397: this run's row only.
      const run = await currentRun(user, company?.timezone);
      const { result, attendance } = await storage.markStudentDroppedOff(studentId, user.id, routeId, tz, run);

      if (result === 'no_row' || result === 'not_present') {
        return res.status(409).json({ message: "Student isn't marked present today" });
      }

      if (result !== 'dropped') logParentSkip('E5', 'already_sent', { companyId: routeCompanyId, routeId, studentId }, tz);
      if (result === 'dropped') {
        try {
          const recipients = await storage.getParentRecipientsForRouteEvent(routeCompanyId, routeId, { studentIds: [studentId] });
          if (recipients.length === 0) logParentSkip('E5', 'no_recipients', { companyId: routeCompanyId, routeId, studentId }, tz);
          if (recipients.length > 0) {
            await storage.createSystemNotifications(recipients.map(r => ({
              companyId: routeCompanyId,
              senderId: user.id,
              senderRole: 'driver' as const,
              recipientRole: 'parent' as const,
              recipientId: r.parentId,
              title: 'Dropped Off',
              message: `${r.firstName} has been dropped off`,
              type: 'info' as const,
            })));
          }
          await pushToRecipients('dropped_off', routeCompanyId, targetsPerParent(recipients, (names) => droppedOffPayload(names, studentId)));
        } catch (notifyError) {
          console.error("Error sending drop-off notifications", pgError(notifyError)?.code);
        }
      }

      // dropped or already: 200 with the row (already sends nothing).
      res.json(attendance);
    } catch (error) {
      console.error("Error marking student drop-off", pgError(error)?.code);
      res.status(500).json({ message: "Failed to mark drop-off" });
    }
  });

  app.get('/api/attendance/route/:routeId', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const { routeId } = req.params;
      const { date } = req.query;

      // Tenant scope on the URL-supplied routeId. Without this, any admin
      // could read another tenant's attendance by guessing a routeId.
      // 404 (not 403) to mask existence — same pattern as record-by-id
      // mutating handlers.
      const route = await storage.getRouteById(routeId);
      if (!route) {
        return res.status(404).json({ message: "Route not found" });
      }
      if (isOutsideCallerTenant(user, route.companyId)) {
        return res.status(404).json({ message: "Route not found" });
      }

      // Same YYYY-MM-DD contract as GET /api/attendance — interpreted in
      // the tenant's zone, not server-local UTC.
      let dateString: string | undefined;
      if (typeof date === 'string' && date.length > 0) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          return res.status(400).json({ message: "date must be in YYYY-MM-DD format" });
        }
        dateString = date;
      }

      const company = user.companyId ? await storage.getCompanyById(user.companyId) : null;
      const tz = companyZone(company?.timezone);
      const attendance = await storage.getAttendanceByRoute(routeId, dateString, tz);
      res.json(attendance);
    } catch (error) {
      console.error("Error fetching route attendance:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch route attendance" });
    }
  });

  // Parent Notifications API
  
  // Get all notifications (admin)
  app.get('/api/notifications', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const scope = companyScope(user);
      if (scope === null) return res.json([]);
      const notifications = await storage.getAllNotifications(scope);
      res.json(notifications);
    } catch (error) {
      console.error("Error fetching notifications:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch notifications" });
    }
  });

  // Get notifications for a specific parent
  app.get('/api/parent-notifications', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - parent required" });
      }

      // Q88: parent_notifications plus the parent's system notices (bus
      // events), newest first, capped. System rows only for role 'parent'.
      const [parentRows, systemRows] = await Promise.all([
        storage.getNotificationsForParent(userId, PARENT_NOTICE_LIST_CAP),
        user.role === 'parent'
          ? storage.getSystemNotificationsForParent(userId, user.companyId ?? null, PARENT_NOTICE_LIST_CAP)
          : Promise.resolve([]),
      ]);
      const ts = (x: { createdAt: Date | string | null }) => (x.createdAt ? new Date(x.createdAt).getTime() : 0);
      const merged: Array<Record<string, any> & { id: string; source: 'parent' | 'system'; isRead: boolean; createdAt: Date | string | null }> = [
        ...parentRows.map(n => ({ ...n, source: 'parent' as const, isRead: false })),
        ...systemRows.map(n => ({ ...n, source: 'system' as const, isRead: n.isRead === true })),
      ];
      merged.sort((a, b) => ts(b) - ts(a));
      const page = merged.slice(0, PARENT_NOTICE_LIST_CAP);
      const readIds = await storage.getReadParentNotificationIds(
        userId,
        page.filter(n => n.source === 'parent').map(n => n.id),
      );
      for (const n of page) {
        if (n.source === 'parent') n.isRead = readIds.has(n.id);
      }
      res.json(page);
    } catch (error) {
      console.error("Error fetching parent notifications:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch notifications" });
    }
  });

  // Get unread count for parent
  app.get('/api/parent-notifications/unread-count', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - parent required" });
      }

      // Q88: parent_notifications unread + system notices unread (role 'parent' only).
      const [parentUnread, systemUnread] = await Promise.all([
        storage.getUnreadCountForParent(userId),
        user.role === 'parent'
          ? storage.getUnreadNotificationCountForParent(userId, user.companyId ?? null)
          : Promise.resolve(0),
      ]);
      res.json({ unreadCount: parentUnread + systemUnread });
    } catch (error) {
      console.error("Error fetching unread count:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch unread count" });
    }
  });

  // Get bus tracking data for parent's children
  app.get('/api/parent/children-buses', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - parent required" });
      }

      // Get all children linked to this parent (links only, Q192), in the
      // parent's company (Q173-1)
      const children = await getParentChildren(user);

      // Batch-load routes, buses (by route), and stops for all children in one
      // round-trip each instead of 3 queries per child.
      // Q493: the shared helper (both Q155 rules inside).
      const { routesById, stopsById, busForChild } = await loadChildRoutesStopsBuses(children);

      // Q386s: the first name of each shown bus's driver. One getUsersByIds
      // call for all the drivers (names and role, no email), plus one
      // getAllDrivers per distinct bus company (in practice one: a parent's
      // children are in the parent's company) to confirm the driver is in the
      // BUS's company. A driver of another company, a non-driver or no driver
      // gives null.
      const shownBuses = children.map(busForChild).filter((b): b is NonNullable<typeof b> => !!b);
      const driverIds = Array.from(new Set(shownBuses.map(b => b.driverId).filter((x): x is string => !!x)));
      const driverCompanyIds = Array.from(new Set(shownBuses.filter(b => b.driverId && b.companyId).map(b => b.companyId as string)));
      const [driverRows, companyDriverLists] = driverIds.length === 0
        ? [[], []]
        : await Promise.all([
          storage.getUsersByIds(driverIds),
          Promise.all(driverCompanyIds.map(cid => storage.getAllDrivers(cid))),
        ]);
      const driverById = new Map(driverRows.map(u => [u.id, u]));
      const companyDriverKeys = new Set(companyDriverLists.flat().map(d => `${d.companyId}|${d.id}`));
      const driverFirstNameFor = (bus: { driverId: string | null; companyId: string | null }): string | null => {
        if (!bus.driverId || !bus.companyId) return null;
        if (!companyDriverKeys.has(`${bus.companyId}|${bus.driverId}`)) return null;
        const driver = driverById.get(bus.driverId);
        if (!driver || (driver.role !== 'driver' && driver.role !== 'driver_admin')) return null;
        return driver.firstName?.trim() || null;
      };
      const now = Date.now();

      const childrenWithBuses = children.map(child => {
        const route = child.routeId ? routesById.get(child.routeId) : undefined;
        const bus = busForChild(child);
        const stop = child.stopId ? stopsById.get(child.stopId) : undefined;
        // Q385s: a silent on_route bus is shown idle with no speed (response only).
        const live = bus ? staleBusView(bus, now) : undefined;

        return {
          student: {
            id: child.id,
            firstName: child.firstName,
            lastName: child.lastName,
            grade: child.grade,
          },
          bus: bus && live ? {
            id: bus.id,
            busNumber: bus.busNumber,
            status: live.status,
            latitude: bus.currentLatitude,
            longitude: bus.currentLongitude,
            speed: live.speed,
            lastUpdated: bus.lastUpdated,
            driverFirstName: driverFirstNameFor(bus),
          } : null,
          route: route ? {
            id: route.id,
            name: route.name,
          } : null,
          stop: stop ? {
            id: stop.id,
            name: stop.name,
            estimatedTime: stop.scheduledTime,
          } : null,
        };
      });

      res.json(childrenWithBuses);
    } catch (error) {
      console.error("Error fetching children buses", pgError(error)?.code);
      res.status(500).json({ message: "Failed to fetch children buses" });
    }
  });

  const adminAlertBodySchema = z.object({
    type: z.enum(['delay', 'emergency', 'info', 'route_change']),
    title: z.string().trim().min(1).max(100),
    message: z.string().trim().min(1).max(300),
    routeId: z.string().nullable().optional(),
    busId: z.string().nullable().optional(),
    isGlobal: z.boolean().optional(),
    // 0 is stored as null (a cleared form box coerces to 0; screens would render a stray "0").
    estimatedDelay: z.preprocess((v) => (v === 0 ? null : v), z.number().int().min(0).nullable().optional()),
    // Must parse as a date, else 400 (new Date('bad') would 500 at the DB).
    expiresAt: z.string().refine((s) => !Number.isNaN(Date.parse(s)), { message: 'Invalid date' }).nullable().optional(),
  });

  // Create notification (admin only)
  app.post('/api/notifications', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const parsedBody = adminAlertBodySchema.safeParse(req.body);
      if (!parsedBody.success) {
        return res.status(400).json({ message: "Invalid alert data" });
      }
      const { type, title, message, routeId, busId, isGlobal, estimatedDelay, expiresAt } = parsedBody.data;

      // Alerts are always written for the caller's own company.
      const companyId = user.companyId;
      if (!companyId) {
        return res.status(400).json({ message: "No company assigned" });
      }

      // If no specific route is selected (routeId is null, empty, or "all"), mark as global
      const effectiveRouteId = routeId && routeId !== "all" ? routeId : null;

      // Tenant checks on body FKs, before any write (T-5)
      const alertRoute = effectiveRouteId ? await getRouteInCompany(effectiveRouteId, companyId) : null;
      if (effectiveRouteId && !alertRoute) {
        return res.status(404).json({ message: "Route not found" });
      }
      if (busId) {
        const bus = await storage.getBusById(busId);
        if (!bus || bus.companyId !== companyId) {
          return res.status(404).json({ message: "Bus not found" });
        }
      }
      // Q172: no alert onto an archived route (after every tenant 404).
      if (alertRoute && alertRoute.isActive === false) {
        return res.status(409).json({ message: ROUTE_ARCHIVED_MESSAGE });
      }

      const shouldBeGlobal = isGlobal || !effectiveRouteId;

      const notification = await storage.createParentNotification({
        type,
        title,
        message,
        routeId: effectiveRouteId,
        busId: busId || null,
        createdById: userId,
        companyId,
        isGlobal: shouldBeGlobal,
        estimatedDelay: estimatedDelay ?? null,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
      });

      // Push to exactly the parents who will see this row (a global row reaches
      // the whole company even if it carries a routeId).
      // A push failure must not fail the request: the row is already saved.
      try {
        const recipientIds = await storage.getAlertRecipients(companyId, shouldBeGlobal ? null : effectiveRouteId);
        if (recipientIds.length === 0) logParentSkip('route_alert', 'no_recipients', { companyId, routeId: shouldBeGlobal ? null : effectiveRouteId });
        if (recipientIds.length > 0) {
          await pushToRecipients('alert', companyId, recipientIds.map((id) => ({ userId: id, payload: alertPayload(title, message, type) })));
        }
      } catch (pushError) {
        console.error("Error sending alert push", pgError(pushError)?.code);
      }

      res.json(notification);
    } catch (error) {
      console.error("Error creating notification:", errorCode(error));
      res.status(500).json({ message: "Failed to create notification" });
    }
  });

  // Mark notification as read
  app.post('/api/notifications/:id/read', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - parent required" });
      }

      const { id } = req.params;
      // Q88: either kind of notice, only if the caller can see it; else 404.
      if (await storage.isParentNotificationVisibleToParent(id, userId)) {
        const read = await storage.markNotificationRead(id, userId);
        return res.json(read);
      }
      if (user.role === 'parent' && await storage.isSystemNotificationVisibleToParent(id, userId, user.companyId ?? null)) {
        const updated = await storage.markSystemNotificationAsRead(id);
        return res.json(updated);
      }
      return res.status(404).json({ message: "Notification not found" });
    } catch (error) {
      console.error("Error marking notification as read:", errorCode(error));
      res.status(500).json({ message: "Failed to mark notification as read" });
    }
  });

  // Mark all notifications as read for parent
  app.post('/api/notifications/mark-all-read', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - parent required" });
      }

      await storage.markAllNotificationsRead(userId);
      // Q88: the parent's own per-parent system rows too; never broadcasts.
      if (user.role === 'parent') {
        await storage.markParentOwnSystemNotificationsRead(userId, user.companyId ?? null);
      }
      res.json({ success: true });
    } catch (error) {
      console.error("Error marking all notifications as read:", errorCode(error));
      res.status(500).json({ message: "Failed to mark all notifications as read" });
    }
  });

  // Delete notification (admin only)
  app.delete('/api/notifications/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const { id } = req.params;
      // T-1 (Q74): record-by-id tenant check, same 404 as a missing row.
      const notice = await storage.getNotificationById(id);
      if (!notice || isOutsideCallerTenant(user, notice.companyId)) {
        return res.status(404).json({ message: "Notification not found" });
      }
      const deleted = await storage.deleteNotification(id);
      
      if (!deleted) {
        return res.status(404).json({ message: "Notification not found" });
      }
      
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting notification:", errorCode(error));
      res.status(500).json({ message: "Failed to delete notification" });
    }
  });

  // ============================================
  // SYSTEM NOTIFICATIONS (Multi-role)
  // ============================================

  // Admin: Send system notification to parents/drivers
  app.post('/api/system-notifications', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const { recipientId, routeId } = req.body ?? {};

      if (!req.body?.title || !req.body?.message || !req.body?.recipientRole) {
        return res.status(400).json({ message: "Title, message, and recipientRole are required" });
      }
      // Q69: enum and length checks (a bad enum used to be a pg 500). Never echo the body.
      const parsedNote = adminNotificationBodySchema.safeParse(req.body);
      if (!parsedNote.success) {
        return res.status(400).json({ message: "Invalid notification" });
      }
      const { title, message, recipientRole, type } = parsedNote.data;

      // Q65: body ids, when sent, must be non-empty strings in the caller's
      // company (getCaller's companyId, so an impersonating master is scoped).
      // An unscoped master (companyId null) can't target any id.
      if ((recipientId !== undefined && recipientId !== null && !hasId(recipientId))
        || (routeId !== undefined && routeId !== null && !hasId(routeId))) {
        return res.status(400).json({ message: "Invalid recipientId or routeId" });
      }
      if (hasId(recipientId)) {
        const recipient = await storage.getUser(recipientId);
        let inCompany = !!recipient && !!user.companyId && recipient.companyId === user.companyId;
        if (recipient && !inCompany && user.companyId && recipient.role === 'parent' && !recipient.companyId) {
          inCompany = (await storage.getLinkedStudentsByParentId(recipient.id)).some(s => s.companyId === user.companyId);
        }
        if (!inCompany) {
          return res.status(404).json({ message: "Recipient not found" });
        }
      }
      if (hasId(routeId)) {
        const noteRoute = await getRouteInCompany(routeId, user.companyId);
        if (!noteRoute) {
          return res.status(404).json({ message: "Route not found" });
        }
        // Q172: no notification onto an archived route (after the tenant 404).
        if (noteRoute.isActive === false) {
          return res.status(409).json({ message: ROUTE_ARCHIVED_MESSAGE });
        }
      }

      const notification = await storage.createSystemNotification({
        companyId: user.companyId,
        senderId: userId,
        senderRole: 'admin',
        recipientRole,
        recipientId: recipientId || null,
        routeId: routeId || null,
        title,
        message,
        type,
      });

      res.json(notification);
    } catch (error) {
      console.error("Error creating system notification", pgError(error)?.code);
      res.status(500).json({ message: "Failed to create system notification" });
    }
  });

  // Driver: Send notification to route parents
  app.post('/api/driver/system-notifications', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - driver required" });
      }

      const { routeId } = req.body ?? {};

      if (!req.body?.title || !req.body?.message) {
        return res.status(400).json({ message: "Title and message are required" });
      }
      // Q69: enum and length checks. Never echo the body.
      const parsedNote = driverNotificationBodySchema.safeParse(req.body);
      if (!parsedNote.success) {
        return res.status(400).json({ message: "Invalid notification" });
      }
      const { title, message, type } = parsedNote.data;

      // Q65/Q91 r3: the route that gets stored (body, or the assignedRouteId
      // fallback) must be the driver's active shift route while on duty, and in
      // the driver's company.
      if (routeId !== undefined && routeId !== null && !hasId(routeId)) {
        return res.status(400).json({ message: "Invalid routeId" });
      }
      const storedRouteId: string | null = (hasId(routeId) ? routeId : null) || user.assignedRouteId || null;
      // Q115: no route to store (no body routeId, no assignedRouteId) → the
      // same 404 as the route gate below, nothing stored (a null-route row
      // reaches no parent). The gate below is unchanged.
      if (!storedRouteId) {
        return res.status(404).json({ message: "Route not found" });
      }
      if (storedRouteId) {
        // Q91 r3: on-duty + active shift route only (assignedRouteId is cleared on
        // clock-off; isOnDuty guards the swallowed-reset edge). No getRoutesByDriverId.
        const allowed = user.isOnDuty
          && storedRouteId === user.assignedRouteId
          && await isRouteInCompany(storedRouteId, user.companyId);
        if (!allowed) {
          return res.status(404).json({ message: "Route not found" });
        }
      }

      // Drivers can only send to route_parents
      const notification = await storage.createSystemNotification({
        companyId: user.companyId,
        senderId: userId,
        senderRole: 'driver',
        recipientRole: 'route_parents',
        recipientId: null,
        routeId: storedRouteId,
        title,
        message,
        type,
      });

      res.json(notification);
    } catch (error) {
      console.error("Error creating driver notification", pgError(error)?.code);
      res.status(500).json({ message: "Failed to create notification" });
    }
  });

  // Get system notifications for current user (role-based)
  app.get('/api/system-notifications', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      let notifications: any[] = [];
      const companyId = user.companyId || '';

      if (isAdminRole(user.role)) {
        notifications = await storage.getSystemNotificationsForAdmin(companyId, PARENT_NOTICE_LIST_CAP);
      } else if (user.role === 'driver') {
        notifications = await storage.getSystemNotificationsForDriver(userId, companyId, PARENT_NOTICE_LIST_CAP);
      } else if (user.role === 'parent') {
        notifications = await storage.getSystemNotificationsForParent(userId, user.companyId ?? null);
      }

      res.json(notifications);
    } catch (error) {
      console.error("Error fetching system notifications:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch system notifications" });
    }
  });

  // Mark system notification as read
  app.patch('/api/system-notifications/:id/read', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "Notification not found" });
      }
      const { id } = req.params;
      // CD-2 / T-1 (Q74, Q88): everything not visible is the same 404.
      //  - parent: the parent visibility where-clause decides (it carries its
      //    own company fence, so a NULL-company parent isn't refused by the
      //    tenant check before it).
      //  - admin roles: in the caller's company, and not a per-parent copy.
      //  - driver: in the caller's company, and in the driver list.
      const row = await storage.getSystemNotificationById(id);
      if (!row) {
        return res.status(404).json({ message: "Notification not found" });
      }
      let visible = false;
      if (user.role === 'parent') {
        visible = await storage.isSystemNotificationVisibleToParent(id, userId, user.companyId ?? null);
      } else if (isOutsideCallerTenant(user, row.companyId)) {
        visible = false;
      } else if (isAdminRole(user.role)) {
        visible = !isPerParentCopy(row);
      } else if (user.role === 'driver') {
        const companyId = user.companyId || '';
        visible = (await storage.getSystemNotificationsForDriver(userId, companyId)).some(n => n.id === id);
      }
      if (!visible) {
        return res.status(404).json({ message: "Notification not found" });
      }
      const updated = await storage.markSystemNotificationAsRead(id);

      if (!updated) {
        return res.status(404).json({ message: "Notification not found" });
      }

      res.json(updated);
    } catch (error) {
      console.error("Error marking notification as read:", errorCode(error));
      res.status(500).json({ message: "Failed to mark notification as read" });
    }
  });

  // Delete a system notification
  app.delete('/api/system-notifications/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }
      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      const { id } = req.params;
      // CD-2 / T-1 (Q74): record-by-id tenant check. Q88: admins can't delete
      // a per-parent copy (same 404; the row stays).
      const row = await storage.getSystemNotificationById(id);
      if (!row || isOutsideCallerTenant(user, row.companyId)) {
        return res.status(404).json({ message: "Notification not found" });
      }
      if (isPerParentCopy(row)) {
        return res.status(404).json({ message: "Notification not found" });
      }
      const deleted = await storage.deleteSystemNotification(id);
      if (!deleted) {
        return res.status(404).json({ message: "Notification not found" });
      }
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting system notification:", errorCode(error));
      res.status(500).json({ message: "Failed to delete notification" });
    }
  });

  // Get unread system notification count for current user
  app.get('/api/system-notifications/unread-count', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }
      
      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      const companyId = user.companyId || '';

      // Q526: the office and a driver also get fromDrivers and fromOffice (the
      // whole list, not the 200 shown), for the cards' "new" labels; count is
      // as before. A parent's reply is unchanged.
      if (isAdminRole(user.role)) {
        return res.json(await storage.getUnreadNotificationCountForAdmin(companyId));
      }
      if (user.role === 'driver') {
        return res.json(await storage.getUnreadNotificationCountForDriver(userId, companyId));
      }
      let count = 0;
      if (user.role === 'parent') {
        count = await storage.getUnreadNotificationCountForParent(userId, user.companyId ?? null);
      }

      res.json({ count });
    } catch (error) {
      console.error("Error fetching unread count:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch unread count" });
    }
  });

  // ============================================
  // PARENT-CHILD LINKING SYSTEM ROUTES
  // ============================================

  // Q174: the same limits the admin screen enforces (parseBoxedInt 1-5 / 1-30).
  // Whole numbers only; missing keeps the old defaults (2 uses, 7 days).
  const LINK_CODE_RANGE_MESSAGE = "Max uses must be 1 to 5 and days 1 to 30.";
  const linkCodeLimitsSchema = z.object({
    maxUses: z.number().int().min(1).max(5).default(2),
    expiresInDays: z.number().int().min(1).max(30).default(7),
  });

  // Admin: Generate a link code for a student
  // linkCodeLimiter (Q230) is defined above registerRoutes.
  app.post('/api/link-codes', isAuthenticated, linkCodeLimiter, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      // Check if parent portal is enabled (link codes are only useful with parent portal)
      if (user.companyId) {
        const company = await storage.getCompanyById(user.companyId);
        if (!company?.parentPortalEnabled) {
          return res.status(403).json({ message: "Link codes require the Parent Portal feature. Upgrade to Professional or Enterprise." });
        }
      }

      // Q174: range check after the role and portal checks, before the student
      // lookup. The 400 carries the fixed message only (nothing from the body).
      const limits = linkCodeLimitsSchema.safeParse({
        maxUses: req.body?.maxUses,
        expiresInDays: req.body?.expiresInDays,
      });
      if (!limits.success) {
        return res.status(400).json({ message: LINK_CODE_RANGE_MESSAGE });
      }
      const { maxUses, expiresInDays } = limits.data;
      const studentId: unknown = req.body?.studentId;

      // Q228: a non-empty string only (a number, object or array is refused
      // before any lookup). Kept apart from linkCodeLimitsSchema so a bad
      // range still answers with the range message first.
      // Q230: and at most 64 characters (ids are 36-character UUIDs).
      if (typeof studentId !== 'string' || studentId.length === 0 || studentId.length > STUDENT_ID_MAX_LENGTH) {
        return res.status(400).json({ message: "Student ID is required" });
      }

      const student = await storage.getStudentById(studentId);
      if (!student) {
        return res.status(404).json({ message: "Student not found" });
      }
      // Verify the student belongs to this admin's company before issuing a
      // link code — otherwise an admin in Company A could hand out a code that
      // grants a parent live tracking of Company B's student.
      if (isOutsideCallerTenant(user, student.companyId)) {
        return res.status(404).json({ message: "Student not found" });
      }

      // Q228: the code carries the STUDENT's school. For a school admin or an
      // impersonating master the tenant guard above proved it equals
      // user.companyId; a non-impersonating master (no school) used to write
      // none. Redeem (/api/link-child) already fell back to the student's
      // school for a code with no companyId, so redeeming is unchanged.
      const linkCode = await storage.generateLinkCode(
        studentId,
        userId,
        maxUses,
        expiresInDays,
        student.companyId || undefined
      );

      res.json(linkCode);
    } catch (error) {
      console.error("Error generating link code", pgError(error)?.code);
      res.status(500).json({ message: "Failed to generate link code" });
    }
  });

  // Admin: Get link codes for a student
  app.get('/api/students/:studentId/link-codes', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const { studentId } = req.params;
      const student = await storage.getStudentById(studentId);
      if (!student || isOutsideCallerTenant(user, student.companyId)) {
        return res.status(404).json({ message: "Student not found" });
      }
      const linkCodes = await storage.getLinkCodesByStudentId(studentId);

      res.json(linkCodes);
    } catch (error) {
      console.error("Error fetching link codes", pgError(error)?.code);
      res.status(500).json({ message: "Failed to fetch link codes" });
    }
  });

  // Admin: Revoke a link code
  app.delete('/api/link-codes/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const { id } = req.params;
      const existingCode = await storage.getLinkCodeById(id);
      if (!existingCode) {
        return res.status(404).json({ message: "Link code not found" });
      }
      // Owner company: the student's company, falling back to the code's own
      // companyId (old codes may have a null companyId).
      const codeStudent = await storage.getStudentById(existingCode.studentId);
      const codeCompanyId = codeStudent?.companyId ?? existingCode.companyId;
      if (isOutsideCallerTenant(user, codeCompanyId)) {
        return res.status(404).json({ message: "Link code not found" });
      }
      const revoked = await storage.revokeLinkCode(id);

      if (!revoked) {
        return res.status(404).json({ message: "Link code not found" });
      }

      res.json(revoked);
    } catch (error) {
      console.error("Error revoking link code", pgError(error)?.code);
      res.status(500).json({ message: "Failed to revoke link code" });
    }
  });

  // Admin: Regenerate link code for a student (revokes old and creates new)
  app.post('/api/students/:studentId/regenerate-code', isAuthenticated, linkCodeLimiter, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const { studentId } = req.params;
      // Q234: same cap as POST /api/link-codes, before the lookup.
      if (typeof studentId !== 'string' || studentId.length > STUDENT_ID_MAX_LENGTH) {
        return res.status(400).json({ message: "Student ID is required" });
      }
      const student = await storage.getStudentById(studentId);
      if (!student || isOutsideCallerTenant(user, student.companyId)) {
        return res.status(404).json({ message: "Student not found" });
      }

      // Parent portal gate, checked against the STUDENT's company so a master
      // with no company does not skip it.
      const studentCompany = student.companyId ? await storage.getCompanyById(student.companyId) : undefined;
      if (!studentCompany?.parentPortalEnabled) {
        return res.status(403).json({ message: "Link codes require the Parent Portal feature. Upgrade to Professional or Enterprise." });
      }

      const linkCode = await storage.regenerateLinkCode(studentId, userId, student.companyId);
      res.json(linkCode);
    } catch (error) {
      console.error("Error regenerating link code", pgError(error)?.code);
      res.status(500).json({ message: "Failed to regenerate link code" });
    }
  });

  // Admin: Get linked parents for a student
  app.get('/api/students/:studentId/linked-parents', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const { studentId } = req.params;
      const student = await storage.getStudentById(studentId);
      if (!student || isOutsideCallerTenant(user, student.companyId)) {
        return res.status(404).json({ message: "Student not found" });
      }
      // Storage projects id, firstName, lastName, email only
      const parents = await storage.getLinkedParentsByStudentId(studentId);

      res.json(parents);
    } catch (error) {
      console.error("Error fetching linked parents", pgError(error)?.code);
      res.status(500).json({ message: "Failed to fetch linked parents" });
    }
  });

  // Admin: Unlink a parent from a student
  app.delete('/api/students/:studentId/parents/:parentId', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - admin required" });
      }

      const { studentId, parentId } = req.params;
      const student = await storage.getStudentById(studentId);
      if (!student || isOutsideCallerTenant(user, student.companyId)) {
        return res.status(404).json({ message: "Link not found" });
      }
      const unlinked = await storage.unlinkParentFromStudent(parentId, studentId);

      if (!unlinked) {
        return res.status(404).json({ message: "Link not found" });
      }
      console.log("Parent unlinked from student", { studentId, parentId });

      res.json({ success: true, message: "Parent unlinked successfully" });
    } catch (error) {
      console.error("Error unlinking parent", pgError(error)?.code);
      res.status(500).json({ message: "Failed to unlink parent" });
    }
  });

  // Parent: Use a link code to link to a child
  app.post('/api/link-child', isAuthenticated, linkRedeemUserLimiter, linkRedeemIpLimiter, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      // A master admin (impersonating or not) never links children: the
      // redeem below writes companyId onto the caller's own row, and the
      // master's row must keep companyId null. Checked before any write.
      if (user?.role === 'master_admin') {
        return res.status(403).json({ message: "Master admins can't link children" });
      }
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - parent role required" });
      }

      // Q229: a non-empty string of at most 32 characters (after trim), else
      // the same 400 before any lookup or write (a number, object or array
      // used to throw on toUpperCase and answer 500).
      const rawCode: unknown = req.body?.code;
      const code = typeof rawCode === 'string' ? rawCode.toUpperCase().trim() : '';
      if (code.length === 0 || code.length > LINK_CODE_MAX_LENGTH) {
        return res.status(400).json({ message: "Link code is required" });
      }

      // Q233: one reply for every code that can't be used (not found, other
      // or no company, revoked, expired, used up), so a guesser learns
      // nothing about which codes exist. "Already linked" keeps its own text.
      const INVALID_CODE = { message: "Invalid or expired code" };

      // Look up the link code first to get company info
      const linkCodeRecord = await storage.getLinkCodeByCode(code);
      if (!linkCodeRecord) {
        return res.status(400).json(INVALID_CODE);
      }

      // Old codes may carry a null companyId: fall back to the student's company
      let codeCompanyId = linkCodeRecord.companyId;
      if (!codeCompanyId) {
        const codeStudent = await storage.getStudentById(linkCodeRecord.studentId);
        codeCompanyId = codeStudent?.companyId ?? null;
      }

      // A code with no resolvable company, or from a different company than the
      // parent's, answers exactly like an unknown code (no existence leak).
      // Runs before the portal gate and before the code is consumed.
      if (!codeCompanyId || (user.companyId && codeCompanyId !== user.companyId)) {
        return res.status(400).json(INVALID_CODE);
      }

      // Q237: a code that can't be used (not active, past its expiry, or used
      // up) answers like an unknown code BEFORE the portal gate, so the 403
      // never tells a guesser that a dead code exists. No write here.
      const usesSoFar = linkCodeRecord.usesCount ?? 0;
      if (
        linkCodeRecord.status !== 'active' ||
        linkCodeRecord.expiresAt <= new Date() ||
        (linkCodeRecord.maxUses !== null && usesSoFar >= linkCodeRecord.maxUses)
      ) {
        return res.status(400).json(INVALID_CODE);
      }

      // Portal gate on the code's company (only a usable code gets here)
      const company = await storage.getCompanyById(codeCompanyId);
      if (!company?.parentPortalEnabled) {
        return res.status(403).json({ message: "Parent portal is not available on this company's plan." });
      }

      const result = await storage.useLinkCode(code, userId, codeCompanyId);

      if (!result.success) {
        return res.status(400).json(result.alreadyLinked ? { message: result.error } : INVALID_CODE);
      }

      const student = await storage.getStudentById(result.link!.studentId);
      res.json({
        success: true,
        message: "Successfully linked to child",
        student: student && parentStudentView(student)
      });
    } catch (error) {
      console.error("Error linking child", pgError(error)?.code);
      res.status(500).json({ message: "Failed to link child" });
    }
  });

  // Parent: Get linked children
  app.get('/api/my-children', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized - no user ID" });
      }

      const user = await getCaller(req);
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Unauthorized - parent role required" });
      }

      const linkedStudents = await getParentChildren(user);
      res.json(linkedStudents.map(parentStudentView));
    } catch (error) {
      console.error("Error fetching linked children", pgError(error)?.code);
      res.status(500).json({ message: "Failed to fetch linked children" });
    }
  });

  // ============ DIRECT MESSAGING ROUTES ============

  // Q305: the people `user` may message in `companyId` (its effective
  // company). One list for both GET /api/messages/contacts and the send check
  // in POST /api/messages, so the two can't drift. A master has none (Q20/Q62);
  // a parent only while its school's parent portal is on, and only the drivers
  // of its linked children's routes; a driver or Driver + Admin only the
  // parents on its routes (getParentsForDriver). No company → [].
  type MessagingContact = { id: string; name: string; role: string };
  async function messagingContacts(
    user: NonNullable<Awaited<ReturnType<typeof getCaller>>>,
    companyId: string | null | undefined,
  ): Promise<MessagingContact[]> {
    if (isMasterAdminUser(user) || !companyId) return [];
    if (user.role === 'parent') {
      const company = await storage.getCompanyById(companyId);
      if (!company?.parentPortalEnabled) return [];
      const drivers = await storage.getDriversForParent(user.id, companyId);
      return drivers.map(d => ({
        id: d.id,
        name: `${d.firstName || ''} ${d.lastName || ''}`.trim() || 'Driver', // never an email (Q65)
        role: 'driver',
      }));
    }
    if (isMessagingDriverRole(user.role)) {
      // Q300: a Driver + Admin lists exactly a driver's parents (its own routes).
      const parents = await storage.getParentsForDriver(user.id, companyId);
      return parents.map(p => ({
        id: p.id,
        name: `${p.firstName || ''} ${p.lastName || ''}`.trim() || 'Parent', // never an email (Q65)
        role: 'parent',
      }));
    }
    return [];
  }

  // Get list of available contacts for messaging
  app.get('/api/messages/contacts', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      if (!canAccessMessaging(user)) {
        return res.status(403).json({ message: "Only parents and drivers can access messaging" });
      }

      // Q20: a master (impersonating or not) has no messaging contacts; sending is
      // refused (Q62). Empty on purpose, not a fall-through of the role branches below.
      if (isMasterAdminUser(user)) {
        return res.json([]);
      }

      let effectiveCompanyId = user.companyId;
      // If parent has no companyId, try to infer from linked children.
      // Q257: no preference here; several schools → null → [].
      if (user.role === 'parent' && !effectiveCompanyId) {
        effectiveCompanyId = inferParentCompanyId(await storage.getLinkedStudentsByParentId(userId));
      }

      // Q305: the same list the send handler checks recipients against.
      res.json(await messagingContacts(user, effectiveCompanyId));
    } catch (error) {
      console.error("Error fetching contacts", pgError(error)?.code);
      res.status(500).json({ message: "Failed to fetch contacts" });
    }
  });

  // Get all conversations for current user
  app.get('/api/messages/conversations', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      if (!canAccessMessaging(user)) {
        return res.status(403).json({ message: "Only parents and drivers can access messaging" });
      }

      // Infer company from linked children for parents without direct companyId
      let effectiveCompanyId = user.companyId;
      // Q257: no preference here; several schools → null → the user's own rows.
      if (user.role === 'parent' && !effectiveCompanyId) {
        effectiveCompanyId = inferParentCompanyId(await storage.getLinkedStudentsByParentId(userId));
      }

      const conversations = await storage.getConversationsForUser(userId, effectiveCompanyId || undefined);
      res.json(conversations);
    } catch (error) {
      console.error("Error fetching conversations:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch conversations" });
    }
  });

  // Get conversation with a specific user
  app.get('/api/messages/conversation/:recipientId', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      if (!canAccessMessaging(user)) {
        return res.status(403).json({ message: "Only parents and drivers can access messaging" });
      }

      // Infer company from linked children for parents without direct companyId
      let effectiveCompanyId = user.companyId;
      const { recipientId } = req.params;
      const { studentId } = req.query;

      // Q257: the recipient's school is preferred (a missing recipient → no
      // preference), so the pick never depends on row order.
      if (user.role === 'parent' && !effectiveCompanyId) {
        const recipient = await storage.getUser(recipientId);
        effectiveCompanyId = inferParentCompanyId(
          await storage.getLinkedStudentsByParentId(userId),
          recipient?.companyId,
        );
      }

      const messages = await storage.getConversation(userId, recipientId, studentId as string, effectiveCompanyId || undefined);
      
      // Mark messages as read
      await storage.markConversationAsRead(userId, recipientId, effectiveCompanyId || undefined);

      res.json(messages);
    } catch (error) {
      console.error("Error fetching conversation:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch conversation" });
    }
  });

  // Send a new message
  app.post('/api/messages', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      // A master admin (impersonating or not) never sends staff messages.
      // Checked before canAccessMessaging, any lookup or any write; reading
      // conversations while impersonating stays allowed.
      if (isMasterAdminUser(user)) {
        return res.status(403).json({ message: "Staff messages can't be sent while viewing a school" });
      }

      if (!canAccessMessaging(user)) {
        return res.status(403).json({ message: "Only parents and drivers can send messages" });
      }

      // Body shape (Q65). Never echo the body back.
      const parsed = sendMessageBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const tooLong = parsed.error.issues.some(i => i.path[0] === 'content' && i.code === 'too_big');
        const missing = parsed.error.issues.some(i => (i.path[0] === 'recipientId' || i.path[0] === 'content') && i.code !== 'too_big');
        return res.status(400).json({
          message: tooLong ? "Message is too long (5000 characters max)"
            : missing ? "Recipient and content are required"
            : "Invalid message",
        });
      }
      const { recipientId, content } = parsed.data;
      const studentId = parsed.data.studentId ?? null;

      // Infer company from linked children for parents without direct companyId
      let effectiveCompanyId = user.companyId;
      let senderLinkedStudents: Awaited<ReturnType<typeof storage.getLinkedStudentsByParentId>> | undefined;

      // Verify recipient is in the same company
      const recipient = await storage.getUser(recipientId);
      if (!recipient) {
        return res.status(404).json({ message: "Recipient not found" });
      }

      // Q257: the recipient's school is preferred, so the pick never depends
      // on row order; no linked child there → the exactly-one rule.
      if (user.role === 'parent' && !effectiveCompanyId) {
        senderLinkedStudents = await storage.getLinkedStudentsByParentId(userId);
        effectiveCompanyId = inferParentCompanyId(senderLinkedStudents, recipient.companyId);
      }

      // Same response as a missing recipient: never leak that the user exists
      // in another tenant. A null effective company matches nothing.
      if (!effectiveCompanyId) {
        return res.status(404).json({ message: "Recipient not found" });
      }
      // Q89: a NULL-company parent recipient is in the sender's company when ANY
      // linked child is a student of it (same clause as the contact list);
      // everyone else must have the sender's company.
      const recipientInCompany = recipient.role === 'parent' && !recipient.companyId
        ? await storage.isParentLinkedToCompany(recipientId, effectiveCompanyId)
        : recipient.companyId === effectiveCompanyId;
      if (!recipientInCompany) {
        return res.status(404).json({ message: "Recipient not found" });
      }
      // Q305: the recipient must be one of the sender's contacts (the same
      // list as GET /api/messages/contacts, in this effective company), so a
      // crafted id can't reach another route's parent, an admin or another
      // driver. Same 404 as a missing user; checked before any write or push.
      // An old thread with someone who is no longer a contact can be read
      // but not answered.
      const contacts = await messagingContacts(user, effectiveCompanyId);
      if (!contacts.some(c => c.id === recipientId)) {
        return res.status(404).json({ message: "Recipient not found" });
      }

      // Q65: a studentId must be a student of this company that the sender is
      // tied to (a parent's linked child, or on one of the driver's routes).
      // Every failure is the same 404, so nothing leaks about other schools.
      if (studentId) {
        const student = await storage.getStudentById(studentId);
        if (!student || student.companyId !== effectiveCompanyId) {
          return res.status(404).json({ message: "Student not found" });
        }
        let related = false;
        if (user.role === 'parent') {
          senderLinkedStudents ??= await storage.getLinkedStudentsByParentId(userId);
          related = senderLinkedStudents.some(s => s.id === student.id);
        } else if (isMessagingDriverRole(user.role) && student.routeId) {
          // Q71: the driver's assigned route counts too (like the driver
          // system-notification rule), still inside the company. Q300: a
          // Driver + Admin follows the same rule (its own routes only). Q306:
          // the assigned route counts only while on duty (an off-duty
          // leftover assignedRouteId falls through to the routes it drives).
          if (user.isOnDuty && student.routeId === user.assignedRouteId) {
            related = await isRouteInCompany(student.routeId, effectiveCompanyId);
          } else {
            const driverRoutes = await storage.getRoutesByDriverId(userId);
            related = driverRoutes.some(r => r.companyId === effectiveCompanyId && r.id === student.routeId);
          }
        }
        if (!related) {
          return res.status(404).json({ message: "Student not found" });
        }
      }

      const message = await storage.sendDirectMessage({
        senderId: userId,
        recipientId,
        content,
        studentId,
        companyId: effectiveCompanyId,
      });

      // Send push notification to recipient
      // First name + last initial only; never the email.
      // An impersonating master admin shows as "School staff", never by name.
      // Defence in depth: now unreachable, the isMasterAdminUser 403 above runs first.
      const senderName = ('_masterAdminImpersonating' in user && user._masterAdminImpersonating === true) ? 'School staff'
        : user.firstName
        ? `${user.firstName}${user.lastName ? ` ${user.lastName.charAt(0)}.` : ''}`
        : isMessagingDriverRole(user.role) ? 'Your driver'
        : user.role === 'parent' ? 'A parent'
        : 'School staff';
      // A push failure must not fail the request: the message is already saved.
      try {
        await pushToRecipients('message', effectiveCompanyId, [{ userId: recipientId, payload: messagePayload(senderName, user.id) }]);
      } catch (pushError) {
        console.error("Error sending message push", pgError(pushError)?.code);
      }

      res.json(message);
    } catch (error) {
      console.error("Error sending message", pgError(error)?.code);
      res.status(500).json({ message: "Failed to send message" });
    }
  });

  // Get unread message count
  app.get('/api/messages/unread-count', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      // Infer company from linked children for parents without direct companyId
      let effectiveCompanyId = user.companyId;
      // Q257: no preference here; several schools → null → the user's own rows.
      if (user.role === 'parent' && !effectiveCompanyId) {
        effectiveCompanyId = inferParentCompanyId(await storage.getLinkedStudentsByParentId(userId));
      }

      const count = await storage.getUnreadMessageCount(userId, effectiveCompanyId || undefined);
      res.json({ count });
    } catch (error) {
      console.error("Error fetching unread count:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch unread count" });
    }
  });

  // Mark a specific message as read
  app.patch('/api/messages/:messageId/read', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      // Only the recipient may mark a message read. Anyone else gets the same
      // 404 as a missing message (masks existence).
      const { messageId } = req.params;
      const updated = await storage.markMessageAsRead(messageId, userId);

      if (!updated) {
        return res.status(404).json({ message: "Message not found" });
      }

      res.json(updated);
    } catch (error) {
      console.error("Error marking message as read:", errorCode(error));
      res.status(500).json({ message: "Failed to mark message as read" });
    }
  });

  // ============ DRIVER LOCATION UPDATE ROUTES ============

  // Q129a: numbers, finite (plain z.number() lets NaN through). 0 is a real
  // coordinate (equator / prime meridian), so no truthiness check.
  // Q133: ranges. Coordinates are real-world bounds; speed ±999 keeps it inside
  // the numeric(5,2) column (±1000 overflowed and gave a 500).
  const updateLocationBodySchema = z.object({
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
    speed: z.number().finite().min(-999).max(999).optional(),
  });

  // Driver updates their bus location (GPS coordinates)
  app.post('/api/driver/update-location', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Only drivers can update location" });
      }

      // Q121: an off-duty driver must not broadcast GPS or flip the bus to on_route.
      // Defence-in-depth — the client already stops polling off duty. Own duty state,
      // so a plain refusal (no tenant-existence masking needed).
      if (!user.isOnDuty) {
        return res.status(403).json({ message: "Not on duty" });
      }

      const parsedBody = updateLocationBodySchema.safeParse(req.body);
      if (!parsedBody.success) {
        return res.status(400).json({ message: "Latitude and longitude are required" });
      }
      const { latitude, longitude, speed } = parsedBody.data;

      // Find the bus assigned to this driver (scoped to their company).
      const scope = companyScope(user);
      if (scope === null) {
        return res.status(400).json({ message: "No company assigned" });
      }
      // Q479: the driver's own bus, not the whole fleet (as since Q462).
      const driverBus = await storage.getBusByDriverId(userId, ownBusScope(user));

      if (!driverBus) {
        return res.status(400).json({ message: "No bus assigned to you. Please check in first." });
      }

      // Update the bus location
      const updatedBus = await storage.updateBusLocation(
        driverBus.id,
        latitude.toString(),
        longitude.toString(),
        // Q133: omitted → keep the stored speed; negative (iOS sends -2 for an
        // invalid GPS speed) → null, "unknown"; otherwise, 0 included, save it.
        speed === undefined ? undefined : speed < 0 ? null : speed.toString()
      );

      if (!updatedBus) {
        return res.status(500).json({ message: "Failed to update location" });
      }

      // Also update bus status to on_route if not already
      if (updatedBus.status !== 'on_route' && updatedBus.status !== 'emergency' && updatedBus.status !== 'maintenance') {
        await storage.updateBusStatus(driverBus.id, 'on_route');
      }

      res.json({ success: true, bus: updatedBus });
    } catch (error) {
      console.error("Error updating driver location:", errorCode(error));
      res.status(500).json({ message: "Failed to update location" });
    }
  });

  // Get current driver's assigned bus with location
  app.get('/api/driver/my-bus', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Only drivers can access this" });
      }

      // Find the bus assigned to this driver (scoped to their company).
      const scope = companyScope(user);
      if (scope === null) return res.json(null);
      // Q479: the driver's own bus, not the whole fleet (as since Q462).
      const driverBus = await storage.getBusByDriverId(userId, ownBusScope(user));

      res.json(driverBus || null);
    } catch (error) {
      console.error("Error fetching driver's bus:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch bus" });
    }
  });

  // ============ ROUTE STOP COMPLETION ROUTES ============

  const markStopCompletedBodySchema = z.object({
    routeStopId: z.string().min(1),
    routeId: z.string().min(1),
    stopSequence: z.unknown().optional(),
  });

  // Driver marks a stop as completed (arrived)
  app.post('/api/driver/mark-stop-completed', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Only drivers can mark stops" });
      }

      const parsedBody = markStopCompletedBodySchema.safeParse(req.body);
      if (!parsedBody.success) {
        return res.status(400).json({ message: "Route stop ID and route ID are required" });
      }
      const { routeStopId, routeId } = parsedBody.data;
      const stopSequence = (parsedBody.data.stopSequence as number) || 0;

      // Before anything else: the route must be the driver's assigned route and
      // in the caller's tenant, and the stop must belong to that route. Any
      // failure is a 404 with nothing written. Q114: on duty only (isOnDuty is
      // authoritative; a stale assignedRouteId after a failed reset is refused).
      if (!user.isOnDuty || routeId !== user.assignedRouteId) {
        logParentSkip('E1', !user.isOnDuty ? 'not_on_duty' : 'no_route', { companyId: user.companyId, driverId: user.id, routeId });
        return res.status(404).json({ message: "Route not found" });
      }
      const route = await storage.getRouteById(routeId);
      if (!route || !route.companyId || isOutsideCallerTenant(user, route.companyId)) {
        return res.status(404).json({ message: "Route not found" });
      }
      const routeCompanyId = route.companyId;
      const routeStop = await storage.getRouteStopById(routeStopId);
      if (!routeStop || routeStop.routeId !== routeId) {
        // Q387: the stop isn't on this route.
        logParentSkip('E1', 'no_stop', { companyId: routeCompanyId, routeId });
        return res.status(404).json({ message: "Stop not found" });
      }

      // Find the bus assigned to this driver (scoped to their company).
      const scope = companyScope(user);
      if (scope === null) {
        return res.status(400).json({ message: "No company assigned" });
      }
      // Q479: the driver's own bus, not the whole fleet (as since Q462).
      const driverBus = await storage.getBusByDriverId(userId, ownBusScope(user));

      if (!driverBus) {
        return res.status(400).json({ message: "No bus assigned. Please check in first." });
      }

      if (!user.companyId) {
        return res.status(400).json({ message: "No company assigned" });
      }

      const company = await storage.getCompanyById(routeCompanyId);
      const tz = companyZone(company?.timezone);

      // Mark the stop as completed. Q397: first (E1) is per day and run.
      const run = await currentRun(user, company?.timezone);
      const { completion, first } = await storage.markStopCompleted({
        routeStopId,
        routeId,
        driverId: userId,
        busId: driverBus.id,
        companyId: routeCompanyId,
        stopSequence,
        run,
      }, tz);

      // Q393a: the open trip (if any) gets its stop_arrive once, even when this
      // is not the first completion of the day (a PM trip).
      await appendToOpenTrip(user, 'stop_arrive', { routeStopId });

      // Notify parents of this route's students at this stop (one bulk insert).
      // A notify failure must not 500 after the completion was written.
      // Q393a decision A: in-app notices only on the first completion of the day.
      try {
        const recipients = await storage.getParentRecipientsForRouteEvent(routeCompanyId, routeId, { stopId: routeStopId });
        if (recipients.length === 0) logParentSkip('E1', 'no_recipients', { companyId: routeCompanyId, routeId, busId: driverBus.id }, tz);
        if (first && recipients.length > 0) {
          await storage.createSystemNotifications(recipients.map(r => ({
            companyId: routeCompanyId,
            senderId: userId,
            senderRole: 'driver' as const,
            recipientRole: 'parent' as const,
            recipientId: r.parentId,
            title: 'Bus Arrived at Stop',
            // Stop name, never the address (decision 3A).
            message: `The bus has arrived at ${routeStop.name?.trim() || 'your stop'} for ${r.firstName}`,
            type: 'info' as const,
          })));
        }
        // Push only for the first completion of this stop today.
        if (!first) logParentSkip('E1', 'already_sent', { companyId: routeCompanyId, routeId, busId: driverBus.id }, tz);
        if (first) {
          await pushToRecipients('stop_arrival', routeCompanyId, targetsPerParent(recipients, (names) => stopArrivalPayload(routeStop.name, names, routeStopId)));
        }
      } catch (notifyError) {
        console.error("Error sending stop notifications", pgError(notifyError)?.code);
      }

      res.json({ success: true, completion });
    } catch (error) {
      console.error("Error marking stop as completed:", errorCode(error));
      res.status(500).json({ message: "Failed to mark stop" });
    }
  });

  // ============ Q393a: TRIP RECORD ROUTES ============
  // Driver and driver_admin only: a master admin (impersonating or not) gets
  // 403 (isDriverRole lets master_admin through, so it is refused by name).

  // The caller as a trip driver, or null after a 403.
  async function tripDriverCaller(req: any, res: any): Promise<User | null> {
    const user = await getCaller(req);
    if (!user || !isDriverRole(user.role) || isMasterAdminUser(user)) {
      res.status(403).json({ message: "Only drivers can record trips" });
      return null;
    }
    return user;
  }

  // The mark-stop-completed guards: on duty, the assigned route, the route in
  // the caller's company. null = answer 404.
  async function tripDriverRoute(user: User, routeId: string) {
    if (!user.isOnDuty || routeId !== user.assignedRouteId) return null;
    const route = await storage.getRouteById(routeId);
    if (!route || !route.companyId || isOutsideCallerTenant(user, route.companyId)) return null;
    return { ...route, companyId: route.companyId };
  }

  // The caller's own trip in the caller's company, with its events; null = 404.
  async function callerTrip(user: User, tripId: string) {
    const found = await storage.getTripWithEvents(tripId);
    if (!found || found.trip.driverId !== user.id) return null;
    if (!user.companyId || found.trip.companyId !== user.companyId) return null;
    return found;
  }

  async function tripDtoById(tripId: string): Promise<TripDto | null> {
    const found = await storage.getTripWithEvents(tripId);
    return found ? toTripDto(found.trip, found.events) : null;
  }

  const startTripBodySchema = z.object({
    routeId: z.string().min(1),
    run: z.enum(['am', 'pm']),
  }).strict();

  app.post('/api/driver/trips/start', isAuthenticated, async (req: any, res) => {
    try {
      const user = await tripDriverCaller(req, res);
      if (!user) return;
      const parsed = startTripBodySchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ code: 'BAD_INPUT', message: "Route and run are required" });
      const { routeId, run } = parsed.data;
      const route = await tripDriverRoute(user, routeId);
      if (!route) return res.status(404).json({ message: "Route not found" });

      // Q393h: no silent UTC day (it could auto-close today's trip).
      const company = await storage.getCompanyById(route.companyId);
      if (!company) {
        logTripFailure('start', 'no_company');
        return res.status(500).json({ message: "Failed to start the trip" });
      }
      const bus = await storage.getBusByDriverId(user.id, ownBusScope(user));
      const started = await storage.startTrip({
        companyId: route.companyId,
        driverId: user.id,
        driverName: tripPersonName(user),
        busId: bus?.id ?? null,
        busNumber: bus?.busNumber ? bus.busNumber.slice(0, 50) : null,
        routeId,
        routeName: route.name ? route.name.slice(0, 200) : null,
        run,
        localDate: tripLocalDate(company.timezone),
      });
      if (!started) {
        logTripFailure('start', 'no_result');
        return res.status(500).json({ message: "Failed to start the trip" });
      }
      const trip = await tripDtoById(started.trip.id);
      if (!trip) return res.status(500).json({ message: "Failed to start the trip" });
      if (started.result === 'open') {
        return res.status(409).json({ code: 'TRIP_OPEN', message: "A trip is already open", trip });
      }
      res.status(201).json({ trip });
    } catch (error) {
      logTripFailure('start', errorCode(error));
      res.status(500).json({ message: "Failed to start the trip" });
    }
  });

  // Q393f H2: a DELIBERATE exemption, like children-checked. NO on-duty and NO
  // assignedRouteId check: a driver whose route changed mid-trip (or who is
  // clocking off) must still see the trip to tick the child check. Its guards:
  // driver / driver_admin role (a master admin gets 403, tripDriverCaller), the
  // caller's OWN trip and the caller's company (todaysOpenTrip). Only TODAY's
  // open trip is current (I1).
  app.get('/api/driver/trips/current', isAuthenticated, async (req: any, res) => {
    try {
      const user = await tripDriverCaller(req, res);
      if (!user) return;
      const read = await todaysOpenTrip(user);
      if (!read) return res.status(500).json({ message: "Failed to load the trip" });
      // Q397 (D2): the run the server files shift actions under: with no open
      // trip, the clock in the company zone (before 12:00 = am).
      // Q416: `today` is the school's calendar day (the caller's company zone),
      // so the Run tab never compares a trip's day with the phone's date.
      // Q421: the company todaysOpenTrip already read is reused (one read per
      // request); it is read here only when the helper didn't.
      if (!read.trip) {
        const company = read.company ?? (user.companyId ? await storage.getCompanyById(user.companyId) : null);
        const zone = companyZone(company?.timezone);
        return res.json({ trip: null, currentRun: runForTime(zone), today: tripLocalDate(zone) });
      }
      const trip = await tripDtoById(read.trip.id);
      // Q395a: an open trip whose events can't be read is an error, not "no trip".
      if (!trip) {
        logTripFailure('current', 'no_result');
        return res.status(500).json({ message: "Failed to load the trip" });
      }
      // Q397: with an open trip, its run. Q421: an open trip always comes with
      // the company todaysOpenTrip read.
      const company = read.company;
      res.json({ trip, currentRun: read.trip.run === 'pm' ? 'pm' : 'am', today: tripLocalDate(companyZone(company?.timezone)) });
    } catch (error) {
      logTripFailure('current', errorCode(error));
      res.status(500).json({ message: "Failed to load the trip" });
    }
  });

  const stopSkipBodySchema = z.object({
    routeId: z.string().min(1),
    routeStopId: z.string().min(1).optional(),
    schoolId: z.string().min(1).optional(),
  }).strict().refine((b) => (b.routeStopId ? 1 : 0) + (b.schoolId ? 1 : 0) === 1);

  // Decision H: "Skip this stop today". Saved in the trip record only: no
  // parent push, no notices.
  app.post('/api/driver/stop-skip', isAuthenticated, async (req: any, res) => {
    try {
      const user = await tripDriverCaller(req, res);
      if (!user) return;
      const parsed = stopSkipBodySchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ code: 'BAD_INPUT', message: "A route and one stop or school are required" });
      const { routeId, routeStopId, schoolId } = parsed.data;
      const route = await tripDriverRoute(user, routeId);
      if (!route) return res.status(404).json({ message: "Route not found" });

      let placeName: string | null = null;
      let plannedOrder: number | null = null;
      if (routeStopId) {
        const stop = await storage.getRouteStopById(routeStopId);
        if (!stop || stop.routeId !== routeId) return res.status(404).json({ message: "Stop not found" });
        placeName = stop.name;
        plannedOrder = stop.order;
      } else if (schoolId) {
        if (!(await isSchoolOnRoute(route, schoolId))) return res.status(404).json({ message: "School not found" });
        placeName = (await storage.getSchoolById(schoolId))?.name ?? null;
      }

      // Q393f: only today's open trip (I1), and only when it is on this route
      // (M1: the place was checked against routeId above).
      const read = await todaysOpenTrip(user);
      if (!read) return res.status(500).json({ message: "Failed to skip the stop" });
      const open = read.trip;
      if (!open || open.companyId !== route.companyId) {
        return res.status(409).json({ code: 'NO_TRIP', message: "Tap Leave homebase first" });
      }
      // Q395a: today's open trip is on another route.
      if (open.routeId !== routeId) {
        return res.status(409).json({ code: 'TRIP_OTHER_ROUTE', message: "Your open trip is on another route. Do the bus check and Arrived at Homebase first." });
      }
      const eventType = routeStopId ? 'stop_skip' : 'school_skip';
      const place = routeStopId ? { routeStopId } : { schoolId };
      const added = await storage.addTripEventOnce(open.id, eventType, place, {
        placeName: placeName ? placeName.slice(0, 200) : null,
        plannedOrder,
        recordedById: user.id,
        recordedByName: tripPersonName(user),
        source: 'tap',
      });
      if (!added || added.result === 'not_found') {
        logTripFailure(eventType, 'no_result');
        return res.status(500).json({ message: "Failed to skip the stop" });
      }
      // Q393l: the trip closed in between: like no open trip.
      if (added.result === 'not_open') {
        return res.status(409).json({ code: 'NO_TRIP', message: "Tap Leave homebase first" });
      }
      if (added.result === 'added') return res.json({ event: toTripEventDto(added.event) });
      // A repeat tap: the event that is already there.
      const found = await storage.getTripWithEvents(open.id);
      const existing = found?.events.find(e => e.eventType === eventType
        && (routeStopId ? e.routeStopId === routeStopId : e.schoolId === schoolId));
      if (!existing) return res.status(500).json({ message: "Failed to skip the stop" });
      res.json({ event: toTripEventDto(existing) });
    } catch (error) {
      logTripFailure('stop_skip', errorCode(error));
      res.status(500).json({ message: "Failed to skip the stop" });
    }
  });

  const stopDepartureBodySchema = z.object({
    routeStopId: z.string().min(1),
    routeId: z.string().min(1),
  }).strict();

  // Decision B: the bus left a pickup stop. The time is saved; no push, no notices.
  app.post('/api/driver/stop-departure', isAuthenticated, async (req: any, res) => {
    try {
      const user = await tripDriverCaller(req, res);
      if (!user) return;
      const parsed = stopDepartureBodySchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ code: 'BAD_INPUT', message: "Route stop ID and route ID are required" });
      const { routeStopId, routeId } = parsed.data;
      const route = await tripDriverRoute(user, routeId);
      if (!route) return res.status(404).json({ message: "Route not found" });
      const stop = await storage.getRouteStopById(routeStopId);
      if (!stop || stop.routeId !== routeId) return res.status(404).json({ message: "Stop not found" });

      // Q393l: no silent UTC day.
      const company = await storage.getCompanyById(route.companyId);
      if (!company) {
        logTripFailure('stop_departure', 'no_company');
        return res.status(500).json({ message: "Failed to record the departure" });
      }
      // Q397: only this run's arrival can be departed.
      const run = await currentRun(user, company.timezone);
      const result = await storage.markStopDeparted(routeStopId, routeId, user.id, companyZone(company.timezone), run);
      if (!result) {
        logTripFailure('stop_departure', 'no_result');
        return res.status(500).json({ message: "Failed to record the departure" });
      }
      if (result === 'not_arrived') return res.status(409).json({ code: 'NOT_ARRIVED', message: "Not arrived yet" });
      await appendToOpenTrip(user, 'stop_depart', { routeStopId });
      res.json({ success: true, result });
    } catch (error) {
      logTripFailure('stop_departure', errorCode(error));
      res.status(500).json({ message: "Failed to record the departure" });
    }
  });

  // I3: "I walked the bus and no child is on board". The caller's own open
  // trip in the caller's company. Deliberately NO on-duty or assignedRouteId
  // check: a mid-trip route change must never trap the driver (I3 blocks both
  // homebase and going off duty).
  app.post('/api/driver/trips/:id/children-checked', isAuthenticated, async (req: any, res) => {
    try {
      const user = await tripDriverCaller(req, res);
      if (!user) return;
      const found = await storage.getTripWithEvents(String(req.params.id));
      if (!found || found.trip.driverId !== user.id) return res.status(404).json({ message: "Trip not found" });
      if (!user.companyId || found.trip.companyId !== user.companyId) return res.status(404).json({ message: "Trip not found" });
      // Q393f I1: only a trip of today can get the check.
      const company = await storage.getCompanyById(found.trip.companyId);
      if (!company) return res.status(500).json({ message: "Failed to save the check" });
      if (found.trip.localDate !== tripLocalDate(company.timezone)) {
        return res.status(409).json({ code: 'NOT_TODAY', message: "Only a trip of today can get the check" });
      }
      const checked = await storage.markChildrenChecked(found.trip.id, { id: user.id, name: tripPersonName(user) });
      if (!checked) {
        logTripFailure('children_checked', 'no_result');
        return res.status(500).json({ message: "Failed to save the check" });
      }
      if (checked.result === 'not_found') return res.status(404).json({ message: "Trip not found" });
      if (checked.result === 'not_open') return res.status(409).json({ code: 'TRIP_NOT_OPEN', message: "This trip is closed" });
      const trip = await tripDtoById(found.trip.id);
      if (!trip) return res.status(500).json({ message: "Failed to save the check" });
      res.json({ trip });
    } catch (error) {
      logTripFailure('children_checked', errorCode(error));
      res.status(500).json({ message: "Failed to save the check" });
    }
  });

  const adminCloseTripBodySchema = z.object({
    reason: z.string().trim().min(3).max(200),
  }).strict();

  // 5b: the office closes a trip when the driver's phone died. The trip
  // becomes incomplete with an admin_fix auto_closed event and the reason.
  app.post('/api/admin/trips/:id/close', isAuthenticated, async (req: any, res) => {
    try {
      const user = await getCaller(req);
      if (!user || (user.role !== 'admin' && user.role !== 'driver_admin') || isMasterAdminUser(user)) {
        return res.status(403).json({ message: "Admins only" });
      }
      const parsed = adminCloseTripBodySchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ code: 'BAD_INPUT', message: "A reason of 3 to 200 characters is required" });
      const found = await storage.getTripWithEvents(String(req.params.id));
      if (!found || !user.companyId || found.trip.companyId !== user.companyId) {
        return res.status(404).json({ message: "Trip not found" });
      }
      // Q393f: a Driver + Admin never closes their OWN trip (that would skip
      // the child check); another admin closes it.
      if (found.trip.driverId === user.id) {
        return res.status(403).json({ message: "Another admin must close your own trip" });
      }
      const closed = await storage.closeTripIncomplete(found.trip.id, { id: user.id, name: tripPersonName(user) }, parsed.data.reason);
      if (!closed) {
        logTripFailure('admin_close', 'no_result');
        return res.status(500).json({ message: "Failed to close the trip" });
      }
      if (closed.result === 'not_found') return res.status(404).json({ message: "Trip not found" });
      if (closed.result !== 'closed') return res.status(409).json({ code: 'TRIP_NOT_OPEN', message: "This trip is already closed" });
      const trip = await tripDtoById(found.trip.id);
      if (!trip) return res.status(500).json({ message: "Failed to close the trip" });
      res.json({ trip });
    } catch (error) {
      logTripFailure('admin_close', errorCode(error));
      res.status(500).json({ message: "Failed to close the trip" });
    }
  });

  // ---- Q393r1: office trip reports ----

  // R-A read rule: admin and driver_admin of the company; a master admin only
  // while impersonating it. null = already answered (403 or 500).
  async function tripReportReader(req: any, res: any): Promise<{ companyId: string; zone: string } | null> {
    const user = await getCaller(req);
    if (user && isUnscopedMaster(user)) {
      res.status(403).json({ message: "Pick a school first" });
      return null;
    }
    const scope = user ? companyScope(user) : null;
    const reader = !!user && (user.role === 'admin' || user.role === 'driver_admin' || isMasterAdminUser(user));
    if (!reader || typeof scope !== 'string') {
      res.status(403).json({ message: "Admins only" });
      return null;
    }
    const company = await storage.getCompanyById(scope);
    if (!company) {
      logTripFailure('reports', 'no_company');
      res.status(500).json({ message: "Failed to load the trips" });
      return null;
    }
    return { companyId: scope, zone: companyZone(company.timezone) };
  }

  app.get('/api/reports/trips', isAuthenticated, async (req: any, res) => {
    try {
      const reader = await tripReportReader(req, res);
      if (!reader) return;
      const date = reportDate(req.query.date);
      if (!date) return res.status(400).json({ code: 'BAD_INPUT', message: "A date (YYYY-MM-DD) is required" });
      const filters = tripFilters(req.query);
      if (!filters) return res.status(400).json({ code: 'BAD_INPUT', message: "Bad bus or driver filter" });
      const list = await storage.getTripsForCompanyDay(reader.companyId, date, filters);
      // Q393p1: one query for every event of the listed trips (the effective
      // times and the changed flag both come from them).
      const events = list ? await storage.getEventsForTrips(list.map((t) => t.id)) : null;
      if (!list || !events) {
        logTripFailure('reports_list', 'no_result');
        return res.status(500).json({ message: "Failed to load the trips" });
      }
      res.setHeader('Cache-Control', 'no-store');
      const byTrip = new Map<string, TripEvent[]>();
      for (const e of events) {
        const rows = byTrip.get(e.tripId);
        if (rows) rows.push(e);
        else byTrip.set(e.tripId, [e]);
      }
      res.json({ timezone: reader.zone, trips: list.map((t) => toTripListItem(t, byTrip.get(t.id) ?? [])) });
    } catch (error) {
      logTripFailure('reports_list', errorCode(error));
      res.status(500).json({ message: "Failed to load the trips" });
    }
  });

  // One row per event of the day's trips; no database ids. Registered before
  // the :id route (a different path anyway: trips.csv has no slash).
  app.get('/api/reports/trips.csv', isAuthenticated, async (req: any, res) => {
    try {
      const reader = await tripReportReader(req, res);
      if (!reader) return;
      const date = reportDate(req.query.date);
      if (!date) return res.status(400).json({ code: 'BAD_INPUT', message: "A date (YYYY-MM-DD) is required" });
      // Q399a3 (T6): the CSV downloads what the screen shows: the same bus and
      // driver filters as the list, only narrowing inside the reader's company.
      const filters = tripFilters(req.query);
      if (!filters) return res.status(400).json({ code: 'BAD_INPUT', message: "Bad bus or driver filter" });
      const list = await storage.getTripsForCompanyDay(reader.companyId, date, filters);
      const events = list ? await storage.getEventsForTrips(list.map((t) => t.id)) : null;
      if (!list || !events) {
        logTripFailure('reports_csv', 'no_result');
        return res.status(500).json({ message: "Failed to load the trips" });
      }
      const body = buildTripCsv(list, events, reader.zone);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="trips-${date}.csv"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(body);
    } catch (error) {
      logTripFailure('reports_csv', errorCode(error));
      res.status(500).json({ message: "Failed to load the trips" });
    }
  });

  app.get('/api/reports/trips/:id', isAuthenticated, async (req: any, res) => {
    try {
      const reader = await tripReportReader(req, res);
      if (!reader) return;
      const found = await storage.getTripWithEvents(String(req.params.id));
      if (!found || found.trip.companyId !== reader.companyId) {
        return res.status(404).json({ message: "Trip not found" });
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        timezone: reader.zone,
        trip: toTripListItem(found.trip, found.events),
        events: found.events.map(toTripEventItem),
      });
    } catch (error) {
      logTripFailure('reports_detail', errorCode(error));
      res.status(500).json({ message: "Failed to load the trip" });
    }
  });

  const fixTripEventBodySchema = z.object({
    replacesEventId: z.string().min(1),
    occurredAt: z.string().datetime({ offset: true }).optional(),
    remove: z.literal(true).optional(),
    reason: z.string().trim().min(3).max(200),
  }).strict().refine((b) => (b.occurredAt ? 1 : 0) + (b.remove ? 1 : 0) === 1);

  // "Fix a time": the office adds ONE admin_fix row that replaces an event of
  // this trip (a new time, or void = removed). The original row is never
  // changed (add-only, decision K).
  app.post('/api/admin/trips/:id/events', isAuthenticated, async (req: any, res) => {
    try {
      const user = await getCaller(req);
      if (!user || (user.role !== 'admin' && user.role !== 'driver_admin') || isMasterAdminUser(user)) {
        return res.status(403).json({ message: "Admins only" });
      }
      const parsed = fixTripEventBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ code: 'BAD_INPUT', message: "An event, a new time or remove, and a reason of 3 to 200 characters are required" });
      }
      const { replacesEventId, remove, reason } = parsed.data;
      const found = await storage.getTripWithEvents(String(req.params.id));
      if (!found || !user.companyId || found.trip.companyId !== user.companyId) {
        return res.status(404).json({ message: "Trip not found" });
      }
      // Like the admin close: a Driver + Admin never fixes their OWN trip.
      if (found.trip.driverId === user.id) {
        return res.status(403).json({ message: "Another admin must fix your own trip" });
      }
      const original = found.events.find((e) => e.id === replacesEventId);
      if (!original) return res.status(404).json({ message: "Event not found" });
      if (!isTripEventType(original.eventType)) {
        logTripFailure('admin_fix', 'bad_type');
        return res.status(500).json({ message: "Failed to fix the time" });
      }
      // Q393n1 (decision F): only the allow-listed types, never a fix itself.
      if (!FIXABLE_EVENT_TYPES.includes(original.eventType) || original.source === 'admin_fix') {
        return res.status(409).json({ code: 'NOT_FIXABLE', message: "This event can't be changed" });
      }

      let occurredAt = original.occurredAt;
      if (parsed.data.occurredAt) {
        const company = await storage.getCompanyById(found.trip.companyId);
        if (!company) {
          logTripFailure('admin_fix', 'no_company');
          return res.status(500).json({ message: "Failed to fix the time" });
        }
        const at = new Date(parsed.data.occurredAt);
        if (at.getTime() > Date.now() || tripLocalDate(company.timezone, at) !== found.trip.localDate) {
          return res.status(400).json({ code: 'TIME_OUTSIDE_TRIP', message: "The time must be on the trip's day and not in the future" });
        }
        // Q399a1: a fixed start stays before the (effective) end and a fixed
        // end after the start. An open trip (no end) may move its start.
        if (!remove && (original.eventType === 'depart_homebase' || original.eventType === 'arrive_homebase')) {
          const t = effectiveTripTimes(found.trip, found.events);
          const badOrder = original.eventType === 'depart_homebase'
            ? !!t.endedAt && at.getTime() >= t.endedAt.getTime()
            : at.getTime() <= t.startedAt.getTime();
          if (badOrder) {
            return res.status(400).json({ code: 'TIME_ORDER', message: "The start must be before the end" });
          }
        }
        occurredAt = at;
      }

      // Q393n1: under the trip lock: the same fix twice gives the first row,
      // and at most 100 fixes per trip.
      const added = await storage.addTripEventGuarded(found.trip.id, found.trip.companyId, remove ? 'void' : original.eventType, {
        routeStopId: original.routeStopId,
        schoolId: original.schoolId,
        placeName: original.placeName,
        plannedOrder: original.plannedOrder,
        occurredAt,
        recordedById: user.id,
        recordedByName: tripPersonName(user),
        source: 'admin_fix',
        reason,
        replacesEventId: original.id,
      });
      if (!added) {
        logTripFailure('admin_fix', 'no_result');
        return res.status(500).json({ message: "Failed to fix the time" });
      }
      if (added.result === 'too_many') {
        return res.status(409).json({ code: 'TOO_MANY', message: "Too many fixes on this trip" });
      }
      if (added.result === 'duplicate') return res.json({ event: toTripEventItem(added.event) });
      res.status(201).json({ event: toTripEventItem(added.event) });
    } catch (error) {
      logTripFailure('admin_fix', errorCode(error));
      res.status(500).json({ message: "Failed to fix the time" });
    }
  });

  const LATE_EVENT_TYPES = ['stop_arrive', 'stop_depart', 'stop_skip', 'school_arrive', 'school_depart', 'school_skip'] as const;
  const lateEventBodySchema = z.object({
    eventType: z.enum(LATE_EVENT_TYPES),
    routeStopId: z.string().min(1).optional(),
    schoolId: z.string().min(1).optional(),
    occurredAt: z.string().datetime({ offset: true }),
    reason: z.string().trim().min(3).max(200),
  }).strict().refine((b) => b.eventType.startsWith('stop_')
    ? !!b.routeStopId && !b.schoolId
    : !!b.schoolId && !b.routeStopId);

  // I4: the driver adds a missed time the same (company) day, with a reason.
  // Added as a new row (source late_driver); nothing is overwritten.
  app.post('/api/driver/trips/:id/late-event', isAuthenticated, async (req: any, res) => {
    try {
      const user = await tripDriverCaller(req, res);
      if (!user) return;
      const parsed = lateEventBodySchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ code: 'BAD_INPUT', message: "Event, place, time and a reason of 3 to 200 characters are required" });
      const { eventType, routeStopId, schoolId, occurredAt, reason } = parsed.data;
      if (!user.isOnDuty) return res.status(404).json({ message: "Trip not found" });
      const found = await callerTrip(user, String(req.params.id));
      if (!found) return res.status(404).json({ message: "Trip not found" });
      const { trip } = found;
      // Q393f H1: only a trip of the caller's assigned route.
      if (trip.routeId !== user.assignedRouteId) return res.status(404).json({ message: "Trip not found" });

      const company = await storage.getCompanyById(trip.companyId);
      if (!company) {
        logTripFailure('late_event', 'no_company');
        return res.status(500).json({ message: "Failed to add the time" });
      }
      if (trip.localDate !== tripLocalDate(company.timezone)) {
        return res.status(409).json({ code: 'NOT_TODAY', message: "Only a trip of today can get a missed time" });
      }
      // Q393h: a closed trip of today may still get a missed time (I4), but
      // only inside the trip: from its start to its end (now while open).
      // Q393l: a trip that is not open and has no end time (old rows) gets none.
      if (trip.status !== 'open' && !trip.endedAt) {
        return res.status(409).json({ code: 'NOT_OPEN', message: "This trip has no end time" });
      }
      const at = new Date(occurredAt);
      const endMs = trip.endedAt ? trip.endedAt.getTime() : Date.now();
      if (at.getTime() < trip.startedAt.getTime() || at.getTime() > endMs) {
        return res.status(400).json({ code: 'TIME_OUTSIDE_TRIP', message: "The time must be between the trip start and its end" });
      }

      // The place must be on the trip's route.
      const route = await storage.getRouteById(trip.routeId);
      if (!route || !route.companyId || isOutsideCallerTenant(user, route.companyId)) {
        return res.status(404).json({ message: "Route not found" });
      }
      let placeName: string | null = null;
      let plannedOrder: number | null = null;
      if (routeStopId) {
        const stop = await storage.getRouteStopById(routeStopId);
        if (!stop || stop.routeId !== trip.routeId) return res.status(404).json({ message: "Stop not found" });
        placeName = stop.name;
        plannedOrder = stop.order;
      } else if (schoolId) {
        if (!(await isSchoolOnRoute({ ...route, companyId: route.companyId }, schoolId))) {
          return res.status(404).json({ message: "School not found" });
        }
        placeName = (await storage.getSchoolById(schoolId))?.name ?? null;
      }

      // Q393l/Q393n1: at most 100 missed times per trip, counted and written
      // under the trip lock (parallel posts can't pass the cap).
      const added = await storage.addTripEventGuarded(trip.id, trip.companyId, eventType, {
        routeStopId: routeStopId ?? null,
        schoolId: schoolId ?? null,
        placeName: placeName ? placeName.slice(0, 200) : null,
        plannedOrder,
        occurredAt: at,
        recordedById: user.id,
        recordedByName: tripPersonName(user),
        source: 'late_driver',
        reason,
      });
      if (!added) {
        logTripFailure('late_event', 'no_result');
        return res.status(500).json({ message: "Failed to add the time" });
      }
      if (added.result === 'too_many') {
        return res.status(409).json({ code: 'TOO_MANY', message: "Too many missed times on this trip" });
      }
      res.status(201).json({ event: toTripEventDto(added.event) });
    } catch (error) {
      logTripFailure('late_event', errorCode(error));
      res.status(500).json({ message: "Failed to add the time" });
    }
  });

  // Get today's completed stops for a route
  app.get('/api/routes/:routeId/completed-stops', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }
      const user = await getCaller(req);
      if (!user) {
        return res.status(401).json({ message: "Unauthorized" });
      }
      // Q503: a staff list; a parent is refused before the route is read
      // (parents use /api/parent/stop-progress).
      if (user.role === 'parent') {
        return res.status(403).json({ message: "Unauthorized - staff only" });
      }
      const { routeId } = req.params;

      // Tenant scope on URL-supplied routeId — without this, any logged-in
      // user could read any tenant's stop completions. 404 (not 403) masks
      // existence so probing for valid routeIds doesn't leak.
      const route = await storage.getRouteById(routeId);
      if (!route) {
        return res.status(404).json({ message: "Route not found" });
      }
      if (isOutsideCallerTenant(user, route.companyId)) {
        return res.status(404).json({ message: "Route not found" });
      }

      const company = user.companyId ? await storage.getCompanyById(user.companyId) : null;
      const tz = companyZone(company?.timezone);
      const completedStops = await storage.getTodayCompletedStops(routeId, tz);
      res.json(completedStops);
    } catch (error) {
      console.error("Error fetching completed stops:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch completed stops" });
    }
  });

  // Get stop progress for parent's child (how many stops away)
  app.get('/api/parent/stop-progress/:studentId', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Only parents can access this" });
      }

      const { studentId } = req.params;
      
      // Verify parent has access to this student (Q173-1: in the parent's
      // company; a miss is 404, masking existence)
      const linkedStudents = await getParentChildren(user);
      const student = linkedStudents.find(s => s.id === studentId);
      if (!student) {
        return res.status(404).json({ message: "Student not found" });
      }

      // Get student's route
      if (!student.routeId) {
        return res.json({ hasRoute: false, message: "Student not assigned to a route" });
      }
      // Q56b (d): the route must be in the student's company (fail closed: a
      // missing route, a route with no company or a NULL-company student gets
      // the same "no route" reply, which masks a foreign route).
      const route = await storage.getRouteById(student.routeId);
      if (!route || !route.companyId || route.companyId !== student.companyId) {
        return res.json({ hasRoute: false, message: "Student not assigned to a route" });
      }

      // Get all route stops
      const routeStops = await storage.getStopsByRouteId(student.routeId);
      
      // Find the student's stop
      const studentStop = routeStops.find((stop: any) => stop.id === student.stopId);
      if (!studentStop) {
        return res.json({ hasRoute: true, hasStop: false, message: "Student not assigned to a stop" });
      }

      // Get completed stops today. Q56b: the day is the school's (the route's
      // company zone), never the parent's own: a NULL-company parent reaches
      // the child by link. One zone for the completions, the trip day and the
      // clock fallback.
      const routeCompany = await storage.getCompanyById(route.companyId);
      const tz = companyZone(routeCompany?.timezone);
      // Q397: only the run under way now, so the PM "stops away" never counts
      // the morning's stops. Q399a1: the run of the open trip on the student's
      // route today (in the route's company), else the clock (before 12:00
      // local = am).
      const tripRun = await storage.getOpenTripRunForRoute(student.routeId, route.companyId, tripLocalDate(tz));
      const run = tripRun ?? runForTime(tz);
      const completedStops = await storage.getTodayCompletedStops(student.routeId, tz, run);
      const lastCompleted = await storage.getLastCompletedStop(student.routeId, tz, run);

      // Find student's stop sequence
      const studentStopIndex = routeStops.findIndex((s: any) => s.id === student.stopId);
      const lastCompletedIndex = lastCompleted 
        ? routeStops.findIndex((s: any) => s.id === lastCompleted.routeStopId)
        : -1;

      // Check if bus has arrived at this stop
      const hasArrived = completedStops.some(cs => cs.routeStopId === student.stopId);
      
      // Calculate stops away
      const stopsAway = hasArrived ? 0 : Math.max(0, studentStopIndex - lastCompletedIndex - 1);

      res.json({
        hasRoute: true,
        hasStop: true,
        studentStopId: student.stopId,
        studentStopAddress: studentStop.address,
        studentStopSequence: studentStopIndex + 1,
        totalStops: routeStops.length,
        completedStopsCount: completedStops.length,
        stopsAway,
        hasArrived,
        lastCompletedStopId: lastCompleted?.routeStopId,
      });
    } catch (error) {
      console.error("Error fetching stop progress", pgError(error)?.code);
      res.status(500).json({ message: "Failed to fetch stop progress" });
    }
  });

  // ============ BLUETOOTH CHECK-IN ROUTES ============

  // Parent enables check-in for a student (broadcasts student ID)
  app.post('/api/check-in/enable', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Only parents can enable check-in" });
      }

      const { studentId, deviceId } = req.body;
      if (!studentId || !deviceId) {
        return res.status(400).json({ message: "Student ID and device ID are required" });
      }

      // Verify parent has access to this student (a link row only, Q192;
      // Q173-1: in the parent's company)
      const myChildren = await getParentChildren(user);
      const student = myChildren.find(s => s.id === studentId);
      if (!student) {
        return res.status(404).json({ message: "Student not found" });
      }

      const effectiveCompanyId = student.companyId || user.companyId;
      const company = effectiveCompanyId ? await storage.getCompanyById(effectiveCompanyId) : null;
      const tz = companyZone(company?.timezone);
      const checkIn = await storage.enableStudentCheckIn(studentId, userId, deviceId, effectiveCompanyId || undefined, tz);
      // Q280: never the raw row (parentId, driverId, deviceId).
      res.json(parentCheckInView(checkIn, userId));
    } catch (error) {
      console.error("Error enabling check-in", pgError(error)?.code);
      res.status(500).json({ message: "Failed to enable check-in" });
    }
  });

  // Parent disables/resets check-in for a student
  app.post('/api/check-in/disable', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Only parents can disable check-in" });
      }

      const { studentId } = req.body;
      if (!studentId) {
        return res.status(400).json({ message: "Student ID is required" });
      }

      // Verify parent has access to this student (a link row only, Q192;
      // Q173-1: in the parent's company)
      const myChildren = await getParentChildren(user);
      const student = myChildren.find(s => s.id === studentId);
      if (!student) {
        return res.status(404).json({ message: "Student not found" });
      }

      const effectiveCompanyId = student.companyId || user.companyId;
      const company = effectiveCompanyId ? await storage.getCompanyById(effectiveCompanyId) : null;
      const tz = companyZone(company?.timezone);
      await storage.disableStudentCheckIn(studentId, tz);
      res.json({ success: true, message: "Check-in disabled" });
    } catch (error) {
      console.error("Error disabling check-in", pgError(error)?.code);
      res.status(500).json({ message: "Failed to disable check-in" });
    }
  });

  // Get check-in status for parent's children
  app.get('/api/check-in/status', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Only parents can view check-in status" });
      }

      try {
        // Get all children linked to this parent (links only, Q192), in the
        // parent's company (Q173-1)
        const myChildren = await getParentChildren(user);

        // Get check-ins for all children (by studentId, not just parentId).
        // Q56b: each child by its own school's day.
        const allCheckIns = await readByChildCompany(user, myChildren, (ids, tz) => storage.getTodayCheckInsForStudents(ids, tz));
        
        // Q280: never the raw rows (a co-guardian's parentId, the driverId, deviceId).
        res.json(allCheckIns.map((c) => parentCheckInView(c, userId)));
        return;
      } catch {
        // If no check-ins or error, return empty array
        res.json([]);
        return;
      }
    } catch (error) {
      console.error("Error fetching check-in status", pgError(error)?.code);
      res.status(500).json({ message: "Failed to fetch check-in status" });
    }
  });

  // Parent endpoint to get driver-marked attendance for their children
  app.get('/api/parent/children-attendance', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Only parents can view attendance" });
      }

      // Get all children linked to this parent (links only, Q192), in the
      // parent's company (Q173-1)
      const myChildren = await getParentChildren(user);

      // Get driver-marked attendance for all children, each by its own
      // school's calendar day (Q56b) so a late evening still reads as today.
      const attendance = await readByChildCompany(user, myChildren, (ids, tz) => storage.getTodaysAttendanceForStudents(ids, tz));
      
      // Q280: never the raw rows (driverId, notes).
      res.json(attendance.map(parentAttendanceView));
    } catch (error) {
      console.error("Error fetching children attendance", pgError(error)?.code);
      res.status(500).json({ message: "Failed to fetch attendance" });
    }
  });

  // Parent sets check-in status for their child
  app.post('/api/parent/set-check-in', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user || !isParentRole(user.role)) {
        return res.status(403).json({ message: "Only parents can set check-in status" });
      }

      const { studentId, status } = req.body;
      if (!studentId || !status) {
        return res.status(400).json({ message: "Student ID and status are required" });
      }

      if (!['riding', 'not_riding'].includes(status)) {
        return res.status(400).json({ message: "Invalid status. Must be 'riding' or 'not_riding'" });
      }

      // Verify parent has access to this student (Q173-1: in the parent's
      // company; a miss is 404, masking existence)
      const allChildren = await getParentChildren(user);
      const student = allChildren.find(c => c.id === studentId);
      if (!student) {
        return res.status(404).json({ message: "Student not found" });
      }

      const effectiveCompanyId = student.companyId || user.companyId;
      const company = effectiveCompanyId ? await storage.getCompanyById(effectiveCompanyId) : null;
      const tz = companyZone(company?.timezone);

      if (status === 'riding') {
        // Create or update check-in to 'waiting' status
        const checkIn = await storage.enableStudentCheckIn(
          studentId,
          userId,
          'parent-web',
          effectiveCompanyId || undefined,
          tz
        );
        res.json({ success: true, checkIn: parentCheckInView(checkIn, userId), message: "Student marked as riding today" });
      } else {
        // Mark as not riding - disable any existing check-in
        await storage.disableStudentCheckIn(studentId, tz);
        res.json({ success: true, message: "Student marked as not riding today" });
      }
    } catch (error) {
      console.error("Error setting parent check-in", pgError(error)?.code);
      res.status(500).json({ message: "Failed to set check-in status" });
    }
  });

  // Driver confirms student boarded (via Bluetooth detection)
  app.post('/api/check-in/confirm-boarded', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Only drivers can confirm boarding" });
      }

      const { checkInId, busId, routeId } = req.body;
      if (!checkInId || !busId || !routeId) {
        return res.status(400).json({ message: "Check-in ID, bus ID, and route ID are required" });
      }

      // Every refusal below is the same 404 so a foreign or mismatched id is
      // indistinguishable from a missing one. All checks are required: a null
      // routeId / companyId on the check-in fails, a null-company caller fails.

      // Q91 r3: the driver must be ACTIVELY on duty on this route. assignedRouteId is
      // cleared on clock-off, but that reset is in a swallowed try/catch — isOnDuty is
      // the authoritative duty flag, so an off-duty driver (routes.driverId still set,
      // or assignedRouteId left stale by a failed reset) is blocked either way.
      if (!user.isOnDuty || !user.assignedRouteId || routeId !== user.assignedRouteId) {
        logParentSkip('BT', !user.isOnDuty ? 'not_on_duty' : 'no_route', { companyId: user.companyId, driverId: user.id, routeId: user.assignedRouteId });
        return res.status(404).json({ message: "Check-in not found" });
      }

      // Bus must be in the caller's tenant
      const bus = await storage.getBusById(busId);
      if (!bus || isOutsideCallerTenant(user, bus.companyId)) {
        return res.status(404).json({ message: "Check-in not found" });
      }

      // Check-in must exist, be on this route and be in the caller's tenant
      const existingCheckIn = await storage.getCheckInById(checkInId);
      if (!existingCheckIn) {
        return res.status(404).json({ message: "Check-in not found" });
      }
      if (existingCheckIn.routeId !== routeId) {
        return res.status(404).json({ message: "Check-in not found" });
      }
      if (isOutsideCallerTenant(user, existingCheckIn.companyId)) {
        return res.status(404).json({ message: "Check-in not found" });
      }

      // Verify check-in is in waiting status
      if (existingCheckIn.status !== 'waiting') {
        return res.status(400).json({ message: "Student is not waiting to be checked in" });
      }

      const checkIn = await storage.confirmStudentBoarded(checkInId, userId, busId, routeId);
      if (!checkIn) {
        return res.status(404).json({ message: "Check-in not found" });
      }

      // Create notification for parent
      const student = await storage.getStudentById(checkIn.studentId);
      if (student) {
        await storage.createParentNotification({
          companyId: checkIn.companyId,
          title: "Child Boarded Bus",
          message: `${student.firstName} ${student.lastName} has boarded the bus safely.`,
          type: "info",
          targetParentId: checkIn.parentId,
          createdById: userId,
        });
      }

      res.json(checkIn);
    } catch (error) {
      console.error("Error confirming boarding:", errorCode(error));
      res.status(500).json({ message: "Failed to confirm boarding" });
    }
  });

  const confirmDropoffBodySchema = z.object({ checkInId: z.string().min(1) });

  // Driver confirms student dropped off
  app.post('/api/check-in/confirm-dropoff', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Only drivers can confirm drop-off" });
      }

      // Q102: an off-duty driver can't confirm drop-off or fire the "arrived
      // safely" notice. Same 404 as a missing check-in (mirrors confirm-boarded).
      if (!user.isOnDuty) {
        logParentSkip('BT', 'not_on_duty', { companyId: user.companyId, driverId: user.id });
        return res.status(404).json({ message: "Check-in not found" });
      }

      // Q125c: zod, same 400 as the old manual check (never a 500).
      const parsedBody = confirmDropoffBodySchema.safeParse(req.body);
      if (!parsedBody.success) {
        return res.status(400).json({ message: "Check-in ID is required" });
      }
      const { checkInId } = parsedBody.data;

      // Verify the check-in belongs to a route the driver is assigned to
      const existingCheckIn = await storage.getCheckInById(checkInId);
      if (!existingCheckIn) {
        return res.status(404).json({ message: "Check-in not found" });
      }

      // Only the driver who confirmed boarding, within the caller's tenant.
      // Same 404 as a missing check-in.
      if (existingCheckIn.driverId !== userId) {
        return res.status(404).json({ message: "Check-in not found" });
      }
      if (isOutsideCallerTenant(user, existingCheckIn.companyId)) {
        return res.status(404).json({ message: "Check-in not found" });
      }

      const checkIn = await storage.confirmStudentDroppedOff(checkInId);
      if (!checkIn) {
        return res.status(404).json({ message: "Check-in not found" });
      }

      // Create notification for parent
      const student = await storage.getStudentById(checkIn.studentId);
      if (student) {
        await storage.createParentNotification({
          companyId: checkIn.companyId,
          title: "Child Arrived Safely",
          message: `${student.firstName} ${student.lastName} has been dropped off safely.`,
          type: "info",
          targetParentId: checkIn.parentId,
          createdById: userId,
        });
      }

      res.json(checkIn);
    } catch (error) {
      console.error("Error confirming drop-off:", errorCode(error));
      res.status(500).json({ message: "Failed to confirm drop-off" });
    }
  });

  // Get waiting check-ins for driver's route
  app.get('/api/check-in/waiting/:routeId', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user || !isDriverRole(user.role)) {
        return res.status(403).json({ message: "Only drivers can view waiting check-ins" });
      }

      const { routeId } = req.params;

      // routeId comes straight from the URL — verify it belongs to the
      // caller's tenant before reading its check-ins. Storage methods take
      // raw ids and do not tenant-scope internally. 404 (not 403) masks
      // existence so a foreign routeId is indistinguishable from a missing one.
      const route = await storage.getRouteById(routeId);
      if (!route) {
        return res.status(404).json({ message: "Route not found" });
      }
      if (isOutsideCallerTenant(user, route.companyId)) {
        return res.status(404).json({ message: "Route not found" });
      }

      // Q125: a driver reads the waiting list only for their OWN assigned route, on duty.
      // Same 404 as a foreign/missing route (don't leak that the route exists).
      // `!user.assignedRouteId` is redundant (`:routeId` is never empty, so the
      // `!==` term already refuses a null shift route); kept on purpose to mirror
      // confirm-boarded's gate. Don't "simplify" one without the other.
      if (!user.isOnDuty || !user.assignedRouteId || routeId !== user.assignedRouteId) {
        return res.status(404).json({ message: "Route not found" });
      }

      // Day boundary follows the route's tenant zone (same as the driver's
      // company for normal drivers; correct for an impersonating master admin).
      const company = route.companyId ? await storage.getCompanyById(route.companyId) : null;
      const tz = companyZone(company?.timezone);
      const checkIns = await storage.getActiveCheckInsForRoute(routeId, tz);
      
      // Get student details for each check-in
      const checkInsWithStudents = await Promise.all(
        checkIns.map(async (checkIn) => {
          const student = await storage.getStudentById(checkIn.studentId);
          return { ...checkIn, student };
        })
      );

      res.json(checkInsWithStudents);
    } catch (error) {
      console.error("Error fetching waiting check-ins:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch waiting check-ins" });
    }
  });

  // ============ MASTER ADMIN ROUTES ============

  // Middleware to check if user is master admin
  const isMasterAdmin = async (req: any, res: any, next: any) => {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized - no user ID" });
    }
    // Q480: a failed lookup answers 500 (never a hanging request) and never
    // reaches next().
    let user;
    try {
      user = await storage.getUser(userId);
    } catch (error) {
      console.error("Master admin check failed:", errorCode(error));
      return res.status(500).json({ message: "Failed to check access" });
    }
    if (!user || user.role !== 'master_admin') {
      return res.status(403).json({ message: "Forbidden - master admin access required" });
    }
    req.masterAdmin = user;
    next();
  };

  // Get all companies (for master admin dashboard)
  app.get('/api/master-admin/companies', isAuthenticated, isMasterAdmin, async (req: any, res) => {
    try {
      const companies = await storage.getAllCompanies();
      res.json(companies);
    } catch (error) {
      console.error("Error fetching companies:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch companies" });
    }
  });

  // Get companies by status
  app.get('/api/master-admin/companies/status/:status', isAuthenticated, isMasterAdmin, async (req: any, res) => {
    try {
      const { status } = req.params;
      // Q515: only the schema's own statuses reach the database.
      if (!(companyStatusEnum.enumValues as readonly string[]).includes(status)) {
        return res.status(400).json({ message: "Unknown status" });
      }
      const companies = await storage.getCompaniesByStatus(status);
      res.json(companies);
    } catch (error) {
      console.error("Error fetching companies by status:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch companies" });
    }
  });

  // Approve a company
  app.post('/api/master-admin/companies/:id/approve', isAuthenticated, isMasterAdmin, async (req: any, res) => {
    try {
      const { id } = req.params;
      const masterAdmin = req.masterAdmin;

      const approved = await storage.approveCompany(id, masterAdmin.id);
      if (!approved) {
        return res.status(404).json({ message: "Company not found" });
      }
      const { company, firstApproval } = approved;

      // Q584: only the first approval sends the email (Reactivate uses this
      // route too). The approval is already saved and stands if the email fails.
      // The link comes from appBaseUrl(), never from the request's host.
      if (firstApproval) {
        let approvalEmailSent = false;
        if (company.contactEmail) {
          const sent = await sendSchoolApprovedEmail(company.contactEmail, company.name, `${appBaseUrl()}/`);
          approvalEmailSent = sent?.success === true;
        }
        return res.json({ success: true, company, approvalEmailSent });
      }

      res.json({ success: true, company });
    } catch (error) {
      console.error("Error approving company:", errorCode(error));
      res.status(500).json({ message: "Failed to approve company" });
    }
  });

  // Suspend a company
  app.post('/api/master-admin/companies/:id/suspend', isAuthenticated, isMasterAdmin, async (req: any, res) => {
    try {
      const { id } = req.params;
      const { reason } = req.body;
      const masterAdmin = req.masterAdmin;

      const company = await storage.suspendCompany(id, masterAdmin.id, reason);
      if (!company) {
        return res.status(404).json({ message: "Company not found" });
      }

      res.json({ success: true, company });
    } catch (error) {
      console.error("Error suspending company:", errorCode(error));
      res.status(500).json({ message: "Failed to suspend company" });
    }
  });

  // Reject a company
  app.post('/api/master-admin/companies/:id/reject', isAuthenticated, isMasterAdmin, async (req: any, res) => {
    try {
      const { id } = req.params;

      const company = await storage.rejectCompany(id);
      if (!company) {
        return res.status(404).json({ message: "Company not found" });
      }

      res.json({ success: true, company });
    } catch (error) {
      console.error("Error rejecting company:", errorCode(error));
      res.status(500).json({ message: "Failed to reject company" });
    }
  });

  // Get a single company details
  app.get('/api/master-admin/companies/:id', isAuthenticated, isMasterAdmin, async (req: any, res) => {
    try {
      const { id } = req.params;
      const company = await storage.getCompanyById(id);
      if (!company) {
        return res.status(404).json({ message: "Company not found" });
      }
      res.json(company);
    } catch (error) {
      console.error("Error fetching company:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch company" });
    }
  });

  // Get platform stats for master admin
  app.get('/api/master-admin/stats', isAuthenticated, isMasterAdmin, async (req: any, res) => {
    try {
      const companies = await storage.getAllCompanies();
      const stats = {
        total: companies.length,
        pending: companies.filter(c => c.status === 'pending_approval').length,
        approved: companies.filter(c => c.status === 'approved').length,
        suspended: companies.filter(c => c.status === 'suspended').length,
        rejected: companies.filter(c => c.status === 'rejected').length,
        billingActive: companies.filter(c => c.billingStatus === 'active').length,
        billingPastDue: companies.filter(c => c.billingStatus === 'past_due').length,
        billingTrialing: companies.filter(c => c.billingStatus === 'trialing').length,
        billingNone: companies.filter(c => !c.billingStatus || c.billingStatus === 'none').length,
        planStarter: companies.filter(c => (c as any).planType === 'starter').length,
        planProfessional: companies.filter(c => (c as any).planType === 'professional').length,
        planEnterprise: companies.filter(c => (c as any).planType === 'enterprise').length,
      };
      res.json(stats);
    } catch (error) {
      console.error("Error fetching stats:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch stats" });
    }
  });

  // ============ COMPANY FEATURES/PLAN API ============

  // Get company plan features (for feature gating in frontend)
  app.get('/api/company/features', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user || !user.companyId) {
        return res.status(404).json({ message: "Company not found" });
      }

      const company = await storage.getCompanyById(user.companyId);
      if (!company) {
        return res.status(404).json({ message: "Company not found" });
      }

      // Return plan features
      res.json({
        planType: company.planType || 'starter',
        parentPortalEnabled: company.parentPortalEnabled ?? false,
        gpsEnabled: company.gpsEnabled ?? false,
        staffUserLimit: company.staffUserLimit,
        parentUserLimit: company.parentUserLimit,
      });
    } catch (error) {
      console.error("Error fetching company features:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch company features" });
    }
  });

  // ============ BUSINESS ONBOARDING ROUTES ============

  // Register a new business (signup)
  app.post('/api/business/register', registerLimiter, async (req, res) => {
    try {
      const { companyName, companySlug, email, password, firstName, lastName, phone } = req.body;

      // Validate required fields
      if (!companyName || !companySlug || !email || !password) {
        return res.status(400).json({ message: "Company name, slug, email, and password are required" });
      }

      if (typeof email !== 'string' || typeof password !== 'string' || typeof companySlug !== 'string') {
        return res.status(400).json({ message: "Company name, slug, email, and password are required" });
      }

      const bcrypt = await import('bcryptjs');
      // A fixed bcrypt hash (cost 12, the same cost as hashPassword, Q472) of a
      // random value nobody uses as a password, so the compare takes as long
      // as one against a real stored hash.
      const BUSINESS_REGISTER_DUMMY_HASH = '$2b$12$dSdzAJDP4D58JBV0rqn79eY01D.ZK4FyriTfbm2LvX1KWDb.GfyKm';

      // Q208: the email is checked before the slug, so a retry of a signup
      // that went through reaches the email branch, not "slug in use".
      const existingUser = await storage.getUserByEmail(email);
      if (existingUser) {
        // The password compare ALWAYS runs first (against a fixed dummy hash
        // when the user has no credentials), so the answer time doesn't say
        // which of the conditions below held.
        const credentials = await storage.getPasswordCredentials(existingUser.id);
        const passwordMatches = await bcrypt.compare(password, credentials?.passwordHash ?? BUSINESS_REGISTER_DUMMY_HASH);
        if (passwordMatches && credentials && existingUser.role === 'admin' && existingUser.companyId) {
          const ownCompany = await storage.getCompanyBySlug(companySlug);
          if (ownCompany && ownCompany.id === existingUser.companyId && ownCompany.status === 'pending_approval') {
            return res.status(409).json({ code: 'ALREADY_REGISTERED', message: "You're already registered. Sign in to choose your plan." });
          }
        }
        // Without the password a stranger learns nothing new: today's answer.
        return res.status(400).json({ message: "Email already registered" });
      }

      // Check if company slug already exists
      const existingCompany = await storage.getCompanyBySlug(companySlug);
      if (existingCompany) {
        return res.status(400).json({ message: "Company slug already in use" });
      }

      // Hash before the transaction, so the transaction stays short.
      // Q472: the one hash helper (cost 12).
      const passwordHash = await hashPassword(password);

      // Company (pending; the plan is selected later), admin user and
      // credentials in one transaction (Q208): no half-made school.
      const { company, user } = await storage.createCompanyWithAdmin({
        id: crypto.randomUUID(),
        name: companyName,
        slug: companySlug,
        contactEmail: email,
        contactPhone: phone || null,
        status: 'pending_approval',
        billingStatus: 'none',
        isActive: false,
      }, {
        email,
        firstName: firstName || null,
        lastName: lastName || null,
        role: 'admin',
      }, passwordHash);

      // Send email notification to master admin (only after the commit).
      const { sendNewBusinessSignupNotification } = await import('./emailService');
      const contactName = `${firstName || ''} ${lastName || ''}`.trim() || 'Not provided';
      sendNewBusinessSignupNotification(companyName, email, contactName, 'pending_selection', phone).catch(err => {
        console.error('Failed to send signup notification email', { name: err?.name, message: err?.message });
      });

      res.status(201).json({
        success: true,
        company,
        user: { id: user.id, email: user.email, role: user.role },
      });
    } catch (error) {
      // Q208: code and constraint only. A DrizzleQueryError's message carries
      // the bound params (the email, the password hash).
      const pg = pgError(error);
      console.error("Error registering business", { code: pg?.code, constraint: pg?.constraint });
      if (pg?.code === '23505') {
        // A concurrent signup won the race on a unique index.
        if (pg.constraint === 'users_email_unique') {
          return res.status(400).json({ message: "Email already registered" });
        }
        if (pg.constraint === 'companies_slug_unique') {
          return res.status(400).json({ message: "Company slug already in use" });
        }
      }
      res.status(500).json({ message: "Failed to register business" });
    }
  });

  // Create Stripe checkout session for business subscription
  app.post('/api/business/create-checkout-session', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      // Billing is the school's own decision (Q7b): an impersonating master
      // may not start checkout or create a Stripe customer for the school.
      if ((user as any)?._masterAdminImpersonating === true) {
        return res.status(403).json({ message: "Billing is managed by the school's own admin, not while impersonating" });
      }
      if (!user || !isAdminRole(user.role) || !user.companyId) {
        return res.status(403).json({ message: "Only company admins can create checkout sessions" });
      }

      const company = await storage.getCompanyById(user.companyId);
      if (!company) {
        return res.status(404).json({ message: "Company not found" });
      }

      const billing = await import('./billingRules');

      // Q208: one subscription per school. Refused before any Stripe call.
      if (billing.isLiveSubscription(company)) {
        return res.status(409).json({
          code: 'ALREADY_SUBSCRIBED',
          message: "This school already has a subscription. Contact support to change your plan.",
        });
      }

      // Only priceId comes from the body (Q208): the success and cancel URLs
      // are always server-built, and a retry must send identical params.
      const checkoutBody = z.object({ priceId: z.string().min(1) }).safeParse(req.body ?? {});
      if (!checkoutBody.success) {
        return res.status(400).json({ message: "Price ID is required" });
      }
      const priceId = checkoutBody.data.priceId;

      const { getUncachableStripeClient } = await import('./stripeClient');
      const stripe = await getUncachableStripeClient();

      // Q212: only an active recurring price of one of the 3 plans (the same
      // rule as /api/subscription-plans). Anything else is 400, never a 500
      // and never a session. Only the lookup itself is in this try.
      const unknownPlan = () => res.status(400).json({ code: 'UNKNOWN_PLAN', message: 'Unknown plan' });
      let price: any;
      try {
        price = await stripe.prices.retrieve(priceId, { expand: ['product'] });
      } catch (priceError: any) {
        if (priceError?.code === 'resource_missing') return unknownPlan();
        throw priceError;
      }
      if (!price?.active || price.type !== 'recurring' || billing.planTypeOfProduct(price.product) === null) {
        return unknownPlan();
      }

      // Create or get Stripe customer. Q212: created with stable params only
      // (the key's params never change, so a retry after a failed save never
      // hits a Stripe idempotency error); the name and email are set after.
      let customerId = company.stripeCustomerId;
      if (!customerId) {
        const customer = await billing.withIdempotencyRetry(() => stripe.customers.create({
          metadata: {
            companyId: company.id,
          },
        }, { idempotencyKey: billing.customerIdempotencyKey(company.id) }));

        // Save it only if no other request saved one first; else use theirs.
        const saved = await storage.setCompanyStripeCustomerIfEmpty(company.id, customer.id);
        if (saved) {
          customerId = saved.stripeCustomerId ?? customer.id;
          // This request's save won: name the customer from the company row.
          try {
            await stripe.customers.update(customerId, {
              email: company.contactEmail ?? undefined,
              name: company.name,
            });
          } catch (updateError) {
            const { type, code } = billing.safeErrorFields(updateError);
            console.error("Error updating Stripe customer", { type, code });
          }
        } else {
          const fresh = await storage.getCompanyById(company.id);
          customerId = fresh?.stripeCustomerId ?? customer.id;
        }
      }

      // Create checkout session with 30-day free trial. A retry in the same
      // 10-minute window gets the same session back (Q208).
      const baseUrl = process.env.APP_URL || `https://${process.env.RAILWAY_PUBLIC_DOMAIN || 'localhost:5000'}`;
      const timeWindow = billing.checkoutWindow(Date.now());
      const session = await billing.withIdempotencyRetry(() => stripe.checkout.sessions.create({
        customer: customerId,
        mode: 'subscription',
        payment_method_types: ['card'],
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: `${baseUrl}/onboarding/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${baseUrl}/onboarding/plans`,
        expires_at: billing.checkoutExpiresAt(timeWindow),
        subscription_data: {
          trial_period_days: 30,
        },
        metadata: {
          companyId: company.id,
        },
      }, { idempotencyKey: billing.checkoutIdempotencyKey(company.id, priceId, timeWindow) }));

      res.json({ url: session.url, sessionId: session.id });
    } catch (error) {
      // Q208: type and code only; never the raw error (a Stripe error carries the request).
      console.error("Error creating checkout session", { type: (error as any)?.type, code: (error as any)?.code ?? pgError(error)?.code });
      res.status(500).json({ message: "Failed to create checkout session" });
    }
  });

  // Get Stripe publishable key
  app.get('/api/stripe/publishable-key', async (req, res) => {
    try {
      const { getStripePublishableKey } = await import('./stripeClient');
      const publishableKey = await getStripePublishableKey();
      res.json({ publishableKey });
    } catch (error) {
      // Q212/Q343: name, type and code only; never the raw error or its message.
      const e = error as any;
      console.error("Error getting Stripe publishable key", { name: e?.name, type: e?.type, code: e?.code });
      res.status(500).json({ message: "Failed to get Stripe publishable key" });
    }
  });

  // Get available subscription plans (prices from Stripe)
  app.get('/api/subscription-plans', async (req, res) => {
    try {
      // Q335: public route, so the mapped list is cached for 60 s per process
      // (never an empty list, never an error; concurrent callers share one fetch).
      const { getCachedPlans } = await import('./plansCache');
      const plans = await getCachedPlans(async () => {
        const { getUncachableStripeClient } = await import('./stripeClient');
        const { planTypeOfProduct } = await import('./billingRules');
        const stripe = await getUncachableStripeClient();

        // Q333: EVERY active recurring price (the Stripe account is shared with
        // other apps, so School Bus's prices may be on any page), then only
        // School Bus products, by the same rule checkout uses.
        const prices: any[] = [];
        let startingAfter: string | undefined;
        for (;;) {
          const page = await stripe.prices.list({
            active: true,
            type: 'recurring',
            expand: ['data.product'],
            limit: 100,
            ...(startingAfter ? { starting_after: startingAfter } : {}),
          });
          prices.push(...page.data);
          if (!page.has_more || page.data.length === 0) break;
          startingAfter = page.data[page.data.length - 1].id;
        }

        return prices
          .filter((price: any) => planTypeOfProduct(price.product) !== null)
          .map((price: any) => ({
            id: price.id,
            productId: price.product.id,
            name: price.product.name,
            description: price.product.description,
            amount: price.unit_amount,
            currency: price.currency,
            interval: price.recurring?.interval,
            intervalCount: price.recurring?.interval_count,
            features: price.product.metadata?.features?.split(',') || [],
          }));
      });

      res.json(plans);
    } catch (error) {
      // Q212/Q335: name, type and code only; never the raw error and never its
      // message (a billing auth error's message can quote part of the key).
      const e = error as any;
      console.error("Error fetching subscription plans", { name: e?.name, type: e?.type, code: e?.code });
      res.status(500).json({ message: "Failed to fetch subscription plans" });
    }
  });

  // Get company status for onboarding flow
  app.get('/api/business/status', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      if (!user || !user.companyId) {
        return res.status(404).json({ message: "No company associated with user" });
      }

      const company = await storage.getCompanyById(user.companyId);
      if (!company) {
        return res.status(404).json({ message: "Company not found" });
      }

      res.json({
        status: company.status,
        billingStatus: company.billingStatus,
        isActive: company.isActive,
        hasPayment: !!company.stripeSubscriptionId,
      });
    } catch (error) {
      console.error("Error fetching business status:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch business status" });
    }
  });

  // ============================================
  // BUS JOURNEY TRACKING ENDPOINTS
  // ============================================

  // Admin: Get journey reports for date range
  app.get('/api/reports/journeys', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const user = await getCaller(req);
      // Q399a3: a master not impersonating picks a school first (the same
      // reply as the trip reports).
      if (user && isUnscopedMaster(user)) {
        return res.status(403).json({ message: "Pick a school first" });
      }
      if (!user || !isAdminRole(user.role)) {
        return res.status(403).json({ message: "Only admins can view journey reports" });
      }

      if (!user.companyId) {
        return res.status(400).json({ message: "Company ID not found" });
      }

      // Q396: days are the school's local days (companyZone: UTC when the
      // zone is empty, never a hard-coded zone).
      const company = await storage.getCompanyById(user.companyId);
      const tz = companyZone(company?.timezone);
      const { startDate, endDate } = req.query;
      const today = tripLocalDate(tz);
      const toDate = endDate === undefined ? today : reportDate(endDate);
      const fromDate = startDate === undefined ? (toDate ? shiftDay(toDate, -7) : null) : reportDate(startDate);
      if (!fromDate || !toDate) {
        return res.status(400).json({ code: 'BAD_INPUT', message: "Dates must be YYYY-MM-DD" });
      }
      const spanDays = (Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86_400_000;
      if (spanDays < 0 || spanDays + 1 > JOURNEY_REPORT_MAX_DAYS) {
        return res.status(400).json({ code: 'BAD_INPUT', message: `Pick a range of 1 to ${JOURNEY_REPORT_MAX_DAYS} days` });
      }

      const journeys = await storage.getBusJourneysForDateRange(user.companyId, fromDate, toDate, tz);

      // Q396: batched lookups (one query per kind, not 4 per journey). Only
      // records of the admin's company are attached (tenant isolation).
      const uniq = (ids: (string | null)[]) => Array.from(new Set(ids.filter((id): id is string => !!id)));
      const [busRows, driverRows, schoolRows, routeRows] = await Promise.all([
        storage.getBusesByIds(uniq(journeys.map((j) => j.busId))),
        storage.getUserNamesWithCompanyByIds(uniq(journeys.map((j) => j.driverId))),
        storage.getSchoolsByIds(uniq(journeys.map((j) => j.schoolId))),
        storage.getRoutesByIds(uniq(journeys.map((j) => j.routeId))),
      ]);
      const own = <T extends { id: string; companyId: string | null }>(rows: T[]) =>
        new Map(rows.filter((r) => r.companyId === user.companyId).map((r) => [r.id, r] as const));
      const busById = own(busRows);
      const driverById = own(driverRows);
      const schoolById = own(schoolRows);
      const routeById = own(routeRows);

      const enrichedJourneys = journeys.map((journey) => {
        const validBus = journey.busId ? busById.get(journey.busId) : undefined;
        const validDriver = journey.driverId ? driverById.get(journey.driverId) : undefined;
        const validSchool = journey.schoolId ? schoolById.get(journey.schoolId) : undefined;
        const validRoute = journey.routeId ? routeById.get(journey.routeId) : undefined;
        return {
          ...journey,
          bus: validBus ? { id: validBus.id, busNumber: validBus.busNumber } : null,
          driver: validDriver ? { id: validDriver.id, firstName: validDriver.firstName, lastName: validDriver.lastName } : null,
          school: validSchool ? { id: validSchool.id, name: validSchool.name } : null,
          route: validRoute ? { id: validRoute.id, name: validRoute.name } : null,
        };
      });

      res.json({ journeys: enrichedJourneys, timezone: tz });
    } catch (error) {
      console.error("Error fetching journey reports:", errorCode(error));
      res.status(500).json({ message: "Failed to fetch journey reports" });
    }
  });

  const httpServer = createServer(app);
  return httpServer;
}
