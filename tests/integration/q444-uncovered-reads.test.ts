// Q444: reads that had no test of their own. For each: the right caller gets
// 200 with company A's data and never company B's (B's row pre-checked), a
// caller of the wrong role gets the handler's refusal, and no login gets 401.
// Master-only reads: the master gets every school, everyone else is refused.
// Each refusal is paired with a caller who gets through, so a broken route
// can't pass as "refused". Real HTTP + real Postgres. Each title names what
// turns it red.
import { describe, it, expect, beforeAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { buses, companies, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let adminA: Agent;
let driverAdminA: Agent;
let driverA: Agent;
let parentA: Agent;
let master: Agent;

const MASTER_REFUSAL = { message: 'Forbidden - master admin access required' };
const ids = (body: unknown) => (body as { id: string }[]).map((r) => r.id);

beforeAll(async () => {
  // 5 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  driverAdminA = await h.loginAs('driverAdminA');
  driverA = await h.loginAs('driverA');
  parentA = await h.loginAs('parentA');
  master = await h.loginAs('master');
});

describe('Q444 pre-checks', () => {
  it('companies A and B are approved, C is pending; the callers have the expected roles and company', async () => {
    const rows = await h.db.select({ id: companies.id, status: companies.status }).from(companies)
      .where(inArray(companies.id, [h.ids.companyA, h.ids.companyB, h.ids.companyC]));
    const status = new Map(rows.map((r) => [r.id, r.status]));
    expect(status.get(h.ids.companyA)).toBe('approved');
    expect(status.get(h.ids.companyB)).toBe('approved');
    expect(status.get(h.ids.companyC)).toBe('pending_approval');
    const people = await h.db.select({ id: users.id, role: users.role, companyId: users.companyId }).from(users)
      .where(inArray(users.id, [h.ids.adminA, h.ids.driverAdminA, h.ids.driverA, h.ids.parentA, h.ids.driverB, h.ids.master]));
    const byId = new Map(people.map((p) => [p.id, p]));
    expect(byId.get(h.ids.adminA)).toMatchObject({ role: 'admin', companyId: h.ids.companyA });
    expect(byId.get(h.ids.driverAdminA)).toMatchObject({ role: 'driver_admin', companyId: h.ids.companyA });
    expect(byId.get(h.ids.driverA)).toMatchObject({ role: 'driver', companyId: h.ids.companyA });
    expect(byId.get(h.ids.parentA)).toMatchObject({ role: 'parent', companyId: h.ids.companyA });
    expect(byId.get(h.ids.driverB)).toMatchObject({ role: 'driver', companyId: h.ids.companyB });
    expect(byId.get(h.ids.master)).toMatchObject({ role: 'master_admin' });
  });
});

describe('Q444 GET /api/my-company', () => {
  it('adminA and driverAdminA get company A (id, name), never company B (red if the handler reads anything but user.companyId)', async () => {
    const [a] = await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA));
    for (const agent of [adminA, driverAdminA]) {
      const res = await agent.get('/api/my-company');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: h.ids.companyA, name: a.name });
      expect(JSON.stringify(res.body)).not.toContain(h.ids.companyB);
    }
  });

  it('driverA and parentA → 403 "Unauthorized"; no login → 401 (red if the isAdminRole check is dropped from GET /api/my-company)', async () => {
    for (const agent of [driverA, parentA]) {
      const res = await agent.get('/api/my-company');
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ message: 'Unauthorized' });
    }
    expect((await h.anon().get('/api/my-company')).status).toBe(401);
  });
});

describe('Q444 GET /api/company/features', () => {
  it('every role of company A gets company A\'s features, never company B\'s (B given a made-up staff cap); no login → 401 (red if the handler reads anything but user.companyId)', async () => {
    const [before] = await h.db.select({ v: companies.staffUserLimit }).from(companies).where(eq(companies.id, h.ids.companyB));
    const [a] = await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA));
    await h.db.update(companies).set({ staffUserLimit: 4444 }).where(eq(companies.id, h.ids.companyB));
    try {
      for (const agent of [adminA, driverAdminA, driverA, parentA]) {
        const res = await agent.get('/api/company/features');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({
          planType: a.planType ?? 'starter',
          parentPortalEnabled: a.parentPortalEnabled ?? false,
          gpsEnabled: a.gpsEnabled ?? false,
          staffUserLimit: a.staffUserLimit,
          parentUserLimit: a.parentUserLimit,
        });
        expect(res.body.staffUserLimit).not.toBe(4444);
      }
      expect((await h.anon().get('/api/company/features')).status).toBe(401);
    } finally {
      await h.db.update(companies).set({ staffUserLimit: before.v }).where(eq(companies.id, h.ids.companyB));
    }
  });

  it('the master (no school, not impersonating) → 404 "Company not found" (red if the !user.companyId check is dropped)', async () => {
    const res = await master.get('/api/company/features');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Company not found' });
  });
});

