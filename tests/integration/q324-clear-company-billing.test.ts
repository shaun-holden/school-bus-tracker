// Q324: scripts/clear-company-data.ts --execute --clear-billing on school A.
// A's billing ids become NULL and its billing/plan columns match what the
// subscription-deleted webhook writes; B's billing is unchanged.
// Q324b: --clear-billing first asks the billing provider (a fake here, never
// a real call) about the stored subscription and refuses while it is live.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { eq } from 'drizzle-orm';
import { companies } from '@shared/schema';
import {
  clearCompanyData,
  LIVE_SUBSCRIPTION_REFUSAL,
  NOT_LIVE_KEY_REFUSAL,
  Refusal,
  type ClearOptions,
  type ClearResult,
} from '../../scripts/clear-company-data';
import { planFieldsFor } from '../../server/billingRules';
import { useIntegrationHarness } from './harness';
import { seedQ324, snapshotAll, BILLING, type Snapshot } from './q324-seed';

const stripeFake = vi.hoisted(() => ({ retrieve: vi.fn(), list: vi.fn() }));
vi.mock('../../server/stripeClient', () => ({
  getUncachableStripeClient: vi.fn(async () => ({ subscriptions: { retrieve: stripeFake.retrieve, list: stripeFake.list } })),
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

// Q324c: fake billing keys only (never a real one). Each test starts with a
// test-mode key; the live-key tests set their own.
// Q324d: a live-looking key is built from parts at runtime, so its prefix
// never appears as one piece of text in any file (test D checks that).
const fakeKey = (...parts: string[]) => parts.join('_');
const KEYS = {
  live: fakeKey('sk', 'live', 'FAKEq324cLiveSecretText'),
  test: 'sk_test_FAKEq324cTestSecretText',
  restrictedLive: fakeKey('rk', 'live', 'FAKEq324cRestrictedText'),
};
const savedKey = process.env.STRIPE_SECRET_KEY;
const missing = (what: string) =>
  Object.assign(new Error(`No such ${what}`), { name: 'StripeInvalidRequestError', code: 'resource_missing' });

beforeEach(() => {
  stripeFake.retrieve.mockReset();
  stripeFake.list.mockReset();
  // A's customer has one canceled subscription unless a test says otherwise (Q324d: the list runs whenever a customer id is stored).
  stripeFake.list.mockResolvedValue({ data: [{ status: 'canceled' }], has_more: false });
  process.env.STRIPE_SECRET_KEY = KEYS.test;
  errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  errSpy.mockRestore();
});

afterAll(() => {
  if (savedKey === undefined) delete process.env.STRIPE_SECRET_KEY;
  else process.env.STRIPE_SECRET_KEY = savedKey;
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

  it('resource_missing with a live key runs: "billing check: missing (live key)"', async () => {
    process.env.STRIPE_SECRET_KEY = KEYS.live;
    stripeFake.retrieve.mockRejectedValue(missing('subscription'));
    const r = await clearCompanyData(h.pool, optsA(), quiet);
    expect(r.lines).toContain('billing check: missing (live key)');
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

describe('Q324c "missing" counts only with a live billing key', () => {
  it('(1) resource_missing with a live secret key (sk) runs', async () => {
    process.env.STRIPE_SECRET_KEY = KEYS.live;
    stripeFake.retrieve.mockRejectedValue(missing('subscription'));
    const r = await clearCompanyData(h.pool, optsA(), quiet);
    expect(r.lines).toContain('billing check: missing (live key)');
    expect(r.lines).toContain('billing cleared: yes (would)');
  });

  it('(2) resource_missing with a test-mode key is refused and nothing changes (red if any key is trusted)', async () => {
    stripeFake.retrieve.mockRejectedValue(missing('subscription'));
    const before = await snapshotAll();
    await expect(clearCompanyData(h.pool, optsA({ execute: true }), quiet)).rejects.toThrow(NOT_LIVE_KEY_REFUSAL);
    expect(stripeFake.retrieve).toHaveBeenCalledWith(BILLING.A.stripeSubscriptionId);
    expectSame(before, await snapshotAll());
  });

  it.each([
    ['no key at all', undefined],
    ['a publishable live key', 'pk_live_FAKEq324c'],
    ['a key with "_live_" not right after the type', 'sk_test_live_FAKEq324c'],
  ])('resource_missing with %s is refused', async (_label, key) => {
    if (key === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = key;
    stripeFake.retrieve.mockRejectedValue(missing('subscription'));
    await expect(clearCompanyData(h.pool, optsA({ execute: true }), quiet)).rejects.toThrow(NOT_LIVE_KEY_REFUSAL);
  });

  it('(3) resource_missing with a restricted live key (rk) runs', async () => {
    process.env.STRIPE_SECRET_KEY = KEYS.restrictedLive;
    stripeFake.retrieve.mockRejectedValue(missing('subscription'));
    const r = await clearCompanyData(h.pool, optsA(), quiet);
    expect(r.lines).toContain('billing check: missing (live key)');
  });

  it('(4) canceled with a test-mode key runs (the provider found the subscription)', async () => {
    stripeFake.retrieve.mockResolvedValue({ status: 'canceled' });
    const r = await clearCompanyData(h.pool, optsA(), quiet);
    expect(r.lines).toContain('billing check: canceled');
    expect(r.lines.at(-1)).toBe('DRY RUN: rolled back');
  });

  describe('(5) no key text is ever printed or reported', () => {
    let tmp: string;
    let logSpy: MockInstance;
    beforeAll(() => {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'q324c-'));
    });
    afterAll(() => {
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    beforeEach(() => {
      logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(() => {
      logSpy.mockRestore();
    });
    const printed = () => [logSpy, errSpy].flatMap((s) => s.mock.calls.flat().map(String)).join('\n');
    const expectNoKey = (text: string) => {
      for (const key of Object.values(KEYS)) {
        expect(text.includes(key), 'a key appears').toBe(false);
        expect(text.includes(key.slice(8)), 'part of a key appears').toBe(false);
      }
      expect(text).not.toMatch(new RegExp(['FAKEq324c', fakeKey('sk', 'live'), fakeKey('sk', 'test'), fakeKey('rk', 'live')].join('|')));
    };

    it.each([
      ['live key, missing (runs)', KEYS.live, false],
      ['restricted live key, missing (runs)', KEYS.restrictedLive, false],
      ['test key, missing (refused)', KEYS.test, true],
    ])('%s: stdout, stderr and the report hold no key text', async (_label, key, refused) => {
      process.env.STRIPE_SECRET_KEY = key;
      stripeFake.retrieve.mockRejectedValue(missing('subscription'));
      const report = path.join(tmp, `report-${Math.random().toString(36).slice(2)}.txt`);
      const run = clearCompanyData(h.pool, optsA({ reportPath: report }));
      let text: string;
      if (refused) {
        const err = await run.catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        text = `${(err as Error).message}\n${printed()}`;
        expect(fs.existsSync(report)).toBe(false);
      } else {
        const r = await run;
        expect(r.lines).toContain('billing check: missing (live key)');
        text = `${printed()}\n${fs.readFileSync(report, 'utf8')}`;
        expect(text).toContain('billing check: missing (live key)');
      }
      expectNoKey(text);
    });

    it('a lookup error carrying the key in its message prints name and code only', async () => {
      process.env.STRIPE_SECRET_KEY = KEYS.live;
      stripeFake.retrieve.mockRejectedValue(
        Object.assign(new Error(`Invalid API Key provided: ${KEYS.live}`), { name: 'StripeAuthenticationError', code: 'none_given' }),
      );
      const err = await clearCompanyData(h.pool, optsA()).catch((e: unknown) => e);
      expect((err as Error).message).toBe(LIVE_SUBSCRIPTION_REFUSAL);
      expect(printed()).toContain('Billing lookup failed: StripeAuthenticationError (code none_given)');
      expectNoKey(`${(err as Error).message}\n${printed()}`);
    });
  });

  describe('(6) a school with only a customer id: every subscription of that customer is checked', () => {
    const CUSTOMER_C = 'cus_q324c_C';
    const optsC = (over: Partial<ClearOptions> = {}): ClearOptions => ({
      companyId: h.ids.companyC,
      confirmName: 'C-Company',
      clearBilling: true,
      execute: false,
      ...over,
    });
    beforeEach(async () => {
      await h.db.update(companies).set({ stripeCustomerId: CUSTOMER_C, stripeSubscriptionId: null }).where(eq(companies.id, h.ids.companyC));
    });
    afterEach(async () => {
      await h.db.update(companies).set({ stripeCustomerId: null }).where(eq(companies.id, h.ids.companyC));
    });

    it('an active subscription in the list is refused and nothing changes (red if the list is skipped)', async () => {
      stripeFake.list.mockResolvedValue({ data: [{ status: 'canceled' }, { status: 'active' }], has_more: false });
      const before = await snapshotAll();
      await expect(clearCompanyData(h.pool, optsC({ execute: true }), quiet)).rejects.toThrow(LIVE_SUBSCRIPTION_REFUSAL);
      expect(stripeFake.list).toHaveBeenCalledWith({ customer: CUSTOMER_C, status: 'all', limit: 100 });
      expect(stripeFake.retrieve).not.toHaveBeenCalled();
      expectSame(before, await snapshotAll());
    });

    it.each(['trialing', 'past_due', 'unpaid', 'incomplete', 'paused'])('a %s subscription in the list is refused', async (status) => {
      stripeFake.list.mockResolvedValue({ data: [{ status }], has_more: false });
      await expect(clearCompanyData(h.pool, optsC(), quiet)).rejects.toThrow(LIVE_SUBSCRIPTION_REFUSAL);
    });

    it('a list with more pages than one is refused (not all checked)', async () => {
      stripeFake.list.mockResolvedValue({ data: [{ status: 'canceled' }], has_more: true });
      await expect(clearCompanyData(h.pool, optsC(), quiet)).rejects.toThrow(LIVE_SUBSCRIPTION_REFUSAL);
    });

    it('all canceled (or none) runs: "billing check: customer: no live subscriptions", and --execute clears the ids', async () => {
      stripeFake.list.mockResolvedValue({ data: [{ status: 'canceled' }, { status: 'incomplete_expired' }], has_more: false });
      const r = await clearCompanyData(h.pool, optsC(), quiet);
      expect(r.lines).toContain('billing check: customer: no live subscriptions');
      expect(r.lines.join('\n')).not.toContain(CUSTOMER_C);

      // Q324d: an empty list counts only with a live key.
      process.env.STRIPE_SECRET_KEY = KEYS.live;
      stripeFake.list.mockResolvedValue({ data: [], has_more: false });
      const ex = await clearCompanyData(h.pool, optsC({ execute: true }), quiet);
      expect(ex.lines).toContain('billing check: customer: no live subscriptions');
      expect(ex.lines).toContain('billing cleared: yes');
      expect((await company(h.ids.companyC)).stripeCustomerId).toBeNull();
    });

    it('the customer is resource_missing: runs with a live key', async () => {
      process.env.STRIPE_SECRET_KEY = KEYS.live;
      stripeFake.list.mockRejectedValue(missing('customer'));
      const r = await clearCompanyData(h.pool, optsC(), quiet);
      expect(r.lines).toContain('billing check: customer: missing (live key)');
    });

    it('the customer is resource_missing with a test-mode key: refused, nothing changes', async () => {
      stripeFake.list.mockRejectedValue(missing('customer'));
      const before = await snapshotAll();
      await expect(clearCompanyData(h.pool, optsC({ execute: true }), quiet)).rejects.toThrow(NOT_LIVE_KEY_REFUSAL);
      expectSame(before, await snapshotAll());
    });

    it('a customer lookup error is refused', async () => {
      process.env.STRIPE_SECRET_KEY = KEYS.live;
      stripeFake.list.mockRejectedValue(Object.assign(new Error('x'), { name: 'StripeAPIError', code: 'api_error' }));
      await expect(clearCompanyData(h.pool, optsC(), quiet)).rejects.toThrow(LIVE_SUBSCRIPTION_REFUSAL);
      expect(errSpy.mock.calls.flat().map(String).join('\n')).toContain('Billing lookup failed: StripeAPIError (code api_error)');
    });
  });

  describe('(7) the billing ids change between the lookup and the in-lock re-check', () => {
    const setA = (ids: { stripeSubscriptionId?: string | null; stripeCustomerId?: string | null }) =>
      h.db.update(companies).set(ids).where(eq(companies.id, h.ids.companyA));
    afterEach(async () => {
      await setA({ ...BILLING.A });
    });

    it('a new subscription id stored during the lookup is refused, and nothing changed (red if the re-check is removed)', async () => {
      stripeFake.retrieve.mockImplementation(async () => {
        await setA({ stripeSubscriptionId: 'sub_q324c_new' });
        return { status: 'canceled' };
      });
      const before = await snapshotAll();
      const err = await clearCompanyData(h.pool, optsA({ execute: true }), quiet).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Refusal);
      expect((err as Error).message).toMatch(/subscription changed during the run/);
      const a = await company(h.ids.companyA);
      expect(a.stripeSubscriptionId).toBe('sub_q324c_new');
      expect(a.stripeCustomerId).toBe(BILLING.A.stripeCustomerId);
      // Only the id the test itself stored differs: put it back and every table matches.
      await setA({ ...BILLING.A });
      expectSame(before, await snapshotAll());
    });

    it('a new customer id stored during the list lookup is refused too', async () => {
      await setA({ stripeSubscriptionId: null });
      stripeFake.list.mockImplementation(async () => {
        await setA({ stripeCustomerId: 'cus_q324c_new' });
        return { data: [{ status: 'canceled' }], has_more: false };
      });
      await expect(clearCompanyData(h.pool, optsA({ execute: true }), quiet)).rejects.toThrow(/subscription changed during the run/);
      expect((await company(h.ids.companyA)).stripeCustomerId).toBe('cus_q324c_new');
    });
  });
});

describe('Q324d the customer is checked whenever one is stored', () => {
  it('(A) both ids stored: the subscription is gone but the customer has another live one → refused, nothing changes (red if the list is skipped)', async () => {
    process.env.STRIPE_SECRET_KEY = KEYS.live;
    stripeFake.retrieve.mockRejectedValue(missing('subscription'));
    stripeFake.list.mockResolvedValue({ data: [{ status: 'canceled' }, { status: 'active' }], has_more: false });
    const before = await snapshotAll();
    await expect(clearCompanyData(h.pool, optsA({ execute: true }), quiet)).rejects.toThrow(LIVE_SUBSCRIPTION_REFUSAL);
    expect(stripeFake.retrieve).toHaveBeenCalledWith(BILLING.A.stripeSubscriptionId);
    expect(stripeFake.list).toHaveBeenCalledWith({ customer: BILLING.A.stripeCustomerId, status: 'all', limit: 100 });
    expectSame(before, await snapshotAll());
  });

  it('both ids stored and both checks pass: one line per check, no id printed', async () => {
    stripeFake.retrieve.mockResolvedValue({ status: 'canceled' });
    const r = await clearCompanyData(h.pool, optsA(), quiet);
    expect(r.lines).toContain('billing check: canceled');
    expect(r.lines).toContain('billing check: customer: no live subscriptions');
    expect(r.lines.join('\n')).not.toMatch(/cus_q324|sub_q324/);
  });

  it('both ids stored, the customer is resource_missing: refused with a test-mode key, runs with a live key', async () => {
    stripeFake.retrieve.mockResolvedValue({ status: 'canceled' });
    stripeFake.list.mockRejectedValue(missing('customer'));
    await expect(clearCompanyData(h.pool, optsA({ execute: true }), quiet)).rejects.toThrow(NOT_LIVE_KEY_REFUSAL);
    process.env.STRIPE_SECRET_KEY = KEYS.live;
    const r = await clearCompanyData(h.pool, optsA(), quiet);
    expect(r.lines).toContain('billing check: customer: missing (live key)');
  });

  it('both ids stored, a customer lookup error → refused', async () => {
    stripeFake.retrieve.mockResolvedValue({ status: 'canceled' });
    stripeFake.list.mockRejectedValue(Object.assign(new Error('x'), { name: 'StripeAPIError', code: 'api_error' }));
    await expect(clearCompanyData(h.pool, optsA(), quiet)).rejects.toThrow(LIVE_SUBSCRIPTION_REFUSAL);
  });

  it('(B) an empty customer list with a test-mode key is refused, nothing changes; with a live key it runs (red if empty is trusted under any key)', async () => {
    stripeFake.retrieve.mockResolvedValue({ status: 'canceled' });
    stripeFake.list.mockResolvedValue({ data: [], has_more: false });
    const before = await snapshotAll();
    await expect(clearCompanyData(h.pool, optsA({ execute: true }), quiet)).rejects.toThrow(NOT_LIVE_KEY_REFUSAL);
    expectSame(before, await snapshotAll());

    process.env.STRIPE_SECRET_KEY = KEYS.restrictedLive;
    const r = await clearCompanyData(h.pool, optsA(), quiet);
    expect(r.lines).toContain('billing check: customer: no live subscriptions');
    expect(r.lines.at(-1)).toBe('DRY RUN: rolled back');
  });
});

describe('Q324d (D) guard: no live-looking key text in the q324 files', () => {
  it('the script and every q324 test file are free of the key type directly followed by "_live"', () => {
    const here = fileURLToPath(new URL('.', import.meta.url));
    const files = [
      path.resolve(here, '../../scripts/clear-company-data.ts'),
      ...fs.readdirSync(here).filter((n) => n.startsWith('q324-')).map((n) => path.join(here, n)),
    ];
    // X-3: the files are really read (this file and the script are in the list).
    expect(files.some((f) => f.endsWith('q324-clear-company-billing.test.ts'))).toBe(true);
    expect(files.length).toBeGreaterThanOrEqual(5);
    // The pattern is built from parts so this file passes its own check.
    const pattern = new RegExp(['[sr]k', 'live'].join('_'));
    const hits = files.filter((f) => pattern.test(fs.readFileSync(f, 'utf8'))).map((f) => path.basename(f));
    expect(hits).toEqual([]);
    // The guard itself works: a joined key matches.
    expect(pattern.test(KEYS.live) && pattern.test(KEYS.restrictedLive)).toBe(true);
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
