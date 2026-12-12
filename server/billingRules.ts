// Q208: billing rules shared by the checkout handler (routes.ts) and the
// Stripe webhook (webhookHandlers.ts). Pure: no server import (Q282: only the
// shared plan table, a constant), so the unit test can load it without the
// server, the DB or Stripe.
import { PLAN_CONFIGS } from '../shared/schema';

/** The billing statuses under which a Stripe subscription still exists and can bill. */
export const LIVE_BILLING_STATUSES = ['trialing', 'active', 'past_due', 'unpaid'] as const;

/**
 * One rule for "this school already has a subscription": a stored
 * subscription id AND a live billing status. `none` / `canceled` or a null
 * id are not live, so a cancelled school can subscribe again.
 */
export function isLiveSubscription(company: { stripeSubscriptionId?: string | null; billingStatus?: string | null }): boolean {
  return !!company.stripeSubscriptionId
    && (LIVE_BILLING_STATUSES as readonly string[]).includes(company.billingStatus ?? '');
}

/** The 10-minute window a checkout retry shares (from a Date.now() value in ms). */
export function checkoutWindow(nowMs: number): number {
  return Math.floor(nowMs / 600_000);
}

/** Stripe idempotency key for checkout.sessions.create: one session per school, price and window. */
export function checkoutIdempotencyKey(companyId: string, priceId: string, window: number): string {
  return `checkout:${companyId}:${priceId}:${window}`;
}

/**
 * The session's expires_at in seconds. The same for the whole window (a retry
 * must send identical params, or Stripe refuses the key), and 40-50 minutes
 * ahead, so Stripe's 30-minute minimum holds even with latency or clock skew.
 */
export function checkoutExpiresAt(window: number): number {
  return (window + 1) * 600 + 2400;
}

/** Stripe idempotency key for customers.create: one customer per school. */
export function customerIdempotencyKey(companyId: string): string {
  return `customer:${companyId}`;
}

/**
 * An invoice's subscription id. Webhook payloads follow the endpoint's API
 * version: older ones carry `invoice.subscription`, newer ones
 * `invoice.parent.subscription_details.subscription`. Either may be an id or
 * an expanded object. Null when the invoice has none.
 */
export function invoiceSubscriptionId(invoice: any): string | null {
  const raw = invoice?.subscription ?? invoice?.parent?.subscription_details?.subscription ?? null;
  if (typeof raw === 'string') return raw || null;
  if (raw && typeof raw === 'object' && typeof raw.id === 'string') return raw.id;
  return null;
}

/**
 * A real double-click: while the first request with a key is still running,
 * Stripe refuses the second with `idempotency_key_in_use` (no replay). Retry
 * that call once after `delayMs`; any other error, or a second refusal, is
 * thrown to the caller.
 */
export async function withIdempotencyRetry<T>(call: () => Promise<T>, delayMs = 1000): Promise<T> {
  try {
    return await call();
  } catch (err: any) {
    if (err?.code !== 'idempotency_key_in_use') throw err;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return await call();
  }
}

/** Map a Stripe subscription status to our billing status; null = unknown (leave the row as it is). */
export function mapSubscriptionStatus(status: unknown): 'trialing' | 'active' | 'past_due' | 'canceled' | 'unpaid' | null {
  switch (status) {
    case 'trialing':
    case 'active':
    case 'past_due':
    case 'canceled':
    case 'unpaid':
      return status;
    case 'incomplete_expired':
      return 'canceled';
    default:
      return null;
  }
}

/** The 3 plans a checkout may buy. */
export const PLAN_TYPES = ['starter', 'professional', 'enterprise'] as const;
export type PlanTypeName = typeof PLAN_TYPES[number];

/**
 * Q333: the metadata pair that marks a Stripe product as School Bus's own.
 * The Stripe account is shared with other apps, whose products may use the
 * same plan_type words; only a product with this pair is ever a School Bus plan.
 */
export const APP_MARKER = Object.freeze({ key: 'app', value: 'school-bus-tracker' } as const);

/** Q333: true when a product's metadata carries the School Bus marker (APP_MARKER). */
export function hasAppMarker(product: unknown): boolean {
  if (!product || typeof product !== 'object') return false;
  const metadata = (product as { metadata?: Record<string, unknown> | null }).metadata;
  return metadata?.[APP_MARKER.key] === APP_MARKER.value;
}

