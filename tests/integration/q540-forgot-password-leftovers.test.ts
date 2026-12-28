// Q540: forgot-password sends at most one email per account every 2 minutes
// (read from the stored reset token or pending invite), sends nothing for an
// archived person, and a failed send lets the next ask send again. The reply
// never changes: the same 200 and text in every case. Email senders are mocked
// (tests/integration/setup.ts). The authLimiter key is reset before each case
// (this file asks more than 10 times; the limiter itself is unchanged).
// Q557: "nothing was sent" is checked without a fixed wait. A spy on the read
// the background work decides on (the password row, the pending invite) shows
// when it has read it; once that read has landed, the next step would already
// have started, so the checks look right then. An archived person stops before
// any read, so there the check waits for a later ask of an active person to be
// sent, and that person's read never comes for the archived one.
// Logins: 0 (cap 8).
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { ipKeyGenerator } from 'express-rate-limit';
import { driverInvitations, passwordCredentials, users } from '@shared/schema';
import { sendDriverInvitationEmail, sendEmployeeInvitationEmail, sendPasswordResetEmail } from '../../server/emailService';
import { authLimiter } from '../../server/customAuth';
import { hashToken } from '../../server/tokenHash';
import { storage } from '../../server/storage';
import { useIntegrationHarness } from './harness';
import { insertUser } from './seed';

const h = useIntegrationHarness();
const resetMail = vi.mocked(sendPasswordResetEmail);
const driverMail = vi.mocked(sendDriverInvitationEmail);
const staffMail = vi.mocked(sendEmployeeInvitationEmail);
const REPLY = { status: 200, body: { message: 'If an account exists with that email, a reset link has been sent' } };

const RESET_EMAIL = 'q540-reset-parent@sbt.test';
const FAIL_EMAIL = 'q540-fail-parent@sbt.test';
const INVITE_EMAIL = 'q540-invited-driver@sbt.test';
const INVITE_FAIL_EMAIL = 'q540-invite-fail-driver@sbt.test';
const INVITE_THROW_EMAIL = 'q557-invite-throw-driver@sbt.test';
const ARCHIVED_PW_EMAIL = 'q540-archived-pw@sbt.test';
const ARCHIVED_NOPW_EMAIL = 'q540-archived-nopw@sbt.test';
const ids: Record<string, string> = {};

/** Ask, and check the reply is always the same. */
async function ask(email: string) {
  const res = await h.anon().post('/api/auth/forgot-password').send({ email });
  expect({ status: res.status, body: res.body }).toEqual(REPLY);
}
const cred = async (userId: string) =>
  (await h.db.select().from(passwordCredentials).where(eq(passwordCredentials.userId, userId)))[0];
const invites = (userId: string) =>
  h.db.select().from(driverInvitations).where(eq(driverInvitations.driverId, userId)).orderBy(desc(driverInvitations.createdAt));
const waitForCalls = (m: { mock: { calls: unknown[][] } }, n: number) =>
  vi.waitFor(() => expect(m.mock.calls.length).toBe(n), { timeout: 5000 });

let credRead: MockInstance<typeof storage.getPasswordCredentials>;
let inviteRead: MockInstance<typeof storage.getPendingInvitationByDriverId>;
let tokenWrite: MockInstance<typeof storage.setPasswordResetToken>;
let companyRead: MockInstance<typeof storage.getCompanyById>;
let inviteWrite: MockInstance<typeof storage.createDriverInvitation>;
const callsFor = (spy: { mock: { calls: unknown[][] } }, id: string) => spy.mock.calls.filter((c) => c[0] === id).length;
/**
 * Wait until the background work has made its next read for this user (more
 * than `before` reads), then let that read land. The work's own await on it
 * resumes first, so whatever it does next has already been called.
 */
async function readLanded(spy: MockInstance<(id: string) => Promise<unknown>>, id: string, before: number) {
  await vi.waitFor(() => expect(callsFor(spy, id)).toBeGreaterThan(before), { timeout: 5000 });
  const i = spy.mock.calls.map((c) => c[0]).lastIndexOf(id);
  await spy.mock.results[i].value;
}
/** Move a stored expiry back 3 minutes, as if the last email was 3 minutes ago. */
const resetSentMinutesAgo = (userId: string, min: number) =>
  h.db.update(passwordCredentials).set({ passwordResetExpires: new Date(Date.now() + 60 * 60_000 - min * 60_000) }).where(eq(passwordCredentials.userId, userId));
const inviteSentMinutesAgo = (userId: string, min: number) =>
  h.db.update(driverInvitations).set({ expiresAt: new Date(Date.now() + 24 * 3_600_000 - min * 60_000) })
    .where(and(eq(driverInvitations.driverId, userId), eq(driverInvitations.status, 'pending')));

