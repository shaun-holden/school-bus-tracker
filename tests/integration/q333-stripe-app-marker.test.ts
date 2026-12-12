// Q333: the Stripe account is shared with other apps, whose products may use
// the same plan_type words. A School Bus plan is a product with the app marker
// (APP_MARKER in server/billingRules.ts) AND a plan_type; the plans list reads
// every page of prices; checkout refuses another app's price; the plan seed
// never touches an unmarked product in live mode and creates nothing in live
// mode without --execute.
// Real HTTP + real Postgres (Q4 harness) for the routes; the Stripe client is
// factory-mocked (the q212 pattern), so no network call is possible. The seed
// is driven through seedPlans with a fake client and through
// seedStripeProducts with the mocked client; it never reaches Stripe.
// No key-shaped literal in this file (checklist S-15): keys are joined from parts.
// Each title names the clause whose removal turns it red.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies } from '@shared/schema';
import { APP_MARKER, hasAppMarker, isStripeLiveKey, isStripeTestKey, planTypeOfProduct } from '../../server/billingRules';
import { seedPlans, seedStripeProducts, parseSeedArgs } from '../../scripts/seed-stripe-products';
import { useIntegrationHarness, type Agent } from './harness';

const MARK = { [APP_MARKER.key]: APP_MARKER.value };

/** An async-iterable list result, like the Stripe SDK's auto-paging list. */
const iterable = <T,>(items: T[]) => ({
  async *[Symbol.asyncIterator]() {
    for (const item of items) yield item;
  },
});

const fake = vi.hoisted(() => {
  const sessionsCreate = vi.fn(async (..._args: any[]) => ({ id: 'cs_fake_q333', url: 'https://checkout.stripe.test/cs_fake_q333' }));
  const customersCreate = vi.fn(async (..._args: any[]) => ({ id: 'cus_fake_q333' }));
  const customersUpdate = vi.fn(async (..._args: any[]) => ({ id: 'cus_fake_q333' }));
  const pricesRetrieve = vi.fn(async (..._args: any[]): Promise<any> => null);
  const pricesList = vi.fn(async (..._args: any[]): Promise<any> => ({ data: [], has_more: false }));
  const pricesCreate = vi.fn();
  const productsList = vi.fn();
  const productsCreate = vi.fn();
  const productsUpdate = vi.fn();
  const getClient = vi.fn();
  const stripe = {
    customers: { create: customersCreate, update: customersUpdate },
    checkout: { sessions: { create: sessionsCreate } },
    prices: { retrieve: pricesRetrieve, list: pricesList, create: pricesCreate },
    products: { list: productsList, create: productsCreate, update: productsUpdate },
  };
  return { stripe, sessionsCreate, customersCreate, customersUpdate, pricesRetrieve, pricesList, pricesCreate, productsList, productsCreate, productsUpdate, getClient };
});

vi.mock('../../server/stripeClient', () => ({
  getUncachableStripeClient: vi.fn(async () => {
    fake.getClient();
    return fake.stripe;
  }),
  getStripePublishableKey: vi.fn(async () => ['pk', 'test', 'fakeq333'].join('_')),
  getStripeSecretKey: vi.fn(async () => ['sk', 'test', 'fakeq333'].join('_')),
}));

const h = useIntegrationHarness();
let adminA: Agent;
let original: typeof companies.$inferSelect;
const setA = (fields: Partial<typeof companies.$inferInsert>) =>
  h.db.update(companies).set(fields).where(eq(companies.id, h.ids.companyA));

const spies: MockInstance[] = [];
const quiet = () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  spies.push(log, error);
  return { log, error };
};

beforeAll(async () => {
  original = (await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA)))[0];
  adminA = await h.loginAs('adminA');
});

beforeEach(() => {
  for (const f of Object.values(fake)) if (typeof f === 'function' && 'mockReset' in f) (f as any).mockReset();
  fake.sessionsCreate.mockResolvedValue({ id: 'cs_fake_q333', url: 'https://checkout.stripe.test/cs_fake_q333' });
  fake.customersCreate.mockResolvedValue({ id: 'cus_fake_q333' });
  fake.customersUpdate.mockResolvedValue({ id: 'cus_fake_q333' });
});

afterEach(async () => {
  while (spies.length) spies.pop()!.mockRestore();
  await setA({
    stripeCustomerId: original.stripeCustomerId,
    stripeSubscriptionId: original.stripeSubscriptionId,
    billingStatus: original.billingStatus,
  });
});

