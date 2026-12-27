import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Q473: the driver and staff invite emails put names into the HTML as plain
// text (escapeHtml) and keep the subject on one line (oneLine), as the
// sign-up email does since Q212. No database; the mail client is mocked, so
// nothing is sent. Made-up names and addresses only. Each title names what
// turns it red.
const ADDRESS = 'q473@example.invalid';
const LINK = 'https://app.test/setup?token=q473abc';
type Sent = { to: string; subject: string; html: string };
const sendMock = vi.fn(async (_m: Sent) => ({ data: { id: 'q473-id' }, error: null }));

vi.mock('resend', () => ({
  // A plain class (not vi.fn) so vi.restoreAllMocks() can't wipe it between tests.
  Resend: class {
    emails = { send: sendMock };
  },
}));

import { sendDriverInvitationEmail, sendEmployeeInvitationEmail } from '../server/emailService';

const last = (): Sent => {
  const call = sendMock.mock.calls[sendMock.mock.calls.length - 1];
  expect(call).toBeDefined();
  return call[0];
};

beforeEach(() => {
  sendMock.mockClear();
  vi.stubEnv('RESEND_API_KEY', 're_made_up_q473');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Q473 the driver invite email', () => {
  it('a name with <b> and & comes out escaped, and the school name too (red if escapeHtml is taken off the driver\'s name)', async () => {
    await sendDriverInvitationEmail(ADDRESS, 'Al <b>Bold</b> & Co', 'Q473 <i>School</i>', LINK);
    const { html } = last();
    expect(html).toContain('Hello Al &lt;b&gt;Bold&lt;/b&gt; &amp; Co,');
    expect(html).not.toContain('<b>Bold</b>');
    expect(html).toContain('<strong>Q473 &lt;i&gt;School&lt;/i&gt;</strong>');
    expect(html).not.toContain('<i>School</i>');
  });

  it('a school name with a line break gives a one-line subject (red if oneLine is taken off the subject)', async () => {
    await sendDriverInvitationEmail(ADDRESS, 'Q473 Driver', 'Q473 School\r\nBcc: q473-other@example.invalid', LINK);
    const { subject } = last();
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject).toBe('Welcome to Q473 School Bcc: q473-other@example.invalid - Set Up Your Driver Account');
  });

  it('a normal name, the school and the link still read as before', async () => {
    await sendDriverInvitationEmail(ADDRESS, 'Sam Tester', 'Q473 School', LINK);
    const { html, subject, to } = last();
    expect(to).toBe(ADDRESS);
    expect(subject).toBe('Welcome to Q473 School - Set Up Your Driver Account');
    expect(html).toContain('<p>Hello Sam Tester,</p>');
    expect(html).toContain('a driver for <strong>Q473 School</strong>.');
    expect(html).toContain(`<a href="${LINK}"`);
  });

  it('a link with & and a quote is escaped inside the href', async () => {
    await sendDriverInvitationEmail(ADDRESS, 'Sam Tester', 'Q473 School', 'https://app.test/setup?token=a&x="y');
    expect(last().html).toContain('<a href="https://app.test/setup?token=a&amp;x=&quot;y"');
  });
});

describe('Q473 the staff invite email', () => {
  it('a name with <b> and & comes out escaped, and the school name too (red if escapeHtml is taken off the employee\'s name)', async () => {
    await sendEmployeeInvitationEmail(ADDRESS, 'Al <b>Bold</b> & Co', 'admin', 'Q473 <i>School</i>', LINK);
    const { html } = last();
    expect(html).toContain('Hello Al &lt;b&gt;Bold&lt;/b&gt; &amp; Co,');
    expect(html).not.toContain('<b>Bold</b>');
    expect(html).toContain('join <strong>Q473 &lt;i&gt;School&lt;/i&gt;</strong> as a <strong>Administrator</strong>.');
  });

  it('a school name with a line break gives a one-line subject (red if oneLine is taken off the subject)', async () => {
    await sendEmployeeInvitationEmail(ADDRESS, 'Q473 Staff', 'driver', 'Q473 School\nBcc: q473-other@example.invalid', LINK);
    const { subject } = last();
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject).toBe('Welcome to Q473 School Bcc: q473-other@example.invalid - Set Up Your Driver Account');
  });

  it('a normal name, the role and the link still read as before', async () => {
    await sendEmployeeInvitationEmail(ADDRESS, 'Sam Tester', 'admin', 'Q473 School', LINK);
    const { html, subject } = last();
    expect(subject).toBe('Welcome to Q473 School - Set Up Your Administrator Account');
    expect(html).toContain('<p>Hello Sam Tester,</p>');
    expect(html).toContain('join <strong>Q473 School</strong> as a <strong>Administrator</strong>.');
    expect(html).toContain(`<a href="${LINK}"`);
  });
});
