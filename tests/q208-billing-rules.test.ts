// Q208: the pure billing rules (server/billingRules.ts) and the two client
// onError source pins. No DB, no Stripe. Each title names the clause whose
// removal turns it red.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  isLiveSubscription,
  checkoutWindow,
  checkoutExpiresAt,
  checkoutIdempotencyKey,
  customerIdempotencyKey,
  invoiceSubscriptionId,
  mapSubscriptionStatus,
  withIdempotencyRetry,
} from '../server/billingRules';

describe('Q208 isLiveSubscription', () => {
  const withId = (billingStatus: string | null) => ({ stripeSubscriptionId: 'sub_X', billingStatus });

  it.each(['trialing', 'active', 'past_due'])('%s with a subscription id → live (red if it leaves the live set)', (status) => {
    expect(isLiveSubscription(withId(status))).toBe(true);
  });

  it('unpaid with a subscription id → live (red if `unpaid` is dropped from the live set: Stripe still bills an unpaid subscription)', () => {
    expect(isLiveSubscription(withId('unpaid'))).toBe(true);
  });

  it.each(['none', 'canceled', null])('%s with a subscription id → not live (a cancelled school may subscribe again)', (status) => {
    expect(isLiveSubscription(withId(status))).toBe(false);
  });

  it.each(['trialing', 'active', 'past_due', 'unpaid', 'none', 'canceled'])('%s with NO subscription id → not live (red if the id check is dropped)', (status) => {
    expect(isLiveSubscription({ stripeSubscriptionId: null, billingStatus: status })).toBe(false);
    expect(isLiveSubscription({ billingStatus: status })).toBe(false);
  });
});

describe('Q208 checkout keys and expiry', () => {
  it('the window is 10 minutes, and expires_at is (window + 1) * 600 + 2400, 40-50 minutes ahead for any time in the window', () => {
    const start = 1_790_000_000_000 - (1_790_000_000_000 % 600_000);
    expect(checkoutWindow(start)).toBe(checkoutWindow(start + 599_999));
    expect(checkoutWindow(start + 600_000)).toBe(checkoutWindow(start) + 1);
    const w = checkoutWindow(start);
    expect(checkoutExpiresAt(w)).toBe((w + 1) * 600 + 2400);
    for (const now of [start, start + 599_999]) {
      const ahead = checkoutExpiresAt(w) - now / 1000;
      expect(ahead).toBeGreaterThanOrEqual(40 * 60);
      expect(ahead).toBeLessThanOrEqual(50 * 60);
    }
  });

  it('keys: checkout:<company>:<price>:<window> and customer:<company>', () => {
    expect(checkoutIdempotencyKey('co1', 'price_1', 42)).toBe('checkout:co1:price_1:42');
    expect(customerIdempotencyKey('co1')).toBe('customer:co1');
  });
});

describe('Q208 invoiceSubscriptionId', () => {
  it('reads invoice.subscription (an id or an expanded object)', () => {
    expect(invoiceSubscriptionId({ subscription: 'sub_A' })).toBe('sub_A');
    expect(invoiceSubscriptionId({ subscription: { id: 'sub_A' } })).toBe('sub_A');
  });

  it('reads invoice.parent.subscription_details.subscription too (red if only invoice.subscription is read: newer API versions moved it)', () => {
    expect(invoiceSubscriptionId({ subscription: null, parent: { subscription_details: { subscription: 'sub_B' } } })).toBe('sub_B');
  });

  it('no subscription anywhere → null', () => {
    expect(invoiceSubscriptionId({})).toBeNull();
    expect(invoiceSubscriptionId({ subscription: '' })).toBeNull();
  });
});

describe('Q208 mapSubscriptionStatus', () => {
  it('the 5 known statuses map to themselves; incomplete_expired → canceled; any other → null (red if unknown statuses fall back to active)', () => {
    for (const s of ['trialing', 'active', 'past_due', 'canceled', 'unpaid']) expect(mapSubscriptionStatus(s)).toBe(s);
    expect(mapSubscriptionStatus('incomplete_expired')).toBe('canceled');
    expect(mapSubscriptionStatus('incomplete')).toBeNull();
    expect(mapSubscriptionStatus('paused')).toBeNull();
  });
});

describe('Q208 withIdempotencyRetry', () => {
  it('retries once on idempotency_key_in_use, and only once', async () => {
    const ok = vi.fn().mockRejectedValueOnce(Object.assign(new Error('in use'), { code: 'idempotency_key_in_use' })).mockResolvedValueOnce('done');
    await expect(withIdempotencyRetry(ok, 1)).resolves.toBe('done');
    expect(ok).toHaveBeenCalledTimes(2);

    const inUse = () => Object.assign(new Error('in use'), { code: 'idempotency_key_in_use' });
    const twice = vi.fn().mockRejectedValueOnce(inUse()).mockRejectedValueOnce(inUse());
    await expect(withIdempotencyRetry(twice, 1)).rejects.toMatchObject({ code: 'idempotency_key_in_use' });
    expect(twice).toHaveBeenCalledTimes(2);
  });

  it('any other error is thrown at once, no retry', async () => {
    const other = vi.fn().mockRejectedValueOnce(Object.assign(new Error('bad'), { code: 'resource_missing' }));
    await expect(withIdempotencyRetry(other, 1)).rejects.toMatchObject({ code: 'resource_missing' });
    expect(other).toHaveBeenCalledTimes(1);
  });
});

describe('Q208 client onError source pins', () => {
  const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
  const onErrorOf = (src: string) => {
    const i = src.indexOf('onError: (error: Error) => {');
    expect(i).toBeGreaterThan(-1);
    return src.slice(i, src.indexOf('\n    },', i));
  };

  it('onboarding-plans onError parses the "<status>: <json>" prefix and shows body.message', () => {
    const block = onErrorOf(read('client/src/pages/onboarding-plans.tsx'));
    expect(block).toContain('/^\\d{3}: ([\\s\\S]*)$/');
    expect(block).toContain('JSON.parse(match[1])');
    expect(block).toContain('title = body.message');
  });

  it('business-signup onError parses the prefix and, on ALREADY_REGISTERED, navigates to the sign-in target (red if the navigate is dropped)', () => {
    const block = onErrorOf(read('client/src/pages/business-signup.tsx'));
    expect(block).toContain('/^\\d{3}: ([\\s\\S]*)$/');
    expect(block).toContain('JSON.parse(match[1])');
    const at = block.indexOf("code === 'ALREADY_REGISTERED'");
    expect(at).toBeGreaterThan(-1);
    expect(block.slice(at)).toContain("navigate('/auth?redirect=/onboarding/plans')");
  });
});
