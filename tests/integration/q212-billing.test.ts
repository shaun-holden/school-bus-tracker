// Q212: payments follow-ups to Q208. The webhook's checkout write is a
// compare-and-swap, "subscription updated" writes from Stripe's current copy,
// trials stay trials, checkout accepts only a real plan's price, a new
// customer is created with stable params and named after, and no raw error
// object reaches a log.
// Real HTTP + real Postgres (Q4 harness); the Stripe client is factory-mocked
// (the q208 pattern), so no network call is possible. The webhook cases call
// WebhookHandlers.handleCustomLogic with fake events against the real DB.
// companyA's billing and plan fields are put back after every test.
// Each title names the clause whose removal turns it red; seeds are asserted first.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { inspect } from 'util';
import { eq } from 'drizzle-orm';
import { companies } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const fake = vi.hoisted(() => {
  const customersCreate = vi.fn(async (..._args: any[]) => ({ id: 'cus_fake_q212' }));
  const customersUpdate = vi.fn(async (..._args: any[]) => ({ id: 'cus_fake_q212' }));
  const sessionsCreate = vi.fn(async (..._args: any[]) => ({ id: 'cs_fake_q212', url: 'https://checkout.stripe.test/cs_fake_q212' }));
  const goodPrice = () => ({
    id: 'price_fake_q212', active: true, type: 'recurring',
    product: { id: 'prod_fake_q212', active: true, metadata: { app: 'school-bus-tracker', plan_type: 'starter' } },
  });
  const pricesRetrieve = vi.fn(async (..._args: any[]): Promise<any> => goodPrice());
  const pricesList = vi.fn(async (..._args: any[]): Promise<any> => ({ data: [] }));
  const subscriptionsRetrieve = vi.fn(async (..._args: any[]): Promise<any> => ({
    status: 'active',
    items: { data: [{ price: { product: { metadata: { planType: 'professional' } } } }] },
  }));
  const stripe = {
    customers: { create: customersCreate, update: customersUpdate },
    checkout: { sessions: { create: sessionsCreate } },
    subscriptions: { retrieve: subscriptionsRetrieve },
    prices: { retrieve: pricesRetrieve, list: pricesList },
  };
  return { stripe, customersCreate, customersUpdate, sessionsCreate, pricesRetrieve, pricesList, subscriptionsRetrieve, goodPrice };
});

vi.mock('../../server/stripeClient', () => ({
  getUncachableStripeClient: vi.fn(async () => fake.stripe),
  getStripePublishableKey: vi.fn(async () => 'pk_test_fake_q212'),
  getStripeSecretKey: vi.fn(async () => 'sk_test_fake_q212'),
}));

import { getStripePublishableKey } from '../../server/stripeClient';
import { WebhookHandlers } from '../../server/webhookHandlers';

const h = useIntegrationHarness();
let adminA: Agent;
let original: typeof companies.$inferSelect;

const PATH = '/api/business/create-checkout-session';
const PRICE = 'price_fake_q212';
const RAW_MARKER = 'q212-raw-request-marker';
const getA = async () => (await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA)))[0];
const setA = (fields: Partial<typeof companies.$inferInsert>) =>
  h.db.update(companies).set(fields).where(eq(companies.id, h.ids.companyA));

// A fake Stripe error: an Error instance whose `raw` carries the request.
const stripeError = (code: string, type = 'StripeAPIError') =>
  Object.assign(new Error(`stripe failed: ${code}`), { type, code, raw: { marker: RAW_MARKER, code } });

const spies: Array<{ mockRestore: () => void }> = [];
const spy = <T extends { mockRestore: () => void }>(s: T): T => { spies.push(s); return s; };
const quietConsole = () => ({
  error: spy(vi.spyOn(console, 'error').mockImplementation(() => {})),
  warn: spy(vi.spyOn(console, 'warn').mockImplementation(() => {})),
  log: spy(vi.spyOn(console, 'log').mockImplementation(() => {})),
});
/** No console.* argument is an Error instance or carries the fake error's raw field. */
const expectNoRawError = (c: ReturnType<typeof quietConsole>) => {
  const calls = [...c.error.mock.calls, ...c.warn.mock.calls, ...c.log.mock.calls];
  for (const call of calls) {
    for (const arg of call) {
      expect(arg).not.toBeInstanceOf(Error);
      expect(inspect(arg, { depth: 10 })).not.toContain(RAW_MARKER);
    }
  }
};

const completed = (subscription: string, customer = 'cus_A') => ({
  type: 'checkout.session.completed',
  data: { object: { customer, subscription, metadata: { companyId: h.ids.companyA } } },
});
const updated = (id: string, status: string) => ({ type: 'customer.subscription.updated', data: { object: { id, status } } });
const invoicePaid = (subscription: string) => ({ type: 'invoice.paid', data: { object: { id: 'in_q212', customer: 'cus_A', subscription } } });
const T_END = 1_800_000_000;

