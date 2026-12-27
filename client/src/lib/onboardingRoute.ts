import { isOfficeRole } from './roles';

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

function isSchoolAdminRole(role: string | null | undefined): boolean {
  return isOfficeRole(role);
}

/**
 * Q286: true for an admin (admin or driver_admin) of an approved+active
 * school: the one case where the plans page needs /api/business/status to
 * decide (its `enabled:` flag).
 */
export function plansPageNeedsStatus(user: PlansPageUser | null | undefined): boolean {
  if (!user || !isSchoolAdminRole(user.role)) return false;
  return user.companyStatus === 'approved' && user.companyIsActive !== false;
}

/**
 * '/' = leave the plans page for home; null = stay (signed out, a
 * not-yet-active school's admin, or (Q286) an active school's admin whose
 * billing is not live, e.g. canceled or none, so a cancelled school can buy
 * again). A missing status (not loaded, or the request failed) → '/'
 * (fail safe); the page shows its spinner while the status is loading.
 */
export function plansPageTarget(
  user: PlansPageUser | null | undefined,
  status?: PendingStatus | null,
): '/' | null {
  if (!user) return null;
  const isCompanyActive = user.companyStatus === 'approved' && user.companyIsActive !== false;
  if (isSchoolAdminRole(user.role) && !isCompanyActive) return null;
  if (plansPageNeedsStatus(user) && status && typeof status.billingStatus === 'string' && !isLiveStatus(status)) {
    return null;
  }
  return '/';
}

/**
 * Q286: the admin dashboard's "subscription has ended" notice: only for an
 * admin or driver_admin (never a master admin, impersonating or not: the
 * role stays master_admin) whose school's billing is 'canceled'. A school
 * approved by hand with billing 'none' (pilot schools) never sees it.
 */
export function showRebuyNotice(
  role: string | null | undefined,
  status: PendingStatus | null | undefined,
): boolean {
  return isSchoolAdminRole(role) && status?.billingStatus === 'canceled';
}

/** Q246 (CWE-601, checklist S-21): the only paths the sign-in page may go to after ?redirect=. An exact list, no prefix rule. */
export const SIGN_IN_REDIRECTS = ['/onboarding/plans', '/parent', '/parent/notifications'] as const;

/** raw only when it is exactly one of SIGN_IN_REDIRECTS; anything else → '/'. */
export function safeRedirectPath(raw: string | null | undefined): string {
  return typeof raw === 'string' && (SIGN_IN_REDIRECTS as readonly string[]).includes(raw) ? raw : '/';
}

/**
 * Q417: a parent page (a tapped alert link) is followed after sign-in only for a
 * parent; anyone else, or a brand-new account (role undefined), goes to '/'.
 * Every other path is returned as is. Pure.
 */
export function redirectForRole(path: string, role: string | null | undefined): string {
  return path.startsWith('/parent') && role !== 'parent' ? '/' : path;
}
