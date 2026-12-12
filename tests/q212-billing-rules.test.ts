// Q212: the pure billing rules added for the payments follow-ups. No DB, no
// Stripe. Each title names the clause whose removal turns it red.
import { describe, it, expect } from 'vitest';
import { planTypeOfProduct, subscriptionPeriodEnd, safeErrorFields } from '../server/billingRules';

describe('Q212 planTypeOfProduct', () => {
  const product = (metadata: Record<string, unknown>, active: unknown = true) => ({ id: 'prod_1', active, metadata });

  it.each(['starter', 'professional', 'enterprise'])('an active product with metadata.plan_type %s → %s', (plan) => {
    expect(planTypeOfProduct(product({ app: 'school-bus-tracker', plan_type: plan }))).toBe(plan);
  });

  it('metadata.planType only (no plan_type) → null (red if planType is read instead of plan_type: on a price it means monthly/yearly)', () => {
    expect(planTypeOfProduct(product({ planType: 'starter' }))).toBeNull();
  });

  it('a missing plan_type or an unknown value → null', () => {
    expect(planTypeOfProduct(product({}))).toBeNull();
    expect(planTypeOfProduct(product({ plan_type: 'gold' }))).toBeNull();
    expect(planTypeOfProduct({ id: 'prod_1', active: true })).toBeNull();
  });

  it('an inactive product → null (red if product.active is not required)', () => {
    expect(planTypeOfProduct(product({ plan_type: 'starter' }, false))).toBeNull();
    expect(planTypeOfProduct({ id: 'prod_1', metadata: { plan_type: 'starter' } })).toBeNull();
  });

  it('a product id string (not expanded), null or undefined → null', () => {
    expect(planTypeOfProduct('prod_1')).toBeNull();
    expect(planTypeOfProduct(null)).toBeNull();
    expect(planTypeOfProduct(undefined)).toBeNull();
  });
});

describe('Q212 subscriptionPeriodEnd', () => {
  it('reads the first item\'s current_period_end (red if only the top-level field is read)', () => {
    expect(subscriptionPeriodEnd({ items: { data: [{ current_period_end: 1_800_000_000 }] } })).toBe(1_800_000_000);
  });

  it('falls back to the top-level field (older API versions), else null', () => {
    expect(subscriptionPeriodEnd({ current_period_end: 1_700_000_000, items: { data: [{}] } })).toBe(1_700_000_000);
    expect(subscriptionPeriodEnd({ items: { data: [] } })).toBeNull();
    expect(subscriptionPeriodEnd(null)).toBeNull();
  });
});

describe('Q212 safeErrorFields', () => {
  it('keeps only the string name, type, code and message (never raw, the request or other fields)', () => {
    const err = Object.assign(new Error('boom'), {
      type: 'StripeInvalidRequestError', code: 'resource_missing', raw: { email: 'x@sbt.test' }, requestId: 'req_1',
    });
    expect(safeErrorFields(err)).toEqual({ name: 'Error', type: 'StripeInvalidRequestError', code: 'resource_missing', message: 'boom' });
    expect(safeErrorFields(null)).toEqual({ name: undefined, type: undefined, code: undefined, message: undefined });
  });
});
