// Q393r1: the office trip reports (list, detail, Fix a time, CSV). Real HTTP
// + real Postgres. Each title names the guard whose deletion turns it red; a
// company-B trip on the same day is seeded so the tenant clauses are reachable.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { trips, tripEvents, type TripEvent } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { tripLocalDate } from '../../server/tripDay';

const h = useIntegrationHarness();
const TZ = 'America/Chicago'; // the seeded companies' zone
const DAY = '2026-03-10'; // a past day (CDT since 8 March: UTC-5)
const NEXT_DAY = '2026-03-11';
const OTHER_DAY = '2026-03-12';
const CSV_DAY = '2026-03-20'; // CDT: UTC-5

type ListItem = {
  id: string;
  run: string;
  localDate: string;
  driverId: string;
  driverName: string | null;
  busId: string | null;
  busNumber: string | null;
  routeName: string | null;
  startedAt: string;
  endedAt: string | null;
  status: string;
  childrenCheckedAt: string | null;
  childrenCheckedByName: string | null;
  changed: boolean;
};
type EventItem = {
  id: string;
  eventType: string;
  placeName: string | null;
  plannedOrder: number | null;
  occurredAt: string;
  recordedAt: string;
  recordedByName: string | null;
  source: string;
  reason: string | null;
  replacesEventId: string | null;
};

const LIST_KEYS = ['busId', 'busNumber', 'changed', 'childrenCheckedAt', 'childrenCheckedByName', 'driverId', 'driverName',
  'endedAt', 'id', 'localDate', 'routeName', 'run', 'startedAt', 'status'];
const EVENT_KEYS = ['eventType', 'id', 'occurredAt', 'placeName', 'plannedOrder', 'reason', 'recordedAt', 'recordedByName',
  'replacesEventId', 'source'];

let adminA: Agent;
let driverAdminA: Agent;
let driverA: Agent;
let master: Agent; // not impersonating
let masterImp: Agent; // impersonating company A

let tripA1: string; // driverA, busA, AM
let tripA2: string; // driverAdminA, PM, has a late_driver event
let tripA3: string; // driverA, another day
let tripB: string; // company B, same day
let tripCsv: string; // driverA, CSV_DAY
let a1Depart: string;
let a1Arrive: string;
let a2Late: string;
let bEvent: string;

async function insertTrip(v: {
  companyId: string; driverId: string; routeId: string; localDate: string; run: 'am' | 'pm'; startedAt: string;
  busId?: string | null; busNumber?: string | null; driverName?: string; routeName?: string;
}): Promise<string> {
  const [row] = await h.db.insert(trips).values({
    companyId: v.companyId,
    driverId: v.driverId,
    routeId: v.routeId,
    run: v.run,
    localDate: v.localDate,
    startedAt: new Date(v.startedAt),
    endedAt: new Date(new Date(v.startedAt).getTime() + 3600_000),
    status: 'closed',
    busId: v.busId ?? null,
    busNumber: v.busNumber ?? null,
    driverName: v.driverName ?? 'Test Driver',
    routeName: v.routeName ?? 'Test Route',
    childrenCheckedAt: new Date(new Date(v.startedAt).getTime() + 3000_000),
    childrenCheckedByName: 'Test Driver',
  }).returning({ id: trips.id });
  return row.id;
}

async function insertEvent(tripId: string, companyId: string, v: {
  eventType: string; occurredAt: string; placeName?: string | null; source?: string; reason?: string | null;
  replacesEventId?: string | null; recordedByName?: string | null;
}): Promise<string> {
  const [row] = await h.db.insert(tripEvents).values({
    tripId,
    companyId,
    eventType: v.eventType,
    occurredAt: new Date(v.occurredAt),
    placeName: v.placeName ?? null,
    source: v.source ?? 'tap',
    reason: v.reason ?? null,
    replacesEventId: v.replacesEventId ?? null,
    recordedByName: v.recordedByName ?? 'Test Driver',
  }).returning({ id: tripEvents.id });
  return row.id;
}

const eventRow = async (id: string): Promise<TripEvent> => (await h.db.select().from(tripEvents).where(eq(tripEvents.id, id)))[0];
const eventsOf = (tripId: string) => h.db.select().from(tripEvents).where(eq(tripEvents.tripId, tripId));

