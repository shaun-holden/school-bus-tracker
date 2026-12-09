// Q280: parent check-in, attendance and bus replies are built from explicit
// lists (server/parentCheckInView.ts), never raw rows. A check-in row holds
// parentId (the parent who turned check-in on: here a co-guardian,
// parentNull, who is also linked to studentA), driverId (the driver who
// confirmed boarding) and deviceId; an attendance row holds driverId.
// Setup: today's check-in for studentA enabled by the co-guardian and boarded
// by driverA; today's driver-marked attendance for studentA by driverA; a
// second child linked only to parentA, for enabledByMe = true.
// 2 logins (MAX_LOGINS_PER_FILE is 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { students, parentChildLinks, studentCheckIns, studentAttendance } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { PARENT_ATTENDANCE_KEYS, PARENT_BUS_KEYS, PARENT_CHECK_IN_KEYS } from '../../server/parentCheckInView';

const h = useIntegrationHarness();
const DEVICE = 'q280-co-guardian-device';
const CHECK_IN_KEYS = [...PARENT_CHECK_IN_KEYS, 'enabledByMe'].sort();
const RAW_KEYS = ['parentId', 'driverId', 'deviceId', 'companyId', 'createdAt'];

let parentA: Agent;
let adminA: Agent;
let coGuardianId: string;
let driverId: string;
let ownChildId: string;

// No raw key, and none of the other users' ids (nor the device) in the text.
function expectNoOtherIds(text: string) {
  expect(text).not.toContain(coGuardianId);
  expect(text).not.toContain(driverId);
  expect(text).not.toContain(DEVICE);
}
function expectCheckInView(row: Record<string, unknown>) {
  expect(Object.keys(row).sort()).toEqual(CHECK_IN_KEYS);
  for (const k of RAW_KEYS) expect(row, k).not.toHaveProperty(k);
}

beforeAll(async () => {
  coGuardianId = h.ids.parentNull;
  driverId = h.ids.driverA;
  await h.db.insert(studentCheckIns).values({
    companyId: h.ids.companyA,
    studentId: h.ids.studentA,
    parentId: coGuardianId,
    driverId,
    routeId: h.ids.routeA,
    busId: h.ids.busA,
    deviceId: DEVICE,
    status: 'boarded',
    // The app's own writes pass new Date() (drizzle writes UTC wall time); the
    // column default is the DB session's local time, which falls on another
    // tenant day late in the evening (Q295 run, 03:00 EST).
    checkInDate: new Date(),
    boardedAt: new Date(),
  });
  await h.db.insert(studentAttendance).values({
    companyId: h.ids.companyA,
    studentId: h.ids.studentA,
    driverId,
    routeId: h.ids.routeA,
    status: 'present',
    attendanceDate: new Date(),
    notes: 'q280 driver note',
  });
  const [own] = await h.db
    .insert(students)
    .values({ companyId: h.ids.companyA, firstName: 'Own', lastName: 'Q280', grade: '2', parentId: h.ids.parentA, schoolId: h.ids.schoolA, routeId: h.ids.routeA, stopId: h.ids.stopA1 })
    .returning({ id: students.id });
  ownChildId = own.id;
  await h.db.insert(parentChildLinks).values({ parentId: h.ids.parentA, studentId: ownChildId });
  parentA = await h.loginAs('parentA');
  adminA = await h.loginAs('adminA');
});

