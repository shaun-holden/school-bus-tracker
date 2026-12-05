import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Q254: the password-reset, driver-invitation and employee-invitation senders
// log at most an error's { name, message } (the Q212 shape) or a send's id,
// never the whole Resend error or result object (it can carry the recipient).
const ADDRESS = 'q254@example.invalid';
const sendMock = vi.fn();

vi.mock('resend', () => ({
  // A plain class (not vi.fn) so vi.restoreAllMocks() can't wipe it between tests.
  Resend: class {
    emails = { send: sendMock };
  },
}));

import {
  sendPasswordResetEmail,
  sendDriverInvitationEmail,
  sendEmployeeInvitationEmail,
} from '../server/emailService';

const senders: Array<[string, () => Promise<unknown>]> = [
  ['sendPasswordResetEmail', () => sendPasswordResetEmail(ADDRESS, 'a'.repeat(64), 'https://app.test/reset-password?token=x')],
  ['sendDriverInvitationEmail', () => sendDriverInvitationEmail(ADDRESS, 'Q254 Driver', 'Q254 Co', 'https://app.test/setup?token=x')],
  ['sendEmployeeInvitationEmail', () => sendEmployeeInvitationEmail(ADDRESS, 'Q254 Admin', 'admin', 'Q254 Co', 'https://app.test/setup?token=x')],
];

function stringify(a: unknown): string {
  if (typeof a === 'string') return a;
  if (a instanceof Error) return `${a.name} ${a.message} ${JSON.stringify(a)} ${JSON.stringify({ ...a })}`;
  try {
    return JSON.stringify(a) ?? String(a);
  } catch {
    return String(a);
  }
}

describe('Q254 send functions log only { name, message } of an error, never the whole object', () => {
  let logged: string[];

  beforeEach(() => {
    sendMock.mockReset();
    logged = [];
    vi.stubEnv('RESEND_API_KEY', 're_test_key');
    const capture = (...args: unknown[]) => {
      logged.push(args.map(stringify).join(' '));
    };
    vi.spyOn(console, 'error').mockImplementation(capture);
    vi.spyOn(console, 'log').mockImplementation(capture);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  for (const [name, send] of senders) {
    it(`${name}: a Resend error result logs { name, message } only (no recipient address)`, async () => {
      sendMock.mockResolvedValueOnce({ data: null, error: { name: 'x', message: 'y', to: ADDRESS } });
      const result = (await send()) as { success: boolean };
      expect(result.success).toBe(false);
      expect(logged.some((l) => l.includes('Resend API error'))).toBe(true);
      for (const l of logged) expect(l).not.toContain(ADDRESS);
    });

    it(`${name}: a thrown error logs { name, message } only (no recipient address)`, async () => {
      sendMock.mockRejectedValueOnce(Object.assign(new Error('q254-throw'), { to: ADDRESS }));
      const result = (await send()) as { success: boolean };
      expect(result.success).toBe(false);
      expect(logged.some((l) => l.includes('q254-throw'))).toBe(true);
      for (const l of logged) expect(l).not.toContain(ADDRESS);
    });
  }
});
