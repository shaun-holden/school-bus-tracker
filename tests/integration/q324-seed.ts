// Q324: extra seed for the clear-company-data script tests, on top of the
// harness's two-tenant seed: one of every school-owned row for A and B, a
// no-company parent linked to students in A and B (shared, kept), a
// no-company parent linked only to A (deleted), a legacy no-company
// attendance row tied to A, billing ids on A and B, and a school E with no
// admin. Also snapshot helpers over every table in shared/schema.ts.
import { eq, is } from 'drizzle-orm';
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core';
import * as schema from '@shared/schema';
import {
  companies,
  users,
  students,
  parentChildLinks,
  companySettings,
  companyModules,
  companyRoles,
  departments,
  invitations,
  driverInvitations,
  routeSchools,
  emergencyContacts,
  attendance,
  vehicleIssues,
  driverTasks,
  schoolVisits,
  studentAttendance,
  adminRequests,
  notificationReads,
  directMessages,
  studentCheckIns,
  systemNotifications,
  deviceTokens,
  sessions,
  busJourneys,
  routeStopCompletions,
} from '@shared/schema';
import { db, pool } from '../../server/db';
import { insertUser, type SeedIds } from './seed';

export const Q324_EMAILS = {
  sharedParent: 'q324-shared-parent@sbt.test',
  onlyAParent: 'q324-only-a-parent@sbt.test',
  driverE: 'q324-driver-e@sbt.test',
  inactiveAdminF: 'q324-inactive-admin-f@sbt.test',
  noPasswordAdminG: 'q324-nopw-admin-g@sbt.test',
} as const;

export const BILLING = {
  A: { stripeCustomerId: 'cus_q324_A', stripeSubscriptionId: 'sub_q324_A' },
  B: { stripeCustomerId: 'cus_q324_B', stripeSubscriptionId: 'sub_q324_B' },
} as const;

export interface Q324Ids {
  sharedParent: string;
  onlyAParent: string;
  legacyAttendanceA: string;
  companyE: string;
  /** Q324b: only admin is inactive (has a password). */
  companyF: string;
  /** Q324b: only admin has no password row (is active). */
  companyG: string;
  /** Every row id seeded here for A (by table), for the "gone" checks. */
  aRows: Record<string, string[]>;
  bRows: Record<string, string[]>;
}

const FUTURE = new Date('2099-01-01T00:00:00Z');
const DAY = new Date('2026-11-02T13:00:00Z');

