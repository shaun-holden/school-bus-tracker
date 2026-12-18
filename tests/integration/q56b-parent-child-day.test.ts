// Q56b: the parent reads take "today" from the CHILD's school, never the
// parent's own company (a NULL-company parent reaches children by link, Q257,
// and used to get the UTC day). Stop progress also refuses a route outside
// the student's company (d), and trip events carry a JS recordedAt (c).
// Real HTTP + real Postgres. Company A's zone is set per test to whichever of
// Pacific/Kiritimati (UTC+14) / Pacific/Pago_Pago (UTC-11) has a local day
// different from the UTC day right now, and put back after. Each title names
// the clause whose deletion turns it red; company-B rows are seeded so they
// are reachable.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  companies,
  parentChildLinks,
  routeStopCompletions,
  studentAttendance,
  studentCheckIns,
  students,
  tripEvents,
  trips,
} from '@shared/schema';
import { db } from '../../server/db';
import { storage } from '../../server/storage';
import { tripLocalDate } from '../../server/tripDay';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const CHICAGO = 'America/Chicago';

let parentA: Agent;
let nullParent: Agent;
let nullParentId: string;
let foreignRouteKid: string;

// The zone whose local day differs from the UTC day now, and two instants:
// onLocal is on the school's local today but NOT on the UTC today; utcOnly is
// on the UTC today but NOT on the school's local today.
function zoneCase(): { zone: string; onLocal: Date; utcOnly: Date } {
  const now = new Date();
  const utcToday = now.toISOString().slice(0, 10);
  const day = (n: number) => new Date(Date.parse(`${utcToday}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const c = now.getUTCHours() >= 10
    ? { zone: 'Pacific/Kiritimati', onLocal: new Date(`${day(1)}T09:00:00Z`), utcOnly: new Date(`${utcToday}T01:00:00Z`) }
    : { zone: 'Pacific/Pago_Pago', onLocal: new Date(`${day(-1)}T12:00:00Z`), utcOnly: new Date(`${utcToday}T23:00:00Z`) };
  // Sanity: the case really splits the two days.
  const localDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: c.zone }).format(d);
  expect(tripLocalDate(c.zone)).not.toBe(utcToday);
  expect(localDay(c.onLocal)).toBe(tripLocalDate(c.zone));
  expect(c.onLocal.toISOString().slice(0, 10)).not.toBe(utcToday);
  expect(c.utcOnly.toISOString().slice(0, 10)).toBe(utcToday);
  expect(localDay(c.utcOnly)).not.toBe(tripLocalDate(c.zone));
  return c;
}

/** The UTC instant whose wall time in `tz` is the given YYYY-MM-DD at hh:00 (copied from q396). */
function zonedWall(tz: string, ymd: string, hh: number): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  const target = Date.UTC(y, m - 1, d, hh, 0, 0);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
      }).formatToParts(new Date(guess)).map((p) => [p.type, p.value]),
    );
    const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    guess -= wall - target;
  }
  return new Date(guess);
}

const setZoneA = (zone: string) => h.db.update(companies).set({ timezone: zone }).where(eq(companies.id, h.ids.companyA));

beforeAll(async () => {
  // A NULL-company parent linked to studentA (company A) and studentB
  // (company B), the Q257 shape.
  nullParentId = await insertUser(
    { email: 'q56b-null-parent@sbt.test', firstName: 'Q56b-NullParent', lastName: 'Seed', role: 'parent', companyId: null },
    { password: true },
  );
  await h.db.insert(parentChildLinks).values([
    { parentId: nullParentId, studentId: h.ids.studentA },
    { parentId: nullParentId, studentId: h.ids.studentB },
  ]);
  // A company-A student linked to parentA but pointing at company B's route
  // and stop (bad data): only the route-company check stops it.
  const [kid] = await h.db.insert(students).values({
    companyId: h.ids.companyA, firstName: 'Q56b-Kid', lastName: 'Seed', parentId: h.ids.parentA,
    routeId: h.ids.routeB, stopId: h.ids.stopB1,
  }).returning({ id: students.id });
  foreignRouteKid = kid.id;
  await h.db.insert(parentChildLinks).values({ parentId: h.ids.parentA, studentId: foreignRouteKid });

  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  parentA = await h.loginAs('parentA');
  const agent = h.anon();
  expect((await h.loginAttempt('q56b-null-parent@sbt.test', SEED_PASSWORD, agent)).status).toBe(200);
  nullParent = agent;
});

afterEach(async () => {
  await setZoneA(CHICAGO);
  await h.db.update(companies).set({ timezone: CHICAGO }).where(eq(companies.id, h.ids.companyB));
  for (const t of [routeStopCompletions, studentCheckIns, studentAttendance, tripEvents]) await h.db.delete(t);
  await h.db.delete(trips);
});

async function openAmTripOnRouteA(zone: string): Promise<void> {
  await h.db.insert(trips).values({
    companyId: h.ids.companyA, driverId: h.ids.driverA, routeId: h.ids.routeA, run: 'am',
    localDate: tripLocalDate(zone), startedAt: new Date(Date.now() - 60_000),
  });
}
async function completionA1(at: Date): Promise<void> {
  await h.db.insert(routeStopCompletions).values({
    companyId: h.ids.companyA, routeStopId: h.ids.stopA1, routeId: h.ids.routeA, driverId: h.ids.driverA, busId: h.ids.busA,
    stopSequence: 1, completionDate: at, arrivedAt: at, run: 'am',
  });
}
async function checkIn(studentId: string, companyId: string, at: Date): Promise<string> {
  const [r] = await h.db.insert(studentCheckIns).values({
    companyId, studentId, parentId: nullParentId, status: 'waiting', checkInDate: at,
  }).returning({ id: studentCheckIns.id });
  return r.id;
}

describe('Q56b (d) stop progress: the route must be in the student\'s company', () => {
  it('X-1: a company-A student on company B\'s route, with a company-B completion today → hasRoute false and nothing of the route (red if the route.companyId !== student.companyId check is deleted)', async () => {
    const at = new Date();
    await h.db.insert(routeStopCompletions).values({
      companyId: h.ids.companyB, routeStopId: h.ids.stopB1, routeId: h.ids.routeB, driverId: h.ids.driverB, busId: h.ids.busB,
      stopSequence: 1, completionDate: at, arrivedAt: at, run: 'am',
    });
    const res = await parentA.get(`/api/parent/stop-progress/${foreignRouteKid}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ hasRoute: false, message: 'Student not assigned to a route' });
    expect(res.body).not.toHaveProperty('studentStopAddress');
    expect(res.body).not.toHaveProperty('completedStopsCount');
  });
});

