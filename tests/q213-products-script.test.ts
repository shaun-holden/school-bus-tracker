// Q213: the Stripe products script writes the key the plans page reads
// (product metadata.plan_type), reuses what exists, and refuses a live key.
// The script runs itself on import, so this file NEVER imports it: it
// unit-tests the pure guard and source-scans the script.
// Each title names the clause whose removal turns it red.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { isStripeTestKey } from '../server/billingRules';

const SCRIPT = readFileSync(resolve(__dirname, '..', 'scripts/seed-stripe-products.ts'), 'utf8');
const BODY = SCRIPT.slice(SCRIPT.indexOf('async function seedStripeProducts()'));

describe('Q213 isStripeTestKey', () => {
  it.each(['sk_test_abc123', 'rk_test_abc123'])('%s → true', (key) => {
    expect(isStripeTestKey(key)).toBe(true);
  });

  it.each([
    ['sk_live_abc123'], ['rk_live_abc123'], [''], [undefined], [42], ['pk_test_abc123'], [' sk_test_abc123'],
  ])('%s → false (red if a live key, or anything but a test secret/restricted key, is accepted)', (key) => {
    expect(isStripeTestKey(key)).toBe(false);
  });
});

describe('Q213 scripts/seed-stripe-products.ts (source scan, never imported)', () => {
  it('the function body exists', () => {
    expect(BODY.length).toBeGreaterThan(100);
  });

  it('calls isStripeTestKey(process.env.STRIPE_SECRET_KEY) and exits 1 BEFORE getUncachableStripeClient() (red if the guard moves after the client creation)', () => {
    const guard = BODY.indexOf('isStripeTestKey(process.env.STRIPE_SECRET_KEY)');
    const client = BODY.indexOf('getUncachableStripeClient()');
    expect(guard).toBeGreaterThan(-1);
    expect(client).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(client);
    const between = BODY.slice(guard, client);
    expect(between).toContain("console.error('Refusing: this script runs only with a Stripe TEST key.');");
    expect(between).toContain('process.exit(1);');
  });

  it('never prints the key: no console line names STRIPE_SECRET_KEY', () => {
    for (const line of SCRIPT.split('\n').filter((l) => /console\.(log|error|warn|info)/.test(l))) {
      expect(line).not.toContain('STRIPE_SECRET_KEY');
    }
  });

  it('products get metadata plan_type, and no product create or update writes planType: (red if planType is written on products again)', () => {
    for (const call of ['stripe.products.create(', 'stripe.products.update(']) {
      const at = BODY.indexOf(call);
      expect(at).toBeGreaterThan(-1);
      const args = BODY.slice(at, BODY.indexOf('});', at));
      expect(args).toContain('plan_type: plan.planType');
      expect(args).not.toMatch(/\bplanType:/);
    }
    // Prices carry the interval, not a price-level planType.
    const price = BODY.slice(BODY.indexOf('stripe.prices.create('));
    expect(price.slice(0, price.indexOf('});'))).toContain('interval: wanted.label');
    expect(BODY).not.toMatch(/\bplanType:/);
  });

  it('reuses what exists: products.list({ active: true, limit: 100 }) with auto-paging and a plan_type match, and prices.list before prices.create (red if the products.list reuse is dropped)', () => {
    expect(BODY).toContain('for await (const product of stripe.products.list({ active: true, limit: 100 }))');
    expect(BODY).toContain('p.metadata?.plan_type === plan.planType');
    expect(BODY.indexOf('stripe.products.list(')).toBeLessThan(BODY.indexOf('stripe.products.create('));
    expect(BODY).toContain('stripe.prices.list({ product: product.id, active: true, type: \'recurring\'');
    expect(BODY.indexOf('stripe.prices.list(')).toBeLessThan(BODY.indexOf('stripe.prices.create('));
  });

  it('the catch logs only type, code and message, never the raw error', () => {
    const at = BODY.indexOf('} catch (error) {');
    expect(at).toBeGreaterThan(-1);
    const block = BODY.slice(at, BODY.indexOf('process.exit(1);', at));
    expect(block).toContain("console.error('Error seeding Stripe products', { type: e?.type, code: e?.code, message: e?.message });");
    expect(block).not.toMatch(/console\.error\([^)]*,\s*error\s*\)/);
  });
});
