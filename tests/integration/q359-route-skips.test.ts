// Q359: an admin marks a whole route as not running for a company-local date
// or range (POST/GET/DELETE /api/route-skips). The route's families get one
// notice + one push (data { type: 'alert' }); a cancel of a current or
// upcoming skip sends a "back on" notice + push; an ended one is refused.
// Parents (links only) and drivers read their skips; a skip never blocks
// the driver. Real HTTP + real Postgres; the push sender is the integration
// mock. The foreign rows (company B's route, skip and parent; another route's
// parent) are seeded and asserted reachable (checklist X-1/X-2).
//
// Each title names the guard clause whose deletion turns it red.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { companies, parentChildLinks, parentNotifications, routeSkips, routes, students, users } from '@shared/schema';
import { pushService } from '../../server/pushService';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const SKIPS = '/api/route-skips';
const PARENT_A3_EMAIL = 'q359-parent-a3@sbt.test';

type SkipDto = {
  id: string; routeId: string; routeName: string; startDate: string; endDate: string;
  reason: string | null; activeToday: boolean; createdAt: string;
};
type ParentSkipDto = SkipDto & { childFirstNames: string[] };

let adminA: Agent;
let adminB: Agent;
let parentA: Agent;
let parentA3: Agent;
let parentB: Agent;
let driverA: Agent;
let master: Agent;

let parentA3Id: string;
let parentInactiveId: string;
let routeA2: string;
let skipA1Id: string;
let skipB1Id: string;

const pushMock = () => vi.mocked(pushService.sendToUsers);

