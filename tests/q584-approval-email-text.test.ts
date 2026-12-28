import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Q584: the email a school gets on its first approval. No database; the mail
// client is mocked, so nothing is sent. Made-up names and addresses only.
// Each title names what turns it red.
const ADDRESS = 'q584-office@example.invalid';
const LINK = 'https://app.test/';
type Sent = { to: string; subject: string; html: string };
const sendMock = vi.fn(async (_m: Sent): Promise<any> => ({ data: { id: 'q584-id' }, error: null }));

vi.mock('resend', () => ({
  // A plain class (not vi.fn) so vi.restoreAllMocks() can't wipe it between tests.
  Resend: class {
    emails = { send: sendMock };
  },
}));

import { sendSchoolApprovedEmail } from '../server/emailService';

const last = (): Sent => {
  const call = sendMock.mock.calls[sendMock.mock.calls.length - 1];
  expect(call).toBeDefined();
  return call[0];
};
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

let logSpy: ReturnType<typeof vi.spyOn>;
let errSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  sendMock.mockClear();
  vi.stubEnv('RESEND_API_KEY', 're_made_up_q584');
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Q584 the school approved email', () => {
  it('the exact subject, heading, text, button and footer, to the given address with the given link', async () => {
    const r = await sendSchoolApprovedEmail(ADDRESS, 'Q584 School', LINK);
    expect(r.success).toBe(true);
    const { to, subject, html } = last();
    expect(to).toBe(ADDRESS);
    expect(subject).toBe('Q584 School is approved - SchoolBus Tracker');
    const t = text(html);
    expect(t).toContain('Your account is approved');
    expect(html).toContain('<h2 style="color: #f97316;">Your account is approved</h2>');
    expect(t).toContain('Good news: Q584 School has been approved. You can now sign in and set up your buses, routes and drivers.');
    expect(t).toContain('Sign In');
    expect(html).toContain(`<a href="${LINK}"`);
    expect(t).toContain('SchoolBus Tracker - Safe transportation for your children');
  });

  it('a school name with <b> is escaped in the HTML (red if escapeHtml is taken off the name)', async () => {
    await sendSchoolApprovedEmail(ADDRESS, 'Q584 <b>Bold</b> & Co', LINK);
    const { html } = last();
    expect(html).toContain('Q584 &lt;b&gt;Bold&lt;/b&gt; &amp; Co');
    expect(html).not.toContain('<b>Bold</b>');
  });

  it('a school name with a line break gives a one-line subject (red if oneLine is taken off the subject)', async () => {
    await sendSchoolApprovedEmail(ADDRESS, 'Q584 School\r\nBcc: q584-other@example.invalid', LINK);
    const { subject } = last();
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject).toBe('Q584 School Bcc: q584-other@example.invalid is approved - SchoolBus Tracker');
  });

  it('a link with & and a quote is escaped inside the href', async () => {
    await sendSchoolApprovedEmail(ADDRESS, 'Q584 School', 'https://app.test/?a=1&b="2');
    expect(last().html).toContain('<a href="https://app.test/?a=1&amp;b=&quot;2"');
  });

  it('the logs never carry the full address on success', async () => {
    await sendSchoolApprovedEmail(ADDRESS, 'Q584 School', LINK);
    const all = JSON.stringify([...logSpy.mock.calls, ...errSpy.mock.calls]);
    expect(all).not.toContain(ADDRESS);
    expect(all).toContain('q***@example.invalid');
  });

  it('a Resend error returns success: false, never throws, and logs no address', async () => {
    sendMock.mockResolvedValueOnce({ data: null, error: { name: 'q584_error', message: 'q584 failure', to: ADDRESS } });
    const r = await sendSchoolApprovedEmail(ADDRESS, 'Q584 School', LINK);
    expect(r.success).toBe(false);
    const errs = JSON.stringify(errSpy.mock.calls);
    expect(errs).toContain('q584_error');
    expect(JSON.stringify([...logSpy.mock.calls, ...errSpy.mock.calls])).not.toContain(ADDRESS);
    // Only the error's name and message: never the whole object (its `to`).
    expect(errs).not.toContain('"to"');
  });

  it('a thrown send returns success: false and never throws', async () => {
    sendMock.mockRejectedValueOnce(new Error('q584 network down'));
    const r = await sendSchoolApprovedEmail(ADDRESS, 'Q584 School', LINK);
    expect(r.success).toBe(false);
    expect(JSON.stringify(errSpy.mock.calls)).toContain('q584 network down');
  });

  it('no API key returns success: false and never throws', async () => {
    vi.stubEnv('RESEND_API_KEY', '');
    const r = await sendSchoolApprovedEmail(ADDRESS, 'Q584 School', LINK);
    expect(r.success).toBe(false);
    expect(sendMock).not.toHaveBeenCalled();
  });
});
