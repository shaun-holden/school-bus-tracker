// Q427 (X-3 sweep C): GET list reads keep to the caller's school. Each list
// gets one company-A row and one company-B row (seeded or pre-checked), then:
// a company-A caller sees A's row and not B's, and a master impersonating A
// sees the same. Only the lists (or the caller kinds) with no such case yet
// are here; the covered ones are listed in dev1-q427-report.md. Real HTTP +
// real Postgres.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import {
  users,
  routes,
  students,
  buses,
  adminRequests,
  driverTasks,
  attendance,
  studentAttendance,
  driverShiftReports,
  parentNotifications,
} from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let adminA: Agent;
let driverA: Agent;
let impersonator: Agent; // master admin impersonating company A

const CLAUSE = (path: string) =>
  `red if companyScope is bypassed in ${path} (the storage call gets no company filter), or the impersonation overlay is dropped`;

async function listIds(agent: Agent, path: string): Promise<string[]> {
  const res = await agent.get(path);
  expect(res.status, `${path} ${res.text}`).toBe(200);
  expect(Array.isArray(res.body)).toBe(true);
  return (res.body as { id: string }[]).map((r) => r.id);
}

/** The company-A caller and the impersonating master both see A's row and never B's. */
async function expectScoped(callerA: Agent, path: string, rowA: string, rowB: string): Promise<void> {
  for (const [who, agent] of [['company-A caller', callerA], ['impersonating master', impersonator]] as const) {
    const ids = await listIds(agent, path);
    expect(ids, `${who}: ${path} has A's row`).toContain(rowA);
    expect(ids, `${who}: ${path} leaks B's row`).not.toContain(rowB);
  }
}

beforeAll(async () => {
  // 3 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  driverA = await h.loginAs('driverA');
  impersonator = await h.loginAs('master');
  const imp = await impersonator.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({});
  expect(imp.status).toBe(200);
});

afterAll(async () => {
  await impersonator.post('/api/master-admin/stop-impersonating').send({});
});

afterEach(async () => {
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null }).where(inArray(users.id, [h.ids.driverA, h.ids.driverB]));
});

describe('Q427 seeded rows (X-3 pre-checks)', () => {
  it('routes, students, buses, shift reports and notices A/B were saved with their company', async () => {
    const pairs: Array<[string, string | null, string]> = [
      ['routeA', (await h.db.select().from(routes).where(eq(routes.id, h.ids.routeA)))[0].companyId, h.ids.companyA],
      ['routeB', (await h.db.select().from(routes).where(eq(routes.id, h.ids.routeB)))[0].companyId, h.ids.companyB],
      ['studentA', (await h.db.select().from(students).where(eq(students.id, h.ids.studentA)))[0].companyId, h.ids.companyA],
      ['studentB', (await h.db.select().from(students).where(eq(students.id, h.ids.studentB)))[0].companyId, h.ids.companyB],
      ['busA', (await h.db.select().from(buses).where(eq(buses.id, h.ids.busA)))[0].companyId, h.ids.companyA],
      ['busB', (await h.db.select().from(buses).where(eq(buses.id, h.ids.busB)))[0].companyId, h.ids.companyB],
      ['noticeA', (await h.db.select().from(parentNotifications).where(eq(parentNotifications.id, h.ids.noticeA)))[0].companyId, h.ids.companyA],
      ['noticeB', (await h.db.select().from(parentNotifications).where(eq(parentNotifications.id, h.ids.noticeB)))[0].companyId, h.ids.companyB],
    ];
    for (const [name, got, want] of pairs) expect(got, name).toBe(want);
    // Shift reports are scoped through the driver's company (shiftB has a NULL companyId, hf1 #3).
    const [shiftA] = await h.db.select().from(driverShiftReports).where(eq(driverShiftReports.id, h.ids.shiftA));
    const [shiftB] = await h.db.select().from(driverShiftReports).where(eq(driverShiftReports.id, h.ids.shiftB));
    expect(shiftA.driverId).toBe(h.ids.driverA);
    expect(shiftB.driverId).toBe(h.ids.driverB);
    // The users the lists name.
    const people = await h.db.select().from(users).where(inArray(users.id, [h.ids.parentA, h.ids.parentB, h.ids.driverA, h.ids.driverB]));
    const company = new Map(people.map((u) => [u.id, u.companyId]));
    expect(company.get(h.ids.parentA)).toBe(h.ids.companyA);
    expect(company.get(h.ids.parentB)).toBe(h.ids.companyB);
    expect(company.get(h.ids.driverA)).toBe(h.ids.companyA);
    expect(company.get(h.ids.driverB)).toBe(h.ids.companyB);
  });
});

