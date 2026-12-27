// Q470: GET /api/routes gives a parent an empty list (before any route is
// read), like GET /api/buses since Q390. Drivers, admins, Driver + Admins and
// masters keep what they had. The parent's own child reads are unchanged.
// Real HTTP + real Postgres. Each title names what turns it red.
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { parentChildLinks, students } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let parentA: Agent;
let adminA: Agent;
let driverA: Agent;
let driverAdminA: Agent;
let master: Agent;

type Row = { id: string };
const ids = (body: unknown) => (body as Row[]).map((r) => r.id);

beforeAll(async () => {
  // 5 logins (MAX_LOGINS_PER_FILE is 8).
  parentA = await h.loginAs('parentA');
  adminA = await h.loginAs('adminA');
  driverA = await h.loginAs('driverA');
  driverAdminA = await h.loginAs('driverAdminA');
  master = await h.loginAs('master');
});

describe('Q470 GET /api/routes for a parent', () => {
  it('pre-check: parentA is linked to studentA, who rides routeA in company A', async () => {
    const links = await h.db.select().from(parentChildLinks).where(eq(parentChildLinks.parentId, h.ids.parentA));
    expect(links.map((l) => l.studentId)).toContain(h.ids.studentA);
    const [st] = await h.db.select().from(students).where(eq(students.id, h.ids.studentA));
    expect(st).toMatchObject({ companyId: h.ids.companyA, routeId: h.ids.routeA });
  });

  it('parentA gets 200 [] while adminA gets routeA in the same moment (red if the Q470 parent branch is removed)', async () => {
    const [parent, admin] = await Promise.all([parentA.get('/api/routes'), adminA.get('/api/routes')]);
    expect(admin.status).toBe(200);
    expect(ids(admin.body)).toContain(h.ids.routeA);
    expect(parent.status).toBe(200);
    expect(parent.body).toEqual([]);
  });

  it('?archived=1 changes nothing for a parent: 200 []', async () => {
    const res = await parentA.get('/api/routes?archived=1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

describe('Q470 other roles keep their list', () => {
  it('driverA still gets its own routeA, and no company-B route (red if the parent branch also catches drivers)', async () => {
    const res = await driverA.get('/api/routes');
    expect(res.status).toBe(200);
    expect(ids(res.body)).toContain(h.ids.routeA);
    expect(ids(res.body)).not.toContain(h.ids.routeB);
  });

  it('the Driver + Admin of A still gets the company list with routeA, not routeB', async () => {
    const res = await driverAdminA.get('/api/routes');
    expect(res.status).toBe(200);
    expect(ids(res.body)).toContain(h.ids.routeA);
    expect(ids(res.body)).not.toContain(h.ids.routeB);
  });

  it('an unscoped master still gets every school\'s routes (red if the branch uses isParentRole, which counts master_admin)', async () => {
    const res = await master.get('/api/routes');
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual(expect.arrayContaining([h.ids.routeA, h.ids.routeB]));
  });
});

describe('Q470 the parent\'s own child reads are unchanged', () => {
  it('GET /api/parent/children-buses → 200 with studentA', async () => {
    const res = await parentA.get('/api/parent/children-buses');
    expect(res.status).toBe(200);
    expect((res.body as { student: Row }[]).map((c) => c.student.id)).toContain(h.ids.studentA);
  });

  it('GET /api/parent/children-attendance → 200', async () => {
    const res = await parentA.get('/api/parent/children-attendance');
    expect(res.status).toBe(200);
  });
});