function localDay(tz: string, offsetDays = 0): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  const t = new Date(`${today}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + offsetDays);
  return t.toISOString().slice(0, 10);
}
const A_TZ = 'America/Chicago';
const aDay = (offset = 0) => localDay(A_TZ, offset);

async function addRoute(companyId: string, name: string, extra: { isActive?: boolean } = {}): Promise<string> {
  const [r] = await h.db.insert(routes).values({ companyId, name, schoolId: h.ids.schoolA, ...extra }).returning({ id: routes.id });
  return r.id;
}
const skipsOfRoute = async (routeId: string) => h.db.select().from(routeSkips).where(eq(routeSkips.routeId, routeId));
const noticesOfRoute = async (routeId: string) => h.db.select().from(parentNotifications).where(eq(parentNotifications.routeId, routeId));

async function login(email: string): Promise<Agent> {
  const agent = h.anon();
  expect((await h.loginAttempt(email, SEED_PASSWORD, agent)).status).toBe(200);
  return agent;
}

beforeAll(async () => {
  const A = h.ids.companyA;
  // routeA2 with a child whose only parent is parentA3 (company A).
  routeA2 = await addRoute(A, 'Q359-Route-A2');
  parentA3Id = await insertUser(
    { email: PARENT_A3_EMAIL, firstName: 'A-Parent3', lastName: 'Seed', role: 'parent', companyId: A },
    { password: true },
  );
  const [s3] = await h.db.insert(students)
    .values({ companyId: A, firstName: 'A-Student3', lastName: 'Seed', parentId: parentA3Id, schoolId: h.ids.schoolA, routeId: routeA2 })
    .returning({ id: students.id });
  await h.db.insert(parentChildLinks).values({ parentId: parentA3Id, studentId: s3.id });
  // An inactive parent linked to studentA (routeA): the push fence drops them.
  parentInactiveId = await insertUser(
    { email: 'q359-parent-inactive@sbt.test', firstName: 'A-ParentOff', lastName: 'Seed', role: 'parent', companyId: A, isActive: false },
    { password: false },
  );
  await h.db.insert(parentChildLinks).values({ parentId: parentInactiveId, studentId: h.ids.studentA });

  // Preconditions: studentA is on routeA and linked to parentA; routeB and
  // studentB are company B's; driverA drives routeA; company A is Chicago.
  const [sa] = await h.db.select().from(students).where(eq(students.id, h.ids.studentA));
  expect(sa.routeId).toBe(h.ids.routeA);
  expect(sa.firstName).toBe('A-Student');
  const linksA = await h.db.select().from(parentChildLinks).where(eq(parentChildLinks.studentId, h.ids.studentA));
  expect(linksA.map((l) => l.parentId).sort()).toEqual([h.ids.parentA, parentInactiveId].sort());
  const [rb] = await h.db.select().from(routes).where(eq(routes.id, h.ids.routeB));
  expect(rb.companyId).toBe(h.ids.companyB);
  const [ra] = await h.db.select().from(routes).where(eq(routes.id, h.ids.routeA));
  expect(ra.driverId).toBe(h.ids.driverA);
  const [ca] = await h.db.select().from(companies).where(eq(companies.id, A));
  expect(ca.timezone).toBe(A_TZ);

  // 7 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  adminB = await h.loginAs('adminB');
  parentA = await h.loginAs('parentA');
  parentA3 = await login(PARENT_A3_EMAIL);
  parentB = await h.loginAs('parentB');
  driverA = await h.loginAs('driverA');
  master = await h.loginAs('master');

  // Company B's own skip on routeB (the foreign row for T3/T4/T10).
  const b = await adminB.post(SKIPS).send({ routeId: h.ids.routeB, startDate: localDay(A_TZ, 2), endDate: localDay(A_TZ, 2) });
  expect(b.status).toBe(201);
  skipB1Id = b.body.id;
});

beforeEach(() => {
  pushMock().mockClear();
});

describe('Q359 create', () => {
  it('T1 create → 201, one notice row, one push to only routeA\'s linked active parents with data {type:"alert"} (red if getAlertRecipients gets routeId null)', async () => {
    const today = aDay();
    const res = await adminA.post(SKIPS).send({ routeId: h.ids.routeA, startDate: today, endDate: today, reason: 'Snow day' });
    expect(res.status).toBe(201);
    const dto = res.body as SkipDto;
    skipA1Id = dto.id;
    expect(dto).toMatchObject({ routeId: h.ids.routeA, routeName: 'A-Route', startDate: today, endDate: today, reason: 'Snow day', activeToday: true });
    expect(typeof dto.createdAt).toBe('string');

    expect(pushMock()).toHaveBeenCalledTimes(1);
    const [ids, payload] = pushMock().mock.calls[0] as [string[], { title: string; body: string; data?: unknown }];
    expect([...ids].sort()).toEqual([h.ids.parentA]);
    expect(ids).not.toContain(parentA3Id);
    expect(ids).not.toContain(h.ids.parentB);
    expect(ids).not.toContain(parentInactiveId);
    expect(payload.data).toEqual({ type: 'alert' });
    expect(payload.title).toBe('No bus service');
    expect(payload.body).toMatch(/^No bus on A-Route on [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}\. Snow day$/);

    const notices = await noticesOfRoute(h.ids.routeA);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ type: 'route_change', title: 'No bus service', companyId: h.ids.companyA, isGlobal: false });
    const [row] = await h.db.select().from(routeSkips).where(eq(routeSkips.id, skipA1Id));
    expect(row).toMatchObject({ companyId: h.ids.companyA, routeId: h.ids.routeA, startDate: today, endDate: today, createdById: h.ids.adminA });
  });

  it("T2 admin A posting company B's route → 404, no skip, no notice, no push (red if the `!route` 404 after getRouteInCompany is removed)", async () => {
    const before = (await skipsOfRoute(h.ids.routeB)).length;
    const noticesBefore = (await noticesOfRoute(h.ids.routeB)).length;
    const res = await adminA.post(SKIPS).send({ routeId: h.ids.routeB, startDate: aDay(5), endDate: aDay(5) });
    expect(res.status).toBe(404);
    expect((await skipsOfRoute(h.ids.routeB)).length).toBe(before);
    expect((await noticesOfRoute(h.ids.routeB)).length).toBe(noticesBefore);
    expect(pushMock()).not.toHaveBeenCalled();
  });

  it('T5 a parent or a driver can\'t create or cancel → 403 (red if the isAdminRole check is removed)', async () => {
    const body = { routeId: h.ids.routeA, startDate: aDay(30), endDate: aDay(30) };
    expect((await parentA.post(SKIPS).send(body)).status).toBe(403);
    expect((await driverA.post(SKIPS).send(body)).status).toBe(403);
    expect((await parentA.delete(`${SKIPS}/${skipA1Id}`)).status).toBe(403);
    expect((await driverA.delete(`${SKIPS}/${skipA1Id}`)).status).toBe(403);
    expect((await skipsOfRoute(h.ids.routeA)).length).toBe(1);
    expect(pushMock()).not.toHaveBeenCalled();
  });

  it('T6 date rules: company-local yesterday, end < start, 121 days and 2026-02-30 → 400; 120 days → 201 (red if the `start < today` rule is removed)', async () => {
    const r = await addRoute(h.ids.companyA, 'Q359-T6');
    const post = (startDate: string, endDate: string) => adminA.post(SKIPS).send({ routeId: r, startDate, endDate });
    expect((await post(aDay(-1), aDay(-1))).status).toBe(400);
    expect((await post(aDay(5), aDay(4))).status).toBe(400);
    expect((await post(aDay(1), aDay(121))).status).toBe(400);
    expect((await post('2026-02-30', '2026-02-30')).status).toBe(400);
    expect((await post(aDay(400), aDay(400))).status).toBe(400);
    expect((await skipsOfRoute(r)).length).toBe(0);
    const ok = await post(aDay(1), aDay(120));
    expect(ok.status).toBe(201);
    expect(ok.body.activeToday).toBe(false);
  });

  it("T7 \"today\" is the company's local day: UTC+14 and UTC-11 companies accept local today and refuse local yesterday (red if companyToday's zone is 'UTC')", async () => {
    const zones = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'];
    try {
      for (const tz of zones) {
        await h.db.update(companies).set({ timezone: tz }).where(eq(companies.id, h.ids.companyA));
        const r = await addRoute(h.ids.companyA, `Q359-T7-${tz}`);
        const yesterday = localDay(tz, -1);
        const today = localDay(tz);
        expect((await adminA.post(SKIPS).send({ routeId: r, startDate: yesterday, endDate: yesterday })).status, `${tz} yesterday`).toBe(400);
        const ok = await adminA.post(SKIPS).send({ routeId: r, startDate: today, endDate: today });
        expect(ok.status, `${tz} today`).toBe(201);
        expect(ok.body.activeToday).toBe(true);
      }
    } finally {
      await h.db.update(companies).set({ timezone: A_TZ }).where(eq(companies.id, h.ids.companyA));
    }
  });

  it('T8 an overlapping range → 409 and no second push; a touching range → 201 (red if the overlap check is removed)', async () => {
    const r = await addRoute(h.ids.companyA, 'Q359-T8');
    const first = await adminA.post(SKIPS).send({ routeId: r, startDate: aDay(3), endDate: aDay(6) });
    expect(first.status).toBe(201);
    const noticesAfterFirst = (await noticesOfRoute(r)).length;
    pushMock().mockClear();
    const clash = await adminA.post(SKIPS).send({ routeId: r, startDate: aDay(6), endDate: aDay(8) });
    expect(clash.status).toBe(409);
    expect(clash.body).toEqual({ message: 'This route already has a no-bus day in these dates.' });
    expect((await skipsOfRoute(r)).length).toBe(1);
    expect((await noticesOfRoute(r)).length).toBe(noticesAfterFirst);
    expect(pushMock()).not.toHaveBeenCalled();
    const touching = await adminA.post(SKIPS).send({ routeId: r, startDate: aDay(7), endDate: aDay(7) });
    expect(touching.status).toBe(201);
    expect((await skipsOfRoute(r)).length).toBe(2);
  });

  it('T9 an archived route → 409, nothing written (red if the archived 409 is removed)', async () => {
    const r = await addRoute(h.ids.companyA, 'Q359-T9', { isActive: false });
    const res = await adminA.post(SKIPS).send({ routeId: r, startDate: aDay(2), endDate: aDay(2) });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('This route is archived. Restore it first.');
    expect((await skipsOfRoute(r)).length).toBe(0);
    expect((await noticesOfRoute(r)).length).toBe(0);
  });

  it('T13 an impersonating master creates in the impersonated company; an unscoped master → 400 (red if companyId is taken from anything but the caller overlay)', async () => {
    const r = await addRoute(h.ids.companyA, 'Q359-T13');
    expect((await master.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({})).status).toBe(200);
    try {
      const res = await master.post(SKIPS).send({ routeId: r, startDate: aDay(9), endDate: aDay(9) });
      expect(res.status).toBe(201);
      const [row] = await h.db.select().from(routeSkips).where(eq(routeSkips.id, res.body.id));
      expect(row.companyId).toBe(h.ids.companyA);
    } finally {
      expect((await master.post('/api/master-admin/stop-impersonating').send({})).status).toBe(200);
    }
    const unscoped = await master.post(SKIPS).send({ routeId: r, startDate: aDay(10), endDate: aDay(10) });
    expect(unscoped.status).toBe(400);
    expect(unscoped.body).toEqual({ message: 'No company assigned' });
    const list = await master.get(SKIPS);
    expect(list.status).toBe(200);
    expect(list.body).toEqual([]);
    expect((await master.delete(`${SKIPS}/${skipB1Id}`)).status).toBe(404);
  });

  it('T14 a route with no parents → 201 and a notice row, sendToUsers not called (red if the push runs with an empty audience)', async () => {
    const r = await addRoute(h.ids.companyA, 'Q359-T14');
    const res = await adminA.post(SKIPS).send({ routeId: r, startDate: aDay(4), endDate: aDay(5) });
    expect(res.status).toBe(201);
    const notices = await noticesOfRoute(r);
    expect(notices).toHaveLength(1);
    expect(notices[0].message).toMatch(/^No bus on Q359-T14 from [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2} to [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}\.$/);
    expect(pushMock()).not.toHaveBeenCalled();
  });
});

describe('Q359 reads', () => {
  it("T4 admin A's list never has company B's skip; ?routeId=<B route> → 404 (red if the list's companyId filter is removed)", async () => {
    const res = await adminA.get(SKIPS);
    expect(res.status).toBe(200);
    const ids = (res.body as SkipDto[]).map((s) => s.id);
    expect(ids).toContain(skipA1Id);
    expect(ids).not.toContain(skipB1Id);
    expect((res.body as SkipDto[]).every((s) => s.routeName !== 'B-Route')).toBe(true);
    expect((await adminA.get(`${SKIPS}?routeId=${h.ids.routeB}`)).status).toBe(404);
    const own = await adminA.get(`${SKIPS}?routeId=${h.ids.routeA}`);
    expect((own.body as SkipDto[]).map((s) => s.id)).toEqual([skipA1Id]);
    // Sorted by startDate.
    const starts = (res.body as SkipDto[]).map((s) => s.startDate);
    expect(starts).toEqual([...starts].sort());
    // B's own list has it (the foreign row is reachable).
    const b = await adminB.get(SKIPS);
    expect((b.body as SkipDto[]).map((s) => s.id)).toEqual([skipB1Id]);
  });

  it("T10 the linked parent sees routeA's skip with childFirstNames; another route's parent and company B's parent don't (red if getParentChildren is swapped for all company students)", async () => {
    const a = await parentA.get('/api/parent/route-skips');
    expect(a.status).toBe(200);
    const mine = (a.body as ParentSkipDto[]).find((s) => s.id === skipA1Id);
    expect(mine?.childFirstNames).toEqual(['A-Student']);
    expect((a.body as ParentSkipDto[]).map((s) => s.id)).not.toContain(skipB1Id);

    const a3 = await parentA3.get('/api/parent/route-skips');
    expect(a3.status).toBe(200);
    expect((a3.body as ParentSkipDto[]).map((s) => s.id)).not.toContain(skipA1Id);

    const b = await parentB.get('/api/parent/route-skips');
    expect(b.status).toBe(200);
    const bIds = (b.body as ParentSkipDto[]).map((s) => s.id);
    expect(bIds).not.toContain(skipA1Id);
    expect(bIds).toContain(skipB1Id);
  });

  it('T11 the driver sees the skip with activeToday: true and can still go on duty (red if a skip blocks PATCH /api/driver/duty-status)', async () => {
    const res = await driverA.get('/api/driver/route-skips');
    expect(res.status).toBe(200);
    const s = (res.body as SkipDto[]).find((x) => x.id === skipA1Id);
    expect(s?.activeToday).toBe(true);
    expect((res.body as SkipDto[]).map((x) => x.id)).not.toContain(skipB1Id);
    expect((await parentA.get('/api/driver/route-skips')).status).toBe(403);

    await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null }).where(eq(users.id, h.ids.driverA));
    const duty = await driverA.patch('/api/driver/duty-status').send({ isOnDuty: true });
    expect(duty.status).toBe(200);
    expect(duty.body.isOnDuty).toBe(true);
  });
});

describe('Q359 cancel', () => {
  it("T3 admin A deleting company B's skip → 404 and the row stays (red if the DELETE companyId check is removed)", async () => {
    const res = await adminA.delete(`${SKIPS}/${skipB1Id}`);
    expect(res.status).toBe(404);
    const [row] = await h.db.select().from(routeSkips).where(eq(routeSkips.id, skipB1Id));
    expect(row?.companyId).toBe(h.ids.companyB);
    // An ended company-B skip: still 404, never the 409 "already over" that
    // would show it exists.
    const [endedB] = await h.db.insert(routeSkips)
      .values({ companyId: h.ids.companyB, routeId: h.ids.routeB, startDate: aDay(-20), endDate: aDay(-19) })
      .returning({ id: routeSkips.id });
    const ended = await adminA.delete(`${SKIPS}/${endedB.id}`);
    expect(ended.status).toBe(404);
    expect(ended.body).toEqual({ message: 'Not found' });
    expect(pushMock()).not.toHaveBeenCalled();
  });

  it('T12 cancel an upcoming skip → 200, one "back on" push and notice; cancel an ended skip → 409, no push (red if the `endDate < today` 409 is removed)', async () => {
    const future = await adminA.post(SKIPS).send({ routeId: h.ids.routeA, startDate: aDay(1), endDate: aDay(2) });
    expect(future.status).toBe(201);
    pushMock().mockClear();
    const noticesBefore = (await noticesOfRoute(h.ids.routeA)).length;

    const res = await adminA.delete(`${SKIPS}/${future.body.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ cancelled: true });
    expect(await h.db.select().from(routeSkips).where(eq(routeSkips.id, future.body.id))).toHaveLength(0);
    expect(pushMock()).toHaveBeenCalledTimes(1);
    const [ids, payload] = pushMock().mock.calls[0] as [string[], { title: string; body: string; data?: unknown }];
    expect([...ids].sort()).toEqual([h.ids.parentA]);
    expect(payload.data).toEqual({ type: 'alert' });
    expect(payload.title).toBe('Bus service is back on');
    expect(payload.body).toMatch(/^A-Route is running again on the dates that were cancelled \(.+\)\.$/);
    const notices = await noticesOfRoute(h.ids.routeA);
    expect(notices.length).toBe(noticesBefore + 1);
    expect(notices.some((n) => n.title === 'Bus service is back on')).toBe(true);

    // An ended skip, seeded directly.
    const [ended] = await h.db.insert(routeSkips)
      .values({ companyId: h.ids.companyA, routeId: h.ids.routeA, startDate: aDay(-10), endDate: aDay(-8) })
      .returning({ id: routeSkips.id });
    pushMock().mockClear();
    const old = await adminA.delete(`${SKIPS}/${ended.id}`);
    expect(old.status).toBe(409);
    expect(old.body).toEqual({ message: 'This no-bus period is already over.' });
    expect(await h.db.select().from(routeSkips).where(and(eq(routeSkips.id, ended.id), eq(routeSkips.companyId, h.ids.companyA)))).toHaveLength(1);
    expect(pushMock()).not.toHaveBeenCalled();
    // An ended skip is not listed (current + upcoming only).
    expect(((await adminA.get(SKIPS)).body as SkipDto[]).map((s) => s.id)).not.toContain(ended.id);
  });
});