beforeAll(async () => {
  // 5 logins here + 1 in the Q393n1 clock test (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  driverAdminA = await h.loginAs('driverAdminA');
  driverA = await h.loginAs('driverA');
  master = await h.loginAs('master');
  masterImp = await h.loginAs('master');
  expect((await masterImp.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({})).status).toBe(200);

  const A = h.ids.companyA;
  tripA1 = await insertTrip({ companyId: A, driverId: h.ids.driverA, routeId: h.ids.routeA, localDate: DAY, run: 'am',
    startedAt: `${DAY}T12:00:00Z`, busId: h.ids.busA, busNumber: 'A-100' });
  a1Depart = await insertEvent(tripA1, A, { eventType: 'depart_homebase', occurredAt: `${DAY}T12:00:00Z` });
  a1Arrive = await insertEvent(tripA1, A, { eventType: 'stop_arrive', occurredAt: `${DAY}T12:10:00Z`, placeName: 'A-Stop One' });

  tripA2 = await insertTrip({ companyId: A, driverId: h.ids.driverAdminA, routeId: h.ids.routeA, localDate: DAY, run: 'pm',
    startedAt: `${DAY}T20:00:00Z` });
  a2Late = await insertEvent(tripA2, A, { eventType: 'stop_arrive', occurredAt: `${DAY}T20:05:00Z`, source: 'late_driver',
    reason: 'Missed the tap', placeName: 'A-Stop Two' });

  tripA3 = await insertTrip({ companyId: A, driverId: h.ids.driverA, routeId: h.ids.routeA, localDate: OTHER_DAY, run: 'am',
    startedAt: `${OTHER_DAY}T12:00:00Z` });

  tripB = await insertTrip({ companyId: h.ids.companyB, driverId: h.ids.driverB, routeId: h.ids.routeB, localDate: DAY, run: 'am',
    startedAt: `${DAY}T13:00:00Z`, busId: h.ids.busB, driverName: 'B-Only Driver', routeName: 'B-Only Route' });
  bEvent = await insertEvent(tripB, h.ids.companyB, { eventType: 'stop_arrive', occurredAt: `${DAY}T13:10:00Z`, placeName: 'B-Only Stop' });

  tripCsv = await insertTrip({ companyId: A, driverId: h.ids.driverA, routeId: h.ids.routeA, localDate: CSV_DAY, run: 'am',
    startedAt: `${CSV_DAY}T12:00:00Z`, busNumber: 'A-100' });
  await insertEvent(tripCsv, A, { eventType: 'depart_homebase', occurredAt: `${CSV_DAY}T12:00:00Z` });
  const risky = await insertEvent(tripCsv, A, { eventType: 'stop_arrive', occurredAt: `${CSV_DAY}T12:10:05Z`, placeName: '=SUM(1+1)' });
  await insertEvent(tripCsv, A, { eventType: 'stop_depart', occurredAt: `${CSV_DAY}T12:12:00Z`, placeName: 'Say "hi" stop' });
  await insertEvent(tripCsv, A, { eventType: 'stop_arrive', occurredAt: `${CSV_DAY}T12:11:00Z`, placeName: '=SUM(1+1)',
    source: 'admin_fix', reason: 'Clock was off', replacesEventId: risky, recordedByName: 'Test Admin' });
});

describe('Q393r1 list', () => {
  it('shows only own-company trips of that local_date, sorted by start, with the exact keys (red if the companyId or local_date filter is dropped)', async () => {
    const res = await adminA.get(`/api/reports/trips?date=${DAY}`);
    expect(res.status).toBe(200);
    expect(res.body.timezone).toBe(TZ);
    const list = res.body.trips as ListItem[];
    expect(list.map((t) => t.id)).toEqual([tripA1, tripA2]);
    for (const t of list) expect(Object.keys(t).sort()).toEqual(LIST_KEYS);
    expect(JSON.stringify(res.body)).not.toContain(h.ids.companyA);
    expect(list.map((t) => t.id)).not.toContain(tripB);
    expect(list.map((t) => t.id)).not.toContain(tripA3);
  });

  it('filters by bus and by driver (red if the busId or driverId filter is ignored)', async () => {
    const byBus = await adminA.get(`/api/reports/trips?date=${DAY}&busId=${h.ids.busA}`);
    expect((byBus.body.trips as ListItem[]).map((t) => t.id)).toEqual([tripA1]);
    const byDriver = await adminA.get(`/api/reports/trips?date=${DAY}&driverId=${h.ids.driverAdminA}`);
    expect((byDriver.body.trips as ListItem[]).map((t) => t.id)).toEqual([tripA2]);
    const foreignBus = await adminA.get(`/api/reports/trips?date=${DAY}&busId=${h.ids.busB}`);
    expect(foreignBus.body.trips).toEqual([]);
  });

  it('changed is set by a late_driver event and not without one (red if the changed lookup ignores the source)', async () => {
    const res = await adminA.get(`/api/reports/trips?date=${DAY}`);
    const byId = new Map((res.body.trips as ListItem[]).map((t) => [t.id, t.changed]));
    expect(byId.get(tripA2)).toBe(true);
    expect(byId.get(tripA1)).toBe(false);
  });

  it('a bad date gives 400 BAD_INPUT (red if the date check is dropped)', async () => {
    for (const q of ['', '?date=2026-3-10', '?date=2026-02-30', '?date=2026-03-10x', `?date=${DAY}&busId=a&busId=b`]) {
      const res = await adminA.get(`/api/reports/trips${q}`);
      expect(res.status, q).toBe(400);
      expect(res.body.code).toBe('BAD_INPUT');
    }
  });
});