describe('Q333 planTypeOfProduct needs the School Bus marker', () => {
  const product = (metadata: Record<string, unknown>, active: unknown = true) => ({ id: 'prod_q333', active, metadata });

  it('the marker is one constant: metadata.app = "school-bus-tracker"', () => {
    expect(APP_MARKER).toEqual({ key: 'app', value: 'school-bus-tracker' });
    expect(Object.isFrozen(APP_MARKER)).toBe(true);
  });

  it.each(['starter', 'professional', 'enterprise'])('with the marker, plan_type %s → that plan', (plan) => {
    expect(planTypeOfProduct(product({ ...MARK, plan_type: plan }))).toBe(plan);
  });

  it('plan_type but no marker (another app\'s product) → null (red if the marker check is dropped)', () => {
    expect(planTypeOfProduct(product({ plan_type: 'starter' }))).toBeNull();
    expect(hasAppMarker(product({ plan_type: 'starter' }))).toBe(false);
  });

  it('the marker key with a wrong value → null', () => {
    expect(planTypeOfProduct(product({ app: 'other-app', plan_type: 'starter' }))).toBeNull();
    expect(planTypeOfProduct(product({ app: 'School-Bus-Tracker', plan_type: 'starter' }))).toBeNull();
    expect(planTypeOfProduct(product({ application: 'school-bus-tracker', plan_type: 'starter' }))).toBeNull();
  });

  it('an inactive marked product → null', () => {
    expect(planTypeOfProduct(product({ ...MARK, plan_type: 'starter' }, false))).toBeNull();
  });

  it('the marker without a plan_type, or with an unknown one → null', () => {
    expect(planTypeOfProduct(product({ ...MARK }))).toBeNull();
    expect(planTypeOfProduct(product({ ...MARK, plan_type: 'elite' }))).toBeNull();
  });
});

describe('Q333 isStripeLiveKey', () => {
  const key = (...parts: string[]) => parts.join('_');
  it.each([key('sk', 'live', 'abc'), key('rk', 'live', 'abc')])('a live secret or restricted key → true', (value) => {
    expect(isStripeLiveKey(value)).toBe(true);
    expect(isStripeTestKey(value)).toBe(false);
  });
  it.each([[key('sk', 'test', 'abc')], [key('pk', 'live', 'abc')], [' ' + key('sk', 'live', 'abc')], [''], [undefined], [42]])(
    '%s → false',
    (value) => {
      expect(isStripeLiveKey(value)).toBe(false);
    },
  );
});

// ---------------------------------------------------------------------------
// GET /api/subscription-plans
// ---------------------------------------------------------------------------

const price = (id: string, product: Record<string, unknown>, amount = 4900, interval = 'month') => ({
  id,
  unit_amount: amount,
  currency: 'usd',
  recurring: { interval, interval_count: 1 },
  product,
});
const sbProduct = (plan: string) => ({
  id: `prod_sb_${plan}`, active: true, name: `School Bus ${plan}`, description: `${plan} plan`,
  metadata: { ...MARK, plan_type: plan, features: 'a,b' },
});
const otherProduct = (n: number, plan?: string) => ({
  id: `prod_other_${n}`, active: true, name: `Other ${n}`, description: 'another app',
  metadata: plan ? { plan_type: plan } : {},
});

