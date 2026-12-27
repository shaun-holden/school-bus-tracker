// Q528: invoice.paid can arrive after a newer payment has failed (the mirror
// of Q487). handleInvoicePaid now asks Stripe for the subscription's live
// status and stores that: active → active, trialing → trialing, anything else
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
  getStripePublishableKey: vi.fn(async () => 'pk_test_fake_q528'),
  getStripeSecretKey: vi.fn(async () => 'sk_test_fake_q528'),
}));

import { WebhookHandlers } from '../../server/webhookHandlers';

const h = useIntegrationHarness();
let original: typeof companies.$inferSelect;

const getA = async () => (await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA)))[0];
const setA = (fields: Partial<typeof companies.$inferInsert>) =>
  h.db.update(companies).set(fields).where(eq(companies.id, h.ids.companyA));
const invoicePaid = (subscription: string) => ({
  type: 'invoice.paid', data: { object: { id: 'in_q528', customer: 'cus_q528', subscription } },
});
const live = (status: string): FakeSubscription => ({ status, items: { data: [] } });
type Stored = 'active' | 'trialing' | 'past_due' | 'unpaid' | 'canceled';
/** A school on sub_q528 / cus_q528 with this stored billing status. */
const setStored = (billingStatus: Stored) =>
  setA({ stripeCustomerId: 'cus_q528', stripeSubscriptionId: 'sub_q528', billingStatus });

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

describe('Q528 a paid notice stores the live status', () => {
  it.each(['past_due', 'unpaid'] as const)('stored %s, live active → active (red if the live read or its active branch is dropped)', async (stored) => {
    await setStored(stored);
    fake.subscriptionsRetrieve.mockResolvedValueOnce(live('active'));
    await WebhookHandlers.handleCustomLogic(invoicePaid('sub_q528'));
    expect((await getA()).billingStatus).toBe('active');
    expect(fake.subscriptionsRetrieve).toHaveBeenCalledTimes(1);
    expect(fake.subscriptionsRetrieve.mock.calls[0][0]).toBe('sub_q528');
  });

  it.each(['past_due', 'unpaid'] as const)('stored %s, live the same → stays, logs "live status kept" (red if active is stored without the live read)', async (status) => {
    await setStored(status);
    fake.subscriptionsRetrieve.mockResolvedValueOnce(live(status));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await WebhookHandlers.handleCustomLogic(invoicePaid('sub_q528'));
    expect((await getA()).billingStatus).toBe(status);
    expect(log).toHaveBeenCalledWith('[billing] invoice paid, live status kept', {
      companyId: h.ids.companyA, invoiceId: 'in_q528', liveStatus: status,
    });
  });

  it('stored past_due, live trialing → trialing (red if trialing is left out)', async () => {
    await setStored('past_due');
    fake.subscriptionsRetrieve.mockResolvedValueOnce(live('trialing'));
    await WebhookHandlers.handleCustomLogic(invoicePaid('sub_q528'));
    expect((await getA()).billingStatus).toBe('trialing');
  });

  it.each(['canceled', 'incomplete', 'paused', 'made_up_status'])('stored past_due, live %s → unchanged', async (status) => {
    await setStored('past_due');
    fake.subscriptionsRetrieve.mockResolvedValueOnce(live(status));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await WebhookHandlers.handleCustomLogic(invoicePaid('sub_q528'));
    expect((await getA()).billingStatus).toBe('past_due');
  });

  it('the live read fails → throws, nothing is written, a safe error line is logged (red if the read error is swallowed)', async () => {
    await setStored('past_due');
    const before = (await getA()).updatedAt;
    fake.subscriptionsRetrieve.mockRejectedValueOnce(Object.assign(new Error('made-up network drop'), { type: 'StripeConnectionError', code: 'made_up' }));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(WebhookHandlers.handleCustomLogic(invoicePaid('sub_q528'))).rejects.toThrow('made-up network drop');
    const after = await getA();
    expect(after.billingStatus).toBe('past_due');
    expect(after.updatedAt).toEqual(before);
    expect(err).toHaveBeenCalledWith('[billing] subscription retrieve failed', { type: 'StripeConnectionError', code: 'made_up', subscriptionId: 'sub_q528' });
  });

  it('the row turns canceled while the live read runs, live active → stays canceled and logs the company id (red if the guard on the write is dropped)', async () => {
    await setStored('past_due');
    fake.subscriptionsRetrieve.mockImplementationOnce(async () => {
      await setA({ billingStatus: 'canceled' }); // a newer notice landed meanwhile
      return live('active');
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await WebhookHandlers.handleCustomLogic(invoicePaid('sub_q528'));
    expect((await getA()).billingStatus).toBe('canceled');
    expect(log).toHaveBeenCalledWith('[billing] invoice paid, row changed meanwhile, nothing written', { companyId: h.ids.companyA });
  });

  it('the row moves to another subscription while the live read runs → the new one is not marked active (red if the subscription id is dropped from the guard)', async () => {
    await setStored('past_due');
    fake.subscriptionsRetrieve.mockImplementationOnce(async () => {
      await setA({ stripeSubscriptionId: 'sub_q528_new' });
      return live('active');
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await WebhookHandlers.handleCustomLogic(invoicePaid('sub_q528'));
    expect(await getA()).toMatchObject({ stripeSubscriptionId: 'sub_q528_new', billingStatus: 'past_due' });
  });

  it('an invoice of another subscription → no live read at all, unchanged', async () => {
    await setStored('past_due');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await WebhookHandlers.handleCustomLogic(invoicePaid('sub_other'));
    expect(fake.subscriptionsRetrieve).not.toHaveBeenCalled();
    expect((await getA()).billingStatus).toBe('past_due');
  });

  it('stored active → no live read at all, unchanged (red if the Q212 stored-status check moves after the read)', async () => {
    await setStored('active');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await WebhookHandlers.handleCustomLogic(invoicePaid('sub_q528'));
    expect(fake.subscriptionsRetrieve).not.toHaveBeenCalled();
    expect((await getA()).billingStatus).toBe('active');
  });
});

describe('Q528 payment failed keeps its Q487 behaviour', () => {
  it('stored active, live past_due, row canceled during the read → stays canceled and logs the company id', async () => {
    await setStored('active');
    fake.subscriptionsRetrieve.mockImplementationOnce(async () => {
      await setA({ billingStatus: 'canceled' });
      return live('past_due');
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await WebhookHandlers.handleCustomLogic({
      type: 'invoice.payment_failed', data: { object: { id: 'in_q528', customer: 'cus_q528', subscription: 'sub_q528' } },
    });
    expect((await getA()).billingStatus).toBe('canceled');
    expect(log).toHaveBeenCalledWith('[billing] payment failed, row changed meanwhile, nothing written', { companyId: h.ids.companyA });
  });
});
