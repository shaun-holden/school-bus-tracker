// Q487: invoice.payment_failed can arrive after the school has already paid.
// handlePaymentFailed now asks Stripe for the subscription's live status and
// stores that: past_due/incomplete → past_due, unpaid → unpaid, anything else
// writes nothing. A failed read writes nothing and rethrows (Stripe retries);
// the write is guarded so a newer notice that landed meanwhile wins.
// Real Postgres (Q4 harness); the Stripe client is factory-mocked (the q282
// pattern). companyA's billing fields are put back after every test. Each
// title names what turns it red.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies } from '@shared/schema';
import { useIntegrationHarness } from './harness';

type FakeSubscription = { status: string; items: { data: unknown[] } };

const fake = vi.hoisted(() => {
  const subscriptionsRetrieve = vi.fn(async (..._args: unknown[]): Promise<FakeSubscription> => ({ status: 'active', items: { data: [] } }));
  const stripe = { subscriptions: { retrieve: subscriptionsRetrieve } };
  return { stripe, subscriptionsRetrieve };
});

vi.mock('../../server/stripeClient', () => ({
  getUncachableStripeClient: vi.fn(async () => fake.stripe),
  getStripePublishableKey: vi.fn(async () => 'pk_test_fake_q487'),
  getStripeSecretKey: vi.fn(async () => 'sk_test_fake_q487'),
}));

import { WebhookHandlers } from '../../server/webhookHandlers';

const h = useIntegrationHarness();
let original: typeof companies.$inferSelect;

const getA = async () => (await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA)))[0];
const setA = (fields: Partial<typeof companies.$inferInsert>) =>
  h.db.update(companies).set(fields).where(eq(companies.id, h.ids.companyA));
const paymentFailed = (subscription: string) => ({
  type: 'invoice.payment_failed', data: { object: { id: 'in_q487', customer: 'cus_q487', subscription } },
});
const live = (status: string): FakeSubscription => ({ status, items: { data: [] } });
/** A paying school on sub_q487 / cus_q487. */
const setPaying = (billingStatus: 'active' | 'trialing' = 'active') =>
  setA({ stripeCustomerId: 'cus_q487', stripeSubscriptionId: 'sub_q487', billingStatus });

beforeAll(async () => {
  original = await getA();
});

beforeEach(() => {
  fake.subscriptionsRetrieve.mockClear();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await setA({
    stripeCustomerId: original.stripeCustomerId,
    stripeSubscriptionId: original.stripeSubscriptionId,
    billingStatus: original.billingStatus,
  });
});

describe('Q487 a payment-failed notice stores the live status', () => {
  it('stored active, live active (paid since) → stays active and logs "live status kept" (red if past_due is stored without the live read)', async () => {
    await setPaying('active');
    fake.subscriptionsRetrieve.mockResolvedValueOnce(live('active'));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await WebhookHandlers.handleCustomLogic(paymentFailed('sub_q487'));
    expect((await getA()).billingStatus).toBe('active');
    expect(fake.subscriptionsRetrieve).toHaveBeenCalledTimes(1);
    expect(fake.subscriptionsRetrieve.mock.calls[0][0]).toBe('sub_q487');
    expect(log).toHaveBeenCalledWith('[billing] payment failed, live status kept', {
      companyId: h.ids.companyA, invoiceId: 'in_q487', liveStatus: 'active',
    });
  });

  it.each(['past_due', 'incomplete'] as const)('stored active, live %s → past_due', async (status) => {
    await setPaying('active');
    fake.subscriptionsRetrieve.mockResolvedValueOnce(live(status));
    await WebhookHandlers.handleCustomLogic(paymentFailed('sub_q487'));
    expect((await getA()).billingStatus).toBe('past_due');
  });

  it('stored trialing, live unpaid → unpaid', async () => {
    await setPaying('trialing');
    fake.subscriptionsRetrieve.mockResolvedValueOnce(live('unpaid'));
    await WebhookHandlers.handleCustomLogic(paymentFailed('sub_q487'));
    expect((await getA()).billingStatus).toBe('unpaid');
  });

  it('stored active, live canceled → unchanged (left to its own deleted notice)', async () => {
    await setPaying('active');
    fake.subscriptionsRetrieve.mockResolvedValueOnce(live('canceled'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await WebhookHandlers.handleCustomLogic(paymentFailed('sub_q487'));
    expect((await getA()).billingStatus).toBe('active');
  });

  it('the live read fails → throws, nothing is written, a safe error line is logged (red if the read error is swallowed)', async () => {
    await setPaying('active');
    const before = (await getA()).updatedAt;
    fake.subscriptionsRetrieve.mockRejectedValueOnce(Object.assign(new Error('made-up network drop'), { type: 'StripeConnectionError', code: 'made_up' }));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(WebhookHandlers.handleCustomLogic(paymentFailed('sub_q487'))).rejects.toThrow('made-up network drop');
    const after = await getA();
    expect(after.billingStatus).toBe('active');
    expect(after.updatedAt).toEqual(before);
    expect(err).toHaveBeenCalledWith('[billing] subscription retrieve failed', { type: 'StripeConnectionError', code: 'made_up', subscriptionId: 'sub_q487' });
  });

  it('the row turns canceled while the live read runs, live past_due → stays canceled (red if the guard on the write is dropped)', async () => {
    await setPaying('active');
    fake.subscriptionsRetrieve.mockImplementationOnce(async () => {
      await setA({ billingStatus: 'canceled' }); // a newer notice landed meanwhile
      return live('past_due');
    });
    await WebhookHandlers.handleCustomLogic(paymentFailed('sub_q487'));
    expect((await getA()).billingStatus).toBe('canceled');
  });

  it('the row moves to another subscription while the live read runs → the new one is not marked (red if the subscription id is dropped from the guard)', async () => {
    await setPaying('active');
    fake.subscriptionsRetrieve.mockImplementationOnce(async () => {
      await setA({ stripeSubscriptionId: 'sub_q487_new' });
      return live('past_due');
    });
    await WebhookHandlers.handleCustomLogic(paymentFailed('sub_q487'));
    expect(await getA()).toMatchObject({ stripeSubscriptionId: 'sub_q487_new', billingStatus: 'active' });
  });

  it('an invoice of another subscription → no live read at all, unchanged', async () => {
    await setPaying('active');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await WebhookHandlers.handleCustomLogic(paymentFailed('sub_other'));
    expect(fake.subscriptionsRetrieve).not.toHaveBeenCalled();
    expect((await getA()).billingStatus).toBe('active');
  });
});
