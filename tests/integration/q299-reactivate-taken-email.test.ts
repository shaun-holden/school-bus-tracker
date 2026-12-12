// Q299: POST /api/drivers/:id/reactivate, when the archived driver's original
// (pre-archive) email now belongs to another account, answers 409 with a plain
// message instead of the misleading 404 "Driver not found". Another school's
// driver in the same state is still a plain 404 (no existence leak, X-1/X-2).
// storage.reactivateDriver is unchanged; the route tells the cases apart.
// 2 logins (MAX is 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { EMAILS } from './seed';

const h = useIntegrationHarness();
const TAKEN_MESSAGE = 'That email is now used by another account. Change it before reactivating this driver.';
const NOT_FOUND_MESSAGE = 'Driver not found or does not belong to your company';

let adminA: Agent;
let adminB: Agent;

// Archive the way deactivateDriver does: suffix the email, mark inactive.
async function archive(id: string, email: string) {
  await h.db.update(users).set({ email: `${email}_deleted_1700000000000`, isActive: false }).where(eq(users.id, id));
}
async function takeEmail(email: string, companyId: string) {
  await h.db.insert(users).values({ email, role: 'driver', companyId, firstName: 'Q299', lastName: 'Taker', isActive: true });
}
async function row(id: string) {
  const [r] = await h.db.select({ email: users.email, isActive: users.isActive }).from(users).where(eq(users.id, id));
  return r;
}

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
  adminB = await h.loginAs('adminB');
});

describe('Q299 reactivating a driver whose original email is now taken', () => {
  it('own school, email taken → 409 with the plain message; the driver stays archived (red if the 409 branch "holder && holder.id !== id" is removed)', async () => {
    await archive(h.ids.driverA2, EMAILS.driverA2);
    await takeEmail(EMAILS.driverA2, h.ids.companyA);
    const res = await adminA.post(`/api/drivers/${h.ids.driverA2}/reactivate`);
    expect(res.status, res.text).toBe(409);
    expect(res.body).toEqual({ message: TAKEN_MESSAGE });
    const r = await row(h.ids.driverA2);
    expect(r.isActive).toBe(false);
    expect(r.email).toBe(`${EMAILS.driverA2}_deleted_1700000000000`);
  });

  it('another school\'s archived driver with a taken email → 404, not 409 (X-1/X-2: red if the school check "driver.companyId === user.companyId" is skipped before the 409)', async () => {
    await archive(h.ids.driverB2, EMAILS.driverB2);
    await takeEmail(EMAILS.driverB2, h.ids.companyB);
    const res = await adminA.post(`/api/drivers/${h.ids.driverB2}/reactivate`);
    expect(res.status, res.text).toBe(404);
    expect(res.body).toEqual({ message: NOT_FOUND_MESSAGE });
    const r = await row(h.ids.driverB2);
    expect(r.isActive).toBe(false);
    // Its own school's admin does get the 409.
    const own = await adminB.post(`/api/drivers/${h.ids.driverB2}/reactivate`);
    expect(own.status, own.text).toBe(409);
    expect(own.body).toEqual({ message: TAKEN_MESSAGE });
  });

  it('an id that is no driver at all → 404 as today', async () => {
    const res = await adminA.post(`/api/drivers/${h.ids.adminA}/reactivate`);
    expect(res.status, res.text).toBe(404);
    expect(res.body).toEqual({ message: NOT_FOUND_MESSAGE });
  });

  it('normal reactivate (email free) → 200, original email restored, active', async () => {
    await archive(h.ids.driverA_archived, EMAILS.driverA_archived);
    const res = await adminA.post(`/api/drivers/${h.ids.driverA_archived}/reactivate`);
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({ id: h.ids.driverA_archived, isActive: true, email: EMAILS.driverA_archived });
    const r = await row(h.ids.driverA_archived);
    expect(r.isActive).toBe(true);
    expect(r.email).toBe(EMAILS.driverA_archived);
  });
});
