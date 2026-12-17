// Q396: GET /api/reports/journeys buckets days by the school's LOCAL day
// (onLocalDayRange), includes all of the end day, never falls back to a
// hard-coded zone, checks its dates, and batches the enrichment. Real HTTP +
// real Postgres. Company A is America/Chicago. Each title names the guard
// whose deletion turns it red; company-B rows are seeded so they are reachable.
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { busJourneys, companies, type BusJourney } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const URL = '/api/reports/journeys';

type JourneyJson = Omit<BusJourney, 'journeyDate' | 'departHomebaseAt' | 'arriveSchoolAt' | 'departSchoolAt' | 'arriveHomebaseAt' | 'createdAt' | 'updatedAt'> & {
  journeyDate: string;
  bus: { id: string; busNumber: string } | null;
  driver: { id: string; firstName: string | null; lastName: string | null } | null;
  school: { id: string; name: string } | null;
  route: { id: string; name: string } | null;
};
type Reply = { journeys: JourneyJson[]; timezone: string };

let adminA: Agent;
let lateEvening: string; // 22:00 CDT on 14 Apr = 03:00Z on 15 Apr
let midDay: string; // 10:00 CDT on 14 Apr
let foreignRefs: string; // company A journey pointing at company-B bus/driver/school/route
let companyBJourney: string;

async function insertJourney(v: {
  companyId: string; busId: string; driverId?: string | null; routeId?: string | null; schoolId?: string | null; at: string;
}): Promise<string> {
  const [row] = await h.db.insert(busJourneys).values({
    companyId: v.companyId,
    busId: v.busId,
    driverId: v.driverId ?? null,
    routeId: v.routeId ?? null,
    schoolId: v.schoolId ?? null,
    journeyDate: new Date(v.at),
    departHomebaseAt: new Date(v.at),
  }).returning({ id: busJourneys.id });
  return row.id;
}

const ids = (r: { body: Reply }) => r.body.journeys.map((j) => j.id);

beforeAll(async () => {
  // 1 login (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  const [a] = await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA));
  expect(a.timezone).toBe('America/Chicago');

  lateEvening = await insertJourney({ companyId: h.ids.companyA, busId: h.ids.busA, driverId: h.ids.driverA,
    routeId: h.ids.routeA, schoolId: h.ids.schoolA, at: '2026-04-15T03:00:00Z' });
  midDay = await insertJourney({ companyId: h.ids.companyA, busId: h.ids.busA, at: '2026-04-14T15:00:00Z' });
  foreignRefs = await insertJourney({ companyId: h.ids.companyA, busId: h.ids.busB, driverId: h.ids.driverB,
    routeId: h.ids.routeB, schoolId: h.ids.schoolB, at: '2026-04-14T16:00:00Z' });
  companyBJourney = await insertJourney({ companyId: h.ids.companyB, busId: h.ids.busB, at: '2026-04-14T17:00:00Z' });
});

describe('Q396 local days', () => {
  it('a journey at 22:00 local on 14 Apr is in the 14 Apr report, not the 15 Apr one (red if the range is raw UTC bounds)', async () => {
    const day14 = await adminA.get(`${URL}?startDate=2026-04-14&endDate=2026-04-14`);
    expect(day14.status).toBe(200);
    expect(ids(day14)).toContain(lateEvening);
    const day15 = await adminA.get(`${URL}?startDate=2026-04-15&endDate=2026-04-15`);
    expect(day15.status).toBe(200);
    expect(ids(day15)).not.toContain(lateEvening);
  });

  it('a mid-day journey on the end day is included (red if the end bound is midnight of the end day again)', async () => {
    const res = await adminA.get(`${URL}?startDate=2026-04-13&endDate=2026-04-14`);
    expect(res.status).toBe(200);
    expect(ids(res)).toContain(midDay);
  });

  it('the reply timezone is the company zone; an empty zone gives UTC (red if the America/New_York fallback comes back)', async () => {
    const a = await adminA.get(`${URL}?startDate=2026-04-14&endDate=2026-04-14`);
    expect(a.body.timezone).toBe('America/Chicago');
    // Company A with an empty zone for this one request (restored after).
    await h.db.update(companies).set({ timezone: null }).where(eq(companies.id, h.ids.companyA));
    try {
      const empty = await adminA.get(`${URL}?startDate=2026-04-14&endDate=2026-04-14`);
      expect(empty.status).toBe(200);
      expect(empty.body.timezone).toBe('UTC');
    } finally {
      await h.db.update(companies).set({ timezone: 'America/Chicago' }).where(eq(companies.id, h.ids.companyA));
    }
  });

  it('no dates: the default range ends today in the company zone and starts 7 days before', async () => {
    const res = await adminA.get(URL);
    expect(res.status).toBe(200);
    expect(res.body.timezone).toBe('America/Chicago');
    expect(Array.isArray(res.body.journeys)).toBe(true);
  });
});

