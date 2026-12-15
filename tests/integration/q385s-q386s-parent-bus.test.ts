// Q385s: GET /api/parent/children-buses shows an on_route bus whose
// lastUpdated is more than 2 minutes old as idle with no speed (response
// only; lat/lng and lastUpdated kept; other statuses untouched; the stored
// row never changes).
// Q386s: the same bus object carries driverFirstName: the first name of the
// bus's driver, only when that driver is a driver of the BUS's company.
// Q387 skip points: the E1 "stop not on route" and E4 "off duty" refusals
// write the ids-only skip line (the handler half of Q387; the helper itself
// is pinned in tests/q387-parent-skip-log.test.ts, which has no database).
// Real HTTP + real Postgres. 2 logins (MAX_LOGINS_PER_FILE is 8).
// Seed: parentA's studentA rides routeA; busA (company A) is driverA's bus.
//
// Each title names the clause whose deletion (or change) turns it red.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { buses, users } from '@shared/schema';
import { STALE_BUS_MS, staleBusView, resetParentSkipLog } from '../../server/pushEvents';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let parentA: Agent;
let driverA: Agent;

type BusView = {
  id: string; status: string | null; speed: string | null;
  latitude: string | null; longitude: string | null; lastUpdated: string | null;
  driverFirstName: string | null;
};
type ChildBus = { student: { id: string }; bus: BusView | null };

const busRow = async (id: string) => (await h.db.select().from(buses).where(eq(buses.id, id)))[0];
const minsAgo = (m: number) => new Date(Date.now() - m * 60_000);

async function setBusA(values: Partial<typeof buses.$inferInsert>): Promise<void> {
  await h.db.update(buses).set({ currentRouteId: h.ids.routeA, ...values }).where(eq(buses.id, h.ids.busA));
}

async function busAView(): Promise<BusView> {
  const res = await parentA.get('/api/parent/children-buses');
  expect(res.status).toBe(200);
  const row = (res.body as ChildBus[]).find((c) => c.student.id === h.ids.studentA);
  expect(row?.bus?.id).toBe(h.ids.busA);
  return row!.bus!;
}

beforeAll(async () => {
  parentA = await h.loginAs('parentA');
  driverA = await h.loginAs('driverA');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Q385s stale bus guard (parent children-buses)', () => {
  it('on_route, lastUpdated 3 min ago → status idle and speed null, lat/lng and lastUpdated kept (red if the stale guard is removed)', async () => {
    const at = minsAgo(3);
    await setBusA({ status: 'on_route', speed: '25.00', currentLatitude: '41.50000000', currentLongitude: '-87.60000000', lastUpdated: at });
    const bus = await busAView();
    expect(bus.status).toBe('idle');
    expect(bus.speed).toBeNull();
    expect(bus.latitude).toBe('41.50000000');
    expect(bus.longitude).toBe('-87.60000000');
    expect(new Date(bus.lastUpdated as string).getTime()).toBe(at.getTime());
  });

  it('on_route, lastUpdated 1 min ago → unchanged (red if the 2-minute window is dropped)', async () => {
    await setBusA({ status: 'on_route', speed: '25.00', lastUpdated: minsAgo(1) });
    const bus = await busAView();
    expect(bus.status).toBe('on_route');
    expect(bus.speed).toBe('25.00');
  });

  it('maintenance, lastUpdated 3 min ago → unchanged (red if the guard touches any status but on_route)', async () => {
    await setBusA({ status: 'maintenance', speed: '5.00', lastUpdated: minsAgo(3) });
    const bus = await busAView();
    expect(bus.status).toBe('maintenance');
    expect(bus.speed).toBe('5.00');
  });

  it('the stored bus row is unchanged after the call (red if the guard writes the bus)', async () => {
    const at = minsAgo(3);
    await setBusA({ status: 'on_route', speed: '25.00', lastUpdated: at });
    await busAView();
    const row = await busRow(h.ids.busA);
    expect(row.status).toBe('on_route');
    expect(row.speed).toBe('25.00');
    expect(row.lastUpdated?.getTime()).toBe(at.getTime());
  });

  it('staleBusView edge: exactly 2 min is still live, 2 min + 1 ms is idle, a missing lastUpdated is idle (red if `>` becomes `>=` or the window changes)', () => {
    const now = Date.UTC(2026, 11, 15, 12, 0, 0);
    const bus = (age: number | null) => ({ status: 'on_route' as string | null, speed: '12' as string | null, lastUpdated: age === null ? null : new Date(now - age) });
    expect(STALE_BUS_MS).toBe(120_000);
    expect(staleBusView(bus(STALE_BUS_MS), now)).toEqual({ status: 'on_route', speed: '12' });
    expect(staleBusView(bus(STALE_BUS_MS + 1), now)).toEqual({ status: 'idle', speed: null });
    expect(staleBusView(bus(null), now)).toEqual({ status: 'idle', speed: null });
    expect(staleBusView({ status: 'emergency', speed: '0', lastUpdated: null }, now)).toEqual({ status: 'emergency', speed: '0' });
  });
});

