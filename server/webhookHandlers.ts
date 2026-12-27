import { getUncachableStripeClient } from './stripeClient';
import { storage } from './storage';
import { db } from './db';
import { companies, PlanType } from '@shared/schema';
import { and, eq, inArray } from 'drizzle-orm';
import { isLiveSubscription, invoiceSubscriptionId, mapSubscriptionStatus, subscriptionPeriodEnd, safeErrorFields, canMarkPastDue, planFieldsFor } from './billingRules';

// Map Stripe product metadata to plan types
function getPlanTypeFromMetadata(metadata: any): PlanType {
  const planType = metadata?.planType || metadata?.plan_type;
  if (planType === 'starter' || planType === 'professional' || planType === 'enterprise') {
    return planType;
  }
  return 'starter'; // Default to starter
}

export class WebhookHandlers {
  static async processWebhook(payload: Buffer, signature: string): Promise<void> {
    if (!Buffer.isBuffer(payload)) {
      throw new Error(
        'STRIPE WEBHOOK ERROR: Payload must be a Buffer. ' +
        'Received type: ' + typeof payload + '. ' +
        'This usually means express.json() parsed the body before reaching this handler. ' +
        'FIX: Ensure webhook route is registered BEFORE app.use(express.json()).'
      );
    }

    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      throw new Error('STRIPE_WEBHOOK_SECRET is not set; cannot verify Stripe webhook.');
    }

