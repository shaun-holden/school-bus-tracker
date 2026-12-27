// Q500 (backlog Q15): POST /api/auth/login gives one answer for every failed
// try. An unknown email, a wrong password and an account with no password row
// all get 401 { message: 'Invalid email or password' }, and each runs exactly
// one password comparison (the first two against a dummy hash), so the answer
// takes about as long. The right password still signs in, and a deactivated
// account with the right password still gets its own message (HF3).
// Logins in this file: 5 (cap 8).
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { passwordCredentials } from '@shared/schema';
import { useIntegrationHarness } from './harness';
import { EMAILS, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const SAME = { message: 'Invalid email or password' };
const DEACTIVATED = 'This account has been deactivated. Contact your administrator.';

beforeAll(async () => {
  // An account with no password row (an invited user who never set one).
  await h.db.delete(passwordCredentials).where(eq(passwordCredentials.userId, h.ids.parentB));
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function failedTry(email: string, password: string) {
  const compare = vi.spyOn(bcrypt, 'compare');
  const res = await h.loginAttempt(email, password);
  const calls = compare.mock.calls.length;
  compare.mockRestore();
  return { res, calls };
}

describe('Q500 one answer for every failed sign-in (LocalStrategy `if (!user || !credentials)`)', () => {
  it('an unknown email gets 401 Invalid email or password after one comparison (red if the dummy comparison is taken out)', async () => {
    const { res, calls } = await failedTry('nobody-q500@sbt.test', SEED_PASSWORD);
    expect(res.status).toBe(401);
    expect(res.body).toEqual(SAME);
    expect(calls).toBe(1);
  });

  it('a wrong password gets the same 401 and body after one comparison', async () => {
    const { res, calls } = await failedTry(EMAILS.adminA, 'not-the-password-q500');
    expect(res.status).toBe(401);
    expect(res.body).toEqual(SAME);
    expect(calls).toBe(1);
  });

  it('an account with no password row gets the same 401 and body after one comparison (red if "Password login not enabled for this account" comes back)', async () => {
    const { res, calls } = await failedTry(EMAILS.parentB, SEED_PASSWORD);
    expect(res.status).toBe(401);
    expect(res.body).toEqual(SAME);
    expect(JSON.stringify(res.body)).not.toContain('Password login not enabled');
    expect(calls).toBe(1);
  });
});

describe('Q500 controls', () => {
  it('the right password still signs in', async () => {
    const res = await h.loginAttempt(EMAILS.driverA, SEED_PASSWORD);
    expect(res.status).toBe(200);
    expect(res.body.email).toBe(EMAILS.driverA);
  });

  it('a deactivated account with the right password still gets its own message', async () => {
    const res = await h.loginAttempt(EMAILS.driverA_archived, SEED_PASSWORD);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: DEACTIVATED });
  });
});
