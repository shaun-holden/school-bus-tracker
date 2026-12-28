import crypto from "crypto";
import {
  users,
  students,
  routes,
  routeStops,
  routeSchools,
  schools,
  attendance,
  buses,
  vehicleIssues,
  driverTasks,
  emergencyContacts,
  schoolVisits,
  companies,
  companySettings,
  companyModules,
  companyRoles,
  invitations,
  passwordCredentials,
  departments,
  linkCodes,
  parentChildLinks,
  driverInvitations,
  sessions,
  type User,
  type UpsertUser,
  type Student,
  type InsertStudent,
  type Route,
  type InsertRoute,
  type RouteStop,
  type InsertRouteStop,
  type School,
  type InsertSchool,
  type Attendance,
  type InsertAttendance,
  type Bus,
  type InsertBus,
  type VehicleIssue,
  type InsertVehicleIssue,
  type DriverTask,
  type InsertDriverTask,
  type EmergencyContact,
  type InsertEmergencyContact,
  type RouteSchool,
  type InsertRouteSchool,
  type SchoolVisit,
  type InsertSchoolVisit,
  studentAttendance,
  type StudentAttendance,
  type InsertStudentAttendance,
  driverShiftReports,
  type DriverShiftReport,
  type InsertDriverShiftReport,
  adminRequests,
  type AdminRequest,
  type InsertAdminRequest,
  parentNotifications,
  notificationReads,
  type ParentNotification,
  type InsertParentNotification,
  type NotificationRead,
  type InsertNotificationRead,
  type Company,
  type InsertCompany,
  type CompanySetting,
  type InsertCompanySetting,
  type CompanyRole,
  type InsertCompanyRole,
  type Invitation,
  type InsertInvitation,
  type PasswordCredential,
  type InsertPasswordCredential,
  type Department,
  type InsertDepartment,
  type LinkCode,
  type InsertLinkCode,
  type ParentChildLink,
  type InsertParentChildLink,
  directMessages,
  type DirectMessage,
  type InsertDirectMessage,
  studentCheckIns,
  type StudentCheckIn,
  type InsertStudentCheckIn,
  type DriverInvitation,
  type InsertDriverInvitation,
  systemNotifications,
  type SystemNotification,
  type InsertSystemNotification,
  deviceTokens,
  type DeviceToken,
  type InsertDeviceToken,
  busJourneys,
  type BusJourney,
  type InsertBusJourney,
  routeStopCompletions,
  type RouteStopCompletion,
  routeSkips,
  type RouteSkip,
  type InsertRouteSkip,
  type InsertRouteStopCompletion,
  trips,
  tripEvents,
  type Trip,
  type TripEvent,
  type InsertTripEvent,
  type TripEventType,
  type TripRun,
} from "@shared/schema";
import { db } from "./db";
import { MESSAGING_DRIVER_ROLES } from "./tenant";
import { errorCode, isDbQueryError, pgError } from "./dbErrors";

/** `db` or a transaction handle from `db.transaction` (Q237). */
export type DbExecutor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

// Q237: real constraint names (checked in the test database; drizzle's
// default names). Retries and the "already linked" mapping match by name.
export const LINK_CODE_UNIQUE_CONSTRAINT = 'link_codes_code_unique';
export const PARENT_CHILD_UNIQUE_CONSTRAINT = 'parent_child_links_parent_id_student_id_unique';
import { eq, ne, not, and, desc, asc, gt, gte, lte, sql, or, inArray, isNull, isNotNull, exists, notExists, getTableColumns, type SQL, type SQLWrapper, type AnyColumn } from "drizzle-orm";

// Tenant calendar-day predicate. Day columns are `timestamp without time zone`
// holding UTC wall time (drizzle writes toISOString()). The inner
// AT TIME ZONE 'UTC' turns that wall time into an instant; the outer one turns
// the instant into the tenant's wall time; ::date then needs no session zone.
// So the result never depends on the Postgres session TimeZone. tz and
// dateString stay bound parameters (S-19). Never write AT TIME ZONE inline.
export function onLocalDay(column: SQLWrapper | AnyColumn, timezone: string, dateString: string): SQL {
  return sql`((${column} AT TIME ZONE 'UTC') AT TIME ZONE ${timezone})::date = ${dateString}::date`;
}

// Q396: the same local-day expression as onLocalDay, for an inclusive range of
// days (fromDate and toDate are YYYY-MM-DD). All values are bound parameters.
export function onLocalDayRange(column: SQLWrapper | AnyColumn, timezone: string, fromDate: string, toDate: string): SQL {
  return sql`((${column} AT TIME ZONE 'UTC') AT TIME ZONE ${timezone})::date BETWEEN ${fromDate}::date AND ${toDate}::date`;
}

// Q397 (D6): a row of this run. NULL (rows from before the run column) counts
// as 'am'.
export type RunName = 'am' | 'pm';
export function runMatches(column: SQLWrapper | AnyColumn, run: RunName): SQL {
  return run === 'am'
    ? (or(sql`${column} = 'am'`, isNull(column as AnyColumn)) as SQL)
    : sql`${column} = 'pm'`;
}

// Q240/Q242: thrown inside the useLinkCode transaction when the parent can't
// take this code (inactive or deleted account, not a parent, already in
// another company, or the passed company doesn't match the code's own
// company), so the whole redeem (claimed use included) rolls back. Private to
// this module; mapped to the plain failure reply.
class LinkCodeParentRefused extends Error {}

// Q378: thrown inside the check-in transaction when a write that must hit
// exactly one row (the route, the new bus, the driver) hits none, so every
// write of the check-in rolls back. Private to this module.
class CheckInRowMissing extends Error {}

// Q378: exactly the driver fields that check-in writes.
export type CheckInProfile = Pick<User,
  | 'isOnDuty'
  | 'dutyStartTime'
  | 'lastCheckInFuelLevel'
  | 'lastCheckInInteriorClean'
  | 'lastCheckInExteriorClean'
  | 'lastCheckInTime'
  | 'assignedRouteId'>;

// Q379: the only user columns the conversations name rule needs (no email).
export type UserNameRow = Pick<User, 'id' | 'firstName' | 'lastName' | 'role'>;

// Trimmed parent row for admin-facing linked-parent lists (SEC-12).
export type LinkedParentSummary = Pick<User, 'id' | 'firstName' | 'lastName' | 'email'>;

// Q318: one row of the admin Parents list.
// otherSchool: linked to a student of another school (never named).
export type ParentAccountRow = Pick<User, 'id' | 'firstName' | 'lastName' | 'email'> & { linkedChildren: number; otherSchool: boolean };

// A transaction handle (the scrub runs only inside one).
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Q393a: the trip record. Who did something (the name is a copy, kept as written).
export type TripActor = { id: string; name: string | null };
export type StartTripInput = {
  companyId: string;
  driverId: string;
  driverName: string | null;
  busId: string | null;
  busNumber: string | null;
  routeId: string;
  routeName: string | null;
  run: TripRun;
  localDate: string;
};
export type StartTripResult = { result: 'started'; trip: Trip } | { result: 'open'; trip: Trip };
// The stop or school an event is about (at most one of the two).
export type TripPlace = { routeStopId?: string | null; schoolId?: string | null };
// The event fields a caller gives; tripId, companyId and eventType come from the method.
export type TripEventFields = TripPlace & {
  placeName?: string | null;
  plannedOrder?: number | null;
  occurredAt?: Date;
  recordedById?: string | null;
  recordedByName?: string | null;
  source?: 'tap' | 'late_driver' | 'admin_fix';
  reason?: string | null;
  replacesEventId?: string | null;
};
export type TripWithEvents = { trip: Trip; events: TripEvent[] };
// Q393n1: at most this many late_driver, and this many admin_fix, rows per trip.
export const TRIP_SOURCE_CAP = 100;
// Q492 (LEAK-14): an open chat loads at most its newest this-many messages.
export const CHAT_MESSAGE_CAP = 200;
export type GuardedTripEventResult =
  | { result: 'added'; event: TripEvent }
  | { result: 'duplicate'; event: TripEvent }
  | { result: 'too_many' };
// Q393r1: the office report's optional filters.
export type TripDayFilters = { busId?: string; driverId?: string };
export type ChildrenCheckedResult = { result: 'checked' | 'already'; trip: Trip } | { result: 'not_open' | 'not_found' };
export type CloseTripResult = { result: 'closed'; trip: Trip } | { result: 'not_open' | 'not_checked' | 'not_found' };
export type StopDepartedResult = 'departed' | 'already' | 'not_arrived';
const AUTO_CLOSE_REASON = 'Not closed by the driver';

// Q330: the result of a role change that must keep a school's last admin.
export type RoleChangeResult =
  | { status: 'updated'; user: User }
  | { status: 'last_admin' }
  | { status: 'not_found' };

// Q526: GET /api/system-notifications/unread-count for the office and a driver.
// `count` is the old number (is_read = false, every sender). fromDrivers and
// fromOffice count the same list's unread rows (is_read not true, so NULL
// counts, as the cards' labels do) sent by a driver and by the office.
export type UnreadNoticeCounts = { count: number; fromDrivers: number; fromOffice: number };

export interface IStorage {
  // User operations (required for Replit Auth)
  getUser(id: string): Promise<User | undefined>;
  upsertUser(user: UpsertUser): Promise<User>;
  updateUserRoleKeepingAdmin(userId: string, companyId: string | null, role: string): Promise<RoleChangeResult>;
  getUsersByCompanyId(companyId: string): Promise<User[]>;
  updateDriverProfile(id: string, updates: Partial<User>): Promise<User | undefined>;
  getAllDrivers(companyId: string): Promise<User[]>;
  getActiveDrivers(companyId: string): Promise<User[]>;
  getArchivedDrivers(companyId: string): Promise<User[]>;
  deactivateDriver(driverId: string, companyId: string): Promise<User | undefined>;
  reactivateDriver(driverId: string, companyId: string): Promise<User | undefined>;
  findOtherUserIdByEmail(email: string, excludeUserId: string): Promise<string | undefined>;
  createDriver(driverData: UpsertUser): Promise<User>;
  createEmployee(data: { firstName: string; lastName: string; email: string; role: 'driver' | 'admin'; companyId?: string | null }): Promise<User>;

  // User count operations for plan limits
  getStaffUserCount(companyId: string): Promise<number>;
  getParentUserCount(companyId: string): Promise<number>;
  canCreateUser(companyId: string, role: string): Promise<{ allowed: boolean; reason?: string }>;
  
  // School operations
  getAllSchools(companyId?: string): Promise<School[]>;
  getSchoolsByIds(ids: string[]): Promise<School[]>;
  createSchool(school: InsertSchool): Promise<School>;
  updateSchool(id: string, data: Partial<InsertSchool>): Promise<School | undefined>;
  deleteSchool(id: string): Promise<boolean>;

  // Route operations
  getAllRoutes(companyId?: string, opts?: { archived?: boolean }): Promise<Route[]>;
  getRouteById(id: string): Promise<Route | undefined>;
  getRoutesByIds(ids: string[]): Promise<Route[]>;
  getRoutesByDriverId(driverId: string): Promise<Route[]>;
  createRoute(route: InsertRoute): Promise<Route>;
  updateRoute(id: string, updates: Partial<InsertRoute>): Promise<Route | undefined>;
  deleteRoute(id: string): Promise<boolean>;
  archiveRoute(id: string): Promise<boolean>;
  restoreRoute(id: string): Promise<boolean>;
  countRouteUsers(routeId: string, companyId: string | null): Promise<{ students: number; buses: number; drivers: number }>;
  countRouteHistory(routeId: string): Promise<number>;
  deleteRouteCompletely(id: string): Promise<{ deleted: boolean; fkBlocked?: boolean }>;
  assignDriverToRoute(driverId: string, routeId: string): Promise<boolean>;

  // Route stop operations
  getStopsByRouteId(routeId: string): Promise<RouteStop[]>;
  getRouteStopById(id: string): Promise<RouteStop | undefined>;
  getRouteStopsByIds(ids: string[]): Promise<RouteStop[]>;
  createRouteStop(stop: InsertRouteStop): Promise<RouteStop>;
  updateRouteStop(id: string, updates: Partial<InsertRouteStop>): Promise<RouteStop | undefined>;
  deleteRouteStop(id: string): Promise<boolean>;

  // Route school operations
  getSchoolsByRouteId(routeId: string): Promise<School[]>;
  addSchoolToRoute(routeId: string, schoolId: string): Promise<RouteSchool>;
  removeSchoolFromRoute(routeId: string, schoolId: string): Promise<boolean>;
  removeStopsBySchoolFromRoute(routeId: string, schoolId: string): Promise<boolean>;
  reorderRouteSchool(routeId: string, schoolId: string, direction: 'up' | 'down'): Promise<School[]>;
  
  // Student operations
  getAllStudents(companyId?: string): Promise<Student[]>;
  getStudentById(id: string): Promise<Student | undefined>;
  getStudentsByRouteId(routeId: string): Promise<Student[]>;
  getStudentsByStopId(stopId: string): Promise<Student[]>;
  getStudentsBySchoolId(schoolId: string): Promise<Student[]>;
  createStudent(student: InsertStudent): Promise<Student>;
  updateStudent(id: string, updates: Partial<InsertStudent>): Promise<Student | undefined>;
  deleteStudent(id: string): Promise<boolean>;
  
  // Attendance operations
  getAttendanceByDate(dateString: string, companyId?: string, timezone?: string): Promise<Attendance[]>;
  createAttendance(attendance: InsertAttendance): Promise<Attendance>;
  createParentAbsence(data: { studentId: string; routeId: string; companyId: string | null; dateString: string; timezone: string; notes: string }): Promise<Attendance>;
  updateAttendance(id: string, updates: Partial<InsertAttendance>): Promise<Attendance | undefined>;
  
  // Bus operations
  getAllBuses(companyId?: string): Promise<Bus[]>;
  getBusByDriverId(driverId: string, companyId?: string | null): Promise<Bus | undefined>;
  getBusByNumber(busNumber: string, companyId: string | null): Promise<Bus | undefined>;
  getBusById(id: string): Promise<Bus | undefined>;
  getBusByRouteId(routeId: string): Promise<Bus | undefined>;
  getBusesByRouteIds(routeIds: string[]): Promise<Bus[]>;
  createBus(bus: InsertBus): Promise<Bus>;
  updateBus(id: string, updates: Partial<InsertBus>): Promise<Bus | undefined>;
  updateBusFuelLevel(busId: string, fuelLevel: string): Promise<Bus | undefined>;
  assignDriverToBus(driverId: string, busId: string): Promise<boolean>;
  checkInDriverAssignments(driverId: string, routeId: string, busId: string, companyId: string, profile: CheckInProfile): Promise<User | null>;
  assignDriverToRoute(driverId: string, routeId: string): Promise<boolean>;
  unassignDriverFromBus(driverId: string): Promise<boolean>;
  clearRouteFromOtherBuses(routeId: string, exceptBusId: string, companyId: string): Promise<void>;
  unassignDriverFromRoute(driverId: string): Promise<boolean>;
  updateBusLocation(id: string, latitude: string, longitude: string, speed?: string | null): Promise<Bus | undefined>;
  updateBusStatus(id: string, status: string): Promise<Bus | undefined>;
  
  // Vehicle issue operations
  getIssuesByBusId(busId: string): Promise<VehicleIssue[]>;
  createVehicleIssue(issue: InsertVehicleIssue): Promise<VehicleIssue>;
  resolveVehicleIssue(id: string): Promise<VehicleIssue | undefined>;
  countTodaysVehicleIssuesForDriver(driverId: string, companyId: string, timezone?: string): Promise<number>;
  
  // Driver task operations
  getTasksByDriverId(driverId: string, companyId: string): Promise<DriverTask[]>;
  getDriverTaskById(id: string): Promise<DriverTask | undefined>;
  getAllActiveTasks(companyId?: string): Promise<DriverTask[]>;
  createDriverTask(task: InsertDriverTask): Promise<DriverTask>;
  updateTaskCompletion(id: string, isCompleted: boolean): Promise<DriverTask | undefined>;
  
  // Emergency contact operations
  getEmergencyContactsByStudentId(studentId: string): Promise<EmergencyContact[]>;
  createEmergencyContact(contact: InsertEmergencyContact): Promise<EmergencyContact>;
  
  // School visit operations for driver arrivals/departures
  getSchoolVisitsByDriverRoute(driverId: string, routeId: string): Promise<SchoolVisit[]>;
  recordSchoolArrival(driverId: string, schoolId: string, routeId: string, timezone: string, companyId: string | null, run: RunName): Promise<{ visit: SchoolVisit; created: boolean }>;
  getSchoolVisitById(id: string): Promise<SchoolVisit | undefined>;
  recordSchoolDeparture(visitId: string, timezone?: string): Promise<{ visit?: SchoolVisit; today: boolean; departed: boolean }>;
  getTodaysSchoolVisits(driverId: string, timezone?: string, companyId?: string): Promise<SchoolVisit[]>;

  // Student attendance operations
  getTodaysStudentAttendance(driverId: string, routeId: string, timezone?: string): Promise<StudentAttendance[]>;
  markStudentAttendance(driverId: string, studentId: string, routeId: string, status: "present" | "absent", timezone: string, companyId: string | null, run: RunName): Promise<{ attendance: StudentAttendance; previousStatus: 'present' | 'absent' | null }>;
  markStudentDroppedOff(studentId: string, driverId: string, routeId: string, timezone: string, run: RunName): Promise<{ result: 'no_row' | 'not_present' | 'dropped' | 'already'; attendance?: StudentAttendance }>;
  getAttendanceByRoute(routeId: string, dateString?: string, timezone?: string): Promise<StudentAttendance[]>;
  getAllAttendanceData(companyId?: string, timezone?: string): Promise<StudentAttendance[]>;
  getTodaysAttendanceForStudents(studentIds: string[], timezone?: string): Promise<StudentAttendance[]>;

  // Driver shift report operations
  createDriverShiftReport(report: InsertDriverShiftReport): Promise<DriverShiftReport>;
  getDriverShiftReports(driverId?: string, companyId?: string): Promise<DriverShiftReport[]>;

  // Admin request operations
  getAllAdminRequests(companyId?: string): Promise<AdminRequest[]>;
  getAdminRequestById(id: string): Promise<AdminRequest | undefined>;
  createAdminRequest(request: InsertAdminRequest): Promise<AdminRequest>;
  acknowledgeAdminRequest(id: string): Promise<AdminRequest | undefined>;
  completeAdminRequest(id: string): Promise<AdminRequest | undefined>;

  // Parent notification operations
  createParentNotification(notification: InsertParentNotification): Promise<ParentNotification>;

  // Q359 route skips ("not running" dates)
  createRouteSkipWithNotice(skip: InsertRouteSkip, notice: InsertParentNotification): Promise<{ skip: RouteSkip; notice: ParentNotification } | { overlap: true }>;
  getRouteSkipById(id: string): Promise<RouteSkip | undefined>;
  getUpcomingRouteSkips(companyId: string, today: string, routeIds?: string[]): Promise<Array<RouteSkip & { routeName: string }>>;
  cancelRouteSkipWithNotice(id: string, companyId: string, notice: InsertParentNotification): Promise<{ deleted: boolean; notice?: ParentNotification }>;
  getAllNotifications(companyId?: string): Promise<ParentNotification[]>;
  getNotificationsByRouteId(routeId: string): Promise<ParentNotification[]>;
  getNotificationsForParent(parentId: string, limit?: number): Promise<ParentNotification[]>;
  isParentNotificationVisibleToParent(id: string, parentId: string): Promise<boolean>;
  getReadParentNotificationIds(parentId: string, notificationIds: string[]): Promise<Set<string>>;
  markNotificationRead(notificationId: string, parentId: string): Promise<NotificationRead>;
  markAllNotificationsRead(parentId: string): Promise<void>;
  getUnreadCountForParent(parentId: string): Promise<number>;
  deleteNotification(id: string): Promise<boolean>;
  getNotificationById(id: string): Promise<ParentNotification | undefined>;

  // Multi-tenant authentication operations
  getUserByEmail(email: string): Promise<User | undefined>;
  getPasswordCredentials(userId: string): Promise<PasswordCredential | undefined>;
  createPasswordCredentials(userId: string, passwordHash: string): Promise<PasswordCredential>;
  createUserWithPassword(userData: Partial<UpsertUser>, passwordHash: string): Promise<User>;
  
  // Company operations
  getCompanyBySlug(slug: string): Promise<Company | undefined>;
  getCompanyById(id: string): Promise<Company | undefined>;
  getCompanyByStripeCustomerId(customerId: string): Promise<Company | undefined>;
  getCompanyByStripeSubscriptionId(subscriptionId: string): Promise<Company | undefined>;
  createCompany(company: InsertCompany): Promise<Company>;
  /** Q208: the company, its admin user and the admin's password credentials, in one transaction. */
  createCompanyWithAdmin(company: InsertCompany, adminUser: Partial<UpsertUser>, passwordHash: string): Promise<{ company: Company; user: User }>;
  updateCompany(id: string, updates: Partial<InsertCompany>): Promise<Company | undefined>;
  // Q403: Postgres knows this time zone (true), refuses it (false, 22023) or
  // the probe failed (null). Never throws, never logs.
  isKnownPgZone(tz: string): Promise<boolean | null>;
  /** Q208: set stripeCustomerId only while it is still empty; undefined when another request set it first. */
  setCompanyStripeCustomerIfEmpty(companyId: string, customerId: string): Promise<Company | undefined>;
  /** Q212: write the subscription fields only while the stored subscription id is still the one read; undefined when it changed. */
  setCompanySubscriptionIfUnchanged(companyId: string, expectedSubscriptionId: string | null, updates: Partial<InsertCompany>): Promise<Company | undefined>;
  getAllCompanies(): Promise<Company[]>;
  getCompaniesByStatus(status: string): Promise<Company[]>;
  approveCompany(id: string, approvedBy: string): Promise<{ company: Company; firstApproval: boolean } | undefined>;
  suspendCompany(id: string, suspendedBy: string, reason?: string): Promise<Company | undefined>;
  rejectCompany(id: string): Promise<Company | undefined>;
  
  // Invitation operations
  createInvitation(invitation: InsertInvitation): Promise<Invitation>;
  getInvitationByToken(token: string): Promise<Invitation | undefined>;
  acceptInvitation(token: string, userId: string): Promise<Invitation | undefined>;
  
  // Password reset operations
  setPasswordResetToken(userId: string, token: string, expiresAt: Date): Promise<void>;
  getCredentialsByResetToken(token: string): Promise<PasswordCredential | undefined>;
  deleteSessionsForUser(userId: string, executor?: DbExecutor): Promise<number>;
  resetPasswordAndEndSessions(userId: string, passwordHash: string, resetTokenHash: string): Promise<boolean>;
  clearPasswordResetToken(userId: string): Promise<void>;

  // Link code operations (Parent-Child linking system)
  generateLinkCode(studentId: string, createdById: string, maxUses?: number, expiresInDays?: number, companyId?: string, executor?: DbExecutor): Promise<LinkCode>;
  getLinkCodeByCode(code: string): Promise<LinkCode | undefined>;
  getLinkCodeById(id: string): Promise<LinkCode | undefined>;
  getLinkCodesByStudentId(studentId: string): Promise<LinkCode[]>;
  useLinkCode(code: string, parentId: string, codeCompanyId: string): Promise<{ success: boolean; error?: string; alreadyLinked?: boolean; link?: ParentChildLink }>;
  revokeLinkCode(codeId: string): Promise<LinkCode | undefined>;
  regenerateLinkCode(studentId: string, createdById: string, companyId: string | null): Promise<LinkCode>;
  
  // Parent-Child link operations
  getLinkedStudentsByParentId(parentId: string): Promise<Student[]>;
  getLinkedParentsByStudentId(studentId: string): Promise<LinkedParentSummary[]>;
  unlinkParentFromStudent(parentId: string, studentId: string): Promise<boolean>;
  getParentChildLink(parentId: string, studentId: string): Promise<ParentChildLink | undefined>;

