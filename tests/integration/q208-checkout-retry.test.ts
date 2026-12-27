// Q208: a retried checkout never makes a second subscription or customer,
// and the Stripe webhook keeps the school's live subscription (log only).
// Real HTTP + real Postgres (Q4 harness). The Stripe client is factory-mocked
// (the stripe-impersonation pattern), so no network call is possible. The
// webhook cases call WebhookHandlers.handleCustomLogic with fake events
// against the real DB; signature checking is not involved.
//
// companyA's billing and plan fields are put back after every test.
// Each title names the clause whose removal turns it red; seeds are asserted first.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const fake = vi.hoisted(() => {
  const customersCreate = vi.fn(async (..._args: any[]) => ({ id: 'cus_fake_q208' }));
  const sessionsCreate = vi.fn(async (..._args: any[]) => ({ id: 'cs_fake_q208', url: 'https://checkout.stripe.test/cs_fake_q208' }));
  // Q262: the return type names `status`, which the subscription.updated tests set.
  type FakeSubscription = { status?: string; items: { data: Array<{ price: { product: { metadata: { planType: string } } } }> } };
  const subscriptionsRetrieve = vi.fn(async (..._args: any[]): Promise<FakeSubscription> => ({
    items: { data: [{ price: { product: { metadata: { planType: 'professional' } } } }] },
  }));
  // Q212: checkout looks the price up; an active recurring starter price.
  const pricesRetrieve = vi.fn(async (..._args: any[]) => ({
    id: 'price_fake_q208', active: true, type: 'recurring',
    product: { id: 'prod_fake_q208', active: true, metadata: { app: 'school-bus-tracker', plan_type: 'starter' } },
  }));
  const customersUpdate = vi.fn(async (..._args: any[]) => ({ id: 'cus_fake_q208' }));
  const stripe = {
    customers: { create: customersCreate, update: customersUpdate },
    checkout: { sessions: { create: sessionsCreate } },
    subscriptions: { retrieve: subscriptionsRetrieve },
    prices: { retrieve: pricesRetrieve },
  };
  return { stripe, customersCreate, customersUpdate, sessionsCreate, subscriptionsRetrieve, pricesRetrieve };
});

vi.mock('../../server/stripeClient', () => ({
  getUncachableStripeClient: vi.fn(async () => fake.stripe),
  getStripePublishableKey: vi.fn(async () => 'pk_test_fake_q208'),
  getStripeSecretKey: vi.fn(async () => 'sk_test_fake_q208'),
}));

import { getUncachableStripeClient } from '../../server/stripeClient';
import { WebhookHandlers } from '../../server/webhookHandlers';

const h = useIntegrationHarness();
let adminA: Agent;
let original: typeof companies.$inferSelect;

const PATH = '/api/business/create-checkout-session';
const PRICE = 'price_fake_q208';
const getA = async () => (await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA)))[0];
const setA = (fields: Partial<typeof companies.$inferInsert>) =>
  h.db.update(companies).set(fields).where(eq(companies.id, h.ids.companyA));
const baseUrl = () => process.env.APP_URL || `https://${process.env.RAILWAY_PUBLIC_DOMAIN || 'localhost:5000'}`;

const stripeCalls = () => ({
  client: vi.mocked(getUncachableStripeClient).mock.calls.length,
  customers: fake.customersCreate.mock.calls.length,
  sessions: fake.sessionsCreate.mock.calls.length,
});
// console spies, restored after each test (the Stripe vi.fn fakes keep their implementations).
const spies: Array<{ mockRestore: () => void }> = [];
const spy = <T extends { mockRestore: () => void }>(s: T): T => { spies.push(s); return s; };
const sessionCall = (i = 0) => fake.sessionsCreate.mock.calls[i] as unknown as [any, { idempotencyKey: string }];

beforeAll(async () => {
  original = await getA();
  // 1 login (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
});

