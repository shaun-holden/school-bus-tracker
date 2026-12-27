import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'http';
import request from 'supertest';

// Q537: small leftovers. No database: the routes, the pool, the Vite logger
// and the webhook handler are mocked, and so is the mail client, so nothing
// is sent anywhere. Made-up ids, addresses and links only. Each title names
// what turns it red.
const MADE_UP_ID = 'cus_q537_made_up_customer';

const fake = vi.hoisted(() => ({
  processWebhook: vi.fn(async (..._args: unknown[]): Promise<void> => undefined),
  send: vi.fn(async (_m: { to: string; subject: string; html: string }) => ({ data: { id: 'q537-id' }, error: null })),
}));

vi.mock('../server/routes', () => ({
  registerRoutes: vi.fn(async (app: http.RequestListener) => http.createServer(app)),
}));
vi.mock('../server/db', () => ({ pool: { query: vi.fn(async () => ({ rows: [] })) }, db: {} }));
vi.mock('../server/vite', () => ({ log: vi.fn() }));
vi.mock('../server/webhookHandlers', () => ({
  WebhookHandlers: { processWebhook: fake.processWebhook },
}));
vi.mock('resend', () => ({
  // A plain class (not vi.fn) so vi.restoreAllMocks() can't wipe it between tests.
  Resend: class {
    emails = { send: fake.send };
  },
}));

import { createApp } from '../server/app';
import { sendPasswordResetEmail } from '../server/emailService';
import { ScriptRefusal, scriptErrorText } from '../scripts/build-schema-compare';

beforeEach(() => {
  fake.send.mockClear();
  fake.processWebhook.mockReset();
  vi.stubEnv('RESEND_API_KEY', 're_made_up_q537');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Q537 the payment webhook catch', () => {
  it('a failure whose message holds a made-up id → 400 with the same reply, and the log has name, type and code but not the id (red if the message is logged again)', async () => {
    fake.processWebhook.mockRejectedValueOnce(Object.assign(
      new Error(`No such customer: '${MADE_UP_ID}' for evt_q537_made_up`),
      { name: 'StripeInvalidRequestError', type: 'StripeInvalidRequestError', code: 'resource_missing' },
    ));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app } = await createApp({ requestLog: false });
    const res = await request(app)
      .post('/api/stripe/webhook')
      .set('stripe-signature', 'q537-made-up-signature')
      .set('content-type', 'application/json')
      .send('{"id":"evt_q537_made_up"}');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Webhook processing error' });
    expect(fake.processWebhook).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalledWith('Webhook error', {
      name: 'StripeInvalidRequestError', type: 'StripeInvalidRequestError', code: 'resource_missing',
    });
    const logged = JSON.stringify(err.mock.calls);
    expect(logged).not.toContain(MADE_UP_ID);
    expect(logged).not.toContain('evt_q537_made_up');
  });

  it('a good webhook still answers 200 { received: true }', async () => {
    const { app } = await createApp({ requestLog: false });
    const res = await request(app)
      .post('/api/stripe/webhook')
      .set('stripe-signature', 'q537-made-up-signature')
      .set('content-type', 'application/json')
      .send('{"id":"evt_q537_ok"}');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true });
  });
});

describe('Q537 the reset email link', () => {
  it('a link with " and & is escaped in the href (red if escapeHtml is taken off the reset link)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const link = 'https://app.test/reset?token=q537abc&x="><b>q537</b>';
    await sendPasswordResetEmail('q537@example.invalid', 'q537abc', link);
    const [{ html }] = fake.send.mock.calls[0];
    expect(html).toContain('href="https://app.test/reset?token=q537abc&amp;x=&quot;&gt;&lt;b&gt;q537&lt;/b&gt;"');
    expect(html).not.toContain('<b>q537</b>');
    expect(html).not.toContain('x="');
  });

  it('a normal link still reads as before', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const link = 'https://app.test/reset-password?token=q537abc';
    await sendPasswordResetEmail('q537@example.invalid', 'q537abc', link);
    const [{ html, to }] = fake.send.mock.calls[0];
    expect(to).toBe('q537@example.invalid');
    expect(html).toContain(`href="${link}"`);
  });
});

describe('Q537 the schema compare build script errors', () => {
  it('a database error prints a fixed text and its code, never its message; the script\'s own refusals keep their text', () => {
    const dbError = Object.assign(new Error('password authentication failed for user "q537_made_up_user" at q537-host.example.test'), { code: '28P01' });
    const text = scriptErrorText(dbError);
    expect(text).toBe('schema compare build failed: a database connection or query failed (code 28P01)');
    expect(text).not.toContain('q537_made_up_user');
    expect(scriptErrorText(new Error('connect ECONNREFUSED q537-host'))).toContain('(code none)');
    expect(scriptErrorText(new ScriptRefusal('migration 0001_x failed (code 42601)'))).toBe('migration 0001_x failed (code 42601)');
  });
});
