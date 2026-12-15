// Q343: one case-insensitive "is this address another user's" lookup,
// storage.findOtherUserIdByEmail, now used by storage.reactivateDriver.
// Mixed case on BOTH sides (holder `Q343-Mix@...`, archived `q343-mIX@...`)
// is found; the driver's own row is never its own holder.
// Q345: the reactivate route's 409 uses the same lookup (HTTP cases below).
// Q353: the role rule (driver or driver_admin only) in that 409.
// Real Postgres; 2 logins (MAX is 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { users } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser } from './seed';

const h = useIntegrationHarness();

describe('Q343 storage.findOtherUserIdByEmail', () => {
  it('finds another user whose address differs only in case on both sides (red if the lookup is case-sensitive, i.e. lower() is dropped)', async () => {
    const holder = await insertUser({ email: 'Q343-Mix@sbt.test', firstName: 'Q343', lastName: 'Holder', role: 'driver', companyId: h.ids.companyB }, { password: false });
    expect(await storage.findOtherUserIdByEmail('q343-mIX@SBT.test', h.ids.driverA2)).toBe(holder);
  });

  it('never returns the excluded user itself, and undefined when nobody holds the address', async () => {
    const self = await insertUser({ email: 'q343-self@sbt.test', firstName: 'Q343', lastName: 'Self', role: 'driver', companyId: h.ids.companyA }, { password: false });
    expect(await storage.findOtherUserIdByEmail('Q343-SELF@sbt.test', self)).toBeUndefined();
    expect(await storage.findOtherUserIdByEmail('q343-nobody@sbt.test', self)).toBeUndefined();
  });

  it('reactivateDriver refuses when another account holds the address in mixed case; the driver stays archived with its suffixed email', async () => {
    const archived = await insertUser({ email: 'q343-dRIVER@sbt.test_deleted_1700000000000', firstName: 'Q343', lastName: 'Archived', role: 'driver', companyId: h.ids.companyA, isActive: false }, { password: false });
    await insertUser({ email: 'Q343-Driver@SBT.test', firstName: 'Q343', lastName: 'Taker', role: 'parent', companyId: h.ids.companyB }, { password: false });
    expect(await storage.reactivateDriver(archived, h.ids.companyA)).toBeUndefined();
    const [row] = await h.db.select({ email: users.email, isActive: users.isActive }).from(users).where(eq(users.id, archived));
    expect(row.isActive).toBe(false);
    expect(row.email).toBe('q343-dRIVER@sbt.test_deleted_1700000000000');
  });

  it('reactivateDriver with a free address still restores it as stored (case kept) and activates', async () => {
    const archived = await insertUser({ email: 'Q343-Free@sbt.test_deleted_1700000000000', firstName: 'Q343', lastName: 'Free', role: 'driver', companyId: h.ids.companyA, isActive: false }, { password: false });
    const res = await storage.reactivateDriver(archived, h.ids.companyA);
    expect(res).toMatchObject({ id: archived, isActive: true, email: 'Q343-Free@sbt.test' });
  });
});

describe('Q345 POST /api/drivers/:id/reactivate: the 409 works whatever the capital letters', () => {
  const TAKEN = 'That email is now used by another account. Change it before reactivating this driver.';
  const NOT_FOUND = 'Driver not found or does not belong to your company';
  let adminA: Agent;
  beforeAll(async () => {
    adminA = await h.loginAs('adminA');
  });

  it('own school, mixed-case taker (archived `q345-aBc@`, taker `Q345-AbC@`) → 409 over HTTP; the driver stays archived (red if the handler goes back to the exact + lower-case lookup)', async () => {
    const archived = await insertUser({ email: 'q345-aBc@sbt.test_deleted_1700000000000', firstName: 'Q345', lastName: 'Archived', role: 'driver', companyId: h.ids.companyA, isActive: false }, { password: false });
    await insertUser({ email: 'Q345-AbC@sbt.test', firstName: 'Q345', lastName: 'Taker', role: 'parent', companyId: h.ids.companyA }, { password: false });
    const res = await adminA.post(`/api/drivers/${archived}/reactivate`);
    expect(res.status, res.text).toBe(409);
    expect(res.body).toEqual({ message: TAKEN });
    const [row] = await h.db.select({ email: users.email, isActive: users.isActive }).from(users).where(eq(users.id, archived));
    expect(row.isActive).toBe(false);
    expect(row.email).toBe('q345-aBc@sbt.test_deleted_1700000000000');
  });

  it('another school\'s archived driver with a mixed-case taker → plain 404, same body as not-found (X-1/X-2: red if the own-school condition "driver.companyId === user.companyId" is dropped)', async () => {
    const foreign = await insertUser({ email: 'q345-xYz@sbt.test_deleted_1700000000000', firstName: 'Q345', lastName: 'ForeignArchived', role: 'driver', companyId: h.ids.companyB, isActive: false }, { password: false });
    await insertUser({ email: 'Q345-XyZ@sbt.test', firstName: 'Q345', lastName: 'ForeignTaker', role: 'parent', companyId: h.ids.companyB }, { password: false });
    const res = await adminA.post(`/api/drivers/${foreign}/reactivate`);
    expect(res.status, res.text).toBe(404);
    expect(res.body).toEqual({ message: NOT_FOUND });
    const missing = await adminA.post(`/api/drivers/q345-no-such-driver/reactivate`);
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual(res.body);
  });
});

