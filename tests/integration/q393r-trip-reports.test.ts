// Q393r1: the office trip reports (list, detail, Fix a time, CSV). Real HTTP
// + real Postgres. Each title names the guard whose deletion turns it red; a
// company-B trip on the same day is seeded so the tenant clauses are reachable.
import { describe, it, expect, beforeAll } from 'vitest';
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
  // 5 logins (MAX_LOGINS_PER_FILE is 8).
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
    expect(lines[0]).toBe('"Date","Run","Bus","Driver","Route","Row","Event","Place","Time","Source","Recorded by","Reason","Corrects row","Trip status","Child check by","Child check at"');
    expect(lines.slice(1, -1)).toEqual([
      `"${CSV_DAY}","am","A-100","Test Driver","Test Route","1","depart_homebase",,"07:00:00","tap","Test Driver",,,"closed","Test Driver","07:50:00"`,
      `"${CSV_DAY}","am","A-100","Test Driver","Test Route","2","stop_arrive","'=SUM(1+1)","07:10:05","tap","Test Driver",,,"closed","Test Driver","07:50:00"`,
      `"${CSV_DAY}","am","A-100","Test Driver","Test Route","3","stop_arrive","'=SUM(1+1)","07:11:00","admin_fix","Test Admin","Clock was off","2","closed","Test Driver","07:50:00"`,
      `"${CSV_DAY}","am","A-100","Test Driver","Test Route","4","stop_depart","Say ""hi"" stop","07:12:00","tap","Test Driver",,,"closed","Test Driver","07:50:00"`,
    ]);
    for (const id of [tripCsv, h.ids.companyA, h.ids.driverA, h.ids.routeA, h.ids.busA]) expect(res.text).not.toContain(id);
  });

  it('a day with no trips gives just the header row', async () => {
    const res = await adminA.get('/api/reports/trips.csv?date=2026-01-01');
    expect(res.status).toBe(200);
    expect(res.text.split('\r\n').filter(Boolean)).toHaveLength(1);
  });
});

it('the company zone is used for the day check (sanity: the seeded zone)', () => {
  expect(tripLocalDate(TZ, new Date(`${DAY}T04:59:00Z`))).toBe('2026-03-09');
});