describe('Q393r1 detail', () => {
  it('own trip: the trip and its events in time order, exact keys, no companyId (red if the reply shape changes)', async () => {
    const res = await adminA.get(`/api/reports/trips/${tripA1}`);
    expect(res.status).toBe(200);
    expect(res.body.timezone).toBe(TZ);
    expect(Object.keys(res.body.trip).sort()).toEqual(LIST_KEYS);
    const events = res.body.events as EventItem[];
    expect(events.map((e) => e.id).slice(0, 2)).toEqual([a1Depart, a1Arrive]);
    for (const e of events) expect(Object.keys(e).sort()).toEqual(EVENT_KEYS);
    expect(JSON.stringify(res.body)).not.toContain(h.ids.companyA);
  });

  it('another company\'s trip gives 404 (red if the company check on the detail is dropped)', async () => {
    const res = await adminA.get(`/api/reports/trips/${tripB}`);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('B-Only');
  });
});

describe('Q393r1 who may read and fix (R-A)', () => {
  it('a master admin who is not impersonating gets 403 "Pick a school first" on every read (red if isUnscopedMaster is not refused)', async () => {
    for (const url of [`/api/reports/trips?date=${DAY}`, `/api/reports/trips/${tripA1}`, `/api/reports/trips.csv?date=${DAY}`]) {
      const res = await master.get(url);
      expect(res.status, url).toBe(403);
      expect(res.body.message).toBe('Pick a school first');
    }
  });

  it('an impersonating master reads the school (200) but fixing gives 403 (red if isMasterAdminUser is dropped from the fix guard)', async () => {
    const list = await masterImp.get(`/api/reports/trips?date=${DAY}`);
    expect(list.status).toBe(200);
    expect((list.body.trips as ListItem[]).map((t) => t.id)).toEqual([tripA1, tripA2]);
    expect((await masterImp.get(`/api/reports/trips/${tripA1}`)).status).toBe(200);
    const fix = await masterImp.post(`/api/admin/trips/${tripA1}/events`)
      .send({ replacesEventId: a1Arrive, occurredAt: `${DAY}T12:11:00Z`, reason: 'Clock was off' });
    expect(fix.status).toBe(403);
    expect(await eventsOf(tripA1)).toHaveLength(2);
  });

  it('a driver gets 403 on reads and the fix (red if the admin role check is dropped)', async () => {
    expect((await driverA.get(`/api/reports/trips?date=${DAY}`)).status).toBe(403);
    expect((await driverA.get(`/api/reports/trips/${tripA1}`)).status).toBe(403);
    expect((await driverA.get(`/api/reports/trips.csv?date=${DAY}`)).status).toBe(403);
    const fix = await driverA.post(`/api/admin/trips/${tripA1}/events`)
      .send({ replacesEventId: a1Arrive, occurredAt: `${DAY}T12:11:00Z`, reason: 'Clock was off' });
    expect(fix.status).toBe(403);
    expect(await eventsOf(tripA1)).toHaveLength(2);
  });

  it('a Driver + Admin reads the school but fixing their OWN trip gives 403 (red if the own-trip check is dropped)', async () => {
    expect((await driverAdminA.get(`/api/reports/trips?date=${DAY}`)).status).toBe(200);
    const fix = await driverAdminA.post(`/api/admin/trips/${tripA2}/events`)
      .send({ replacesEventId: a2Late, occurredAt: `${DAY}T20:06:00Z`, reason: 'Clock was off' });
    expect(fix.status).toBe(403);
    expect(await eventsOf(tripA2)).toHaveLength(1);
  });
});

