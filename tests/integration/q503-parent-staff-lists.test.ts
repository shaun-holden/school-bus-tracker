// Q503: three staff lists are closed to a parent, before anything is read:
//  - GET /api/driver-names                     → 403 "Unauthorized - staff only"
//  - GET /api/routes/:routeId/completed-stops  → 403 "Unauthorized - staff only"
//  - GET /api/schools                          → 200 [] (as GET /api/buses, Q390)
// The same school's driver and admin still get their rows (each list is first
// checked to hold rows). Plus Q502: PUT /api/driver/profile answers a body that
// fails updateDriverProfileSchema with 400 (safeIssues), and the row is
// unchanged; a good phone still saves.
// Real HTTP + real Postgres. Logins: 3 (cap 8). The profile phone is put back.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { routeStopCompletions, schools, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const STAFF_ONLY = { message: 'Unauthorized - staff only' };

let parent: Agent;
let driver: Agent;
let admin: Agent;
let phoneBefore: string | null = null;

beforeAll(async () => {
  parent = await h.loginAs('parentA');
  driver = await h.loginAs('driverA');
  admin = await h.loginAs('adminA');
  // One stop of routeA completed now, so today's completed-stops list has a row.
  const now = new Date();
  await h.db.insert(routeStopCompletions).values({
    companyId: h.ids.companyA, routeStopId: h.ids.stopA1, routeId: h.ids.routeA, driverId: h.ids.driverA,
    completionDate: now, arrivedAt: now, stopSequence: 1, run: 'am',
  });
  const [me] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
  phoneBefore = me.phone ?? null;
});

afterAll(async () => {
  await h.db.update(users).set({ phone: phoneBefore }).where(eq(users.id, h.ids.driverA));
});

describe('Q503 pre-check: each list holds company-A rows', () => {
  it('company A has a school, an active driver and a completed stop today on routeA', async () => {
    expect((await h.db.select().from(schools).where(eq(schools.companyId, h.ids.companyA))).length).toBeGreaterThan(0);
    const [d] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
    expect(d).toMatchObject({ role: 'driver', companyId: h.ids.companyA });
    expect((await h.db.select().from(routeStopCompletions).where(eq(routeStopCompletions.routeId, h.ids.routeA))).length).toBeGreaterThan(0);
  });
});

describe('Q503 a parent is refused on the three staff lists', () => {
  it("GET /api/driver-names: 403 staff only (red if the parent check is removed)", async () => {
    const res = await parent.get('/api/driver-names');
    expect(res.status).toBe(403);
    expect(res.body).toEqual(STAFF_ONLY);
  });

  it('GET /api/routes/:routeId/completed-stops: 403 staff only (red if the parent check is removed)', async () => {
    const res = await parent.get(`/api/routes/${h.ids.routeA}/completed-stops`);
    expect(res.status).toBe(403);
    expect(res.body).toEqual(STAFF_ONLY);
  });

  it('GET /api/schools: 200 [] (red if the parent check is removed)', async () => {
    const res = await parent.get('/api/schools');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

describe("Q503 the same school's driver and admin still get their rows", () => {
  it.each([['driver'], ['admin']] as const)('%s: driver names include driverA', async (who) => {
    const res = await (who === 'driver' ? driver : admin).get('/api/driver-names');
    expect(res.status).toBe(200);
    expect((res.body as { id: string }[]).map((d) => d.id)).toContain(h.ids.driverA);
  });

  it.each([['driver'], ['admin']] as const)("%s: today's completed stops of routeA", async (who) => {
    const res = await (who === 'driver' ? driver : admin).get(`/api/routes/${h.ids.routeA}/completed-stops`);
    expect(res.status).toBe(200);
    expect((res.body as { routeStopId: string }[]).map((c) => c.routeStopId)).toContain(h.ids.stopA1);
  });

  it.each([['driver'], ['admin']] as const)('%s: the school list includes schoolA', async (who) => {
    const res = await (who === 'driver' ? driver : admin).get('/api/schools');
    expect(res.status).toBe(200);
    expect((res.body as { id: string }[]).map((s) => s.id)).toContain(h.ids.schoolA);
  });
});

describe('Q502 PUT /api/driver/profile: a bad body is a 400', () => {
  it('a short phone → 400 with the safe issues, and the row is unchanged (red if the 400 is taken out)', async () => {
    const res = await driver.put('/api/driver/profile').send({ phone: '123' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Invalid profile data');
    expect(Array.isArray(res.body.details)).toBe(true);
    expect(JSON.stringify(res.body.details)).toContain('phone');
    expect(JSON.stringify(res.body)).not.toContain('123');
    const [d] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
    expect(d.phone ?? null).toBe(phoneBefore);
  });

  it('a good phone still saves', async () => {
    const res = await driver.put('/api/driver/profile').send({ phone: '5550100503' });
    expect(res.status).toBe(200);
    const [d] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
    expect(d.phone).toBe('5550100503');
  });
});