describe('Q56b the child\'s school day for a NULL-company parent', () => {
  it('stop progress: a completion on the school\'s local today counts, one on only the UTC today does not (red if stop-progress goes back to the parent\'s own company zone)', async () => {
    const c = zoneCase();
    await setZoneA(c.zone);
    await openAmTripOnRouteA(c.zone);
    await completionA1(c.onLocal);
    const on = await nullParent.get(`/api/parent/stop-progress/${h.ids.studentA}`);
    expect(on.status).toBe(200);
    expect(on.body.completedStopsCount).toBe(1);
    expect(on.body.hasArrived).toBe(true);

    await h.db.delete(routeStopCompletions);
    await completionA1(c.utcOnly);
    const off = await nullParent.get(`/api/parent/stop-progress/${h.ids.studentA}`);
    expect(off.status).toBe(200);
    expect(off.body.completedStopsCount).toBe(0);
    expect(off.body.hasArrived).toBe(false);
  });

  it('check-in status: the school\'s local-today row is shown, a UTC-today-only row is not (red if check-in status reads with the parent\'s zone instead of the child\'s company zone)', async () => {
    const c = zoneCase();
    await setZoneA(c.zone);
    const today = await checkIn(h.ids.studentA, h.ids.companyA, c.onLocal);
    const notToday = await checkIn(h.ids.studentA, h.ids.companyA, c.utcOnly);
    const res = await nullParent.get('/api/check-in/status');
    expect(res.status).toBe(200);
    const got = (res.body as { id: string }[]).map((r) => r.id);
    expect(got).toContain(today);
    expect(got).not.toContain(notToday);
  });

  it('children attendance: the school\'s local-today mark is shown, a UTC-today-only one is not (red if children-attendance reads with the parent\'s zone instead of the child\'s company zone)', async () => {
    const c = zoneCase();
    await setZoneA(c.zone);
    const [today] = await h.db.insert(studentAttendance).values({
      companyId: h.ids.companyA, studentId: h.ids.studentA, driverId: h.ids.driverA, routeId: h.ids.routeA, status: 'present', attendanceDate: c.onLocal, run: 'am',
    }).returning({ id: studentAttendance.id });
    const [notToday] = await h.db.insert(studentAttendance).values({
      companyId: h.ids.companyA, studentId: h.ids.studentA, driverId: h.ids.driverA, routeId: h.ids.routeA, status: 'absent', attendanceDate: c.utcOnly, run: 'pm',
    }).returning({ id: studentAttendance.id });
    const res = await nullParent.get('/api/parent/children-attendance');
    expect(res.status).toBe(200);
    const got = (res.body as { id: string }[]).map((r) => r.id);
    expect(got).toContain(today.id);
    expect(got).not.toContain(notToday.id);
  });

  it('check-in status with a child in A and a child in B: both are returned, each by its own school\'s day (red if one zone is used for all children)', async () => {
    // Q403: A on UTC+14 and B on UTC-11 are 25 hours apart, so their local
    // days always differ. Each row is on its own school's today but NOT on the
    // other school's today, so one school's zone for all children drops a row.
    // (Its today and the other's overlap for 23 hours, so a row can't always
    // also miss the UTC today; the parent's-zone case is the test above.)
    const A = 'Pacific/Kiritimati';
    const B = 'Pacific/Pago_Pago';
    await setZoneA(A);
    await h.db.update(companies).set({ timezone: B }).where(eq(companies.id, h.ids.companyB));
    const localDay = (tz: string, t: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(t);
    const pick = (own: string, other: string): Date => {
      for (let hh = 0; hh < 24; hh++) {
        const t = zonedWall(own, tripLocalDate(own), hh);
        if (localDay(other, t) !== tripLocalDate(other)) return t;
      }
      throw new Error('no splitting hour found');
    };
    const aRow = await checkIn(h.ids.studentA, h.ids.companyA, pick(A, B));
    const bRow = await checkIn(h.ids.studentB, h.ids.companyB, pick(B, A));
    const res = await nullParent.get('/api/check-in/status');
    expect(res.status).toBe(200);
    const got = (res.body as { id: string; studentId: string }[]);
    expect(got.map((r) => r.id).sort()).toEqual([aRow, bRow].sort());
  });
});

describe('Q56b (c) trip event times are JS dates', () => {
  // Q405: each writer runs inside a transaction whose TimeZone is moved to
  // UTC-12 first (SET LOCAL ends with the transaction; q258's pattern), so a
  // writer that left recordedAt to the column default would be about 12 hours
  // off and the 5-second check would fail. The test database itself is UTC.
  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
  async function inUtcMinus12<T>(run: () => Promise<T>): Promise<{ result: T; zone?: string }> {
    const realTransaction = db.transaction.bind(db);
    const seen: { zone?: string } = {};
    const spy = vi.spyOn(db, 'transaction').mockImplementationOnce(((cb: (tx: Tx) => Promise<unknown>) =>
      realTransaction(async (tx) => {
        await tx.execute(sql`SET LOCAL TIME ZONE 'Etc/GMT+12'`);
        seen.zone = ((await tx.execute(sql`SHOW TimeZone`)).rows[0] as { TimeZone: string }).TimeZone;
        return cb(tx);
      })) as typeof db.transaction);
    try {
      const result = await run();
      expect(spy).toHaveBeenCalledTimes(1);
      return { result, zone: seen.zone };
    } finally {
      spy.mockRestore();
    }
  }

  it('a started trip\'s depart event and a tap event, each written in a UTC-12 transaction, have recordedAt within 5 s of the test clock (red if a writer falls back to the session-zone column default)', async () => {
    const { result: started, zone: startZone } = await inUtcMinus12(() => storage.startTrip({
      companyId: h.ids.companyA, driverId: h.ids.driverA, driverName: 'Test Driver', busId: h.ids.busA, busNumber: 'A-1',
      routeId: h.ids.routeA, routeName: 'Test Route', run: 'am', localDate: tripLocalDate(CHICAGO),
    }));
    expect(startZone).toBe('Etc/GMT+12');
    expect(started?.result).toBe('started');
    if (!started) return;
    const { result: tap, zone: tapZone } = await inUtcMinus12(() => storage.addTripEventOnce(started.trip.id, 'stop_arrive', { routeStopId: h.ids.stopA1 }, { recordedById: h.ids.driverA, recordedByName: 'Test Driver' }));
    expect(tapZone).toBe('Etc/GMT+12');
    expect(tap?.result).toBe('added');
    const rows = await h.db.select().from(tripEvents).where(inArray(tripEvents.tripId, [started.trip.id]));
    expect(rows.map((r) => r.eventType).sort()).toEqual(['depart_homebase', 'stop_arrive']);
    for (const r of rows) expect(Math.abs(r.recordedAt.getTime() - Date.now())).toBeLessThan(5_000);
  });
});
