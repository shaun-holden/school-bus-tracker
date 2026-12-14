// Q349: GET /api/stripe/publishable-key (public) never serves a secret. The
// real stripeClient (not mocked) reads made-up env values. With a restricted
// key in the publishable variable the route answers its fixed 500, and
// neither the body nor any console argument carries the value. 0 logins.
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { useIntegrationHarness } from './harness';

const h = useIntegrationHarness();

const NAMES = ['VITE_STRIPE_PUBLISHABLE_KEY', 'STRIPE_PUBLISHABLE_KEY', 'STRIPE_SECRET_KEY'] as const;
type EnvName = (typeof NAMES)[number];
const METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

let saved: Partial<Record<EnvName, string>>;
let spies: MockInstance[];

const captured = (): string =>
  spies.flatMap((s) => s.mock.calls).map((args) => JSON.stringify(args, (_k, v: unknown) => (v instanceof Error ? { ...v, message: v.message, stack: v.stack } : v))).join('\n');

beforeEach(() => {
  saved = {};
  for (const name of NAMES) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  process.env.STRIPE_SECRET_KEY = 'sk_test_httpsecretonly';
  spies = METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});

afterEach(() => {
  for (const s of spies) s.mockRestore();
  for (const name of NAMES) {
    const value = saved[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('Q349 the public publishable-key route serves only pk_ keys', () => {
  it("the publishable variable holds rk_test_ → 500 with the fixed message; the body and every console argument are free of the value (red if getStripePublishableKey's `startsWith('pk_')` check is removed)", async () => {
    process.env.STRIPE_PUBLISHABLE_KEY = 'rk_test_FAKEFAKE123';
    const res = await h.anon().get('/api/stripe/publishable-key');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to get Stripe publishable key' });
    expect(res.text).not.toContain('FAKEFAKE123');
    expect(res.text).not.toContain('rk_test');
    const logs = captured();
    expect(logs).toContain('publishable_key_not_pk');
    expect(logs).not.toContain('FAKEFAKE123');
    expect(logs).not.toContain('rk_test');
  });

  it("Q357: a pk_test_ publishable key with a live secret → the fixed 500; no console argument carries either value (red if getStripePublishableKey's mode check is removed)", async () => {
    const liveTail = 'FAKELIVE456';
    process.env.STRIPE_SECRET_KEY = ['sk', 'live', liveTail].join('_');
    process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_fake123';
    const res = await h.anon().get('/api/stripe/publishable-key');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to get Stripe publishable key' });
    const logs = captured();
    expect(logs).toContain('publishable_key_mode_mismatch');
    for (const part of [liveTail, 'sk_live', 'fake123', 'pk_test']) {
      expect(logs).not.toContain(part);
      expect(res.text).not.toContain(part);
    }
  });

  it("the publishable variable holds pk_test_fake123 → 200 { publishableKey: 'pk_test_fake123' }", async () => {
    process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_fake123';
    const res = await h.anon().get('/api/stripe/publishable-key');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ publishableKey: 'pk_test_fake123' });
  });
});