describe('Q427 lists with seeded rows', () => {
  it(`GET /api/routes: adminA and the impersonator see routeA, not routeB (${CLAUSE('GET /api/routes')})`, async () => {
    await expectScoped(adminA, '/api/routes', h.ids.routeA, h.ids.routeB);
  });

  it(`GET /api/students: adminA and the impersonator see studentA, not studentB (${CLAUSE('GET /api/students')})`, async () => {
    await expectScoped(adminA, '/api/students', h.ids.studentA, h.ids.studentB);
  });

  it(`GET /api/admin/parents: adminA and the impersonator see parentA, not parentB (${CLAUSE('GET /api/admin/parents')})`, async () => {
    await expectScoped(adminA, '/api/admin/parents', h.ids.parentA, h.ids.parentB);
  });

  it(`GET /api/available-routes: driverA and the impersonator see routeA, not routeB (${CLAUSE('GET /api/available-routes')})`, async () => {
    await expectScoped(driverA, '/api/available-routes', h.ids.routeA, h.ids.routeB);
  });

  it(`GET /api/available-buses: driverA and the impersonator see busA, not busB (${CLAUSE('GET /api/available-buses')})`, async () => {
    await expectScoped(driverA, '/api/available-buses', h.ids.busA, h.ids.busB);
  });

  it(`GET /api/driver-shift-reports: the impersonator sees shiftA, not shiftB (${CLAUSE('GET /api/driver-shift-reports')})`, async () => {
    const ids = await listIds(impersonator, '/api/driver-shift-reports');
    expect(ids).toContain(h.ids.shiftA);
    expect(ids).not.toContain(h.ids.shiftB);
  });

  it(`GET /api/notifications: adminA and the impersonator see noticeA, not noticeB (${CLAUSE('GET /api/notifications')})`, async () => {
    await expectScoped(adminA, '/api/notifications', h.ids.noticeA, h.ids.noticeB);
  });

  it(`GET /api/on-duty-drivers: the impersonator sees driverA, not driverB, both on duty (${CLAUSE('GET /api/on-duty-drivers')})`, async () => {
    await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date() }).where(inArray(users.id, [h.ids.driverA, h.ids.driverB]));
    const ids = await listIds(impersonator, '/api/on-duty-drivers');
    expect(ids).toContain(h.ids.driverA);
    expect(ids).not.toContain(h.ids.driverB);
  });
});

describe('Q427 lists with rows made here', () => {
  it(`GET /api/admin-requests: adminA and the impersonator see A's request, not B's (${CLAUSE('GET /api/admin-requests')})`, async () => {
    const rows = await h.db
      .insert(adminRequests)
      .values([
        { companyId: h.ids.companyA, title: 'Q427-A', description: 'Q427 request A', priority: 'low' },
        { companyId: h.ids.companyB, title: 'Q427-B', description: 'Q427 request B', priority: 'low' },
      ])
      .returning({ id: adminRequests.id, companyId: adminRequests.companyId });
    const [reqA, reqB] = rows;
    try {
      expect(reqA.companyId).toBe(h.ids.companyA);
      expect(reqB.companyId).toBe(h.ids.companyB);
      await expectScoped(adminA, '/api/admin-requests', reqA.id, reqB.id);
    } finally {
      await h.db.delete(adminRequests).where(inArray(adminRequests.id, [reqA.id, reqB.id]));
    }
  });

  it(`GET /api/driver-tasks (admin list): adminA and the impersonator see A's task, not B's (${CLAUSE('GET /api/driver-tasks')})`, async () => {
    const rows = await h.db
      .insert(driverTasks)
      .values([
        { companyId: h.ids.companyA, title: 'Q427-A', assignedToId: h.ids.driverA, assignedById: h.ids.adminA },
        { companyId: h.ids.companyB, title: 'Q427-B', assignedToId: h.ids.driverB, assignedById: h.ids.adminB },
      ])
      .returning({ id: driverTasks.id, companyId: driverTasks.companyId });
    const [taskA, taskB] = rows;
    try {
      expect(taskA.companyId).toBe(h.ids.companyA);
      expect(taskB.companyId).toBe(h.ids.companyB);
      await expectScoped(adminA, '/api/driver-tasks', taskA.id, taskB.id);
    } finally {
      await h.db.delete(driverTasks).where(inArray(driverTasks.id, [taskA.id, taskB.id]));
    }
  });

  it(`GET /api/attendance?date=: adminA and the impersonator see A's row of that day, not B's (${CLAUSE('GET /api/attendance')})`, async () => {
    // Noon UTC on 2026-12-01 is the morning of the 1st in both schools' zones.
    const at = new Date('2026-12-01T18:00:00Z');
    const rows = await h.db
      .insert(attendance)
      .values([
        { companyId: h.ids.companyA, studentId: h.ids.studentA, routeId: h.ids.routeA, date: at, isPresent: true },
        { companyId: h.ids.companyB, studentId: h.ids.studentB, routeId: h.ids.routeB, date: at, isPresent: true },
      ])
      .returning({ id: attendance.id, companyId: attendance.companyId });
    const [rowA, rowB] = rows;
    try {
      expect(rowA.companyId).toBe(h.ids.companyA);
      expect(rowB.companyId).toBe(h.ids.companyB);
      await expectScoped(adminA, '/api/attendance?date=2026-12-01', rowA.id, rowB.id);
    } finally {
      await h.db.delete(attendance).where(inArray(attendance.id, [rowA.id, rowB.id]));
    }
  });

  it(`GET /api/student-attendance (admin view): the impersonator sees A's mark of today, not B's (${CLAUSE('GET /api/student-attendance')})`, async () => {
    const now = new Date();
    const rows = await h.db
      .insert(studentAttendance)
      .values([
        { companyId: h.ids.companyA, studentId: h.ids.studentA, driverId: h.ids.driverA, routeId: h.ids.routeA, status: 'present', attendanceDate: now, run: 'am' },
        { companyId: h.ids.companyB, studentId: h.ids.studentB, driverId: h.ids.driverB, routeId: h.ids.routeB, status: 'present', attendanceDate: now, run: 'am' },
      ])
      .returning({ id: studentAttendance.id, companyId: studentAttendance.companyId });
    const [markA, markB] = rows;
    try {
      expect(markA.companyId).toBe(h.ids.companyA);
      expect(markB.companyId).toBe(h.ids.companyB);
      const ids = await listIds(impersonator, '/api/student-attendance');
      expect(ids).toContain(markA.id);
      expect(ids).not.toContain(markB.id);
    } finally {
      await h.db.delete(studentAttendance).where(inArray(studentAttendance.id, [markA.id, markB.id]));
    }
  });
});