beforeEach(() => {
  vi.mocked(getUncachableStripeClient).mockClear();
  fake.customersCreate.mockClear();
  fake.sessionsCreate.mockClear();
  fake.subscriptionsRetrieve.mockClear();
  fake.pricesRetrieve.mockClear();
  fake.customersUpdate.mockClear();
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

describe('Q208 POST /api/business/create-checkout-session', () => {
  it('a school with a live subscription (sub_X, active) → 409 ALREADY_SUBSCRIBED and the Stripe SDK is never reached (red if the isLiveSubscription 409 is removed)', async () => {
    await setA({ stripeSubscriptionId: 'sub_X', billingStatus: 'active' });
    expect(await getA()).toMatchObject({ stripeSubscriptionId: 'sub_X', billingStatus: 'active' });

    const res = await adminA.post(PATH).send({ priceId: PRICE });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      code: 'ALREADY_SUBSCRIBED',
      message: 'This school already has a subscription. Contact support to change your plan.',
    });
    expect(stripeCalls()).toEqual({ client: 0, customers: 0, sessions: 0 });
    // Q212: the price lookup comes after the 409 too.
    expect(fake.pricesRetrieve).not.toHaveBeenCalled();
  });

  it('positive control: a canceled school (sub_X, canceled) → 200, it may subscribe again', async () => {
    await setA({ stripeSubscriptionId: 'sub_X', billingStatus: 'canceled', stripeCustomerId: 'cus_A' });
    const res = await adminA.post(PATH).send({ priceId: PRICE });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ url: 'https://checkout.stripe.test/cs_fake_q208', sessionId: 'cs_fake_q208' });
    expect(stripeCalls()).toEqual({ client: 1, customers: 0, sessions: 1 });
    expect(sessionCall()[0].customer).toBe('cus_A');
  });

  it('checkout.sessions.create gets idempotencyKey checkout:<companyId>:<priceId>:<window>, and expires_at = (window + 1) * 600 + 2400 for that window (red if the checkout key is removed, or expires_at is built from Date.now())', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: null, billingStatus: 'none' });
    const nowSec = Date.now() / 1000;
    const res = await adminA.post(PATH).send({ priceId: PRICE });
    expect(res.status).toBe(200);

    const [params, options] = sessionCall();
    const m = new RegExp(`^checkout:${h.ids.companyA}:${PRICE}:(\\d+)$`).exec(options?.idempotencyKey ?? '');
    expect(m).not.toBeNull();
    const window = Number(m![1]);
    // The window comes from the key, so a 10-minute boundary can't flake it.
    expect(params.expires_at).toBe((window + 1) * 600 + 2400);
    expect(params.expires_at).toBeGreaterThanOrEqual(nowSec + 2100);
    // Every other param as before.
    expect(params).toMatchObject({
      customer: 'cus_A',
      mode: 'subscription',
      payment_method_types: ['card'],
      line_items: [{ price: PRICE, quantity: 1 }],
      subscription_data: { trial_period_days: 30 },
      metadata: { companyId: h.ids.companyA },
    });
  });

  it('a body successUrl / cancelUrl is ignored: the URLs sent to Stripe are server-built from the base URL (red if the body URLs are used again)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: null, billingStatus: 'none' });
    const res = await adminA.post(PATH).send({
      priceId: PRICE,
      successUrl: 'https://evil.example/paid',
      cancelUrl: 'https://evil.example/cancel',
    });
    expect(res.status).toBe(200);
    const [params] = sessionCall();
    expect(params.success_url).toBe(`${baseUrl()}/onboarding/success?session_id={CHECKOUT_SESSION_ID}`);
    expect(params.cancel_url).toBe(`${baseUrl()}/onboarding/plans`);
    expect(JSON.stringify(params)).not.toContain('evil.example');
  });

  it('customers.create gets { idempotencyKey: "customer:<companyId>" } and only stable params; customers.update names it from the company row, never the user\'s email (red if the customer key is removed, or email/name go back into create)', async () => {
    await setA({ stripeCustomerId: null, stripeSubscriptionId: null, billingStatus: 'none' });
    const before = await getA();
    expect(before.stripeCustomerId).toBeNull();

    const res = await adminA.post(PATH).send({ priceId: PRICE });
    expect(res.status).toBe(200);
    expect(fake.customersCreate).toHaveBeenCalledTimes(1);
    const [params, options] = fake.customersCreate.mock.calls[0] as unknown as [any, any];
    expect(options).toEqual({ idempotencyKey: `customer:${h.ids.companyA}` });
    expect(params).toEqual({ metadata: { companyId: h.ids.companyA } });
    // Q212: the name and email are set after the save won, from the company row.
    expect(fake.customersUpdate).toHaveBeenCalledTimes(1);
    expect(fake.customersUpdate.mock.calls[0]).toEqual(['cus_fake_q208', {
      email: before.contactEmail ?? undefined,
      name: before.name,
    }]);
    const [adminRow] = await h.db.select().from(users).where(eq(users.id, h.ids.adminA));
    if (adminRow.email && adminRow.email !== before.contactEmail) {
      expect(JSON.stringify(fake.customersUpdate.mock.calls)).not.toContain(adminRow.email);
    }
    expect((await getA()).stripeCustomerId).toBe('cus_fake_q208');
  });

  it('two clicks at once agree on one customer: another request saves cus_OTHER while ours is creating, the row keeps cus_OTHER and the session uses it (red if the customer id is saved with a blind updateCompany)', async () => {
    await setA({ stripeCustomerId: null, stripeSubscriptionId: null, billingStatus: 'none' });
    expect((await getA()).stripeCustomerId).toBeNull();
    fake.customersCreate.mockImplementationOnce(async () => {
      await setA({ stripeCustomerId: 'cus_OTHER' });
      return { id: 'cus_fake_q208' };
    });

    const res = await adminA.post(PATH).send({ priceId: PRICE });
    expect(res.status).toBe(200);
    expect((await getA()).stripeCustomerId).toBe('cus_OTHER');
    expect(sessionCall()[0].customer).toBe('cus_OTHER');
    // Q212: this request's save lost, so it doesn't rename the other customer.
    expect(fake.customersUpdate).not.toHaveBeenCalled();
  });

  it('Stripe answers idempotency_key_in_use once (a real double-click) → retried once with the same key, then 200 (red if the idempotency_key_in_use retry is dropped)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: null, billingStatus: 'none' });
    fake.sessionsCreate.mockRejectedValueOnce(Object.assign(new Error('Keys in use'), { type: 'StripeIdempotencyError', code: 'idempotency_key_in_use' }));

    const res = await adminA.post(PATH).send({ priceId: PRICE });
    expect(res.status).toBe(200);
    expect(res.body.sessionId).toBe('cs_fake_q208');
    expect(fake.sessionsCreate).toHaveBeenCalledTimes(2);
    expect(sessionCall(1)[1].idempotencyKey).toBe(sessionCall(0)[1].idempotencyKey);
  });
});

