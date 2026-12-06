import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { CreateEmailOptions, CreateEmailResponse } from 'resend';

// Q35: the "new business signed up" email goes to SIGNUP_NOTIFY_EMAIL (set on
// Railway by hand), never to an address hardcoded in server code.
// Q262: typed like Resend's emails.send, so the mock-call tuples type-check.
const sendMock = vi.fn(async (_email: CreateEmailOptions): Promise<CreateEmailResponse> => ({ data: { id: 'email_1' }, error: null }));

vi.mock('resend', () => ({
  // A plain class (not vi.fn) so vi.restoreAllMocks() can't wipe it between tests.
  Resend: class {
    emails = { send: sendMock };
  },
}));

import { sendNewBusinessSignupNotification } from '../server/emailService';

describe('sendNewBusinessSignupNotification recipient (SIGNUP_NOTIFY_EMAIL)', () => {
  beforeEach(() => {
    sendMock.mockClear();
    vi.stubEnv('RESEND_API_KEY', 're_test_key');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('`if (!notifyEmail) return { success: false }`: unset SIGNUP_NOTIFY_EMAIL sends nothing', async () => {
    vi.stubEnv('SIGNUP_NOTIFY_EMAIL', '');
    const result = await sendNewBusinessSignupNotification(
      'Test Co', 'contact@company.test', 'Test Contact', 'pending_selection',
    );
    expect(result).toEqual({ success: false, error: 'SIGNUP_NOTIFY_EMAIL not set' });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('`if (!notifyEmail) …`: whitespace-only SIGNUP_NOTIFY_EMAIL sends nothing', async () => {
    vi.stubEnv('SIGNUP_NOTIFY_EMAIL', '   ');
    const result = await sendNewBusinessSignupNotification(
      'Test Co', 'contact@company.test', 'Test Contact', 'pending_selection',
    );
    expect(result.success).toBe(false);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('`to: notifyEmail`: the email goes to the SIGNUP_NOTIFY_EMAIL value (trimmed)', async () => {
    vi.stubEnv('SIGNUP_NOTIFY_EMAIL', ' owner@example.test ');
    const result = await sendNewBusinessSignupNotification(
      'Test Co', 'contact@company.test', 'Test Contact', 'pending_selection',
    );
    expect(result.success).toBe(true);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0][0]).toMatchObject({ to: 'owner@example.test' });
  });

  it('the recipient is read from SIGNUP_NOTIFY_EMAIL, not hardcoded (red if `to:` is a fixed address)', async () => {
    vi.stubEnv('SIGNUP_NOTIFY_EMAIL', '  alerts@notify.test  ');
    const result = await sendNewBusinessSignupNotification(
      'Test Co', 'contact@company.test', 'Test Contact', 'pending_selection',
    );
    expect(result.success).toBe(true);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0][0]).toMatchObject({ to: 'alerts@notify.test' });
  });

  it('`console.log(\'Sending new business signup notification\')`: no address in the log line', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('SIGNUP_NOTIFY_EMAIL', 'owner@example.test');
    await sendNewBusinessSignupNotification(
      'Test Co', 'contact@company.test', 'Test Contact', 'pending_selection',
    );
    const logged = logSpy.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
    expect(logged).toContain('Sending new business signup notification');
    expect(logged).not.toContain('owner@example.test');
  });

  it('Q212 escapeHtml: a business name `<a href="x">Approve</a>` arrives escaped in the HTML (red if escapeHtml is removed from the business name)', async () => {
    vi.stubEnv('SIGNUP_NOTIFY_EMAIL', 'owner@example.test');
    await sendNewBusinessSignupNotification(
      '<a href="x">Approve</a>', 'c<b>@company.test', 'Ann <i>Lee</i>', 'pending_selection', '<script>1</script>',
    );
    const html = String(sendMock.mock.calls[0][0].html);
    expect(html).toContain('&lt;a href=&quot;x&quot;&gt;Approve&lt;/a&gt;');
    expect(html).not.toContain('<a href="x">');
    expect(html).toContain('Ann &lt;i&gt;Lee&lt;/i&gt;');
    expect(html).toContain('c&lt;b&gt;@company.test');
    expect(html).toContain('&lt;script&gt;1&lt;/script&gt;');
    expect(html).not.toContain('<script>');
  });

  it('Q212: the subject is one line of plain text (no \\r or \\n from the business name)', async () => {
    vi.stubEnv('SIGNUP_NOTIFY_EMAIL', 'owner@example.test');
    await sendNewBusinessSignupNotification(
      'Evil Co\r\nBcc: x@evil.test', 'contact@company.test', 'Test Contact', 'pending_selection',
    );
    const subject = sendMock.mock.calls[0][0].subject;
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject).toContain('Evil Co');
  });

  it('Q212: success logs the email id only, never JSON.stringify of the result', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('SIGNUP_NOTIFY_EMAIL', 'owner@example.test');
    await sendNewBusinessSignupNotification('Test Co', 'contact@company.test', 'Test Contact', 'pending_selection');
    expect(logSpy).toHaveBeenCalledWith('Notification email sent', { id: 'email_1' });
    const logged = logSpy.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
    expect(logged).not.toContain('{"data"');
  });

  it('Q212: a Resend error, or a thrown error, logs only its name and message, never JSON.stringify of the result or the raw error', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('SIGNUP_NOTIFY_EMAIL', 'owner@example.test');

    // A Resend error carrying an extra field (not a fresh literal, so the extra field type-checks).
    const errorWithExtra = { name: 'validation_error' as const, message: 'bad from', statusCode: 422, extra: 'q212-extra' };
    sendMock.mockResolvedValueOnce({ data: null, error: errorWithExtra });
    const r1 = await sendNewBusinessSignupNotification('Test Co', 'contact@company.test', 'Test Contact', 'pending_selection');
    expect(r1.success).toBe(false);
    expect(errSpy).toHaveBeenCalledWith('Resend API error', { name: 'validation_error', message: 'bad from' });

    sendMock.mockRejectedValueOnce(Object.assign(new Error('network down'), { extra: 'q212-extra' }));
    const r2 = await sendNewBusinessSignupNotification('Test Co', 'contact@company.test', 'Test Contact', 'pending_selection');
    expect(r2.success).toBe(false);
    expect(errSpy).toHaveBeenCalledWith('Failed to send new business notification email', { name: 'Error', message: 'network down' });

    for (const call of [...logSpy.mock.calls, ...errSpy.mock.calls]) {
      for (const arg of call) {
        expect(arg).not.toBeInstanceOf(Error);
        expect(JSON.stringify(arg) ?? '').not.toContain('q212-extra');
      }
    }
  });
});
