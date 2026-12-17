// Q363: going off duty (PATCH /api/driver/duty-status, on → off) answers with
// a shiftSummary built from the same rows as the shift report: times,
// duration, schools visited, students present (picked up), absent and dropped
// off. Counts and times only. off → off is the unchanged no-op reply. A row of
// another company is never counted (X-1/X-2: the foreign row is seeded on
// driverA's own route and day, so only the company filter keeps it out).
// Real HTTP + real Postgres. 1 login.
// The client half (the Shift Complete box reads the reply, the cached-data
// summary is gone) is a source scan, since there's no React test harness.
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { inArray } from 'drizzle-orm';
import { users, studentAttendance } from '@shared/schema';
// Q361 addition (the school-visits filter).
import { schoolVisits } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const DUTY = '/api/driver/duty-status';

type ShiftSummaryReply = {
  shiftStartTime: string;
  shiftEndTime: string;
  durationMinutes: number;
  schoolsVisited: number;
  studentsPresent: number;
  studentsAbsent: number;
  studentsDroppedOff: number;
};

let driverA: Agent;
let offBody: { id: string; isOnDuty: boolean; dutyStartTime: string | null; shiftSummary?: ShiftSummaryReply };
let offAgainBody: Record<string, unknown>;

beforeAll(async () => {
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null }).where(inArray(users.id, [h.ids.driverA]));
  driverA = await h.loginAs('driverA');

  const on = await driverA.patch(DUTY).send({ isOnDuty: true });
  expect(on.status).toBe(200);

  // studentA (route A) is picked up, then dropped off, through the app.
  const mark = await driverA.post('/api/student-attendance').send({ studentId: h.ids.studentA, status: 'present' });
  expect(mark.status).toBe(200);
  const drop = await driverA.post('/api/driver/student-dropoff').send({ studentId: h.ids.studentA });
  expect(drop.status).toBe(200);

  // A row of company B on driverA's own route and day (bad data): never counted.
  const now = new Date();
  await h.db.insert(studentAttendance).values({
    companyId: h.ids.companyB, driverId: h.ids.driverA, routeId: h.ids.routeA, studentId: h.ids.studentB,
    status: 'present', droppedOffAt: now, attendanceDate: now,
  });

  const off = await driverA.patch(DUTY).send({ isOnDuty: false });
  expect(off.status).toBe(200);
  offBody = off.body;

  const offAgain = await driverA.patch(DUTY).send({ isOnDuty: false });
  expect(offAgain.status).toBe(200);
  offAgainBody = offAgain.body;
});

describe('Q363 the off-duty reply carries the real shift summary', () => {
  it('on → off: shiftSummary has both times, durationMinutes ≥ 0, 1 present, 1 dropped off, 0 absent (red if shiftSummary is dropped from the off-duty reply)', () => {
    expect(offBody.isOnDuty).toBe(false);
    const s = offBody.shiftSummary;
    expect(s).toBeDefined();
    if (!s) return;
    expect(Object.keys(s).sort()).toEqual(
      ['durationMinutes', 'schoolsVisited', 'shiftEndTime', 'shiftStartTime', 'studentsAbsent', 'studentsDroppedOff', 'studentsPresent'],
    );
    const start = new Date(s.shiftStartTime).getTime();
    const end = new Date(s.shiftEndTime).getTime();
    expect(Number.isNaN(start)).toBe(false);
    expect(Number.isNaN(end)).toBe(false);
    expect(end).toBeGreaterThanOrEqual(start);
    expect(s.durationMinutes).toBeGreaterThanOrEqual(0);
    expect(s.studentsDroppedOff).toBe(1);
    expect(s.studentsAbsent).toBe(0);
    expect(s.schoolsVisited).toBe(0);
  });

  it("another company's attendance row on the driver's route is never counted: studentsPresent 1, studentsDroppedOff 1 (red if the `!isOutsideCallerTenant(user, a.companyId)` attendance filter is removed)", () => {
    expect(offBody.shiftSummary?.studentsPresent).toBe(1);
    expect(offBody.shiftSummary?.studentsDroppedOff).toBe(1);
  });

  it('the reply never carries the full user row: only id, isOnDuty, dutyStartTime and shiftSummary', () => {
    expect(Object.keys(offBody).sort()).toEqual(['dutyStartTime', 'id', 'isOnDuty', 'shiftSummary']);
  });

  it('off → off: the no-op reply is unchanged, exactly { id, isOnDuty, dutyStartTime }, no shiftSummary', () => {
    expect(Object.keys(offAgainBody).sort()).toEqual(['dutyStartTime', 'id', 'isOnDuty', 'unchanged']);
    expect(offAgainBody.isOnDuty).toBe(false);
  });
});

// Q361 (READER M1 on Q363): a second shift by driverA with one company-A
// school visit and one company-B visit (bad data) on driverA's own day and
// route. Only the company-A visit counts.
describe('Q361 the school-visits filter in the off-duty summary', () => {
  let second: { shiftSummary?: ShiftSummaryReply };

  beforeAll(async () => {
    const on = await driverA.patch(DUTY).send({ isOnDuty: true });
    expect(on.status).toBe(200);
    const now = new Date();
    await h.db.insert(schoolVisits).values([
      { companyId: h.ids.companyA, driverId: h.ids.driverA, schoolId: h.ids.schoolA, routeId: h.ids.routeA, arrivedAt: now, visitDate: now },
      { companyId: h.ids.companyB, driverId: h.ids.driverA, schoolId: h.ids.schoolB, routeId: h.ids.routeA, arrivedAt: now, visitDate: now },
    ]);
    const off = await driverA.patch(DUTY).send({ isOnDuty: false });
    expect(off.status).toBe(200);
    second = off.body;
  });

  it("a company-B school visit on driverA's day is never counted: schoolsVisited 1 (red if the `!isOutsideCallerTenant(user, v.companyId)` visits filter is removed)", () => {
    expect(second.shiftSummary?.schoolsVisited).toBe(1);
  });
});

describe('Q363 the Shift Complete box reads the server reply (source scan)', () => {
  const SRC = readFileSync(new URL('../../client/src/pages/driver-dashboard.tsx', import.meta.url), 'utf8');

  it('the dialog is built from the duty-status reply (shiftSummaryFromReply(result, …)) and says "Totals not available" without one (red if the cached-data summary is put back)', () => {
    expect(SRC).toMatch(/setShiftSummary\(shiftSummaryFromReply\(result, /);
    expect(SRC).toContain('Totals not available');
    expect(SRC).toContain('.shiftSummary');
  });

  it('the old cached-data summary code is gone (no `(user as any)?.dutyStartTime`, no count from cached attendance)', () => {
    expect(SRC).not.toContain('(user as any)?.dutyStartTime');
    expect(SRC).not.toMatch(/studentsPresent: attendance\.filter/);
    expect(SRC).not.toMatch(/Capture shift summary data BEFORE going off-duty/);
  });
});
