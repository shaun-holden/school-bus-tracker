// Q416: GET /api/driver/trips/current sends `today`, the school's calendar day
// in the caller's company zone, on both branches (no trip, open trip). Company
// A is America/Chicago. The clock is faked to 03:00 UTC, when Chicago is still
// on the previous day, so a UTC day would differ. Real HTTP + real Postgres.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { trips, tripEvents, users } from '@shared/schema';
import { tripLocalDate } from '../../server/tripDay';
import { useIntegrationHarness, type Agent } from './harness';
import { storage } from '../../server/storage';

const h = useIntegrationHarness();
const TZ = 'America/Chicago';
const CURRENT = '/api/driver/trips/current';

let driverA: Agent;

// Today at 03:00 UTC: Chicago (UTC-6) is still on yesterday's date.
function threeAmUtcToday(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 3, 0, 0));
}

beforeAll(async () => {
  driverA = await h.loginAs('driverA');
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await h.db.delete(tripEvents);
  await h.db.delete(trips);
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null }).where(eq(users.id, h.ids.driverA));
});

describe('Q416 trips/current today', () => {
  it('no trip: today is the company-zone day, not the UTC day (red if trips/current drops today or uses the server\'s UTC day)', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: threeAmUtcToday() });
    const chicago = tripLocalDate(TZ);
    const utc = new Date().toISOString().slice(0, 10);
    expect(chicago).not.toBe(utc);

    const res = await driverA.get(CURRENT);
    expect(res.status).toBe(200);
    expect(res.body.trip).toBeNull();
    expect(res.body.today).toBe(chicago);
  });

  it('open trip: today is the company-zone day too (red if the open-trip branch drops today or uses the UTC day)', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: threeAmUtcToday() });
    const chicago = tripLocalDate(TZ);
    await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date() }).where(eq(users.id, h.ids.driverA));
    await h.db.insert(trips).values({
      companyId: h.ids.companyA,
      driverId: h.ids.driverA,
      routeId: h.ids.routeA,
      run: 'pm',
      localDate: chicago,
      startedAt: new Date(Date.now() - 60_000),
    });

    const res = await driverA.get(CURRENT);
    expect(res.status).toBe(200);
    expect(res.body.trip).not.toBeNull();
    expect(res.body.today).toBe(chicago);
    expect(res.body.today).not.toBe(new Date().toISOString().slice(0, 10));
  });

  it('Q421: open trip: one request reads the company once (red if the open-trip branch reads the company again)', async () => {
    const chicago = tripLocalDate(TZ);
    await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date() }).where(eq(users.id, h.ids.driverA));
    await h.db.insert(trips).values({
      companyId: h.ids.companyA,
      driverId: h.ids.driverA,
      routeId: h.ids.routeA,
      run: 'am',
      localDate: chicago,
      startedAt: new Date(Date.now() - 60_000),
    });
    const getCompany = vi.spyOn(storage, 'getCompanyById');

    const res = await driverA.get(CURRENT);
    expect(res.status).toBe(200);
    expect(res.body.trip).not.toBeNull();
    expect(res.body.today).toBe(chicago);
    expect(getCompany).toHaveBeenCalledTimes(1);
  });
});