describe('Q208 Stripe webhook keeps the stored subscription (log only)', () => {
  const completed = (subscription: string, customer: string) => ({
    type: 'checkout.session.completed',
    data: { object: { customer, subscription, metadata: { companyId: h.ids.companyA } } },
  });

  it('stored live sub_X, then checkout completed for sub_Y → row still sub_X, customer unchanged, "[billing] duplicate subscription" logged, Stripe never called (red if the "different live subscription" return is removed)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'active', planType: 'starter' });
    expect(await getA()).toMatchObject({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'active' });
    const warn = spy(vi.spyOn(console, 'warn').mockImplementation(() => {}));

    await WebhookHandlers.handleCustomLogic(completed('sub_Y', 'cus_B'));

    expect(await getA()).toMatchObject({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'active', planType: 'starter' });
    expect(warn).toHaveBeenCalledWith('[billing] duplicate subscription', {
      companyId: h.ids.companyA,
      storedSubscriptionId: 'sub_X',
      newSubscriptionId: 'sub_Y',
    });
    expect(fake.subscriptionsRetrieve).not.toHaveBeenCalled();
    expect(vi.mocked(getUncachableStripeClient)).not.toHaveBeenCalled();
  });

  it('stored canceled sub_X, then a late re-send of checkout completed for sub_X → still canceled (red if a same-id re-send writes again)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'canceled' });
    expect((await getA()).billingStatus).toBe('canceled');

    await WebhookHandlers.handleCustomLogic(completed('sub_X', 'cus_A'));

    expect(await getA()).toMatchObject({ stripeSubscriptionId: 'sub_X', billingStatus: 'canceled' });
  });

  it('positive control: stored canceled sub_X, then checkout completed for sub_Y → sub_Y written, active, plan from Stripe', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'canceled', planType: 'starter' });

    await WebhookHandlers.handleCustomLogic(completed('sub_Y', 'cus_A'));

    expect(await getA()).toMatchObject({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_Y', billingStatus: 'active', planType: 'professional' });
    expect(fake.subscriptionsRetrieve).toHaveBeenCalledTimes(1);
  });

  it('customer.subscription.updated: incomplete_expired → canceled; paused → billing status unchanged (red if unknown statuses map to active again)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'active' });
    fake.subscriptionsRetrieve.mockResolvedValueOnce({ status: 'incomplete_expired', items: { data: [] } });
    await WebhookHandlers.handleCustomLogic({ type: 'customer.subscription.updated', data: { object: { id: 'sub_X', status: 'incomplete_expired' } } });
    expect((await getA()).billingStatus).toBe('canceled');

    await setA({ billingStatus: 'trialing' });
    expect((await getA()).billingStatus).toBe('trialing');
    const log = spy(vi.spyOn(console, 'log').mockImplementation(() => {}));
    fake.subscriptionsRetrieve.mockResolvedValueOnce({ status: 'paused', items: { data: [] } });
    await WebhookHandlers.handleCustomLogic({ type: 'customer.subscription.updated', data: { object: { id: 'sub_X', status: 'paused' } } });
    expect((await getA()).billingStatus).toBe('trialing');
    expect(log).toHaveBeenCalledWith('[billing] unknown subscription status, billing status unchanged', {
      companyId: h.ids.companyA, subscriptionId: 'sub_X', status: 'paused',
    });
  });

  it('invoice.payment_failed for sub_Y on the school\'s customer, while sub_X is stored → status unchanged (red if the invoice subscription-id guard is removed)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'active' });
    await WebhookHandlers.handleCustomLogic({ type: 'invoice.payment_failed', data: { object: { id: 'in_1', customer: 'cus_A', subscription: 'sub_Y' } } });
    expect((await getA()).billingStatus).toBe('active');
  });

  it('positive control: invoice.payment_failed for the stored sub_X → past_due', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'active' });
    fake.subscriptionsRetrieve.mockResolvedValueOnce({ status: 'past_due', items: { data: [] } }); // Q487: Stripe's live status
    await WebhookHandlers.handleCustomLogic({ type: 'invoice.payment_failed', data: { object: { id: 'in_2', customer: 'cus_A', subscription: 'sub_X' } } });
    expect((await getA()).billingStatus).toBe('past_due');
  });

  it('invoice.paid naming sub_X only in invoice.parent.subscription_details.subscription → active (red if only invoice.subscription is read)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'past_due' });
    expect((await getA()).billingStatus).toBe('past_due');
    fake.subscriptionsRetrieve.mockResolvedValueOnce({ status: 'active', items: { data: [] } }); // Q528: Stripe's live status
    await WebhookHandlers.handleCustomLogic({
      type: 'invoice.paid',
      data: { object: { id: 'in_3', customer: 'cus_A', subscription: null, parent: { subscription_details: { subscription: 'sub_X' } } } },
    });
    expect((await getA()).billingStatus).toBe('active');
  });

  it('invoice.paid with no subscription id → status unchanged', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'canceled' });
    await WebhookHandlers.handleCustomLogic({ type: 'invoice.paid', data: { object: { id: 'in_4', customer: 'cus_A' } } });
    expect((await getA()).billingStatus).toBe('canceled');
  });
});
