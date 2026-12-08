// Q286: a cancelled school can buy a plan again. (1) The plans page keeps an
// active school's admin when the school's billing is not live (canceled or
// none); everyone else keeps the Q246 result, and a missing status sends the
// admin home (fail safe). (2) The admin dashboard shows a "subscription has
// ended" notice with a Choose a plan link only for billing 'canceled', never
// to a master admin. (3) The link-code error toasts show the server's message.
// The suite renders no pages, so the notice is pinned through the pure
// showRebuyNotice helper plus source pins (the Q214 / Q246 style).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  LIVE_BILLING_STATUSES,
  plansPageNeedsStatus,
  plansPageTarget,
  showRebuyNotice,
  type PendingStatus,
  type PlansPageUser,
} from '../client/src/lib/onboardingRoute';
import { friendlyErrorText } from '../client/src/lib/errorText';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

const ACTIVE_ADMIN: PlansPageUser = { role: 'admin', companyStatus: 'approved', companyIsActive: true };
const ACTIVE_DRIVER_ADMIN: PlansPageUser = { role: 'driver_admin', companyStatus: 'approved', companyIsActive: true };
const CANCELED: PendingStatus = { status: 'approved', billingStatus: 'canceled', hasPayment: true };
const NONE: PendingStatus = { status: 'approved', billingStatus: 'none', hasPayment: false };

describe('Q286 (1) the plans page keeps an active school\'s admin whose billing is not live', () => {
  it('canceled (with a subscription id kept) → stay (red if an active-school admin always goes home)', () => {
    expect(plansPageTarget(ACTIVE_ADMIN, CANCELED)).toBeNull();
  });

  it("billing 'none' with no payment → stay", () => {
    expect(plansPageTarget(ACTIVE_ADMIN, NONE)).toBeNull();
  });

  it('a driver_admin of a cancelled school → stay', () => {
    expect(plansPageTarget(ACTIVE_DRIVER_ADMIN, CANCELED)).toBeNull();
  });

  it('only an active school\'s admin needs the status (the query\'s enabled flag)', () => {
    expect(plansPageNeedsStatus(ACTIVE_ADMIN)).toBe(true);
    expect(plansPageNeedsStatus(ACTIVE_DRIVER_ADMIN)).toBe(true);
    expect(plansPageNeedsStatus({ role: 'admin', companyStatus: 'approved' })).toBe(true);
    expect(plansPageNeedsStatus({ role: 'admin', companyStatus: 'pending_approval' })).toBe(false);
    expect(plansPageNeedsStatus({ role: 'admin', companyStatus: 'approved', companyIsActive: false })).toBe(false);
    expect(plansPageNeedsStatus({ role: 'parent', companyStatus: 'approved', companyIsActive: true })).toBe(false);
    expect(plansPageNeedsStatus({ role: 'master_admin', companyStatus: null })).toBe(false);
    expect(plansPageNeedsStatus(null)).toBe(false);
  });
});

describe('Q286 (2) everyone else keeps today\'s result', () => {
  it.each(LIVE_BILLING_STATUSES)("an active school's admin with live billing %s (hasPayment) → '/' (red if the isLiveStatus check is dropped)", (billingStatus) => {
    const live: PendingStatus = { status: 'approved', billingStatus, hasPayment: true };
    expect(plansPageTarget(ACTIVE_ADMIN, live)).toBe('/');
    expect(plansPageTarget(ACTIVE_DRIVER_ADMIN, live)).toBe('/');
  });

  it.each([
    ['parent', { role: 'parent', companyStatus: 'approved', companyIsActive: true }],
    ['driver', { role: 'driver', companyStatus: 'approved', companyIsActive: true }],
    ['master_admin', { role: 'master_admin', companyStatus: null }],
    ['an impersonating master', { role: 'master_admin', companyStatus: 'approved', companyIsActive: true }],
  ] as const)("%s → '/' whatever the status", (_name, user) => {
    for (const status of [CANCELED, NONE, null, undefined]) {
      expect(plansPageTarget(user, status)).toBe('/');
    }
  });

  it('signed out → stay, whatever the status', () => {
    expect(plansPageTarget(null, CANCELED)).toBeNull();
    expect(plansPageTarget(undefined, null)).toBeNull();
  });

  it("a not-yet-active school's admin → stay (Q246 unchanged), with or without a status", () => {
    const pending: PlansPageUser = { role: 'admin', companyStatus: 'pending_approval' };
    expect(plansPageTarget(pending)).toBeNull();
    expect(plansPageTarget(pending, { status: 'pending_approval', billingStatus: 'active', hasPayment: true })).toBeNull();
    expect(plansPageTarget({ role: 'admin', companyStatus: 'approved', companyIsActive: false }, null)).toBeNull();
  });
});

describe('Q286 (3) a missing or failed status sends an active school\'s admin home (fail safe)', () => {
  it.each([
    ['no second argument (Q246 call)', undefined],
    ['null (the request failed)', null],
    ['an answer with no billingStatus', { status: 'approved', hasPayment: false }],
  ] as const)("%s → '/' (red if a missing status counts as \"stay\")", (_name, status) => {
    expect(plansPageTarget(ACTIVE_ADMIN, status)).toBe('/');
    expect(plansPageTarget(ACTIVE_DRIVER_ADMIN, status)).toBe('/');
  });
});

