// Q295: a deleted or archived driver never shows under Active Drivers.
// Root cause (staging rehearsal 15): archiving (deactivateDriver) appends
// `_deleted_<ms>` to the email and removes the password; reactivateDriver set
// isActive back to true and kept that email, so the driver was listed Active
// yet could never sign in. Now reactivate restores the original address (or
// refuses when another account holds it), and the lists treat a suffixed
// email as archived whatever isActive says.
// Order matters: test 4 (cross-tenant) runs first while A's drivers are as
// seeded; test 2 (self-delete) runs last. 3 logins (MAX is 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { EMAILS, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
type Row = { id: string; email: string | null; isActive: boolean | null };

let adminA: Agent;
let adminB: Agent;
let driverA: Agent;

async function lists(agent: Agent): Promise<{ active: Row[]; archived: Row[] }> {
  const a = await agent.get('/api/drivers/active');
  const r = await agent.get('/api/drivers/archived');
  expect(a.status, a.text).toBe(200);
  expect(r.status, r.text).toBe(200);
  return { active: a.body as Row[], archived: r.body as Row[] };
}
const ids = (rows: Row[]) => rows.map((r) => r.id);

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
  adminB = await h.loginAs('adminB');
  driverA = await h.loginAs('driverA');
});

describe('Q295 deleted or archived drivers never show as active', () => {
  it('4. cross-tenant (X-1): company B\'s admin sees none of company A\'s drivers in either list (red if `eq(users.companyId, companyId)` is dropped from getActiveDrivers)', async () => {
    const aDrivers = [h.ids.driverA, h.ids.driverA2, h.ids.driverAdminA, h.ids.driverA_archived];
    const a = await lists(adminA);
    expect(ids(a.active)).toEqual(expect.arrayContaining([h.ids.driverA, h.ids.driverA2]));
    expect(ids(a.archived)).toContain(h.ids.driverA_archived);
    const b = await lists(adminB);
    for (const id of aDrivers) {
      expect(ids(b.active), id).not.toContain(id);
      expect(ids(b.archived), id).not.toContain(id);
    }
  });

  it('1. archiving driverA2 through POST /api/drivers/:id/deactivate → not in /active, in /archived; the seeded inactive driver is not in /active either (red if `eq(users.isActive, true)` is dropped)', async () => {
    const res = await adminA.post(`/api/drivers/${h.ids.driverA2}/deactivate`);
    expect(res.status, res.text).toBe(200);
    const { active, archived } = await lists(adminA);
    expect(ids(active)).not.toContain(h.ids.driverA2);
    expect(ids(archived)).toContain(h.ids.driverA2);
    expect(archived.find((r) => r.id === h.ids.driverA2)?.email).toMatch(/_deleted_\d+$/);
    expect(ids(active)).not.toContain(h.ids.driverA_archived);
  });

  it('3a. ROOT CAUSE: reactivating the archived driverA2 restores the original email (red if reactivateDriver keeps the `_deleted_` email: the driver could never sign in)', async () => {
    const res = await adminA.post(`/api/drivers/${h.ids.driverA2}/reactivate`);
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({ id: h.ids.driverA2, isActive: true, email: EMAILS.driverA2 });
    const { active, archived } = await lists(adminA);
    expect(active.find((r) => r.id === h.ids.driverA2)?.email).toBe(EMAILS.driverA2);
    expect(ids(archived)).not.toContain(h.ids.driverA2);
    for (const r of active) expect(r.email ?? '', r.id).not.toMatch(/_deleted_\d+$/);
  });

  it('3b. reactivate refuses when another account now holds the original address (upper-case taker): 409 "email in use", the driver stays archived with its suffixed email', async () => {
    expect((await adminA.post(`/api/drivers/${h.ids.driverA2}/deactivate`)).status).toBe(200);
    const [taker] = await h.db
      .insert(users)
      .values({ email: EMAILS.driverA2.toUpperCase(), role: 'driver', companyId: h.ids.companyA, firstName: 'Q295', lastName: 'Taker', isActive: true })
      .returning({ id: users.id });
    const res = await adminA.post(`/api/drivers/${h.ids.driverA2}/reactivate`);
    expect(res.status, res.text).toBe(409);
    expect(res.body.message).toContain('That email is now used by another account');
    const [row] = await h.db.select({ email: users.email, isActive: users.isActive }).from(users).where(eq(users.id, h.ids.driverA2));
    expect(row.isActive).toBe(false);
    expect(row.email).toMatch(/_deleted_\d+$/);
    const { active, archived } = await lists(adminA);
    expect(ids(active)).not.toContain(h.ids.driverA2);
    expect(ids(archived)).toContain(h.ids.driverA2);
    await h.db.delete(users).where(eq(users.id, taker.id));
  });

  it('3c. a row already in the staging state (isActive true with a `_deleted_` email, from the old reactivate) → listed under /archived, not /active', async () => {
    await h.db.update(users).set({ isActive: true }).where(eq(users.id, h.ids.driverA2));
    const { active, archived } = await lists(adminA);
    expect(ids(active)).not.toContain(h.ids.driverA2);
    expect(ids(archived)).toContain(h.ids.driverA2);
  });

  it('2. a self-deleted driver (POST /api/auth/delete-account as driverA) → in neither list: the scrubbed row has no company (deleteOwnAccount sets companyId null), so no school sees a "Deleted user"', async () => {
    const res = await driverA.post('/api/auth/delete-account').send({ password: SEED_PASSWORD });
    expect(res.status, res.text).toBe(200);
    const { active, archived } = await lists(adminA);
    expect(ids(active)).not.toContain(h.ids.driverA);
    expect(ids(archived)).not.toContain(h.ids.driverA);
  });
});
