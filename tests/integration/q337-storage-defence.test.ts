// Q337: storage defence.
//  - A driver's message contacts (getParentsForDriver) list only active parents.
//  - An admin can't be switched off through the driver paths (deactivate, PATCH).
//  - An UNSCOPED master (not impersonating) can't demote a school's last admin.
// Real HTTP + real Postgres. 3 logins (MAX_LOGINS_PER_FILE is 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { parentChildLinks, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser } from './seed';

const h = useIntegrationHarness();

const LAST_ADMIN = { message: 'A school needs at least one administrator. Make someone else an administrator first.' };

let driverA: Agent;
let adminA: Agent;
let master: Agent;
let inactiveParent: string;

const userRow = async (id: string) => (await h.db.select().from(users).where(eq(users.id, id)))[0];

beforeAll(async () => {
  // A deleted / scrubbed parent of A's student (on driverA's route A).
  inactiveParent = await insertUser(
    { email: 'q337-parent-off@sbt.test', firstName: 'Q337-Off', lastName: 'Parent', role: 'parent', companyId: h.ids.companyA, isActive: false },
    { password: false },
  );
  await h.db.insert(parentChildLinks).values({ parentId: inactiveParent, studentId: h.ids.studentA });

  driverA = await h.loginAs('driverA');
  adminA = await h.loginAs('adminA');
  master = await h.loginAs('master');
});

describe('Q337 driver contacts skip inactive parents', () => {
  it("driverA's contacts include active parentA and omit the inactive parent of the same child (red if `coalesce(users.isActive, true)` is dropped from getParentsForDriver)", async () => {
    const res = await driverA.get('/api/messages/contacts');
    expect(res.status).toBe(200);
    const ids = (res.body as Array<{ id: string }>).map((c) => c.id);
    expect(ids).toContain(h.ids.parentA);
    expect(ids).not.toContain(inactiveParent);
  });
});

describe("Q337 an admin can't be switched off through the driver paths", () => {
  it("POST /api/drivers/:adminId/deactivate → 404 and the admin stays active (red if deactivateDriver's `driver.role !== 'driver' && driver.role !== 'driver_admin'` check is dropped)", async () => {
    const res = await adminA.post(`/api/drivers/${h.ids.adminA}/deactivate`).send({});
    expect(res.status).toBe(404);
    const row = await userRow(h.ids.adminA);
    expect(row.isActive).toBe(true);
    expect(row.role).toBe('admin');
  });

  it('PATCH /api/drivers/:adminId with isActive false → 404 and the admin stays active (red if the PATCH handler drops its driver/driver_admin role check)', async () => {
    const res = await adminA.patch(`/api/drivers/${h.ids.adminA}`).send({ isActive: false, firstName: 'Q337-Renamed' });
    expect(res.status).toBe(404);
    const row = await userRow(h.ids.adminA);
    expect(row.isActive).toBe(true);
    expect(row.firstName).not.toBe('Q337-Renamed');
  });
});

describe("Q337 an unscoped master can't demote a school's last admin", () => {
  it("master (not impersonating) demoting A2's only admin → 409, role unchanged (red if the `result.status === 'last_admin'` 409 is removed)", async () => {
    const me = await master.get('/api/auth/user');
    expect(me.body).toMatchObject({ role: 'master_admin', companyId: null });
    const res = await master.patch(`/api/users/${h.ids.adminA2}/role`).send({ role: 'driver' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual(LAST_ADMIN);
    expect((await userRow(h.ids.adminA2)).role).toBe('admin');
  });
});
