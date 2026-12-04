// Q84 (SC-5): a password reset ends every session of that user, in one
// transaction with the new password, so whoever had the old password is signed
// out. Archiving a driver ends the driver's sessions inside deactivateDriver's
// transaction, after its company / role check, so an unused old session can't
// come back to life when the driver is reactivated. Real HTTP + real Postgres.
//
// Order matters: the failing reset (test 3) runs before the good one (test 1)
// and reuses its token (the rollback keeps it); the cross-tenant archive
// (test 5) runs while driverA is still active. After the archive, the driver's
// old agent is not used until the reactivate test: a request on it would make
// passport strip the user out of the session and the test would pass without
// the fix (reader-pre-q84 §6).
//
// Logins: 6 in beforeAll + 1 in test 3 = 7 (MAX_LOGINS_PER_FILE is 8).
import { describe, it, expect, beforeAll, vi } from 'vitest';
import crypto from 'crypto';
import { eq, sql } from 'drizzle-orm';
import { deviceTokens, passwordCredentials, users } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';
import { EMAILS, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const RAW_RESET = 'q84-reset-token-raw-value-0001';
const NEW_PASSWORD = 'Q84-New-Pass-123';
const NOT_FOUND = { message: 'Driver not found or does not belong to your company' };

let parentA1: Agent;
let parentA2: Agent;
let parentB: Agent;
let driverA: Agent;
let adminA: Agent;
let adminB: Agent;

const sessionsOf = async (id: string) =>
  ((await h.db.execute(sql`SELECT count(*)::int AS n FROM sessions WHERE sess->'passport'->>'user' = ${id}`)).rows[0] as { n: number }).n;
const credsOf = async (id: string) =>
  (await h.db.select().from(passwordCredentials).where(eq(passwordCredentials.userId, id)))[0];
const me = (agent: Agent) => agent.get('/api/auth/user');

beforeAll(async () => {
  parentA1 = await h.loginAs('parentA');
  parentA2 = await h.loginAs('parentA');
  parentB = await h.loginAs('parentB');
  driverA = await h.loginAs('driverA');
  adminA = await h.loginAs('adminA');
  adminB = await h.loginAs('adminB');

  expect((await parentA1.post('/api/device-tokens').send({ token: 'a'.repeat(64), platform: 'ios' })).status).toBe(200);
  for (const agent of [parentA1, parentA2, parentB, driverA, adminA, adminB]) {
    expect((await me(agent)).status).toBe(200);
  }
  expect(await sessionsOf(h.ids.parentA)).toBe(2);
  expect(await sessionsOf(h.ids.parentB)).toBe(1);
  expect(await sessionsOf(h.ids.driverA)).toBe(1);

  const hashed = crypto.createHash('sha256').update(RAW_RESET).digest('hex');
  await storage.setPasswordResetToken(h.ids.parentA, hashed, new Date(Date.now() + 60 * 60 * 1000));
});

describe('Q84 a password reset ends every session of that user', () => {
  it('a failing session delete rolls the whole reset back: 500, the old password still works, the sessions live (red if the delete runs outside the transaction)', async () => {
    const spy = vi.spyOn(storage, 'deleteSessionsForUser').mockRejectedValueOnce(new Error('q84 forced failure'));
    try {
      const res = await h.anon().post('/api/auth/reset-password').send({ token: RAW_RESET, password: NEW_PASSWORD });
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Failed to reset password' });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }

    // The password write was rolled back, and the reset token is still there.
    expect((await credsOf(h.ids.parentA)).passwordResetToken).not.toBeNull();
    expect((await h.loginAttempt(EMAILS.parentA, SEED_PASSWORD)).status).toBe(200);
    // The sessions were not deleted (2 from beforeAll + the login just above).
    expect(await sessionsOf(h.ids.parentA)).toBe(3);
    expect((await me(parentA1)).status).toBe(200);
  });

  it('a valid reset deletes every parentA session and no other user\'s (red if deleteSessionsForUser is removed from resetPasswordAndEndSessions, or loses its user filter)', async () => {
    const res = await h.anon().post('/api/auth/reset-password').send({ token: RAW_RESET, password: NEW_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: 'Password has been reset successfully' });

    // In the database first, before any request on parentA's agents.
    expect(await sessionsOf(h.ids.parentA)).toBe(0);
    expect(await sessionsOf(h.ids.parentB)).toBeGreaterThanOrEqual(1);

    // Both old parentA sessions are signed out (deserializeUser never checks the
    // password, so without the fix these would still be 200).
    expect((await me(parentA1)).status).toBe(401);
    expect((await me(parentA2)).status).toBe(401);
    // Positive control: another user's session is untouched.
    expect((await me(parentB)).status).toBe(200);
  });

  it('the reset still turns off parentA\'s push tokens (Q60 rule)', async () => {
    const rows = await h.db.select().from(deviceTokens).where(eq(deviceTokens.userId, h.ids.parentA));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.isActive === false)).toBe(true);
  });
});

describe('Q84 archiving a driver ends that driver\'s sessions', () => {
  it('X-1: a company-B admin archiving driverA gets 404 and driverA\'s session lives (red if the driver.companyId !== companyId check in deactivateDriver is removed, or the session delete moves above it)', async () => {
    const res = await adminB.post(`/api/drivers/${h.ids.driverA}/deactivate`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual(NOT_FOUND);

    const [row] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
    expect(row.isActive).toBe(true);
    expect(await sessionsOf(h.ids.driverA)).toBeGreaterThanOrEqual(1);
    expect((await me(driverA)).status).toBe(200);
  });

  it('a company-A admin archiving driverA deletes driverA\'s session rows (red if deleteSessionsForUser is removed from deactivateDriver)', async () => {
    const res = await adminA.post(`/api/drivers/${h.ids.driverA}/deactivate`);
    expect(res.status).toBe(200);
    expect(res.body.isActive).toBe(false);

    // In the database, with NO request on the driver's old agent (see header).
    expect(await sessionsOf(h.ids.driverA)).toBe(0);
    // Positive control: the admin's own session is untouched.
    expect((await me(adminA)).status).toBe(200);
    expect(await sessionsOf(h.ids.adminA)).toBeGreaterThanOrEqual(1);
  });

  it('reactivating driverA does not bring the old session back (red if deleteSessionsForUser is removed from deactivateDriver)', async () => {
    const res = await adminA.post(`/api/drivers/${h.ids.driverA}/reactivate`);
    expect(res.status).toBe(200);
    expect(res.body.isActive).toBe(true);

    // The driver's old agent, unused since the archive.
    expect((await me(driverA)).status).toBe(401);
  });
});
