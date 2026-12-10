// Q324: scripts/clear-company-data.ts --execute --clear-billing on school A.
// A's billing ids become NULL and its billing/plan columns match what the
// subscription-deleted webhook writes; B's billing is unchanged.
// Q324b: --clear-billing first asks the billing provider (a fake here, never
// a real call) about the stored subscription and refuses while it is live.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies } from '@shared/schema';
import {
  clearCompanyData,
  LIVE_SUBSCRIPTION_REFUSAL,
  type ClearOptions,
  type ClearResult,
} from '../../scripts/clear-company-data';
import { planFieldsFor } from '../../server/billingRules';
import { useIntegrationHarness } from './harness';
import { seedQ324, snapshotAll, BILLING, type Snapshot } from './q324-seed';

const stripeFake = vi.hoisted(() => ({ retrieve: vi.fn() }));
vi.mock('../../server/stripeClient', () => ({
  getUncachableStripeClient: vi.fn(async () => ({ subscriptions: { retrieve: stripeFake.retrieve } })),
  getStripePublishableKey: vi.fn(async () => 'pk_test_fake_q324'),
  getStripeSecretKey: vi.fn(async () => 'sk_test_fake_q324'),
}));

const h = useIntegrationHarness();
let res: ClearResult;
let bBefore: typeof companies.$inferSelect;
let errSpy: MockInstance;

const company = async (id: string) => (await h.db.select().from(companies).where(eq(companies.id, id)))[0];
const optsA = (over: Partial<ClearOptions> = {}): ClearOptions => ({
  companyId: h.ids.companyA,
  confirmName: 'A-Company',
  clearBilling: true,
  execute: false,
  ...over,
});
const quiet = { log: () => {} };

function expectSame(before: Snapshot, after: Snapshot) {
  for (const [table, rows] of Array.from(before)) expect(after.get(table), `${table} changed`).toEqual(rows);
}

beforeAll(async () => {
  await seedQ324(h.ids);
  bBefore = await company(h.ids.companyB);
});

beforeEach(() => {
  stripeFake.retrieve.mockReset();
  errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  errSpy.mockRestore();
});

describe('Q324b --clear-billing asks the billing provider first', () => {
  it.each(['active', 'trialing', 'past_due', 'unpaid', 'incomplete'])(
    'a %s subscription is refused and nothing changes (red if the lookup is skipped)',
    async (status) => {
      stripeFake.retrieve.mockResolvedValue({ id: BILLING.A.stripeSubscriptionId, status });
      const before = await snapshotAll();
      await expect(clearCompanyData(h.pool, optsA({ execute: true }), quiet)).rejects.toThrow(LIVE_SUBSCRIPTION_REFUSAL);
      expect(stripeFake.retrieve).toHaveBeenCalledWith(BILLING.A.stripeSubscriptionId);
      expectSame(before, await snapshotAll());
    },
  );

  it('a network-type lookup error is refused, logged by name and code only, and nothing changes', async () => {
    stripeFake.retrieve.mockRejectedValue(
      Object.assign(new Error('connect ECONNRESET sub_q324_A parent-a@sbt.test'), { name: 'StripeConnectionError', type: 'StripeConnectionError' }),
    );
    const before = await snapshotAll();
    await expect(clearCompanyData(h.pool, optsA({ execute: true }), quiet)).rejects.toThrow(LIVE_SUBSCRIPTION_REFUSAL);
    const logged = errSpy.mock.calls.flat().map(String).join('\n');
    expect(logged).toContain('Billing lookup failed: StripeConnectionError (code none)');
    expect(logged).not.toMatch(/ECONNRESET|sub_q324_A|sbt\.test/);
    expectSame(before, await snapshotAll());
  });

  it('another kind of provider error (not resource_missing) is refused too', async () => {
    stripeFake.retrieve.mockRejectedValue(Object.assign(new Error('x'), { name: 'StripeAuthenticationError', code: 'api_key_expired' }));
    await expect(clearCompanyData(h.pool, optsA({ execute: true }), quiet)).rejects.toThrow(LIVE_SUBSCRIPTION_REFUSAL);
  });

  it('resource_missing (e.g. an old test-mode id) runs: "billing check: missing"', async () => {
    stripeFake.retrieve.mockRejectedValue(Object.assign(new Error('No such subscription'), { name: 'StripeInvalidRequestError', code: 'resource_missing' }));
    const r = await clearCompanyData(h.pool, optsA(), quiet);
    expect(r.lines).toContain('billing check: missing');
    expect(r.lines.at(-1)).toBe('DRY RUN: rolled back');
    expect(r.lines.join('\n')).not.toContain(BILLING.A.stripeSubscriptionId);
  });

  it('incomplete_expired runs: "billing check: canceled"', async () => {
    stripeFake.retrieve.mockResolvedValue({ status: 'incomplete_expired' });
    const r = await clearCompanyData(h.pool, optsA(), quiet);
    expect(r.lines).toContain('billing check: canceled');
  });

  it('a school with no subscription id needs no lookup: "billing check: none"', async () => {
    const r = await clearCompanyData(h.pool, { companyId: h.ids.companyC, confirmName: 'C-Company', clearBilling: true, execute: false }, quiet);
    expect(stripeFake.retrieve).not.toHaveBeenCalled();
    expect(r.lines).toContain('billing check: none');
  });

  it('without --clear-billing there is no lookup and no billing check line', async () => {
    const r = await clearCompanyData(h.pool, optsA({ clearBilling: false }), quiet);
    expect(stripeFake.retrieve).not.toHaveBeenCalled();
    expect(r.lines.some((l) => l.startsWith('billing check'))).toBe(false);
  });
});

describe('Q324 clear-company-data --clear-billing', () => {
  it('a dry run with --clear-billing leaves A billing unchanged', async () => {
    stripeFake.retrieve.mockResolvedValue({ status: 'canceled' });
    const aBefore = await company(h.ids.companyA);
    expect(aBefore.stripeCustomerId).toBe(BILLING.A.stripeCustomerId);
    await clearCompanyData(h.pool, optsA(), quiet);
    expect(await company(h.ids.companyA)).toEqual(aBefore);
  });

  it("with --execute (subscription canceled): A's billing ids are NULL and status/plan match the webhook's deleted state; B unchanged", async () => {
    stripeFake.retrieve.mockResolvedValue({ status: 'canceled' });
    res = await clearCompanyData(h.pool, optsA({ execute: true }), quiet);
    expect(res.lines).toContain('billing check: canceled');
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