async function seedSchoolRows(p: 'A' | 'B', ids: SeedIds) {
  const companyId = p === 'A' ? ids.companyA : ids.companyB;
  const admin = p === 'A' ? ids.adminA : ids.adminB;
  const driver = p === 'A' ? ids.driverA : ids.driverB;
  const driver2 = p === 'A' ? ids.driverA2 : ids.driverB2;
  const parent = p === 'A' ? ids.parentA : ids.parentB;
  const student = p === 'A' ? ids.studentA : ids.studentB;
  const route = p === 'A' ? ids.routeA : ids.routeB;
  const stop = p === 'A' ? ids.stopA1 : ids.stopB1;
  const school = p === 'A' ? ids.schoolA : ids.schoolB;
  const bus = p === 'A' ? ids.busA : ids.busB;
  const notice = p === 'A' ? ids.noticeA : ids.noticeB;
  const rows: Record<string, string[]> = {};
  const add = (table: string, id: string) => (rows[table] ??= []).push(id);

  await db.update(companies).set({ ...BILLING[p], billingStatus: 'active', contactEmail: `q324-contact-${p}@sbt.test`, contactPhone: `555-324-${p}00` }).where(eq(companies.id, companyId));
  await db.update(users).set({ phone: `555-324-${p}01` }).where(eq(users.id, parent));
  await db.update(users).set({ phone: `555-324-${p}02` }).where(eq(users.id, driver));
  // A driver stuck on a shift, like the real test data.
  await db.update(users).set({ isOnDuty: true, dutyStartTime: DAY }).where(eq(users.id, driver));

  const ins = async (table: string, q: Promise<{ id: string }[]>) => {
    const [row] = await q;
    add(table, row.id);
    return row.id;
  };

  await ins('company_settings', db.insert(companySettings).values({ companyId, settingKey: 'q324', settingValue: 'x' }).returning({ id: companySettings.id }));
  await ins('company_modules', db.insert(companyModules).values({ companyId, module: 'live_tracking' }).returning({ id: companyModules.id }));
  const roleId = await ins('company_roles', db.insert(companyRoles).values({ companyId, name: `${p}-Role`, roleType: 'employee' }).returning({ id: companyRoles.id }));
  const deptId = await ins('departments', db.insert(departments).values({ companyId, name: `${p}-Dept` }).returning({ id: departments.id }));
  // The admin keeps pointing at the kept config rows.
  await db.update(users).set({ companyRoleId: roleId, departmentId: deptId }).where(eq(users.id, admin));

  await ins('invitations', db.insert(invitations).values({ companyId, email: `q324-invite-${p}@sbt.test`, token: `q324-tok-${p}`, expiresAt: FUTURE, invitedById: admin, roleId }).returning({ id: invitations.id }));
  await ins('driver_invitations', db.insert(driverInvitations).values({ companyId, driverId: driver2, email: `q324-dinvite-${p}@sbt.test`, tokenHash: `q324-hash-${p}`, expiresAt: FUTURE }).returning({ id: driverInvitations.id }));
  await ins('route_schools', db.insert(routeSchools).values({ routeId: route, schoolId: school, order: 0 }).returning({ id: routeSchools.id }));
  await ins('emergency_contacts', db.insert(emergencyContacts).values({ studentId: student, name: `${p}-Emergency Person`, phone: `555-324-${p}03`, relationship: 'aunt' }).returning({ id: emergencyContacts.id }));
  await ins('attendance', db.insert(attendance).values({ companyId, studentId: student, routeId: route, date: DAY, isPresent: true }).returning({ id: attendance.id }));
  await ins('vehicle_issues', db.insert(vehicleIssues).values({ companyId, busId: bus, driverId: driver, issueType: 'tire', description: `${p}-issue` }).returning({ id: vehicleIssues.id }));
  await ins('driver_tasks', db.insert(driverTasks).values({ companyId, title: `${p}-task`, assignedToId: driver, assignedById: admin }).returning({ id: driverTasks.id }));
  await ins('school_visits', db.insert(schoolVisits).values({ companyId, driverId: driver, schoolId: school, routeId: route, arrivedAt: DAY }).returning({ id: schoolVisits.id }));
  await ins('student_attendance', db.insert(studentAttendance).values({ companyId, studentId: student, driverId: driver, routeId: route, status: 'present' }).returning({ id: studentAttendance.id }));
  await ins('admin_requests', db.insert(adminRequests).values({ companyId, driverId: driver, title: `${p}-request`, description: 'd' }).returning({ id: adminRequests.id }));
  await ins('notification_reads', db.insert(notificationReads).values({ notificationId: notice, parentId: parent }).returning({ id: notificationReads.id }));
  await ins('direct_messages', db.insert(directMessages).values({ companyId, senderId: parent, recipientId: driver, studentId: student, content: `${p}-hello` }).returning({ id: directMessages.id }));
  await ins('student_check_ins', db.insert(studentCheckIns).values({ companyId, studentId: student, parentId: parent, driverId: driver, routeId: route, busId: bus }).returning({ id: studentCheckIns.id }));
  await ins('system_notifications', db.insert(systemNotifications).values({ companyId, senderId: admin, senderRole: 'admin', recipientRole: 'driver', recipientId: driver, routeId: route, title: `${p}-sys`, message: 'm' }).returning({ id: systemNotifications.id }));
  await ins('bus_journeys', db.insert(busJourneys).values({ companyId, busId: bus, driverId: driver, routeId: route, schoolId: school, journeyDate: DAY }).returning({ id: busJourneys.id }));
  await ins('route_stop_completions', db.insert(routeStopCompletions).values({ companyId, routeStopId: stop, routeId: route, busId: bus, driverId: driver, completionDate: DAY, arrivedAt: DAY }).returning({ id: routeStopCompletions.id }));
  for (const [userId, tag] of [[admin, 'admin'], [driver, 'driver'], [parent, 'parent']] as const) {
    await ins('device_tokens', db.insert(deviceTokens).values({ userId, token: `q324-${p}-${tag}-token`, platform: 'android' }).returning({ id: deviceTokens.id }));
    await db.insert(sessions).values({ sid: `q324-${p}-${tag}`, sess: { cookie: {}, passport: { user: userId } }, expire: FUTURE });
    add('sessions', `q324-${p}-${tag}`);
  }
  return rows;
}

