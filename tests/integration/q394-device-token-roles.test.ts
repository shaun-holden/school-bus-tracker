// Q394 (decision E): only parents, drivers and Driver + Admins register a
// phone for notifications. Real HTTP + real Postgres. Each title names the
// guard whose deletion turns it red.
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { deviceTokens } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const URL = '/api/device-tokens';
const hex = (n: number) => (0x394000 + n).toString(16).padStart(64, '0');
const rowsFor = (userId: string) => h.db.select().from(deviceTokens).where(eq(deviceTokens.userId, userId));

let adminA: Agent;
let parentA: Agent;
let driverA: Agent;
let driverAdminA: Agent;
let masterImp: Agent;

beforeAll(async () => {
  // 5 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  parentA = await h.loginAs('parentA');
  driverA = await h.loginAs('driverA');
  driverAdminA = await h.loginAs('driverAdminA');
  masterImp = await h.loginAs('master');
  expect((await masterImp.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({})).status).toBe(200);
});

describe('Q394 who registers a phone', () => {
  it('an office admin gets 403 and no row is written (red if the parent/driver role check is dropped or allows admin)', async () => {
    const res = await adminA.post(URL).send({ token: hex(1), platform: 'ios' });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: "This account doesn't get notifications on this device" });
    expect(await rowsFor(h.ids.adminA)).toHaveLength(0);
  });

  it.each([
    ['a parent', () => parentA, () => h.ids.parentA, 2],
    ['a driver', () => driverA, () => h.ids.driverA, 3],
    ['a Driver + Admin', () => driverAdminA, () => h.ids.driverAdminA, 4],
  ] as const)('%s still registers (200, one active row) (red if the role check refuses isParentRole / isDriverRole)', async (_who, agent, userId, n) => {
    const res = await agent().post(URL).send({ token: hex(n), platform: 'android' });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const rows = await rowsFor(userId());
    expect(rows).toHaveLength(1);
    expect(rows[0].isActive).toBe(true);
  });

  it('an impersonating master still gets 403 from the master refusal and no row (red if the master guard is removed)', async () => {
    const res = await masterImp.post(URL).send({ token: hex(5), platform: 'ios' });
    expect(res.status).toBe(403);
    expect(res.body.message).toBe("Master admins can't register push devices");
    expect(await rowsFor(h.ids.master)).toHaveLength(0);
  });
});