describe('Q386s driver first name on the parent bus card', () => {
  it('the bus\'s driver is in the bus\'s company → driverFirstName is the first name only, no last name or email anywhere in the bus object', async () => {
    await setBusA({ driverId: h.ids.driverA, status: 'on_route', lastUpdated: new Date() });
    const [d] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
    const bus = await busAView();
    expect(bus.driverFirstName).toBe(d.firstName);
    const text = JSON.stringify(bus);
    expect(text).not.toContain(d.lastName as string);
    expect(text).not.toContain('@');
    expect(text).not.toContain(h.ids.driverA);
  });

  it('a driver of ANOTHER company seeded on the bus → driverFirstName null (red if the bus-company check on the driver is removed)', async () => {
    await setBusA({ driverId: h.ids.driverB, status: 'on_route', lastUpdated: new Date() });
    const bus = await busAView();
    expect(bus.driverFirstName).toBeNull();
    const [b] = await h.db.select().from(users).where(eq(users.id, h.ids.driverB));
    expect(JSON.stringify(bus)).not.toContain(b.firstName as string);
  });

  it('no driver on the bus → driverFirstName null', async () => {
    await setBusA({ driverId: null, status: 'idle', lastUpdated: new Date() });
    const bus = await busAView();
    expect(bus.driverFirstName).toBeNull();
  });
});

describe('Q387 skip points write the ids-only line', () => {
  beforeEach(() => {
    resetParentSkipLog();
  });

  const skipLines = (spy: ReturnType<typeof vi.spyOn>) =>
    spy.mock.calls.filter((c: unknown[]) => c[0] === 'Parent alert skipped').map((c: unknown[]) => c[1]);

  it('E1: a stop that isn\'t on the driver\'s route → 404 and one E1 no_stop line (red if the E1 no_stop call is removed)', async () => {
    await h.db.update(users).set({ isOnDuty: true, assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const res = await driverA.post('/api/driver/mark-stop-completed').send({ routeStopId: h.ids.stopB1, routeId: h.ids.routeA });
    expect(res.status).toBe(404);
    expect(skipLines(log)).toEqual([
      { event: 'E1', reason: 'no_stop', companyId: h.ids.companyA, routeId: h.ids.routeA, studentId: null, busId: null },
    ]);
  });

  it('E4: an off-duty driver marking attendance → 400 and one E4 not_on_duty line (red if the E4 not_on_duty call is removed)', async () => {
    await h.db.update(users).set({ isOnDuty: false }).where(eq(users.id, h.ids.driverA));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const res = await driverA.post('/api/student-attendance').send({ studentId: h.ids.studentA, status: 'present' });
    expect(res.status).toBe(400);
    const lines = skipLines(log);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ event: 'E4', reason: 'not_on_duty', companyId: h.ids.companyA, studentId: null, busId: null });
  });
});
