// Q301: on the driver screen (?view=driver) a Driver + Admin gets exactly a
// driver's data: today's attendance for its assigned route only while on
// duty, and only the tasks assigned to it. Without the marker it keeps the
// admin branch (company-wide), as the admin dashboard needs. A plain driver is
// unchanged either way; an admin ignores the marker. The check-in driver list
// carries names and on-duty only. Real HTTP + real Postgres; foreign rows
// seeded and asserted (X-1/X-2).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies, driverTasks, routes, students, users } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const DA_B_EMAIL = 'q301-driver-admin-b@sbt.test';
const ATT = '/api/student-attendance';
const TASKS = '/api/driver-tasks';
const VIEW = '?view=driver';

type Row = { id: string };

let driverAdminA: Agent;
let adminA: Agent;
let driverA: Agent;
let driverAdminB: Agent;
let driverAdminBId: string;
let routeR1: string;
let rowR1: string;  // today, route R1, marked by driverAdminA
let rowR2: string;  // today, routeA (R2), marked by driverA
let taskDA: string;
let taskDriverA: string;
let taskAforB: string; // company A task assigned to the company-B driver_admin (bad data)

const ids = (body: unknown) => (body as Row[]).map(r => r.id);

beforeAll(async () => {
  const [coA] = await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA));
  const tzA = coA.timezone || 'UTC';
  const [r1] = await h.db
    .insert(routes)
    .values({ companyId: h.ids.companyA, name: 'Q301-R1', driverId: h.ids.driverAdminA, schoolId: h.ids.schoolA, busNumber: 'A-301' })
    .returning({ id: routes.id });
  routeR1 = r1.id;
  const [kid] = await h.db
    .insert(students)
    .values({ companyId: h.ids.companyA, firstName: 'Q301-Kid', lastName: 'Seed', parentId: h.ids.parentA, schoolId: h.ids.schoolA, routeId: routeR1 })
    .returning({ id: students.id });

  // driverAdminA on duty on R1; driverA on duty on its routeA (R2).
  await h.db.update(users).set({ isOnDuty: true, assignedRouteId: routeR1 }).where(eq(users.id, h.ids.driverAdminA));
  await h.db.update(users).set({ isOnDuty: true, assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));

  rowR1 = (await storage.markStudentAttendance(h.ids.driverAdminA, kid.id, routeR1, 'present', tzA, h.ids.companyA, 'am')).attendance.id;
  rowR2 = (await storage.markStudentAttendance(h.ids.driverA, h.ids.studentA, h.ids.routeA, 'present', tzA, h.ids.companyA, 'am')).attendance.id;

  // A company-B driver_admin, on duty, "assigned" company A's R1 (bad data),
  // so company A's R1 rows are reachable through the driver branch.
  driverAdminBId = await insertUser(
    { email: DA_B_EMAIL, firstName: 'B-DriverAdmin', lastName: 'Seed', role: 'driver_admin', companyId: h.ids.companyB, isOnDuty: true, assignedRouteId: routeR1 },
    { password: true },
  );

  const task = async (title: string, companyId: string, assignedToId: string) =>
    (await h.db.insert(driverTasks).values({ companyId, title, assignedToId, assignedById: h.ids.adminA }).returning({ id: driverTasks.id }))[0].id;
  taskDA = await task('Q301 task for the driver admin', h.ids.companyA, h.ids.driverAdminA);
  taskDriverA = await task('Q301 task for driverA', h.ids.companyA, h.ids.driverA);
  taskAforB = await task('Q301 company A task on the B driver admin', h.ids.companyA, driverAdminBId);

  // Seeds: R1 and both rows are company A; the B driver_admin is company B.
  const [rr] = await h.db.select().from(routes).where(eq(routes.id, routeR1));
  expect(rr.companyId).toBe(h.ids.companyA);
  const [ub] = await h.db.select().from(users).where(eq(users.id, driverAdminBId));
  expect({ role: ub.role, companyId: ub.companyId }).toEqual({ role: 'driver_admin', companyId: h.ids.companyB });

  // 4 logins (MAX_LOGINS_PER_FILE is 8).
  driverAdminA = await h.loginAs('driverAdminA');
  adminA = await h.loginAs('adminA');
  driverA = await h.loginAs('driverA');
  driverAdminB = h.anon();
  expect((await h.loginAttempt(DA_B_EMAIL, SEED_PASSWORD, driverAdminB)).status).toBe(200);

  // The R1 and R2 rows really are today's company-A rows (admin branch).
  const all = await adminA.get(ATT);
  expect(ids(all.body)).toEqual(expect.arrayContaining([rowR1, rowR2]));
});

