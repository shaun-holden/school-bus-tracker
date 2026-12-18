// Q397a: morning and afternoon records. student_attendance, school_visits and
// route_stop_completions carry a run ('am' | 'pm'; NULL = am, D6); the
// server decides it (today's open trip's run, else the clock in the company
// zone, D2), and E1-E5 push once per (day, run) (D3). pushService is mocked
// (tests/integration/setup.ts). Real HTTP + real Postgres; company A is
// America/Chicago. An open trip is seeded wherever two taps must share a run,
// so no test depends on the real clock near noon. Each title names the clause
// whose deletion turns it red; company-B rows are seeded so they are reachable.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import {
  routeStopCompletions,
  schoolVisits,
  studentAttendance,
  systemNotifications,
  tripEvents,
  trips,
  users,
} from '@shared/schema';
import { pushService } from '../../server/pushService';
import { storage } from '../../server/storage';
import { runForTime, tripLocalDate } from '../../server/tripDay';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const TZ = 'America/Chicago';
const MARK = '/api/student-attendance';
const DROP = '/api/driver/student-dropoff';
const STOP = '/api/driver/mark-stop-completed';
const LEFT = '/api/driver/stop-departure';
const ARRIVE = '/api/driver-school-arrival';
const DEPART = '/api/driver-school-departure';

type Run = 'am' | 'pm';
const other = (r: Run): Run => (r === 'am' ? 'pm' : 'am');

let driverA: Agent;
let parentA: Agent;
let adminA: Agent;
let driverOnB: Agent;
let driverOnBId: string;

const send = () => vi.mocked(pushService.sendToUsers);
const pushesOfType = (type: string) =>
  send().mock.calls.filter((c) => (c[1] as { data?: { type?: string } }).data?.type === type).length;

async function clearTrips(): Promise<void> {
  await h.db.delete(tripEvents);
  await h.db.delete(trips);
}

// driverA's open trip of today in this run (the run every tap below uses).
async function openTrip(run: Run, companyId: string = h.ids.companyA, driverId: string = h.ids.driverA): Promise<void> {
  await clearTrips();
  await h.db.insert(trips).values({
    companyId,
    driverId,
    routeId: h.ids.routeA,
    run,
    localDate: tripLocalDate(TZ),
    startedAt: new Date(Date.now() - 60_000),
  });
}

const attendanceRows = () =>
  h.db.select().from(studentAttendance).where(eq(studentAttendance.studentId, h.ids.studentA));

beforeAll(async () => {
  // A company-A driver wrongly assigned to company B's route (bad data):
  // only the route tenant check can stop it.
  driverOnBId = await insertUser(
    { email: 'q397a-driver-on-b@sbt.test', firstName: 'A-DriverOnB', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA, assignedRouteId: h.ids.routeB },
    { password: true },
  );
  // 4 logins (MAX_LOGINS_PER_FILE is 8).
  const agent = h.anon();
  expect((await h.loginAttempt('q397a-driver-on-b@sbt.test', SEED_PASSWORD, agent)).status).toBe(200);
  driverOnB = agent;
  driverA = await h.loginAs('driverA');
  parentA = await h.loginAs('parentA');
  adminA = await h.loginAs('adminA');
  // Q114: shift writes require isOnDuty.
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date() }).where(inArray(users.role, ['driver', 'driver_admin']));
});

beforeEach(async () => {
  for (const t of [studentAttendance, schoolVisits, routeStopCompletions, systemNotifications]) await h.db.delete(t);
  await clearTrips();
  send().mockClear();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await clearTrips();
});

