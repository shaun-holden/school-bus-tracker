// Q482 (DUP-15): what a Driver + Admin may do with the Team Members list, over
// real HTTP and Postgres. The card (admin-dashboard) now loads the list for
// them and offers only Parent / Driver; these hold the server rules it mirrors.
//  - driverAdminA reads A's list (GET /api/company-users), and nobody of B.
//  - Making someone an Administrator or a Driver + Admin → 403.
//  - Changing an Administrator's role → 403.
//  - Parent → Driver → Parent works (200 each).
// The target is a new company-A parent. A's staff cap is lifted for the
// Parent → Driver step and put back afterwards. Logins: 1 (cap 8).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let driverAdmin: Agent;
let target = '';
let staffLimitBefore: number | null = null;

beforeAll(async () => {
  driverAdmin = await h.loginAs('driverAdminA');
  const [co] = await h.db.select({ n: companies.staffUserLimit }).from(companies).where(eq(companies.id, h.ids.companyA));
  staffLimitBefore = co?.n ?? null;
  await h.db.update(companies).set({ staffUserLimit: 50 }).where(eq(companies.id, h.ids.companyA));
  const [u] = await h.db.insert(users).values({
    email: 'q482-role-target@sbt.test', firstName: 'Qeight', lastName: 'Target', role: 'parent', companyId: h.ids.companyA,
  }).returning({ id: users.id });
  target = u.id;
});

afterAll(async () => {
  await h.db.update(companies).set({ staffUserLimit: staffLimitBefore }).where(eq(companies.id, h.ids.companyA));
  await h.db.update(users).set({ role: 'parent' }).where(eq(users.id, target));
  try { await h.db.delete(users).where(eq(users.id, target)); } catch { /* a row points at it: left as a plain parent */ }
});

describe('Q482 a Driver + Admin and the team members list', () => {
  it("reads A's list, with nobody of B (the card's query now runs for them)", async () => {
    const res = await driverAdmin.get('/api/company-users');
    expect(res.status).toBe(200);
    const rows = res.body as { id: string; companyId: string | null }[];
    const ids = rows.map((r) => r.id);
    expect(ids).toContain(h.ids.adminA);
    expect(ids).toContain(target);
    for (const b of [h.ids.adminB, h.ids.driverB, h.ids.parentB]) expect(ids).not.toContain(b);
    for (const id of ids) expect((await h.db.select({ c: users.companyId }).from(users).where(eq(users.id, id)))[0]?.c).toBe(h.ids.companyA);
  });

  it.each(['admin', 'driver_admin'])('making someone %s → 403, and the role stays', async (role) => {
    const res = await driverAdmin.patch(`/api/users/${target}/role`).send({ role });
    expect(res.status).toBe(403);
    const [u] = await h.db.select({ role: users.role }).from(users).where(eq(users.id, target));
    expect(u.role).toBe('parent');
  });

  it.each(['driver', 'parent'])("changing an Administrator's role (to %s) → 403, and it stays admin", async (role) => {
    const res = await driverAdmin.patch(`/api/users/${h.ids.adminA}/role`).send({ role });
    expect(res.status).toBe(403);
    const [u] = await h.db.select({ role: users.role }).from(users).where(eq(users.id, h.ids.adminA));
    expect(u.role).toBe('admin');
  });

  it('Parent → Driver → Parent works', async () => {
    const toDriver = await driverAdmin.patch(`/api/users/${target}/role`).send({ role: 'driver' });
    expect(toDriver.status, toDriver.text.slice(0, 120)).toBe(200);
    expect((await h.db.select({ role: users.role }).from(users).where(eq(users.id, target)))[0].role).toBe('driver');
    const back = await driverAdmin.patch(`/api/users/${target}/role`).send({ role: 'parent' });
    expect(back.status, back.text.slice(0, 120)).toBe(200);
    expect((await h.db.select({ role: users.role }).from(users).where(eq(users.id, target)))[0].role).toBe('parent');
  });
});
