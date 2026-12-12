/**
 * Seed script to create subscription products and prices in Stripe
 *
 * Run with: npx tsx scripts/seed-stripe-products.ts            (test mode)
 *           npx tsx scripts/seed-stripe-products.ts --live     (live: dry run)
 *           npx tsx scripts/seed-stripe-products.ts --live --execute
 *
 * This creates the subscription plans for the multi-tenant SaaS platform.
 *
 * Q213:
 * - Without --live, TEST keys only: it refuses to run unless STRIPE_SECRET_KEY
 *   is a Stripe test key (sk_test_ / rk_test_). It never prints the key.
 * - Products carry metadata.plan_type, the key /api/subscription-plans reads.
 *   Prices carry metadata.interval (monthly / yearly).
 * - Safe to run again: it reuses an active product for each plan, and creates
 *   a price only when the product has no active recurring price with that
 *   interval and amount.
 *
 * Q333: the Stripe account may be shared with other apps, whose products can
 * use the same plan_type words.
 * - A School Bus product carries the app marker (APP_MARKER in
 *   server/billingRules.ts). Only marked products are reused; a product
 *   without the marker is never updated, archived or reused, except that in
 *   TEST mode (the staging sandbox is School Bus's alone) an existing plan
 *   product without it gets the marker added.
 * - New products are named "School Bus <plan>" and carry the marker.
 * - --live needs a live secret or restricted key (isStripeLiveKey). It creates
 *   monthly prices only, and nothing at all unless --execute is also given:
 *   without it, it prints what it would create (names and amounts only).
 */

import { pathToFileURL } from 'url';
import { getUncachableStripeClient } from '../server/stripeClient';
import { APP_MARKER, hasAppMarker, isStripeLiveKey, isStripeTestKey } from '../server/billingRules';

interface PlanConfig {
  name: string;
  planType: 'starter' | 'professional' | 'enterprise';
  description: string;
  monthlyPrice: number; // in cents
  yearlyPrice: number; // in cents (discounted)
  features: string[];
  staffLimit: number | null; // null = unlimited
  parentLimit: number | null; // null = unlimited, 0 = not allowed
}

const PLANS: PlanConfig[] = [
  {
    name: 'Starter',
    planType: 'starter',
    description: 'Core fleet management for small operations. Admin and driver access only.',
    monthlyPrice: 4900, // $49/month
    yearlyPrice: 47000, // $470/year (~20% discount)
    features: [
      'Up to 3 staff users (admin + driver)',
      'Core admin functionality',
      'Driver check-in/check-out',
      'Basic reporting',
      'Email support',
    ],
    staffLimit: 3,
    parentLimit: 0, // No parent portal
  },
  {
    name: 'Professional',
    planType: 'professional',
    description: 'Full-featured solution with parent portal and GPS tracking.',
    monthlyPrice: 9900, // $99/month
    yearlyPrice: 95000, // $950/year (~20% discount)
    features: [
      'Up to 5 staff users (admin + driver)',
      'Unlimited parent accounts',
      'Parent portal & notifications',
      'Parent-to-child linking codes',
      'Real-time GPS tracking',
      'Parent-driver messaging',
      'Advanced reporting',
      'Priority support',
    ],
    staffLimit: 5,
    parentLimit: null, // Unlimited parents
  },
  {
    name: 'Enterprise',
    planType: 'enterprise',
    description: 'Unlimited capacity for large school districts.',
    monthlyPrice: 24900, // $249/month
    yearlyPrice: 239000, // $2,390/year (~20% discount)
    features: [
      'Unlimited staff users',
      'Unlimited parent accounts',
      'All Professional features',
      'Custom integrations',
      'Dedicated account manager',
      'SLA guarantee',
      '24/7 phone support',
      'Custom branding',
    ],
    staffLimit: null, // Unlimited
    parentLimit: null, // Unlimited
  },
];


export const SEED_USAGE = 'Usage: npx tsx scripts/seed-stripe-products.ts [--live [--execute]]';

export interface SeedOptions {
  live: boolean;
  execute: boolean;
}

/** Q333: only --live and --execute; null for anything else (refused). */
export function parseSeedArgs(argv: string[]): SeedOptions | null {
  const known = new Set(['--live', '--execute']);
  if (argv.some((arg) => !known.has(arg))) return null;
  return { live: argv.includes('--live'), execute: argv.includes('--execute') };
}

