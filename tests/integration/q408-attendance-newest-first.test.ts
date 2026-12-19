// Q408: the driver's today-attendance list (GET /api/student-attendance,
// getTodaysStudentAttendance) comes newest first. The store apps already out
// pick a child's row with a plain .find(row => row.studentId === id), so in the
// afternoon they must see the PM row, not the morning one. Real HTTP + real
// Postgres; company A is America/Chicago. pushService is mocked
// (tests/integration/setup.ts). An open trip is seeded wherever a tap needs a
// run, so no test depends on the real clock near noon.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { inArray } from 'drizzle-orm';
import { studentAttendance, tripEvents, trips, users, type StudentAttendance } from '@shared/schema';
import { tripLocalDate } from '../../server/tripDay';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const TZ = 'America/Chicago';
const LIST = '/api/student-attendance';
const DROP = '/api/driver/student-dropoff';

type Run = 'am' | 'pm';
type Row = Pick<StudentAttendance, 'id' | 'studentId' | 'status' | 'run' | 'droppedOffAt'>;

let driverA: Agent;

async function openTrip(run: Run): Promise<void> {
  await h.db.delete(tripEvents);
  await h.db.delete(trips);
  await h.db.insert(trips).values({
    companyId: h.ids.companyA,
    driverId: h.ids.driverA,
    routeId: h.ids.routeA,
    run,
    localDate: tripLocalDate(TZ),
    startedAt: new Date(Date.now() - 60_000),
  });
}

// A row for driverA on routeA today. The AM row is inserted first (so plain
// heap order is oldest first) and dated earlier.
async function seedRow(run: Run, status: 'present' | 'absent', minutesAgo: number): Promise<string> {
  const at = new Date(Date.now() - minutesAgo * 60_000);
  const [row] = await h.db.insert(studentAttendance).values({
    companyId: h.ids.companyA,
    studentId: h.ids.studentA,
    driverId: h.ids.driverA,
    routeId: h.ids.routeA,
    status,
    run,
    attendanceDate: new Date(),
    createdAt: at,
    updatedAt: at,
  }).returning({ id: studentAttendance.id });
  return row.id;
}

async function list(): Promise<Row[]> {
  const res = await driverA.get(LIST);
  expect(res.status).toBe(200);
  return res.body as Row[];
}

beforeAll(async () => {
  driverA = await h.loginAs('driverA');
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date() }).where(inArray(users.role, ['driver', 'driver_admin']));
});

beforeEach(async () => {
  await h.db.delete(studentAttendance);
  await h.db.delete(tripEvents);
  await h.db.delete(trips);
});

describe('Q408 driver today-attendance comes newest first', () => {
  it('an AM absent row and a later PM present row: the PM row comes first and .find gives it (red if getTodaysStudentAttendance loses desc(studentAttendance.createdAt))', async () => {
    const am = await seedRow('am', 'absent', 240);
    const pm = await seedRow('pm', 'present', 5);
    const rows = await list();
    expect(rows.map((r) => r.id)).toEqual([pm, am]);
    const found = rows.find((r) => r.studentId === h.ids.studentA);
    expect(found?.id).toBe(pm);
    expect(found?.status).toBe('present');
    expect(found?.run).toBe('pm');
  });

  it('old-app afternoon flow: present but not dropped in the AM, then a PM Present and Off the bus → 200, and .find shows the dropped-off PM row (red if getTodaysStudentAttendance loses desc(studentAttendance.createdAt))', async () => {
    await openTrip('am');
    expect((await driverA.post(LIST).send({ studentId: h.ids.studentA, status: 'present' })).status).toBe(200);
    // Make the morning row clearly older than the afternoon one.
    const earlier = new Date(Date.now() - 4 * 60 * 60_000);
    await h.db.update(studentAttendance).set({ createdAt: earlier, updatedAt: earlier });
    await openTrip('pm');
    expect((await driverA.post(LIST).send({ studentId: h.ids.studentA, status: 'present' })).status).toBe(200);
    expect((await driverA.post(DROP).send({ studentId: h.ids.studentA })).status).toBe(200);
    const rows = await list();
    expect(rows.map((r) => r.run)).toEqual(['pm', 'am']);
    const found = rows.find((r) => r.studentId === h.ids.studentA);
    expect(found?.run).toBe('pm');
    expect(found?.droppedOffAt).not.toBeNull();
    expect(rows[1].droppedOffAt).toBeNull();
  });

  it('X-1: another school\'s driver\'s rows never appear (red if getTodaysStudentAttendance drops eq(studentAttendance.driverId, driverId) or eq(studentAttendance.routeId, routeId))', async () => {
    const own = await seedRow('am', 'present', 30);
    // Company B's driver on company A's route (bad data): only the driver filter stops it.
    // Q409: both bad rows carry company A, so the route's row filter lets them through.
    await h.db.insert(studentAttendance).values({
      companyId: h.ids.companyA, studentId: h.ids.studentB, driverId: h.ids.driverB, routeId: h.ids.routeA,
      status: 'present', run: 'pm', attendanceDate: new Date(),
    });
    // driverA's id on company B's route (bad data): only the route filter stops it.
    await h.db.insert(studentAttendance).values({
      companyId: h.ids.companyA, studentId: h.ids.studentB, driverId: h.ids.driverA, routeId: h.ids.routeB,
      status: 'present', run: 'pm', attendanceDate: new Date(),
    });
    // Pre-check: own + 2 bad rows are there (beforeEach emptied the table).
    expect(await h.db.select().from(studentAttendance)).toHaveLength(3);
    const rows = await list();
    expect(rows.map((r) => r.id)).toEqual([own]);
  });
});