describe('Q397a E1-E5 once per (day, run)', () => {
  it('E4: AM present then PM present → 2 rows (am, pm) and a "boarded" push per run; a second tap in the same run pushes nothing (red if markStudentAttendance stops matching the run)', async () => {
    await openTrip('am');
    expect((await driverA.post(MARK).send({ studentId: h.ids.studentA, status: 'present' })).status).toBe(200);
    expect((await driverA.post(MARK).send({ studentId: h.ids.studentA, status: 'present' })).status).toBe(200);
    expect(pushesOfType('boarded')).toBe(1);
    await openTrip('pm');
    const pm = await driverA.post(MARK).send({ studentId: h.ids.studentA, status: 'present' });
    expect(pm.status).toBe(200);
    expect(pm.body.run).toBe('pm');
    expect((await driverA.post(MARK).send({ studentId: h.ids.studentA, status: 'present' })).status).toBe(200);
    expect(pushesOfType('boarded')).toBe(2);
    expect((await attendanceRows()).map((r) => r.run).sort()).toEqual(['am', 'pm']);
  });

  it('E5: a drop-off per run; a PM drop-off before the PM present is 409; a second drop-off in the run pushes nothing (red if markStudentDroppedOff stops matching the run)', async () => {
    await openTrip('am');
    await driverA.post(MARK).send({ studentId: h.ids.studentA, status: 'present' });
    expect((await driverA.post(DROP).send({ studentId: h.ids.studentA })).status).toBe(200);
    expect((await driverA.post(DROP).send({ studentId: h.ids.studentA })).status).toBe(200);
    expect(pushesOfType('dropped_off')).toBe(1);
    await openTrip('pm');
    expect((await driverA.post(DROP).send({ studentId: h.ids.studentA })).status).toBe(409);
    await driverA.post(MARK).send({ studentId: h.ids.studentA, status: 'present' });
    expect((await driverA.post(DROP).send({ studentId: h.ids.studentA })).status).toBe(200);
    expect((await driverA.post(DROP).send({ studentId: h.ids.studentA })).status).toBe(200);
    expect(pushesOfType('dropped_off')).toBe(2);
    const rows = await attendanceRows();
    expect(rows.every((r) => r.droppedOffAt !== null)).toBe(true);
  });

  it('E2: a school arrival per run → 2 visits and a push per run; a second arrival in the run pushes nothing (red if recordSchoolArrival stops matching the run)', async () => {
    await openTrip('am');
    expect((await driverA.post(ARRIVE).send({ schoolId: h.ids.schoolA })).status).toBe(200);
    const am = pushesOfType('school_arrival');
    expect(am).toBeGreaterThan(0);
    expect((await driverA.post(ARRIVE).send({ schoolId: h.ids.schoolA })).status).toBe(200);
    expect(pushesOfType('school_arrival')).toBe(am);
    await openTrip('pm');
    expect((await driverA.post(ARRIVE).send({ schoolId: h.ids.schoolA })).status).toBe(200);
    expect(pushesOfType('school_arrival')).toBe(2 * am);
    expect((await driverA.post(ARRIVE).send({ schoolId: h.ids.schoolA })).status).toBe(200);
    expect(pushesOfType('school_arrival')).toBe(2 * am);
    expect((await h.db.select().from(schoolVisits)).map((v) => v.run).sort()).toEqual(['am', 'pm']);
  });

  it('E3: the PM arrival is a new visit, so its departure pushes again; a second departure of a visit pushes nothing', async () => {
    await openTrip('am');
    const amVisit = (await driverA.post(ARRIVE).send({ schoolId: h.ids.schoolA })).body.id as string;
    expect((await driverA.post(DEPART).send({ visitId: amVisit })).status).toBe(200);
    const am = pushesOfType('school_departure');
    expect(am).toBeGreaterThan(0);
    await openTrip('pm');
    const pmVisit = (await driverA.post(ARRIVE).send({ schoolId: h.ids.schoolA })).body.id as string;
    expect(pmVisit).not.toBe(amVisit);
    expect((await driverA.post(DEPART).send({ visitId: pmVisit })).status).toBe(200);
    expect((await driverA.post(DEPART).send({ visitId: pmVisit })).status).toBe(200);
    expect(pushesOfType('school_departure')).toBe(2 * am);
  });

  it('E1: a stop arrival per run pushes; a second arrival in the run pushes nothing (red if markStopCompleted stops matching the run)', async () => {
    const tap = () => driverA.post(STOP).send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1, stopSequence: 1 });
    await openTrip('am');
    expect((await tap()).status).toBe(200);
    const am = pushesOfType('stop_arrival');
    expect(am).toBeGreaterThan(0);
    expect((await tap()).status).toBe(200);
    expect(pushesOfType('stop_arrival')).toBe(am);
    await openTrip('pm');
    expect((await tap()).status).toBe(200);
    expect(pushesOfType('stop_arrival')).toBe(2 * am);
    expect((await tap()).status).toBe(200);
    expect(pushesOfType('stop_arrival')).toBe(2 * am);
    const runs = (await h.db.select().from(routeStopCompletions)).map((c) => c.run);
    expect(runs.filter((r) => r === 'am')).toHaveLength(2);
    expect(runs.filter((r) => r === 'pm')).toHaveLength(2);
  });
});

