// Q484 (SC-9): "Forgot password" from invited staff who have no password yet
// sends a fresh invite instead of making a throwaway password, so the invite
// stays usable and the office can still resend it. Email senders are mocked
// (tests/integration/setup.ts); APP_URL is set so the link base is known.
//  - A driver with no password asks → a driver invite email (24-hour link to
//    /driver/password-setup), no reset email, no password row, no reset token.
//  - The office can still resend that driver's invite (200, not "already set up").
//  - The newest link sets a password that signs in.
//  - An admin with no password gets the staff (employee) invite email.
//  - A driver WITH a password gets the reset email as before; a parent with no
//    password keeps today's way (a password row and the reset email).
//  - The reply is the same 200 and text in every case, and for an unknown email.
// authLimiter (10 per 15 min per IP, per file): 7 forgot-password + 1 verify +
// 1 complete = 9. Logins: 2 (cap 8).
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { and, desc, eq } from 'drizzle-orm';
import { driverInvitations, passwordCredentials, users } from '@shared/schema';
import { sendDriverInvitationEmail, sendEmployeeInvitationEmail, sendPasswordResetEmail } from '../../server/emailService';
import { useIntegrationHarness, type Agent } from './harness';
import { EMAILS } from './seed';

const h = useIntegrationHarness();
const TRUSTED = 'https://trusted.example.test';
const hadAppUrl = 'APP_URL' in process.env;
const savedAppUrl = process.env.APP_URL;
const resetMail = vi.mocked(sendPasswordResetEmail);
const driverMail = vi.mocked(sendDriverInvitationEmail);
const staffMail = vi.mocked(sendEmployeeInvitationEmail);

const DRIVER_EMAIL = 'q484-invited-driver@sbt.test';
const ADMIN_EMAIL = 'q484-invited-admin@sbt.test';
const PARENT_EMAIL = 'q484-no-password-parent@sbt.test';
const NEW_PASSWORD = 'Q484-Invite-Pass-1';
let driverId = '';
let adminId = '';
let parentId = '';
let office: Agent;
let unknownReply: { status: number; body: unknown };

const forgot = (email: string) => h.anon().post('/api/auth/forgot-password').send({ email });
const cred = async (userId: string) =>
  (await h.db.select().from(passwordCredentials).where(eq(passwordCredentials.userId, userId)))[0];
const pendingInvites = (userId: string) =>
  h.db.select().from(driverInvitations)
    .where(and(eq(driverInvitations.driverId, userId), eq(driverInvitations.status, 'pending')))
    .orderBy(desc(driverInvitations.createdAt));
/** The background work is done once the expected mail mock was called. */
const waitForCall = (m: { mock: { calls: unknown[][] } }, n = 1) =>
  vi.waitFor(() => expect(m.mock.calls.length).toBe(n), { timeout: 5000 });

beforeAll(async () => {
  process.env.APP_URL = TRUSTED;
  const rows = await h.db.insert(users).values([
    { email: DRIVER_EMAIL, firstName: 'Qeight', lastName: 'Driver', role: 'driver', companyId: h.ids.companyA },
    { email: ADMIN_EMAIL, firstName: 'Qeight', lastName: 'Admin', role: 'admin', companyId: h.ids.companyA },
    { email: PARENT_EMAIL, firstName: 'Qeight', lastName: 'Parent', role: 'parent', companyId: h.ids.companyA },
  ]).returning({ id: users.id, email: users.email });
  driverId = rows.find((r) => r.email === DRIVER_EMAIL)!.id;
  adminId = rows.find((r) => r.email === ADMIN_EMAIL)!.id;
  parentId = rows.find((r) => r.email === PARENT_EMAIL)!.id;
  office = await h.loginAs('adminA');
  const res = await forgot('q484-nobody@sbt.test');
  unknownReply = { status: res.status, body: res.body };
});

afterAll(() => {
  if (hadAppUrl) process.env.APP_URL = savedAppUrl;
  else delete process.env.APP_URL;
});

beforeEach(() => {
  resetMail.mockClear();
  driverMail.mockClear();
  staffMail.mockClear();
});