describe('Q286 (4) the dashboard notice: showRebuyNotice(role, status)', () => {
  it.each(['admin', 'driver_admin'])("%s with billing 'canceled' → shown", (role) => {
    expect(showRebuyNotice(role, CANCELED)).toBe(true);
  });

  it.each([
    ['none (a pilot school approved by hand)', NONE],
    ['active', { status: 'approved', billingStatus: 'active', hasPayment: true }],
    ['trialing', { status: 'approved', billingStatus: 'trialing', hasPayment: true }],
    ['past_due', { status: 'approved', billingStatus: 'past_due', hasPayment: true }],
    ['not loaded', undefined],
    ['failed', null],
  ] as const)("billing %s → not shown (red if 'none' also shows it)", (_name, status) => {
    expect(showRebuyNotice('admin', status)).toBe(false);
    expect(showRebuyNotice('driver_admin', status)).toBe(false);
  });

  it.each(['master_admin', 'parent', 'driver', null, undefined])('role %s never sees it, even when cancelled', (role) => {
    expect(showRebuyNotice(role, CANCELED)).toBe(false);
  });
});

describe('Q286 (5) link-code error text', () => {
  it('"403: {json message}" → that message', () => {
    expect(friendlyErrorText(new Error('403: {"message":"Parent portal is not enabled"}'))).toBe('Parent portal is not enabled');
  });

  it('"500: not json" → the text after the status (the shared parser drops the "500: " prefix)', () => {
    expect(friendlyErrorText(new Error('500: not json'))).toBe('not json');
  });

  it("a plain Error('x') → 'x'", () => {
    expect(friendlyErrorText(new Error('x'))).toBe('x');
  });
});

describe('Q286 source pins', () => {
  const plans = read('client/src/pages/onboarding-plans.tsx');
  const dash = read('client/src/pages/admin-dashboard.tsx');
  const codes = read('client/src/components/admin/LinkCodeManager.tsx');

  it('plans page: the status query is enabled only when needed, uses the shared key, and a failed request counts as no status', () => {
    expect(plans).toMatch(/const needsStatus = plansPageNeedsStatus\(user\);/);
    expect(plans).toMatch(/useQuery<PendingStatus>\(\{\s*queryKey: \['\/api\/business\/status'\],\s*enabled: needsStatus,\s*\}\)/);
    expect(plans).toMatch(/const statusForRule = needsStatus && !statusError \? billing : null;/);
  });

  it('plans page: the spinner while the status loads comes before the redirect, and both after every hook', () => {
    const spinner = plans.indexOf('if (needsStatus && statusLoading) {');
    const gate = plans.indexOf("if (plansPageTarget(user, statusForRule) === '/') {");
    expect(spinner).toBeGreaterThan(-1);
    expect(gate).toBeGreaterThan(spinner);
    expect(spinner).toBeGreaterThan(plans.lastIndexOf('useQuery<', spinner));
    expect(spinner).toBeGreaterThan(plans.indexOf('useMutation('));
    expect(plans.slice(spinner, gate)).toMatch(/<Loader2 /);
    expect(plans.slice(spinner, gate)).not.toMatch(/Redirect/);
  });

  it('dashboard: the status query (shared key, no polling) is enabled only for admin/driver_admin, and the notice is gated by showRebuyNotice', () => {
    expect(dash).toMatch(/const isSchoolAdmin = user\?\.role === 'admin' \|\| user\?\.role === 'driver_admin';/);
    const q = /useQuery<PendingStatus>\(\{\s*queryKey: \['\/api\/business\/status'\],\s*enabled: isSchoolAdmin,\s*\}\)/.exec(dash);
    expect(q).not.toBeNull();
    expect(q?.[0]).not.toMatch(/refetchInterval/);
    expect(dash).toMatch(/const rebuyNotice = showRebuyNotice\(user\?\.role, billingStatus\);/);
    // Above the loading return (Q32).
    expect(dash.indexOf('const rebuyNotice')).toBeLessThan(dash.indexOf('if (isLoading) {', dash.indexOf('const rebuyNotice') - 2000));
  });

  it('dashboard: the notice text and a Choose a plan link to /onboarding/plans', () => {
    const at = dash.indexOf('{rebuyNotice && (');
    expect(at).toBeGreaterThan(-1);
    const block = dash.slice(at, dash.indexOf('{/* Quick Stats */}', at));
    expect(block).toContain('Your subscription has ended. Your school is on the free Starter level (3 staff, no parent portal).');
    expect(block).toMatch(/<Link href="\/onboarding\/plans">Choose a plan<\/Link>/);
  });

  it('LinkCodeManager: the generate and regenerate toasts use friendlyErrorText, not the raw message', () => {
    expect(codes).toMatch(/import \{ friendlyErrorText \} from "@\/lib\/errorText";/);
    for (const title of ['Failed to generate link code', 'Failed to regenerate link code']) {
      const at = codes.indexOf(`title: "${title}"`);
      expect(at, title).toBeGreaterThan(-1);
      const toast = codes.slice(at, codes.indexOf('});', at));
      expect(toast, title).toMatch(/description: friendlyErrorText\(error\),/);
      expect(toast, title).not.toMatch(/error\.message/);
    }
  });
});
