// Q558: one whole school day over HTTP, for two schools side by side. Company
// A runs its day step by step through the app's own requests (the database is
// used only to set the starting state, to check, and, in step 6, to move the
// stored times back one day). Company B (its office, driver and parent) is
// idle: after EVERY step its views are exactly what they were before A's day
// began, hold nothing of A's, and no notice row or push reaches a B person.
//
// The steps run in order (one `it` per step; each needs the one before):
//  1. Morning: the office gives the driver the route and the bus, the driver
//     checks in and starts the AM trip, the bus sends its place, stop 1 (child
//     1 present) and stop 2 (child 2 absent, reported by the parent the evening
//     before), each arrived and departed, then the school.
//  2. What the parent sees after each step: the bus, the stop progress, the
//     attendance and the notices, each exactly once, first names only.
//  3. During the day: the parent and the driver message each other; the office
//     sends a notice to the route's parents.
//  4. Afternoon: the PM trip, boarding, off the bus, the child check, homebase,
//     off duty; the trip and the shift summary have the right totals.
//  5. After the shift: the driver can't mark anything, the parent sees no
//     moving bus, the office's trip report has both runs with the right times.
//  6. The next morning (stored times moved back one day, the school in New York
//     time): nothing of yesterday counts as today.
// The bad-signal day (step 7) is in q558-school-day-2.test.ts.
// pushService is mocked (setup.ts): pushes are read from sendToUsers calls.
// Real HTTP + real Postgres. Logins: 6 (cap 8). The file's rows go with the
// per-file reset; the few seeded rows changed here are put back in afterAll.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  attendance, busJourneys, buses, companies, directMessages, driverShiftReports, parentChildLinks, parentNotifications,
  routes, routeStopCompletions, schoolVisits, studentAttendance, students, systemNotifications, tripEvents, trips, users,
} from '@shared/schema';
import { pushService } from '../../server/pushService';
import { tripLocalDate } from '../../server/tripDay';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const NY = 'America/New_York';
const B_TZ = 'America/Chicago';
const DAY_MS = 24 * 3_600_000;

let adminA: Agent;
let driverA: Agent;
let parentA: Agent;
let adminB: Agent;
let driverB: Agent;
let parentB: Agent;
let kid2 = ''; // company A's second child (same parent), at stop 2
let amTripId = '';
let pmTripId = '';
let tzBefore: string | null = null;
let bBaseline: unknown[] = [];
let bUserIds: string[] = [];
const bNoticeRowsBefore = { system: 0, parent: 0 };

const todayA = () => tripLocalDate(NY);
const todayB = () => tripLocalDate(B_TZ);
const pushCalls = () => vi.mocked(pushService.sendToUsers).mock.calls as unknown as [string[], { title?: string; body?: string; data?: { type?: string } }][];
const pushesOfType = (type: string) => pushCalls().filter((c) => c[1]?.data?.type === type);

type Notice = { title: string; message: string; source: string };
async function parentNotices(): Promise<Notice[]> {
  const res = await parentA.get('/api/parent-notifications');
  expect(res.status).toBe(200);
  return res.body as Notice[];
}
const titled = (list: Notice[], title: string) => list.filter((n) => n.title === title);

/** Notices and pushes name children by first name only (never the last name "Seed"). */
async function firstNamesOnly() {
  for (const n of await parentNotices()) expect(`${n.title} ${n.message}`).not.toContain('Seed');
  for (const [, p] of pushCalls()) expect(`${p.title ?? ''} ${p.body ?? ''}`).not.toContain('Seed');
}

async function parentBusFor(studentId: string) {
  const res = await parentA.get('/api/parent/children-buses');
  expect(res.status).toBe(200);
  const row = (res.body as { student: { id: string }; bus: { id: string; status: string; speed: unknown; driverFirstName: string | null } | null }[])
    .find((c) => c.student.id === studentId);
  expect(row).toBeDefined();
  return row!.bus;
}

async function stopProgress(studentId: string) {
  const res = await parentA.get(`/api/parent/stop-progress/${studentId}`);
  expect(res.status).toBe(200);
  return res.body as { completedStopsCount: number; hasArrived: boolean; stopsAway: number };
}

async function parentAttendance() {
  const res = await parentA.get('/api/parent/children-attendance');
  expect(res.status).toBe(200);
  return res.body as { studentId: string; status: string; run: string; droppedOffAt: string | null }[];
}