beforeAll(async () => {
  original = await getA();
  // 1 login (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
});

beforeEach(() => {
  for (const f of [fake.customersCreate, fake.customersUpdate, fake.sessionsCreate, fake.pricesRetrieve, fake.pricesList, fake.subscriptionsRetrieve]) f.mockClear();
});

afterEach(async () => {
  await setA({
    stripeCustomerId: original.stripeCustomerId,
    stripeSubscriptionId: original.stripeSubscriptionId,
    billingStatus: original.billingStatus,
    planType: original.planType,
    staffUserLimit: original.staffUserLimit,
    parentUserLimit: original.parentUserLimit,
    parentPortalEnabled: original.parentPortalEnabled,
    gpsEnabled: original.gpsEnabled,
    currentPeriodEnd: original.currentPeriodEnd,
    trialEndsAt: original.trialEndsAt,
  });
  while (spies.length) spies.pop()!.mockRestore();
});

describe('Q212 webhook: checkout completed is a compare-and-swap', () => {
  it('another checkout writes sub_Z while ours retrieves sub_Y → the row keeps sub_Z and "[billing] duplicate subscription" (changed during checkout) is logged (red if the blind db.update is used again)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: null, billingStatus: 'none' });
    expect(await getA()).toMatchObject({ stripeSubscriptionId: null, billingStatus: 'none' });
    const c = quietConsole();
    fake.subscriptionsRetrieve.mockImplementationOnce(async () => {
      await setA({ stripeSubscriptionId: 'sub_Z', billingStatus: 'active', stripeCustomerId: 'cus_Z' });
      return { status: 'trialing', items: { data: [] } };
    });

    await WebhookHandlers.handleCustomLogic(completed('sub_Y', 'cus_Y'));

    expect(await getA()).toMatchObject({ stripeSubscriptionId: 'sub_Z', billingStatus: 'active', stripeCustomerId: 'cus_Z' });
    expect(c.warn).toHaveBeenCalledWith('[billing] duplicate subscription', {
      companyId: h.ids.companyA,
      storedSubscriptionId: 'sub_Z',
      newSubscriptionId: 'sub_Y',
      reason: 'changed during checkout',
    });
  });

  it('a re-send of the same event that raced itself (sub_Y already written mid-call) → returns quietly, no warning', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: null, billingStatus: 'none' });
    const c = quietConsole();
    fake.subscriptionsRetrieve.mockImplementationOnce(async () => {
      await setA({ stripeSubscriptionId: 'sub_Y', billingStatus: 'trialing' });
      return { status: 'trialing', items: { data: [] } };
    });

    await WebhookHandlers.handleCustomLogic(completed('sub_Y'));

    expect(await getA()).toMatchObject({ stripeSubscriptionId: 'sub_Y', billingStatus: 'trialing' });
    expect(c.warn).not.toHaveBeenCalled();
  });

  it('checkout completed with a trialing subscription → stored trialing with trialEndsAt (red if the fixed \'active\' is written again)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: null, billingStatus: 'none', trialEndsAt: null });
    fake.subscriptionsRetrieve.mockResolvedValueOnce({ status: 'trialing', trial_end: T_END, items: { data: [] } });

    await WebhookHandlers.handleCustomLogic(completed('sub_Y'));

    const row = await getA();
    expect(row).toMatchObject({ stripeSubscriptionId: 'sub_Y', billingStatus: 'trialing' });
    expect(row.trialEndsAt?.getTime()).toBe(T_END * 1000);
  });

  it('the retrieved subscription is canceled → stored canceled with the id, never active (red if canceled is written as active)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: null, billingStatus: 'none' });
    fake.subscriptionsRetrieve.mockResolvedValueOnce({ status: 'canceled', items: { data: [] } });

    await WebhookHandlers.handleCustomLogic(completed('sub_Y'));

    expect(await getA()).toMatchObject({ stripeSubscriptionId: 'sub_Y', billingStatus: 'canceled' });
  });

  it('period end on the first item only → currentPeriodEnd set at checkout (red if only the top-level current_period_end is read)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: null, billingStatus: 'none', currentPeriodEnd: null });
    fake.subscriptionsRetrieve.mockResolvedValueOnce({ status: 'active', items: { data: [{ current_period_end: T_END }] } });

    await WebhookHandlers.handleCustomLogic(completed('sub_Y'));

    expect((await getA()).currentPeriodEnd?.getTime()).toBe(T_END * 1000);
  });

  it('the subscription retrieve throws → the handler rejects, nothing is written, and the log holds no raw error (red if the raw error is logged again)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: null, billingStatus: 'none' });
    const c = quietConsole();
    fake.subscriptionsRetrieve.mockRejectedValueOnce(stripeError('api_connection_error', 'StripeConnectionError'));

    await expect(WebhookHandlers.handleCustomLogic(completed('sub_Y'))).rejects.toMatchObject({ code: 'api_connection_error' });

    expect(await getA()).toMatchObject({ stripeCustomerId: 'cus_A', stripeSubscriptionId: null, billingStatus: 'none' });
    expect(c.error).toHaveBeenCalledWith('[billing] subscription retrieve failed', {
      type: 'StripeConnectionError', code: 'api_connection_error', subscriptionId: 'sub_Y',
    });
    expectNoRawError(c);
  });
});