  // Direct messaging operations
  sendDirectMessage(message: InsertDirectMessage): Promise<DirectMessage>;
  getConversation(userId1: string, userId2: string, studentId?: string, companyId?: string): Promise<DirectMessage[]>;
  getConversationsForUser(userId: string, companyId?: string): Promise<{ recipientId: string; recipientName: string; lastMessage: string; unreadCount: number; lastMessageAt: Date }[]>;
  getUsersByIds(ids: string[]): Promise<UserNameRow[]>;
  markMessageAsRead(messageId: string, recipientId: string): Promise<DirectMessage | undefined>;
  markConversationAsRead(userId: string, otherUserId: string, companyId?: string): Promise<void>;
  getUnreadMessageCount(userId: string, companyId?: string): Promise<number>;
  getDriversForParent(parentId: string, companyId?: string): Promise<User[]>;
  getParentsForDriver(driverId: string, companyId: string): Promise<User[]>;
  getAlertRecipients(companyId: string, routeId: string | null): Promise<string[]>;
  filterPushRecipients(userIds: string[], companyId: string | null | undefined): Promise<string[]>;

  // Student check-in operations (Bluetooth boarding)
  enableStudentCheckIn(studentId: string, parentId: string, deviceId: string, companyId?: string, timezone?: string): Promise<StudentCheckIn>;
  disableStudentCheckIn(studentId: string, timezone?: string): Promise<boolean>;
  getActiveCheckInsForRoute(routeId: string, timezone?: string): Promise<StudentCheckIn[]>;
  getCheckInById(checkInId: string): Promise<StudentCheckIn | undefined>;
  confirmStudentBoarded(checkInId: string, driverId: string, busId: string, routeId: string): Promise<StudentCheckIn | undefined>;
  confirmStudentDroppedOff(checkInId: string): Promise<StudentCheckIn | undefined>;
  getTodayCheckInsForStudents(studentIds: string[], timezone?: string): Promise<StudentCheckIn[]>;

  // Driver invitation operations
  createDriverInvitation(driverId: string, email: string, companyId: string, tokenHash: string, expiresAt: Date): Promise<DriverInvitation>;
  getDriverInvitationByTokenHash(tokenHash: string): Promise<DriverInvitation | undefined>;
  getPendingInvitationByDriverId(driverId: string): Promise<DriverInvitation | undefined>;
  acceptDriverInvitation(invitationId: string): Promise<DriverInvitation | undefined>;
  expireDriverInvitation(invitationId: string): Promise<void>;
  hasDriverSetupPassword(driverId: string): Promise<boolean>;

  // System notification operations
  createSystemNotification(notification: InsertSystemNotification): Promise<SystemNotification>;
  createSystemNotifications(rows: InsertSystemNotification[]): Promise<SystemNotification[]>;
  getParentRecipientsForRouteEvent(companyId: string, routeId: string, opts: { schoolId?: string; stopId?: string; studentIds?: string[] }): Promise<Array<{ parentId: string; studentId: string; firstName: string }>>;
  getSystemNotificationsForAdmin(companyId: string, limit?: number): Promise<SystemNotification[]>;
  getSystemNotificationsForDriver(driverId: string, companyId: string, limit?: number): Promise<SystemNotification[]>;
  getSystemNotificationsForParent(parentId: string, companyId: string | null, limit?: number): Promise<SystemNotification[]>;
  isSystemNotificationVisibleToParent(id: string, parentId: string, companyId: string | null): Promise<boolean>;
  markParentOwnSystemNotificationsRead(parentId: string, companyId: string | null): Promise<number>;
  isParentLinkedToCompany(parentId: string, companyId: string): Promise<boolean>;
  getSystemNotificationById(id: string): Promise<SystemNotification | undefined>;
  markSystemNotificationAsRead(notificationId: string): Promise<SystemNotification | undefined>;
  deleteSystemNotification(id: string): Promise<boolean>;
  getUnreadNotificationCountForAdmin(companyId: string): Promise<UnreadNoticeCounts>;
  getUnreadNotificationCountForDriver(driverId: string, companyId: string): Promise<UnreadNoticeCounts>;
  getUnreadNotificationCountForParent(parentId: string, companyId: string | null): Promise<number>;

  // Bus journey tracking operations
  createBusJourney(busId: string, driverId: string, routeId: string, companyId: string, homebaseAddress?: string): Promise<BusJourney>;
  getTodayBusJourney(busId: string, timezone?: string): Promise<BusJourney | undefined>;
  updateJourneyEvent(journeyId: string, eventType: 'depart_homebase' | 'arrive_school' | 'depart_school' | 'arrive_homebase', schoolId?: string): Promise<BusJourney | undefined>;
  // Q396: the company's journeys on its local days fromDate..toDate (YYYY-MM-DD).
  getBusJourneysForDateRange(companyId: string, fromDate: string, toDate: string, timezone: string): Promise<BusJourney[]>;
  // Q396: batched reads for the journeys report (one query each), with
  // companyId so the caller can keep its per-row tenant check.
  getBusesByIds(ids: string[]): Promise<Pick<Bus, 'id' | 'busNumber' | 'companyId'>[]>;
  getUserNamesWithCompanyByIds(ids: string[]): Promise<Pick<User, 'id' | 'firstName' | 'lastName' | 'companyId'>[]>;
  getBusJourneysByBus(busId: string, limit?: number): Promise<BusJourney[]>;

  // Route stop completion tracking
  markStopCompleted(data: { routeStopId: string; routeId: string; driverId: string; busId: string; companyId: string; stopSequence: number; run: RunName }, timezone: string): Promise<{ completion: RouteStopCompletion; first: boolean }>;
  // Q397: run given → only that run's completions; omitted → the whole day.
  getTodayCompletedStops(routeId: string, timezone?: string, run?: RunName): Promise<RouteStopCompletion[]>;
  getLastCompletedStop(routeId: string, timezone?: string, run?: RunName): Promise<RouteStopCompletion | undefined>;
  // Q393a: stamps departed_at on today's newest completion of the stop by this
  // driver (once). null = the write failed.
  markStopDeparted(routeStopId: string, routeId: string, driverId: string, timezone: string, run: RunName): Promise<StopDepartedResult | null>;

  // Q393a trip record. Add-only: no method updates or deletes a trip_events
  // row, and trips rows change only through the methods below. Each returns
  // null on a failed read or write and never throws.
  // Q393f: { trip } (null = no open trip) or null when the read failed, so a
  // caller can fail closed.
  readOpenTripForDriver(driverId: string): Promise<{ trip: Trip | null } | null>;
  // Q399a1: the run of the newest open trip on this route, company and local
  // day; null when there is none or the read failed (the caller uses the clock).
  getOpenTripRunForRoute(routeId: string, companyId: string, localDate: string): Promise<RunName | null>;
  getTripWithEvents(tripId: string): Promise<TripWithEvents | null>;
  startTrip(data: StartTripInput): Promise<StartTripResult | null>;
  // Q393l: adds only to an OPEN trip ('not_open' otherwise).
  addTripEventOnce(tripId: string, eventType: TripEventType, place: TripPlace, fields: TripEventFields): Promise<{ result: 'added'; event: TripEvent } | { result: 'already' | 'not_found' | 'not_open' } | null>;
  // Q393n1/Q393p1: a late_driver or admin_fix row under the trip lock:
  // 'duplicate' (the same as the newest fix of that original), 'too_many'
  // (cap 100 per source) or 'added'; null on failure.
  addTripEventGuarded(tripId: string, companyId: string, eventType: TripEventType, fields: TripEventFields & { source: 'late_driver' | 'admin_fix' }): Promise<GuardedTripEventResult | null>;
  getTripsForCompanyDay(companyId: string, localDate: string, filters?: TripDayFilters): Promise<Trip[] | null>;
  getEventsForTrips(tripIds: string[]): Promise<TripEvent[] | null>;
  markChildrenChecked(tripId: string, user: TripActor): Promise<ChildrenCheckedResult | null>;
  closeTrip(tripId: string, user: TripActor): Promise<CloseTripResult | null>;
  closeTripIncomplete(tripId: string, admin: TripActor, reason: string): Promise<CloseTripResult | null>;

  // Device token operations (push notifications)
  registerDeviceToken(userId: string, token: string, platform: string): Promise<DeviceToken>;
  deactivateDeviceTokenForUser(userId: string, token: string): Promise<void>;
  deactivateDeviceTokenById(id: string): Promise<void>;
  deactivateWebDeviceTokensForUser(userId: string): Promise<void>;
  deactivateDeviceTokensForUser(userId: string): Promise<void>;
  deleteOwnAccount(userId: string): Promise<'deleted' | 'not_found' | 'on_duty'>;
  getParentAccountsForCompany(companyId: string): Promise<ParentAccountRow[]>;
  removeParentAccountByAdmin(parentId: string, companyId: string): Promise<'removed' | 'not_found' | 'other_school'>;
  getDeviceTokensForUser(userId: string): Promise<DeviceToken[]>;
  getDeviceTokensForUsers(userIds: string[]): Promise<DeviceToken[]>;
}

// Per-parent copy (Q88): a system notice addressed to ONE parent, i.e. the
// per-parent bus-event rows (recipient_role 'parent' AND recipient_id set).
// Admins never see, mark read or delete these. The SQL fragment and the JS
// check below are the same rule; change both together.
const perParentCopySql = and(eq(systemNotifications.recipientRole, 'parent'), isNotNull(systemNotifications.recipientId))!;
export function isPerParentCopy(row: { recipientRole: string | null; recipientId: string | null }): boolean {
  return row.recipientRole === 'parent' && row.recipientId != null;
}

// The parent's children (linked via parentChildLinks only; students.parentId
// grants nothing, Q192), with their routes and companies.
type ParentChildScope = {
  children: Array<{ routeId: string | null; companyId: string | null }>;
  routeIds: string[];
  companyIds: string[];
};

// Q295: deactivateDriver (archive) appends `_deleted_<ms>` to the email so the
// address can be reused. A row carrying it is an archived account, whatever
// its isActive says.
export const ARCHIVED_EMAIL_SUFFIX = /_deleted_\d+$/;
const ARCHIVED_EMAIL_SQL = '_deleted_[0-9]+$';
/** The address before archiving, or null when the email carries no archive suffix. */
export function emailBeforeArchive(email: string | null): string | null {
  return email && ARCHIVED_EMAIL_SUFFIX.test(email) ? email.replace(ARCHIVED_EMAIL_SUFFIX, '') : null;
}

export class DatabaseStorage implements IStorage {
  // User operations
  async getUser(id: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user;
  }

  async upsertUser(userData: UpsertUser): Promise<User> {
    const [user] = await db
      .insert(users)
      .values(userData)
      .onConflictDoUpdate({
        target: users.id,
        set: {
          ...userData,
          updatedAt: new Date(),
        },
      })
      .returning();
    return user;
  }