describe('Q444 GET /api/drivers', () => {
  it('adminA and driverAdminA see driverA, not company B\'s driverB (red if getActiveDrivers drops eq(users.companyId, companyId))', async () => {
    for (const agent of [adminA, driverAdminA]) {
      const res = await agent.get('/api/drivers');
      expect(res.status).toBe(200);
      expect(ids(res.body)).toContain(h.ids.driverA);
      expect(ids(res.body)).not.toContain(h.ids.driverB);
    }
  });

  it('driverA and parentA → 403 "Unauthorized - admin required"; no login → 401 (red if the isAdminRole check is dropped from GET /api/drivers)', async () => {
    for (const agent of [driverA, parentA]) {
      const res = await agent.get('/api/drivers');
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ message: 'Unauthorized - admin required' });
    }
    expect((await h.anon().get('/api/drivers')).status).toBe(401);
  });
});

describe('Q444 master-only reads', () => {
  const NOT_MASTER = () => [['adminA', adminA], ['driverAdminA', driverAdminA], ['driverA', driverA], ['parentA', parentA]] as const;

  it('GET /api/master-admin/companies: the master gets A, B and C; adminA, driverAdminA, driverA and parentA → 403; no login → 401 (red if isMasterAdmin is dropped from this route)', async () => {
    const res = await master.get('/api/master-admin/companies');
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual(expect.arrayContaining([h.ids.companyA, h.ids.companyB, h.ids.companyC]));
    for (const [who, agent] of NOT_MASTER()) {
      const r = await agent.get('/api/master-admin/companies');
      expect(r.status, who).toBe(403);
      expect(r.body, who).toEqual(MASTER_REFUSAL);
    }
    expect((await h.anon().get('/api/master-admin/companies')).status).toBe(401);
  });

  it('GET /api/master-admin/companies/status/:status: approved gives A and B, not C; pending_approval gives C; the others → 403 (red if isMasterAdmin is dropped from this route)', async () => {
    const approved = await master.get('/api/master-admin/companies/status/approved');
    expect(approved.status).toBe(200);
    expect(ids(approved.body)).toEqual(expect.arrayContaining([h.ids.companyA, h.ids.companyB]));
    expect(ids(approved.body)).not.toContain(h.ids.companyC);
    const pending = await master.get('/api/master-admin/companies/status/pending_approval');
    expect(ids(pending.body)).toContain(h.ids.companyC);
    for (const [who, agent] of NOT_MASTER()) {
      const r = await agent.get('/api/master-admin/companies/status/approved');
      expect(r.status, who).toBe(403);
      expect(r.body, who).toEqual(MASTER_REFUSAL);
    }
    expect((await h.anon().get('/api/master-admin/companies/status/approved')).status).toBe(401);
  });

  it('GET /api/master-admin/companies/:id: the master gets company B by id; adminA is refused even for its own company A (red if isMasterAdmin is dropped from this route)', async () => {
    const res = await master.get(`/api/master-admin/companies/${h.ids.companyB}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(h.ids.companyB);
    for (const [who, agent] of NOT_MASTER()) {
      const r = await agent.get(`/api/master-admin/companies/${h.ids.companyA}`);
      expect(r.status, who).toBe(403);
      expect(r.body, who).toEqual(MASTER_REFUSAL);
    }
    expect((await h.anon().get(`/api/master-admin/companies/${h.ids.companyA}`)).status).toBe(401);
  });

  it('GET /api/master-admin/stats: the master gets counts over every school; the others → 403 (red if isMasterAdmin is dropped from this route)', async () => {
    const all = await h.db.select({ id: companies.id, status: companies.status }).from(companies);
    const res = await master.get('/api/master-admin/stats');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(all.length);
    expect(res.body.approved).toBe(all.filter((c) => c.status === 'approved').length);
    expect(res.body.pending).toBe(all.filter((c) => c.status === 'pending_approval').length);
    for (const [who, agent] of NOT_MASTER()) {
      const r = await agent.get('/api/master-admin/stats');
      expect(r.status, who).toBe(403);
      expect(r.body, who).toEqual(MASTER_REFUSAL);
    }
    expect((await h.anon().get('/api/master-admin/stats')).status).toBe(401);
  });
});

describe('Q444 POST /api/driver/deactivate-bus roles', () => {
  it('driverA gets through (200, its own bus); parentA and adminA → 403 "Unauthorized - driver required"; no login → 401 (red if the isDriverRole check is dropped)', async () => {
    const [busA] = await h.db.select().from(buses).where(eq(buses.id, h.ids.busA));
    try {
      const ok = await driverA.post('/api/driver/deactivate-bus').send({});
      expect(ok.status).toBe(200);
      expect(ok.body.bus.id).toBe(h.ids.busA);
      await h.db.update(buses).set({ status: busA.status }).where(eq(buses.id, h.ids.busA));
      const before = JSON.stringify((await h.db.select().from(buses).where(eq(buses.id, h.ids.busA)))[0]);
      for (const agent of [parentA, adminA]) {
        const res = await agent.post('/api/driver/deactivate-bus').send({});
        expect(res.status).toBe(403);
        expect(res.body).toEqual({ message: 'Unauthorized - driver required' });
      }
      expect((await h.anon().post('/api/driver/deactivate-bus').send({})).status).toBe(401);
      expect(JSON.stringify((await h.db.select().from(buses).where(eq(buses.id, h.ids.busA)))[0])).toBe(before);
    } finally {
      await h.db.update(buses).set({ status: busA.status }).where(eq(buses.id, h.ids.busA));
    }
  });
});
