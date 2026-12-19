// Q139 + Q137: POST /api/student-attendance and POST /api/driver/student-dropoff
// get the caller's shift route through shiftRouteIfInTenant, and that tenant
// check runs BEFORE the student-on-route check. So a shift route outside the
// caller's school answers the same 404 whatever the student id. Real HTTP +
// real Postgres; the foreign route (routeB) has a student on it (studentB) so
// the tenant check is the only thing that can refuse.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { and, eq, isNotNull } from 'drizzle-orm';
import { users, routes, students, studentAttendance } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let driverA: Agent;
let master: Agent;
let nullRoute: string;
let nullStudent: string;

type SkipLine = { event?: string; reason?: string; studentId?: string | null };

async function setShift(userId: string, assignedRouteId: string | null): Promise<void> {
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date(), assignedRouteId }).where(eq(users.id, userId));
}

// A present row today for both runs, so whichever run is current has one.
function bothRuns(row: { studentId: string; routeId: string; driverId: string }) {
  return (['am', 'pm'] as const).map(run => ({ ...row, status: 'present' as const, attendanceDate: new Date(), run }));
}

function skipLines(spy: ReturnType<typeof vi.spyOn>, reason: string): SkipLine[] {
  return spy.mock.calls
    .filter((c: unknown[]) => c[0] === 'Parent alert skipped')
    .map((c: unknown[]) => c[1] as SkipLine)
    .filter((l: SkipLine) => l.reason === reason);
}

beforeAll(async () => {
  // A route with no company, and a no-company student on it (for the drop-off
  // "route has a company" check, reachable only by an unscoped master).
  const [route] = await h.db.insert(routes).values({ companyId: null, name: 'Q139-Null-Route', schoolId: h.ids.schoolA }).returning({ id: routes.id });
  nullRoute = route.id;
  const [student] = await h.db
    .insert(students)
    .values({ companyId: null, firstName: 'Q139-Student', lastName: 'Seed', parentId: h.ids.adminNull, routeId: nullRoute, schoolId: h.ids.schoolA })
    .returning({ id: students.id });
  nullStudent = student.id;

  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  driverA = await h.loginAs('driverA');
  master = await h.loginAs('master');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null, assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null, assignedRouteId: null }).where(eq(users.id, h.ids.master));
  for (const id of [h.ids.studentA, h.ids.studentB, nullStudent]) {
    await h.db.delete(studentAttendance).where(eq(studentAttendance.studentId, id));
  }
});

describe('Q139 driver whose shift route is in school B (X-1/X-2)', () => {
  it('POST student-attendance → 404 "Route not found" for a student on routeB AND for one not on it, no row (red if shiftRouteIfInTenant\'s tenant check is dropped in student-attendance, or the student-on-route check runs first)', async () => {
    // Preconditions: routeB is company B's, studentB is on it, studentA is not.
    expect((await h.db.select().from(routes).where(eq(routes.id, h.ids.routeB)))[0].companyId).toBe(h.ids.companyB);
    expect((await h.db.select().from(students).where(eq(students.id, h.ids.studentB)))[0].routeId).toBe(h.ids.routeB);
    expect((await h.db.select().from(students).where(eq(students.id, h.ids.studentA)))[0].routeId).not.toBe(h.ids.routeB);
    await setShift(h.ids.driverA, h.ids.routeB);

    for (const studentId of [h.ids.studentB, h.ids.studentA]) {
      const res = await driverA.post('/api/student-attendance').send({ studentId, status: 'present' });
      expect(res.status, studentId).toBe(404);
      expect(res.body, studentId).toEqual({ message: 'Route not found' });
      expect(await h.db.select().from(studentAttendance).where(eq(studentAttendance.studentId, studentId)), studentId).toHaveLength(0);
    }
  });

  it('POST driver/student-dropoff → 404 "Student not found" for a student on routeB AND for one not on it, nothing written, and the tenant check refuses before the student-on-route check (red if shiftRouteIfInTenant\'s tenant check is dropped in student-dropoff, or the student-on-route check runs first)', async () => {
    // Present rows for studentB today, so without the tenant check the
    // drop-off would go through.
    await h.db.insert(studentAttendance).values(bothRuns({ studentId: h.ids.studentB, routeId: h.ids.routeB, driverId: h.ids.driverB }));
    await setShift(h.ids.driverA, h.ids.routeB);
    const log = vi.spyOn(console, 'log');

    for (const studentId of [h.ids.studentB, h.ids.studentA]) {
      const res = await driverA.post('/api/driver/student-dropoff').send({ studentId });
      expect(res.status, studentId).toBe(404);
      expect(res.body, studentId).toEqual({ message: 'Student not found' });
    }
    expect(await h.db.select().from(studentAttendance).where(and(eq(studentAttendance.studentId, h.ids.studentB), isNotNull(studentAttendance.droppedOffAt)))).toHaveLength(0);
    expect(await h.db.select().from(studentAttendance).where(eq(studentAttendance.studentId, h.ids.studentA))).toHaveLength(0);
    // The foreign route refused first: no student-on-route skip for studentA.
    expect(skipLines(log, 'student_not_on_route').filter(l => l.studentId === h.ids.studentA)).toEqual([]);
  });
});