/** Everything company B's three people see. */
async function bView(): Promise<unknown[]> {
  const reads = await Promise.all([
    parentB.get('/api/parent/children-buses'),
    parentB.get('/api/parent-notifications'),
    parentB.get('/api/parent-notifications/unread-count'),
    parentB.get('/api/parent/children-attendance'),
    parentB.get('/api/messages/unread-count'),
    parentB.get('/api/messages/conversations'),
    driverB.get('/api/system-notifications'),
    driverB.get('/api/system-notifications/unread-count'),
    driverB.get('/api/messages/conversations'),
    adminB.get(`/api/reports/trips?date=${todayB()}`),
    adminB.get(`/api/attendance?date=${todayB()}`),
    adminB.get('/api/system-notifications/unread-count'),
    adminB.get('/api/buses'),
  ]);
  for (const r of reads) expect(r.status, r.text.slice(0, 120)).toBe(200);
  return reads.map((r) => r.body);
}

/** After every step: B sees what it saw before A's day, nothing of A's, and no notice or push went to a B person. */
async function expectBUntouched(step: string) {
  const now = await bView();
  expect(now, `B's views changed after: ${step}`).toEqual(bBaseline);
  const text = JSON.stringify(now);
  for (const s of [h.ids.companyA, h.ids.routeA, h.ids.busA, h.ids.studentA, kid2, 'A-Student', 'A-Kid2', 'A-Route', 'A-100', 'A-Driver', 'A-School']) {
    expect(text, `B sees ${s} after: ${step}`).not.toContain(s);
  }
  const [sys] = await h.db.select({ n: sql<number>`count(*)::int` }).from(systemNotifications).where(inArray(systemNotifications.recipientId, bUserIds));
  expect(sys.n, `a notice reached a B person after: ${step}`).toBe(bNoticeRowsBefore.system);
  const [par] = await h.db.select({ n: sql<number>`count(*)::int` }).from(parentNotifications).where(eq(parentNotifications.companyId, h.ids.companyB));
  expect(par.n).toBe(bNoticeRowsBefore.parent);
  for (const [ids] of pushCalls()) for (const id of bUserIds) expect(ids, `a push reached a B person after: ${step}`).not.toContain(id);
}

beforeAll(async () => {
  // 6 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  driverA = await h.loginAs('driverA');
  parentA = await h.loginAs('parentA');
  adminB = await h.loginAs('adminB');
  driverB = await h.loginAs('driverB');
  parentB = await h.loginAs('parentB');
  bUserIds = [h.ids.adminB, h.ids.driverB, h.ids.parentB, h.ids.driverB2];

  // The school runs on New York time, set by its office.
  const [co] = await h.db.select({ tz: companies.timezone }).from(companies).where(eq(companies.id, h.ids.companyA));
  tzBefore = co.tz;
  expect((await adminA.patch('/api/my-company').send({ timezone: NY })).status).toBe(200);

  // Starting state: the driver has no route and no bus yet (the office gives them in step 1).
  await h.db.update(routes).set({ driverId: null }).where(eq(routes.id, h.ids.routeA));
  await h.db.update(buses).set({ driverId: null, currentRouteId: null }).where(eq(buses.id, h.ids.busA));
  await h.db.update(users).set({ assignedRouteId: null, isOnDuty: false, dutyStartTime: null }).where(eq(users.id, h.ids.driverA));

  // A second child for parentA at stop 2, made and linked through the app.
  const made = await adminA.post('/api/students').send({
    firstName: 'A-Kid2', lastName: 'Seed', grade: '2', schoolId: h.ids.schoolA, routeId: h.ids.routeA, stopId: h.ids.stopA2,
  });
  expect(made.status, made.text.slice(0, 160)).toBe(201);
  kid2 = made.body.id;
  const code = await adminA.post('/api/link-codes').send({ studentId: kid2 });
  expect(code.status, code.text.slice(0, 160)).toBe(200);
  const linked = await parentA.post('/api/link-child').send({ code: code.body.code });
  expect(linked.status, linked.text.slice(0, 160)).toBe(200);

  // Bad data on purpose: company B's parent is also linked to company A's
  // child. Only the school check in the notice recipients keeps A's notices
  // and pushes away from them (X-2: the foreign row is reachable).
  await h.db.insert(parentChildLinks).values({ parentId: h.ids.parentB, studentId: h.ids.studentA });

  const [sys] = await h.db.select({ n: sql<number>`count(*)::int` }).from(systemNotifications).where(inArray(systemNotifications.recipientId, bUserIds));
  bNoticeRowsBefore.system = sys.n;
  const [par] = await h.db.select({ n: sql<number>`count(*)::int` }).from(parentNotifications).where(eq(parentNotifications.companyId, h.ids.companyB));
  bNoticeRowsBefore.parent = par.n;
  vi.mocked(pushService.sendToUsers).mockClear();
  bBaseline = await bView();
});

