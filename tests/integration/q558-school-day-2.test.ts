// Q558 step 7: a bad-signal day. Every driver step of a school day is sent
// twice in a row (the phone didn't see the first answer and sent it again):
// the second never adds a notice, a push or a row. Company B's people get
// nothing at any point. The school runs on New York time (set by its office).
// pushService is mocked (setup.ts): pushes are read from sendToUsers calls.
// Real HTTP + real Postgres. Logins: 3 (cap 8). The file's rows go with the
// per-file reset; the company's zone is put back in afterAll.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  busJourneys, companies, driverShiftReports, routeStopCompletions, schoolVisits, studentAttendance, systemNotifications, trips,
} from '@shared/schema';
import { pushService } from '../../server/pushService';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const NY = 'America/New_York';

let adminA: Agent;
let driverA: Agent;
let parentA: Agent;
let tzBefore: string | null = null;
let bUserIds: string[] = [];
let amTripId = '';
let pmTripId = '';

const pushCalls = () => vi.mocked(pushService.sendToUsers).mock.calls as unknown as [string[], { data?: { type?: string } }][];
const pushesOfType = (type: string) => pushCalls().filter((c) => c[1]?.data?.type === type).length;
const noticesTitled = async (title: string) =>
  (await h.db.select().from(systemNotifications).where(and(eq(systemNotifications.recipientId, h.ids.parentA), eq(systemNotifications.title, title)))).length;
const count = async (t: typeof routeStopCompletions | typeof studentAttendance | typeof schoolVisits | typeof busJourneys | typeof trips | typeof driverShiftReports, where?: ReturnType<typeof eq>) =>
  (await h.db.select().from(t as any).where(where)).length;

/** Send the same request twice in a row; both answers come back. */
async function twice(send: () => Promise<{ status: number; body: any; text: string }>) {
  const first = await send();
  const second = await send();
  return [first, second] as const;
}

async function expectNothingForB() {
  const [n] = await h.db.select({ n: sql<number>`count(*)::int` }).from(systemNotifications).where(inArray(systemNotifications.recipientId, bUserIds));
  expect(n.n).toBe(0);
  for (const [ids] of pushCalls()) for (const id of bUserIds) expect(ids).not.toContain(id);
}

beforeAll(async () => {
  // 3 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  driverA = await h.loginAs('driverA');
  parentA = await h.loginAs('parentA');
  bUserIds = [h.ids.adminB, h.ids.driverB, h.ids.parentB, h.ids.driverB2];
  const [co] = await h.db.select({ tz: companies.timezone }).from(companies).where(eq(companies.id, h.ids.companyA));
  tzBefore = co.tz;
  expect((await adminA.patch('/api/my-company').send({ timezone: NY })).status).toBe(200);
  vi.mocked(pushService.sendToUsers).mockClear();
});

afterAll(async () => {
  await h.db.update(companies).set({ timezone: tzBefore }).where(eq(companies.id, h.ids.companyA));
});

