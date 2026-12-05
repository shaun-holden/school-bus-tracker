// Q255: a reset token is consumed atomically and works once. The password
// UPDATE in resetPasswordAndEndSessions matches only while the row still holds
// that token hash and it hasn't expired; zero rows → false and no session is
// touched; the handler answers 400 "Invalid or expired reset token" on false.
// Real HTTP + real Postgres. Reset tokens are seeded hashed (sha256) the way
// forgot-password stores them (as in q60-reset-tokens).
//
// One user per test, so the tests don't depend on each other:
//   1 parentA, 2 adminB, 3 driverA, 4 adminA, 5 parentB.
// authLimiter (forgot/reset/delete, 10 per IP): 3 reset requests (test 2: 2,
// test 5: 1). Logins: 6 of MAX_LOGINS_PER_FILE = 8 (tests 1, 3, 4, 5: one
// each; test 2: two, the winner's and the loser's password).
import { describe, it, expect, vi } from 'vitest';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { eq, sql } from 'drizzle-orm';
import { deviceTokens, passwordCredentials } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness } from './harness';
import { EMAILS, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const INVALID = { message: 'Invalid or expired reset token' };
const HOUR = 60 * 60 * 1000;

const sha = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex');
const sessionsOf = async (id: string) =>
  ((await h.db.execute(sql`SELECT count(*)::int AS n FROM sessions WHERE sess->'passport'->>'user' = ${id}`)).rows[0] as { n: number }).n;
const credsOf = async (id: string) =>
  (await h.db.select().from(passwordCredentials).where(eq(passwordCredentials.userId, id)))[0];
const passwordIs = async (id: string, plain: string) => bcrypt.compare(plain, (await credsOf(id)).passwordHash);
// Low cost: these hashes are only compared, never shipped.
const hash = (plain: string) => bcrypt.hash(plain, 4);

describe('Q255 a reset token works exactly once', () => {
  it('storage: the same token hash consumes once; a replay, even after a new link was issued, returns false, keeps the password and ends no session (red if the UPDATE drops passwordResetToken = resetTokenHash)', async () => {
    const id = h.ids.parentA;
    const tokenHash = sha('q255-t1-token-0001');
    await storage.setPasswordResetToken(id, tokenHash, new Date(Date.now() + HOUR));

    expect(await storage.resetPasswordAndEndSessions(id, await hash('Q255-Pass-A-111'), tokenHash)).toBe(true);
    expect((await h.loginAttempt(EMAILS.parentA, 'Q255-Pass-A-111')).status).toBe(200);
    expect(await sessionsOf(id)).toBe(1);

    // Replay right away: the token is gone.
    expect(await storage.resetPasswordAndEndSessions(id, await hash('Q255-Pass-B-222'), tokenHash)).toBe(false);
    expect(await passwordIs(id, 'Q255-Pass-A-111')).toBe(true);
    expect(await sessionsOf(id)).toBe(1);

    // A new link is issued; the OLD token hash must still not work. Only the
    // token condition stops this one (the row has a live expiry again).
    await storage.setPasswordResetToken(id, sha('q255-t1-token-0002'), new Date(Date.now() + HOUR));
    expect(await storage.resetPasswordAndEndSessions(id, await hash('Q255-Pass-B-222'), tokenHash)).toBe(false);
    expect(await passwordIs(id, 'Q255-Pass-A-111')).toBe(true);
    expect(await sessionsOf(id)).toBe(1);
    expect((await credsOf(id)).passwordResetToken).toBe(sha('q255-t1-token-0002'));
  });

  it('HTTP: two resets with one token at the same moment → exactly one 200 and one 400; only the winner\'s password logs in (backup for the token condition)', async () => {
    const raw = 'q255-t2-race-token-0001';
    await storage.setPasswordResetToken(h.ids.adminB, sha(raw), new Date(Date.now() + HOUR));
    // Measured while writing Q255 (5 runs): both requests passed the early read
    // every time, so it was the atomic UPDATE that refused the second one.
    const both = await Promise.all([
      h.anon().post('/api/auth/reset-password').send({ token: raw, password: 'Q255-Race-One-1' }),
      h.anon().post('/api/auth/reset-password').send({ token: raw, password: 'Q255-Race-Two-2' }),
    ]);
    const statuses = both.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 400]);
    const loser = both.find((r) => r.status === 400)!;
    expect(loser.body).toEqual(INVALID);

    const winnerPw = both[0].status === 200 ? 'Q255-Race-One-1' : 'Q255-Race-Two-2';
    const loserPw = winnerPw === 'Q255-Race-One-1' ? 'Q255-Race-Two-2' : 'Q255-Race-One-1';
    expect((await h.loginAttempt(EMAILS.adminB, winnerPw)).status).toBe(200);
    expect((await h.loginAttempt(EMAILS.adminB, loserPw)).status).toBe(401);
  });

  it('storage: an expired token (1 minute ago) returns false, keeps the password and the sessions (red if the UPDATE drops the passwordResetExpires > now condition)', async () => {
    const id = h.ids.driverA;
    expect((await h.loginAttempt(EMAILS.driverA, SEED_PASSWORD)).status).toBe(200);
    const before = await sessionsOf(id);
    expect(before).toBeGreaterThanOrEqual(1);
    const tokenHash = sha('q255-t3-expired-0001');
    await storage.setPasswordResetToken(id, tokenHash, new Date(Date.now() - 60 * 1000));

    expect(await storage.resetPasswordAndEndSessions(id, await hash('Q255-Expired-33'), tokenHash)).toBe(false);
    expect(await passwordIs(id, SEED_PASSWORD)).toBe(true);
    expect(await sessionsOf(id)).toBe(before);
  });

  it('storage: a wrong token hash returns false and ends no session (red if deleteSessionsForUser runs regardless of the UPDATE\'s row count)', async () => {
    const id = h.ids.adminA;
    expect((await h.loginAttempt(EMAILS.adminA, SEED_PASSWORD)).status).toBe(200);
    const before = await sessionsOf(id);
    expect(before).toBeGreaterThanOrEqual(1);
    await storage.setPasswordResetToken(id, sha('q255-t4-real-0001'), new Date(Date.now() + HOUR));

    expect(await storage.resetPasswordAndEndSessions(id, await hash('Q255-Wrong-444'), sha('q255-t4-wrong-0001'))).toBe(false);
    expect(await sessionsOf(id)).toBe(before);
    expect(await passwordIs(id, SEED_PASSWORD)).toBe(true);
  });

  it('HTTP: when the consume returns false the handler answers 400 and leaves the device tokens on (red if the handler ignores the !consumed branch)', async () => {
    const id = h.ids.parentB;
    const agent = await h.loginAs('parentB');
    expect((await agent.post('/api/device-tokens').send({ token: 'c'.repeat(64), platform: 'ios' })).status).toBe(200);
    const raw = 'q255-t5-token-0001';
    await storage.setPasswordResetToken(id, sha(raw), new Date(Date.now() + HOUR));

    const spy = vi.spyOn(storage, 'resetPasswordAndEndSessions').mockResolvedValueOnce(false);
    try {
      const res = await h.anon().post('/api/auth/reset-password').send({ token: raw, password: 'Q255-Handler-55' });
      expect(res.status).toBe(400);
      expect(res.body).toEqual(INVALID);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    const rows = await h.db.select().from(deviceTokens).where(eq(deviceTokens.userId, id));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.isActive)).toBe(true);
  });
});