describe('Q212 webhook: subscription updated writes Stripe\'s current copy', () => {
  it('stored active; a late event says trialing but the retrieve says active → still active (red if the event\'s status is written)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'active' });
    expect((await getA()).billingStatus).toBe('active');
    fake.subscriptionsRetrieve.mockResolvedValueOnce({ status: 'active', items: { data: [] } });

    await WebhookHandlers.handleCustomLogic(updated('sub_X', 'trialing'));

    expect((await getA()).billingStatus).toBe('active');
  });

  it('the retrieve throws → the handler rejects (Stripe retries) and the row is unchanged, with no raw error logged (red if it returns 200 instead)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'active', planType: 'starter', currentPeriodEnd: null });
    const before = await getA();
    const c = quietConsole();
    fake.subscriptionsRetrieve.mockRejectedValueOnce(stripeError('rate_limit', 'StripeRateLimitError'));

    await expect(WebhookHandlers.handleCustomLogic(updated('sub_X', 'past_due'))).rejects.toMatchObject({ code: 'rate_limit' });

    const after = await getA();
    expect(after).toMatchObject({ billingStatus: 'active', planType: 'starter', currentPeriodEnd: null });
    expect(after.updatedAt?.getTime()).toBe(before.updatedAt?.getTime());
    expectNoRawError(c);
  });

  it('period end on the first item only → currentPeriodEnd set (red if only the top-level current_period_end is read)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'trialing', currentPeriodEnd: null });
    fake.subscriptionsRetrieve.mockResolvedValueOnce({ status: 'active', items: { data: [{ current_period_end: T_END }] } });

    await WebhookHandlers.handleCustomLogic(updated('sub_X', 'active'));

    const row = await getA();
    expect(row.billingStatus).toBe('active');
    expect(row.currentPeriodEnd?.getTime()).toBe(T_END * 1000);
  });
});

describe('Q212 webhook: invoice.paid only brings back past_due or unpaid', () => {
  it.each(['trialing', 'canceled'] as const)('a paid invoice on a %s school → billing status unchanged (red if invoice.paid writes active from any stored status)', async (stored) => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: stored });
    expect((await getA()).billingStatus).toBe(stored);
    const c = quietConsole();

    await WebhookHandlers.handleCustomLogic(invoicePaid('sub_X'));

    expect((await getA()).billingStatus).toBe(stored);
    expect(c.log).toHaveBeenCalledWith('[billing] invoice paid, billing status unchanged', {
      companyId: h.ids.companyA, invoiceId: 'in_q212', subscriptionId: 'sub_X', storedStatus: stored,
    });
  });

  it.each(['past_due', 'unpaid'] as const)('positive control: a paid invoice on a %s school → active', async (stored) => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: stored });
    await WebhookHandlers.handleCustomLogic(invoicePaid('sub_X'));
    expect((await getA()).billingStatus).toBe('active');
  });
});