/**
 * Q212: the plan an expanded Stripe product sells, read from
 * `product.metadata.plan_type` (the same key /api/subscription-plans
 * lists). Null when the product isn't an expanded, active object or names no
 * plan. Never the price's metadata: a price's `planType` means monthly/yearly.
 * Q333: null too for a product without the School Bus marker (another app's).
 * This is the one rule for both the plans list and checkout.
 */
export function planTypeOfProduct(product: unknown): PlanTypeName | null {
  if (!product || typeof product !== 'object') return null;
  const p = product as { active?: unknown; metadata?: Record<string, unknown> | null };
  if (p.active !== true) return null;
  if (!hasAppMarker(p)) return null;
  const planType = p.metadata?.plan_type;
  return (PLAN_TYPES as readonly unknown[]).includes(planType) ? (planType as PlanTypeName) : null;
}

/**
 * Q212: a subscription's period end in seconds. On current API versions it
 * lives on the subscription item; older ones carried it at the top level.
 */
export function subscriptionPeriodEnd(subscription: any): number | null {
  const end = subscription?.items?.data?.[0]?.current_period_end ?? subscription?.current_period_end;
  return typeof end === 'number' ? end : null;
}

/** Q212: the only error fields a billing log may carry (never the raw object, whose `raw` holds the request). */
export function safeErrorFields(err: unknown): { name?: string; type?: string; code?: string; message?: string } {
  const e = (err && typeof err === 'object' ? err : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  return { name: str(e.name), type: str(e.type), code: str(e.code), message: str(e.message) };
}

/**
 * Q213: true only for a Stripe TEST secret or restricted key. The products
 * script refuses anything else, so it can never write to the live account.
 */
export function isStripeTestKey(key: unknown): boolean {
  return typeof key === 'string' && (key.startsWith('sk_test_') || key.startsWith('rk_test_'));
}

/**
 * Q333: true only for a Stripe LIVE secret or restricted key (the same prefix
 * rule as isStripeTestKey, with the live mode word). The products script
 * needs one, and --live, to write to the live account. Reads the prefix only.
 */
export function isStripeLiveKey(key: unknown): boolean {
  return typeof key === 'string' && ['sk', 'rk'].some((type) => key.startsWith(`${type}_live_`));
}

/**
 * Q217: a failed payment marks the school past_due only from a status where
 * the subscription was paying: active or trialing. Anything else is left as
 * it is: past_due already, unpaid (Stripe's later stage; past_due would be a
 * step back), and canceled / none / null (a late payment_failed after the
 * subscription was deleted must never make a cancelled school look live, or
 * checkout answers 409 and the school can't buy again).
 */
export function canMarkPastDue(status: string | null | undefined): boolean {
  return status === 'active' || status === 'trialing';
}

/** Q282: the five plan columns a subscription sets on the company row. */
export interface PlanFields {
  planType: PlanTypeName;
  staffUserLimit: number | null;
  parentUserLimit: number | null;
  parentPortalEnabled: boolean;
  gpsEnabled: boolean;
}

/**
 * Q282: the no-plan level, what a never-paid school has: the column defaults
 * of companies in shared/schema.ts (a unit test checks they still match).
 * planType stays 'starter' because the enum has no "none".
 */
export const NO_PLAN_CONFIG: Readonly<PlanFields> = Object.freeze({
  planType: 'starter',
  staffUserLimit: 3,
  parentUserLimit: 0,
  parentPortalEnabled: false,
  gpsEnabled: false,
});

/**
 * Q282: the plan columns to write for a billing status and plan. A canceled
 * subscription gets the no-plan level, so no webhook (deleted, a late
 * updated, or a checkout whose retrieved subscription is canceled) ever
 * writes a paid plan's limits and flags for a cancelled school.
 */
export function planFieldsFor(billingStatus: string | null | undefined, planType: PlanTypeName): PlanFields {
  if (billingStatus === 'canceled') return { ...NO_PLAN_CONFIG };
  const c = PLAN_CONFIGS[planType];
  return {
    planType,
    staffUserLimit: c.staffUserLimit,
    parentUserLimit: c.parentUserLimit,
    parentPortalEnabled: c.parentPortalEnabled,
    gpsEnabled: c.gpsEnabled,
  };
}
