// Q217 + Q282: a late invoice.payment_failed never turns a cancelled (or
// unpaid) school into past_due, and a deleted subscription drops the school
// to the no-plan level (the schema defaults: staff 3, parents 0, no portal,
// no GPS flag, planType starter). No webhook writes a paid plan's flags for a
// canceled subscription; re-subscribing brings them all back.
// Real Postgres (Q4 harness); the Stripe client is factory-mocked (the q208 /
// q212 pattern), and webhook cases call WebhookHandlers.handleCustomLogic.
// companyA's billing and plan fields are put back after every test.
// Each title names the guard whose removal turns it red.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies, users, students, parentChildLinks } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

type FakeSubscription = { status: string; items: { data: Array<{ price?: { product?: { metadata?: Record<string, string> } }; current_period_end?: number }> }; trial_end?: number };

const fake = vi.hoisted(() => {
  const customersCreate = vi.fn(async (..._args: unknown[]) => ({ id: 'cus_fake_q282' }));
  const customersUpdate = vi.fn(async (..._args: unknown[]) => ({ id: 'cus_fake_q282' }));
  const sessionsCreate = vi.fn(async (..._args: unknown[]) => ({ id: 'cs_fake_q282', url: 'https://checkout.stripe.test/cs_fake_q282' }));
  const pricesRetrieve = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
    id: 'price_fake_q282', active: true, type: 'recurring',
    product: { id: 'prod_fake_q282', active: true, metadata: { app: 'school-bus-tracker', plan_type: 'professional' } },
  }));
  const pricesList = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ data: [] }));
  const subscriptionsRetrieve = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ status: 'active', items: { data: [] } }));
  const stripe = {
    customers: { create: customersCreate, update: customersUpdate },
    checkout: { sessions: { create: sessionsCreate } },
    subscriptions: { retrieve: subscriptionsRetrieve },
    prices: { retrieve: pricesRetrieve, list: pricesList },
  };
  return { stripe, customersCreate, customersUpdate, sessionsCreate, pricesRetrieve, pricesList, subscriptionsRetrieve };
});

vi.mock('../../server/stripeClient', () => ({
  getUncachableStripeClient: vi.fn(async () => fake.stripe),
  getStripePublishableKey: vi.fn(async () => 'pk_test_fake_q282'),
  getStripeSecretKey: vi.fn(async () => 'sk_test_fake_q282'),
}));

import { WebhookHandlers } from '../../server/webhookHandlers';
import { storage } from '../../server/storage';

const h = useIntegrationHarness();
let adminA: Agent;
let original: typeof companies.$inferSelect;

const CHECKOUT = '/api/business/create-checkout-session';
const T_END = 1_800_000_000;
const getA = async () => (await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA)))[0];
const setA = (fields: Partial<typeof companies.$inferInsert>) =>
  h.db.update(companies).set(fields).where(eq(companies.id, h.ids.companyA));

const PROFESSIONAL = { planType: 'professional', staffUserLimit: 5, parentUserLimit: null, parentPortalEnabled: true, gpsEnabled: true } as const;
const NO_PLAN = { planType: 'starter', staffUserLimit: 3, parentUserLimit: 0, parentPortalEnabled: false, gpsEnabled: false } as const;

/** A paying Professional school on sub_X / cus_A, with both dates set. */
const setProfessional = (billingStatus: 'active' | 'trialing' = 'active', subscription = 'sub_X') => setA({
  stripeCustomerId: 'cus_A', stripeSubscriptionId: subscription, billingStatus, ...PROFESSIONAL,
  currentPeriodEnd: new Date(T_END * 1000), trialEndsAt: new Date(T_END * 1000),
});

const sub = (status: string, plan = 'professional'): FakeSubscription => ({
  status, items: { data: [{ price: { product: { metadata: { plan_type: plan } } }, current_period_end: T_END }] },
});
const deleted = (id: string) => ({ type: 'customer.subscription.deleted', data: { object: { id, status: 'canceled' } } });
const updated = (id: string, status: string) => ({ type: 'customer.subscription.updated', data: { object: { id, status } } });
const paymentFailed = (subscription: string) => ({ type: 'invoice.payment_failed', data: { object: { id: 'in_q282', customer: 'cus_A', subscription } } });
const completed = (subscription: string) => ({
  type: 'checkout.session.completed',
  data: { object: { customer: 'cus_A', subscription, metadata: { companyId: h.ids.companyA } } },
});

const rowCounts = async () => ({
  users: (await h.db.select({ id: users.id }).from(users).where(eq(users.companyId, h.ids.companyA))).length,
  students: (await h.db.select({ id: students.id }).from(students).where(eq(students.companyId, h.ids.companyA))).length,
  links: (await h.db.select({ id: parentChildLinks.id }).from(parentChildLinks)).length,
});

const quiet = () => {
  const s = [vi.spyOn(console, 'log').mockImplementation(() => {}), vi.spyOn(console, 'warn').mockImplementation(() => {})];
  return { log: s[0], restore: () => s.forEach((x) => x.mockRestore()) };
};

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
});