describe('Q212 checkout accepts only a real plan\'s price', () => {
  beforeEach(async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: null, billingStatus: 'none' });
  });

  const expectUnknownPlan = async () => {
    const res = await adminA.post(PATH).send({ priceId: PRICE });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: 'UNKNOWN_PLAN', message: 'Unknown plan' });
    expect(fake.sessionsCreate).not.toHaveBeenCalled();
  };

  it('positive control: an active recurring price of an active plan product → 200, looked up with the product expanded', async () => {
    const res = await adminA.post(PATH).send({ priceId: PRICE });
    expect(res.status).toBe(200);
    expect(fake.pricesRetrieve).toHaveBeenCalledWith(PRICE, { expand: ['product'] });
    expect(fake.sessionsCreate).toHaveBeenCalledTimes(1);
  });

  it('an unknown price (Stripe resource_missing) → 400 UNKNOWN_PLAN, no session (red if resource_missing falls through to the 500)', async () => {
    fake.pricesRetrieve.mockRejectedValueOnce(stripeError('resource_missing', 'StripeInvalidRequestError'));
    quietConsole();
    await expectUnknownPlan();
  });

  it('any other price lookup error → today\'s 500, no session', async () => {
    fake.pricesRetrieve.mockRejectedValueOnce(stripeError('api_connection_error', 'StripeConnectionError'));
    const c = quietConsole();
    const res = await adminA.post(PATH).send({ priceId: PRICE });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to create checkout session' });
    expect(fake.sessionsCreate).not.toHaveBeenCalled();
    expectNoRawError(c);
  });

  it('a product with no plan_type → 400 UNKNOWN_PLAN', async () => {
    fake.pricesRetrieve.mockResolvedValueOnce({ ...fake.goodPrice(), product: { id: 'prod_x', active: true, metadata: {} } });
    await expectUnknownPlan();
  });

  it('a one-time price → 400 UNKNOWN_PLAN (red if price.type === \'recurring\' is not required)', async () => {
    fake.pricesRetrieve.mockResolvedValueOnce({ ...fake.goodPrice(), type: 'one_time' });
    await expectUnknownPlan();
  });

  it('an inactive price → 400 UNKNOWN_PLAN (red if price.active is not required)', async () => {
    fake.pricesRetrieve.mockResolvedValueOnce({ ...fake.goodPrice(), active: false });
    await expectUnknownPlan();
  });

  it('an inactive product → 400 UNKNOWN_PLAN', async () => {
    fake.pricesRetrieve.mockResolvedValueOnce({ ...fake.goodPrice(), product: { id: 'prod_x', active: false, metadata: { plan_type: 'starter' } } });
    await expectUnknownPlan();
  });

  it('a missing or non-string priceId → 400 "Price ID is required", Stripe never reached', async () => {
    for (const body of [{}, { priceId: '' }, { priceId: 42 }]) {
      const res = await adminA.post(PATH).send(body);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: 'Price ID is required' });
    }
    expect(fake.pricesRetrieve).not.toHaveBeenCalled();
  });
});

describe('Q212 checkout customer: stable create, then named', () => {
  it('customers.create gets only { metadata: { companyId } }; customers.update gets the company name and contact email (red if email/name go back into create)', async () => {
    await setA({ stripeCustomerId: null, stripeSubscriptionId: null, billingStatus: 'none' });
    const before = await getA();
    expect(before.stripeCustomerId).toBeNull();

    const res = await adminA.post(PATH).send({ priceId: PRICE });
    expect(res.status).toBe(200);
    expect(fake.customersCreate.mock.calls[0][0]).toEqual({ metadata: { companyId: h.ids.companyA } });
    expect(fake.customersUpdate.mock.calls[0]).toEqual(['cus_fake_q212', { email: before.contactEmail ?? undefined, name: before.name }]);
    expect((await getA()).stripeCustomerId).toBe('cus_fake_q212');
  });

  it('customers.update rejects → checkout still 200 with the session, and the log holds { type, code } only', async () => {
    await setA({ stripeCustomerId: null, stripeSubscriptionId: null, billingStatus: 'none' });
    fake.customersUpdate.mockRejectedValueOnce(stripeError('email_invalid', 'StripeInvalidRequestError'));
    const c = quietConsole();

    const res = await adminA.post(PATH).send({ priceId: PRICE });
    expect(res.status).toBe(200);
    expect(res.body.sessionId).toBe('cs_fake_q212');
    expect(c.error).toHaveBeenCalledWith('Error updating Stripe customer', { type: 'StripeInvalidRequestError', code: 'email_invalid' });
    expectNoRawError(c);
  });
});

describe('Q212 logs never carry a raw error', () => {
  it('GET /api/subscription-plans: prices.list throws → 500, and the log has no raw error', async () => {
    fake.pricesList.mockRejectedValueOnce(stripeError('api_error'));
    const c = quietConsole();
    const res = await adminA.get('/api/subscription-plans');
    expect(res.status).toBe(500);
    expect(c.error).toHaveBeenCalledWith('Error fetching subscription plans', expect.objectContaining({ code: 'api_error' }));
    expectNoRawError(c);
  });

  it('GET /api/stripe/publishable-key: the key read throws → 500, and the log has no raw error', async () => {
    vi.mocked(getStripePublishableKey).mockRejectedValueOnce(stripeError('key_missing'));
    const c = quietConsole();
    const res = await adminA.get('/api/stripe/publishable-key');
    expect(res.status).toBe(500);
    expect(c.error).toHaveBeenCalledWith('Error getting Stripe publishable key', expect.objectContaining({ code: 'key_missing' }));
    expectNoRawError(c);
  });
});