describe('Q333 GET /api/subscription-plans reads every page and keeps only School Bus products', () => {
  // Page 1: 10 other-app prices (some with the same plan_type words). Page 2:
  // the 3 School Bus prices, another app's "starter" and an inactive marked one.
  const page1 = Array.from({ length: 10 }, (_, i) => price(`price_other_${i}`, otherProduct(i, ['starter', 'professional', 'enterprise'][i % 3])));
  const page2 = [
    price('price_sb_starter', sbProduct('starter'), 4900),
    price('price_other_p2', otherProduct(20, 'starter'), 4900),
    price('price_sb_professional', sbProduct('professional'), 9900),
    price('price_sb_inactive', { ...sbProduct('enterprise'), id: 'prod_sb_old', active: false }),
    price('price_sb_enterprise', sbProduct('enterprise'), 24900),
  ];

  beforeEach(async () => (await import('../../server/plansCache')).resetPlansCacheForTests());
  beforeEach(() => {
    fake.pricesList.mockImplementation(async (params: any) =>
      params?.starting_after === 'price_other_9' ? { data: page2, has_more: false } : { data: page1, has_more: true },
    );
  });

  it('15 prices on 2 pages → exactly the 3 School Bus plans, response shape unchanged (red if only page 1 is read, or the marker is not required)', async () => {
    const res = await adminA.get('/api/subscription-plans');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { id: 'price_sb_starter', productId: 'prod_sb_starter', name: 'School Bus starter', description: 'starter plan', amount: 4900, currency: 'usd', interval: 'month', intervalCount: 1, features: ['a', 'b'] },
      { id: 'price_sb_professional', productId: 'prod_sb_professional', name: 'School Bus professional', description: 'professional plan', amount: 9900, currency: 'usd', interval: 'month', intervalCount: 1, features: ['a', 'b'] },
      { id: 'price_sb_enterprise', productId: 'prod_sb_enterprise', name: 'School Bus enterprise', description: 'enterprise plan', amount: 24900, currency: 'usd', interval: 'month', intervalCount: 1, features: ['a', 'b'] },
    ]);
    expect(fake.pricesList).toHaveBeenCalledTimes(2);
    expect(fake.pricesList.mock.calls[0][0]).toEqual({ active: true, type: 'recurring', expand: ['data.product'], limit: 100 });
    expect(fake.pricesList.mock.calls[1][0]).toEqual({ active: true, type: 'recurring', expand: ['data.product'], limit: 100, starting_after: 'price_other_9' });
  });

  it('a single page (has_more false) is read once', async () => {
    fake.pricesList.mockReset();
    fake.pricesList.mockResolvedValue({ data: [price('price_sb_starter', sbProduct('starter'))], has_more: false });
    const res = await adminA.get('/api/subscription-plans');
    expect(res.status).toBe(200);
    expect(res.body.map((p: any) => p.id)).toEqual(['price_sb_starter']);
    expect(fake.pricesList).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Checkout
// ---------------------------------------------------------------------------

describe('Q333 checkout refuses another app\'s price', () => {
  const PATH = '/api/business/create-checkout-session';

  it('another app\'s price (same plan_type, no marker) → 400 UNKNOWN_PLAN, no session (red if the marker check is dropped)', async () => {
    fake.pricesRetrieve.mockResolvedValue({ id: 'price_other', active: true, type: 'recurring', product: otherProduct(1, 'starter') });
    const res = await adminA.post(PATH).send({ priceId: 'price_other' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: 'UNKNOWN_PLAN', message: 'Unknown plan' });
    expect(fake.pricesRetrieve).toHaveBeenCalledWith('price_other', { expand: ['product'] });
    expect(fake.sessionsCreate).not.toHaveBeenCalled();
  });

  it('positive control: a School Bus price → 200 with a session', async () => {
    await setA({ stripeCustomerId: null, stripeSubscriptionId: null, billingStatus: 'none' });
    fake.pricesRetrieve.mockResolvedValue({ id: 'price_sb_starter', active: true, type: 'recurring', product: sbProduct('starter') });
    const res = await adminA.post(PATH).send({ priceId: 'price_sb_starter' });
    expect(res.status).toBe(200);
    expect(fake.sessionsCreate).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// The plan seed
// ---------------------------------------------------------------------------

/** A fake Stripe client for the seed: products and prices from arrays, creates recorded. */
function seedClient(products: any[], pricesByProduct: Record<string, any[]> = {}) {
  let n = 0;
  fake.productsList.mockImplementation(() => iterable(products));
  // The seed reads prices with auto-paging (an async iterable), not one page.
  fake.pricesList.mockImplementation(((params: any) => iterable(pricesByProduct[params?.product] ?? [])) as any);
  fake.productsCreate.mockImplementation(async (params: any) => ({ id: `prod_new_${++n}`, active: true, ...params }));
  fake.productsUpdate.mockImplementation(async (id: string, params: any) => {
    const p = products.find((x) => x.id === id);
    return { ...p, metadata: { ...p.metadata, ...params.metadata } };
  });
  fake.pricesCreate.mockImplementation(async () => ({ id: `price_new_${++n}` }));
  return fake.stripe;
}

/** Another app's products, with the same plan_type words and no marker (the shared live account). */
const otherAppProducts = () => [
  { id: 'prod_other_starter', active: true, name: 'Starter', metadata: { plan_type: 'starter' } },
  { id: 'prod_other_pro', active: true, name: 'Pro', metadata: { plan_type: 'professional' } },
  { id: 'prod_other_elite', active: true, name: 'Elite', metadata: { plan_type: 'enterprise' } },
];

describe('Q333 plan seed (fake client, never the real Stripe)', () => {
  it('parseSeedArgs: --live and --execute only', () => {
    expect(parseSeedArgs([])).toEqual({ live: false, execute: false });
    expect(parseSeedArgs(['--live', '--execute'])).toEqual({ live: true, execute: true });
    expect(parseSeedArgs(['--live', '--force'])).toBeNull();
  });

  it('--live --execute with another app\'s plan products: never updates or reuses them; creates 3 marked "School Bus" products and 3 MONTHLY prices only (red if an unmarked product is reused in live mode)', async () => {
    const lines: string[] = [];
    await seedPlans(seedClient(otherAppProducts()), { live: true, execute: true }, (l) => lines.push(l));

    expect(fake.productsUpdate).not.toHaveBeenCalled();
    expect(fake.productsCreate).toHaveBeenCalledTimes(3);
    const created = fake.productsCreate.mock.calls.map((c) => c[0]);
    expect(created.map((p) => p.name)).toEqual(['School Bus Starter', 'School Bus Professional', 'School Bus Enterprise']);
    for (const [i, plan] of ['starter', 'professional', 'enterprise'].entries()) {
      expect(created[i].metadata).toMatchObject({ ...MARK, plan_type: plan });
      expect(hasAppMarker(created[i])).toBe(true);
    }
    // Prices go on the NEW products only, monthly only.
    expect(fake.pricesCreate).toHaveBeenCalledTimes(3);
    for (const call of fake.pricesCreate.mock.calls) {
      expect(call[0].product).toMatch(/^prod_new_/);
      expect(call[0].recurring).toEqual({ interval: 'month' });
    }
    expect(fake.pricesCreate.mock.calls.map((c) => c[0].unit_amount)).toEqual([4900, 9900, 24900]);
    expect(lines.join('\n')).not.toContain('prod_other');
  });

  it('--live without --execute creates and updates nothing, and prints names and amounts only (red if --live creates without --execute)', async () => {
    const lines: string[] = [];
    await seedPlans(seedClient(otherAppProducts()), { live: true, execute: false }, (l) => lines.push(l));
    expect(fake.productsCreate).not.toHaveBeenCalled();
    expect(fake.productsUpdate).not.toHaveBeenCalled();
    expect(fake.pricesCreate).not.toHaveBeenCalled();
    expect(lines).toEqual([
      'School Bus Starter: would create the product and a monthly price of $49.00',
      'School Bus Professional: would create the product and a monthly price of $99.00',
      'School Bus Enterprise: would create the product and a monthly price of $249.00',
    ]);
  });

  it('--live reuses a MARKED product and its monthly price; a dry run says "nothing to create"', async () => {
    const marked = [
      { id: 'prod_sb_s', active: true, metadata: { ...MARK, plan_type: 'starter' } },
      { id: 'prod_sb_p', active: true, metadata: { ...MARK, plan_type: 'professional' } },
      { id: 'prod_sb_e', active: true, metadata: { ...MARK, plan_type: 'enterprise' } },
      ...otherAppProducts(),
    ];
    const monthly = (id: string, amount: number) => [{ id, unit_amount: amount, recurring: { interval: 'month' } }];
    const prices = { prod_sb_s: monthly('price_s', 4900), prod_sb_p: monthly('price_p', 9900), prod_sb_e: monthly('price_e', 24900) };
    const lines: string[] = [];
    await seedPlans(seedClient(marked, prices), { live: true, execute: false }, (l) => lines.push(l));
    expect(lines).toEqual([
      'School Bus Starter: product exists; nothing to create',
      'School Bus Professional: product exists; nothing to create',
      'School Bus Enterprise: product exists; nothing to create',
    ]);
    const executed: string[] = [];
    await seedPlans(seedClient(marked, prices), { live: true, execute: true }, (l) => executed.push(l));
    expect(fake.productsCreate).not.toHaveBeenCalled();
    expect(fake.pricesCreate).not.toHaveBeenCalled();
    expect(executed[0]).toBe('School Bus Starter: reused product prod_sb_s, prices price_s');
  });

  it('test mode: an existing unmarked School Bus product gets the marker added and is reused; nothing new is created', async () => {
    const sandbox = [
      { id: 'prod_t_s', active: true, metadata: { plan_type: 'starter' } },
      { id: 'prod_t_p', active: true, metadata: { plan_type: 'professional' } },
      { id: 'prod_t_e', active: true, metadata: { plan_type: 'enterprise' } },
    ];
    const both = (p: string, m: number, y: number) => [
      { id: `${p}_m`, unit_amount: m, recurring: { interval: 'month' } },
      { id: `${p}_y`, unit_amount: y, recurring: { interval: 'year' } },
    ];
    const prices = { prod_t_s: both('pt_s', 4900, 47000), prod_t_p: both('pt_p', 9900, 95000), prod_t_e: both('pt_e', 24900, 239000) };
    const lines: string[] = [];
    await seedPlans(seedClient(sandbox, prices), { live: false, execute: false }, (l) => lines.push(l));
    expect(fake.productsUpdate.mock.calls).toEqual([
      ['prod_t_s', { metadata: { ...MARK, plan_type: 'starter' } }],
      ['prod_t_p', { metadata: { ...MARK, plan_type: 'professional' } }],
      ['prod_t_e', { metadata: { ...MARK, plan_type: 'enterprise' } }],
    ]);
    expect(fake.productsCreate).not.toHaveBeenCalled();
    expect(fake.pricesCreate).not.toHaveBeenCalled();
    expect(lines[0]).toBe('School Bus Starter: updated product prod_t_s, prices pt_s_m, pt_s_y');
  });

  it('test mode with no product at all still creates marked products and monthly + yearly prices (as before Q333)', async () => {
    await seedPlans(seedClient([]), { live: false, execute: false }, () => {});
    expect(fake.productsCreate).toHaveBeenCalledTimes(3);
    expect(fake.productsCreate.mock.calls.every((c) => hasAppMarker(c[0]))).toBe(true);
    expect(fake.pricesCreate).toHaveBeenCalledTimes(6);
  });
});

describe('Q333 seedStripeProducts key and flag guards (mocked client)', () => {
  const key = (...parts: string[]) => parts.join('_');
  const savedArgv = process.argv;
  const savedKey = process.env.STRIPE_SECRET_KEY;
  let exitSpy: MockInstance;

  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    spies.push(exitSpy);
  });
  afterEach(() => {
    process.argv = savedArgv;
    if (savedKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = savedKey;
  });
  const run = async (args: string[], secret: string | undefined) => {
    process.argv = [savedArgv[0], 'seed-stripe-products.ts', ...args];
    if (secret === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = secret;
    return seedStripeProducts();
  };
  const printed = (c: ReturnType<typeof quiet>) => [...c.log.mock.calls, ...c.error.mock.calls].flat().map(String).join('\n');

  it('a live key without --live is refused before any client exists, and the key is never printed', async () => {
    const c = quiet();
    const secret = key('sk', 'live', 'FAKEq333secret');
    await expect(run([], secret)).rejects.toThrow('exit 1');
    expect(printed(c)).toContain('Refusing: this script runs only with a Stripe TEST key.');
    expect(fake.getClient).not.toHaveBeenCalled();
    expect(printed(c)).not.toContain('FAKEq333secret');
  });

  it('--live with a test key is refused before any client exists', async () => {
    const c = quiet();
    await expect(run(['--live', '--execute'], key('sk', 'test', 'FAKEq333secret'))).rejects.toThrow('exit 1');
    expect(printed(c)).toContain('Refusing: --live runs only with a Stripe live secret or restricted key.');
    expect(fake.getClient).not.toHaveBeenCalled();
    expect(printed(c)).not.toContain('FAKEq333secret');
  });

  it('an unknown argument is refused', async () => {
    quiet();
    await expect(run(['--yes'], key('sk', 'test', 'x'))).rejects.toThrow('exit 1');
    expect(fake.getClient).not.toHaveBeenCalled();
  });

  it('--live with a restricted live key and no --execute: reads, creates nothing, prints no key', async () => {
    const c = quiet();
    seedClient(otherAppProducts());
    await run(['--live'], key('rk', 'live', 'FAKEq333secret'));
    expect(fake.getClient).toHaveBeenCalledTimes(1);
    expect(fake.productsCreate).not.toHaveBeenCalled();
    expect(fake.productsUpdate).not.toHaveBeenCalled();
    expect(fake.pricesCreate).not.toHaveBeenCalled();
    expect(printed(c)).toContain('Dry run: nothing was created.');
    expect(printed(c)).not.toContain('FAKEq333secret');
  });
});
