// Q208: billing rules shared by the checkout handler (routes.ts) and the
// Stripe webhook (webhookHandlers.ts). Pure, no imports, so the unit test
// can load it without the server, the DB or Stripe.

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
 * Q212: the plan an expanded Stripe product sells, read from
 * `product.metadata.plan_type` (the same key /api/subscription-plans
 * lists). Null when the product isn't an expanded, active object or names no
 * plan. Never the price's metadata: a price's `planType` means monthly/yearly.
 */
export function planTypeOfProduct(product: unknown): PlanTypeName | null {
  if (!product || typeof product !== 'object') return null;
  const p = product as { active?: unknown; metadata?: Record<string, unknown> | null };
  if (p.active !== true) return null;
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