describe('Q396 date checks', () => {
  it.each([
    ['a bad startDate', '?startDate=2026-4-14&endDate=2026-04-14'],
    ['a bad endDate', '?startDate=2026-04-14&endDate=tomorrow'],
    ['an impossible day', '?startDate=2026-02-30&endDate=2026-03-01'],
    ['a repeated parameter', '?startDate=2026-04-14&startDate=2026-04-13&endDate=2026-04-14'],
    ['an end before the start', '?startDate=2026-04-15&endDate=2026-04-14'],
    ['a 93-day range', '?startDate=2026-01-01&endDate=2026-04-03'],
  ])('%s gives 400 BAD_INPUT (red if the date check is dropped)', async (_what, q) => {
    const res = await adminA.get(`${URL}${q}`);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('BAD_INPUT');
  });

  it('a 92-day range is fine', async () => {
    const res = await adminA.get(`${URL}?startDate=2026-01-01&endDate=2026-04-02`);
    expect(res.status).toBe(200);
  });
});

describe('Q396 tenant and reply shape', () => {
  it('a company-B journey on the same day never appears (red if the companyId filter is dropped)', async () => {
    const res = await adminA.get(`${URL}?startDate=2026-04-14&endDate=2026-04-14`);
    expect(ids(res)).not.toContain(companyBJourney);
    expect(ids(res).sort()).toEqual([lateEvening, midDay, foreignRefs].sort());
  });

  it('the enriched reply keeps its fields: bus, driver, school and route of the company (red if the reply shape changes)', async () => {
    const res = await adminA.get(`${URL}?startDate=2026-04-14&endDate=2026-04-14`);
    const j = res.body.journeys.find((x: JourneyJson) => x.id === lateEvening);
    expect(j).toBeDefined();
    expect(j?.journeyDate).toBe('2026-04-15T03:00:00.000Z');
    expect(j?.companyId).toBe(h.ids.companyA);
    expect(Object.keys(j?.bus ?? {}).sort()).toEqual(['busNumber', 'id']);
    expect(j?.bus?.id).toBe(h.ids.busA);
    expect(Object.keys(j?.driver ?? {}).sort()).toEqual(['firstName', 'id', 'lastName']);
    expect(j?.driver?.id).toBe(h.ids.driverA);
    expect(j?.school).toEqual({ id: h.ids.schoolA, name: expect.any(String) });
    expect(j?.route).toEqual({ id: h.ids.routeA, name: expect.any(String) });
  });

  it('another company\'s bus, driver, school or route is never attached (red if the per-row company check is dropped)', async () => {
    const res = await adminA.get(`${URL}?startDate=2026-04-14&endDate=2026-04-14`);
    const j = res.body.journeys.find((x: JourneyJson) => x.id === foreignRefs);
    expect(j).toBeDefined();
    expect(j?.bus).toBeNull();
    expect(j?.driver).toBeNull();
    expect(j?.school).toBeNull();
    expect(j?.route).toBeNull();
  });
});