beforeAll(async () => {
  ids.reset = await insertUser({ email: RESET_EMAIL, firstName: 'Qforty', lastName: 'Reset', role: 'parent', companyId: h.ids.companyA }, { password: true });
  ids.fail = await insertUser({ email: FAIL_EMAIL, firstName: 'Qforty', lastName: 'Fail', role: 'parent', companyId: h.ids.companyA }, { password: true });
  ids.invite = await insertUser({ email: INVITE_EMAIL, firstName: 'Qforty', lastName: 'Driver', role: 'driver', companyId: h.ids.companyA }, { password: false });
  ids.inviteFail = await insertUser({ email: INVITE_FAIL_EMAIL, firstName: 'Qforty', lastName: 'Driver', role: 'driver', companyId: h.ids.companyA }, { password: false });
  ids.archivedPw = await insertUser({ email: ARCHIVED_PW_EMAIL, firstName: 'Qforty', lastName: 'Gone', role: 'driver', companyId: h.ids.companyA, isActive: false }, { password: true });
  ids.archivedNoPw = await insertUser({ email: ARCHIVED_NOPW_EMAIL, firstName: 'Qforty', lastName: 'Gone', role: 'driver', companyId: h.ids.companyA, isActive: false }, { password: false });
  ids.inviteThrow = await insertUser({ email: INVITE_THROW_EMAIL, firstName: 'Qforty', lastName: 'Driver', role: 'driver', companyId: h.ids.companyA }, { password: false });
});

afterAll(async () => {
  await h.db.delete(users).where(inArray(users.id, Object.values(ids)));
});

beforeEach(async () => {
  resetMail.mockClear();
  driverMail.mockClear();
  staffMail.mockClear();
  credRead = vi.spyOn(storage, 'getPasswordCredentials');
  inviteRead = vi.spyOn(storage, 'getPendingInvitationByDriverId');
  tokenWrite = vi.spyOn(storage, 'setPasswordResetToken');
  companyRead = vi.spyOn(storage, 'getCompanyById');
  inviteWrite = vi.spyOn(storage, 'createDriverInvitation');
  for (const k of ['::ffff:127.0.0.1', '127.0.0.1', '::1']) {
    await authLimiter.resetKey(k);
    await authLimiter.resetKey(ipKeyGenerator(k));
  }
});

afterEach(() => {
  for (const spy of [credRead, inviteRead, tokenWrite, companyRead, inviteWrite]) spy.mockRestore();
});

describe('Q540 a reset email at most every 2 minutes', () => {
  it('two asks in a row → one email, and the first link is still the stored one (red if the 2-minute check for a reset is taken out)', async () => {
    await ask(RESET_EMAIL);
    await waitForCalls(resetMail, 1);
    const firstToken = String(resetMail.mock.calls[0][1]);
    const stored = await cred(ids.reset);
    expect(stored.passwordResetToken).toBe(hashToken(firstToken));

    const reads = callsFor(credRead, ids.reset);
    const writes = callsFor(tokenWrite, ids.reset);
    await ask(RESET_EMAIL);
    await readLanded(credRead, ids.reset, reads);
    expect(callsFor(tokenWrite, ids.reset)).toBe(writes);
    expect(resetMail).toHaveBeenCalledTimes(1);
    const still = await cred(ids.reset);
    expect(still.passwordResetToken).toBe(hashToken(firstToken));
    expect(still.passwordResetExpires).toEqual(stored.passwordResetExpires);
  });

  it('after the stored expiry is moved back 3 minutes → a second email with a new link', async () => {
    const firstHash = (await cred(ids.reset)).passwordResetToken;
    await resetSentMinutesAgo(ids.reset, 3);
    await ask(RESET_EMAIL);
    await waitForCalls(resetMail, 1);
    expect((await cred(ids.reset)).passwordResetToken).not.toBe(firstHash);
  });

  it('a failed send clears the token, so the next ask sends again at once', async () => {
    resetMail.mockResolvedValueOnce({ success: false, error: { name: 'ResendError', message: 'q540-fail' } } as never);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await ask(FAIL_EMAIL);
      await waitForCalls(resetMail, 1);
      await vi.waitFor(async () => expect((await cred(ids.fail)).passwordResetToken).toBeNull(), { timeout: 5000 });
    } finally {
      spy.mockRestore();
    }
    await ask(FAIL_EMAIL);
    await waitForCalls(resetMail, 2);
  });
});