describe('Q353 POST /api/drivers/:id/reactivate: the 409 is for drivers and Driver + Admins only', () => {
  const TAKEN = 'That email is now used by another account. Change it before reactivating this driver.';
  const NOT_FOUND = 'Driver not found or does not belong to your company';
  let adminA: Agent;
  beforeAll(async () => {
    adminA = await h.loginAs('adminA');
  });

  it('same school, archived PARENT whose pre-archive address is now taken → plain 404, same body as not-found, never 409 (red if the role check "driver.role === \'driver\' || driver.role === \'driver_admin\'" is dropped)', async () => {
    const parent = await insertUser({ email: 'q353-parent@sbt.test_deleted_1700000000000', firstName: 'Q353', lastName: 'ArchivedParent', role: 'parent', companyId: h.ids.companyA, isActive: false }, { password: false });
    await insertUser({ email: 'Q353-Parent@sbt.test', firstName: 'Q353', lastName: 'ParentTaker', role: 'parent', companyId: h.ids.companyA }, { password: false });
    const res = await adminA.post(`/api/drivers/${parent}/reactivate`);
    expect(res.status, res.text).toBe(404);
    expect(res.body).toEqual({ message: NOT_FOUND });
    const [row] = await h.db.select({ email: users.email, isActive: users.isActive }).from(users).where(eq(users.id, parent));
    expect(row.isActive).toBe(false);
    expect(row.email).toBe('q353-parent@sbt.test_deleted_1700000000000');
  });

  it('same school, archived DRIVER + ADMIN (driver_admin) whose address is taken → 409 with the "email in use" message (red if driver_admin is dropped from the role check)', async () => {
    const da = await insertUser({ email: 'q353-da@sbt.test_deleted_1700000000000', firstName: 'Q353', lastName: 'ArchivedDA', role: 'driver_admin', companyId: h.ids.companyA, isActive: false }, { password: false });
    await insertUser({ email: 'Q353-DA@sbt.test', firstName: 'Q353', lastName: 'DATaker', role: 'parent', companyId: h.ids.companyA }, { password: false });
    const res = await adminA.post(`/api/drivers/${da}/reactivate`);
    expect(res.status, res.text).toBe(409);
    expect(res.body).toEqual({ message: TAKEN });
    const [row] = await h.db.select({ email: users.email, isActive: users.isActive }).from(users).where(eq(users.id, da));
    expect(row.isActive).toBe(false);
    expect(row.email).toBe('q353-da@sbt.test_deleted_1700000000000');
  });

  it("Q361: same school, archived PARENT whose pre-archive address is FREE → plain 404 and the parent stays archived (red if storage.reactivateDriver's own role check \"driver.role !== 'driver' && driver.role !== 'driver_admin'\" is dropped)", async () => {
    const parent = await insertUser({ email: 'q361-parent-free@sbt.test_deleted_1700000000000', firstName: 'Q361', lastName: 'ArchivedParent', role: 'parent', companyId: h.ids.companyA, isActive: false }, { password: false });
    const res = await adminA.post(`/api/drivers/${parent}/reactivate`);
    expect(res.status, res.text).toBe(404);
    expect(res.body).toEqual({ message: NOT_FOUND });
    const [row] = await h.db.select({ email: users.email, isActive: users.isActive }).from(users).where(eq(users.id, parent));
    expect(row.isActive).toBe(false);
    expect(row.email).toBe('q361-parent-free@sbt.test_deleted_1700000000000');
  });
});
