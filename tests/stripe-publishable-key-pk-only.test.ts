// Q349: getStripePublishableKey only ever returns a pk_ key (or '' when unset).
// A secret or restricted key in either publishable-key variable is refused,
// with no fallback, and the error never carries the value. All values are
// made up. Unit level, no DB.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getStripePublishableKey } from '../server/stripeClient';

const NAMES = ['VITE_STRIPE_PUBLISHABLE_KEY', 'STRIPE_PUBLISHABLE_KEY', 'STRIPE_SECRET_KEY'] as const;
type EnvName = (typeof NAMES)[number];
let saved: Record<EnvName, string | undefined>;

// Q357: made-up live values, built from pieces so no full live-looking literal sits in the file.
const LIVE_SECRET_TAIL = 'FAKELIVE456';
const LIVE_SECRET = ['sk', 'live', LIVE_SECRET_TAIL].join('_');
const LIVE_PK_TAIL = 'fakepub789';
const LIVE_PK = ['pk', 'live', LIVE_PK_TAIL].join('_');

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

  it('Q357: the VITE variable = sk_test_ with the plain variable = pk_test_fake123 → returns pk_test_fake123, the VITE name is ignored (red if the VITE-prefixed name is read again)', async () => {
    setEnv({ VITE_STRIPE_PUBLISHABLE_KEY: 'sk_test_FAKEFAKE123', STRIPE_PUBLISHABLE_KEY: 'pk_test_fake123' });
    await expect(getStripePublishableKey()).resolves.toBe('pk_test_fake123');
  });

  it("Q357: the VITE variable = pk_test_fake123 with the plain variable unset → '' (red if the VITE-prefixed name is read again)", async () => {
    setEnv({ VITE_STRIPE_PUBLISHABLE_KEY: 'pk_test_fake123' });
    await expect(getStripePublishableKey()).resolves.toBe('');
  });

  it("Q357: a padded value is trimmed ('  pk_test_fake123  ' → 'pk_test_fake123'; all spaces → '') (red if the trim is removed)", async () => {
    setEnv({ STRIPE_PUBLISHABLE_KEY: '  pk_test_fake123  ' });
    await expect(getStripePublishableKey()).resolves.toBe('pk_test_fake123');
    setEnv({ STRIPE_PUBLISHABLE_KEY: '   ' });
    await expect(getStripePublishableKey()).resolves.toBe('');
  });

  it('Q357: a pk_live_ publishable key with an sk_test_ secret → refused publishable_key_mode_mismatch, neither value in the error (red if the mode check is removed)', async () => {
    setEnv({ STRIPE_PUBLISHABLE_KEY: LIVE_PK, STRIPE_SECRET_KEY: 'sk_test_FAKEFAKE123' });
    const err = await refusal();
    expect((err as { code?: unknown }).code).toBe('publishable_key_mode_mismatch');
    const text = errorText(err);
    for (const part of ['FAKEFAKE123', 'sk_test', LIVE_PK_TAIL, 'pk_live']) expect(text).not.toContain(part);
  });

  it('Q357: a pk_test_ publishable key with a live secret → refused publishable_key_mode_mismatch, neither value in the error (red if the mode check is removed)', async () => {
    setEnv({ STRIPE_PUBLISHABLE_KEY: 'pk_test_fake123', STRIPE_SECRET_KEY: LIVE_SECRET });
    const err = await refusal();
    expect((err as { code?: unknown }).code).toBe('publishable_key_mode_mismatch');
    const text = errorText(err);
    for (const part of [LIVE_SECRET_TAIL, 'sk_live', 'fake123', 'pk_test']) expect(text).not.toContain(part);
  });

  it('Q361: a pk_test_ publishable key with a live secret padded by spaces (leading and trailing) → still refused publishable_key_mode_mismatch, neither value in the error (red if the secret mode is read from the untrimmed value)', async () => {
    setEnv({ STRIPE_PUBLISHABLE_KEY: 'pk_test_fake123', STRIPE_SECRET_KEY: ` ${LIVE_SECRET} ` });
    const err = await refusal();
    expect((err as { code?: unknown }).code).toBe('publishable_key_mode_mismatch');
    const text = errorText(err);
    for (const part of [LIVE_SECRET_TAIL, 'sk_live', 'fake123', 'pk_test']) expect(text).not.toContain(part);
  });

  it('Q357: a pk_test_ publishable key with an unknown-prefix secret → returned, no mode check (red if an unknown secret prefix is treated as live)', async () => {
    setEnv({ STRIPE_PUBLISHABLE_KEY: 'pk_test_fake123', STRIPE_SECRET_KEY: 'unknownprefix_FAKEFAKE123' });
    await expect(getStripePublishableKey()).resolves.toBe('pk_test_fake123');
  });

  it("both variables unset → '' as before", async () => {
    setEnv({});
    await expect(getStripePublishableKey()).resolves.toBe('');
  });
});