    // Stock SDK signature verification. Replaces stripe-replit-sync's
    // processWebhook, which also mirrored events into local stripe_*
    // tables we never read from.
    const stripe = await getUncachableStripeClient();
    const event = stripe.webhooks.constructEvent(payload, signature, webhookSecret);
    await WebhookHandlers.handleCustomLogic(event);
  }

  // Q208: public (not private) so tests can feed it fake events against the
  // real DB without signing them. processWebhook still verifies every real one.
  static async handleCustomLogic(event: any) {
    switch (event.type) {
      case 'checkout.session.completed':
        await WebhookHandlers.handleCheckoutCompleted(event.data.object);
        break;
      case 'customer.subscription.updated':
        await WebhookHandlers.handleSubscriptionUpdated(event.data.object);
        break;
      case 'customer.subscription.deleted':
        await WebhookHandlers.handleSubscriptionDeleted(event.data.object);
        break;
      case 'invoice.payment_failed':
        await WebhookHandlers.handlePaymentFailed(event.data.object);
        break;
      case 'invoice.paid':
        await WebhookHandlers.handleInvoicePaid(event.data.object);
        break;
    }
  }

  private static async handleCheckoutCompleted(session: any) {
    const customerId = session.customer;
    const subscriptionId = session.subscription;
    const companyId = session.metadata?.companyId;

    if (!companyId) {
      console.log('No companyId in checkout session metadata');
      return;
    }

    // Q208: read the company first.
    const company = await storage.getCompanyById(companyId);
    if (!company) {
      console.log('[billing] checkout completed for an unknown company', { companyId });
      return;
    }
    // A Stripe re-send of a checkout we already recorded: the first delivery
    // wrote it, and a late re-send must not bring a cancelled school back to active.
    if (subscriptionId && company.stripeSubscriptionId === subscriptionId) {
      return;
    }
    // A second live subscription (two tabs, or a retry past the window): log
    // only, keep the stored one, and never call Stripe here (DeShaun cancels
    // the extra in the Stripe dashboard).
    if (company.stripeSubscriptionId && isLiveSubscription(company)) {
      console.warn('[billing] duplicate subscription', {
        companyId,
        storedSubscriptionId: company.stripeSubscriptionId,
        newSubscriptionId: subscriptionId ?? null,
      });
      return;
    }

    // Get the plan, status and dates from the subscription itself.
    // Q212: if the retrieve fails, write nothing and rethrow: the webhook
    // answers 400 and Stripe retries the event. A guess would give a paying
    // school the default starter limits.
    let planType: PlanType = 'starter';
    let subscription: any = null;
    if (subscriptionId) {
      try {
        const stripe = await getUncachableStripeClient();
        subscription = await stripe.subscriptions.retrieve(subscriptionId, {
          expand: ['items.data.price.product'],
        });
      } catch (err) {
        const { type, code } = safeErrorFields(err);
        console.error('[billing] subscription retrieve failed', { type, code, subscriptionId });
        throw err;
      }
      const product = subscription?.items?.data?.[0]?.price?.product as any;
      if (product?.metadata) {
        planType = getPlanTypeFromMetadata(product.metadata);
      }
    }

    // Q212: a trial is stored as trialing, a canceled subscription as
    // canceled. 'incomplete' is handled first (Q350, below); any other
    // unknown or missing status falls back to 'active'.
    // Q350: 'incomplete' means the first payment hasn't gone through (it may
    // have failed before this event arrived, and that early invoice event was
    // ignored), so it's stored as past_due, never as paid. A later paid
    // invoice or subscription update makes it active.
    const billingStatus = subscription?.status === 'incomplete'
      ? 'past_due'
      : mapSubscriptionStatus(subscription?.status) ?? 'active';
    const periodEnd = subscriptionPeriodEnd(subscription);
    // Q282: a canceled subscription never grants the paid plan's limits and flags.
    const planFields = planFieldsFor(billingStatus, planType);

    const updates: any = {
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
      billingStatus,
      ...planFields,
      trialEndsAt: subscription?.trial_end ? new Date(subscription.trial_end * 1000) : null,
      currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
    };

    // Q212: compare-and-swap on the subscription id read above, so two
    // different checkouts completing at once can't both write. The customer
    // id is inside the same guarded update.
    const written = await storage.setCompanySubscriptionIfUnchanged(companyId, company.stripeSubscriptionId ?? null, updates);
    if (!written) {
      const fresh = await storage.getCompanyById(companyId);
      // A re-send of this same event that raced itself: already written.
      if (subscriptionId && fresh?.stripeSubscriptionId === subscriptionId) return;
      console.warn('[billing] duplicate subscription', {
        companyId,
        storedSubscriptionId: fresh?.stripeSubscriptionId ?? null,
        newSubscriptionId: subscriptionId ?? null,
        reason: 'changed during checkout',
      });
      return;
    }
    console.log(`Updated company ${companyId} with Stripe subscription and plan: ${planFields.planType}`);
  }

  private static async handleSubscriptionUpdated(subscription: any) {
    const company = await storage.getCompanyByStripeSubscriptionId(subscription.id);
    if (!company) return;

    // Q212: write from Stripe's current copy, not the event's, so a late or
    // out-of-order notice can't put back an old status. If the retrieve
    // fails, write nothing and rethrow: the webhook answers 400 and Stripe
    // retries (a 200 would lose the change for good).
    let fullSubscription: any;
    try {
      const stripe = await getUncachableStripeClient();
      fullSubscription = await stripe.subscriptions.retrieve(subscription.id, {
        expand: ['items.data.price.product'],
      });
    } catch (err) {
      const { type, code } = safeErrorFields(err);
      console.error('[billing] subscription retrieve failed', { type, code, subscriptionId: subscription.id });
      throw err;
    }

    // Q208: an unknown status (incomplete, paused, ...) leaves the billing
    // status unchanged; it never falls back to 'active', which would lock a
    // school out of subscribing again. incomplete_expired maps to canceled.
    const billingStatus = mapSubscriptionStatus(fullSubscription?.status);
    if (billingStatus === null) {
      console.log('[billing] unknown subscription status, billing status unchanged', {
        companyId: company.id,
        subscriptionId: subscription.id,
        status: fullSubscription?.status,
      });
    }

    // Get plan type from subscription product metadata
    let planType: PlanType = company.planType as PlanType || 'starter';
    const product = fullSubscription?.items?.data?.[0]?.price?.product as any;
    if (product?.metadata) {
      planType = getPlanTypeFromMetadata(product.metadata);
    }
    const periodEnd = subscriptionPeriodEnd(fullSubscription);

    // Q282: a canceled copy (e.g. a late "updated" after "deleted") writes the
    // no-plan level, never the paid plan's flags. An unknown status keeps the
    // stored one, so it is judged by that.
    const planFields = planFieldsFor(billingStatus ?? company.billingStatus, planType);

    await db.update(companies).set({
      ...(billingStatus !== null ? { billingStatus } : {}),
      ...planFields,
      currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
      trialEndsAt: fullSubscription?.trial_end ? new Date(fullSubscription.trial_end * 1000) : null,
      updatedAt: new Date(),
    }).where(eq(companies.id, company.id));
    
    console.log(`Updated company ${company.id} subscription with plan: ${planFields.planType}`);
  }

  private static async handleSubscriptionDeleted(subscription: any) {
    const company = await storage.getCompanyByStripeSubscriptionId(subscription.id);
    if (!company) return;

    // Q282: a cancelled school drops to the no-plan level at once (staff
    // cap 3, no parent portal, no GPS flag). The customer and subscription
    // ids stay: a re-subscribe reuses the customer, and checkout completed
    // compares against the stored subscription id. No other row is touched.
    await db.update(companies).set({
      billingStatus: 'canceled',
      ...planFieldsFor('canceled', 'starter'),
      trialEndsAt: null,
      currentPeriodEnd: null,
      updatedAt: new Date(),
    }).where(eq(companies.id, company.id));
  }

  private static isStoredSubscriptionInvoice(company: { id: string; stripeSubscriptionId: string | null }, invoice: any): boolean {
    const invoiceSubscription = invoiceSubscriptionId(invoice);
    if (!invoiceSubscription || invoiceSubscription !== company.stripeSubscriptionId) {
      console.log('[billing] invoice not for the stored subscription, ignored', {
        companyId: company.id,
        invoiceId: invoice?.id ?? null,
        invoiceSubscriptionId: invoiceSubscription,
        storedSubscriptionId: company.stripeSubscriptionId,
      });
      return false;
    }
    return true;
  }

  private static async handlePaymentFailed(invoice: any) {
    const customerId = invoice.customer;
    const company = await storage.getCompanyByStripeCustomerId(customerId);
    if (!company) return;
    // Q208: only the school's stored subscription changes its billing status;
    // an extra subscription on the same customer, or none, changes nothing.
    if (!WebhookHandlers.isStoredSubscriptionInvoice(company, invoice)) return;
    // Q217: only an active or trialing school becomes past_due. A late
    // payment_failed must never turn canceled (or none) into a live status,
    // which would block checkout with 409, nor move unpaid back to past_due.
    if (!canMarkPastDue(company.billingStatus)) {
      console.log('[billing] payment failed, billing status unchanged', {
        companyId: company.id,
        invoiceId: invoice?.id ?? null,
        storedStatus: company.billingStatus,
      });
      return;
    }

    // Q487: the notice may arrive after the school has paid. Ask Stripe for
    // the subscription's status now and store that. If the retrieve fails,
    // write nothing and rethrow, so Stripe sends the notice again (Q212).
    const subscriptionId = company.stripeSubscriptionId as string;
    const liveStatus = await WebhookHandlers.liveSubscriptionStatus(subscriptionId);

    // past_due or incomplete → past_due; unpaid → unpaid. Anything else
    // (active, trialing, canceled, unknown) writes nothing: a cancelled one is
    // left to its own notice, which also resets the plan.
    const next = liveStatus === 'past_due' || liveStatus === 'incomplete' ? 'past_due'
      : liveStatus === 'unpaid' ? 'unpaid'
      : null;
    if (next === null) {
      console.log('[billing] payment failed, live status kept', {
        companyId: company.id,
        invoiceId: invoice?.id ?? null,
        liveStatus,
      });
      return;
    }

    // Guarded: only while the row still has this subscription and is still
    // active or trialing, so a newer notice that landed meanwhile wins.
    const written = await db.update(companies).set({
      billingStatus: next,
      updatedAt: new Date(),
    }).where(and(
      eq(companies.id, company.id),
      eq(companies.stripeSubscriptionId, subscriptionId),
      inArray(companies.billingStatus, ['active', 'trialing']),
    )).returning({ id: companies.id });
    if (written.length === 0) {
      console.log('[billing] payment failed, row changed meanwhile, nothing written', { companyId: company.id });
    }
  }

  // Q487/Q528: the subscription's status at Stripe now. If the retrieve
  // fails, log the safe fields only and rethrow, so Stripe sends the notice
  // again (Q212) and nothing is written.
  private static async liveSubscriptionStatus(subscriptionId: string): Promise<string | null> {
    try {
      const stripe = await getUncachableStripeClient();
      const live: any = await stripe.subscriptions.retrieve(subscriptionId);
      return typeof live?.status === 'string' ? live.status : null;
    } catch (err) {
      const { type, code } = safeErrorFields(err);
      console.error('[billing] subscription retrieve failed', { type, code, subscriptionId });
      throw err;
    }
  }

  private static async handleInvoicePaid(invoice: any) {
    const customerId = invoice.customer;
    const company = await storage.getCompanyByStripeCustomerId(customerId);
    if (!company) return;
    // Q208: only the school's stored subscription changes its billing status;
    // an extra subscription on the same customer, or none, changes nothing.
    if (!WebhookHandlers.isStoredSubscriptionInvoice(company, invoice)) return;
    // Q212: a paid invoice only brings a past-due or unpaid school back. A
    // trialing school stays trialing on its $0 trial invoice (trial end comes
    // from "subscription updated"), and a canceled one stays canceled.
    if (company.billingStatus !== 'past_due' && company.billingStatus !== 'unpaid') {
      console.log('[billing] invoice paid, billing status unchanged', {
        companyId: company.id,
        invoiceId: invoice?.id ?? null,
        subscriptionId: company.stripeSubscriptionId,
        storedStatus: company.billingStatus,
      });
      return;
    }

    // Q528: the notice may arrive after a newer payment has failed. Ask
    // Stripe for the subscription's status now and store that.
    const subscriptionId = company.stripeSubscriptionId as string;
    const liveStatus = await WebhookHandlers.liveSubscriptionStatus(subscriptionId);

    // active → active; trialing → trialing. Anything else (past_due, unpaid,
    // incomplete, canceled, paused, unknown) writes nothing: the school still
    // owes, or a cancel is left to its own notice, which also resets the plan.
    const next = liveStatus === 'active' ? 'active'
      : liveStatus === 'trialing' ? 'trialing'
      : null;
    if (next === null) {
      console.log('[billing] invoice paid, live status kept', {
        companyId: company.id,
        invoiceId: invoice?.id ?? null,
        liveStatus,
      });
      return;
    }

    // Guarded: only while the row still has this subscription and is still
    // past_due or unpaid, so a newer notice that landed meanwhile wins.
    const written = await db.update(companies).set({
      billingStatus: next,
      updatedAt: new Date(),
    }).where(and(
      eq(companies.id, company.id),
      eq(companies.stripeSubscriptionId, subscriptionId),
      inArray(companies.billingStatus, ['past_due', 'unpaid']),
    )).returning({ id: companies.id });
    if (written.length === 0) {
      console.log('[billing] invoice paid, row changed meanwhile, nothing written', { companyId: company.id });
    }
  }
}
