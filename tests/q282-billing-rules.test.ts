// Q217 + Q282: the pure billing rules. No DB, no Stripe. Each title names the
// clause whose removal turns it red.
import { describe, it, expect } from 'vitest';
import { getTableColumns } from 'drizzle-orm';
import { companies, PLAN_CONFIGS } from '@shared/schema';
import { canMarkPastDue, planFieldsFor, NO_PLAN_CONFIG, PLAN_TYPES } from '../server/billingRules';

describe('Q217 canMarkPastDue', () => {
  it.each(['active', 'trialing'])('%s → true (a paying school may become past_due)', (s) => {
    expect(canMarkPastDue(s)).toBe(true);
  });

  it.each([['past_due'], ['unpaid'], ['canceled'], ['none'], [null], [undefined], ['']])('%s → false (red if a late payment_failed may revive or step back this status)', (s) => {
    expect(canMarkPastDue(s)).toBe(false);
  });
});

describe('Q282 planFieldsFor', () => {
  it.each(PLAN_TYPES)('canceled with plan %s → NO_PLAN_CONFIG (red if a canceled subscription gets the paid flags)', (plan) => {
    expect(planFieldsFor('canceled', plan)).toEqual(NO_PLAN_CONFIG);
  });

  it.each(PLAN_TYPES)('active with plan %s → that plan\'s PLAN_CONFIGS fields and planType', (plan) => {
    expect(planFieldsFor('active', plan)).toEqual({ planType: plan, ...PLAN_CONFIGS[plan] });
  });

  it.each(['trialing', 'past_due', 'unpaid', null])('%s keeps the plan (only canceled drops it)', (status) => {
    expect(planFieldsFor(status, 'professional')).toEqual({ planType: 'professional', ...PLAN_CONFIGS.professional });
  });

  it('returns a copy: changing the result never changes NO_PLAN_CONFIG', () => {
    const f = planFieldsFor('canceled', 'starter');
    f.staffUserLimit = 99;
    expect(NO_PLAN_CONFIG.staffUserLimit).toBe(3);
  });
});

describe('Q282 NO_PLAN_CONFIG', () => {
  it('equals the companies column defaults in shared/schema.ts, what a never-paid school has (red if a default or the constant changes alone)', () => {
    const cols = getTableColumns(companies);
    expect(NO_PLAN_CONFIG).toEqual({
      planType: cols.planType.default,
      staffUserLimit: cols.staffUserLimit.default,
      parentUserLimit: cols.parentUserLimit.default,
      parentPortalEnabled: cols.parentPortalEnabled.default,
      gpsEnabled: cols.gpsEnabled.default,
    });
    // The defaults themselves, so the comparison can't pass on two undefineds.
    expect(NO_PLAN_CONFIG).toEqual({ planType: 'starter', staffUserLimit: 3, parentUserLimit: 0, parentPortalEnabled: false, gpsEnabled: false });
  });
});