describe('Q139 happy path and no shift route (unchanged replies)', () => {
  it('driver on its own route: attendance → 200 with a row, then drop-off → 200 with dropped_off_at set', async () => {
    await setShift(h.ids.driverA, h.ids.routeA);
    const mark = await driverA.post('/api/student-attendance').send({ studentId: h.ids.studentA, status: 'present' });
    expect(mark.status).toBe(200);
    expect(mark.body).toMatchObject({ studentId: h.ids.studentA, routeId: h.ids.routeA, status: 'present' });
    expect(await h.db.select().from(studentAttendance).where(eq(studentAttendance.studentId, h.ids.studentA))).toHaveLength(1);

    const drop = await driverA.post('/api/driver/student-dropoff').send({ studentId: h.ids.studentA });
    expect(drop.status).toBe(200);
    expect(drop.body).toMatchObject({ studentId: h.ids.studentA, status: 'present' });
    expect(drop.body.droppedOffAt).toBeTruthy();
  });

  it('driver on duty with no shift route: attendance → 400 "No route assigned to driver", drop-off → 404 "Student not found" (same as before Q139)', async () => {
    await setShift(h.ids.driverA, null);
    const mark = await driverA.post('/api/student-attendance').send({ studentId: h.ids.studentA, status: 'present' });
    expect(mark.status).toBe(400);
    expect(mark.body).toEqual({ message: 'No route assigned to driver' });

    const drop = await driverA.post('/api/driver/student-dropoff').send({ studentId: h.ids.studentA });
    expect(drop.status).toBe(404);
    expect(drop.body).toEqual({ message: 'Student not found' });
    expect(await h.db.select().from(studentAttendance).where(eq(studentAttendance.studentId, h.ids.studentA))).toHaveLength(0);
  });
});

describe('Q139 drop-off on a route with no company', () => {
  it('an unscoped master on duty on a no-company route → 404 "Student not found" (red if student-dropoff drops its "route has a company" check)', async () => {
    expect((await h.db.select().from(routes).where(eq(routes.id, nullRoute)))[0].companyId).toBeNull();
    await h.db.insert(studentAttendance).values(bothRuns({ studentId: nullStudent, routeId: nullRoute, driverId: h.ids.master }));
    await setShift(h.ids.master, nullRoute);
    const res = await master.post('/api/driver/student-dropoff').send({ studentId: nullStudent });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Student not found' });
    expect(await h.db.select().from(studentAttendance).where(and(eq(studentAttendance.studentId, nullStudent), isNotNull(studentAttendance.droppedOffAt)))).toHaveLength(0);
  });
});
