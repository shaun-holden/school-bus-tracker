// Q330: PATCH /api/users/:id/role never takes away a school's last active
// admin. The count (role 'admin' only, active only, this company only) and the
// update run in one transaction that locks the company row FOR NO KEY UPDATE
// (storage.updateUserRoleKeepingAdmin). Real HTTP + real Postgres.
// Logins: adminA2, adminA, adminE, adminF, adminG1, adminG2, master = 7 (cap 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq, ne, sql } from 'drizzle-orm';
import { companies, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser } from './seed';

const h = useIntegrationHarness();

const LAST_ADMIN = { message: 'A school needs at least one administrator. Make someone else an administrator first.' };

const patchRole = (agent: Agent, id: string, role: string) => agent.patch(`/api/users/${id}/role`).send({ role });

async function roleOf(id: string): Promise<string> {
  const [row] = await h.db.select({ role: users.role }).from(users).where(eq(users.id, id));
  return row.role;
}

let seq = 0;
async function newCompany(tag: string): Promise<string> {
  seq += 1;
  const [row] = await h.db.insert(companies).values({
    name: `Q330-${tag}`, slug: `q330-${tag.toLowerCase()}-${seq}`, status: 'approved', isActive: true, timezone: 'America/Chicago',
    planType: 'professional', staffUserLimit: 20, parentUserLimit: null, parentPortalEnabled: true, gpsEnabled: true,
  }).returning({ id: companies.id });
  return row.id;
}

async function newUser(tag: string, role: 'admin' | 'driver', companyId: string, isActive = true): Promise<{ id: string; email: string }> {
  seq += 1;
  const email = `q330-${tag.toLowerCase()}-${seq}@sbt.test`;
  const id = await insertUser({ email, firstName: `Q330-${tag}`, lastName: 'Seed', role, companyId, isActive }, { password: true });
  return { id, email };
}

async function login(email: string): Promise<Agent> {
  const agent = h.anon();
  const res = await h.loginAttempt(email, undefined, agent);
  expect(res.status, `login ${email}`).toBe(200);
  return agent;
}

async function impersonate(master: Agent, companyId: string): Promise<void> {
  const res = await master.post(`/api/master-admin/impersonate/${companyId}`).send({});
  expect(res.status).toBe(200);
}

let master: Agent;

beforeAll(async () => {
  master = await h.loginAs('master');
});

describe('Q330 a school must keep one active admin', () => {
  it("the only admin (adminA2) demoting themselves → 409 with the message, role stays admin (red if the `result.status === 'last_admin'` 409 is removed)", async () => {
    const adminA2 = await h.loginAs('adminA2');
    const res = await patchRole(adminA2, h.ids.adminA2, 'driver');
    expect(res.status).toBe(409);
    expect(res.body).toEqual(LAST_ADMIN);
    expect(await roleOf(h.ids.adminA2)).toBe('admin');
  });

  it("a driver_admin doesn't count: school A has adminA + driverAdminA, adminA demoting themselves → 409 (red if the count uses `role in ('admin','driver_admin')` instead of `eq(users.role, 'admin')`)", async () => {
    const [da] = await h.db.select({ role: users.role, isActive: users.isActive }).from(users).where(eq(users.id, h.ids.driverAdminA));
    expect(da).toEqual({ role: 'driver_admin', isActive: true });
    const adminA = await h.loginAs('adminA');
    const res = await patchRole(adminA, h.ids.adminA, 'parent');
    expect(res.status).toBe(409);
    expect(res.body).toEqual(LAST_ADMIN);
    expect(await roleOf(h.ids.adminA)).toBe('admin');
  });

  it("another school's admins don't count: school E's only admin demoting themselves → 409 while other schools have active admins (red if the count drops `eq(users.companyId, target.companyId)`)", async () => {
    const coE = await newCompany('E');
    const adminE = await newUser('AdminE', 'admin', coE);
    const [{ elsewhere }] = await h.db
      .select({ elsewhere: sql<number>`count(*)::int` })
      .from(users)
      .where(and(eq(users.role, 'admin'), eq(users.isActive, true), ne(users.companyId, coE)));
    expect(elsewhere).toBeGreaterThan(0);

    const agent = await login(adminE.email);
    const res = await patchRole(agent, adminE.id, 'driver');
    expect(res.status).toBe(409);
    expect(res.body).toEqual(LAST_ADMIN);
    expect(await roleOf(adminE.id)).toBe('admin');
  });

  it("an inactive admin doesn't count: school F has adminF + an inactive admin, adminF demoting themselves → 409 (red if the count drops `is_active is not false`)", async () => {
    const coF = await newCompany('F');
    const adminF = await newUser('AdminF', 'admin', coF);
    await newUser('AdminFOff', 'admin', coF, false);
    const agent = await login(adminF.email);
    const res = await patchRole(agent, adminF.id, 'driver');
    expect(res.status).toBe(409);
    expect(res.body).toEqual(LAST_ADMIN);
    expect(await roleOf(adminF.id)).toBe('admin');
  });

  it('two admins: G1 demoting themselves → 200; then G2 (now the only one) demoting themselves → 409 (red if the 409 check is removed)', async () => {
    const coG = await newCompany('G');
    const g1 = await newUser('AdminG1', 'admin', coG);
    const g2 = await newUser('AdminG2', 'admin', coG);
    const a1 = await login(g1.email);
    const a2 = await login(g2.email);

    const first = await patchRole(a1, g1.id, 'driver');
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ id: g1.id, role: 'driver' });

    const second = await patchRole(a2, g2.id, 'parent');
    expect(second.status).toBe(409);
    expect(second.body).toEqual(LAST_ADMIN);
    expect(await roleOf(g2.id)).toBe('admin');
  });

  it("a master (impersonating H) demoting H's only admin → 409; promoting a driver to admin → 200; then demoting the old admin → 200 (red if the 409 check is removed or skips masters)", async () => {
    const coH = await newCompany('H');
    const adminH = await newUser('AdminH', 'admin', coH);
    const driverH = await newUser('DriverH', 'driver', coH);
    await impersonate(master, coH);

    const refused = await patchRole(master, adminH.id, 'driver');
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual(LAST_ADMIN);
    expect(await roleOf(adminH.id)).toBe('admin');

    const promote = await patchRole(master, driverH.id, 'admin');
    expect(promote.status).toBe(200);
    expect(await roleOf(driverH.id)).toBe('admin');

    const demote = await patchRole(master, adminH.id, 'driver');
    expect(demote.status).toBe(200);
    expect(await roleOf(adminH.id)).toBe('driver');
  });

  it('two demotes at the same moment on a two-admin school → exactly one 200 and one 409, one admin left, in each of 5 rounds (red if the company row is not locked FOR NO KEY UPDATE inside one transaction)', async () => {
    for (let round = 0; round < 5; round += 1) {
      const co = await newCompany(`J${round}`);
      const j1 = await newUser(`AdminJ1r${round}`, 'admin', co);
      const j2 = await newUser(`AdminJ2r${round}`, 'admin', co);
      await impersonate(master, co);

      const results = await Promise.all([patchRole(master, j1.id, 'driver'), patchRole(master, j2.id, 'driver')]);
      const statuses = results.map((r) => r.status).sort();
      expect(statuses, `round ${round}`).toEqual([200, 409]);

      const [{ left }] = await h.db
        .select({ left: sql<number>`count(*)::int` })
        .from(users)
        .where(and(eq(users.companyId, co), eq(users.role, 'admin')));
      expect(left, `round ${round}`).toBe(1);
    }
  });
});
