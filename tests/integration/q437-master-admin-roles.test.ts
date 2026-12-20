// Q437 (SHELL's Q430 review): role tests for the master-admin-only company
// actions. Company A's admin, driver_admin, driver and parent each get 403 on
// approve / suspend / reject (a test company's row reads back unchanged) and on
// impersonate (no impersonation takes hold: their next list read is still
// company A only). A positive control per route: the seeded master gets 200.
// No outside calls (these handlers only write the companies row / the session).
// Real HTTP + real Postgres.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

type Caller = 'adminA' | 'driverAdminA' | 'driverA' | 'parentA';
const CALLERS: Caller[] = ['adminA', 'driverAdminA', 'driverA', 'parentA'];
const ROLE: Record<Caller, string> = { adminA: 'admin', driverAdminA: 'driver_admin', driverA: 'driver', parentA: 'parent' };

const agents = {} as Record<Caller, Agent>;
let master: Agent;
let testCo = '';

const companyRow = async () => (await h.db.select().from(companies).where(eq(companies.id, testCo)))[0];
const PENDING = { status: 'pending_approval' as const, isActive: false, approvedAt: null, approvedBy: null };
const resetTestCo = () => h.db.update(companies).set(PENDING).where(eq(companies.id, testCo));

beforeAll(async () => {
  [{ id: testCo }] = await h.db
    .insert(companies)
    .values({ name: 'Q437 Test Co', slug: 'q437-test-co', ...PENDING })
    .returning({ id: companies.id });

  // 5 logins (MAX_LOGINS_PER_FILE is 8).
  for (const c of CALLERS) agents[c] = await h.loginAs(c);
  master = await h.loginAs('master');
});

afterAll(async () => {
  if (testCo) await h.db.delete(companies).where(eq(companies.id, testCo));
});

describe('Q437 preconditions', () => {
  it('the callers are company A\'s admin, driver_admin, driver and parent; the test company is pending', async () => {
    for (const c of CALLERS) {
      const [u] = await h.db.select({ role: users.role, companyId: users.companyId }).from(users).where(eq(users.id, h.ids[c]));
      expect(u, c).toMatchObject({ role: ROLE[c], companyId: h.ids.companyA });
    }
    expect(await companyRow()).toMatchObject({ status: 'pending_approval', isActive: false });
  });
});

for (const action of ['approve', 'suspend', 'reject'] as const) {
  const route = `POST /api/master-admin/companies/:id/${action}`;
  describe(`Q437 ${route} is master-only`, () => {
    for (const c of CALLERS) {
      it(`${ROLE[c]} → 403, the company row unchanged (red if isMasterAdmin is dropped from ${route})`, async () => {
        const before = JSON.stringify(await companyRow());
        const res = await agents[c].post(`/api/master-admin/companies/${testCo}/${action}`).send({ reason: 'Q437' });
        expect(res.status, JSON.stringify(res.body)).toBe(403);
        expect(JSON.stringify(await companyRow())).toBe(before);
      });
    }
  });
}

describe('Q437 POST /api/master-admin/impersonate/:companyId is master-only', () => {
  for (const c of CALLERS) {
    it(`${ROLE[c]} → 403 on company B, and the next list read is still company A only (red if the realUser.role !== 'master_admin' check is dropped from impersonate)`, async () => {
      const res = await agents[c].post(`/api/master-admin/impersonate/${h.ids.companyB}`).send({});
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      const list = await agents[c].get('/api/students');
      if (list.status === 200) {
        const rows = list.body as Array<{ companyId: string | null }>;
        expect(rows.some((r) => r.companyId === h.ids.companyB)).toBe(false);
        if (c === 'adminA' || c === 'driverAdminA') {
          expect(rows.length).toBeGreaterThan(0);
          expect(rows.every((r) => r.companyId === h.ids.companyA)).toBe(true);
        }
      } else {
        // A role that can't list students (no data either way).
        expect([401, 403]).toContain(list.status);
      }
    });
  }
});

describe('Q437 positive controls: the master admin', () => {
  it('approve → 200, the test company becomes approved and active', async () => {
    const res = await master.post(`/api/master-admin/companies/${testCo}/approve`).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await companyRow()).toMatchObject({ status: 'approved', isActive: true });
    await resetTestCo();
  });

  it('suspend → 200, the test company becomes suspended and inactive', async () => {
    const res = await master.post(`/api/master-admin/companies/${testCo}/suspend`).send({ reason: 'Q437' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await companyRow()).toMatchObject({ status: 'suspended', isActive: false });
    await resetTestCo();
  });

  it('reject → 200, the test company becomes rejected and inactive', async () => {
    const res = await master.post(`/api/master-admin/companies/${testCo}/reject`).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await companyRow()).toMatchObject({ status: 'rejected', isActive: false });
    await resetTestCo();
  });

  it('impersonate company B → 200 and the list read is company B\'s; stop-impersonating → 200', async () => {
    const imp = await master.post(`/api/master-admin/impersonate/${h.ids.companyB}`).send({});
    expect(imp.status, JSON.stringify(imp.body)).toBe(200);
    const list = await master.get('/api/students');
    expect(list.status).toBe(200);
    const rows = list.body as Array<{ companyId: string | null }>;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.companyId === h.ids.companyB)).toBe(true);
    const stop = await master.post('/api/master-admin/stop-impersonating').send({});
    expect(stop.status).toBe(200);
  });
});