describe('Q217 invoice.payment_failed only marks a paying school past_due (canMarkPastDue)', () => {
  it('1. stored canceled, payment_failed for the stored sub → stays canceled, and checkout then answers 200, not 409 ALREADY_SUBSCRIBED (red if canMarkPastDue lets canceled through)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'canceled' });
    const q = quiet();
    await WebhookHandlers.handleCustomLogic(paymentFailed('sub_X'));
    expect((await getA()).billingStatus).toBe('canceled');
    expect(q.log).toHaveBeenCalledWith('[billing] payment failed, billing status unchanged', {
      companyId: h.ids.companyA, invoiceId: 'in_q282', storedStatus: 'canceled',
    });
    q.restore();

    const res = await adminA.post(CHECKOUT).send({ priceId: 'price_fake_q282' });
    expect(res.status, res.text).toBe(200);
    expect(fake.sessionsCreate).toHaveBeenCalledTimes(1);
  });

  it('2. stored unpaid, payment_failed → stays unpaid (red if unpaid may step back to past_due)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: 'unpaid' });
    const q = quiet();
    await WebhookHandlers.handleCustomLogic(paymentFailed('sub_X'));
    q.restore();
    expect((await getA()).billingStatus).toBe('unpaid');
  });

  it.each(['active', 'trialing'] as const)('3. positive control: stored %s, payment_failed → past_due', async (stored) => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X', billingStatus: stored });
    fake.subscriptionsRetrieve.mockResolvedValueOnce(sub('past_due')); // Q487: Stripe's live status
    await WebhookHandlers.handleCustomLogic(paymentFailed('sub_X'));
    expect((await getA()).billingStatus).toBe('past_due');
  });
});

describe('Q282 subscription deleted drops the school to the no-plan level', () => {
  it('4. a Professional school, subscription deleted → canceled + 3 / 0 / false / false, planType starter, both dates null, customer and subscription ids kept, no user, student or link row touched (red if deleted writes the status only)', async () => {
    await setProfessional();
    expect(await getA()).toMatchObject({ billingStatus: 'active', ...PROFESSIONAL });
    const before = await rowCounts();

    await WebhookHandlers.handleCustomLogic(deleted('sub_X'));

    const row = await getA();
    expect(row).toMatchObject({ billingStatus: 'canceled', ...NO_PLAN, stripeCustomerId: 'cus_A', stripeSubscriptionId: 'sub_X' });
    expect(row.trialEndsAt).toBeNull();
    expect(row.currentPeriodEnd).toBeNull();
    expect(await rowCounts()).toEqual(before);
  });

  it('5. a downgraded school: the push fence drops its parents and POST /api/link-codes → 403 (red if the portal flag is left on)', async () => {
    await setProfessional();
    // Positive control: a Professional school's linked parent gets pushes.
    expect(await storage.filterPushRecipients([h.ids.parentA], h.ids.companyA)).toEqual([h.ids.parentA]);

    await WebhookHandlers.handleCustomLogic(deleted('sub_X'));

    expect(await storage.filterPushRecipients([h.ids.parentA], h.ids.companyA)).toEqual([]);
    const res = await adminA.post('/api/link-codes').send({ studentId: h.ids.studentA });
    expect(res.status, res.text).toBe(403);
  });

  it('6. deleted, then a late subscription updated whose retrieve says canceled (Professional product) → the flags stay at the no-plan level (red if updated writes PLAN_CONFIGS[planType] directly)', async () => {
    await setProfessional();
    await WebhookHandlers.handleCustomLogic(deleted('sub_X'));
    fake.subscriptionsRetrieve.mockResolvedValueOnce(sub('canceled'));

    await WebhookHandlers.handleCustomLogic(updated('sub_X', 'active'));

    expect(await getA()).toMatchObject({ billingStatus: 'canceled', ...NO_PLAN });
  });

  it('6b. checkout completed whose retrieved subscription is canceled (Professional product) → canceled at the no-plan level (red if checkout completed writes the paid flags)', async () => {
    await setA({ stripeCustomerId: 'cus_A', stripeSubscriptionId: null, billingStatus: 'none', ...NO_PLAN });
    fake.subscriptionsRetrieve.mockResolvedValueOnce(sub('canceled'));

    await WebhookHandlers.handleCustomLogic(completed('sub_C'));

    expect(await getA()).toMatchObject({ billingStatus: 'canceled', stripeSubscriptionId: 'sub_C', ...NO_PLAN });
  });

  it('7. deleted, then checkout completed for a new Professional subscription → every Professional flag back and the status live (re-subscribe restores the plan)', async () => {
    await setProfessional();
    await WebhookHandlers.handleCustomLogic(deleted('sub_X'));
    expect(await getA()).toMatchObject({ billingStatus: 'canceled', ...NO_PLAN });
    fake.subscriptionsRetrieve.mockResolvedValueOnce(sub('active'));

    await WebhookHandlers.handleCustomLogic(completed('sub_NEW'));

    const row = await getA();
    expect(row).toMatchObject({ billingStatus: 'active', stripeSubscriptionId: 'sub_NEW', ...PROFESSIONAL });
    expect(row.currentPeriodEnd?.getTime()).toBe(T_END * 1000);
  });

  it('8. re-subscribed (sub_NEW stored), then a late deleted for the OLD sub_X → nothing changes (red if deleted is not looked up by the deleted subscription\'s id)', async () => {
    await setProfessional('active', 'sub_NEW');
    const before = await getA();

    await WebhookHandlers.handleCustomLogic(deleted('sub_X'));

    const after = await getA();
    expect(after).toMatchObject({ billingStatus: 'active', stripeSubscriptionId: 'sub_NEW', ...PROFESSIONAL });
    expect(after.updatedAt?.getTime()).toBe(before.updatedAt?.getTime());
  });
});
