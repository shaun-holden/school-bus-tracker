/**
 * Seed script to create subscription products and prices in Stripe
 *
 * Run with: npx tsx scripts/seed-stripe-products.ts
 *
 * This creates the subscription plans for the multi-tenant SaaS platform.
 *
 * Q213:
 * - TEST keys only: it refuses to run unless STRIPE_SECRET_KEY is a Stripe
 *   test key (sk_test_ / rk_test_). It never prints the key.
 * - Products carry metadata.plan_type, the key /api/subscription-plans reads.
 *   Prices carry metadata.interval (monthly / yearly).
 * - Safe to run again: it reuses an active product for each plan (and adds
 *   plan_type to one that only has the old planType), and creates a price
 *   only when the product has no active recurring price with that interval
 *   and amount.
 */

import { getUncachableStripeClient } from '../server/stripeClient';
import { isStripeTestKey } from '../server/billingRules';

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

async function seedStripeProducts() {
  // Q213: the key guard comes before any Stripe client exists.
  if (!isStripeTestKey(process.env.STRIPE_SECRET_KEY)) {
    console.error('Refusing: this script runs only with a Stripe TEST key.');
    process.exit(1);
  }

  console.log('Starting Stripe product seeding...\n');

  try {
    const stripe = await getUncachableStripeClient();

    // Every active product, with auto-paging.
    const products: any[] = [];
    for await (const product of stripe.products.list({ active: true, limit: 100 })) {
      products.push(product);
    }

    for (const plan of PLANS) {
      let product = products.find((p) => p.metadata?.plan_type === plan.planType);
      let action: 'created' | 'reused' | 'updated' = 'reused';

      if (!product) {
        const legacy = products.find((p) => !p.metadata?.plan_type && p.metadata?.planType === plan.planType);
        if (legacy) {
          // An old product with only the old planType key: add plan_type and reuse it.
          product = await stripe.products.update(legacy.id, {
            metadata: { plan_type: plan.planType },
          });
          action = 'updated';
        }
      }

      if (!product) {
        product = await stripe.products.create({
          name: plan.name,
          description: plan.description,
          metadata: {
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
      for (const wanted of [
        { interval: 'month' as const, label: 'monthly', amount: plan.monthlyPrice },
        { interval: 'year' as const, label: 'yearly', amount: plan.yearlyPrice },
      ]) {
        const existing = prices.find((p) => p.recurring?.interval === wanted.interval && p.unit_amount === wanted.amount);
        if (existing) {
          priceIds.push(existing.id);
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

      // One line per plan: ids only.
      console.log(`${plan.name}: ${action} product ${product.id}, prices ${priceIds.join(', ')}`);
    }

    console.log('\nStripe products and prices are ready.');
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

seedStripeProducts();