describe('Q280 parent check-in, attendance and bus replies use allow-lists', () => {
  it('1. GET /api/check-in/status: `allCheckIns.map(c => parentCheckInView(c, userId))` → no parentId/driverId/deviceId, neither the co-guardian\'s nor the driver\'s id; enabledByMe false (red if the raw rows come back)', async () => {
    const res = await parentA.get('/api/check-in/status');
    expect(res.status, res.text).toBe(200);
    const row = (res.body as Array<Record<string, unknown>>).find((c) => c.studentId === h.ids.studentA);
    expect(row).toBeDefined();
    expectCheckInView(row as Record<string, unknown>);
    expect(row).toMatchObject({ studentId: h.ids.studentA, status: 'boarded', routeId: h.ids.routeA, busId: h.ids.busA, enabledByMe: false });
    expectNoOtherIds(res.text);
  });

  it('2a. POST /api/check-in/enable on the co-guardian\'s boarded row: `res.json(parentCheckInView(checkIn, userId))` → the same keys only, enabledByMe false', async () => {
    const res = await parentA.post('/api/check-in/enable').send({ studentId: h.ids.studentA, deviceId: 'q280-parent-a-device' });
    expect(res.status, res.text).toBe(200);
    expectCheckInView(res.body);
    expect(res.body).toMatchObject({ studentId: h.ids.studentA, status: 'boarded', enabledByMe: false });
    expectNoOtherIds(res.text);
  });

  it('2b. POST /api/parent/set-check-in riding: `checkIn: parentCheckInView(checkIn, userId)` → the same keys only, enabledByMe false', async () => {
    const res = await parentA.post('/api/parent/set-check-in').send({ studentId: h.ids.studentA, status: 'riding' });
    expect(res.status, res.text).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['checkIn', 'message', 'success']);
    expectCheckInView(res.body.checkIn);
    expect(res.body.checkIn).toMatchObject({ studentId: h.ids.studentA, status: 'boarded', enabledByMe: false });
    expectNoOtherIds(res.text);
  });

  it('2c. POST /api/check-in/enable on the caller\'s own child → a new waiting row, enabledByMe true, no deviceId echoed', async () => {
    const res = await parentA.post('/api/check-in/enable').send({ studentId: ownChildId, deviceId: 'q280-own-device' });
    expect(res.status, res.text).toBe(200);
    expectCheckInView(res.body);
    expect(res.body).toMatchObject({ studentId: ownChildId, status: 'waiting', enabledByMe: true });
    expect(res.text).not.toContain('q280-own-device');
    expect(res.text).not.toContain(h.ids.parentA);
  });

  it('3. GET /api/parent/children-attendance: `attendance.map(parentAttendanceView)` → only the listed keys, no driver id or notes in the reply', async () => {
    const res = await parentA.get('/api/parent/children-attendance');
    expect(res.status, res.text).toBe(200);
    const rows = res.body as Array<Record<string, unknown>>;
    const row = rows.find((a) => a.studentId === h.ids.studentA);
    expect(row).toMatchObject({ studentId: h.ids.studentA, status: 'present', routeId: h.ids.routeA });
    for (const r of rows) expect(Object.keys(r).sort()).toEqual([...PARENT_ATTENDANCE_KEYS].sort());
    expect(res.text).not.toContain(driverId);
    expect(res.text).not.toContain('q280 driver note');
  });

  it('4. GET /api/students as a parent: `bus: parentBusView(bus)` → the nested bus holds no driverId; as an admin the rows are unchanged (full rows, no nested bus)', async () => {
    const res = await parentA.get('/api/students');
    expect(res.status, res.text).toBe(200);
    const kid = (res.body as Array<Record<string, unknown>>).find((s) => s.id === h.ids.studentA);
    expect(kid?.bus).toBeTruthy();
    const bus = kid?.bus as Record<string, unknown>;
    expect(Object.keys(bus).sort()).toEqual([...PARENT_BUS_KEYS].sort());
    expect(bus).not.toHaveProperty('driverId');
    expect(bus.id).toBe(h.ids.busA);
    expect(res.text).not.toContain(driverId);

    const admin = await adminA.get('/api/students');
    expect(admin.status, admin.text).toBe(200);
    const row = (admin.body as Array<Record<string, unknown>>).find((s) => s.id === h.ids.studentA);
    expect(row).toHaveProperty('parentId');
    expect(row).toHaveProperty('createdAt');
    expect(row).not.toHaveProperty('bus');
  });
});
