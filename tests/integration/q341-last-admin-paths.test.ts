// Q341: no server path turns off, or takes the admin role from, a school's
// only admin. adminA is the only admin of company A (seed). Each test drives
// one path over real HTTP at adminA's own row and then checks that adminA is
// still company A's one active admin. Not tested here, because they can't
// touch role or is_active at all:
//   - duty status, check-in, driver profile, link-child,
//   - password reset, invitation, reactivate, company suspend.
// An admin's companyId moved away: no live write does this today (link-child
// is parents-only). 1 login (MAX_LOGINS_PER_FILE is 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();

let adminA: Agent;

// adminA is still an active admin, and still the only one in company A.
const expectSoleActiveAdmin = async () => {
  const [row] = await h.db
    .select({ role: users.role, isActive: users.isActive, email: users.email })
    .from(users)
    .where(eq(users.id, h.ids.adminA));
  expect(row.role).toBe('admin');
  expect(row.isActive).not.toBe(false);
  expect(row.email).not.toMatch(/deleted/);
  const admins = await h.db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.companyId, h.ids.companyA), eq(users.role, 'admin'), sql`${users.isActive} is not false`));
  expect(admins.map((a) => a.id)).toEqual([h.ids.adminA]);
};

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
  await expectSoleActiveAdmin();
});

describe("Q341 a school's only admin stays an active admin on every path", () => {
  it("PATCH /api/users/:id/role: the only admin demoting themself → 409 (red if updateUserRoleKeepingAdmin's `if (others === 0) return { status: 'last_admin' }` is removed)", async () => {
    const res = await adminA.patch(`/api/users/${h.ids.adminA}/role`).send({ role: 'driver' });
    expect(res.status).toBe(409);
    await expectSoleActiveAdmin();
  });

  it("POST /api/drivers/:id/deactivate on the only admin → 404 (red if deactivateDriver's `driver.role !== 'driver' && driver.role !== 'driver_admin'` clause is removed)", async () => {
    const res = await adminA.post(`/api/drivers/${h.ids.adminA}/deactivate`).send({});
    expect(res.status).toBe(404);
    await expectSoleActiveAdmin();
  });

  it("PATCH /api/drivers/:id on the only admin with role and isActive → 404, nothing changed (red if the handler's `targetDriver.role !== 'driver' && targetDriver.role !== 'driver_admin'` 404 is removed)", async () => {
    const res = await adminA
      .patch(`/api/drivers/${h.ids.adminA}`)
      .send({ role: 'driver', isActive: false, firstName: 'Q341-Renamed' });
    expect(res.status).toBe(404);
    await expectSoleActiveAdmin();
    const [row] = await h.db.select({ firstName: users.firstName }).from(users).where(eq(users.id, h.ids.adminA));
    expect(row.firstName).not.toBe('Q341-Renamed');
  });

  it("POST /api/admin/parents/:id/remove at the only admin's own id → 404 (red if removeParentAccountByAdmin's `target.role !== 'parent'` clause is removed)", async () => {
    const res = await adminA.post(`/api/admin/parents/${h.ids.adminA}/remove`).send({});
    expect(res.status).toBe(404);
    await expectSoleActiveAdmin();
  });

  // Last: with its clause deleted this path scrubs adminA and ends the session.
  it("POST /api/auth/delete-account by the only admin, right password → 403 CONTACT_SUPPORT (red if the `role !== 'parent' && role !== 'driver'` refusal is removed)", async () => {
    const res = await adminA.post('/api/auth/delete-account').send({ password: SEED_PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CONTACT_SUPPORT');
    await expectSoleActiveAdmin();
  });
});
