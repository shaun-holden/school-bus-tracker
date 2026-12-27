// Q350: an invoice event that arrives BEFORE checkout.session.completed is
// never lost. The early invoice is ignored (no stored subscription yet), and
// checkout then writes the state Stripe reports for the subscription, so the
// end state is right whatever the order.
// Real HTTP through POST /api/stripe/webhook + real Postgres. The Stripe
// client is factory-mocked (the q212 pattern): constructEvent accepts only the
// made-up test signature and returns the posted JSON, and
// subscriptions.retrieve returns the made-up subscription. No network.
// Company A starts each case "checkout started": a stored customer id, no
// stored subscription, billing status none. Its billing fields are put back
// after every test. 0 logins.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies } from '@shared/schema';
import { useIntegrationHarness } from './harness';

const fake = vi.hoisted(() => {
  const SIG = 'q350-test-signature';
  const constructEvent = vi.fn((payload: Buffer, signature: string, _secret: string): unknown => {
    if (signature !== SIG) throw Object.assign(new Error('bad signature'), { type: 'StripeSignatureVerificationError' });
    return JSON.parse(payload.toString('utf8')) as unknown;
  });
  const subscriptionsRetrieve = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ status: 'active', items: { data: [] } }));
  const stripe = { webhooks: { constructEvent }, subscriptions: { retrieve: subscriptionsRetrieve } };
  return { SIG, stripe, constructEvent, subscriptionsRetrieve };
});

vi.mock('../../server/stripeClient', () => ({
  getUncachableStripeClient: vi.fn(async () => fake.stripe),
  getStripePublishableKey: vi.fn(async () => 'q350-test-publishable-value'),
  getStripeSecretKey: vi.fn(async () => 'q350-test-secret-value'),
}));

const h = useIntegrationHarness();

const CUS = 'cus_q350_fakeA';
const SUB = 'sub_q350_fakeS';
type Company = typeof companies.$inferSelect;
let original: Company;
let savedSecret: string | undefined;

const getA = async (): Promise<Company> => (await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA)))[0];
const setA = (fields: Partial<typeof companies.$inferInsert>) =>
  h.db.update(companies).set(fields).where(eq(companies.id, h.ids.companyA));

// The made-up subscription Stripe reports at checkout: this status, the professional plan.
const subscriptionWith = (status: string) => ({
  id: SUB,
  status,
  items: { data: [{ price: { product: { metadata: { planType: 'professional' } } } }] },
});

const checkoutCompleted = () => ({
  id: 'evt_q350_checkout', type: 'checkout.session.completed',
  data: { object: { id: 'cs_q350_fake', customer: CUS, subscription: SUB, metadata: { companyId: h.ids.companyA } } },
});
const invoiceEvent = (type: 'invoice.paid' | 'invoice.payment_failed', customer = CUS, subscription = SUB) => ({
  id: `evt_q350_${type}`, type,
  data: { object: { id: 'in_q350_fake', customer, subscription } },
});

const post = async (event: object) => {
  const res = await h.anon()
    .post('/api/stripe/webhook')
    .set('Content-Type', 'application/json')
    .set('stripe-signature', fake.SIG)
    .send(JSON.stringify(event));
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ received: true });
};

const billing = (c: Company) => ({
  stripeCustomerId: c.stripeCustomerId,
  stripeSubscriptionId: c.stripeSubscriptionId,
  billingStatus: c.billingStatus,
  planType: c.planType,
});
const PAID = { stripeCustomerId: CUS, stripeSubscriptionId: SUB, billingStatus: 'active', planType: 'professional' };

beforeAll(async () => {
  original = await getA();
  savedSecret = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = 'q350-test-signing-value';
});