afterAll(async () => {
  await h.db.delete(parentChildLinks).where(and(eq(parentChildLinks.parentId, h.ids.parentB), eq(parentChildLinks.studentId, h.ids.studentA)));
  await h.db.update(companies).set({ timezone: tzBefore }).where(eq(companies.id, h.ids.companyA));
});

describe('Q558 one school day, company A, with company B beside it', () => {
  it('0. the evening before: the parent reports child 2 absent for today; the office sees it, B sees nothing', async () => {
    const res = await parentA.post(`/api/students/${kid2}/absence`).send({ date: todayA(), notes: 'Q558 sick' });
    expect(res.status, res.text.slice(0, 160)).toBe(200);
    const office = await adminA.get(`/api/attendance?date=${todayA()}`);
    expect(office.status).toBe(200);
    expect((office.body as { studentId: string; isAbsent: boolean }[]).filter((a) => a.studentId === kid2 && a.isAbsent)).toHaveLength(1);
    await expectBUntouched('the absence report');
  });

  it('1a. the office gives the driver the route and the bus; the driver checks in and starts the AM trip', async () => {
    expect((await adminA.patch(`/api/routes/${h.ids.routeA}`).send({ driverId: h.ids.driverA })).status).toBe(200);
    expect((await adminA.patch(`/api/buses/${h.ids.busA}`).send({ driverId: h.ids.driverA })).status).toBe(200);
    const checkIn = await driverA.post('/api/driver-check-in').send({
      driverId: h.ids.driverA, routeId: h.ids.routeA, busId: h.ids.busA, fuelLevel: 'Full', interiorClean: true, exteriorClean: true,
    });
    expect(checkIn.status, checkIn.text.slice(0, 160)).toBe(200);
    expect(checkIn.body).toMatchObject({ isOnDuty: true, assignedRouteId: h.ids.routeA });
    const start = await driverA.post('/api/driver/trips/start').send({ routeId: h.ids.routeA, run: 'am' });
    expect(start.status, start.text.slice(0, 160)).toBe(201);
    amTripId = start.body.trip.id;
    expect(start.body.trip).toMatchObject({ run: 'am', localDate: todayA(), status: 'open' });
    // The parent sees the bus and its driver's first name; no stop done yet.
    const bus = await parentBusFor(h.ids.studentA);
    expect(bus).toMatchObject({ id: h.ids.busA, driverFirstName: 'A-Driver' });
    expect(await stopProgress(h.ids.studentA)).toMatchObject({ completedStopsCount: 0, hasArrived: false });
    expect(await parentNotices().then((l) => l.filter((n) => n.source === 'system'))).toHaveLength(0);
    await expectBUntouched('check-in and the AM trip start');
  });

  it('1b. the bus sends its place: the parent sees it moving', async () => {
    const res = await driverA.post('/api/driver/update-location').send({ latitude: 40.7128, longitude: -74.006, speed: 18 });
    expect(res.status, res.text.slice(0, 160)).toBe(200);
    const bus = await parentBusFor(h.ids.studentA);
    expect(bus).toMatchObject({ id: h.ids.busA, status: 'on_route' });
    await expectBUntouched('the bus location');
  });

  it('1c. stop 1: arrived, child 1 present, departed; the parent gets one stop notice and one "on the bus" notice for child 1', async () => {
    const arrive = await driverA.post('/api/driver/mark-stop-completed').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1, stopSequence: 1 });
    expect(arrive.status, arrive.text.slice(0, 160)).toBe(200);
    expect(await stopProgress(h.ids.studentA)).toMatchObject({ completedStopsCount: 1, hasArrived: true, stopsAway: 0 });
    expect(await stopProgress(kid2)).toMatchObject({ completedStopsCount: 1, hasArrived: false, stopsAway: 0 });

    const mark = await driverA.post('/api/student-attendance').send({ studentId: h.ids.studentA, status: 'present' });
    expect(mark.status, mark.text.slice(0, 160)).toBe(200);
    expect((await driverA.post('/api/driver/stop-departure').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1 })).body).toMatchObject({ result: 'departed' });

    const list = await parentNotices();
    expect(titled(list, 'Bus Arrived at Stop').map((n) => n.message)).toEqual(['The bus has arrived at A-Stop-1 for A-Student']);
    expect(titled(list, 'On the Bus').map((n) => n.message)).toEqual(['A-Student is on the bus']);
    expect(pushesOfType('stop_arrival')).toHaveLength(1);
    expect(pushesOfType('stop_arrival')[0][0]).toEqual([h.ids.parentA]);
    expect(pushesOfType('boarded')).toHaveLength(1);
    expect((await parentAttendance()).map((a) => [a.studentId, a.status, a.run])).toEqual([[h.ids.studentA, 'present', 'am']]);
    await firstNamesOnly();
    await expectBUntouched('stop 1');
  });

  it('1d. stop 2: arrived, child 2 marked absent, departed; one stop notice for child 2, no "on the bus" for child 2', async () => {
    const arrive = await driverA.post('/api/driver/mark-stop-completed').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA2, stopSequence: 2 });
    expect(arrive.status, arrive.text.slice(0, 160)).toBe(200);
    const mark = await driverA.post('/api/student-attendance').send({ studentId: kid2, status: 'absent' });
    expect(mark.status, mark.text.slice(0, 160)).toBe(200);
    expect((await driverA.post('/api/driver/stop-departure').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA2 })).body).toMatchObject({ result: 'departed' });

    const list = await parentNotices();
    expect(titled(list, 'Bus Arrived at Stop').map((n) => n.message).sort()).toEqual([
      'The bus has arrived at A-Stop-1 for A-Student',
      'The bus has arrived at A-Stop-2 for A-Kid2',
    ]);
    expect(titled(list, 'On the Bus')).toHaveLength(1);
    expect(pushesOfType('boarded')).toHaveLength(1);
    expect(await stopProgress(kid2)).toMatchObject({ completedStopsCount: 2, hasArrived: true });
    const att = await parentAttendance();
    expect(att.map((a) => [a.studentId, a.status]).sort()).toEqual([[h.ids.studentA, 'present'], [kid2, 'absent']].sort());
    await firstNamesOnly();
    await expectBUntouched('stop 2');
  });

  it('1e. arrival at the school: one school notice per child; the AM trip is checked and closed at homebase', async () => {
    const res = await driverA.post('/api/driver-school-arrival').send({ schoolId: h.ids.schoolA });
    expect(res.status, res.text.slice(0, 160)).toBe(200);
    const list = await parentNotices();
    expect(titled(list, 'Bus Arrived at School').map((n) => n.message).sort()).toEqual([
      'The bus has arrived at A-School for A-Kid2',
      'The bus has arrived at A-School for A-Student',
    ]);
    expect(pushesOfType('school_arrival')).toHaveLength(1);

    expect((await driverA.post('/api/driver/arrive-homebase').send({})).status).toBe(409); // the child check comes first
    expect((await driverA.post(`/api/driver/trips/${amTripId}/children-checked`).send({})).status).toBe(200);
    expect((await driverA.post('/api/driver/arrive-homebase').send({})).status).toBe(200);
    const [am] = await h.db.select().from(trips).where(eq(trips.id, amTripId));
    expect(am.status).toBe('closed');
    await firstNamesOnly();
    await expectBUntouched('the school arrival and homebase');
  });

  it('3. during the day: the parent and the driver message each other; the office sends a notice to the route\'s parents', async () => {
    const toDriver = await parentA.post('/api/messages').send({ recipientId: h.ids.driverA, content: 'Q558 parent to driver', studentId: h.ids.studentA });
    expect(toDriver.status, toDriver.text.slice(0, 160)).toBeLessThan(300);
    const toParent = await driverA.post('/api/messages').send({ recipientId: h.ids.parentA, content: 'Q558 driver to parent', studentId: h.ids.studentA });
    expect(toParent.status, toParent.text.slice(0, 160)).toBeLessThan(300);
    const thread = await parentA.get(`/api/messages/conversation/${h.ids.driverA}`);
    expect(thread.status).toBe(200);
    expect((thread.body as { content: string }[]).map((m) => m.content).sort()).toEqual(['Q558 driver to parent', 'Q558 parent to driver']);
    expect(pushesOfType('message')).toHaveLength(2);

    const notice = await adminA.post('/api/notifications').send({ type: 'info', title: 'Q558 early pickup', message: 'Q558 school ends at noon', routeId: h.ids.routeA });
    expect(notice.status, notice.text.slice(0, 160)).toBeLessThan(300);
    const list = await parentNotices();
    expect(list.filter((n) => n.title === 'Q558 early pickup')).toHaveLength(1);
    expect(pushesOfType('alert')).toHaveLength(1);
    expect(pushesOfType('alert')[0][0]).toEqual([h.ids.parentA]);
    const [rows] = await h.db.select({ n: sql<number>`count(*)::int` }).from(directMessages).where(inArray(directMessages.recipientId, bUserIds));
    expect(rows.n).toBe(0);
    await expectBUntouched('the messages and the office notice');
  });

  it('4. afternoon: the PM trip, child 1 boards and gets off, the child check, homebase, off duty; the shift summary has the right totals', async () => {
    const start = await driverA.post('/api/driver/trips/start').send({ routeId: h.ids.routeA, run: 'pm' });
    expect(start.status, start.text.slice(0, 160)).toBe(201);
    pmTripId = start.body.trip.id;
    expect((await driverA.post('/api/student-attendance').send({ studentId: h.ids.studentA, status: 'present' })).status).toBe(200);
    expect((await driverA.post('/api/driver/student-dropoff').send({ studentId: h.ids.studentA })).status).toBe(200);
    let list = await parentNotices();
    expect(titled(list, 'On the Bus')).toHaveLength(2); // once per run
    expect(titled(list, 'Dropped Off').map((n) => n.message)).toEqual(['A-Student has been dropped off']);
    expect(pushesOfType('dropped_off')).toHaveLength(1);
    const att = await parentAttendance();
    expect(att.filter((a) => a.studentId === h.ids.studentA).map((a) => [a.run, a.status, !!a.droppedOffAt]).sort()).toEqual([['am', 'present', false], ['pm', 'present', true]]);

    // Off duty is refused until the bus is checked for children.
    const blocked = await driverA.patch('/api/driver/duty-status').send({ isOnDuty: false });
    expect(blocked.status).toBe(409);
    expect((await driverA.post(`/api/driver/trips/${pmTripId}/children-checked`).send({})).status).toBe(200);
    expect((await driverA.post('/api/driver/arrive-homebase').send({})).status).toBe(200);
    const off = await driverA.patch('/api/driver/duty-status').send({ isOnDuty: false });
    expect(off.status, off.text.slice(0, 160)).toBe(200);
    // Both runs count: child 1 present twice (AM and PM), child 2 absent once,
    // one drop-off, one school visit.
    expect(off.body.shiftSummary).toMatchObject({ schoolsVisited: 1, studentsPresent: 2, studentsAbsent: 1, studentsDroppedOff: 1 });
    const reports = await h.db.select().from(driverShiftReports).where(eq(driverShiftReports.driverId, h.ids.driverA));
    const today = reports.filter((r) => r.shiftEndTime && Date.now() - r.shiftEndTime.getTime() < DAY_MS);
    expect(today).toHaveLength(1);
    expect(today[0]).toMatchObject({ schoolsVisited: 1, studentsPickedUp: 2, studentsDroppedOff: 1, busId: h.ids.busA, routeId: h.ids.routeA });

    // The trips' own records: AM has both stops and the school, PM has nothing but its start and close.
    const types = async (id: string) => (await h.db.select().from(tripEvents).where(eq(tripEvents.tripId, id))).map((e) => e.eventType).sort();
    expect(await types(amTripId)).toEqual(expect.arrayContaining(['school_arrive', 'stop_arrive', 'stop_arrive', 'stop_depart', 'stop_depart']));
    expect((await types(amTripId)).filter((t) => t === 'stop_arrive')).toHaveLength(2);
    expect((await types(pmTripId)).filter((t) => t.startsWith('stop_') || t === 'school_arrive')).toHaveLength(0);
    list = await parentNotices();
    await firstNamesOnly();
    await expectBUntouched('the afternoon run and off duty');
  });

  it('5. after the shift: the driver can\'t mark anything, the parent sees no moving bus, the office\'s report has both runs with the right times', async () => {
    const rowsBefore = (await h.db.select().from(studentAttendance)).length;
    expect((await driverA.post('/api/student-attendance').send({ studentId: h.ids.studentA, status: 'absent' })).status).toBe(400);
    expect((await driverA.post('/api/driver/mark-stop-completed').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1, stopSequence: 1 })).status).toBeGreaterThanOrEqual(400);
    expect((await driverA.post('/api/driver/update-location').send({ latitude: 40.7, longitude: -74.0, speed: 20 })).status).toBe(403);
    expect((await driverA.post('/api/driver/student-dropoff').send({ studentId: h.ids.studentA })).status).toBeGreaterThanOrEqual(400);
    expect((await h.db.select().from(studentAttendance)).length).toBe(rowsBefore);

    // A stale shift route left behind (bad data, the case Q114 guards): off duty still marks nothing.
    await h.db.update(users).set({ assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
    try {
      const res = await driverA.post('/api/student-attendance').send({ studentId: h.ids.studentA, status: 'absent' });
      expect(res.status).toBe(400);
      expect((await h.db.select().from(studentAttendance)).length).toBe(rowsBefore);
    } finally {
      await h.db.update(users).set({ assignedRouteId: null }).where(eq(users.id, h.ids.driverA));
    }

    const bus = await parentBusFor(h.ids.studentA);
    expect(bus?.status).not.toBe('on_route');
    expect(bus?.speed ?? null).toBeNull();

    const report = await adminA.get(`/api/reports/trips?date=${todayA()}`);
    expect(report.status).toBe(200);
    const list = report.body.trips as { id: string; run: string; status: string; startedAt: string; endedAt: string | null; childrenCheckedAt: string | null }[];
    expect(list.map((t) => t.run).sort()).toEqual(['am', 'pm']);
    const am = list.find((t) => t.run === 'am')!;
    const pm = list.find((t) => t.run === 'pm')!;
    for (const t of [am, pm]) {
      expect(t.status).toBe('closed');
      expect(t.endedAt).not.toBeNull();
      expect(t.childrenCheckedAt).not.toBeNull();
      expect(new Date(t.startedAt).getTime()).toBeLessThanOrEqual(new Date(t.endedAt!).getTime());
    }
    expect(new Date(am.endedAt!).getTime()).toBeLessThanOrEqual(new Date(pm.startedAt).getTime());
    expect(report.body.timezone).toBe(NY);
    await expectBUntouched('after the shift');
  });

  it('6. the next morning (stored times moved back one day): nothing of yesterday counts as today', async () => {
    const back = sql`interval '1 day'`;
    const yesterday = new Date(Date.now() - DAY_MS).toLocaleDateString('en-CA', { timeZone: NY });
    await h.db.update(trips).set({ localDate: yesterday, startedAt: sql`${trips.startedAt} - ${back}`, endedAt: sql`${trips.endedAt} - ${back}`, childrenCheckedAt: sql`${trips.childrenCheckedAt} - ${back}` }).where(eq(trips.companyId, h.ids.companyA));
    await h.db.update(tripEvents).set({ occurredAt: sql`${tripEvents.occurredAt} - ${back}`, recordedAt: sql`${tripEvents.recordedAt} - ${back}` }).where(inArray(tripEvents.tripId, [amTripId, pmTripId]));
    await h.db.update(studentAttendance).set({ attendanceDate: sql`${studentAttendance.attendanceDate} - ${back}`, createdAt: sql`${studentAttendance.createdAt} - ${back}` }).where(eq(studentAttendance.routeId, h.ids.routeA));
    await h.db.update(routeStopCompletions).set({ completionDate: sql`${routeStopCompletions.completionDate} - ${back}`, arrivedAt: sql`${routeStopCompletions.arrivedAt} - ${back}`, departedAt: sql`${routeStopCompletions.departedAt} - ${back}` }).where(eq(routeStopCompletions.routeId, h.ids.routeA));
    await h.db.update(schoolVisits).set({ visitDate: sql`${schoolVisits.visitDate} - ${back}` }).where(eq(schoolVisits.routeId, h.ids.routeA));
    await h.db.update(busJourneys).set({ journeyDate: sql`${busJourneys.journeyDate} - ${back}` }).where(eq(busJourneys.busId, h.ids.busA));
    await h.db.update(attendance).set({ date: sql`${attendance.date} - ${back}` }).where(eq(attendance.studentId, kid2));
    await h.db.update(driverShiftReports).set({ shiftStartTime: sql`${driverShiftReports.shiftStartTime} - ${back}`, shiftEndTime: sql`${driverShiftReports.shiftEndTime} - ${back}` }).where(eq(driverShiftReports.driverId, h.ids.driverA));

    // Nothing of yesterday shows as today.
    expect(await parentAttendance()).toEqual([]);
    expect((await adminA.get(`/api/attendance?date=${todayA()}`)).body).toEqual([]);
    expect((await adminA.get(`/api/reports/trips?date=${todayA()}`)).body.trips).toEqual([]);
    expect(((await adminA.get(`/api/reports/trips?date=${yesterday}`)).body.trips as unknown[])).toHaveLength(2);
    expect(await stopProgress(h.ids.studentA)).toMatchObject({ completedStopsCount: 0, hasArrived: false });

    // A new day: check in again, start the AM trip, the same stop and the same child are firsts again.
    const checkIn = await driverA.post('/api/driver-check-in').send({
      driverId: h.ids.driverA, routeId: h.ids.routeA, busId: h.ids.busA, fuelLevel: 'Full', interiorClean: true, exteriorClean: true,
    });
    expect(checkIn.status, checkIn.text.slice(0, 160)).toBe(200);
    const journeys = await h.db.select().from(busJourneys).where(eq(busJourneys.busId, h.ids.busA));
    expect(journeys.filter((j) => j.journeyDate && j.journeyDate.toLocaleDateString('en-CA', { timeZone: NY }) === todayA())).toHaveLength(1);
    const start = await driverA.post('/api/driver/trips/start').send({ routeId: h.ids.routeA, run: 'am' });
    expect(start.status, start.text.slice(0, 160)).toBe(201);
    const stopsBefore = titled(await parentNotices(), 'Bus Arrived at Stop').length;
    const boardBefore = titled(await parentNotices(), 'On the Bus').length;
    expect((await driverA.post('/api/driver/mark-stop-completed').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1, stopSequence: 1 })).status).toBe(200);
    expect((await driverA.post('/api/student-attendance').send({ studentId: h.ids.studentA, status: 'present' })).status).toBe(200);
    const list = await parentNotices();
    expect(titled(list, 'Bus Arrived at Stop')).toHaveLength(stopsBefore + 1);
    expect(titled(list, 'On the Bus')).toHaveLength(boardBefore + 1);
    expect((await parentAttendance()).map((a) => [a.studentId, a.status, a.run])).toEqual([[h.ids.studentA, 'present', 'am']]);
    await expectBUntouched('the next morning');
  });

  it('6b. a mark stored on another New York day counts as another day, even when it is today in UTC (red if attendance uses the server\'s day)', async () => {
    const [row] = await h.db.select().from(studentAttendance).where(and(eq(studentAttendance.studentId, h.ids.studentA), eq(studentAttendance.routeId, h.ids.routeA)))
      .orderBy(sql`${studentAttendance.createdAt} desc`).limit(1);
    // An instant that is today in UTC but not today in New York.
    const utcToday = new Date().toISOString().slice(0, 10);
    const sameDay = todayA() === utcToday;
    const x = new Date(`${utcToday}T${sameDay ? '00:30' : '23:30'}:00Z`);
    expect(x.toISOString().slice(0, 10)).toBe(utcToday);
    expect(x.toLocaleDateString('en-CA', { timeZone: NY })).not.toBe(todayA());
    await h.db.update(studentAttendance).set({ attendanceDate: x }).where(eq(studentAttendance.id, row.id));

    const boardBefore = titled(await parentNotices(), 'On the Bus').length;
    expect((await driverA.post('/api/student-attendance').send({ studentId: h.ids.studentA, status: 'present' })).status).toBe(200);
    const rows = await h.db.select().from(studentAttendance).where(and(eq(studentAttendance.studentId, h.ids.studentA), eq(studentAttendance.routeId, h.ids.routeA)));
    expect(rows.filter((r) => r.id !== row.id && r.attendanceDate?.toLocaleDateString('en-CA', { timeZone: NY }) === todayA())).toHaveLength(1);
    expect(titled(await parentNotices(), 'On the Bus')).toHaveLength(boardBefore + 1);
    await expectBUntouched('the other-day mark');
  });
});
