// Q214 "Pay first": where a pending school's admin lands at '/'. Pure, no
// imports, so the unit test can pin the rule without React.

/** The same list as the server's isLiveSubscription (server/billingRules.ts). */
export const LIVE_BILLING_STATUSES = ['trialing', 'active', 'past_due', 'unpaid'] as const;

/** sessionStorage key set by the checkout success page (a Date.now() string). */
export const PAID_FLAG_KEY = 'sbt.onboardingPaidAt';

/** How long the paid flag covers the lag before Stripe's webhook lands. */
export const PAID_FLAG_MAX_MS = 10 * 60 * 1000;

/** Q238: drop the paid flag on sign-in, sign-up, sign-out and delete-account, so it never carries over to the next school on this browser. */
export function clearPaidFlag(): void {
  try {
    sessionStorage.removeItem(PAID_FLAG_KEY);
  } catch {
    // storage unavailable
  }
}

export interface PendingStatus {
  status?: string | null;
  billingStatus?: string | null;
  hasPayment?: boolean | null;
}

/** A stored subscription with a live billing status. */
export function isLiveStatus(status: PendingStatus | null | undefined): boolean {
  return !!status?.hasPayment
    && (LIVE_BILLING_STATUSES as readonly string[]).includes(status.billingStatus ?? '');
}

/**
 * 'plans' only for a pending school with no live subscription and no fresh
 * paid flag; everything else (approved, rejected, inactive, paid) stays on
 * the pending page as before.
 */
export function pendingAdminTarget(
  status: PendingStatus | null | undefined,
  paidAt: number | null | undefined,
  now: number,
): 'plans' | 'pending' {
  if (status?.status !== 'pending_approval') return 'pending';
  if (isLiveStatus(status)) return 'pending';
  if (typeof paidAt === 'number' && Number.isFinite(paidAt)) {
    const age = now - paidAt;
    if (age >= 0 && age <= PAID_FLAG_MAX_MS) return 'pending';
  }
  return 'plans';
}

// Q246: the plans page sends every signed-in user home except an admin
// (admin or driver_admin) of a school that is not active yet. "Active" is the
// same test as App.tsx's isCompanyActive.
export interface PlansPageUser {
  role?: string | null;
  companyStatus?: string | null;
  companyIsActive?: boolean | null;
}

/** '/' = leave the plans page for home; null = stay (signed out, or a not-yet-active school's admin). */
export function plansPageTarget(user: PlansPageUser | null | undefined): '/' | null {
  if (!user) return null;
  const isAdmin = user.role === 'admin' || user.role === 'driver_admin';
  const isCompanyActive = user.companyStatus === 'approved' && user.companyIsActive !== false;
  if (isAdmin && !isCompanyActive) return null;
  return '/';
}

/** Q246 (CWE-601, checklist S-21): the only paths the sign-in page may go to after ?redirect=. An exact list, no prefix rule. */
export const SIGN_IN_REDIRECTS = ['/onboarding/plans'] as const;

/** raw only when it is exactly one of SIGN_IN_REDIRECTS; anything else → '/'. */
export function safeRedirectPath(raw: string | null | undefined): string {
  return typeof raw === 'string' && (SIGN_IN_REDIRECTS as readonly string[]).includes(raw) ? raw : '/';
}