export async function seedQ324(ids: SeedIds): Promise<Q324Ids> {
  const aRows = await seedSchoolRows('A', ids);
  const bRows = await seedSchoolRows('B', ids);

  // No-company parent linked to students of A and B: kept, keeps the B link.
  const sharedParent = await insertUser(
    { email: Q324_EMAILS.sharedParent, firstName: 'Shared-Parent', lastName: 'Q324', phone: '555-324-9901', role: 'parent', companyId: null },
    { password: true },
  );
  await db.insert(parentChildLinks).values([
    { parentId: sharedParent, studentId: ids.studentA },
    { parentId: sharedParent, studentId: ids.studentB },
  ]);
  // No-company parent linked only to A: deleted with its login rows.
  const onlyAParent = await insertUser(
    { email: Q324_EMAILS.onlyAParent, firstName: 'OnlyA-Parent', lastName: 'Q324', phone: '555-324-9902', role: 'parent', companyId: null },
    { password: true },
  );
  await db.insert(parentChildLinks).values({ parentId: onlyAParent, studentId: ids.studentA });
  await db.insert(deviceTokens).values({ userId: onlyAParent, token: 'q324-only-a-token', platform: 'ios' });
  await db.insert(sessions).values({ sid: 'q324-only-a', sess: { cookie: {}, passport: { user: onlyAParent } }, expire: FUTURE });
  await db.insert(directMessages).values({ companyId: ids.companyA, senderId: onlyAParent, recipientId: ids.driverA, content: 'only-a hello' });

  // Legacy row: no company, tied to A by its student.
  const [legacy] = await db
    .insert(attendance)
    .values({ companyId: null, studentId: ids.studentA, routeId: ids.routeA, date: DAY })
    .returning({ id: attendance.id });

  // School E: a driver but no admin.
  const [e] = await db
    .insert(companies)
    .values({ name: 'E-Company', slug: 'co-e-q324', status: 'approved', isActive: true })
    .returning({ id: companies.id });
  await insertUser({ email: Q324_EMAILS.driverE, firstName: 'E-Driver', lastName: 'Q324', role: 'driver', companyId: e.id }, { password: false });

  // Q324b: schools whose only admin cannot log in.
  const [f] = await db
    .insert(companies)
    .values({ name: 'F-Company', slug: 'co-f-q324', status: 'approved', isActive: true })
    .returning({ id: companies.id });
  await insertUser({ email: Q324_EMAILS.inactiveAdminF, firstName: 'F-Admin', lastName: 'Q324', role: 'admin', companyId: f.id, isActive: false }, { password: true });
  const [g] = await db
    .insert(companies)
    .values({ name: 'G-Company', slug: 'co-g-q324', status: 'approved', isActive: true })
    .returning({ id: companies.id });
  await insertUser({ email: Q324_EMAILS.noPasswordAdminG, firstName: 'G-Admin', lastName: 'Q324', role: 'admin', companyId: g.id }, { password: false });

  return { sharedParent, onlyAParent, legacyAttendanceA: legacy.id, companyE: e.id, companyF: f.id, companyG: g.id, aRows, bRows };
}

/** Every table in shared/schema.ts: SQL name → its column names. */
export function schemaTables(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const value of Object.values(schema)) {
    if (!is(value, PgTable)) continue;
    const cfg = getTableConfig(value);
    out.set(cfg.name, cfg.columns.map((c) => c.name));
  }
  return out;
}

export type Snapshot = Map<string, Map<string, string>>;

/** Every row of every schema table, keyed by its primary key, as JSON. */
export async function snapshotAll(): Promise<Snapshot> {
  const snap: Snapshot = new Map();
  for (const [table, cols] of Array.from(schemaTables())) {
    const key = cols.includes('id') ? 'id' : 'sid';
    const { rows } = await pool.query(`SELECT * FROM "${table}"`);
    snap.set(table, new Map(rows.map((r: Record<string, unknown>) => [String(r[key]), JSON.stringify(r)])));
  }
  return snap;
}

/** Every email, name and phone seeded anywhere (for the "no PII in output" check). */
export async function seededPii(): Promise<string[]> {
  const out = new Set<string>();
  const addAll = (vals: unknown[]) => {
    for (const v of vals) if (typeof v === 'string' && v.length >= 3) out.add(v);
  };
  for (const u of await db.select().from(users)) addAll([u.email, u.firstName, u.lastName, u.phone, `${u.firstName} ${u.lastName}`]);
  for (const s of await db.select().from(students)) addAll([s.firstName, s.lastName]);
  for (const c of await db.select().from(emergencyContacts)) addAll([c.name, c.phone]);
  for (const c of await db.select().from(companies)) addAll([c.name, c.contactEmail, c.contactPhone]);
  return Array.from(out);
}

