// Q248 (S-8): POST /api/auth/forgot-password gives the same 200 and body for
// every email that passes validation (known, unknown, no credentials, a failed
// or throwing send), answered right after the one getUserByEmail lookup; the
// credentials / token / mail work runs after the reply.
// Forgot-password requests in this file: 6 (authLimiter allows 10 per 15 min
// per IP; each file gets its own limiter).
// Every test that starts background work waits for it to finish (the
// harness's afterAll closes the pool).
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi, type MockInstance } from 'vitest';
import { eq } from 'drizzle-orm';
import { passwordCredentials } from '@shared/schema';
import { sendPasswordResetEmail } from '../../server/emailService';
import { useIntegrationHarness } from './harness';
import { EMAILS, insertUser } from './seed';

const h = useIntegrationHarness();
const TRUSTED = 'https://trusted.example.test';
const hadAppUrl = 'APP_URL' in process.env;
const savedAppUrl = process.env.APP_URL;
const mail = vi.mocked(sendPasswordResetEmail);
type MailResult = Awaited<ReturnType<typeof sendPasswordResetEmail>>;

beforeAll(() => {
  process.env.APP_URL = TRUSTED;
});

afterAll(() => {
  if (hadAppUrl) process.env.APP_URL = savedAppUrl;
  else delete process.env.APP_URL;
});

beforeEach(() => {
  mail.mockClear();
});

async function credRow(userId: string) {
  const [row] = await h.db.select().from(passwordCredentials).where(eq(passwordCredentials.userId, userId));
  return row;
}

const forgot = (email: string) => h.anon().post('/api/auth/forgot-password').send({ email });

describe('Q248 a failed send (S-8)', () => {
  let errSpy: MockInstance;
  let failBody: unknown;
  const logged: string[] = [];

  beforeAll(() => {
    errSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a) ?? String(a))).join(' '));
    });
  });

  afterAll(() => {
    errSpy.mockRestore();
  });

  it('S-8 (no `return res.status(500)` on !result.success): a known email whose send fails gets the same 200 and body as an unknown email', async () => {
    mail.mockResolvedValueOnce({ success: false, error: { name: 'ResendError', message: 'q248-fail', to: EMAILS.parentA } });
    const known = await forgot(EMAILS.parentA);
    expect(known.status, JSON.stringify(known.body)).toBe(200);
    failBody = known.body;
    const unknown = await forgot('q248-nobody@sbt.test');
    expect(unknown.status).toBe(200);
    expect(unknown.body).toEqual(known.body);
    expect(known.body).toEqual({ message: 'If an account exists with that email, a reset link has been sent' });
    // The token is written before the send, so once the (failed) send was
    // called the token existed; the next test waits for its clear.
    await vi.waitFor(() => expect(mail).toHaveBeenCalledTimes(1), { timeout: 10000 });
    expect(mail.mock.calls[0][0]).toBe(EMAILS.parentA);
  });

  it('clearPasswordResetToken on a failed send: the token and expiry end up null', async () => {
    expect(failBody).toBeDefined();
    // The previous test saw the send called, so the token had been written; wait for the clear.
    await vi.waitFor(async () => {
      const row = await credRow(h.ids.parentA);
      expect(row.passwordResetToken).toBeNull();
      expect(row.passwordResetExpires).toBeNull();
    }, { timeout: 10000 });
  });

  it('the failed-send log carries no address and no token (name and message only, never result.error whole)', () => {
    expect(logged.some((l) => l.includes('Failed to send reset email'))).toBe(true);
    for (const l of logged) {
      expect(l).not.toContain(EMAILS.parentA);
      expect(l).not.toMatch(/[0-9a-f]{64}/);
    }
  });
});

describe('Q248 the background work', () => {
  it('a successful send leaves a live token and calls the mail once with an APP_URL link', async () => {
    const res = await forgot(EMAILS.driverA);
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(mail).toHaveBeenCalledTimes(1), { timeout: 10000 });
    expect(mail.mock.calls[0][0]).toBe(EMAILS.driverA);
    expect(String(mail.mock.calls[0][2])).toMatch(/^https:\/\/trusted\.example\.test\/reset-password\?token=[0-9a-f]{64}$/);
    const row = await credRow(h.ids.driverA);
    expect(row.passwordResetToken).toMatch(/^[0-9a-f]{64}$/);
    expect(row.passwordResetExpires!.getTime()).toBeGreaterThan(Date.now());
  });

  it('res.json before the send: the reply does not wait for the mail', async () => {
    let release!: (v: MailResult) => void;
    const held = new Promise<MailResult>((r) => { release = r; });
    mail.mockImplementationOnce(() => held);
    const reply = forgot(EMAILS.adminA).then((r) => r);
    try {
      await vi.waitFor(() => expect(mail).toHaveBeenCalledTimes(1), { timeout: 10000 });
      let timer: NodeJS.Timeout | undefined;
      const winner = await Promise.race([
        reply.then((r) => ({ kind: 'reply' as const, status: r.status })),
        new Promise<{ kind: 'timer' }>((r) => { timer = setTimeout(() => r({ kind: 'timer' }), 2000); }),
      ]);
      clearTimeout(timer);
      expect(winner).toEqual({ kind: 'reply', status: 200 });
    } finally {
      release({ success: true, data: { data: { id: 'q248-held' }, error: null } });
      await reply;
    }
    // The success path ends right after the send resolves; let it settle.
    await new Promise((r) => setImmediate(r));
    const row = await credRow(h.ids.adminA);
    expect(row.passwordResetToken).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a user with no password credentials still gets credentials, a live token and the mail', async () => {
    const email = 'q248-no-creds@sbt.test';
    const userId = await insertUser(
      { email, firstName: 'Q248-NoCreds', lastName: 'Seed', role: 'parent', companyId: h.ids.companyA },
      { password: false },
    );
    expect(await credRow(userId)).toBeUndefined();
    const res = await forgot(email);
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(mail).toHaveBeenCalledWith(email, expect.any(String), expect.any(String)), { timeout: 10000 });
    const row = await credRow(userId);
    expect(row).toBeDefined();
    expect(row.passwordResetToken).toMatch(/^[0-9a-f]{64}$/);
    expect(row.passwordResetExpires!.getTime()).toBeGreaterThan(Date.now());
  });

  it("the block's own try/catch: a send that throws still answers 200, clears the token, and leaves no unhandled rejection", async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => { rejections.push(reason); };
    process.on('unhandledRejection', onRejection);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mail.mockRejectedValueOnce(new Error('q248-throw'));
      const res = await forgot(EMAILS.parentB);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ message: 'If an account exists with that email, a reset link has been sent' });
      // The token is set before the send: the call means it was written; then wait for the clear.
      await vi.waitFor(() => expect(mail).toHaveBeenCalledTimes(1), { timeout: 10000 });
      await vi.waitFor(async () => {
        const row = await credRow(h.ids.parentB);
        expect(row.passwordResetToken).toBeNull();
        expect(row.passwordResetExpires).toBeNull();
      }, { timeout: 10000 });
      await new Promise((r) => setImmediate(r));
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
      errSpy.mockRestore();
    }
  });
});