export async function seedStripeProducts(): Promise<void> {
  const opts = parseSeedArgs(process.argv.slice(2));
  if (!opts) {
    console.error(`Refusing: unknown argument. ${SEED_USAGE}`);
    process.exit(1);
  }

  // Q213: the key guard comes before any Stripe client exists.
  // Q333: without --live a TEST key only (as before); with --live a live key only.
  if (!opts.live && !isStripeTestKey(process.env.STRIPE_SECRET_KEY)) {
    console.error('Refusing: this script runs only with a Stripe TEST key.');
    process.exit(1);
  }
  if (opts.live && !isStripeLiveKey(process.env.STRIPE_SECRET_KEY)) {
    console.error('Refusing: --live runs only with a Stripe live secret or restricted key.');
    process.exit(1);
  }

  if (!opts.live) console.log('Starting Stripe product seeding...\n');
  else if (opts.execute) console.log('LIVE mode: creating the School Bus monthly plans that are missing...\n');
  else console.log('LIVE mode, DRY RUN (add --execute to create): nothing will be created.\n');

  try {
    const stripe = await getUncachableStripeClient();
    await seedPlans(stripe, opts, (line) => console.log(line));
    console.log(opts.live && !opts.execute ? '\nDry run: nothing was created.' : '\nStripe products and prices are ready.');
  } catch (error) {
    // Q213: type, code and message only; never the raw error. For an auth or
    // permission error, not even the message (it can hold a masked key).
    const e = error as any;
    if (e?.type === 'StripeAuthenticationError' || e?.type === 'StripePermissionError') {
      console.error('Error seeding Stripe products', { type: e?.type, code: e?.code });
    } else {
      console.error('Error seeding Stripe products', { type: e?.type, code: e?.code, message: e?.message });
    }
    process.exit(1);
  }
}

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/**
 * The plan products and prices. `stripe` is the server's billing client (a
 * fake in tests). Output: names, ids and amounts only (names and amounts in a
 * dry run).
 */
export async function seedPlans(stripe: any, opts: SeedOptions, log: (line: string) => void): Promise<void> {
  const dryRun = opts.live && !opts.execute;

  // Every active product, with auto-paging.
  const products: any[] = [];
  for await (const product of stripe.products.list({ active: true, limit: 100 })) {
    products.push(product);
  }

  for (const plan of PLANS) {
    const name = `School Bus ${plan.name}`;
    // Q333: only a product with the School Bus marker is ever reused.
    let product = products.find((p) => hasAppMarker(p) && p.metadata?.plan_type === plan.planType);
    let action: 'created' | 'reused' | 'updated' = 'reused';

    if (!product && !opts.live) {
      // TEST mode only: an existing plan product without the marker (made
      // before Q333) gets it, so the sandbox keeps its plans. Never in live
      // mode, where another app's product may use the same plan_type word.
      const unmarked = products.find((p) => !hasAppMarker(p) && p.metadata?.plan_type === plan.planType);
      if (unmarked) {
        product = await stripe.products.update(unmarked.id, {
          metadata: { [APP_MARKER.key]: APP_MARKER.value, plan_type: plan.planType },
        });
        action = 'updated';
      }
    }

    // Live mode sells monthly plans only.
    const wantedPrices = [
      { interval: 'month' as const, label: 'monthly', amount: plan.monthlyPrice },
      ...(opts.live ? [] : [{ interval: 'year' as const, label: 'yearly', amount: plan.yearlyPrice }]),
    ];

    if (!product && dryRun) {
      log(`${name}: would create the product and ${wantedPrices.map((w) => `a ${w.label} price of ${usd(w.amount)}`).join(', ')}`);
      continue;
    }

    if (!product) {
      product = await stripe.products.create({
        name,
        description: plan.description,
        metadata: {
          [APP_MARKER.key]: APP_MARKER.value,
          plan_type: plan.planType,
          features: plan.features.join(','),
          staffLimit: plan.staffLimit?.toString() || 'unlimited',
          parentLimit: plan.parentLimit === 0 ? 'none' : (plan.parentLimit?.toString() || 'unlimited'),
        },
      });
      products.push(product);
      action = 'created';
    }

    // The product's active recurring prices, with auto-paging.
    const prices: any[] = [];
    for await (const price of stripe.prices.list({ product: product.id, active: true, type: 'recurring', limit: 100 })) {
      prices.push(price);
    }

    const priceIds: string[] = [];
    const wouldCreate: string[] = [];
    for (const wanted of wantedPrices) {
      const existing = prices.find((p) => p.recurring?.interval === wanted.interval && p.unit_amount === wanted.amount);
      if (existing) {
        priceIds.push(existing.id);
        continue;
      }
      if (dryRun) {
        wouldCreate.push(`a ${wanted.label} price of ${usd(wanted.amount)}`);
        continue;
      }
      const created = await stripe.prices.create({
        product: product.id,
        unit_amount: wanted.amount,
        currency: 'usd',
        recurring: {
          interval: wanted.interval,
        },
        metadata: {
          interval: wanted.label,
        },
      });
      priceIds.push(created.id);
      if (action === 'reused') action = 'updated';
    }

    if (dryRun) {
      log(`${name}: product exists; ${wouldCreate.length ? `would create ${wouldCreate.join(', ')}` : 'nothing to create'}`);
      continue;
    }
    // One line per plan: ids only.
    log(`${name}: ${action} product ${product.id}, prices ${priceIds.join(', ')}`);
  }
}

// Only when run as a script (npx tsx scripts/seed-stripe-products.ts), never on import.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void seedStripeProducts();
}