describe('Q397a legacy rows and the run source', () => {
  it('a legacy NULL-run row today plus an AM tap → one row, updated; then a PM tap → a new row (red if runMatches drops isNull)', async () => {
    const [legacy] = await h.db.insert(studentAttendance).values({
      companyId: h.ids.companyA, studentId: h.ids.studentA, driverId: h.ids.driverA, routeId: h.ids.routeA, status: 'absent', attendanceDate: new Date(),
    }).returning({ id: studentAttendance.id });
    await openTrip('am');
    const am = await driverA.post(MARK).send({ studentId: h.ids.studentA, status: 'present' });
    expect(am.status).toBe(200);
    expect(am.body.id).toBe(legacy.id);
    expect(await attendanceRows()).toHaveLength(1);
    await openTrip('pm');
    const pm = await driverA.post(MARK).send({ studentId: h.ids.studentA, status: 'present' });
    expect(pm.body.id).not.toBe(legacy.id);
    expect(pm.body.run).toBe('pm');
    expect(await attendanceRows()).toHaveLength(2);
  });

  it('no open trip → the clock run in the company zone, and the action answers 200 with no fallback log (Q399a1: red if { trip: null } is logged)', async () => {
    const warn = vi.spyOn(console, 'warn');
    const res = await driverA.post(MARK).send({ studentId: h.ids.studentA, status: 'present' });
    expect(res.status).toBe(200);
    expect(warn.mock.calls.filter((c) => c[0] === 'Trip run fallback')).toHaveLength(0);
    // The clock can only move forward: am → am/pm, pm → pm.
    const before = runForTime(TZ);
    expect(res.body.run === before || (before === 'am' && res.body.run === 'pm')).toBe(true);
  });

  it('a failed trip read (null) → the clock run, and the action still answers 200 (red if currentRun fails the action)', async () => {
    vi.spyOn(storage, 'readOpenTripForDriver').mockResolvedValue(null);
    const warn = vi.spyOn(console, 'warn');
    const res = await driverA.post(MARK).send({ studentId: h.ids.studentA, status: 'present' });
    expect(res.status).toBe(200);
    expect(['am', 'pm']).toContain(res.body.run);
    // Q399a1: one fallback line, a code and no ids.
    expect(warn.mock.calls.filter((c) => c[0] === 'Trip run fallback')).toEqual([['Trip run fallback', { code: 'read_failed' }]]);
  });

  it('a trip read that throws → the clock run, and the action still answers 200', async () => {
    vi.spyOn(storage, 'readOpenTripForDriver').mockRejectedValue(new Error('q397a made-up failure'));
    const warn = vi.spyOn(console, 'warn');
    const res = await driverA.post(STOP).send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1, stopSequence: 1 });
    expect(res.status).toBe(200);
    expect(warn.mock.calls.filter((c) => c[0] === 'Trip run fallback')).toEqual([['Trip run fallback', { code: 'Error' }]]);
  });

  it('a PM stop departure with only an AM arrival → 409 NOT_ARRIVED; the AM departure works (red if markStopDeparted stops matching the run)', async () => {
    await openTrip('am');
    expect((await driverA.post(STOP).send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1, stopSequence: 1 })).status).toBe(200);
    await openTrip('pm');
    const pm = await driverA.post(LEFT).send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1 });
    expect(pm.status).toBe(409);
    expect(pm.body.code).toBe('NOT_ARRIVED');
    await openTrip('am');
    const am = await driverA.post(LEFT).send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1 });
    expect(am.status).toBe(200);
    expect(am.body.result).toBe('departed');
  });

  it('trips/current gives currentRun: the open trip\'s run, else the clock run', async () => {
    await openTrip('pm');
    const withTrip = await driverA.get('/api/driver/trips/current');
    expect(withTrip.status).toBe(200);
    expect(withTrip.body.currentRun).toBe('pm');
    await clearTrips();
    const before = runForTime(TZ);
    const noTrip = await driverA.get('/api/driver/trips/current');
    expect(noTrip.body.trip).toBeNull();
    expect(noTrip.body.currentRun === before || (before === 'am' && noTrip.body.currentRun === 'pm')).toBe(true);
  });
});