afterAll(async () => {
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null, assignedRouteId: null }).where(eq(users.id, h.ids.driverAdminA));
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null, assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
});

describe('Q301 attendance', () => {
  it('1. driver_admin on duty on R1: with ?view=driver only the R1 row; without, the admin branch shows both (red if the driver_admin + marker branch is removed)', async () => {
    const own = await driverAdminA.get(ATT + VIEW);
    expect(own.status).toBe(200);
    expect(ids(own.body)).toEqual([rowR1]);
    const wide = await driverAdminA.get(ATT);
    expect(wide.status).toBe(200);
    expect(ids(wide.body)).toEqual(expect.arrayContaining([rowR1, rowR2]));
  });

  it('2. driver_admin off duty with a leftover assignedRouteId: ?view=driver → [] (red if the branch drops the on-duty check)', async () => {
    await h.db.update(users).set({ isOnDuty: false }).where(eq(users.id, h.ids.driverAdminA));
    try {
      const res = await driverAdminA.get(ATT + VIEW);
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    } finally {
      await h.db.update(users).set({ isOnDuty: true }).where(eq(users.id, h.ids.driverAdminA));
    }
  });

  it('4a. admin with ?view=driver still gets company-wide attendance (red if the marker switches an admin to the driver branch)', async () => {
    const res = await adminA.get(ATT + VIEW);
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual(expect.arrayContaining([rowR1, rowR2]));
  });

  it('4b. a plain driver gets its own route, marker or not', async () => {
    for (const url of [ATT, ATT + VIEW]) {
      const res = await driverA.get(url);
      expect(res.status).toBe(200);
      expect(ids(res.body)).toEqual([rowR2]);
    }
  });

  it('5. X-1: a company-B driver_admin assigned company A\'s R1 (bad data) never gets company A rows: with ?view=driver [] (red only if shiftRouteIfInTenant and the isOutsideCallerTenant row filter in the GET student-attendance driver branch, and eq(studentAttendance.driverId, driverId) in getTodaysStudentAttendance, are all removed); without, company B only (red if companyScope is dropped)', async () => {
    const own = await driverAdminB.get(ATT + VIEW);
    expect(own.status).toBe(200);
    expect(own.body).toEqual([]);
    const wide = await driverAdminB.get(ATT);
    expect(wide.status).toBe(200);
    expect(ids(wide.body)).not.toContain(rowR1);
    expect(ids(wide.body)).not.toContain(rowR2);
  });
});

describe('Q301 tasks', () => {
  it('3. driver_admin: with ?view=driver only its own tasks; without, every active company task (red if the tasks branch is removed)', async () => {
    const own = await driverAdminA.get(TASKS + VIEW);
    expect(own.status).toBe(200);
    expect(ids(own.body)).toEqual([taskDA]);
    const wide = await driverAdminA.get(TASKS);
    expect(wide.status).toBe(200);
    expect(ids(wide.body)).toEqual(expect.arrayContaining([taskDA, taskDriverA, taskAforB]));
  });

  it('4c. admin with ?view=driver still gets every active company task; a plain driver gets its own, marker or not', async () => {
    const admin = await adminA.get(TASKS + VIEW);
    expect(ids(admin.body)).toEqual(expect.arrayContaining([taskDA, taskDriverA]));
    for (const url of [TASKS, TASKS + VIEW]) {
      const res = await driverA.get(url);
      expect(res.status).toBe(200);
      expect(ids(res.body)).toEqual([taskDriverA]);
    }
  });

  it('5b. X-1: the company-B driver_admin with ?view=driver never gets the company-A task assigned to it (red if getTasksByDriverId drops eq(driverTasks.companyId, companyId))', async () => {
    const res = await driverAdminB.get(TASKS + VIEW);
    expect(res.status).toBe(200);
    expect(ids(res.body)).not.toContain(taskAforB);
    const wide = await driverAdminB.get(TASKS);
    expect(ids(wide.body)).not.toContain(taskAforB);
  });
});

describe('Q301 check-in driver list', () => {
  it('6. each item\'s keys are exactly id, firstName, lastName, isOnDuty (red if email, phone or licence come back)', async () => {
    const res = await driverA.get('/api/driver-profiles-checkin');
    expect(res.status).toBe(200);
    const list = res.body as Array<Record<string, unknown>>;
    expect(list.length).toBeGreaterThan(0);
    for (const item of list) {
      expect(Object.keys(item).sort()).toEqual(['firstName', 'id', 'isOnDuty', 'lastName']);
    }
    expect(JSON.stringify(list)).not.toContain('@');
  });
});
