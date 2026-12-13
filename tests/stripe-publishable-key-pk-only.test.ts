// Q349: getStripePublishableKey only ever returns a pk_ key (or '' when unset).
// A secret or restricted key in either publishable-key variable is refused,
// with no fallback, and the error never carries the value. All values are
// made up. Unit level, no DB.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getStripePublishableKey } from '../server/stripeClient';

const NAMES = ['VITE_STRIPE_PUBLISHABLE_KEY', 'STRIPE_PUBLISHABLE_KEY', 'STRIPE_SECRET_KEY'] as const;
type EnvName = (typeof NAMES)[number];
let saved: Record<EnvName, string | undefined>;

const setEnv = (values: Partial<Record<EnvName, string>>) => {
  for (const name of NAMES) {
    if (name === 'STRIPE_SECRET_KEY') continue;
    delete process.env[name];
  }
  for (const [name, value] of Object.entries(values)) process.env[name] = value;
};

// Everything the error carries: message, stack and every own property.
const errorText = (err: unknown): string =>
  err instanceof Error ? `${err.message}\n${JSON.stringify(err, Object.getOwnPropertyNames(err))}` : JSON.stringify(err);

const refusal = async (): Promise<unknown> => {
  try {
    await getStripePublishableKey();
  } catch (err) {
    return err;
  }
  throw new Error('expected getStripePublishableKey to refuse');
};

beforeEach(() => {
  saved = { VITE_STRIPE_PUBLISHABLE_KEY: undefined, STRIPE_PUBLISHABLE_KEY: undefined, STRIPE_SECRET_KEY: undefined };
  for (const name of NAMES) saved[name] = process.env[name];
  // getCredentials needs a secret to be set; this made-up one shares no text with the checks.
  process.env.STRIPE_SECRET_KEY = 'sk_test_unitsecretonly';
});

afterEach(() => {
  for (const name of NAMES) {
    const value = saved[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('Q349 getStripePublishableKey serves only pk_ keys', () => {
  it('the plain variable = pk_test_fake123 → returns it', async () => {
    setEnv({ STRIPE_PUBLISHABLE_KEY: 'pk_test_fake123' });
    await expect(getStripePublishableKey()).resolves.toBe('pk_test_fake123');
  });

  it("rk_test_ value → throws publishable_key_not_pk and the error never contains the value (red if the `startsWith('pk_')` check is removed)", async () => {
    setEnv({ STRIPE_PUBLISHABLE_KEY: 'rk_test_FAKEFAKE123' });
    const err = await refusal();
    expect((err as { code?: unknown }).code).toBe('publishable_key_not_pk');
    const text = errorText(err);
    expect(text).not.toContain('FAKEFAKE123');
    expect(text).not.toContain('rk_test');
  });

  it("sk_test_ value → the same refusal, nothing of the value in the error (red if the `startsWith('pk_')` check is removed)", async () => {
    setEnv({ STRIPE_PUBLISHABLE_KEY: 'sk_test_FAKEFAKE123' });
    const err = await refusal();
    expect((err as { code?: unknown }).code).toBe('publishable_key_not_pk');
    const text = errorText(err);
    expect(text).not.toContain('FAKEFAKE123');
    expect(text).not.toContain('sk_test_FAKE');
  });

  it('the VITE variable = sk_test_ with the plain variable = pk_test_fake123 → refused, no fallback (red if a refused VITE value falls back to the plain variable)', async () => {
    setEnv({ VITE_STRIPE_PUBLISHABLE_KEY: 'sk_test_FAKEFAKE123', STRIPE_PUBLISHABLE_KEY: 'pk_test_fake123' });
    const err = await refusal();
    expect((err as { code?: unknown }).code).toBe('publishable_key_not_pk');
    expect(errorText(err)).not.toContain('FAKEFAKE123');
  });

  it("both variables unset → '' as before", async () => {
    setEnv({});
    await expect(getStripePublishableKey()).resolves.toBe('');
  });
});