afterAll(() => {
  if (savedSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
  else process.env.STRIPE_WEBHOOK_SECRET = savedSecret;
});

beforeEach(async () => {
  fake.constructEvent.mockClear();
  fake.subscriptionsRetrieve.mockReset();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await setA({ stripeCustomerId: CUS, stripeSubscriptionId: null, billingStatus: 'none', planType: 'starter' });
  expect(billing(await getA())).toEqual({ stripeCustomerId: CUS, stripeSubscriptionId: null, billingStatus: 'none', planType: 'starter' });
});

afterEach(async () => {
  vi.restoreAllMocks();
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
});

describe('Q350 invoice events before checkout completes are never lost', () => {
  it('(a) invoice.paid, THEN checkout.session.completed → a paid subscriber: active, professional, subscription stored (red if checkout stops writing the status Stripe reports)', async () => {
    fake.subscriptionsRetrieve.mockResolvedValue(subscriptionWith('active'));
    await post(invoiceEvent('invoice.paid'));
    // The early invoice is ignored: no subscription is stored yet.
    expect(billing(await getA())).toMatchObject({ stripeSubscriptionId: null, billingStatus: 'none' });
    await post(checkoutCompleted());
    expect(billing(await getA())).toEqual(PAID);
  });

  it("(b) invoice.payment_failed, THEN checkout.session.completed while Stripe reports the subscription incomplete → never shown as paid (red if checkout's `incomplete` → past_due mapping is removed)", async () => {
    fake.subscriptionsRetrieve.mockResolvedValue(subscriptionWith('incomplete'));
    await post(invoiceEvent('invoice.payment_failed'));
    expect(billing(await getA())).toMatchObject({ stripeSubscriptionId: null, billingStatus: 'none' });
    await post(checkoutCompleted());
    const after = billing(await getA());
    expect(after.stripeSubscriptionId).toBe(SUB);
    expect(after.billingStatus).not.toBe('active');
    expect(after.billingStatus).toBe('past_due');
  });

  it('(b2) invoice.payment_failed, THEN checkout.session.completed while Stripe reports past_due → past_due, not active', async () => {
    fake.subscriptionsRetrieve.mockResolvedValue(subscriptionWith('past_due'));
    await post(invoiceEvent('invoice.payment_failed'));
    await post(checkoutCompleted());
    expect(billing(await getA())).toMatchObject({ stripeSubscriptionId: SUB, billingStatus: 'past_due' });
  });

  it('(b3) after (b), the retried payment succeeds: invoice.paid → active (the incomplete school is not stuck)', async () => {
    fake.subscriptionsRetrieve.mockResolvedValue(subscriptionWith('incomplete'));
    await post(invoiceEvent('invoice.payment_failed'));
    await post(checkoutCompleted());
    fake.subscriptionsRetrieve.mockResolvedValue(subscriptionWith('active')); // Q528: Stripe's live status after the retried payment
    await post(invoiceEvent('invoice.paid'));
    expect(billing(await getA())).toEqual(PAID);
  });

  it('(b4) Q361: after (b), Stripe reports the subscription active: customer.subscription.updated → active (the past_due school recovers through the update event too)', async () => {
    fake.subscriptionsRetrieve.mockResolvedValue(subscriptionWith('incomplete'));
    await post(invoiceEvent('invoice.payment_failed'));
    await post(checkoutCompleted());
    expect(billing(await getA())).toMatchObject({ stripeSubscriptionId: SUB, billingStatus: 'past_due' });
    fake.subscriptionsRetrieve.mockResolvedValue(subscriptionWith('active'));
    await post({
      id: 'evt_q361_sub_updated', type: 'customer.subscription.updated',
      data: { object: { id: SUB, customer: CUS, status: 'active' } },
    });
    expect(billing(await getA())).toEqual(PAID);
  });

  it('(c) control, the normal order: checkout.session.completed, THEN invoice.paid → the same end state as (a) (red if checkout stops storing the subscription id)', async () => {
    fake.subscriptionsRetrieve.mockResolvedValue(subscriptionWith('active'));
    await post(checkoutCompleted());
    expect(billing(await getA())).toEqual(PAID);
    await post(invoiceEvent('invoice.paid'));
    expect(billing(await getA())).toEqual(PAID);
  });

  it("(d) invoice.paid for a customer and subscription no company has → 200, ignored, no company row changes (red if an unlinked invoice updates any company)", async () => {
    const snapshot = async () =>
      (await h.db.select({ id: companies.id, billingStatus: companies.billingStatus, sub: companies.stripeSubscriptionId, updatedAt: companies.updatedAt }).from(companies))
        .sort((x, y) => x.id.localeCompare(y.id))
        .map((r) => ({ ...r, updatedAt: r.updatedAt?.toISOString() ?? null }));
    const before = await snapshot();
    await post(invoiceEvent('invoice.paid', 'cus_q350_nobody', 'sub_q350_nobody'));
    expect(await snapshot()).toEqual(before);
    expect(fake.subscriptionsRetrieve).not.toHaveBeenCalled();
  });
});