describe('Q393r1 Fix a time', () => {
  it('another company\'s trip gives 404 and adds nothing (red if the company check on the fix is dropped)', async () => {
    const res = await adminA.post(`/api/admin/trips/${tripB}/events`)
      .send({ replacesEventId: bEvent, occurredAt: `${DAY}T13:11:00Z`, reason: 'Clock was off' });
    expect(res.status).toBe(404);
    expect(await eventsOf(tripB)).toHaveLength(1);
  });

  it('a replacesEventId from another trip gives 404 (red if the same-trip check on replacesEventId is dropped)', async () => {
    const res = await adminA.post(`/api/admin/trips/${tripA1}/events`)
      .send({ replacesEventId: a2Late, occurredAt: `${DAY}T12:11:00Z`, reason: 'Clock was off' });
    expect(res.status).toBe(404);
    expect(res.body.message).toBe('Event not found');
    expect(await eventsOf(tripA1)).toHaveLength(2);
    expect(await eventsOf(tripA2)).toHaveLength(1);
  });

  it('a time on another day or in the future gives 400 TIME_OUTSIDE_TRIP (red if a fix time on another day is accepted)', async () => {
    for (const occurredAt of [`${NEXT_DAY}T12:11:00Z`, `${DAY}T04:59:00Z`, new Date(Date.now() + 3600_000).toISOString()]) {
      const res = await adminA.post(`/api/admin/trips/${tripA1}/events`)
        .send({ replacesEventId: a1Arrive, occurredAt, reason: 'Clock was off' });
      expect(res.status, occurredAt).toBe(400);
      expect(res.body.code).toBe('TIME_OUTSIDE_TRIP');
    }
    expect(await eventsOf(tripA1)).toHaveLength(2);
  });

  it('a bad body gives 400 BAD_INPUT (red if exactly one of occurredAt or remove is not required)', async () => {
    for (const body of [
      { replacesEventId: a1Arrive, reason: 'Clock was off' },
      { replacesEventId: a1Arrive, occurredAt: `${DAY}T12:11:00Z`, remove: true, reason: 'Clock was off' },
      { replacesEventId: a1Arrive, occurredAt: `${DAY}T12:11:00Z`, reason: 'no' },
    ]) {
      const res = await adminA.post(`/api/admin/trips/${tripA1}/events`).send(body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('BAD_INPUT');
    }
  });

  it('a new time adds ONE admin_fix row and the original row is identical afterwards (red if the fix updates the original row)', async () => {
    const before = await eventRow(a1Arrive);
    const res = await adminA.post(`/api/admin/trips/${tripA1}/events`)
      .send({ replacesEventId: a1Arrive, occurredAt: `${DAY}T12:11:00Z`, reason: 'Clock was off' });
    expect(res.status).toBe(201);
    const ev = res.body.event as EventItem;
    expect(Object.keys(ev).sort()).toEqual(EVENT_KEYS);
    expect(ev).toMatchObject({
      eventType: 'stop_arrive',
      placeName: 'A-Stop One',
      occurredAt: `${DAY}T12:11:00.000Z`,
      source: 'admin_fix',
      reason: 'Clock was off',
      replacesEventId: a1Arrive,
    });
    expect(ev.recordedByName).toBeTruthy();
    expect(await eventRow(a1Arrive)).toEqual(before);
    expect(await eventsOf(tripA1)).toHaveLength(3);
    const list = await adminA.get(`/api/reports/trips?date=${DAY}`);
    expect((list.body.trips as ListItem[]).find((t) => t.id === tripA1)?.changed).toBe(true);
  });

  it('remove adds a void row with the original time and place (red if remove does not add a void row)', async () => {
    const before = await eventRow(a1Depart);
    const res = await adminA.post(`/api/admin/trips/${tripA1}/events`)
      .send({ replacesEventId: a1Depart, remove: true, reason: 'Tapped by mistake' });
    expect(res.status).toBe(201);
    expect(res.body.event).toMatchObject({
      eventType: 'void',
      occurredAt: before.occurredAt.toISOString(),
      source: 'admin_fix',
      replacesEventId: a1Depart,
    });
    expect(await eventRow(a1Depart)).toEqual(before);
    expect(await eventsOf(tripA1)).toHaveLength(4);
  });
});

describe('Q393r1 CSV', () => {
  it('another company\'s trip is absent from the CSV (red if the CSV loses the companyId filter)', async () => {
    const res = await adminA.get(`/api/reports/trips.csv?date=${DAY}`);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('B-Only');
    expect(res.text).toContain('A-Stop One');
  });

  it('headers: text/csv and a filename of only the checked date; a bad date gives 400 and no file (red if the date check is dropped)', async () => {
    const ok = await adminA.get(`/api/reports/trips.csv?date=${CSV_DAY}`);
    expect(ok.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(ok.headers['content-disposition']).toBe(`attachment; filename="trips-${CSV_DAY}.csv"`);
    const bad = await adminA.get(`/api/reports/trips.csv?date=${encodeURIComponent(`${CSV_DAY}"; x=y`)}`);
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('BAD_INPUT');
    expect(bad.headers['content-disposition']).toBeUndefined();
  });

  it('escapes a place starting with = and one with a ", numbers rows, shows times in the company zone and carries no ids (red if the = escape is removed from csvCell)', async () => {
    const res = await adminA.get(`/api/reports/trips.csv?date=${CSV_DAY}`);
    expect(res.status).toBe(200);
    const lines = res.text.split('\r\n');
    expect(lines.at(-1)).toBe('');
    expect(lines[0]).toBe('"Date","Run","Bus","Driver","Route","Row","Event","Place","Time","Source","Recorded by","Reason","Corrects row","Trip status","Child check by","Child check at","Trip start","Trip end"');
    expect(lines.slice(1, -1)).toEqual([
      `"${CSV_DAY}","am","A-100","Test Driver","Test Route","1","depart_homebase",,"07:00:00","tap","Test Driver",,,"closed","Test Driver","07:50:00","07:00:00","08:00:00"`,
      `"${CSV_DAY}","am","A-100","Test Driver","Test Route","2","stop_arrive","'=SUM(1+1)","07:10:05","tap","Test Driver",,,"closed","Test Driver","07:50:00","07:00:00","08:00:00"`,
      `"${CSV_DAY}","am","A-100","Test Driver","Test Route","3","stop_arrive","'=SUM(1+1)","07:11:00","admin_fix","Test Admin","Clock was off","2","closed","Test Driver","07:50:00","07:00:00","08:00:00"`,
      `"${CSV_DAY}","am","A-100","Test Driver","Test Route","4","stop_depart","Say ""hi"" stop","07:12:00","tap","Test Driver",,,"closed","Test Driver","07:50:00","07:00:00","08:00:00"`,
    ]);
    for (const id of [tripCsv, h.ids.companyA, h.ids.driverA, h.ids.routeA, h.ids.busA]) expect(res.text).not.toContain(id);
  });

  it('a day with no trips gives just the header row', async () => {
    const res = await adminA.get('/api/reports/trips.csv?date=2026-01-01');
    expect(res.status).toBe(200);
    expect(res.text.split('\r\n').filter(Boolean)).toHaveLength(1);
  });
});

describe('Q403 trip report filter errors', () => {
  const FILTER_ERROR = { code: 'BAD_INPUT', message: 'Bad bus or driver filter' };

  it('a 65-character busId or driverId → 400 "Bad bus or driver filter" on the list AND the CSV; 64 characters is fine (red if the 64-character limit is dropped)', async () => {
    for (const path of ['/api/reports/trips', '/api/reports/trips.csv']) {
      for (const key of ['busId', 'driverId']) {
        const res = await adminA.get(`${path}?date=${DAY}&${key}=${'x'.repeat(65)}`);
        expect(res.status, `${path} ${key}`).toBe(400);
        expect(res.body).toEqual(FILTER_ERROR);
        expect(res.headers['content-disposition']).toBeUndefined();
      }
      const ok = await adminA.get(`${path}?date=${DAY}&busId=${'x'.repeat(64)}`);
      expect(ok.status, path).toBe(200);
    }
  });

  it('a repeated busId or driverId → 400 with the filter message on the list and the CSV', async () => {
    for (const path of ['/api/reports/trips', '/api/reports/trips.csv']) {
      for (const q of ['busId=a&busId=b', 'driverId=a&driverId=b']) {
        const res = await adminA.get(`${path}?date=${DAY}&${q}`);
        expect(res.status, `${path} ${q}`).toBe(400);
        expect(res.body).toEqual(FILTER_ERROR);
      }
    }
  });

  it('a bad date still gets the date message, also with a bad filter', async () => {
    for (const path of ['/api/reports/trips', '/api/reports/trips.csv']) {
      for (const q of ['date=2026-3-10', `date=2026-02-30&busId=${'x'.repeat(65)}`]) {
        const res = await adminA.get(`${path}?${q}`);
        expect(res.status, `${path} ${q}`).toBe(400);
        expect(res.body).toEqual({ code: 'BAD_INPUT', message: 'A date (YYYY-MM-DD) is required' });
      }
    }
  });

  it('an empty busId still means no filter', async () => {
    const res = await adminA.get(`/api/reports/trips?date=${DAY}&busId=`);
    expect(res.status).toBe(200);
    expect((res.body.trips as ListItem[]).map((t) => t.id)).toEqual([tripA1, tripA2]);
  });
});

describe('Q399a3 CSV bus and driver filters (T6: the CSV is what the screen shows)', () => {
  it('X-1: company A\'s CSV filtered to a company-B bus is the header only, no company-B rows (red if getTripsForCompanyDay drops eq(trips.companyId, companyId))', async () => {
    const res = await adminA.get(`/api/reports/trips.csv?date=${DAY}&busId=${h.ids.busB}`);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('B-Only');
    expect(res.text.split('\r\n').filter(Boolean)).toHaveLength(1);
  });

  it('driverId = driver A gives only driver A\'s trips; busId = bus A only that bus\'s trip (red if the CSV ignores the filters)', async () => {
    const all = await adminA.get(`/api/reports/trips.csv?date=${DAY}`);
    expect(all.text).toContain('A-Stop One');
    expect(all.text).toContain('A-Stop Two');
    const byDriver = await adminA.get(`/api/reports/trips.csv?date=${DAY}&driverId=${h.ids.driverA}`);
    expect(byDriver.status).toBe(200);
    expect(byDriver.text).toContain('A-Stop One');
    expect(byDriver.text).not.toContain('A-Stop Two');
    const byBus = await adminA.get(`/api/reports/trips.csv?date=${DAY}&busId=${h.ids.busA}`);
    expect(byBus.status).toBe(200);
    expect(byBus.text).toContain('A-Stop One');
    expect(byBus.text).not.toContain('A-Stop Two');
  });

  it('a repeated busId or driverId (not a string) gives 400 BAD_INPUT and no file', async () => {
    for (const q of [`busId=a&busId=b`, `driverId=a&driverId=b`]) {
      const res = await adminA.get(`/api/reports/trips.csv?date=${DAY}&${q}`);
      expect(res.status, q).toBe(400);
      expect(res.body.code).toBe('BAD_INPUT');
      expect(res.headers['content-disposition']).toBeUndefined();
    }
  });
});

it('the company zone is used for the day check (sanity: the seeded zone)', () => {
  expect(tripLocalDate(TZ, new Date(`${DAY}T04:59:00Z`))).toBe('2026-03-09');
});

// ---- Q393n1: the Fix a time allow-list (decision F), the duplicate fix, the
// fix cap, a real future time and no-store on the JSON replies ----
const N_DAY = '2026-03-15'; // CDT: UTC-5
const CLOCK_DAY = '2026-04-14'; // CDT: noon = 17:00Z

describe('Q393n1 Fix a time polish', () => {
  let tripN: string;
  let nTap: string;
  let nChildCheck: string;
  let nAutoClosed: string;
  let nFix: string;
  let nVoid: string;
  let tripCap: string;
  let capTap: string;

  beforeAll(async () => {
    const A = h.ids.companyA;
    tripN = await insertTrip({ companyId: A, driverId: h.ids.driverA, routeId: h.ids.routeA, localDate: N_DAY, run: 'am',
      startedAt: `${N_DAY}T12:00:00Z` });
    nTap = await insertEvent(tripN, A, { eventType: 'stop_arrive', occurredAt: `${N_DAY}T12:10:00Z`, placeName: 'A-Stop N' });
    nChildCheck = await insertEvent(tripN, A, { eventType: 'children_checked', occurredAt: `${N_DAY}T12:50:00Z` });
    nAutoClosed = await insertEvent(tripN, A, { eventType: 'auto_closed', occurredAt: `${N_DAY}T12:55:00Z` });
    nFix = await insertEvent(tripN, A, { eventType: 'stop_arrive', occurredAt: `${N_DAY}T12:11:00Z`, placeName: 'A-Stop N',
      source: 'admin_fix', reason: 'Clock was off', replacesEventId: nTap });
    nVoid = await insertEvent(tripN, A, { eventType: 'void', occurredAt: `${N_DAY}T12:10:00Z`, source: 'admin_fix',
      reason: 'Tapped by mistake', replacesEventId: nTap });

    tripCap = await insertTrip({ companyId: A, driverId: h.ids.driverA, routeId: h.ids.routeA, localDate: N_DAY, run: 'pm',
      startedAt: `${N_DAY}T20:00:00Z` });
    capTap = await insertEvent(tripCap, A, { eventType: 'stop_arrive', occurredAt: `${N_DAY}T20:10:00Z` });
    await h.db.insert(tripEvents).values(Array.from({ length: 100 }, (_, i) => ({
      tripId: tripCap,
      companyId: A,
      eventType: 'stop_arrive',
      occurredAt: new Date(Date.parse(`${N_DAY}T20:11:00Z`) + i * 1000),
      source: 'admin_fix',
      reason: 'Seeded',
      replacesEventId: capTap,
    })));
  });

  const fixN = (replacesEventId: string, body: { occurredAt?: string; remove?: true } = { occurredAt: `${N_DAY}T12:12:00Z` }) =>
    adminA.post(`/api/admin/trips/${tripN}/events`).send({ replacesEventId, reason: 'Clock was off', ...body });

  it.each([
    ['the child check (children_checked)', () => nChildCheck],
    ['an office close (auto_closed)', () => nAutoClosed],
    ['a void row', () => nVoid],
  ] as const)('%s gives 409 NOT_FIXABLE and adds nothing (red if the FIXABLE_EVENT_TYPES allow-list is dropped)', async (_what, id) => {
    const before = (await eventsOf(tripN)).length;
    const res = await fixN(id());
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ code: 'NOT_FIXABLE', message: "This event can't be changed" });
    expect(await eventsOf(tripN)).toHaveLength(before);
  });

  it('an admin_fix row of a fixable type gives 409 NOT_FIXABLE (red if the admin_fix source refusal is dropped)', async () => {
    const before = (await eventsOf(tripN)).length;
    const res = await fixN(nFix);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NOT_FIXABLE');
    expect(await eventsOf(tripN)).toHaveLength(before);
  });

  it('the same fix twice writes one row; the second reply is 200 with the same event (red if the duplicate check is dropped)', async () => {
    const first = await fixN(nTap, { occurredAt: `${N_DAY}T12:13:00Z` });
    expect(first.status).toBe(201);
    const again = await fixN(nTap, { occurredAt: `${N_DAY}T12:13:00Z` });
    expect(again.status).toBe(200);
    expect(again.body.event).toEqual(first.body.event);
    const rows = (await eventsOf(tripN)).filter((e) => e.replacesEventId === nTap && e.occurredAt.toISOString() === `${N_DAY}T12:13:00.000Z`);
    expect(rows).toHaveLength(1);
    // Re-fixing the same ORIGINAL with another time is still allowed.
    expect((await fixN(nTap, { occurredAt: `${N_DAY}T12:14:00Z` })).status).toBe(201);
  });

  it('the same remove twice writes one void row (red if the duplicate check is dropped)', async () => {
    const tap2 = await insertEvent(tripN, h.ids.companyA, { eventType: 'stop_depart', occurredAt: `${N_DAY}T12:20:00Z` });
    const first = await fixN(tap2, { remove: true });
    expect(first.status).toBe(201);
    const again = await fixN(tap2, { remove: true });
    expect(again.status).toBe(200);
    expect(again.body.event.id).toBe(first.body.event.id);
    expect((await eventsOf(tripN)).filter((e) => e.replacesEventId === tap2)).toHaveLength(1);
  });

  it('a trip with 100 office fixes gives 409 TOO_MANY and no row (red if the admin_fix cap is dropped)', async () => {
    const before = (await eventsOf(tripCap)).length;
    const res = await adminA.post(`/api/admin/trips/${tripCap}/events`)
      .send({ replacesEventId: capTap, occurredAt: `${N_DAY}T20:30:00Z`, reason: 'Clock was off' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ code: 'TOO_MANY', message: 'Too many fixes on this trip' });
    expect(await eventsOf(tripCap)).toHaveLength(before);
  });

  it('with the clock at noon on the trip day, a time 60 s ahead gives 400 TIME_OUTSIDE_TRIP (red if at > now is dropped from the fix time check)', async () => {
    const A = h.ids.companyA;
    const tripClock = await insertTrip({ companyId: A, driverId: h.ids.driverA, routeId: h.ids.routeA, localDate: CLOCK_DAY,
      run: 'am', startedAt: `${CLOCK_DAY}T16:00:00Z` });
    const tap = await insertEvent(tripClock, A, { eventType: 'stop_arrive', occurredAt: `${CLOCK_DAY}T16:30:00Z` });
    const noon = new Date(`${CLOCK_DAY}T17:00:00Z`);
    expect(tripLocalDate(TZ, noon)).toBe(CLOCK_DAY);
    expect(tripLocalDate(TZ, new Date(noon.getTime() + 60_000))).toBe(CLOCK_DAY);
    // Its own login: a request under the fake clock saves this session with
    // an expiry in the past, so no other test may use it afterwards.
    const adminClock = await h.loginAs('adminA');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(noon);
      const res = await adminClock.post(`/api/admin/trips/${tripClock}/events`)
        .send({ replacesEventId: tap, occurredAt: new Date(noon.getTime() + 60_000).toISOString(), reason: 'Clock was off' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('TIME_OUTSIDE_TRIP');
      // The same day before now is fine (the check is "future", not "day").
      const ok = await adminClock.post(`/api/admin/trips/${tripClock}/events`)
        .send({ replacesEventId: tap, occurredAt: new Date(noon.getTime() - 60_000).toISOString(), reason: 'Clock was off' });
      expect(ok.status).toBe(201);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the JSON list and detail replies carry Cache-Control: no-store (red if no-store is dropped from either)', async () => {
    const list = await adminA.get(`/api/reports/trips?date=${N_DAY}`);
    expect(list.status).toBe(200);
    expect(list.headers['cache-control']).toBe('no-store');
    const detail = await adminA.get(`/api/reports/trips/${tripN}`);
    expect(detail.status).toBe(200);
    expect(detail.headers['cache-control']).toBe('no-store');
  });
});

// ---- Q393p1 (decision G): correct a time again; effective trip times ----
const P_DAY = '2026-03-25'; // CDT: UTC-5

describe('Q393p1 correct a time again', () => {
  let tripP: string;
  let pDepart: string;
  let pArrive: string;
  let pLeave: string;

  beforeAll(async () => {
    const A = h.ids.companyA;
    tripP = await insertTrip({ companyId: A, driverId: h.ids.driverA, routeId: h.ids.routeA, localDate: P_DAY, run: 'am',
      startedAt: `${P_DAY}T12:00:00Z` });
    pDepart = await insertEvent(tripP, A, { eventType: 'depart_homebase', occurredAt: `${P_DAY}T12:00:00Z` });
    pArrive = await insertEvent(tripP, A, { eventType: 'stop_arrive', occurredAt: `${P_DAY}T12:10:00Z`, placeName: 'A-Stop P' });
    pLeave = await insertEvent(tripP, A, { eventType: 'stop_depart', occurredAt: `${P_DAY}T12:12:00Z`, placeName: 'A-Stop P' });
  });

  const fixP = (replacesEventId: string, body: { occurredAt?: string; remove?: true }) =>
    adminA.post(`/api/admin/trips/${tripP}/events`).send({ replacesEventId, reason: 'Clock was off', ...body });
  const fixesOf = async (originalId: string) => (await eventsOf(tripP)).filter((e) => e.replacesEventId === originalId);

  it('fix T1, fix T2, then T1 again: three 201s and three fix rows (red if the duplicate check matches any earlier fix)', async () => {
    const t1 = `${P_DAY}T12:11:00Z`;
    const t2 = `${P_DAY}T12:09:00Z`;
    expect((await fixP(pArrive, { occurredAt: t1 })).status).toBe(201);
    expect((await fixP(pArrive, { occurredAt: t2 })).status).toBe(201);
    expect((await fixP(pArrive, { occurredAt: t1 })).status).toBe(201);
    expect(await fixesOf(pArrive)).toHaveLength(3);
    // The same as the NEWEST fix is still a duplicate: 200, nothing written.
    const again = await fixP(pArrive, { occurredAt: t1 });
    expect(again.status).toBe(200);
    expect(await fixesOf(pArrive)).toHaveLength(3);
  });

  it('remove, fix T3, remove again: three 201s and two voids (red if the duplicate check matches any earlier fix)', async () => {
    expect((await fixP(pLeave, { remove: true })).status).toBe(201);
    expect((await fixP(pLeave, { occurredAt: `${P_DAY}T12:13:00Z` })).status).toBe(201);
    expect((await fixP(pLeave, { remove: true })).status).toBe(201);
    const fixes = await fixesOf(pLeave);
    expect(fixes).toHaveLength(3);
    expect(fixes.filter((e) => e.eventType === 'void')).toHaveLength(2);
    // A remove when the newest is already a remove: 200, nothing written.
    expect((await fixP(pLeave, { remove: true })).status).toBe(200);
    expect(await fixesOf(pLeave)).toHaveLength(3);
  });

  it('after two depart_homebase fixes, the list and detail startedAt are the NEWEST fix time; the trips row is unchanged (red if toTripListItem uses the trips row times)', async () => {
    const before = (await h.db.select().from(trips).where(eq(trips.id, tripP)))[0];
    expect((await fixP(pDepart, { occurredAt: `${P_DAY}T11:50:00Z` })).status).toBe(201);
    expect((await fixP(pDepart, { occurredAt: `${P_DAY}T11:55:00Z` })).status).toBe(201);
    const want = `${P_DAY}T11:55:00.000Z`;
    const list = await adminA.get(`/api/reports/trips?date=${P_DAY}`);
    expect(list.status).toBe(200);
    const item = (list.body.trips as ListItem[]).find((t) => t.id === tripP);
    expect(item?.startedAt).toBe(want);
    expect(item?.changed).toBe(true);
    const detail = await adminA.get(`/api/reports/trips/${tripP}`);
    expect((detail.body.trip as ListItem).startedAt).toBe(want);
    // The CSV's Trip start is the same newest fix (06:55 CDT), Trip end the row (08:00).
    const csv = await adminA.get(`/api/reports/trips.csv?date=${P_DAY}`);
    const rows = csv.text.split('\r\n').filter(Boolean).slice(1);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.endsWith(',"06:55:00","08:00:00"')).toBe(true);
    expect((await h.db.select().from(trips).where(eq(trips.id, tripP)))[0]).toEqual(before);
  });
});