describe('Q397a parent reads', () => {
  it('children-attendance rows carry run, newest first (the PM row before the AM row)', async () => {
    await openTrip('am');
    await driverA.post(MARK).send({ studentId: h.ids.studentA, status: 'present' });
    await openTrip('pm');
    await driverA.post(MARK).send({ studentId: h.ids.studentA, status: 'absent' });
    const res = await parentA.get('/api/parent/children-attendance');
    expect(res.status).toBe(200);
    const mine = (res.body as { studentId: string; run: Run | null; status: string }[]).filter((r) => r.studentId === h.ids.studentA);
    expect(mine.map((r) => [r.run, r.status])).toEqual([['pm', 'absent'], ['am', 'present']]);
  });

  it('stop-progress counts only the run under way now (red if the run filter is removed)', async () => {
    // Q399a1: the open AM trip on routeA sets the run, whatever the clock.
    await openTrip('am');
    const at = new Date();
    await h.db.insert(routeStopCompletions).values({
      companyId: h.ids.companyA, routeStopId: h.ids.stopA1, routeId: h.ids.routeA, driverId: h.ids.driverA, busId: h.ids.busA,
      stopSequence: 1, completionDate: at, arrivedAt: at, run: 'pm',
    });
    const off = await parentA.get(`/api/parent/stop-progress/${h.ids.studentA}`);
    expect(off.status).toBe(200);
    expect(off.body.hasArrived).toBe(false);
    expect(off.body.completedStopsCount).toBe(0);
    await h.db.insert(routeStopCompletions).values({
      companyId: h.ids.companyA, routeStopId: h.ids.stopA1, routeId: h.ids.routeA, driverId: h.ids.driverA, busId: h.ids.busA,
      stopSequence: 1, completionDate: at, arrivedAt: at, run: 'am',
    });
    const on = await parentA.get(`/api/parent/stop-progress/${h.ids.studentA}`);
    expect(on.body.hasArrived).toBe(true);
    expect(on.body.completedStopsCount).toBe(1);
  });
});

describe('Q397a X-1 tenant checks on the changed paths', () => {
  it('POST student-attendance in the PM run: a company-A driver on company B\'s route → 404, no row (red if isOutsideCallerTenant(user, shiftRoute.companyId) is deleted from shiftRouteIfInTenant, used by the student-attendance route check)', async () => {
    // Q399a1: the driver's own open PM trip makes this the PM run.
    await openTrip('pm', h.ids.companyA, driverOnBId);
    const res = await driverOnB.post(MARK).send({ studentId: h.ids.studentB, status: 'present' });
    expect(res.status).toBe(404);
    expect(await h.db.select().from(studentAttendance).where(eq(studentAttendance.studentId, h.ids.studentB))).toHaveLength(0);
  });

  it('trips/current: an open trip of driverA in company B never sets currentRun (red if todaysOpenTrip stops comparing trip.companyId)', async () => {
    const clock = runForTime(TZ);
    await openTrip(other(clock), h.ids.companyB);
    const res = await driverA.get('/api/driver/trips/current');
    expect(res.status).toBe(200);
    expect(res.body.trip).toBeNull();
    if (runForTime(TZ) === clock) expect(res.body.currentRun).toBe(clock);
  });

  it('the admin view never shows company B\'s PM row (red if getAllAttendanceData drops its companyId filter)', async () => {
    const [b] = await h.db.insert(studentAttendance).values({
      companyId: h.ids.companyB, studentId: h.ids.studentB, driverId: h.ids.driverB, routeId: h.ids.routeB, status: 'present', attendanceDate: new Date(), run: 'pm',
    }).returning({ id: studentAttendance.id });
    const res = await adminA.get(MARK);
    expect(res.status).toBe(200);
    expect((res.body as { id: string }[]).map((r) => r.id)).not.toContain(b.id);
  });

  it('GET completed-stops of company B\'s route by adminA → 404 (red if the route tenant check is deleted)', async () => {
    const res = await adminA.get(`/api/routes/${h.ids.routeB}/completed-stops`);
    expect(res.status).toBe(404);
  });

  it('parent stop-progress for a child not linked to the parent → 404 (red if getParentChildren is bypassed)', async () => {
    const res = await parentA.get(`/api/parent/stop-progress/${h.ids.studentB}`);
    expect(res.status).toBe(404);
  });

  it('parent children-attendance never holds company B\'s PM row (red if the links-only child list is widened)', async () => {
    const [b] = await h.db.insert(studentAttendance).values({
      companyId: h.ids.companyB, studentId: h.ids.studentB, driverId: h.ids.driverB, routeId: h.ids.routeB, status: 'present', attendanceDate: new Date(), run: 'pm',
    }).returning({ id: studentAttendance.id });
    const res = await parentA.get('/api/parent/children-attendance');
    expect(res.status).toBe(200);
    expect((res.body as { id: string }[]).map((r) => r.id)).not.toContain(b.id);
  });
});