describe('Q484 forgot-password from invited staff sends a fresh invite', () => {
  it('an invited driver without a password: an invite email, no reset email, no password row (red if the throwaway password comes back)', async () => {
    const res = await forgot(DRIVER_EMAIL);
    expect({ status: res.status, body: res.body }).toEqual(unknownReply);
    await waitForCall(driverMail);
    const [to, name, companyName, link] = driverMail.mock.calls[0] as unknown as string[];
    expect(to).toBe(DRIVER_EMAIL);
    expect(name).toBe('Qeight Driver');
    expect(typeof companyName).toBe('string');
    expect(link).toMatch(new RegExp(`^${TRUSTED.replace(/[.]/g, '\\.')}/driver/password-setup\\?token=[0-9a-f]{64}$`));
    expect(resetMail).not.toHaveBeenCalled();
    expect(staffMail).not.toHaveBeenCalled();
    expect(await cred(driverId)).toBeUndefined();
    const invites = await pendingInvites(driverId);
    expect(invites).toHaveLength(1);
    const hours = (invites[0].expiresAt.getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
  });

  it('the office can still resend that driver\'s invite (not "already set up")', async () => {
    const res = await office.post(`/api/drivers/${driverId}/send-invitation`).send({});
    expect(res.status, res.text.slice(0, 120)).toBe(200);
    expect(driverMail).toHaveBeenCalledTimes(1);
  });

  it('the newest forgot-password link sets a password that signs in', async () => {
    await h.db.update(driverInvitations).set({ expiresAt: new Date(Date.now() + 24 * 3_600_000 - 3 * 60_000) }).where(and(eq(driverInvitations.driverId, driverId), eq(driverInvitations.status, 'pending')));
    const res = await forgot(DRIVER_EMAIL);
    expect({ status: res.status, body: res.body }).toEqual(unknownReply);
    await waitForCall(driverMail);
    const link = String(driverMail.mock.calls[0][3]);
    const token = new URL(link).searchParams.get('token')!;
    expect((await h.anon().get(`/api/driver-invitation/verify?token=${token}`)).status).toBe(200);
    const done = await h.anon().post('/api/driver-invitation/complete').send({ token, password: NEW_PASSWORD });
    expect(done.status, done.text.slice(0, 120)).toBe(200);
    expect(await cred(driverId)).toBeDefined();
    expect((await h.loginAttempt(DRIVER_EMAIL, NEW_PASSWORD)).status).toBe(200);
  });

  it('an admin without a password gets the staff invite email with the admin role', async () => {
    const res = await forgot(ADMIN_EMAIL);
    expect({ status: res.status, body: res.body }).toEqual(unknownReply);
    await waitForCall(staffMail);
    const [to, name, role, , link] = staffMail.mock.calls[0] as unknown as string[];
    expect(to).toBe(ADMIN_EMAIL);
    expect(name).toBe('Qeight Admin');
    expect(role).toBe('admin');
    expect(link).toMatch(/\/driver\/password-setup\?token=[0-9a-f]{64}$/);
    expect(resetMail).not.toHaveBeenCalled();
    expect(driverMail).not.toHaveBeenCalled();
    expect(await cred(adminId)).toBeUndefined();
    expect(await pendingInvites(adminId)).toHaveLength(1);
  });

  it('a failed invite send: the same reply, and the log has the mail error\'s name and message only, never the address', async () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a) ?? String(a))).join(' '));
    });
    try {
      staffMail.mockResolvedValueOnce({ success: false, error: { name: 'ResendError', message: 'q484-fail', to: ADMIN_EMAIL } } as never);
      await h.db.update(driverInvitations).set({ expiresAt: new Date(Date.now() + 24 * 3_600_000 - 3 * 60_000) }).where(and(eq(driverInvitations.driverId, adminId), eq(driverInvitations.status, 'pending')));
      const res = await forgot(ADMIN_EMAIL);
      expect({ status: res.status, body: res.body }).toEqual(unknownReply);
      await waitForCall(staffMail);
      await vi.waitFor(() => expect(logged.some((l) => l.includes('q484-fail'))).toBe(true), { timeout: 5000 });
      const line = logged.find((l) => l.includes('q484-fail'))!;
      expect(line).toContain('Failed to send reset email');
      expect(line).toContain('ResendError');
      expect(logged.join('\n')).not.toContain(ADMIN_EMAIL);
      expect(await cred(adminId)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('Q484 everyone else as before', () => {
  it('a driver with a password gets the reset email, and no invite (red if the invite goes to a driver who has a password)', async () => {
    const res = await forgot(EMAILS.driverA);
    expect({ status: res.status, body: res.body }).toEqual(unknownReply);
    await waitForCall(resetMail);
    expect(String(resetMail.mock.calls[0][2])).toMatch(/\/reset-password\?token=/);
    expect(driverMail).not.toHaveBeenCalled();
    expect(staffMail).not.toHaveBeenCalled();
    expect(await pendingInvites(h.ids.driverA)).toHaveLength(0);
    expect((await cred(h.ids.driverA))!.passwordResetToken).toBeTruthy();
  });

  it('a parent without a password keeps today\'s way: a password row and the reset email', async () => {
    const res = await forgot(PARENT_EMAIL);
    expect({ status: res.status, body: res.body }).toEqual(unknownReply);
    await waitForCall(resetMail);
    expect(driverMail).not.toHaveBeenCalled();
    expect(staffMail).not.toHaveBeenCalled();
    expect(await cred(parentId)).toBeDefined();
  });

  it('the reply for an unknown email is the usual 200 and text', () => {
    expect(unknownReply.status).toBe(200);
    expect(unknownReply.body).toEqual({ message: 'If an account exists with that email, a reset link has been sent' });
  });
});
