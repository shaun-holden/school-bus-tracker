// Q294: the server already treats a driver_admin as a driver (isDriverRole),
// so the new driver view needs no server change: a company-A driver_admin can
// go on and off duty; a plain admin still gets the existing refusal. Real
// HTTP + real Postgres. Seeds are asserted first (X-1).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const URL = '/api/driver/duty-status';

let driverAdminA: Agent;
let adminA: Agent;

const dutyOf = async (id: string) =>
  (await h.db.select({ isOnDuty: users.isOnDuty, role: users.role, companyId: users.companyId }).from(users).where(eq(users.id, id)))[0];

beforeAll(async () => {
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null }).where(eq(users.id, h.ids.driverAdminA));
  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  driverAdminA = await h.loginAs('driverAdminA');
  adminA = await h.loginAs('adminA');
});

afterAll(async () => {
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null }).where(eq(users.id, h.ids.driverAdminA));
});

describe('Q294 a driver_admin can go on and off duty', () => {
  it('seed: driverAdminA is a company-A driver_admin, off duty', async () => {
    const row = await dutyOf(h.ids.driverAdminA);
    expect(row).toEqual({ isOnDuty: false, role: 'driver_admin', companyId: h.ids.companyA });
  });

  it('driver_admin: off → on → off, each 200, and the row follows (red if isDriverRole stops counting driver_admin)', async () => {
    const on = await driverAdminA.patch(URL).send({ isOnDuty: true });
    expect(on.status).toBe(200);
    expect(on.body.isOnDuty).toBe(true);
    expect((await dutyOf(h.ids.driverAdminA)).isOnDuty).toBe(true);

    const off = await driverAdminA.patch(URL).send({ isOnDuty: false });
    expect(off.status).toBe(200);
    expect(off.body.isOnDuty).toBe(false);
    expect((await dutyOf(h.ids.driverAdminA)).isOnDuty).toBe(false);
  });

  it('a plain admin still gets the existing 403 "Unauthorized - drivers only" (unchanged)', async () => {
    const before = await dutyOf(h.ids.adminA);
    const res = await adminA.patch(URL).send({ isOnDuty: true });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: 'Unauthorized - drivers only' });
    expect((await dutyOf(h.ids.adminA)).isOnDuty).toBe(before.isOnDuty);
  });
});
