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
const SELF = readFileSync(resolve(__dirname, 'q213-products-script.test.ts'), 'utf8');

// Q213 r2 (checklist S-15): no key-shaped literal in this file. Every key-like
// value is built at run time from pieces.
const key = (...parts: string[]) => parts.join('_');
// A key prefix followed by a key character. Built from pieces so it can't match its own source.
const KEY_SHAPED = new RegExp(['[sprk]k', '(live|test)', '[A-Za-z0-9]'].join('_'));
const BODY = SCRIPT.slice(SCRIPT.indexOf('async function seedStripeProducts()'));

describe('Q213 isStripeTestKey', () => {
  it.each([key('sk', 'test', 'abc123'), key('rk', 'test', 'abc123')])('%s → true', (value) => {
    expect(isStripeTestKey(value)).toBe(true);
  });

  it.each([
    [key('sk', 'live', 'abc123')], [key('rk', 'live', 'abc123')], [''], [undefined], [42],
    [key('pk', 'test', 'abc123')], [' ' + key('sk', 'test', 'abc123')],
  ])('%s → false (red if a live key, or anything but a test secret/restricted key, is accepted)', (value) => {
    expect(isStripeTestKey(value)).toBe(false);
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

  it('an auth or permission error logs only { type, code }, never its message (red if the message is logged for an auth error again)', () => {
    const at = BODY.indexOf("if (e?.type === 'StripeAuthenticationError' || e?.type === 'StripePermissionError') {");
    expect(at).toBeGreaterThan(-1);
    const branch = BODY.slice(at, BODY.indexOf('} else {', at));
    expect(branch).toContain("console.error('Error seeding Stripe products', { type: e?.type, code: e?.code });");
    expect(branch).not.toContain('message');
  });
});

describe('Q213 r2: no key-shaped strings (checklist S-15)', () => {
  it('neither this test file nor the products script holds a key-shaped string (red if a plain key-shaped literal comes back)', () => {
    expect(KEY_SHAPED.test(key('sk', 'live', 'x'))).toBe(true); // the pattern works
    expect(SELF).not.toMatch(KEY_SHAPED);
    expect(SCRIPT).not.toMatch(KEY_SHAPED);
  });
});
