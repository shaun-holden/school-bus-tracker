// Q324: scripts/clear-company-data.ts --execute --clear-billing on school A.
// A's billing ids become NULL and its billing/plan columns match what the
// subscription-deleted webhook writes; B's billing is unchanged.
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies } from '@shared/schema';
import { clearCompanyData, type ClearResult } from '../../scripts/clear-company-data';
import { planFieldsFor } from '../../server/billingRules';
import { useIntegrationHarness } from './harness';
import { seedQ324, BILLING } from './q324-seed';

const h = useIntegrationHarness();
let res: ClearResult;
let bBefore: typeof companies.$inferSelect;

const company = async (id: string) => (await h.db.select().from(companies).where(eq(companies.id, id)))[0];

beforeAll(async () => {
  await seedQ324(h.ids);
  bBefore = await company(h.ids.companyB);
});

describe('Q324 clear-company-data --clear-billing', () => {
  it('a dry run with --clear-billing leaves A billing unchanged', async () => {
    const aBefore = await company(h.ids.companyA);
    expect(aBefore.stripeCustomerId).toBe(BILLING.A.stripeCustomerId);
    await clearCompanyData(
      h.pool,
      { companyId: h.ids.companyA, confirmName: 'A-Company', clearBilling: true, execute: false },
      { log: () => {} },
    );
    expect(await company(h.ids.companyA)).toEqual(aBefore);
  });

  it("with --execute: A's billing ids are NULL and status/plan match the webhook's deleted state; B unchanged", async () => {
    res = await clearCompanyData(
      h.pool,
      { companyId: h.ids.companyA, confirmName: 'A-Company', clearBilling: true, execute: true },
      { log: () => {} },
    );
    expect(res.lines).toContain('billing cleared: yes');
    expect(res.lines.at(-1)).toBe('EXECUTED: committed');

    const a = await company(h.ids.companyA);
    expect(a.stripeCustomerId).toBeNull();
    expect(a.stripeSubscriptionId).toBeNull();
    expect(a.billingStatus).toBe('canceled');
    expect(a.trialEndsAt).toBeNull();
    expect(a.currentPeriodEnd).toBeNull();
    const plan = planFieldsFor('canceled', 'starter');
    expect({
      planType: a.planType,
      staffUserLimit: a.staffUserLimit,
      parentUserLimit: a.parentUserLimit,
      parentPortalEnabled: a.parentPortalEnabled,
      gpsEnabled: a.gpsEnabled,
    }).toEqual(plan);
    // The seed's professional plan really changed (X-3).
    expect(plan.planType).toBe('starter');
    expect(a.name).toBe('A-Company');

    expect(await company(h.ids.companyB)).toEqual(bBefore);
    expect(bBefore.stripeCustomerId).toBe(BILLING.B.stripeCustomerId);
  });
});