describe('Q540 an invite email at most every 2 minutes (invited driver, no password)', () => {
  it('two asks in a row → one invite email, and the first link still verifies (red if the 2-minute check for an invite is taken out)', async () => {
    await ask(INVITE_EMAIL);
    await waitForCalls(driverMail, 1);
    const token = new URL(String(driverMail.mock.calls[0][3])).searchParams.get('token')!;

    const reads = callsFor(inviteRead, ids.invite);
    const companyReads = companyRead.mock.calls.length;
    const writes = callsFor(inviteWrite, ids.invite);
    await ask(INVITE_EMAIL);
    await readLanded(inviteRead, ids.invite, reads);
    expect(companyRead.mock.calls.length).toBe(companyReads);
    expect(callsFor(inviteWrite, ids.invite)).toBe(writes);
    expect(driverMail).toHaveBeenCalledTimes(1);
    const rows = await invites(ids.invite);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'pending', tokenHash: hashToken(token) });
    expect((await h.anon().get(`/api/driver-invitation/verify?token=${token}`)).status).toBe(200);
    expect(resetMail).not.toHaveBeenCalled();
    expect(await cred(ids.invite)).toBeUndefined();
  });

  it('after the stored expiry is moved back 3 minutes → a second invite email', async () => {
    await inviteSentMinutesAgo(ids.invite, 3);
    await ask(INVITE_EMAIL);
    await waitForCalls(driverMail, 1);
    const rows = await invites(ids.invite);
    expect(rows.filter((r) => r.status === 'pending')).toHaveLength(1);
    expect(rows).toHaveLength(2);
  });

  it('a failed invite email expires that invite, so the next ask sends again at once', async () => {
    driverMail.mockResolvedValueOnce({ success: false, error: { name: 'ResendError', message: 'q540-invite-fail' } } as never);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await ask(INVITE_FAIL_EMAIL);
      await waitForCalls(driverMail, 1);
      await vi.waitFor(async () => expect((await invites(ids.inviteFail)).map((r) => r.status)).toEqual(['expired']), { timeout: 5000 });
    } finally {
      spy.mockRestore();
    }
    await ask(INVITE_FAIL_EMAIL);
    await waitForCalls(driverMail, 2);
    expect((await invites(ids.inviteFail)).map((r) => r.status)).toEqual(['pending', 'expired']);
  });

  it('Q557: the sender throws after the invite is made → that invite is expired, and the next ask sends again', async () => {
    driverMail.mockRejectedValueOnce(new Error('q557-throw'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await ask(INVITE_THROW_EMAIL);
      await waitForCalls(driverMail, 1);
      await vi.waitFor(async () => expect((await invites(ids.inviteThrow)).map((r) => r.status)).toEqual(['expired']), { timeout: 5000 });
    } finally {
      spy.mockRestore();
    }
    await ask(INVITE_THROW_EMAIL);
    await waitForCalls(driverMail, 2);
    expect((await invites(ids.inviteThrow)).map((r) => r.status)).toEqual(['pending', 'expired']);
  });
});

/** Ask for the active reset parent (its last email moved back 3 minutes) and wait until that email is sent. */
async function activeAskSent() {
  await resetSentMinutesAgo(ids.reset, 3);
  await ask(RESET_EMAIL);
  await vi.waitFor(() => expect(resetMail.mock.calls.some((c) => c[0] === RESET_EMAIL)).toBe(true), { timeout: 5000 });
}

describe('Q540 an archived person gets nothing', () => {
  it('pre-check: both archived drivers are there and archived, one with a password row', async () => {
    const rows = await h.db.select().from(users).where(inArray(users.id, [ids.archivedPw, ids.archivedNoPw]));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.isActive === false)).toBe(true);
    expect(await cred(ids.archivedPw)).toBeDefined();
    expect(await cred(ids.archivedNoPw)).toBeUndefined();
  });

  it('with a password: no email and no token (red if the archived check is taken out)', async () => {
    const before = await cred(ids.archivedPw);
    await ask(ARCHIVED_PW_EMAIL);
    await activeAskSent();
    expect(callsFor(credRead, ids.archivedPw)).toBe(0);
    expect(resetMail.mock.calls.filter((c) => c[0] === ARCHIVED_PW_EMAIL)).toHaveLength(0);
    expect(driverMail).not.toHaveBeenCalled();
    expect(await cred(ids.archivedPw)).toEqual(before);
  });

  it('without a password: no email, no invite and no password row', async () => {
    await ask(ARCHIVED_NOPW_EMAIL);
    await activeAskSent();
    expect(callsFor(credRead, ids.archivedNoPw)).toBe(0);
    expect(resetMail.mock.calls.filter((c) => c[0] === ARCHIVED_NOPW_EMAIL)).toHaveLength(0);
    expect(driverMail).not.toHaveBeenCalled();
    expect(staffMail).not.toHaveBeenCalled();
    expect(await invites(ids.archivedNoPw)).toHaveLength(0);
    expect(await cred(ids.archivedNoPw)).toBeUndefined();
  });
});