  // Q330: change a role, but never take away a school's last active admin.
  // One transaction: the company row is locked (FOR NO KEY UPDATE) first, so two
  // admins demoting each other at once run one after the other and the
  // second sees the first's change. Only role 'admin' counts (not
  // driver_admin), only active rows, only this company.
  async updateUserRoleKeepingAdmin(userId: string, companyId: string | null, role: string): Promise<RoleChangeResult> {
    return await db.transaction(async (tx): Promise<RoleChangeResult> => {
      if (companyId) {
        // Q337: 'no key update' still serialises concurrent role changes in
        // this school but doesn't block inserts that reference it (FK checks
        // take FOR KEY SHARE).
        await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).for('no key update');
      }
      const [target] = await tx
        .select({ id: users.id, companyId: users.companyId, role: users.role, isActive: users.isActive })
        .from(users)
        .where(eq(users.id, userId))
        .for('update');
      if (!target || target.companyId !== companyId) return { status: 'not_found' };

      if (target.role === 'admin' && target.isActive !== false && role !== 'admin' && target.companyId) {
        const [{ others }] = await tx
          .select({ others: sql<number>`count(*)::int` })
          .from(users)
          .where(and(
            eq(users.companyId, target.companyId),
            eq(users.role, 'admin'),
            sql`${users.isActive} is not false`,
            ne(users.id, target.id),
          ));
        if (others === 0) return { status: 'last_admin' };
      }

      const [updated] = await tx
        .update(users)
        .set({ role: role as User['role'], updatedAt: new Date() })
        .where(eq(users.id, userId))
        .returning();
      return updated ? { status: 'updated', user: updated } : { status: 'not_found' };
    });
  }

  async getUsersByCompanyId(companyId: string): Promise<User[]> {
    return await db.select().from(users).where(eq(users.companyId, companyId)).orderBy(asc(users.firstName));
  }

  async updateDriverProfile(id: string, updates: Partial<User>): Promise<User | undefined> {
    const [user] = await db
      .update(users)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    return user;
  }

  async getAllDrivers(companyId: string): Promise<User[]> {
    return await db
      .select()
      .from(users)
      .where(
        and(
          or(eq(users.role, 'driver'), eq(users.role, 'driver_admin')),
          eq(users.companyId, companyId)
        )
      )
      .orderBy(asc(users.lastName), asc(users.firstName));
  }

  async getActiveDrivers(companyId: string): Promise<User[]> {
    return await db
      .select()
      .from(users)
      .where(
        and(
          or(eq(users.role, 'driver'), eq(users.role, 'driver_admin')),
          eq(users.companyId, companyId),
          eq(users.isActive, true),
          // Q295: never an archived (suffixed) email, even if isActive was turned back on.
          sql`coalesce(${users.email}, '') !~ ${ARCHIVED_EMAIL_SQL}`
        )
      )
      .orderBy(asc(users.lastName), asc(users.firstName));
  }

  async getArchivedDrivers(companyId: string): Promise<User[]> {
    return await db
      .select()
      .from(users)
      .where(
        and(
          or(eq(users.role, 'driver'), eq(users.role, 'driver_admin')),
          eq(users.companyId, companyId),
          // Q295: an archived (suffixed) email is listed here even if isActive is true.
          or(eq(users.isActive, false), sql`coalesce(${users.email}, '') ~ ${ARCHIVED_EMAIL_SQL}`)
        )
      )
      .orderBy(asc(users.lastName), asc(users.firstName));
  }

  async deactivateDriver(driverId: string, companyId: string): Promise<User | undefined> {
    // Verify driver belongs to company
    const driver = await this.getUser(driverId);
    if (!driver || (driver.role !== 'driver' && driver.role !== 'driver_admin') || driver.companyId !== companyId) {
      return undefined;
    }

    // Q84: one transaction, so the archive and the session delete land together
    // or not at all (a failure rolls back and the route answers 500).
    return await db.transaction(async (tx) => {
      // Clear bus assignment if any. Q322: the bus also leaves its route (a
      // bus with no driver never keeps a route link), and a bus that was
      // on_route becomes idle; any other status stays as it is.
      await tx
        .update(buses)
        .set({
          driverId: null,
          currentRouteId: null,
          status: sql`case when ${buses.status} = 'on_route' then 'idle'::bus_status else ${buses.status} end`,
          lastUpdated: new Date(),
        })
        .where(and(eq(buses.driverId, driverId), eq(buses.companyId, companyId)));

      // Clear route driver assignment if any
      await tx
        .update(routes)
        .set({ driverId: null, updatedAt: new Date() })
        .where(and(eq(routes.driverId, driverId), eq(routes.companyId, companyId)));

      // Delete password credentials to allow email reuse
      await tx
        .delete(passwordCredentials)
        .where(eq(passwordCredentials.userId, driverId));

      // Delete driver invitations
      await tx
        .delete(driverInvitations)
        .where(eq(driverInvitations.driverId, driverId));

      // Clear email by appending deleted suffix so it can be reused
      const deletedEmail = driver.email ? `${driver.email}_deleted_${Date.now()}` : null;

      // Clear user route assignment, email, and set off duty
      const [updatedDriver] = await tx
        .update(users)
        .set({
          isActive: false,
          isOnDuty: false,
          assignedRouteId: null,
          email: deletedEmail,
          updatedAt: new Date()
        })
        .where(eq(users.id, driverId))
        .returning();

      // Q84: end the driver's sessions (only after the company / role check
      // above), so an unused old session can't come back on reactivate.
      await this.deleteSessionsForUser(driverId, tx);

      return updatedDriver;
    });
  }

  // Q343: the id of ANOTHER user (any company, active or not) whose email
  // matches case-insensitively, or undefined. One single-row query.
  async findOtherUserIdByEmail(email: string, excludeUserId: string): Promise<string | undefined> {
    const [taken] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(sql`lower(${users.email}) = lower(${email})`, ne(users.id, excludeUserId)))
      .limit(1);
    return taken?.id;
  }

  async reactivateDriver(driverId: string, companyId: string): Promise<User | undefined> {
    // Verify driver belongs to company
    const driver = await this.getUser(driverId);
    if (!driver || (driver.role !== 'driver' && driver.role !== 'driver_admin') || driver.companyId !== companyId) {
      return undefined;
    }

    // Q295: archiving appended `_deleted_<ms>` to the email (and removed the
    // password). Reactivating used to leave that email, so the driver was
    // listed Active yet could never sign in or get a reset link. Restore the
    // original address; the driver then sets a password with "Forgot
    // password". If another account now holds that address, refuse (the
    // route answers its not-found 404) and the driver stays archived.
    const originalEmail = emailBeforeArchive(driver.email);
    if (originalEmail !== null) {
      if (await this.findOtherUserIdByEmail(originalEmail, driverId)) return undefined;
    }

    const [updatedDriver] = await db
      .update(users)
      .set({
        isActive: true,
        ...(originalEmail !== null ? { email: originalEmail } : {}),
        updatedAt: new Date()
      })
      .where(eq(users.id, driverId))
      .returning();

    return updatedDriver;
  }

  async getOnDutyDrivers(companyId?: string): Promise<User[]> {
    const conditions = [or(eq(users.role, 'driver'), eq(users.role, 'driver_admin'))!, eq(users.isOnDuty, true)];
    if (companyId) {
      conditions.push(eq(users.companyId, companyId));
    }
    const onDutyDrivers = await db
      .select()
      .from(users)
      .where(and(...conditions))
      .orderBy(asc(users.lastName), asc(users.firstName));
    return onDutyDrivers;
  }

  async createDriver(driverData: UpsertUser): Promise<User> {
    const [driver] = await db
      .insert(users)
      .values({
        ...driverData,
        role: 'driver',
        isActive: true,
      })
      .returning();
    return driver;
  }

  async createEmployee(data: { firstName: string; lastName: string; email: string; role: 'driver' | 'admin'; companyId?: string | null }): Promise<User> {
    const [employee] = await db
      .insert(users)
      .values({
        id: crypto.randomUUID(),
        firstName: data.firstName,
        lastName: data.lastName,
        email: data.email,
        role: data.role,
        companyId: data.companyId ?? null,
        isActive: true,
      })
      .returning();
    return employee;
  }

  // User count operations for plan limits
  async getStaffUserCount(companyId: string): Promise<number> {
    const result = await db
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .where(
        and(
          eq(users.companyId, companyId),
          or(eq(users.role, 'admin'), eq(users.role, 'driver'), eq(users.role, 'driver_admin'))
        )
      );
    return Number(result[0]?.count) || 0;
  }

  async getParentUserCount(companyId: string): Promise<number> {
    const result = await db
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .where(
        and(
          eq(users.companyId, companyId),
          eq(users.role, 'parent')
        )
      );
    return Number(result[0]?.count) || 0;
  }

  async canCreateUser(companyId: string, role: string): Promise<{ allowed: boolean; reason?: string }> {
    const company = await this.getCompanyById(companyId);
    if (!company) {
      return { allowed: false, reason: 'Company not found' };
    }

    const staffLimit = company.staffUserLimit;
    const parentLimit = company.parentUserLimit;

    // Check if this is a staff role (admin or driver or driver_admin)
    if (role === 'admin' || role === 'driver' || role === 'driver_admin') {
      // Null means unlimited
      if (staffLimit === null) {
        return { allowed: true };
      }
      const currentStaffCount = await this.getStaffUserCount(companyId);
      if (currentStaffCount >= staffLimit) {
        return { 
          allowed: false, 
          reason: `Staff user limit reached (${staffLimit}). Upgrade your plan to add more staff users.` 
        };
      }
      return { allowed: true };
    }

    // Check if this is a parent role
    if (role === 'parent') {
      // parentLimit of 0 means parents are not allowed
      if (parentLimit === 0) {
        return { 
          allowed: false, 
          reason: 'Parent accounts are not available on the Starter plan. Upgrade to Professional or Enterprise.' 
        };
      }
      // Null means unlimited
      if (parentLimit === null) {
        return { allowed: true };
      }
      const currentParentCount = await this.getParentUserCount(companyId);
      if (currentParentCount >= parentLimit) {
        return { 
          allowed: false, 
          reason: `Parent user limit reached (${parentLimit}). Upgrade your plan to add more parent users.` 
        };
      }
      return { allowed: true };
    }

    // Unknown role: refuse (CD-6; every real caller passes a known role).
    return { allowed: false, reason: 'Unknown role' };
  }

  // School operations
  async getAllSchools(companyId?: string): Promise<School[]> {
    return await db
      .select()
      .from(schools)
      .where(companyId ? eq(schools.companyId, companyId) : undefined)
      .orderBy(asc(schools.name));
  }

  async createSchool(school: InsertSchool): Promise<School> {
    const [newSchool] = await db.insert(schools).values(school).returning();
    return newSchool;
  }

  async getSchoolById(id: string): Promise<School | undefined> {
    const [school] = await db.select().from(schools).where(eq(schools.id, id));
    return school;
  }

  async getSchoolsByIds(ids: string[]): Promise<School[]> {
    if (ids.length === 0) return [];
    return await db.select().from(schools).where(inArray(schools.id, ids));
  }

  async updateSchool(id: string, data: Partial<InsertSchool>): Promise<School | undefined> {
    const [updated] = await db.update(schools).set(data).where(eq(schools.id, id)).returning();
    return updated;
  }

  async deleteSchool(id: string): Promise<boolean> {
    // Remove from route_schools first
    await db.delete(routeSchools).where(eq(routeSchools.schoolId, id));
    // Remove from route_stops
    await db.delete(routeStops).where(eq(routeStops.schoolId, id));
    // Unlink students (set schoolId to null)
    await db.update(students).set({ schoolId: null }).where(eq(students.schoolId, id));
    // Delete the school
    await db.delete(schools).where(eq(schools.id, id));
    return true;
  }

  // Route operations
  // Q170: active routes only by default (a NULL isActive counts as active);
  // { archived: true } gives archived routes only.
  async getAllRoutes(companyId?: string, opts?: { archived?: boolean }): Promise<Route[]> {
    const activeFilter = opts?.archived
      ? eq(routes.isActive, false)
      : sql`${routes.isActive} IS DISTINCT FROM false`;
    const routesWithStopCount = await db
      .select({
        id: routes.id,
        name: routes.name,
        description: routes.description,
        driverId: routes.driverId,
        busNumber: routes.busNumber,
        isActive: routes.isActive,
        estimatedDuration: routes.estimatedDuration,
        createdAt: routes.createdAt,
        updatedAt: routes.updatedAt,
        stopCount: sql<number>`COUNT(DISTINCT CASE WHEN ${routeStops.schoolId} IS NOT NULL THEN ${routeStops.schoolId} END)`.as('stopCount')
      })
      .from(routes)
      .leftJoin(routeStops, eq(routes.id, routeStops.routeId))
      .where(companyId ? and(eq(routes.companyId, companyId), activeFilter) : activeFilter)
      .groupBy(routes.id, routes.name, routes.description, routes.driverId, routes.busNumber, routes.isActive, routes.estimatedDuration, routes.createdAt, routes.updatedAt)
      .orderBy(asc(routes.name));
    
    return routesWithStopCount.map(route => ({
      ...route,
      stopCount: Number(route.stopCount) || 0
    })) as any[];
  }

  async getRouteById(id: string): Promise<Route | undefined> {
    const [route] = await db.select().from(routes).where(eq(routes.id, id));
    return route;
  }

  async getRoutesByIds(ids: string[]): Promise<Route[]> {
    if (ids.length === 0) return [];
    return await db.select().from(routes).where(inArray(routes.id, ids));
  }

  // Q170 r2: active routes only (archiving clears driverId; this also hides
  // an archived route left with a driver by bad data).
  async getRoutesByDriverId(driverId: string): Promise<Route[]> {
    return await db.select().from(routes).where(and(
      eq(routes.driverId, driverId),
      sql`${routes.isActive} IS DISTINCT FROM false`,
    ));
  }

  async createRoute(route: InsertRoute): Promise<Route> {
    const [newRoute] = await db.insert(routes).values(route).returning();
    return newRoute;
  }

  async updateRoute(id: string, updates: Partial<InsertRoute>): Promise<Route | undefined> {
    const updateData = {
      ...updates,
      updatedAt: new Date(),
    };
    
    const [updatedRoute] = await db
      .update(routes)
      .set(updateData)
      .where(eq(routes.id, id))
      .returning();
    return updatedRoute;
  }

  async deleteRoute(id: string): Promise<boolean> {
    const result = await db.delete(routes).where(eq(routes.id, id));
    return result.rowCount !== null && result.rowCount > 0;
  }

  // Q170: archive hides the route from the lists and drops the route's own driver.
  async archiveRoute(id: string): Promise<boolean> {
    const result = await db
      .update(routes)
      .set({ isActive: false, driverId: null, updatedAt: new Date() })
      .where(eq(routes.id, id));
    return result.rowCount !== null && result.rowCount > 0;
  }

  // Q170: restore re-lists it; driverId stays null (the admin re-assigns with Edit).
  async restoreRoute(id: string): Promise<boolean> {
    const result = await db
      .update(routes)
      .set({ isActive: true, updatedAt: new Date() })
      .where(eq(routes.id, id));
    return result.rowCount !== null && result.rowCount > 0;
  }

  // Q170: what still uses the route now, inside its company. COUNTs only.
  async countRouteUsers(routeId: string, companyId: string | null): Promise<{ students: number; buses: number; drivers: number }> {
    const inCompany = (col: AnyColumn) => (companyId ? eq(col, companyId) : isNull(col));
    const n = sql<number>`count(*)::int`;
    const [[st], [bu], [dr]] = await Promise.all([
      db.select({ n }).from(students).where(and(
        eq(students.routeId, routeId),
        sql`${students.isActive} IS DISTINCT FROM false`,
        inCompany(students.companyId),
      )),
      db.select({ n }).from(buses).where(and(eq(buses.currentRouteId, routeId), inCompany(buses.companyId))),
      db.select({ n }).from(users).where(and(eq(users.assignedRouteId, routeId), inCompany(users.companyId))),
    ]);
    return { students: Number(st?.n) || 0, buses: Number(bu?.n) || 0, drivers: Number(dr?.n) || 0 };
  }

  // Q170: every row that records the route's past (any company), plus every
  // student on it, archived ones included. COUNTs only.
  async countRouteHistory(routeId: string): Promise<number> {
    const n = sql<number>`count(*)::int`;
    const rows = await Promise.all([
      db.select({ n }).from(attendance).where(eq(attendance.routeId, routeId)),
      db.select({ n }).from(schoolVisits).where(eq(schoolVisits.routeId, routeId)),
      db.select({ n }).from(studentAttendance).where(eq(studentAttendance.routeId, routeId)),
      db.select({ n }).from(driverShiftReports).where(eq(driverShiftReports.routeId, routeId)),
      db.select({ n }).from(parentNotifications).where(eq(parentNotifications.routeId, routeId)),
      db.select({ n }).from(studentCheckIns).where(eq(studentCheckIns.routeId, routeId)),
      db.select({ n }).from(systemNotifications).where(eq(systemNotifications.routeId, routeId)),
      db.select({ n }).from(busJourneys).where(eq(busJourneys.routeId, routeId)),
      db.select({ n }).from(routeStopCompletions).where(eq(routeStopCompletions.routeId, routeId)),
      db.select({ n }).from(students).where(eq(students.routeId, routeId)),
    ]);
    return rows.reduce((sum, [r]) => sum + (Number(r?.n) || 0), 0);
  }

  // Q170: the route's own stops and route_schools rows, then the route, in one
  // transaction. A foreign-key error (23503) rolls back and is reported as
  // fkBlocked; anything else is rethrown.
  async deleteRouteCompletely(id: string): Promise<{ deleted: boolean; fkBlocked?: boolean }> {
    try {
      return await db.transaction(async (tx) => {
        await tx.delete(routeStops).where(eq(routeStops.routeId, id));
        await tx.delete(routeSchools).where(eq(routeSchools.routeId, id));
        const result = await tx.delete(routes).where(eq(routes.id, id));
        return { deleted: result.rowCount !== null && result.rowCount > 0 };
      });
    } catch (e) {
      if (pgError(e)?.code === '23503') return { deleted: false, fkBlocked: true };
      throw e;
    }
  }

  // Route stop operations
  async getStopsByRouteId(routeId: string): Promise<RouteStop[]> {
    return await db
      .select()
      .from(routeStops)
      .where(eq(routeStops.routeId, routeId))
      .orderBy(asc(routeStops.order));
  }

  async getRouteStopsByIds(ids: string[]): Promise<RouteStop[]> {
    if (ids.length === 0) return [];
    return await db.select().from(routeStops).where(inArray(routeStops.id, ids));
  }

  async getRouteStopById(id: string): Promise<RouteStop | undefined> {
    const [stop] = await db.select().from(routeStops).where(eq(routeStops.id, id));
    return stop;
  }

  async createRouteStop(stop: InsertRouteStop): Promise<RouteStop> {
    const [newStop] = await db.insert(routeStops).values(stop).returning();
    return newStop;
  }

  async updateRouteStop(id: string, updates: Partial<InsertRouteStop>): Promise<RouteStop | undefined> {
    const [updatedStop] = await db
      .update(routeStops)
      .set(updates)
      .where(eq(routeStops.id, id))
      .returning();
    return updatedStop;
  }

  async deleteRouteStop(id: string): Promise<boolean> {
    const result = await db.delete(routeStops).where(eq(routeStops.id, id));
    return result.rowCount !== null && result.rowCount > 0;
  }

  // Route school operations
  async getSchoolsByRouteId(routeId: string): Promise<School[]> {
    const result = await db
      .select({
        id: schools.id,
        name: schools.name,
        address: schools.address,
        latitude: schools.latitude,
        longitude: schools.longitude,
        companyId: schools.companyId,
        createdAt: schools.createdAt,
      })
      .from(routeSchools)
      .innerJoin(schools, eq(routeSchools.schoolId, schools.id))
      .where(eq(routeSchools.routeId, routeId))
      .orderBy(asc(routeSchools.order));
    
    return result;
  }

  async addSchoolToRoute(routeId: string, schoolId: string): Promise<RouteSchool> {
    // Get the current max order for this route
    const [maxOrder] = await db
      .select({ maxOrder: sql<number>`COALESCE(MAX(${routeSchools.order}), -1)` })
      .from(routeSchools)
      .where(eq(routeSchools.routeId, routeId));

    const nextOrder = (maxOrder?.maxOrder ?? -1) + 1;

    const [routeSchool] = await db
      .insert(routeSchools)
      .values({ routeId, schoolId, order: nextOrder })
      .returning();
    return routeSchool;
  }

  async removeSchoolFromRoute(routeId: string, schoolId: string): Promise<boolean> {
    const result = await db
      .delete(routeSchools)
      .where(and(
        eq(routeSchools.routeId, routeId),
        eq(routeSchools.schoolId, schoolId)
      ));
    return result.rowCount !== null && result.rowCount > 0;
  }

  async removeStopsBySchoolFromRoute(routeId: string, schoolId: string): Promise<boolean> {
    const result = await db
      .delete(routeStops)
      .where(and(
        eq(routeStops.routeId, routeId),
        eq(routeStops.schoolId, schoolId)
      ));
    return result.rowCount !== null && result.rowCount > 0;
  }

  // Student operations
  async getAllStudents(companyId?: string): Promise<Student[]> {
    return await db
      .select()
      .from(students)
      .where(companyId ? eq(students.companyId, companyId) : undefined)
      .orderBy(asc(students.lastName), asc(students.firstName));
  }

  async getStudentById(id: string): Promise<Student | undefined> {
    const [student] = await db
      .select()
      .from(students)
      .where(eq(students.id, id));
    return student;
  }

  async getStudentsByRouteId(routeId: string): Promise<Student[]> {
    return await db
      .select()
      .from(students)
      .where(eq(students.routeId, routeId))
      .orderBy(asc(students.grade), asc(students.lastName));
  }

  async getStudentsByStopId(stopId: string): Promise<Student[]> {
    return await db
      .select()
      .from(students)
      .where(eq(students.stopId, stopId))
      .orderBy(asc(students.lastName));
  }

  async getStudentsBySchoolId(schoolId: string): Promise<Student[]> {
    return await db
      .select()
      .from(students)
      .where(eq(students.schoolId, schoolId))
      .orderBy(asc(students.lastName));
  }

  async createStudent(student: InsertStudent): Promise<Student> {
    const [newStudent] = await db.insert(students).values(student).returning();
    return newStudent;
  }

  async updateStudent(id: string, updates: Partial<InsertStudent>): Promise<Student | undefined> {
    const [updatedStudent] = await db
      .update(students)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(students.id, id))
      .returning();
    return updatedStudent;
  }

  async deleteStudent(id: string): Promise<boolean> {
    const result = await db.delete(students).where(eq(students.id, id));
    return result.rowCount !== null && result.rowCount > 0;
  }

  // Attendance operations
  //
  // Note: compares attendance.date against the calendar day in the supplied
  // IANA zone via onLocalDay (UTC wall time -> tenant day). The previous implementation used
  // JavaScript setHours(0,0,0,0) which is always server-local — on a UTC
  // host that meant an EST school's "today" was shifted by 4-5 hours.
  // `dateString` is the canonical YYYY-MM-DD for that day in the caller's tz.
  async getAttendanceByDate(dateString: string, companyId?: string, timezone: string = 'UTC'): Promise<Attendance[]> {
    const conditions = [
      onLocalDay(attendance.date, timezone, dateString),
    ];
    if (companyId) {
      conditions.push(eq(attendance.companyId, companyId));
    }
    return await db.select().from(attendance).where(and(...conditions));
  }

  async createAttendance(attendanceRecord: InsertAttendance): Promise<Attendance> {
    const [newAttendance] = await db.insert(attendance).values(attendanceRecord).returning();
    return newAttendance;
  }

  // Parent-reported absence for a calendar day in the company's zone.
  // attendance.date is `timestamp without time zone` holding UTC wall time.
  // Storing local NOON of the reported day in the company zone (converted to
  // UTC wall time) makes onLocalDay(attendance.date, tz, day) return that day
  // in every zone; noon avoids DST gaps at midnight. tz and date stay bound
  // parameters (S-19).
  async createParentAbsence(data: { studentId: string; routeId: string; companyId: string | null; dateString: string; timezone: string; notes: string }): Promise<Attendance> {
    const [row] = await db
      .insert(attendance)
      .values({
        studentId: data.studentId,
        routeId: data.routeId,
        companyId: data.companyId,
        isAbsent: true,
        notes: data.notes,
        date: sql`((${data.dateString}::date + time '12:00') AT TIME ZONE ${data.timezone}) AT TIME ZONE 'UTC'`,
      })
      .returning();
    return row;
  }

  async updateAttendance(id: string, updates: Partial<InsertAttendance>): Promise<Attendance | undefined> {
    const [updatedAttendance] = await db
      .update(attendance)
      .set(updates)
      .where(eq(attendance.id, id))
      .returning();
    return updatedAttendance;
  }

  // Bus operations
  async getAllBuses(companyId?: string): Promise<Bus[]> {
    return await db
      .select()
      .from(buses)
      .where(companyId ? eq(buses.companyId, companyId) : undefined)
      .orderBy(asc(buses.busNumber));
  }

  async getBusByDriverId(driverId: string, companyId?: string | null): Promise<Bus | undefined> {
    // No school given: look everywhere (the duplicate-driver checks, a master).
    // Q523: a fixed order (bus number, then id) in every branch, so a driver
    // wrongly on two buses always gets the same one.
    if (companyId === undefined) {
      const [bus] = await db.select().from(buses).where(eq(buses.driverId, driverId)).orderBy(asc(buses.busNumber), asc(buses.id)).limit(1);
      return bus;
    }
    // Q516: null means a caller with no school: only a bus with no school.
    if (!companyId) {
      const [bus] = await db.select().from(buses).where(and(eq(buses.driverId, driverId), isNull(buses.companyId))).orderBy(asc(buses.busNumber), asc(buses.id)).limit(1);
      return bus;
    }
    // Q462: the caller's own school only, or a bus with no school (old rows);
    // the school's own bus wins if both exist.
    const rows = await db
      .select()
      .from(buses)
      .where(and(eq(buses.driverId, driverId), or(eq(buses.companyId, companyId), isNull(buses.companyId))))
      .orderBy(asc(buses.busNumber), asc(buses.id));
    return rows.find((b) => b.companyId === companyId) ?? rows[0];
  }

  // Q573: bus numbers are unique per school. companyId null matches only
  // buses without a school (the NULLS NOT DISTINCT rule).
  async getBusByNumber(busNumber: string, companyId: string | null): Promise<Bus | undefined> {
    const [bus] = await db.select().from(buses).where(and(
      eq(buses.busNumber, busNumber),
      companyId === null ? isNull(buses.companyId) : eq(buses.companyId, companyId),
    ));
    return bus;
  }

  async getBusById(id: string): Promise<Bus | undefined> {
    const [bus] = await db.select().from(buses).where(eq(buses.id, id));
    return bus;
  }

  async getBusByRouteId(routeId: string): Promise<Bus | undefined> {
    const [bus] = await db.select().from(buses).where(eq(buses.currentRouteId, routeId));
    return bus;
  }

  async getBusesByRouteIds(routeIds: string[]): Promise<Bus[]> {
    if (routeIds.length === 0) return [];
    return await db.select().from(buses).where(inArray(buses.currentRouteId, routeIds));
  }

  async createBus(bus: InsertBus): Promise<Bus> {
    try {
      console.log('=== STORAGE CREATE BUS ===');
      
      // First validate the bus data
      if (!bus.busNumber) {
        throw new Error('Bus number is required');
      }
      
      // Check for duplicate bus number before insertion
      const existing = await this.getBusByNumber(bus.busNumber, bus.companyId ?? null);
      if (existing) {
        console.error('Duplicate bus number found:', existing.id);
        throw new Error(`Bus number ${bus.busNumber} already exists`);
      }
      
      // Perform the database insertion with transaction
      console.log('Attempting database insertion...');
      console.log('Database connection status: Connected');
      
      try {
        const insertResult = await db.insert(buses).values(bus).returning();
        console.log('Insert result length:', insertResult.length);
        
        const [newBus] = insertResult;
        
        if (!newBus) {
          console.error('CRITICAL: Insert returned empty result array');
          throw new Error('Database insert failed - no result returned');
        }
        
        // Immediate verification by ID
        const immediateVerify = await db.select().from(buses).where(eq(buses.id, newBus.id));
        console.log('Immediate verification by ID:', immediateVerify.length > 0 ? 'SUCCESS' : 'FAILED');
        
        return newBus;
      } catch (dbError: any) {
        // Q573: two adds racing past the pre-check. The database refuses the
        // second (either bus-number rule, old or new), and it gets the same
        // "already exists" answer, before the wrap below drops the code.
        const dup = pgError(dbError);
        if (dup?.code === '23505' && (dup.constraint === 'buses_bus_number_unique' || dup.constraint === 'buses_company_id_bus_number_unique')) {
          throw new Error(`Bus number ${bus.busNumber} already exists`);
        }
        if (isDbQueryError(dbError)) {
          // The wrapped message carries SQL + params, and pg detail can carry
          // values: log only the code and constraint name.
          const pg = pgError(dbError);
          console.error('DATABASE INSERTION ERROR:', { code: pg?.code, constraint: pg?.constraint });
          throw dbError;
        }
        console.error('DATABASE INSERTION ERROR:', errorCode(dbError));
        console.error('Error code:', dbError.code);
        console.error('Error constraint:', dbError.constraint);
        throw dbError;
      }
      
      // This code is now handled in the try block above
    } catch (error: any) {
      if (isDbQueryError(error)) {
        const pg = pgError(error);
        console.error('=== STORAGE CREATE BUS ERROR ===', { code: pg?.code, constraint: pg?.constraint });
        throw new Error(`Failed to create bus: ${pg?.message ?? 'database error'}`);
      }
      console.error('=== STORAGE CREATE BUS ERROR ===');
      console.error('Error:', errorCode(error));
      throw new Error(`Failed to create bus: ${error.message}`);
    }
  }

  async updateBus(id: string, updates: Partial<InsertBus>): Promise<Bus | undefined> {
    const [updatedBus] = await db
      .update(buses)
      .set({ ...updates, lastUpdated: new Date() })
      .where(eq(buses.id, id))
      .returning();
    return updatedBus;
  }

  async deleteBus(id: string): Promise<boolean> {
    // First get the bus to check its bus number
    const bus = await this.getBusById(id);
    if (!bus) {
      throw new Error("Bus not found");
    }

    // Check if bus is associated with any active routes
    const activeRoutes = await db
      .select()
      .from(routes)
      .where(and(
        eq(routes.busNumber, bus.busNumber),
        eq(routes.isActive, true),
        // Q572: only routes of the bus's own school (no school: no school).
        bus.companyId === null ? isNull(routes.companyId) : eq(routes.companyId, bus.companyId),
      ));

    if (activeRoutes.length > 0) {
      throw new Error("Bus is associated with active route and cannot be deleted");
    }

    const result = await db.delete(buses).where(eq(buses.id, id));
    return result.rowCount !== null && result.rowCount > 0;
  }

  async updateBusLocation(id: string, latitude: string, longitude: string, speed?: string | null): Promise<Bus | undefined> {
    const updates: any = {
      currentLatitude: latitude,
      currentLongitude: longitude,
      lastUpdated: new Date(),
    };
    // Q133: undefined keeps the stored speed; null clears it ("unknown").
    if (speed !== undefined) updates.speed = speed;

    const [updatedBus] = await db
      .update(buses)
      .set(updates)
      .where(eq(buses.id, id))
      .returning();
    return updatedBus;
  }

  async updateBusStatus(id: string, status: string): Promise<Bus | undefined> {
    const [updatedBus] = await db
      .update(buses)
      .set({ status: status as any, lastUpdated: new Date() })
      .where(eq(buses.id, id))
      .returning();
    return updatedBus;
  }

  async updateBusFuelLevel(busId: string, fuelLevel: string): Promise<Bus | undefined> {
    const [updatedBus] = await db
      .update(buses)
      .set({ fuelLevel: fuelLevel as any, lastUpdated: new Date() })
      .where(eq(buses.id, busId))
      .returning();
    return updatedBus;
  }

  async assignDriverToBus(driverId: string, busId: string): Promise<boolean> {
    try {
      // First, unassign this driver from ALL other buses (enforce one bus per driver).
      // Q152a: the old bus also drops its route link, so parents stop seeing it.
      await db
        .update(buses)
        .set({ driverId: null, status: 'idle', currentRouteId: null, lastUpdated: new Date() })
        .where(eq(buses.driverId, driverId));
      
      // Now assign the driver to the new bus
      const [updatedBus] = await db
        .update(buses)
        .set({ driverId: driverId, lastUpdated: new Date() })
        .where(eq(buses.id, busId))
        .returning();
      return !!updatedBus;
    } catch (error) {
      console.error("Error assigning driver to bus:", errorCode(error));
      return false;
    }
  }

  async assignDriverToRoute(driverId: string, routeId: string): Promise<boolean> {
    try {
      const [updatedRoute] = await db
        .update(routes)
        .set({ driverId: driverId, updatedAt: new Date() })
        .where(eq(routes.id, routeId))
        .returning();
      return !!updatedRoute;
    } catch (error) {
      console.error("Error assigning driver to route:", errorCode(error));
      return false;
    }
  }

  // Q378: check-in's route, bus and driver writes in ONE transaction.
  // Contract: never throws. Returns the updated driver on success, or null on
  // any failure (a write that hit no row, or a database error); then NOTHING
  // was written (the whole transaction rolled back). Only errorCode is logged.
  // Callers must treat null (and, defensively, a throw) as failure.
  // Inside the callback a 0-row result THROWS: drizzle commits whenever the
  // callback returns and rolls back only on a throw.
  async checkInDriverAssignments(
    driverId: string,
    routeId: string,
    busId: string,
    companyId: string,
    profile: CheckInProfile,
  ): Promise<User | null> {
    try {
      return await db.transaction(async (tx) => {
        // 1. The route names this driver. FIRST: its row lock makes
        //    concurrent check-ins on one route queue.
        const [route] = await tx
          .update(routes)
          .set({ driverId, updatedAt: new Date() })
          .where(eq(routes.id, routeId))
          .returning({ id: routes.id });
        if (!route) throw new CheckInRowMissing('route');

        // 2. One bus per driver: clear the driver from EVERY bus (the new
        //    one too), as assignDriverToBus does (Q152a reset). May be 0 rows.
        await tx
          .update(buses)
          .set({ driverId: null, status: 'idle', currentRouteId: null, lastUpdated: new Date() })
          .where(eq(buses.driverId, driverId));

        // 3. At most one bus per route (Q152a): clear this route from the
        //    company's OTHER buses. May be 0 rows.
        await tx
          .update(buses)
          .set({ currentRouteId: null })
          .where(and(
            eq(buses.currentRouteId, routeId),
            ne(buses.id, busId),
            eq(buses.companyId, companyId),
          ));

        // 2b + 3b. The new bus: its driver, its route link, on_route.
        const [bus] = await tx
          .update(buses)
          .set({ driverId, currentRouteId: routeId, status: 'on_route', lastUpdated: new Date() })
          .where(eq(buses.id, busId))
          .returning({ id: buses.id });
        if (!bus) throw new CheckInRowMissing('bus');

        // 4. The driver goes on duty.
        const [driver] = await tx
          .update(users)
          .set({ ...profile, updatedAt: new Date() })
          .where(eq(users.id, driverId))
          .returning();
        if (!driver) throw new CheckInRowMissing('driver');

        return driver;
      });
    } catch (error) {
      console.error("Check-in transaction rolled back:", errorCode(error));
      return null;
    }
  }

  async unassignDriverFromBus(driverId: string): Promise<boolean> {
    try {
      // Unassign driver from ALL buses they might be assigned to.
      // Q152a: off duty also clears the route link (parents see "No bus").
      const result = await db
        .update(buses)
        .set({ driverId: null, status: 'idle', currentRouteId: null, lastUpdated: new Date() })
        .where(eq(buses.driverId, driverId));
      return result.rowCount !== null && result.rowCount >= 0;
    } catch (error) {
      console.error("Error unassigning driver from bus:", errorCode(error));
      return false;
    }
  }

  // Q152a: at most one bus per route. Clears the link on every OTHER bus of the
  // same company that points at this route.
  async clearRouteFromOtherBuses(routeId: string, exceptBusId: string, companyId: string): Promise<void> {
    await db
      .update(buses)
      .set({ currentRouteId: null })
      .where(and(
        eq(buses.currentRouteId, routeId),
        ne(buses.id, exceptBusId),
        eq(buses.companyId, companyId),
      ));
  }

  async unassignDriverFromRoute(driverId: string): Promise<boolean> {
    try {
      const [updatedRoute] = await db
        .update(routes)
        .set({ driverId: null, updatedAt: new Date() })
        .where(eq(routes.driverId, driverId))
        .returning();
      return !!updatedRoute;
    } catch (error) {
      console.error("Error unassigning driver from route:", errorCode(error));
      return false;
    }
  }

  // Vehicle issue operations
  async getIssuesByBusId(busId: string): Promise<VehicleIssue[]> {
    return await db
      .select()
      .from(vehicleIssues)
      .where(eq(vehicleIssues.busId, busId))
      .orderBy(desc(vehicleIssues.createdAt));
  }

  async createVehicleIssue(issue: InsertVehicleIssue): Promise<VehicleIssue> {
    // Set from Node (UTC wall time), not defaultNow(): onLocalDay assumes UTC wall time.
    const [newIssue] = await db.insert(vehicleIssues).values({ ...issue, createdAt: new Date() }).returning();
    return newIssue;
  }

  async resolveVehicleIssue(id: string): Promise<VehicleIssue | undefined> {
    const [resolvedIssue] = await db
      .update(vehicleIssues)
      .set({ isResolved: true, resolvedAt: new Date() })
      .where(eq(vehicleIssues.id, id))
      .returning();
    return resolvedIssue;
  }

  // Issues this driver reported on the company's local day (resolved or not).
  // Tenant-scoped by companyId; day bucketed only through onLocalDay.
  async countTodaysVehicleIssuesForDriver(driverId: string, companyId: string, timezone: string = 'UTC'): Promise<number> {
    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(vehicleIssues)
      .where(and(
        eq(vehicleIssues.driverId, driverId),
        eq(vehicleIssues.companyId, companyId),
        onLocalDay(vehicleIssues.createdAt, timezone, dateString)
      ));
    return Number(row?.count ?? 0);
  }

  // Driver task operations
  async getTasksByDriverId(driverId: string, companyId: string): Promise<DriverTask[]> {
    return await db
      .select()
      .from(driverTasks)
      .where(and(eq(driverTasks.assignedToId, driverId), eq(driverTasks.companyId, companyId)))
      .orderBy(desc(driverTasks.createdAt));
  }

  async getDriverTaskById(id: string): Promise<DriverTask | undefined> {
    const [task] = await db.select().from(driverTasks).where(eq(driverTasks.id, id));
    return task;
  }

  async getAllActiveTasks(companyId?: string): Promise<DriverTask[]> {
    return await db
      .select()
      .from(driverTasks)
      .where(
        companyId
          ? and(eq(driverTasks.isCompleted, false), eq(driverTasks.companyId, companyId))
          : eq(driverTasks.isCompleted, false)
      )
      .orderBy(desc(driverTasks.createdAt));
  }

  async createDriverTask(task: InsertDriverTask): Promise<DriverTask> {
    const [newTask] = await db.insert(driverTasks).values(task).returning();
    return newTask;
  }

  async updateTaskCompletion(id: string, isCompleted: boolean): Promise<DriverTask | undefined> {
    const updates: any = { isCompleted };
    if (isCompleted) updates.completedAt = new Date();

    const [updatedTask] = await db
      .update(driverTasks)
      .set(updates)
      .where(eq(driverTasks.id, id))
      .returning();
    return updatedTask;
  }

  // Emergency contact operations
  async getEmergencyContactsByStudentId(studentId: string): Promise<EmergencyContact[]> {
    return await db
      .select()
      .from(emergencyContacts)
      .where(eq(emergencyContacts.studentId, studentId))
      .orderBy(desc(emergencyContacts.isPrimary), asc(emergencyContacts.name));
  }

  async createEmergencyContact(contact: InsertEmergencyContact): Promise<EmergencyContact> {
    const [newContact] = await db.insert(emergencyContacts).values(contact).returning();
    return newContact;
  }

  async reorderRouteSchool(routeId: string, schoolId: string, direction: 'up' | 'down'): Promise<School[]> {
    // Get all schools for this route with their current order
    const routeSchoolsData = await db
      .select()
      .from(routeSchools)
      .where(eq(routeSchools.routeId, routeId))
      .orderBy(asc(routeSchools.order));

    // Check if we need to initialize order values
    const hasInvalidOrders = routeSchoolsData.some((rs, index) => rs.order !== index);
    if (hasInvalidOrders) {
      // Initialize proper order values
      for (let i = 0; i < routeSchoolsData.length; i++) {
        await db
          .update(routeSchools)
          .set({ order: i })
          .where(eq(routeSchools.id, routeSchoolsData[i].id));
      }
      
      // Re-fetch with proper order
      const updatedRouteSchoolsData = await db
        .select()
        .from(routeSchools)
        .where(eq(routeSchools.routeId, routeId))
        .orderBy(asc(routeSchools.order));
      
      routeSchoolsData.length = 0;
      routeSchoolsData.push(...updatedRouteSchoolsData);
    }

    // Find the school to move
    const schoolIndex = routeSchoolsData.findIndex(rs => rs.schoolId === schoolId);
    if (schoolIndex === -1) {
      throw new Error("School not found in route");
    }

    const currentSchool = routeSchoolsData[schoolIndex];
    let targetIndex: number;

    if (direction === 'up') {
      if (schoolIndex === 0) {
        throw new Error("School is already at the top");
      }
      targetIndex = schoolIndex - 1;
    } else {
      if (schoolIndex === routeSchoolsData.length - 1) {
        throw new Error("School is already at the bottom");
      }
      targetIndex = schoolIndex + 1;
    }

    const targetSchool = routeSchoolsData[targetIndex];

    // Swap the order values
    await db
      .update(routeSchools)
      .set({ order: targetSchool.order })
      .where(eq(routeSchools.id, currentSchool.id));

    await db
      .update(routeSchools)
      .set({ order: currentSchool.order })
      .where(eq(routeSchools.id, targetSchool.id));

    // Return the updated schools list
    return await this.getSchoolsByRouteId(routeId);
  }

  // School visit operations for driver arrivals/departures
  async getSchoolVisitsByDriverRoute(driverId: string, routeId: string): Promise<SchoolVisit[]> {
    const visits = await db
      .select()
      .from(schoolVisits)
      .where(and(eq(schoolVisits.driverId, driverId), eq(schoolVisits.routeId, routeId)))
      .orderBy(desc(schoolVisits.visitDate));
    return visits;
  }

  async getSchoolVisitById(id: string): Promise<SchoolVisit | undefined> {
    const [visit] = await db.select().from(schoolVisits).where(eq(schoolVisits.id, id));
    return visit;
  }

  // One transaction, serialized per driver/school/route by an advisory lock
  // (key built in JS, bound): find today's visit (tenant day via onLocalDay)
  // and stamp arrivedAt, or insert one. created = this call inserted, so only
  // the first arrival of the day pushes. Every read/write uses tx.
  // Q397: one visit per (day, run); the caller passes the run (Q399a1).
  async recordSchoolArrival(driverId: string, schoolId: string, routeId: string, timezone: string, companyId: string | null, run: RunName): Promise<{ visit: SchoolVisit; created: boolean }> {
    const now = new Date();
    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now);
    const lockKey = `visit:${driverId}:${schoolId}:${routeId}`;

    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

      // Dedupe by tenant calendar day. Without the tz projection, an evening
      // arrival in EST would land on a different UTC date than a morning
      // arrival the same school day, creating a duplicate row instead of
      // updating the existing visit.
      const existingVisit = await tx
        .select()
        .from(schoolVisits)
        .where(and(
          eq(schoolVisits.driverId, driverId),
          eq(schoolVisits.schoolId, schoolId),
          eq(schoolVisits.routeId, routeId),
          onLocalDay(schoolVisits.visitDate, timezone, dateString),
          runMatches(schoolVisits.run, run)
        ))
        .orderBy(desc(schoolVisits.createdAt))
        .limit(1);

      if (existingVisit.length > 0) {
        // Update existing visit with arrival time
        const [updatedVisit] = await tx
          .update(schoolVisits)
          .set({ arrivedAt: now, updatedAt: now })
          .where(eq(schoolVisits.id, existingVisit[0].id))
          .returning();
        return { visit: updatedVisit, created: false };
      }

      // Create new visit record
      const [newVisit] = await tx
        .insert(schoolVisits)
        .values({
          // companyId is set on new rows only; legacy rows stay NULL.
          companyId: companyId ?? null,
          driverId,
          schoolId,
          routeId,
          arrivedAt: now,
          visitDate: now,
          run,
        })
        .returning();
      return { visit: newVisit, created: true };
    });
  }

  // Departure only for a visit of today (tenant day via onLocalDay); a visit
  // from another day writes nothing (today: false). The update is guarded by
  // departed_at IS NULL, so only the first departure stamps it and pushes
  // (departed: true); a repeat re-reads the visit (departed: false).
  async recordSchoolDeparture(visitId: string, timezone: string = 'UTC'): Promise<{ visit?: SchoolVisit; today: boolean; departed: boolean }> {
    const now = new Date();
    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now);

    const [todays] = await db
      .select({ id: schoolVisits.id })
      .from(schoolVisits)
      .where(and(
        eq(schoolVisits.id, visitId),
        onLocalDay(schoolVisits.visitDate, timezone, dateString)
      ))
      .limit(1);
    if (!todays) {
      return { today: false, departed: false };
    }

    const [updatedVisit] = await db
      .update(schoolVisits)
      .set({ departedAt: now, updatedAt: now })
      .where(and(eq(schoolVisits.id, visitId), isNull(schoolVisits.departedAt)))
      .returning();
    if (updatedVisit) {
      return { visit: updatedVisit, today: true, departed: true };
    }

    const [visit] = await db.select().from(schoolVisits).where(eq(schoolVisits.id, visitId));
    return { visit, today: true, departed: false };
  }

  async getTodaysSchoolVisits(driverId: string, timezone: string = 'UTC', companyId?: string): Promise<SchoolVisit[]> {
    // "Today" is the calendar day in the caller's tenant zone — see
    // getAttendanceByDate for the same onLocalDay pattern. Plain
    // DATE(visit_date) compares in server-local (UTC on Railway), which
    // for non-UTC tenants shifts the day by hours.
    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
    const visits = await db
      .select()
      .from(schoolVisits)
      .where(and(
        eq(schoolVisits.driverId, driverId),
        onLocalDay(schoolVisits.visitDate, timezone, dateString),
        // Q480: with a companyId, only that school's visits; without, as before.
        companyId ? eq(schoolVisits.companyId, companyId) : undefined,
      ))
      .orderBy(asc(schoolVisits.visitDate));
    return visits;
  }

  // Student attendance operations
  async getTodaysStudentAttendance(driverId: string, routeId: string, timezone: string = 'UTC'): Promise<StudentAttendance[]> {
    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
    const attendance = await db
      .select()
      .from(studentAttendance)
      .where(and(
        eq(studentAttendance.driverId, driverId),
        eq(studentAttendance.routeId, routeId),
        onLocalDay(studentAttendance.attendanceDate, timezone, dateString)
      ))
      // Newest first, so an old store app's .find sees the current run's row (Q408).
      // Q409: ties on createdAt break by id, a random UUID: stable, not by time.
      .orderBy(desc(studentAttendance.createdAt), desc(studentAttendance.id));
    return attendance;
  }

  // One transaction, serialized per student/driver/route by an advisory lock
  // (key built in JS, bound). previousStatus = today's row status before this
  // update, or null when this call inserted, so the caller can push only on a
  // transition to present. Every read/write uses tx.
  // Q397: one row per (day, run); the caller passes the run (Q399a1).
  async markStudentAttendance(driverId: string, studentId: string, routeId: string, status: "present" | "absent", timezone: string, companyId: string | null, run: RunName): Promise<{ attendance: StudentAttendance; previousStatus: 'present' | 'absent' | null }> {
    const today = new Date();
    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(today);
    const lockKey = `att:${studentId}:${driverId}:${routeId}`;

    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

      // Dedupe in the tenant's calendar day, not server-local. Without this,
      // an EST tenant marking attendance after 8pm would create a second
      // row instead of updating the existing day's record.
      const existingAttendance = await tx
        .select()
        .from(studentAttendance)
        .where(and(
          eq(studentAttendance.studentId, studentId),
          eq(studentAttendance.driverId, driverId),
          eq(studentAttendance.routeId, routeId),
          onLocalDay(studentAttendance.attendanceDate, timezone, dateString),
          runMatches(studentAttendance.run, run)
        ))
        .orderBy(desc(studentAttendance.createdAt))
        .limit(1);

      if (existingAttendance.length > 0) {
        // Update existing attendance
        const [updatedAttendance] = await tx
          .update(studentAttendance)
          .set({
            status,
            updatedAt: today,
            // Q68: a real status change clears the drop-off (an absent child
            // can't be off the bus); a same-status re-tap keeps it.
            ...(existingAttendance[0].status !== status ? { droppedOffAt: null } : {}),
            // Backfill a legacy NULL companyId so admins can see the row;
            // never overwrite an existing value.
            ...(companyId
              ? { companyId: sql`coalesce(${studentAttendance.companyId}, ${companyId})` }
              : {}),
          })
          .where(eq(studentAttendance.id, existingAttendance[0].id))
          .returning();
        return { attendance: updatedAttendance, previousStatus: existingAttendance[0].status };
      }

      // Create new attendance record
      const [newAttendance] = await tx
        .insert(studentAttendance)
        .values({
          studentId,
          driverId,
          routeId,
          status,
          attendanceDate: today,
          companyId: companyId ?? null,
          run,
        })
        .returning();
      return { attendance: newAttendance, previousStatus: null };
    });
  }

  // Drop-off for today's row of this student/driver/route (tenant day via
  // onLocalDay, newest first). no_row / not_present write nothing. The update
  // is guarded by status = 'present' AND dropped_off_at IS NULL, so only the
  // first drop-off stamps it (dropped); a repeat re-reads the row (already).
  // Q397: this run's row only; the caller passes the run (Q399a1).
  async markStudentDroppedOff(studentId: string, driverId: string, routeId: string, timezone: string, run: RunName): Promise<{ result: 'no_row' | 'not_present' | 'dropped' | 'already'; attendance?: StudentAttendance }> {
    const now = new Date();
    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now);

    const [row] = await db
      .select()
      .from(studentAttendance)
      .where(and(
        eq(studentAttendance.studentId, studentId),
        eq(studentAttendance.driverId, driverId),
        eq(studentAttendance.routeId, routeId),
        onLocalDay(studentAttendance.attendanceDate, timezone, dateString),
        runMatches(studentAttendance.run, run)
      ))
      .orderBy(desc(studentAttendance.createdAt))
      .limit(1);
    if (!row) return { result: 'no_row' };
    if (row.status !== 'present') return { result: 'not_present', attendance: row };

    const [updated] = await db
      .update(studentAttendance)
      .set({ droppedOffAt: now, updatedAt: now })
      .where(and(
        eq(studentAttendance.id, row.id),
        eq(studentAttendance.status, 'present'),
        isNull(studentAttendance.droppedOffAt),
      ))
      .returning();
    if (updated) return { result: 'dropped', attendance: updated };

    const [current] = await db.select().from(studentAttendance).where(eq(studentAttendance.id, row.id));
    return { result: 'already', attendance: current };
  }

  async getAttendanceByRoute(routeId: string, dateString?: string, timezone: string = 'UTC'): Promise<StudentAttendance[]> {
    // Match the day boundary in the caller's tenant zone. The previous
    // implementation took a JS Date and used DATE(col) = DATE(targetDate),
    // which compared in server-local (UTC on Railway) — admin queries for
    // a non-UTC tenant's date would miss any rows whose UTC date differed.
    const day = dateString || new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
    const attendance = await db
      .select()
      .from(studentAttendance)
      .where(and(
        eq(studentAttendance.routeId, routeId),
        onLocalDay(studentAttendance.attendanceDate, timezone, day)
      ))
      .orderBy(asc(studentAttendance.createdAt));
    return attendance;
  }

  async getAllAttendanceData(companyId?: string, timezone: string = 'UTC'): Promise<StudentAttendance[]> {
    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
    const dayPredicate = onLocalDay(studentAttendance.attendanceDate, timezone, dateString);
    const attendance = await db
      .select()
      .from(studentAttendance)
      .where(
        companyId
          ? and(dayPredicate, eq(studentAttendance.companyId, companyId))
          : dayPredicate
      )
      .orderBy(desc(studentAttendance.createdAt));
    return attendance;
  }

  async getTodaysAttendanceForStudents(studentIds: string[], timezone: string = 'UTC'): Promise<StudentAttendance[]> {
    if (studentIds.length === 0) {
      return [];
    }

    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
    const attendance = await db
      .select()
      .from(studentAttendance)
      .where(
        and(
          inArray(studentAttendance.studentId, studentIds),
          onLocalDay(studentAttendance.attendanceDate, timezone, dateString)
        )
      )
      .orderBy(desc(studentAttendance.createdAt));
    return attendance;
  }

  // Driver shift report operations
  async createDriverShiftReport(report: InsertDriverShiftReport): Promise<DriverShiftReport> {
    const [newReport] = await db.insert(driverShiftReports).values(report).returning();
    return newReport;
  }

  async getDriverShiftReports(driverId?: string, companyId?: string): Promise<DriverShiftReport[]> {
    // Drizzle's .where() returns a narrower select type than the bare
    // .from(), so reassigning to a `let query` loses methods. Build the
    // condition list once instead — same pattern as markConversationAsRead.
    if (companyId) {
      // Scope by the DRIVER's company: legacy rows have a NULL
      // driverShiftReports.companyId, so don't filter on that column.
      return await db
        .select(getTableColumns(driverShiftReports))
        .from(driverShiftReports)
        .innerJoin(users, eq(users.id, driverShiftReports.driverId))
        .where(and(
          eq(users.companyId, companyId),
          driverId ? eq(driverShiftReports.driverId, driverId) : undefined,
        ))
        .orderBy(desc(driverShiftReports.shiftEndTime));
    }
    return await db
      .select()
      .from(driverShiftReports)
      .where(driverId ? eq(driverShiftReports.driverId, driverId) : undefined)
      .orderBy(desc(driverShiftReports.shiftEndTime));
  }

  // Admin request operations
  async getAllAdminRequests(companyId?: string): Promise<AdminRequest[]> {
    return await db
      .select()
      .from(adminRequests)
      .where(companyId ? eq(adminRequests.companyId, companyId) : undefined)
      .orderBy(desc(adminRequests.createdAt));
  }

  async getAdminRequestById(id: string): Promise<AdminRequest | undefined> {
    const [request] = await db.select().from(adminRequests).where(eq(adminRequests.id, id));
    return request;
  }

  async createAdminRequest(request: InsertAdminRequest): Promise<AdminRequest> {
    const [newRequest] = await db.insert(adminRequests).values(request).returning();
    return newRequest;
  }

  async acknowledgeAdminRequest(id: string): Promise<AdminRequest | undefined> {
    const [updatedRequest] = await db
      .update(adminRequests)
      .set({ 
        status: 'acknowledged',
        acknowledgedAt: new Date()
      })
      .where(eq(adminRequests.id, id))
      .returning();
    return updatedRequest;
  }

  async completeAdminRequest(id: string): Promise<AdminRequest | undefined> {
    const [updatedRequest] = await db
      .update(adminRequests)
      .set({ 
        status: 'completed',
        completedAt: new Date()
      })
      .where(eq(adminRequests.id, id))
      .returning();
    return updatedRequest;
  }

  // Parent notification operations
  async createParentNotification(notification: InsertParentNotification): Promise<ParentNotification> {
    const [newNotification] = await db.insert(parentNotifications).values(notification).returning();
    return newNotification;
  }

  // Q359: one transaction under a per-route advisory lock: refuse an
  // overlapping skip (a touching range is fine), else insert the skip and its
  // notice. A double-tap on Save gives one row and one notice.
  async createRouteSkipWithNotice(skip: InsertRouteSkip, notice: InsertParentNotification): Promise<{ skip: RouteSkip; notice: ParentNotification } | { overlap: true }> {
    const lockKey = `route-skip:${skip.routeId}`;
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
      const clash = await tx
        .select({ id: routeSkips.id })
        .from(routeSkips)
        .where(and(
          eq(routeSkips.routeId, skip.routeId),
          lte(routeSkips.startDate, skip.endDate),
          gte(routeSkips.endDate, skip.startDate),
        ))
        .limit(1);
      if (clash.length > 0) return { overlap: true as const };
      const [newSkip] = await tx.insert(routeSkips).values(skip).returning();
      const [newNotice] = await tx.insert(parentNotifications).values(notice).returning();
      return { skip: newSkip, notice: newNotice };
    });
  }

  async getRouteSkipById(id: string): Promise<RouteSkip | undefined> {
    const [row] = await db.select().from(routeSkips).where(eq(routeSkips.id, id));
    return row;
  }

  // Q359: current + upcoming skips (endDate >= today, company-local) of one
  // company, optionally only for routeIds. One indexed query.
  async getUpcomingRouteSkips(companyId: string, today: string, routeIds?: string[]): Promise<Array<RouteSkip & { routeName: string }>> {
    if (routeIds && routeIds.length === 0) return [];
    const rows = await db
      .select({ skip: routeSkips, routeName: routes.name })
      .from(routeSkips)
      .innerJoin(routes, eq(routes.id, routeSkips.routeId))
      .where(and(
        eq(routeSkips.companyId, companyId),
        gte(routeSkips.endDate, today),
        routeIds ? inArray(routeSkips.routeId, routeIds) : undefined,
      ))
      .orderBy(asc(routeSkips.startDate), asc(routeSkips.createdAt));
    return rows.map((r) => ({ ...r.skip, routeName: r.routeName }));
  }

  // Q359: delete the skip (keyed on id AND companyId) and write the "back on"
  // notice in one transaction. No notice when nothing was deleted.
  async cancelRouteSkipWithNotice(id: string, companyId: string, notice: InsertParentNotification): Promise<{ deleted: boolean; notice?: ParentNotification }> {
    return await db.transaction(async (tx) => {
      const gone = await tx
        .delete(routeSkips)
        .where(and(eq(routeSkips.id, id), eq(routeSkips.companyId, companyId)))
        .returning({ id: routeSkips.id });
      if (gone.length === 0) return { deleted: false };
      const [newNotice] = await tx.insert(parentNotifications).values(notice).returning();
      return { deleted: true, notice: newNotice };
    });
  }

  async getAllNotifications(companyId?: string): Promise<ParentNotification[]> {
    return await db
      .select()
      .from(parentNotifications)
      .where(companyId ? eq(parentNotifications.companyId, companyId) : undefined)
      .orderBy(desc(parentNotifications.createdAt));
  }

  async getNotificationsByRouteId(routeId: string): Promise<ParentNotification[]> {
    return await db
      .select()
      .from(parentNotifications)
      .where(eq(parentNotifications.routeId, routeId))
      .orderBy(desc(parentNotifications.createdAt));
  }

  // Q88 / Q192: the parent's linked children, one query (a link is unique per
  // parent and student, so no dedupe is needed).
  private async getParentChildScope(parentId: string): Promise<ParentChildScope> {
    const children = await db
      .select({ routeId: students.routeId, companyId: students.companyId })
      .from(parentChildLinks)
      .innerJoin(students, eq(students.id, parentChildLinks.studentId))
      .where(eq(parentChildLinks.parentId, parentId));
    const routeIds = Array.from(new Set(children.map(c => c.routeId).filter((x): x is string => !!x)));
    const companyIds = Array.from(new Set(children.map(c => c.companyId).filter((x): x is string => !!x)));
    return { children, routeIds, companyIds };
  }

  // Where-clause for the parent_notifications rows a parent may see. Shared by
  // the list and the by-id visibility check so they can't drift. null = none.
  private async parentNotificationWhere(parentId: string): Promise<SQL | null> {
    // Get the parent's companyId for multi-tenancy filtering
    const parent = await this.getUser(parentId);
    const parentCompanyId = parent?.companyId;
    const { routeIds, companyIds: childCompanyIds } = await this.getParentChildScope(parentId);

    // Visibility rule (all branches): a targeted row (targetParentId set) is
    // visible only to that parent, whatever its isGlobal / routeId. Global and
    // route rows match only when targetParentId IS NULL.

    // Parent with no company (SEC-20): never fall back to an unfiltered
    // "1=1". Global rows are limited to the companies of the parent's linked
    // children (Q192: links only); route rows are already bounded by the children's
    // route ids.
    if (!parentCompanyId) {
      const conditions: SQL[] = [];
      if (childCompanyIds.length > 0) {
        conditions.push(and(
          eq(parentNotifications.isGlobal, true),
          isNull(parentNotifications.targetParentId),
          inArray(parentNotifications.companyId, childCompanyIds)
        )!);
        conditions.push(and(
          eq(parentNotifications.targetParentId, parentId),
          inArray(parentNotifications.companyId, childCompanyIds)
        )!);
      }
      if (routeIds.length > 0) {
        conditions.push(and(
          inArray(parentNotifications.routeId, routeIds),
          isNull(parentNotifications.targetParentId)
        )!);
      }
      if (conditions.length === 0) return null;
      return or(...conditions)!;
    }

    if (routeIds.length === 0) {
      // Untargeted global notifications for this company, plus rows targeted at this parent
      return and(
        eq(parentNotifications.companyId, parentCompanyId),
        or(
          and(
            eq(parentNotifications.isGlobal, true),
            isNull(parentNotifications.targetParentId)
          ),
          eq(parentNotifications.targetParentId, parentId)
        )
      )!;
    }

    // Untargeted global or children's-route notifications for this company,
    // plus rows targeted at this parent
    return and(
      eq(parentNotifications.companyId, parentCompanyId),
      or(
        and(
          or(
            eq(parentNotifications.isGlobal, true),
            inArray(parentNotifications.routeId, routeIds)
          ),
          isNull(parentNotifications.targetParentId)
        ),
        eq(parentNotifications.targetParentId, parentId)
      )
    )!;
  }

  async getNotificationsForParent(parentId: string, limit?: number): Promise<ParentNotification[]> {
    const where = await this.parentNotificationWhere(parentId);
    if (!where) return [];
    const query = db
      .select()
      .from(parentNotifications)
      .where(where)
      .orderBy(desc(parentNotifications.createdAt));
    return limit ? await query.limit(limit) : await query;
  }

  async isParentNotificationVisibleToParent(id: string, parentId: string): Promise<boolean> {
    const where = await this.parentNotificationWhere(parentId);
    if (!where) return false;
    const rows = await db
      .select({ id: parentNotifications.id })
      .from(parentNotifications)
      .where(and(where, eq(parentNotifications.id, id)))
      .limit(1);
    return rows.length > 0;
  }

  // One query: which of these parent_notifications ids this parent has read.
  async getReadParentNotificationIds(parentId: string, notificationIds: string[]): Promise<Set<string>> {
    if (notificationIds.length === 0) return new Set();
    const rows = await db
      .select({ notificationId: notificationReads.notificationId })
      .from(notificationReads)
      .where(and(eq(notificationReads.parentId, parentId), inArray(notificationReads.notificationId, notificationIds)));
    return new Set(rows.map(r => r.notificationId));
  }

  async markNotificationRead(notificationId: string, parentId: string): Promise<NotificationRead> {
    const [read] = await db
      .insert(notificationReads)
      .values({ notificationId, parentId })
      .onConflictDoUpdate({
        target: [notificationReads.notificationId, notificationReads.parentId],
        set: { readAt: new Date() }
      })
      .returning();
    return read;
  }

  async markAllNotificationsRead(parentId: string): Promise<void> {
    const notifications = await this.getNotificationsForParent(parentId);
    if (notifications.length === 0) return;
    // One bulk upsert instead of one insert per row.
    await db
      .insert(notificationReads)
      .values(notifications.map(n => ({ notificationId: n.id, parentId })))
      .onConflictDoUpdate({
        target: [notificationReads.notificationId, notificationReads.parentId],
        set: { readAt: new Date() }
      });
  }

  // Q475: one count query. The same visibility rule as getNotificationsForParent
  // (parentNotificationWhere) and the same read table: a row counts unless THIS
  // parent has a notification_reads row for it.
  async getUnreadCountForParent(parentId: string): Promise<number> {
    const where = await this.parentNotificationWhere(parentId);
    if (!where) return 0;
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(parentNotifications)
      .where(
        and(
          where,
          notExists(
            db
              .select({ one: sql`1` })
              .from(notificationReads)
              .where(
                and(
                  eq(notificationReads.notificationId, parentNotifications.id),
                  eq(notificationReads.parentId, parentId)
                )
              )
          )
        )
      );
    return Number(row?.count ?? 0);
  }

  async getNotificationById(id: string): Promise<ParentNotification | undefined> {
    const [row] = await db.select().from(parentNotifications).where(eq(parentNotifications.id, id));
    return row;
  }

  async deleteNotification(id: string): Promise<boolean> {
    const result = await db.delete(parentNotifications).where(eq(parentNotifications.id, id));
    return result.rowCount !== null && result.rowCount > 0;
  }

  // Multi-tenant authentication operations
  async getUserByEmail(email: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.email, email));
    return user;
  }

  async getPasswordCredentials(userId: string): Promise<PasswordCredential | undefined> {
    const [credentials] = await db.select().from(passwordCredentials).where(eq(passwordCredentials.userId, userId));
    return credentials;
  }

  async createPasswordCredentials(userId: string, passwordHash: string): Promise<PasswordCredential> {
    const [credentials] = await db.insert(passwordCredentials).values({
      userId,
      passwordHash,
    }).returning();
    return credentials;
  }

  async createUserWithPassword(userData: Partial<UpsertUser>, passwordHash: string): Promise<User> {
    const userId = crypto.randomUUID();
    
    const [newUser] = await db
      .insert(users)
      .values({
        id: userId,
        email: userData.email || null,
        firstName: userData.firstName || null,
        lastName: userData.lastName || null,
        role: userData.role || 'parent',
        companyId: userData.companyId || null,
        companyRoleId: userData.companyRoleId || null,
      })
      .returning();

    await db.insert(passwordCredentials).values({
      userId: userId,
      passwordHash: passwordHash,
    });

    return newUser;
  }

  // Company operations
  async getCompanyBySlug(slug: string): Promise<Company | undefined> {
    const [company] = await db.select().from(companies).where(eq(companies.slug, slug));
    return company;
  }

  async getCompanyById(id: string): Promise<Company | undefined> {
    const [company] = await db.select().from(companies).where(eq(companies.id, id));
    return company;
  }

  async getCompanyByStripeCustomerId(customerId: string): Promise<Company | undefined> {
    const [company] = await db.select().from(companies).where(eq(companies.stripeCustomerId, customerId));
    return company;
  }

  async getCompanyByStripeSubscriptionId(subscriptionId: string): Promise<Company | undefined> {
    const [company] = await db.select().from(companies).where(eq(companies.stripeSubscriptionId, subscriptionId));
    return company;
  }

  async createCompany(company: InsertCompany): Promise<Company> {
    const [newCompany] = await db.insert(companies).values(company).returning();
    return newCompany;
  }

  // Q208: a failed user or credentials insert (e.g. an email race on the
  // unique index) rolls the company back too, so no half-made school keeps
  // the slug. The caller hashes the password before calling this.
  async createCompanyWithAdmin(company: InsertCompany, adminUser: Partial<UpsertUser>, passwordHash: string): Promise<{ company: Company; user: User }> {
    return await db.transaction(async (tx) => {
      const [newCompany] = await tx.insert(companies).values(company).returning();
      const [newUser] = await tx
        .insert(users)
        .values({
          id: crypto.randomUUID(),
          email: adminUser.email || null,
          firstName: adminUser.firstName || null,
          lastName: adminUser.lastName || null,
          role: adminUser.role || 'admin',
          companyId: newCompany.id,
        })
        .returning();
      await tx.insert(passwordCredentials).values({ userId: newUser.id, passwordHash });
      return { company: newCompany, user: newUser };
    });
  }

  // Q208: two checkout clicks at once must agree on one Stripe customer. The
  // first write wins; the loser gets undefined and re-reads the stored id.
  // Q212: two different completed checkouts at once must not both write.
  // Compare-and-swap on the subscription id the webhook read: the first
  // write wins; the loser gets undefined.
  async setCompanySubscriptionIfUnchanged(companyId: string, expectedSubscriptionId: string | null, updates: Partial<InsertCompany>): Promise<Company | undefined> {
    const [updated] = await db
      .update(companies)
      .set({ ...updates, updatedAt: new Date() })
      .where(and(
        eq(companies.id, companyId),
        expectedSubscriptionId === null
          ? isNull(companies.stripeSubscriptionId)
          : eq(companies.stripeSubscriptionId, expectedSubscriptionId),
      ))
      .returning();
    return updated;
  }

  async setCompanyStripeCustomerIfEmpty(companyId: string, customerId: string): Promise<Company | undefined> {
    const [updated] = await db
      .update(companies)
      .set({ stripeCustomerId: customerId, updatedAt: new Date() })
      .where(and(eq(companies.id, companyId), isNull(companies.stripeCustomerId)))
      .returning();
    return updated;
  }

  async updateCompany(id: string, updates: Partial<InsertCompany>): Promise<Company | undefined> {
    const [updated] = await db
      .update(companies)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(companies.id, id))
      .returning();
    return updated;
  }

  // Q403: the same AT TIME ZONE the day queries use, with the zone as a bound
  // parameter. An unknown zone is Postgres 22023 → false; any other failure
  // → null (the caller answers 500 and saves nothing).
  // Q405: this is a zone-name check, not a day-boundary query, so onLocalDay
  // doesn't apply and the inline AT TIME ZONE is allowed here (the zone is a
  // bound parameter only).
  async isKnownPgZone(tz: string): Promise<boolean | null> {
    try {
      await db.execute(sql`SELECT (now() AT TIME ZONE ${tz}) IS NOT NULL AS ok`);
      return true;
    } catch (e) {
      if (errorCode(e) === '22023') return false;
      console.error("Zone check failed:", errorCode(e));
      return null;
    }
  }

  async getAllCompanies(): Promise<Company[]> {
    return await db.select().from(companies).orderBy(desc(companies.createdAt));
  }

  async getCompaniesByStatus(status: string): Promise<Company[]> {
    return await db.select().from(companies).where(eq(companies.status, status as any)).orderBy(desc(companies.createdAt));
  }

  // Q584: the row is read FOR UPDATE and updated in one transaction, so two
  // approvals at the same moment see one first approval between them.
  // firstApproval = the school was not approved and had never been (approvedAt null).
  async approveCompany(id: string, approvedBy: string): Promise<{ company: Company; firstApproval: boolean } | undefined> {
    return await db.transaction(async (tx) => {
      const [before] = await tx
        .select({ status: companies.status, approvedAt: companies.approvedAt })
        .from(companies)
        .where(eq(companies.id, id))
        .for('update');
      if (!before) return undefined;
      const firstApproval = before.status !== 'approved' && before.approvedAt === null;
      const [updated] = await tx
        .update(companies)
        .set({
          status: 'approved',
          isActive: true,
          approvedAt: new Date(),
          approvedBy,
          updatedAt: new Date()
        })
        .where(eq(companies.id, id))
        .returning();
      if (!updated) return undefined;
      return { company: updated, firstApproval };
    });
  }

  async suspendCompany(id: string, suspendedBy: string, reason?: string): Promise<Company | undefined> {
    const [updated] = await db
      .update(companies)
      .set({ 
        status: 'suspended',
        isActive: false,
        suspendedAt: new Date(),
        suspendedBy,
        suspensionReason: reason || null,
        updatedAt: new Date()
      })
      .where(eq(companies.id, id))
      .returning();
    return updated;
  }

  async rejectCompany(id: string): Promise<Company | undefined> {
    const [updated] = await db
      .update(companies)
      .set({ 
        status: 'rejected',
        isActive: false,
        updatedAt: new Date()
      })
      .where(eq(companies.id, id))
      .returning();
    return updated;
  }

  // Invitation operations
  async createInvitation(invitation: InsertInvitation): Promise<Invitation> {
    const [newInvitation] = await db.insert(invitations).values(invitation).returning();
    return newInvitation;
  }

  async getInvitationByToken(token: string): Promise<Invitation | undefined> {
    const [invitation] = await db
      .select()
      .from(invitations)
      .where(eq(invitations.token, token));
    return invitation;
  }

  async acceptInvitation(token: string, userId: string): Promise<Invitation | undefined> {
    // The invitations table has no acceptedByUserId column (see
    // shared/schema.ts:invitations). The previous version assigned it
    // anyway, which TS flagged as TS2353 and Drizzle silently dropped.
    // userId is unused here; if we ever need to track who accepted, add
    // the column to the schema and surface it back.
    void userId;
    const [updated] = await db
      .update(invitations)
      .set({
        status: 'accepted',
        acceptedAt: new Date(),
      })
      .where(eq(invitations.token, token))
      .returning();
    return updated;
  }

  // Password reset operations
  async setPasswordResetToken(userId: string, token: string, expiresAt: Date): Promise<void> {
    await db
      .update(passwordCredentials)
      .set({ passwordResetToken: token, passwordResetExpires: expiresAt })
      .where(eq(passwordCredentials.userId, userId));
  }

  async getCredentialsByResetToken(token: string): Promise<PasswordCredential | undefined> {
    const [credential] = await db
      .select()
      .from(passwordCredentials)
      .where(eq(passwordCredentials.passwordResetToken, token));
    return credential;
  }

  // Q84: every session row of this user (passport.user is the user id, a bound
  // parameter; same match as deleteOwnAccount step 9). Returns the count.
  async deleteSessionsForUser(userId: string, executor: DbExecutor = db): Promise<number> {
    const deleted = await executor
      .delete(sessions)
      .where(sql`${sessions.sess}->'passport'->>'user' = ${userId}`)
      .returning({ sid: sessions.sid });
    return deleted.length;
  }

  // Q84: a password reset ends every session of that user, in one transaction
  // with the password write, so a stolen old session can't outlive the new
  // password and a failure changes nothing.
  // Q255: the write also consumes the reset token: it matches only while the row
  // still holds this token hash and it hasn't expired. Under READ COMMITTED a
  // second request with the same token waits on the row lock, then re-checks
  // its WHERE against the committed row (token now NULL) and matches 0 rows, so
  // exactly one request wins; no SELECT ... FOR UPDATE needed. Zero rows →
  // false, and no session is touched. The expiry is compared with a bound JS
  // Date, never SQL now(): password_reset_expires is a plain timestamp holding
  // UTC wall time, so now() would depend on the session TimeZone.
  async resetPasswordAndEndSessions(userId: string, passwordHash: string, resetTokenHash: string): Promise<boolean> {
    return await db.transaction(async (tx) => {
      const updated = await tx
        .update(passwordCredentials)
        .set({
          passwordHash,
          lastPasswordChange: new Date(),
          passwordResetToken: null,
          passwordResetExpires: null
        })
        .where(and(
          eq(passwordCredentials.userId, userId),
          eq(passwordCredentials.passwordResetToken, resetTokenHash),
          gt(passwordCredentials.passwordResetExpires, new Date()),
        ))
        .returning({ userId: passwordCredentials.userId });
      if (updated.length === 0) return false;
      await this.deleteSessionsForUser(userId, tx);
      return true;
    });
  }

  async clearPasswordResetToken(userId: string): Promise<void> {
    await db
      .update(passwordCredentials)
      .set({ passwordResetToken: null, passwordResetExpires: null })
      .where(eq(passwordCredentials.userId, userId));
  }

  // Link code operations (Parent-Child linking system)
  // Q233: TNT- plus 8 characters from a 31-letter alphabet with no 0/O or
  // 1/I/L, drawn with crypto.randomInt (31^8 is about 8.5 x 10^11 codes).
  private static readonly LINK_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  private static readonly LINK_CODE_LENGTH = 8;
  private generateUniqueCode(prefix: string = 'TNT'): string {
    const alphabet = DatabaseStorage.LINK_CODE_ALPHABET;
    let randomPart = '';
    for (let i = 0; i < DatabaseStorage.LINK_CODE_LENGTH; i++) {
      randomPart += alphabet[crypto.randomInt(alphabet.length)];
    }
    return `${prefix}-${randomPart}`;
  }

  async generateLinkCode(
    studentId: string, 
    createdById: string, 
    maxUses: number = 2, 
    expiresInDays: number = 7,
    companyId?: string,
    executor: DbExecutor = db,
  ): Promise<LinkCode> {
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + expiresInDays);

    // Q233/Q237: a clash on the code's unique constraint (matched by name) is
    // retried up to 3 times with a fresh code; any other error, or a 4th
    // clash, throws at once. Each try runs in its own transaction (a
    // savepoint when the executor is already a transaction), so a clash
    // doesn't abort the caller's transaction.
    const MAX_RETRIES = 3;
    for (let attempt = 0; ; attempt++) {
      const code = this.generateUniqueCode();
      try {
        return await executor.transaction(async (sp) => {
          const [linkCode] = await sp.insert(linkCodes).values({
            code,
            studentId,
            createdById,
            maxUses,
            expiresAt,
            companyId: companyId || null,
            status: 'active',
          }).returning();
          return linkCode;
        });
      } catch (error) {
        const pg = pgError(error);
        const codeClash = pg?.code === '23505' && pg.constraint === LINK_CODE_UNIQUE_CONSTRAINT;
        if (!codeClash || attempt >= MAX_RETRIES) throw error;
      }
    }
  }

  async getLinkCodeByCode(code: string): Promise<LinkCode | undefined> {
    const [linkCode] = await db.select().from(linkCodes).where(eq(linkCodes.code, code));
    return linkCode;
  }

  async getLinkCodeById(id: string): Promise<LinkCode | undefined> {
    const [linkCode] = await db.select().from(linkCodes).where(eq(linkCodes.id, id));
    return linkCode;
  }

  async getLinkCodesByStudentId(studentId: string): Promise<LinkCode[]> {
    return await db
      .select()
      .from(linkCodes)
      .where(eq(linkCodes.studentId, studentId))
      .orderBy(desc(linkCodes.createdAt));
  }

  async useLinkCode(code: string, parentId: string, codeCompanyId: string): Promise<{ success: boolean; error?: string; alreadyLinked?: boolean; link?: ParentChildLink }> {
    const linkCode = await this.getLinkCodeByCode(code);

    if (!linkCode) {
      return { success: false, error: 'Invalid code' };
    }

    if (linkCode.status === 'revoked') {
      return { success: false, error: 'This code has been revoked' };
    }

    if (linkCode.status === 'expired' || linkCode.expiresAt < new Date()) {
      if (linkCode.status !== 'expired') {
        await db.update(linkCodes)
          .set({ status: 'expired' })
          .where(eq(linkCodes.id, linkCode.id));
      }
      return { success: false, error: 'This code has expired' };
    }

    if (linkCode.usesCount !== null && linkCode.maxUses !== null && linkCode.usesCount >= linkCode.maxUses) {
      await db.update(linkCodes)
        .set({ status: 'used' })
        .where(eq(linkCodes.id, linkCode.id));
      return { success: false, error: 'This code has reached its maximum uses' };
    }

    const alreadyLinked = { success: false, error: 'You are already linked to this child', alreadyLinked: true };
    const existingLink = await this.getParentChildLink(parentId, linkCode.studentId);
    if (existingLink) {
      return alreadyLinked;
    }

    // Q237: the use is one transaction. The conditional update claims a use
    // only while the code is still usable (row lock: a parallel redeem waits,
    // then re-checks the WHERE on the updated row), so maxUses holds. Then the
    // link is inserted; a clash on (parent, student) rolls both back.
    try {
      return await db.transaction(async (tx) => {
        const usesNow = sql`COALESCE(${linkCodes.usesCount}, 0)`;
        const [claimed] = await tx.update(linkCodes)
          .set({
            usesCount: sql`${usesNow} + 1`,
            status: sql`CASE WHEN ${linkCodes.maxUses} IS NOT NULL AND ${usesNow} + 1 >= ${linkCodes.maxUses} THEN 'used' ELSE 'active' END::link_code_status`,
          })
          .where(and(
            eq(linkCodes.id, linkCode.id),
            eq(linkCodes.status, 'active'),
            gt(linkCodes.expiresAt, new Date()),
            or(isNull(linkCodes.maxUses), sql`${usesNow} < ${linkCodes.maxUses}`),
          ))
          .returning({ id: linkCodes.id, companyId: linkCodes.companyId, studentId: linkCodes.studentId });
        if (!claimed) {
          return { success: false, error: 'This code can no longer be used' };
        }

        // Q242: the passed codeCompanyId is asserted against the claimed code
        // row, not trusted. Lock order stays code row, then users row.
        let ownCompanyId: string | null = claimed.companyId;
        if (ownCompanyId === null) {
          // legacy code: its school is its student's school (plain read, no lock)
          // No lock needed: a student's company isn't changed by the redeem path
          // (and the student PATCH keeps it), and a concurrent move would only
          // make the redeem refuse or link to the school the code was made for.
          const [stu] = await tx.select({ companyId: students.companyId })
            .from(students)
            .where(eq(students.id, claimed.studentId));
          ownCompanyId = stu?.companyId ?? null;
        }
        if (ownCompanyId !== codeCompanyId) {
          throw new LinkCodeParentRefused();
        }

        // Q240: the parent's company is set once, in the same transaction as
        // the link (no unconditional write after it). A parent already in
        // another company gets no row back, so the whole redeem rolls back,
        // the claimed use included. Two redeems by one parent serialize on
        // this users row lock (they claim different code rows, so there is no
        // lock-order deadlock); the second re-checks the WHERE after the
        // first commits. Done before the link insert on purpose.
        // Q242: only an active (is_active not false; the column is nullable
        // and the session gate only refuses false) parent row matches. The
        // role clause is defence in depth: isParentRole lets master_admin
        // through.
        const [parentRow] = await tx.update(users)
          .set({ companyId: codeCompanyId, updatedAt: new Date() })
          .where(and(
            eq(users.id, parentId),
            or(isNull(users.companyId), eq(users.companyId, codeCompanyId)),
            sql`${users.isActive} IS NOT FALSE`,
            eq(users.role, 'parent'),
          ))
          .returning({ id: users.id });
        if (!parentRow) {
          throw new LinkCodeParentRefused();
        }

        const [link] = await tx.insert(parentChildLinks).values({
          parentId,
          studentId: claimed.studentId,
          linkCodeId: linkCode.id,
        }).returning();
        return { success: true, link };
      });
    } catch (error) {
      if (error instanceof LinkCodeParentRefused) {
        return { success: false, error: 'This code can no longer be used' };
      }
      const pg = pgError(error);
      if (pg?.code === '23505' && pg.constraint === PARENT_CHILD_UNIQUE_CONSTRAINT) {
        return alreadyLinked;
      }
      throw error;
    }
  }

  async revokeLinkCode(codeId: string): Promise<LinkCode | undefined> {
    const [updated] = await db.update(linkCodes)
      .set({ status: 'revoked' })
      .where(eq(linkCodes.id, codeId))
      .returning();
    return updated;
  }

  // Q237: revoke and insert in one transaction, so a failed insert leaves
  // the old code active.
  // Q241: a per-student transaction lock first, so two regenerates at once
  // run one after the other: the second revokes the first one's new code and
  // exactly one code stays active.
  async regenerateLinkCode(studentId: string, createdById: string, companyId: string | null): Promise<LinkCode> {
    const lockKey = `link-code-regenerate:${studentId}`;
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

      // Q290: tenant-scoped in storage too (the route already checked the
      // student's company). With a companyId, only that company's codes are
      // revoked, plus a legacy code with no companyId (a master's code before
      // Q228) when the student itself is in that company. A null companyId
      // (the student has no school) keeps today's behaviour: by studentId.
      await tx.update(linkCodes)
        .set({ status: 'revoked' })
        .where(and(
          eq(linkCodes.studentId, studentId),
          eq(linkCodes.status, 'active'),
          companyId
            ? or(
                eq(linkCodes.companyId, companyId),
                and(
                  isNull(linkCodes.companyId),
                  exists(
                    tx.select({ one: sql`1` })
                      .from(students)
                      .where(and(eq(students.id, studentId), eq(students.companyId, companyId))),
                  ),
                ),
              )
            : undefined,
        ));

      return await this.generateLinkCode(studentId, createdById, undefined, undefined, companyId || undefined, tx);
    });
  }

  // Parent-Child link operations
  async getLinkedStudentsByParentId(parentId: string): Promise<Student[]> {
    const links = await db
      .select({ studentId: parentChildLinks.studentId })
      .from(parentChildLinks)
      .where(eq(parentChildLinks.parentId, parentId));

    if (links.length === 0) {
      return [];
    }

    const studentIds = links.map(l => l.studentId);
    const linkedStudents = await db
      .select()
      .from(students)
      .where(sql`${students.id} IN (${sql.join(studentIds.map(id => sql`${id}`), sql`, `)})`);

    return linkedStudents;
  }

  // Returns only id, names and email (never the full user row).
  async getLinkedParentsByStudentId(studentId: string): Promise<LinkedParentSummary[]> {
    const links = await db
      .select({ parentId: parentChildLinks.parentId })
      .from(parentChildLinks)
      .where(eq(parentChildLinks.studentId, studentId));

    if (links.length === 0) {
      return [];
    }

    const parentIds = links.map(l => l.parentId);
    const linkedParents = await db
      .select({
        id: users.id,
        firstName: users.firstName,
        lastName: users.lastName,
        email: users.email,
      })
      .from(users)
      .where(sql`${users.id} IN (${sql.join(parentIds.map(id => sql`${id}`), sql`, `)})`);

    return linkedParents;
  }

  async unlinkParentFromStudent(parentId: string, studentId: string): Promise<boolean> {
    const result = await db.delete(parentChildLinks)
      .where(and(
        eq(parentChildLinks.parentId, parentId),
        eq(parentChildLinks.studentId, studentId)
      ));
    return result.rowCount !== null && result.rowCount > 0;
  }

  async getParentChildLink(parentId: string, studentId: string): Promise<ParentChildLink | undefined> {
    const [link] = await db
      .select()
      .from(parentChildLinks)
      .where(and(
        eq(parentChildLinks.parentId, parentId),
        eq(parentChildLinks.studentId, studentId)
      ));
    return link;
  }

  // Direct messaging operations
  async sendDirectMessage(message: InsertDirectMessage): Promise<DirectMessage> {
    const [newMessage] = await db.insert(directMessages).values(message).returning();
    return newMessage;
  }

  async getConversation(userId1: string, userId2: string, studentId?: string, companyId?: string): Promise<DirectMessage[]> {
    const conditions = [
      or(
        and(eq(directMessages.senderId, userId1), eq(directMessages.recipientId, userId2)),
        and(eq(directMessages.senderId, userId2), eq(directMessages.recipientId, userId1))
      )
    ];

    if (studentId) {
      conditions.push(eq(directMessages.studentId, studentId));
    }

    if (companyId) {
      conditions.push(eq(directMessages.companyId, companyId));
    }

    // Q492 (LEAK-14): only the newest CHAT_MESSAGE_CAP messages, picked newest
    // first by time then id (a fixed order on equal times), and handed back
    // oldest first as before. Older messages stay stored.
    const newest = await db
      .select()
      .from(directMessages)
      .where(and(...conditions))
      .orderBy(desc(directMessages.createdAt), desc(directMessages.id))
      .limit(CHAT_MESSAGE_CAP);
    return newest.reverse();
  }

  // Q379: id, names and role only (never the email) for a set of ids, in
  // one query. A missing id is simply absent from the result.
  async getUsersByIds(ids: string[]): Promise<UserNameRow[]> {
    if (ids.length === 0) return [];
    return await db
      .select({ id: users.id, firstName: users.firstName, lastName: users.lastName, role: users.role })
      .from(users)
      .where(inArray(users.id, ids));
  }

  async getConversationsForUser(userId: string, companyId?: string): Promise<{ recipientId: string; recipientName: string; lastMessage: string; unreadCount: number; lastMessageAt: Date }[]> {
    const conditions = [
      or(
        eq(directMessages.senderId, userId),
        eq(directMessages.recipientId, userId)
      )
    ];

    if (companyId) {
      conditions.push(eq(directMessages.companyId, companyId));
    }

    // Q477 (LEAK-6): the database picks each chat's newest message and counts
    // the unread ones; the whole history is never loaded. Two queries, plus the
    // one users query. A chat is the pair of people (every row here has this
    // person on one side), keyed without a bound parameter so DISTINCT ON and
    // ORDER BY are the same expressions.
    const pairLow = sql`LEAST(${directMessages.senderId}, ${directMessages.recipientId})`;
    const pairHigh = sql`GREATEST(${directMessages.senderId}, ${directMessages.recipientId})`;

    // 1. The newest message of each chat. Ties on the time are broken by id, so
    //    the pick is fixed (NULL times sort first under DESC, as before).
    const newestRows = await db
      .selectDistinctOn([pairLow, pairHigh], {
        senderId: directMessages.senderId,
        recipientId: directMessages.recipientId,
        id: directMessages.id,
        content: directMessages.content,
        createdAt: directMessages.createdAt,
      })
      .from(directMessages)
      .where(and(...conditions))
      .orderBy(pairLow, pairHigh, desc(directMessages.createdAt), desc(directMessages.id));
    const lastMessages = newestRows.map((m) => ({
      ...m,
      otherUserId: m.senderId === userId ? m.recipientId : m.senderId,
    }));

    // 2. Unread per chat: messages TO this person not marked read (NULL counts
    //    as unread, as `!m.isRead` did), with the same filter.
    const unreadRows = await db
      .select({ otherUserId: directMessages.senderId, count: sql<number>`count(*)::int` })
      .from(directMessages)
      .where(and(...conditions, eq(directMessages.recipientId, userId), sql`${directMessages.isRead} IS NOT TRUE`))
      .groupBy(directMessages.senderId);
    const unreadByOther = new Map(unreadRows.map((r) => [r.otherUserId, Number(r.count)]));

    const conversations: { recipientId: string; recipientName: string; lastMessage: string; unreadCount: number; lastMessageAt: Date }[] = [];

    // Q379 (LEAK-6): every other user in ONE query, not one getUser per chat.
    const otherUsers = await this.getUsersByIds(lastMessages.map((m) => m.otherUserId));
    const otherUserById = new Map(otherUsers.map((u) => [u.id, u]));

    // Newest chat first; equal times by the last message's id (fixed order).
    lastMessages.sort((a, b) =>
      (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

    for (const lastMsg of lastMessages) {
      const otherUserId = lastMsg.otherUserId;
      const unreadCount = unreadByOther.get(otherUserId) ?? 0;
      
      const otherUser = otherUserById.get(otherUserId);
      // Never expose an email; a master admin always shows as "School staff".
      let recipientName = 'Unknown';
      if (otherUser) {
        if (otherUser.role === 'master_admin') {
          recipientName = 'School staff';
        } else {
          const fullName = `${otherUser.firstName || ''} ${otherUser.lastName || ''}`.trim();
          recipientName = fullName
            || (otherUser.role === 'driver' ? 'Driver'
              : otherUser.role === 'parent' ? 'Parent'
              : (otherUser.role === 'admin' || otherUser.role === 'driver_admin' || otherUser.role === 'master_admin') ? 'School staff'
              : 'Unknown');
        }
      }

      conversations.push({
        recipientId: otherUserId,
        recipientName,
        lastMessage: lastMsg.content.substring(0, 100),
        unreadCount,
        lastMessageAt: lastMsg.createdAt || new Date(),
      });
    }

    return conversations.sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());
  }

  async markMessageAsRead(messageId: string, recipientId: string): Promise<DirectMessage | undefined> {
    const [updated] = await db
      .update(directMessages)
      .set({ isRead: true, readAt: new Date() })
      .where(and(eq(directMessages.id, messageId), eq(directMessages.recipientId, recipientId)))
      .returning();
    return updated;
  }

  async markConversationAsRead(userId: string, otherUserId: string, companyId?: string): Promise<void> {
    const conditions = [
      eq(directMessages.senderId, otherUserId),
      eq(directMessages.recipientId, userId),
      eq(directMessages.isRead, false)
    ];
    
    if (companyId) {
      conditions.push(eq(directMessages.companyId, companyId));
    }
    
    await db
      .update(directMessages)
      .set({ isRead: true, readAt: new Date() })
      .where(and(...conditions));
  }

  async getUnreadMessageCount(userId: string, companyId?: string): Promise<number> {
    const conditions = [
      eq(directMessages.recipientId, userId),
      eq(directMessages.isRead, false)
    ];
    
    if (companyId) {
      conditions.push(eq(directMessages.companyId, companyId));
    }
    
    const result = await db
      .select({ count: sql<number>`count(*)` })
      .from(directMessages)
      .where(and(...conditions));
    return Number(result[0]?.count) || 0;
  }

  async getDriversForParent(parentId: string, companyId?: string): Promise<User[]> {
    // Q89 / Q192: linked children only, via the shared scope.
    const { children } = await this.getParentChildScope(parentId);
    if (children.length === 0) return [];

    // Filter students by company if specified
    const filteredStudents = companyId 
      ? children.filter(s => s.companyId === companyId)
      : children;
    if (filteredStudents.length === 0) return [];

    const routeIds = [...new Set(filteredStudents.map(s => s.routeId).filter(Boolean))];
    if (routeIds.length === 0) return [];

    const routesData = await db
      .select()
      .from(routes)
      .where(sql`${routes.id} IN (${sql.join(routeIds.map(id => sql`${id}`), sql`, `)})`);

    // Filter routes by company if specified
    const filteredRoutes = companyId 
      ? routesData.filter(r => r.companyId === companyId)
      : routesData;

    // Q306: a route's listed driver (routes.driverId) is a contact only on
    // the same terms as the driver side (getParentsForDriver via
    // getRoutesByDriverId): the route is active, the driver is active, its
    // role is driver or driver_admin (never an admin or a master), and with a
    // companyId both driver and route are in it. No duty rule here: the listed
    // driver of an active route is a contact on or off duty (Q91). One query.
    const routeDriverRows = filteredRoutes.length === 0 ? [] : await db
      .select({ user: users })
      .from(routes)
      .innerJoin(users, eq(users.id, routes.driverId))
      .where(and(
        inArray(routes.id, filteredRoutes.map(r => r.id)),
        sql`${routes.isActive} IS DISTINCT FROM false`,
        sql`coalesce(${users.isActive}, true)`,
        inArray(users.role, [...MESSAGING_DRIVER_ROLES]),
        companyId ? and(eq(users.companyId, companyId), eq(routes.companyId, companyId)) : undefined,
      ));
    const drivers: User[] = [];
    for (const { user } of routeDriverRows) {
      if (!drivers.some(d => d.id === user.id)) drivers.push(user);
    }

    // Q305b: a substitute driver working one of these routes today (its
    // assignedRouteId, Q91) is a contact too, so the parent can reply to it.
    // The same rule as the driver side (getParentsForDriver): only while it is
    // on duty on an active route (an off-duty leftover assignedRouteId grants
    // nothing, Q114/Q123); role driver or driver_admin only (isMessagingDriverRole,
    // never a master); active; driver and route both in companyId. One query
    // for all the routes. No companyId → no assigned drivers (the only caller,
    // messagingContacts, always passes one).
    if (!companyId || filteredRoutes.length === 0) return drivers;
    const assignedDrivers = await db
      .select({ user: users })
      .from(users)
      .innerJoin(routes, eq(routes.id, users.assignedRouteId))
      .where(and(
        inArray(users.assignedRouteId, filteredRoutes.map(r => r.id)),
        inArray(users.role, [...MESSAGING_DRIVER_ROLES]),
        sql`coalesce(${users.isActive}, true)`,
        eq(users.isOnDuty, true),
        eq(users.companyId, companyId),
        eq(routes.companyId, companyId),
        sql`${routes.isActive} IS DISTINCT FROM false`,
      ));
    const seen = new Set(drivers.map(d => d.id));
    for (const { user } of assignedDrivers) {
      if (!seen.has(user.id)) {
        seen.add(user.id);
        drivers.push(user);
      }
    }
    return drivers;
  }

  // Push recipients for an admin alert (parentNotifications row). Mirrors who
  // getNotificationsForParent shows the row to:
  //  - common: role 'parent' AND coalesce(isActive, true).
  //  - global (routeId null): parent of this company, OR a null-company parent
  //    with a linked child (a parentChildLinks row) in this company.
  //  - route (routeId set): parent of this company or with no company, AND a
  //    linked child of this company on that route.
  //  Links only: students.parentId grants nothing (Q192).
  // One query, distinct user ids.
  async getAlertRecipients(companyId: string, routeId: string | null): Promise<string[]> {
    if (!companyId) return [];

    const childOfCaller = exists(
      db
        .select({ one: sql`1` })
        .from(parentChildLinks)
        .where(and(
          eq(parentChildLinks.parentId, users.id),
          eq(parentChildLinks.studentId, students.id),
        )),
    );
    const hasChildInScope = exists(
      db
        .select({ one: sql`1` })
        .from(students)
        .where(and(
          eq(students.companyId, companyId),
          routeId ? eq(students.routeId, routeId) : undefined,
          childOfCaller,
        )),
    );

    const audience = routeId
      ? and(
          or(eq(users.companyId, companyId), isNull(users.companyId)),
          hasChildInScope,
        )
      : or(
          eq(users.companyId, companyId),
          and(isNull(users.companyId), hasChildInScope),
        );

    const rows = await db
      .selectDistinct({ id: users.id })
      .from(users)
      .where(and(
        eq(users.role, 'parent'),
        sql`coalesce(${users.isActive}, true) = true`,
        audience,
      ));
    return rows.map(r => r.id);
  }

  // Push fence (T4b, decisions 9 / 2A, B4): keeps only the ids that may get a
  // push for an event in companyId. One query, distinct ids:
  //  - no company / no ids -> []; inner join on the companyId PARAMETER, so a
  //    missing company returns [].
  //  - user active (coalesce true); role parent, driver or driver_admin only
  //    (Q300: a Driver + Admin is kept exactly like a driver; never admin or
  //    master_admin).
  //  - company approved and active (coalesce true).
  //  - 2A: parents only while the company's parent portal is on; drivers and
  //    a Driver + Admin unaffected.
  //  - tenant: user of this company (every driver / driver_admin must be),
  //    OR a null-company parent with a linked child (a parentChildLinks row)
  //    in this company (links only, Q192).
  async filterPushRecipients(userIds: string[], companyId: string | null | undefined): Promise<string[]> {
    if (!companyId) return [];
    const ids = Array.from(new Set(userIds));
    if (!ids.length) return [];

    const hasChildInCompany = exists(
      db
        .select({ one: sql`1` })
        .from(students)
        .where(and(
          eq(students.companyId, companyId),
          exists(
            db
              .select({ one: sql`1` })
              .from(parentChildLinks)
              .where(and(
                eq(parentChildLinks.parentId, users.id),
                eq(parentChildLinks.studentId, students.id),
              )),
          ),
        )),
    );

    const rows = await db
      .selectDistinct({ id: users.id })
      .from(users)
      .innerJoin(companies, eq(companies.id, companyId))
      .where(and(
        inArray(users.id, ids),
        sql`coalesce(${users.isActive}, true) = true`,
        inArray(users.role, ['parent', ...MESSAGING_DRIVER_ROLES]),
        eq(companies.status, 'approved'),
        sql`coalesce(${companies.isActive}, true) = true`,
        or(ne(users.role, 'parent'), sql`coalesce(${companies.parentPortalEnabled}, false) = true`),
        or(
          eq(users.companyId, companyId),
          and(eq(users.role, 'parent'), isNull(users.companyId), hasChildInCompany),
        ),
      ));
    return rows.map(r => r.id);
  }

  async getParentsForDriver(driverId: string, companyId: string): Promise<User[]> {
    // companyId is required and always applied (no fail-open branch).
    if (!companyId) return [];
    const driverRoutes = await this.getRoutesByDriverId(driverId);
    const routeIds = driverRoutes.filter(r => r.companyId === companyId).map(r => r.id);
    // Q305 / Q71: the driver's assigned route counts too (the send handler's
    // studentId rule already accepts it), still only inside companyId.
    // Q305b (S1, S2): only while the driver is on duty and the route is
    // active, the same rule as the parent side (getDriversForParent).
    const [driver] = await db
      .select({ assignedRouteId: users.assignedRouteId, isOnDuty: users.isOnDuty })
      .from(users)
      .where(eq(users.id, driverId));
    const assigned = driver?.isOnDuty === true ? driver.assignedRouteId : null;
    if (assigned && !routeIds.includes(assigned)) {
      const [route] = await db
        .select({ id: routes.id })
        .from(routes)
        .where(and(
          eq(routes.id, assigned),
          eq(routes.companyId, companyId),
          sql`${routes.isActive} IS DISTINCT FROM false`,
        ));
      if (route) routeIds.push(route.id);
    }
    if (routeIds.length === 0) return [];

    // Q89: the same parent fence as getParentRecipientsForRouteEvent.
    const rows = await this.routeParentRows(companyId, routeIds);
    const parentIds = Array.from(new Set(rows.map(r => r.parentId)));
    if (parentIds.length === 0) return [];
    // Q337: only active parents (a deleted / scrubbed account is no contact),
    // the same rule as the parent side (getDriversForParent).
    return await db.select().from(users).where(and(
      inArray(users.id, parentIds),
      sql`coalesce(${users.isActive}, true)`,
    ));
  }

  // Student check-in operations (Bluetooth boarding)
  // One row per child per tenant day, shared by the child's linked parents.
  // Q199: enabling over today's `waiting` row moves it to the latest enabling
  // parent (their parentId and device, so the boarded / arrived notices go to
  // them) and to the student's current route; a `boarded` row is returned
  // unchanged (never knocked back to waiting); after `dropped_off`, or with no
  // row, a new row is inserted. companyId stays as stored.
  async enableStudentCheckIn(studentId: string, parentId: string, deviceId: string, companyId?: string, timezone: string = 'UTC'): Promise<StudentCheckIn> {
    // Get student's route
    const student = await this.getStudentById(studentId);

    // Dedupe within the tenant's calendar day, not server-local. Plain
    // setHours(0,0,0,0) is server-local (UTC on Railway), so a non-UTC
    // tenant enabling after the UTC day-flip would either miss an existing
    // row or match yesterday's. onLocalDay buckets by tenant day.
    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
    const existing = await db
      .select()
      .from(studentCheckIns)
      .where(
        and(
          eq(studentCheckIns.studentId, studentId),
          onLocalDay(studentCheckIns.checkInDate, timezone, dateString)
        )
      )
      .orderBy(desc(studentCheckIns.createdAt));
    
    const current = existing[0];
    if (current && current.status === 'boarded') return current;
    if (current && current.status !== 'dropped_off') {
      // Update today's waiting check-in: it follows the latest enabling parent.
      // Q202: only while it is still waiting, so a driver's boarding (or
      // drop-off) between the select and here is never knocked back.
      const [updated] = await db
        .update(studentCheckIns)
        .set({ deviceId, parentId, routeId: student?.routeId ?? null, status: 'waiting' })
        .where(and(eq(studentCheckIns.id, current.id), eq(studentCheckIns.status, 'waiting')))
        .returning();
      if (updated) return updated;
      // Lost a race: a row still there and not dropped off (boarded, or
      // waiting again) is left as it is; one a concurrent disable deleted, or
      // one dropped off meanwhile, falls through to a new row below.
      const fresh = await this.getCheckInById(current.id);
      if (fresh && fresh.status !== 'dropped_off') return fresh;
    }
    
    // Create new check-in
    const [checkIn] = await db
      .insert(studentCheckIns)
      .values({
        studentId,
        parentId,
        deviceId,
        routeId: student?.routeId || null,
        companyId: companyId || student?.companyId || null,
        status: 'waiting',
        checkInDate: new Date(),
      })
      .returning();
    return checkIn;
  }

  async disableStudentCheckIn(studentId: string, timezone: string = 'UTC'): Promise<boolean> {
    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());

    const result = await db
      .delete(studentCheckIns)
      .where(
        and(
          eq(studentCheckIns.studentId, studentId),
          onLocalDay(studentCheckIns.checkInDate, timezone, dateString)
        )
      );

    return true;
  }

  async getActiveCheckInsForRoute(routeId: string, timezone: string = 'UTC'): Promise<StudentCheckIn[]> {
    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());

    return db
      .select()
      .from(studentCheckIns)
      .where(
        and(
          eq(studentCheckIns.routeId, routeId),
          eq(studentCheckIns.status, 'waiting'),
          onLocalDay(studentCheckIns.checkInDate, timezone, dateString)
        )
      );
  }

  async getCheckInById(checkInId: string): Promise<StudentCheckIn | undefined> {
    const [checkIn] = await db
      .select()
      .from(studentCheckIns)
      .where(eq(studentCheckIns.id, checkInId));
    return checkIn;
  }

  async confirmStudentBoarded(checkInId: string, driverId: string, busId: string, routeId: string): Promise<StudentCheckIn | undefined> {
    const [updated] = await db
      .update(studentCheckIns)
      .set({
        status: 'boarded',
        driverId,
        busId,
        routeId,
        boardedAt: new Date(),
      })
      .where(eq(studentCheckIns.id, checkInId))
      .returning();
    return updated;
  }

  async confirmStudentDroppedOff(checkInId: string): Promise<StudentCheckIn | undefined> {
    const [updated] = await db
      .update(studentCheckIns)
      .set({
        status: 'dropped_off',
        droppedOffAt: new Date(),
      })
      .where(eq(studentCheckIns.id, checkInId))
      .returning();
    return updated;
  }

  async getTodayCheckInsForStudents(studentIds: string[], timezone: string = 'UTC'): Promise<StudentCheckIn[]> {
    if (studentIds.length === 0) {
      return [];
    }

    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());

    return db
      .select()
      .from(studentCheckIns)
      .where(
        and(
          inArray(studentCheckIns.studentId, studentIds),
          onLocalDay(studentCheckIns.checkInDate, timezone, dateString)
        )
      )
      .orderBy(desc(studentCheckIns.createdAt));
  }

  // Driver invitation operations
  async createDriverInvitation(driverId: string, email: string, companyId: string, tokenHash: string, expiresAt: Date): Promise<DriverInvitation> {
    // Invalidate any existing pending invitations for this driver
    await db
      .update(driverInvitations)
      .set({ status: 'expired' })
      .where(
        and(
          eq(driverInvitations.driverId, driverId),
          eq(driverInvitations.status, 'pending')
        )
      );

    const [invitation] = await db
      .insert(driverInvitations)
      .values({
        driverId,
        email,
        companyId,
        tokenHash,
        expiresAt,
        status: 'pending',
      })
      .returning();
    return invitation;
  }

  async getDriverInvitationByTokenHash(tokenHash: string): Promise<DriverInvitation | undefined> {
    const [invitation] = await db
      .select()
      .from(driverInvitations)
      .where(
        and(
          eq(driverInvitations.tokenHash, tokenHash),
          eq(driverInvitations.status, 'pending')
        )
      );
    return invitation;
  }

  async getPendingInvitationByDriverId(driverId: string): Promise<DriverInvitation | undefined> {
    const [invitation] = await db
      .select()
      .from(driverInvitations)
      .where(
        and(
          eq(driverInvitations.driverId, driverId),
          eq(driverInvitations.status, 'pending')
        )
      );
    return invitation;
  }

  // Q540: a forgot-password invite whose email failed is expired, so the next
  // ask sends a fresh one instead of waiting out the 2-minute gap.
  async expireDriverInvitation(invitationId: string): Promise<void> {
    await db
      .update(driverInvitations)
      .set({ status: 'expired' })
      .where(and(eq(driverInvitations.id, invitationId), eq(driverInvitations.status, 'pending')));
  }

  async acceptDriverInvitation(invitationId: string): Promise<DriverInvitation | undefined> {
    const [updated] = await db
      .update(driverInvitations)
      .set({
        status: 'accepted',
        acceptedAt: new Date(),
      })
      .where(eq(driverInvitations.id, invitationId))
      .returning();
    return updated;
  }

  async hasDriverSetupPassword(driverId: string): Promise<boolean> {
    const credentials = await this.getPasswordCredentials(driverId);
    return !!credentials;
  }

  // System notification operations
  async createSystemNotification(notification: InsertSystemNotification): Promise<SystemNotification> {
    const [created] = await db
      .insert(systemNotifications)
      .values(notification)
      .returning();
    return created;
  }

  async createSystemNotifications(rows: InsertSystemNotification[]): Promise<SystemNotification[]> {
    if (rows.length === 0) return [];
    return await db.insert(systemNotifications).values(rows).returning();
  }

  // Q89: the parent fence shared by getParentRecipientsForRouteEvent and
  // getParentsForDriver (so they can't drift). Students must be in
  // `companyId` and on one of `routeIds`; `extra` narrows them further.
  // parentChildLinks only (Q192: students.parentId grants nothing): role
  // 'parent' AND (companyId = companyId OR NULL). One query; a link is unique
  // per parent and student, and callers still dedupe by their own key.
  private async routeParentRows(
    companyId: string,
    routeIds: string[],
    extra?: SQL,
  ): Promise<Array<{ parentId: string; studentId: string; firstName: string }>> {
    if (!companyId || routeIds.length === 0) return [];
    const studentFilter = and(
      eq(students.companyId, companyId),
      inArray(students.routeId, routeIds),
      extra,
    );
    return await db
      .select({ parentId: users.id, studentId: students.id, firstName: students.firstName })
      .from(parentChildLinks)
      .innerJoin(students, eq(students.id, parentChildLinks.studentId))
      .innerJoin(users, eq(users.id, parentChildLinks.parentId))
      .where(and(
        studentFilter,
        eq(users.role, 'parent'),
        or(eq(users.companyId, companyId), isNull(users.companyId)),
      ));
  }

  // Q89 messaging: a linked parent (role 'parent', company = companyId or
  // NULL) with ANY linked child in `companyId`. Same clause as the linked
  // branch of routeParentRows. One EXISTS-style query, LIMIT 1.
  async isParentLinkedToCompany(parentId: string, companyId: string): Promise<boolean> {
    if (!parentId || !companyId) return false;
    const rows = await db
      .select({ one: sql`1` })
      .from(parentChildLinks)
      .innerJoin(students, eq(students.id, parentChildLinks.studentId))
      .innerJoin(users, eq(users.id, parentChildLinks.parentId))
      .where(and(
        eq(parentChildLinks.parentId, parentId),
        eq(students.companyId, companyId),
        eq(users.role, 'parent'),
        or(eq(users.companyId, companyId), isNull(users.companyId)),
      ))
      .limit(1);
    return rows.length > 0;
  }

  // Parent recipients for a driver route event (school arrival/departure, stop
  // completed). Students must be in `companyId` and on `routeId` (optionally
  // narrowed by schoolId / stopId / studentIds). Parents come from
  // parentChildLinks only (Q192: students.parentId grants nothing):
  // users.role = 'parent' AND (users.companyId = companyId OR users.companyId
  // IS NULL). A null-company parent is reachable only via a link to a student
  // of this company; a parent of another company is dropped. Deduped by
  // parentId:studentId. One query, no per-student loop. Native push (plans/native-push.md T4) reuses this helper
  // and adds its own device-token isActive fence.
  async getParentRecipientsForRouteEvent(
    companyId: string,
    routeId: string,
    opts: { schoolId?: string; stopId?: string; studentIds?: string[] },
  ): Promise<Array<{ parentId: string; studentId: string; firstName: string }>> {
    if (!companyId || !routeId) return [];
    if (opts.studentIds && opts.studentIds.length === 0) return [];

    const rows = await this.routeParentRows(companyId, [routeId], and(
      opts.schoolId ? eq(students.schoolId, opts.schoolId) : undefined,
      opts.stopId ? eq(students.stopId, opts.stopId) : undefined,
      opts.studentIds ? inArray(students.id, opts.studentIds) : undefined,
    ));

    const seen = new Set<string>();
    const out: Array<{ parentId: string; studentId: string; firstName: string }> = [];
    for (const r of rows) {
      const key = `${r.parentId}:${r.studentId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
    }
    return out;
  }

  // Q475: an optional limit, newest first (like getSystemNotificationsForParent).
  // Without it: every row, as before.
  async getSystemNotificationsForAdmin(companyId: string, limit?: number): Promise<SystemNotification[]> {
    // Q88: admins never see the per-parent bus-event copies.
    const query = db
      .select()
      .from(systemNotifications)
      .where(and(eq(systemNotifications.companyId, companyId), not(perParentCopySql)))
      .orderBy(desc(systemNotifications.createdAt));
    return limit ? await query.limit(limit) : await query;
  }

  async getSystemNotificationsForDriver(driverId: string, companyId: string, limit?: number): Promise<SystemNotification[]> {
    // Visibility rule: a row addressed to a specific recipient (recipientId set)
    // is visible only to that recipient. Broadcast rows (recipientId IS NULL)
    // match by role ('driver'/'all_drivers').
    const query = db
      .select()
      .from(systemNotifications)
      .where(
        and(
          eq(systemNotifications.companyId, companyId),
          or(
            eq(systemNotifications.recipientId, driverId),
            and(
              isNull(systemNotifications.recipientId),
              inArray(systemNotifications.recipientRole, ['driver', 'all_drivers'])
            )
          )
        )
      )
      .orderBy(desc(systemNotifications.createdAt));
    return limit ? await query.limit(limit) : await query;
  }

  // Q88: the ONE where-clause for the system notices a parent may see. The
  // list, the count and the by-id check all build on it, so they can't drift.
  // null = the parent can see nothing (never an unfiltered query).
  //  - company: companyId if the parent has one; otherwise the companies of
  //    their linked children (SEC-20 fence; none → null).
  //  - a row addressed to a recipient (recipientId set) is visible only to that
  //    recipient. Broadcast rows (recipientId IS NULL) match by role
  //    ('parent'/'all_parents') or by route ('route_parents' on one of the
  //    parent's linked children's routes; Q192: links only).
  private async parentSystemNoticeWhere(parentId: string, companyId: string | null): Promise<SQL | null> {
    const scope = await this.getParentChildScope(parentId);
    let companyCond: SQL;
    // != null on purpose: a company string (even a bad '') is matched as is
    // and never widened to the child-company fence.
    if (companyId != null) {
      companyCond = eq(systemNotifications.companyId, companyId);
    } else if (scope.companyIds.length > 0) {
      companyCond = inArray(systemNotifications.companyId, scope.companyIds);
    } else {
      return null;
    }
    return and(
      companyCond,
      or(
        eq(systemNotifications.recipientId, parentId),
        and(
          isNull(systemNotifications.recipientId),
          or(
            inArray(systemNotifications.recipientRole, ['parent', 'all_parents']),
            scope.routeIds.length > 0
              ? and(
                  eq(systemNotifications.recipientRole, 'route_parents'),
                  inArray(systemNotifications.routeId, scope.routeIds)
                )
              : sql`false`
          )
        )
      )
    )!;
  }

  async getSystemNotificationsForParent(parentId: string, companyId: string | null, limit?: number): Promise<SystemNotification[]> {
    const where = await this.parentSystemNoticeWhere(parentId, companyId);
    if (!where) return [];
    const query = db
      .select()
      .from(systemNotifications)
      .where(where)
      .orderBy(desc(systemNotifications.createdAt));
    return limit ? await query.limit(limit) : await query;
  }

  async isSystemNotificationVisibleToParent(id: string, parentId: string, companyId: string | null): Promise<boolean> {
    const where = await this.parentSystemNoticeWhere(parentId, companyId);
    if (!where) return false;
    const rows = await db
      .select({ id: systemNotifications.id })
      .from(systemNotifications)
      .where(and(where, eq(systemNotifications.id, id)))
      .limit(1);
    return rows.length > 0;
  }

  // Q88 mark-all: only the parent's OWN per-parent rows, never broadcasts
  // (their is_read is shared by every parent), only in the allowed companies.
  async markParentOwnSystemNotificationsRead(parentId: string, companyId: string | null): Promise<number> {
    const allowed = companyId != null ? [companyId] : (await this.getParentChildScope(parentId)).companyIds;
    if (allowed.length === 0) return 0;
    const result = await db
      .update(systemNotifications)
      .set({ isRead: true, readAt: new Date() })
      .where(and(
        eq(systemNotifications.recipientId, parentId),
        eq(systemNotifications.recipientRole, 'parent'),
        or(eq(systemNotifications.isRead, false), isNull(systemNotifications.isRead)),
        inArray(systemNotifications.companyId, allowed),
      ));
    return result.rowCount ?? 0;
  }

  async getSystemNotificationById(id: string): Promise<SystemNotification | undefined> {
    const [row] = await db.select().from(systemNotifications).where(eq(systemNotifications.id, id));
    return row;
  }

  async markSystemNotificationAsRead(notificationId: string): Promise<SystemNotification | undefined> {
    const [updated] = await db
      .update(systemNotifications)
      .set({ isRead: true, readAt: new Date() })
      .where(eq(systemNotifications.id, notificationId))
      .returning();
    return updated;
  }

  async deleteSystemNotification(id: string): Promise<boolean> {
    const result = await db.delete(systemNotifications).where(eq(systemNotifications.id, id));
    return result.rowCount !== null && result.rowCount > 0;
  }

  async getUnreadNotificationCountForAdmin(companyId: string): Promise<UnreadNoticeCounts> {
    // Q526: one query, the list's own rule (getSystemNotificationsForAdmin),
    // no 200 limit; the unread rule is in each count's filter.
    const result = await db
      .select({
        count: sql<number>`(count(*) filter (where ${systemNotifications.isRead} = false))::int`,
        fromDrivers: sql<number>`(count(*) filter (where ${systemNotifications.isRead} is not true and ${systemNotifications.senderRole} = 'driver'))::int`,
        fromOffice: sql<number>`(count(*) filter (where ${systemNotifications.isRead} is not true and ${systemNotifications.senderRole} = 'admin'))::int`,
      })
      .from(systemNotifications)
      .where(
        and(
          eq(systemNotifications.companyId, companyId),
          not(perParentCopySql)
        )
      );
    const row = result[0];
    return { count: row?.count ?? 0, fromDrivers: row?.fromDrivers ?? 0, fromOffice: row?.fromOffice ?? 0 };
  }

  async getUnreadNotificationCountForDriver(driverId: string, companyId: string): Promise<UnreadNoticeCounts> {
    // Visibility rule: a row addressed to a specific recipient (recipientId set)
    // is visible only to that recipient. Broadcast rows (recipientId IS NULL)
    // match by role ('driver'/'all_drivers'). Q526: one query, no 200 limit;
    // the unread rule is in each count's filter.
    const result = await db
      .select({
        count: sql<number>`(count(*) filter (where ${systemNotifications.isRead} = false))::int`,
        fromDrivers: sql<number>`(count(*) filter (where ${systemNotifications.isRead} is not true and ${systemNotifications.senderRole} = 'driver'))::int`,
        fromOffice: sql<number>`(count(*) filter (where ${systemNotifications.isRead} is not true and ${systemNotifications.senderRole} = 'admin'))::int`,
      })
      .from(systemNotifications)
      .where(
        and(
          eq(systemNotifications.companyId, companyId),
          or(
            eq(systemNotifications.recipientId, driverId),
            and(
              isNull(systemNotifications.recipientId),
              inArray(systemNotifications.recipientRole, ['driver', 'all_drivers'])
            )
          )
        )
      );
    const row = result[0];
    return { count: row?.count ?? 0, fromDrivers: row?.fromDrivers ?? 0, fromOffice: row?.fromOffice ?? 0 };
  }

  async getUnreadNotificationCountForParent(parentId: string, companyId: string | null): Promise<number> {
    const where = await this.parentSystemNoticeWhere(parentId, companyId);
    if (!where) return 0;
    // is_read is nullable: NULL counts as unread.
    const result = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(systemNotifications)
      .where(and(where, or(eq(systemNotifications.isRead, false), isNull(systemNotifications.isRead))));
    return result[0]?.count ?? 0;
  }

  // Bus journey tracking operations
  async createBusJourney(busId: string, driverId: string, routeId: string, companyId: string, homebaseAddress?: string): Promise<BusJourney> {
    // Store the wall-clock timestamp so getTodayBusJourney can project it
    // through onLocalDay for the tenant's calendar day. The previous
    // setHours(0,0,0,0) wrote UTC midnight, which only matched correctly
    // when the read also evaluated in UTC.
    const now = new Date();
    const [journey] = await db
      .insert(busJourneys)
      .values({
        busId,
        driverId,
        routeId,
        companyId,
        journeyDate: now,
        homebaseAddress,
        departHomebaseAt: now,
      })
      .returning();
    return journey;
  }

  async getTodayBusJourney(busId: string, timezone: string = 'UTC'): Promise<BusJourney | undefined> {
    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
    const [journey] = await db
      .select()
      .from(busJourneys)
      .where(
        and(
          eq(busJourneys.busId, busId),
          onLocalDay(busJourneys.journeyDate, timezone, dateString)
        )
      )
      .orderBy(desc(busJourneys.createdAt))
      .limit(1);
    return journey;
  }

  async updateJourneyEvent(
    journeyId: string, 
    eventType: 'depart_homebase' | 'arrive_school' | 'depart_school' | 'arrive_homebase',
    schoolId?: string
  ): Promise<BusJourney | undefined> {
    const now = new Date();
    const updates: Partial<InsertBusJourney> = { updatedAt: now };
    
    switch (eventType) {
      case 'depart_homebase':
        updates.departHomebaseAt = now;
        break;
      case 'arrive_school':
        updates.arriveSchoolAt = now;
        if (schoolId) updates.schoolId = schoolId;
        break;
      case 'depart_school':
        updates.departSchoolAt = now;
        break;
      case 'arrive_homebase': {
        // Idempotent: keep the first arriveHomebaseAt timestamp. The driver
        // may click "Arrived at Homebase" before going off duty, and the
        // off-duty handler also fires this event — without this guard the
        // off-duty stamp would overwrite the driver's actual arrival time.
        const [existingJourney] = await db
          .select()
          .from(busJourneys)
          .where(eq(busJourneys.id, journeyId));
        if (existingJourney?.arriveHomebaseAt) {
          return existingJourney;
        }
        updates.arriveHomebaseAt = now;
        if (existingJourney?.departHomebaseAt) {
          const durationMs = now.getTime() - new Date(existingJourney.departHomebaseAt).getTime();
          updates.totalDurationMinutes = Math.round(durationMs / 60000);
        }
        break;
      }
    }
    
    const [updated] = await db
      .update(busJourneys)
      .set(updates)
      .where(eq(busJourneys.id, journeyId))
      .returning();
    return updated;
  }

  async getBusJourneysForDateRange(companyId: string, fromDate: string, toDate: string, timezone: string): Promise<BusJourney[]> {
    return await db
      .select()
      .from(busJourneys)
      .where(
        and(
          eq(busJourneys.companyId, companyId),
          onLocalDayRange(busJourneys.journeyDate, timezone, fromDate, toDate),
        )
      )
      .orderBy(desc(busJourneys.journeyDate));
  }

  async getBusesByIds(ids: string[]): Promise<Pick<Bus, 'id' | 'busNumber' | 'companyId'>[]> {
    if (ids.length === 0) return [];
    return await db
      .select({ id: buses.id, busNumber: buses.busNumber, companyId: buses.companyId })
      .from(buses)
      .where(inArray(buses.id, ids));
  }

  async getUserNamesWithCompanyByIds(ids: string[]): Promise<Pick<User, 'id' | 'firstName' | 'lastName' | 'companyId'>[]> {
    if (ids.length === 0) return [];
    return await db
      .select({ id: users.id, firstName: users.firstName, lastName: users.lastName, companyId: users.companyId })
      .from(users)
      .where(inArray(users.id, ids));
  }

  async getBusJourneysByBus(busId: string, limit: number = 30): Promise<BusJourney[]> {
    return await db
      .select()
      .from(busJourneys)
      .where(eq(busJourneys.busId, busId))
      .orderBy(desc(busJourneys.journeyDate))
      .limit(limit);
  }

  // Route stop completion tracking
  // One transaction, serialized per stop by an advisory lock (key built in JS,
  // bound). first = no completion for this stop existed yet on the tenant's day
  // (onLocalDay) and run, so only the first arrival of the day pushes. Q511: a
  // repeat tap (this driver already has an arrival of this stop on this route,
  // this day and run, with no departure yet) adds nothing and returns that row
  // with first: false, so the first arrival time stays. Any other case (first
  // arrival, another driver, another run or day, a new arrival after the bus
  // departed) inserts a row as before. Every read/write uses tx.
  async markStopCompleted(data: {
    routeStopId: string;
    routeId: string;
    driverId: string;
    busId: string;
    companyId: string;
    stopSequence: number;
    // Q397: first = no completion of this stop in this (day, run); required (Q399a1).
    run: RunName;
  }, timezone: string): Promise<{ completion: RouteStopCompletion; first: boolean }> {
    const run: RunName = data.run;
    // Store wall-clock for both fields (instead of UTC-midnight + now);
    // the read side projects through onLocalDay to bucket by tenant day.
    const now = new Date();
    const todayString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now);
    const lockKey = `stop:${data.routeStopId}`;

    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

      // Q511: a double tap returns the open arrival instead of adding a second.
      const [open] = await tx
        .select()
        .from(routeStopCompletions)
        .where(and(
          eq(routeStopCompletions.routeStopId, data.routeStopId),
          eq(routeStopCompletions.routeId, data.routeId),
          eq(routeStopCompletions.driverId, data.driverId),
          isNull(routeStopCompletions.departedAt),
          onLocalDay(routeStopCompletions.completionDate, timezone, todayString),
          runMatches(routeStopCompletions.run, run)
        ))
        .orderBy(desc(routeStopCompletions.arrivedAt), desc(routeStopCompletions.id))
        .limit(1);
      if (open) return { completion: open, first: false };

      const existing = await tx
        .select({ id: routeStopCompletions.id })
        .from(routeStopCompletions)
        .where(and(
          eq(routeStopCompletions.routeStopId, data.routeStopId),
          eq(routeStopCompletions.routeId, data.routeId),
          onLocalDay(routeStopCompletions.completionDate, timezone, todayString),
          runMatches(routeStopCompletions.run, run)
        ))
        .limit(1);

      const [completion] = await tx
        .insert(routeStopCompletions)
        .values({
          routeStopId: data.routeStopId,
          routeId: data.routeId,
          driverId: data.driverId,
          busId: data.busId,
          companyId: data.companyId,
          stopSequence: data.stopSequence,
          completionDate: now,
          arrivedAt: now,
          run,
        })
        .returning();
      return { completion, first: existing.length === 0 };
    });
  }

  async getTodayCompletedStops(routeId: string, timezone: string = 'UTC', run?: RunName): Promise<RouteStopCompletion[]> {
    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
    return await db
      .select()
      .from(routeStopCompletions)
      .where(
        and(
          eq(routeStopCompletions.routeId, routeId),
          onLocalDay(routeStopCompletions.completionDate, timezone, dateString),
          run ? runMatches(routeStopCompletions.run, run) : undefined
        )
      )
      .orderBy(asc(routeStopCompletions.stopSequence));
  }

  async getLastCompletedStop(routeId: string, timezone: string = 'UTC', run?: RunName): Promise<RouteStopCompletion | undefined> {
    const dateString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
    const [lastStop] = await db
      .select()
      .from(routeStopCompletions)
      .where(
        and(
          eq(routeStopCompletions.routeId, routeId),
          onLocalDay(routeStopCompletions.completionDate, timezone, dateString),
          run ? runMatches(routeStopCompletions.run, run) : undefined
        )
      )
      .orderBy(desc(routeStopCompletions.stopSequence))
      .limit(1);
    return lastStop;
  }

  // Q393a (decision B): the bus left the stop. Only today's (tenant day)
  // newest completion of this stop by this driver is stamped, and only once.
  // Q397: only this run's arrival can be departed (a PM "left" with only an
  // AM arrival is not_arrived); the caller passes the run (Q399a1).
  async markStopDeparted(routeStopId: string, routeId: string, driverId: string, timezone: string, run: RunName): Promise<StopDepartedResult | null> {
    try {
      const now = new Date();
      const todayString = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now);
      return await db.transaction(async (tx): Promise<StopDepartedResult> => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`stop:${routeStopId}`}))`);
        const [latest] = await tx
          .select({ id: routeStopCompletions.id, departedAt: routeStopCompletions.departedAt })
          .from(routeStopCompletions)
          .where(and(
            eq(routeStopCompletions.routeStopId, routeStopId),
            eq(routeStopCompletions.routeId, routeId),
            eq(routeStopCompletions.driverId, driverId),
            onLocalDay(routeStopCompletions.completionDate, timezone, todayString),
            runMatches(routeStopCompletions.run, run),
          ))
          .orderBy(desc(routeStopCompletions.arrivedAt))
          .limit(1);
        if (!latest) return 'not_arrived';
        if (latest.departedAt) return 'already';
        const stamped = await tx
          .update(routeStopCompletions)
          .set({ departedAt: now })
          .where(and(eq(routeStopCompletions.id, latest.id), isNull(routeStopCompletions.departedAt)))
          .returning({ id: routeStopCompletions.id });
        return stamped.length > 0 ? 'departed' : 'already';
      });
    } catch {
      return null;
    }
  }

  // ---- Q393a trip record (add-only) ----

  async readOpenTripForDriver(driverId: string): Promise<{ trip: Trip | null } | null> {
    try {
      const [trip] = await db
        .select()
        .from(trips)
        .where(and(eq(trips.driverId, driverId), eq(trips.status, 'open')))
        .limit(1);
      return { trip: trip ?? null };
    } catch {
      return null;
    }
  }

  async getOpenTripRunForRoute(routeId: string, companyId: string, localDate: string): Promise<RunName | null> {
    try {
      const [row] = await db
        .select({ run: trips.run })
        .from(trips)
        .where(and(
          eq(trips.routeId, routeId),
          eq(trips.companyId, companyId),
          eq(trips.status, 'open'),
          eq(trips.localDate, localDate),
        ))
        .orderBy(desc(trips.startedAt))
        .limit(1);
      if (!row) return null;
      return row.run === 'pm' ? 'pm' : 'am';
    } catch {
      return null;
    }
  }

  async getTripWithEvents(tripId: string): Promise<TripWithEvents | null> {
    try {
      const [trip] = await db.select().from(trips).where(eq(trips.id, tripId)).limit(1);
      if (!trip) return null;
      const events = await db
        .select()
        .from(tripEvents)
        .where(eq(tripEvents.tripId, tripId))
        .orderBy(asc(tripEvents.occurredAt), asc(tripEvents.recordedAt));
      return { trip, events };
    } catch {
      return null;
    }
  }

  // One transaction, serialized per driver. A stale open trip (an earlier
  // local day) is closed as incomplete with an auto_closed event; an open trip
  // of today (or later) is returned as 'open'; otherwise the trip and its
  // depart_homebase event are written. Two racing starts that still hit the
  // partial unique index (23505) get 'open' with the trip that won.
  // Q393l: on a 23505 (another start won the race) the open trip is read
  // again: a failed read gives null (never "no trip"); a trip gives 'open';
  // no open trip any more (it closed in between) tries the start once more.
  async startTrip(data: StartTripInput): Promise<StartTripResult | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.startTripOnce(data);
      } catch (error) {
        if (pgError(error)?.code !== '23505') return null;
        const read = await this.readOpenTripForDriver(data.driverId);
        if (!read) return null;
        if (read.trip) return { result: 'open', trip: read.trip };
      }
    }
    return null;
  }

  private startTripOnce(data: StartTripInput): Promise<StartTripResult> {
    return db.transaction(async (tx): Promise<StartTripResult> => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`trip-driver:${data.driverId}`}))`);
      const now = new Date();
      const [open] = await tx
        .select()
        .from(trips)
        .where(and(eq(trips.driverId, data.driverId), eq(trips.status, 'open')))
        .limit(1)
        .for('update');
      if (open) {
        if (open.localDate >= data.localDate) return { result: 'open', trip: open };
        await tx.update(trips).set({ status: 'incomplete', endedAt: now }).where(eq(trips.id, open.id));
        await tx.insert(tripEvents).values({
          tripId: open.id,
          companyId: open.companyId,
          eventType: 'auto_closed',
          occurredAt: now,
          // Q56b: a JS date, never the session-zone column default.
          recordedAt: new Date(),
          recordedById: data.driverId,
          recordedByName: data.driverName,
          source: 'tap',
          reason: AUTO_CLOSE_REASON,
        });
      }
      const [trip] = await tx.insert(trips).values({
        companyId: data.companyId,
        driverId: data.driverId,
        busId: data.busId,
        routeId: data.routeId,
        run: data.run,
        localDate: data.localDate,
        driverName: data.driverName,
        busNumber: data.busNumber,
        routeName: data.routeName,
        startedAt: now,
        status: 'open',
      }).returning();
      await tx.insert(tripEvents).values({
        tripId: trip.id,
        companyId: trip.companyId,
        eventType: 'depart_homebase',
        occurredAt: now,
        // Q56b: a JS date, never the session-zone column default.
        recordedAt: new Date(),
        recordedById: data.driverId,
        recordedByName: data.driverName,
        source: 'tap',
      });
      return { result: 'started', trip };
    });
  }

  // Q56b: recordedAt is a JS date on every trip_events write (the column
  // default now() is the session zone's wall time, which may not be UTC).
  // Called inside each writer's transaction, after its trip lock.
  private tripEventValues(tripId: string, companyId: string, eventType: TripEventType, f: TripEventFields): InsertTripEvent {
    return {
      recordedAt: new Date(),
      tripId,
      companyId,
      eventType,
      routeStopId: f.routeStopId ?? null,
      schoolId: f.schoolId ?? null,
      placeName: f.placeName ?? null,
      plannedOrder: f.plannedOrder ?? null,
      occurredAt: f.occurredAt ?? new Date(),
      recordedById: f.recordedById ?? null,
      recordedByName: f.recordedByName ?? null,
      source: f.source ?? 'tap',
      reason: f.reason ?? null,
      replacesEventId: f.replacesEventId ?? null,
    };
  }

  // Inserts only when this trip has no event of this type for this stop or
  // school yet (serialized per trip, so a double tap adds one row).
  async addTripEventOnce(tripId: string, eventType: TripEventType, place: TripPlace, fields: TripEventFields): Promise<{ result: 'added'; event: TripEvent } | { result: 'already' | 'not_found' | 'not_open' } | null> {
    try {
      return await db.transaction(async (tx): Promise<{ result: 'added'; event: TripEvent } | { result: 'already' | 'not_found' | 'not_open' }> => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`trip-events:${tripId}`}))`);
        const [trip] = await tx
          .select({ id: trips.id, companyId: trips.companyId, status: trips.status })
          .from(trips)
          .where(eq(trips.id, tripId))
          .limit(1)
          .for('update');
        if (!trip) return { result: 'not_found' };
        if (trip.status !== 'open') return { result: 'not_open' };
        const placeWhere = place.routeStopId
          ? eq(tripEvents.routeStopId, place.routeStopId)
          : place.schoolId
            ? eq(tripEvents.schoolId, place.schoolId)
            : and(isNull(tripEvents.routeStopId), isNull(tripEvents.schoolId));
        const existing = await tx
          .select({ id: tripEvents.id })
          .from(tripEvents)
          .where(and(eq(tripEvents.tripId, tripId), eq(tripEvents.eventType, eventType), placeWhere))
          .limit(1);
        if (existing.length > 0) return { result: 'already' };
        const [event] = await tx
          .insert(tripEvents)
          .values(this.tripEventValues(tripId, trip.companyId, eventType, { ...fields, routeStopId: place.routeStopId ?? null, schoolId: place.schoolId ?? null }))
          .returning();
        return { result: 'added', event };
      });
    } catch {
      return null;
    }
  }

  // Q393n1: a late_driver or admin_fix row, checked and written under the
  // same per-trip lock as addTripEventOnce, so parallel posts can't pass the
  // cap or write the same fix twice. Q393p1 (decision G): an admin_fix that
  // equals the NEWEST fix of that original (latest recordedAt, then id; the
  // same type and time) gives that row back ('duplicate'); correcting back to
  // an older value adds a new row. Each source is capped at TRIP_SOURCE_CAP
  // rows per trip.
  async addTripEventGuarded(tripId: string, companyId: string, eventType: TripEventType, fields: TripEventFields & { source: 'late_driver' | 'admin_fix' }): Promise<GuardedTripEventResult | null> {
    try {
      return await db.transaction(async (tx): Promise<GuardedTripEventResult> => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`trip-events:${tripId}`}))`);
        if (fields.source === 'admin_fix' && fields.replacesEventId && fields.occurredAt) {
          const [newest] = await tx
            .select()
            .from(tripEvents)
            .where(and(
              eq(tripEvents.tripId, tripId),
              eq(tripEvents.source, 'admin_fix'),
              eq(tripEvents.replacesEventId, fields.replacesEventId),
            ))
            .orderBy(desc(tripEvents.recordedAt), desc(tripEvents.id))
            .limit(1);
          if (newest && newest.eventType === eventType && newest.occurredAt.getTime() === fields.occurredAt.getTime()) {
            return { result: 'duplicate', event: newest };
          }
        }
        const [row] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(tripEvents)
          .where(and(eq(tripEvents.tripId, tripId), eq(tripEvents.source, fields.source)));
        if ((row?.n ?? 0) >= TRIP_SOURCE_CAP) return { result: 'too_many' };
        // Q399a1: recordedAt (set in tripEventValues) is taken AFTER the lock (the column default is the
        // transaction start), so a fix that waited behind another is newer.
        const [event] = await tx.insert(tripEvents).values(this.tripEventValues(tripId, companyId, eventType, fields)).returning();
        return { result: 'added', event };
      });
    } catch {
      return null;
    }
  }

  // ---- Q393r1 office trip reports (reads only) ----

  // One company day by trips.local_date (a date column: no zone maths),
  // optionally one bus and/or one driver, sorted by start.
  async getTripsForCompanyDay(companyId: string, localDate: string, filters: TripDayFilters = {}): Promise<Trip[] | null> {
    try {
      const where = [eq(trips.companyId, companyId), eq(trips.localDate, localDate)];
      if (filters.busId) where.push(eq(trips.busId, filters.busId));
      if (filters.driverId) where.push(eq(trips.driverId, filters.driverId));
      return await db
        .select()
        .from(trips)
        .where(and(...where))
        .orderBy(asc(trips.startedAt), asc(trips.id));
    } catch {
      return null;
    }
  }

  // Every event of these trips (the CSV), in one query, ordered per trip.
  async getEventsForTrips(tripIds: string[]): Promise<TripEvent[] | null> {
    if (tripIds.length === 0) return [];
    try {
      return await db
        .select()
        .from(tripEvents)
        .where(inArray(tripEvents.tripId, tripIds))
        .orderBy(asc(tripEvents.tripId), asc(tripEvents.occurredAt), asc(tripEvents.recordedAt));
    } catch {
      return null;
    }
  }

  // The three childrenChecked* columns are set once, with a children_checked
  // event, in one transaction. Only an open trip can be checked.
  async markChildrenChecked(tripId: string, user: TripActor): Promise<ChildrenCheckedResult | null> {
    try {
      return await db.transaction(async (tx): Promise<ChildrenCheckedResult> => {
        const [trip] = await tx.select().from(trips).where(eq(trips.id, tripId)).limit(1).for('update');
        if (!trip) return { result: 'not_found' };
        if (trip.status !== 'open') return { result: 'not_open' };
        if (trip.childrenCheckedAt) return { result: 'already', trip };
        const now = new Date();
        const [updated] = await tx
          .update(trips)
          .set({ childrenCheckedAt: now, childrenCheckedById: user.id, childrenCheckedByName: user.name })
          .where(eq(trips.id, tripId))
          .returning();
        await tx.insert(tripEvents).values(this.tripEventValues(tripId, trip.companyId, 'children_checked', {
          occurredAt: now,
          recordedById: user.id,
          recordedByName: user.name,
        }));
        return { result: 'checked', trip: updated };
      });
    } catch {
      return null;
    }
  }

  // Arrived at homebase: needs the child check. Sets endedAt and closed, with
  // an arrive_homebase event, in one transaction.
  async closeTrip(tripId: string, user: TripActor): Promise<CloseTripResult | null> {
    try {
      return await db.transaction(async (tx): Promise<CloseTripResult> => {
        const [trip] = await tx.select().from(trips).where(eq(trips.id, tripId)).limit(1).for('update');
        if (!trip) return { result: 'not_found' };
        if (trip.status !== 'open') return { result: 'not_open' };
        if (!trip.childrenCheckedAt) return { result: 'not_checked' };
        const now = new Date();
        const [updated] = await tx
          .update(trips)
          .set({ endedAt: now, status: 'closed' })
          .where(eq(trips.id, tripId))
          .returning();
        await tx.insert(tripEvents).values(this.tripEventValues(tripId, trip.companyId, 'arrive_homebase', {
          occurredAt: now,
          recordedById: user.id,
          recordedByName: user.name,
        }));
        return { result: 'closed', trip: updated };
      });
    } catch {
      return null;
    }
  }

  // Q393a 5b: an admin closes a trip whose phone died. The trip becomes
  // incomplete, with an auto_closed admin_fix event carrying the reason.
  async closeTripIncomplete(tripId: string, admin: TripActor, reason: string): Promise<CloseTripResult | null> {
    try {
      return await db.transaction(async (tx): Promise<CloseTripResult> => {
        const [trip] = await tx.select().from(trips).where(eq(trips.id, tripId)).limit(1).for('update');
        if (!trip) return { result: 'not_found' };
        if (trip.status !== 'open') return { result: 'not_open' };
        const [updated] = await tx
          .update(trips)
          .set({ status: 'incomplete', endedAt: new Date() })
          .where(eq(trips.id, tripId))
          .returning();
        await tx.insert(tripEvents).values(this.tripEventValues(tripId, trip.companyId, 'auto_closed', {
          recordedById: admin.id,
          recordedByName: admin.name,
          source: 'admin_fix',
          reason,
        }));
        return { result: 'closed', trip: updated };
      });
    } catch {
      return null;
    }
  }

  // Device token operations (push notifications)
  // One transaction, serialized per token by an advisory lock:
  //  a. lock on hashtext('device-token:' || token) (Q290: prefixed like the
  //     other advisory locks, so it never shares a key with them);
  //  b. deactivate this token/platform for every OTHER user (device changed hands);
  //  c. reactivate the caller's existing row, or insert one;
  //  d. cap the caller at 10 active rows (oldest updated_at first, NULLs oldest),
  //     never deactivating the row from (c).
  async registerDeviceToken(userId: string, token: string, platform: string): Promise<DeviceToken> {
    const MAX_ACTIVE_TOKENS_PER_USER = 10;
    return await db.transaction(async (tx) => {
      const lockKey = `device-token:${token}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

      await tx.update(deviceTokens)
        .set({ isActive: false, updatedAt: sql`now()` })
        .where(and(
          eq(deviceTokens.token, token),
          eq(deviceTokens.platform, platform),
          sql`${deviceTokens.userId} <> ${userId}`,
        ));

      const reactivated = await tx.update(deviceTokens)
        .set({ isActive: true, updatedAt: sql`now()` })
        .where(and(
          eq(deviceTokens.userId, userId),
          eq(deviceTokens.token, token),
          eq(deviceTokens.platform, platform),
        ))
        .returning();

      let row: DeviceToken;
      if (reactivated.length > 0) {
        row = reactivated[0];
      } else {
        const [inserted] = await tx.insert(deviceTokens)
          .values({ userId, token, platform, isActive: true })
          .returning();
        row = inserted;
      }

      const active = await tx.select({ id: deviceTokens.id })
        .from(deviceTokens)
        .where(and(eq(deviceTokens.userId, userId), eq(deviceTokens.isActive, true)))
        .orderBy(sql`${deviceTokens.updatedAt} ASC NULLS FIRST`);
      if (active.length > MAX_ACTIVE_TOKENS_PER_USER) {
        const excess = active.length - MAX_ACTIVE_TOKENS_PER_USER;
        const toDeactivate = active
          .filter(r => r.id !== row.id)
          .slice(0, excess)
          .map(r => r.id);
        if (toDeactivate.length > 0) {
          await tx.update(deviceTokens)
            .set({ isActive: false, updatedAt: sql`now()` })
            .where(inArray(deviceTokens.id, toDeactivate));
        }
      }

      return row;
    });
  }

  async deactivateDeviceTokenForUser(userId: string, token: string): Promise<void> {
    await db.update(deviceTokens)
      .set({ isActive: false, updatedAt: sql`now()` })
      .where(and(eq(deviceTokens.token, token), eq(deviceTokens.userId, userId)));
  }

  async deactivateWebDeviceTokensForUser(userId: string): Promise<void> {
    await db.update(deviceTokens)
      .set({ isActive: false, updatedAt: sql`now()` })
      .where(and(eq(deviceTokens.userId, userId), eq(deviceTokens.platform, 'web')));
  }

  async deactivateDeviceTokenById(id: string): Promise<void> {
    await db.update(deviceTokens)
      .set({ isActive: false, updatedAt: sql`now()` })
      .where(eq(deviceTokens.id, id));
  }

  async deactivateDeviceTokensForUser(userId: string): Promise<void> {
    await db.update(deviceTokens)
      .set({ isActive: false })
      .where(eq(deviceTokens.userId, userId));
  }

  // Q318: the school's parent accounts that are not removed yet. A parent
  // belongs to the school by companyId, or (companyId NULL) by a link to a
  // child of the school. One query; linkedChildren counts this school's
  // children only.
  async getParentAccountsForCompany(companyId: string): Promise<ParentAccountRow[]> {
    const linkedToSchool = exists(
      db.select({ one: sql`1` })
        .from(parentChildLinks)
        .innerJoin(students, eq(students.id, parentChildLinks.studentId))
        .where(and(eq(parentChildLinks.parentId, users.id), eq(students.companyId, companyId))),
    );
    const linkedToOtherSchool = exists(
      db.select({ one: sql`1` })
        .from(parentChildLinks)
        .innerJoin(students, eq(students.id, parentChildLinks.studentId))
        .where(and(
          eq(parentChildLinks.parentId, users.id),
          isNotNull(students.companyId),
          ne(students.companyId, companyId),
        )),
    );
    return await db
      .select({
        id: users.id,
        firstName: users.firstName,
        lastName: users.lastName,
        email: users.email,
        linkedChildren: sql<number>`count(distinct ${students.id})::int`,
        otherSchool: sql<boolean>`${linkedToOtherSchool}`,
      })
      .from(users)
      .leftJoin(parentChildLinks, eq(parentChildLinks.parentId, users.id))
      .leftJoin(students, and(eq(students.id, parentChildLinks.studentId), eq(students.companyId, companyId)))
      .where(and(
        eq(users.role, 'parent'),
        sql`coalesce(${users.isActive}, true)`,
        or(
          eq(users.companyId, companyId),
          and(isNull(users.companyId), linkedToSchool),
        ),
      ))
      .groupBy(users.id)
      .orderBy(asc(users.lastName), asc(users.firstName));
  }

  // Q318: the distinct companies of the students this parent is linked to
  // (students with no company are left out).
  private async linkedStudentCompanyIds(tx: Tx, parentId: string): Promise<string[]> {
    const rows = await tx
      .selectDistinct({ companyId: students.companyId })
      .from(parentChildLinks)
      .innerJoin(students, eq(students.id, parentChildLinks.studentId))
      .where(and(eq(parentChildLinks.parentId, parentId), isNotNull(students.companyId)));
    return rows.map(r => r.companyId).filter((c): c is string => c !== null);
  }

  // Account self-deletion (parent or driver): scrub + deactivate the users row
  // and remove this user's personal data, all in one transaction. Every
  // statement is filtered to this one user.
  // Never hard-delete users: direct_messages cascades and would erase the other person's conversation; other FKs block (reader-pre-account-deletion §3).
  async deleteOwnAccount(userId: string): Promise<'deleted' | 'not_found' | 'on_duty'> {
    return await db.transaction(async (tx): Promise<'deleted' | 'not_found' | 'on_duty'> => {
      // 1. Lock the users row. The in-lock isOnDuty check is the only on-duty gate.
      const [user] = await tx
        .select({ id: users.id, email: users.email, companyId: users.companyId, isOnDuty: users.isOnDuty })
        .from(users)
        .where(eq(users.id, userId))
        .for('update');
      if (!user) return 'not_found';
      if (user.isOnDuty) return 'on_duty';
      await this.scrubAccountInTx(tx, user.id, user.email, user.companyId, { deleteNoSchoolChildren: true });
      return 'deleted';
    });
  }

  // Q318b: an admin removes a parent account of their school. One
  // transaction: the users row is locked, every check runs inside the lock,
  // then the shared scrub runs WITHOUT step 2 (an admin never deletes a child).
  async removeParentAccountByAdmin(parentId: string, companyId: string): Promise<'removed' | 'not_found' | 'other_school'> {
    return await db.transaction(async (tx): Promise<'removed' | 'not_found' | 'other_school'> => {
      const [target] = await tx
        .select({ id: users.id, email: users.email, companyId: users.companyId, role: users.role, isActive: users.isActive })
        .from(users)
        .where(eq(users.id, parentId))
        .for('update');
      if (!target) return 'not_found';
      if (target.role !== 'parent') return 'not_found';
      if (target.isActive === false) return 'not_found';

      const linkedCompanyIds = await this.linkedStudentCompanyIds(tx, target.id);
      // School membership (masks existence): companyId is this school, or no
      // company and a link to a child of this school.
      const inSchool = target.companyId === companyId
        || (target.companyId === null && linkedCompanyIds.includes(companyId));
      if (!inSchool) return 'not_found';
      // Another school relies on this account (companyId is already this
      // school or NULL, so only the links can point at another school).
      if (linkedCompanyIds.some(c => c !== companyId)) return 'other_school';

      await this.scrubAccountInTx(tx, target.id, target.email, target.companyId, { deleteNoSchoolChildren: false });
      return 'removed';
    });
  }

  // The account scrub shared by deleteOwnAccount and removeParentAccountByAdmin.
  // Runs inside the caller's transaction, after the caller locked the users
  // row. Step 2 (no-school children) runs only when asked.
  private async scrubAccountInTx(
    tx: Tx,
    userId: string,
    originalEmail: string | null,
    originalCompanyId: string | null,
    opts: { deleteNoSchoolChildren: boolean },
  ): Promise<void> {
    if (opts.deleteNoSchoolChildren) {
      // 2. No-school children (no company, this user is the parent, no other
      // parent linked). Runs before step 5 removes this user's links.
      const candidates = await tx
        .select({ id: students.id })
        .from(students)
        .where(and(
          isNull(students.companyId),
          eq(students.parentId, userId),
          notExists(
            tx.select({ one: sql`1` })
              .from(parentChildLinks)
              .where(and(
                eq(parentChildLinks.studentId, students.id),
                ne(parentChildLinks.parentId, userId),
              )),
          ),
        ));
      let deleted = 0;
      let kept = 0;
      if (candidates.length > 0) {
        const candidateIds = candidates.map(c => c.id);
        // A child with attendance or message history is kept (those FKs block).
        const attRows = await tx.selectDistinct({ studentId: attendance.studentId }).from(attendance)
          .where(inArray(attendance.studentId, candidateIds));
        const saRows = await tx.selectDistinct({ studentId: studentAttendance.studentId }).from(studentAttendance)
          .where(inArray(studentAttendance.studentId, candidateIds));
        const dmRows = await tx.selectDistinct({ studentId: directMessages.studentId }).from(directMessages)
          .where(inArray(directMessages.studentId, candidateIds));
        const keepIds = new Set<string>();
        for (const r of [...attRows, ...saRows, ...dmRows]) {
          if (r.studentId) keepIds.add(r.studentId);
        }
        const deleteIds = candidateIds.filter(id => !keepIds.has(id));
        kept = candidateIds.length - deleteIds.length;
        if (deleteIds.length > 0) {
          await tx.delete(emergencyContacts).where(inArray(emergencyContacts.studentId, deleteIds));
          // Links and check-ins cascade. The isNull guard makes sure a student
          // with a company is never deleted here.
          const removed = await tx.delete(students)
            .where(and(inArray(students.id, deleteIds), isNull(students.companyId), eq(students.parentId, userId)))
            .returning({ id: students.id });
          deleted = removed.length;
        }
      }
      console.log('Account deletion: no-school children', { deleted, kept });
    }

    // 3. Pending invitations for this person.
    if (originalEmail && originalCompanyId) {
      await tx.delete(invitations).where(and(
        sql`lower(${invitations.email}) = lower(${originalEmail})`,
        eq(invitations.companyId, originalCompanyId),
      ));
    }
    await tx.delete(driverInvitations).where(eq(driverInvitations.driverId, userId));

    // 4. Unassign buses/routes; anonymize the driver name on shift reports.
    await tx.update(buses).set({ driverId: null }).where(eq(buses.driverId, userId));
    await tx.update(routes).set({ driverId: null }).where(eq(routes.driverId, userId));
    await tx.update(driverShiftReports)
      .set({ driverName: 'Deleted user' })
      .where(eq(driverShiftReports.driverId, userId));

    // 5. Parent-child links.
    await tx.delete(parentChildLinks).where(eq(parentChildLinks.parentId, userId));

    // 6. Bluetooth device ids on this parent's check-ins.
    await tx.update(studentCheckIns)
      .set({ deviceId: null })
      .where(eq(studentCheckIns.parentId, userId));

    // 7. Push tokens.
    await tx.update(deviceTokens)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(deviceTokens.userId, userId));

    // 8. Password.
    await tx.delete(passwordCredentials).where(eq(passwordCredentials.userId, userId));

    // 9. Every session of this user (the id is a bound parameter).
    await tx.delete(sessions).where(sql`${sessions.sess}->'passport'->>'user' = ${userId}`);

    // 10. Scrub the users row last. id, role and createdAt are kept.
    await tx.update(users)
      .set({
        email: `deleted-${userId}@deleted.invalid`,
        firstName: 'Deleted',
        lastName: 'user',
        profileImageUrl: null,
        phone: null,
        address: null,
        licenseNumber: null,
        licenseState: null,
        licenseExpiryDate: null,
        dateOfBirth: null,
        emergencyContactName: null,
        emergencyContactPhone: null,
        hireDate: null,
        lastCheckInFuelLevel: null,
        lastCheckInInteriorClean: null,
        lastCheckInExteriorClean: null,
        lastCheckInTime: null,
        assignedRouteId: null,
        dutyStartTime: null,
        companyRoleId: null,
        departmentId: null,
        companyId: null,
        isActive: false,
        isOnDuty: false,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId));

  }

  async getDeviceTokensForUser(userId: string): Promise<DeviceToken[]> {
    return await db.select().from(deviceTokens)
      .where(and(eq(deviceTokens.userId, userId), eq(deviceTokens.isActive, true)));
  }

  async getDeviceTokensForUsers(userIds: string[]): Promise<DeviceToken[]> {
    if (userIds.length === 0) return [];
    return await db.select().from(deviceTokens)
      .where(and(inArray(deviceTokens.userId, userIds), eq(deviceTokens.isActive, true)));
  }
}

export const storage = new DatabaseStorage();