describe('Q558 a bad-signal day: every driver step sent twice', () => {
  it('check-in twice → on duty, one journey for the bus today', async () => {
    const [a, b] = await twice(() => driverA.post('/api/driver-check-in').send({
      driverId: h.ids.driverA, routeId: h.ids.routeA, busId: h.ids.busA, fuelLevel: 'Full', interiorClean: true, exteriorClean: true,
    }));
    expect([a.status, b.status], a.text.slice(0, 160)).toEqual([200, 200]);
    expect(await count(busJourneys, eq(busJourneys.busId, h.ids.busA))).toBe(1);
    await expectNothingForB();
  });

  // Gap found (Q558, low): POST /api/driver-check-in sets dutyStartTime to now on
  // every call (server/routes.ts:3962), so a repeated check-in mid-shift moves the
  // shift's start and the shift report's duration comes out too short.
  it.todo('a second check-in in the same shift keeps the first shift start time');

  it('the AM trip start twice → 201 then 409 with the same trip; one trip', async () => {
    const [a, b] = await twice(() => driverA.post('/api/driver/trips/start').send({ routeId: h.ids.routeA, run: 'am' }));
    expect([a.status, b.status]).toEqual([201, 409]);
    expect(b.body.trip.id).toBe(a.body.trip.id);
    amTripId = a.body.trip.id;
    expect(await count(trips, eq(trips.driverId, h.ids.driverA))).toBe(1);
  });

  it('the bus place twice → both 200, nothing sent to anyone', async () => {
    const [a, b] = await twice(() => driverA.post('/api/driver/update-location').send({ latitude: 40.7128, longitude: -74.006, speed: 18 }));
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(pushCalls()).toHaveLength(0);
  });

  it('stop 1 arrival twice → one row, one notice, one push (red if the repeat-tap check is taken out)', async () => {
    const [a, b] = await twice(() => driverA.post('/api/driver/mark-stop-completed').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1, stopSequence: 1 }));
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(b.body.completion.id).toBe(a.body.completion.id);
    expect(await count(routeStopCompletions, eq(routeStopCompletions.routeStopId, h.ids.stopA1))).toBe(1);
    expect(await noticesTitled('Bus Arrived at Stop')).toBe(1);
    expect(pushesOfType('stop_arrival')).toBe(1);
    await expectNothingForB();
  });

  it('child present twice → one row, one "on the bus" notice, one push', async () => {
    const [a, b] = await twice(() => driverA.post('/api/student-attendance').send({ studentId: h.ids.studentA, status: 'present' }));
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await count(studentAttendance, eq(studentAttendance.studentId, h.ids.studentA))).toBe(1);
    expect(await noticesTitled('On the Bus')).toBe(1);
    expect(pushesOfType('boarded')).toBe(1);
    await expectNothingForB();
  });

  it('stop 1 departure twice → departed, then already; one departure time', async () => {
    const [a, b] = await twice(() => driverA.post('/api/driver/stop-departure').send({ routeId: h.ids.routeA, routeStopId: h.ids.stopA1 }));
    expect([a.body.result, b.body.result]).toEqual(['departed', 'already']);
    const rows = await h.db.select().from(routeStopCompletions).where(eq(routeStopCompletions.routeStopId, h.ids.stopA1));
    expect(rows).toHaveLength(1);
    expect(rows[0].departedAt).not.toBeNull();
  });

  it('school arrival twice → one visit, one notice, one push', async () => {
    const [a, b] = await twice(() => driverA.post('/api/driver-school-arrival').send({ schoolId: h.ids.schoolA }));
    expect([a.status, b.status], a.text.slice(0, 160)).toEqual([200, 200]);
    expect(await count(schoolVisits, eq(schoolVisits.schoolId, h.ids.schoolA))).toBe(1);
    expect(await noticesTitled('Bus Arrived at School')).toBe(1);
    expect(pushesOfType('school_arrival')).toBe(1);
    await expectNothingForB();
  });

  it('the child check twice and homebase twice → the AM trip closed once', async () => {
    const [c1, c2] = await twice(() => driverA.post(`/api/driver/trips/${amTripId}/children-checked`).send({}));
    expect(c1.status).toBe(200);
    expect(c2.status).toBe(200);
    const [h1, h2] = await twice(() => driverA.post('/api/driver/arrive-homebase').send({}));
    expect([h1.status, h2.status]).toEqual([200, 200]);
    const [am] = await h.db.select().from(trips).where(eq(trips.id, amTripId));
    expect(am.status).toBe('closed');
  });

  it('the PM run: start twice, boarding twice, off the bus twice → one trip, one row, one notice and one push each', async () => {
    const [s1, s2] = await twice(() => driverA.post('/api/driver/trips/start').send({ routeId: h.ids.routeA, run: 'pm' }));
    expect([s1.status, s2.status]).toEqual([201, 409]);
    pmTripId = s1.body.trip.id;
    expect(await count(trips, eq(trips.driverId, h.ids.driverA))).toBe(2);

    const [b1, b2] = await twice(() => driverA.post('/api/student-attendance').send({ studentId: h.ids.studentA, status: 'present' }));
    expect([b1.status, b2.status]).toEqual([200, 200]);
    expect(await count(studentAttendance, eq(studentAttendance.studentId, h.ids.studentA))).toBe(2); // one per run
    expect(await noticesTitled('On the Bus')).toBe(2);
    expect(pushesOfType('boarded')).toBe(2);

    const [d1, d2] = await twice(() => driverA.post('/api/driver/student-dropoff').send({ studentId: h.ids.studentA }));
    expect([d1.status, d2.status]).toEqual([200, 200]);
    expect(await noticesTitled('Dropped Off')).toBe(1);
    expect(pushesOfType('dropped_off')).toBe(1);
    await expectNothingForB();
  });

  it('the PM child check, homebase, and off duty twice → one shift report; the second answer says nothing changed', async () => {
    expect((await driverA.post(`/api/driver/trips/${pmTripId}/children-checked`).send({})).status).toBe(200);
    expect((await driverA.post('/api/driver/arrive-homebase').send({})).status).toBe(200);
    const [o1, o2] = await twice(() => driverA.patch('/api/driver/duty-status').send({ isOnDuty: false }));
    expect([o1.status, o2.status]).toEqual([200, 200]);
    expect(o1.body.shiftSummary).toMatchObject({ schoolsVisited: 1, studentsPresent: 2, studentsDroppedOff: 1 });
    expect(o2.body).toMatchObject({ unchanged: true, isOnDuty: false });
    expect(o2.body.shiftSummary).toBeUndefined();
    const reports = (await h.db.select().from(driverShiftReports).where(eq(driverShiftReports.driverId, h.ids.driverA)))
      .filter((r) => r.shiftEndTime && Date.now() - r.shiftEndTime.getTime() < 3_600_000);
    expect(reports).toHaveLength(1);
    await expectNothingForB();
  });
});
