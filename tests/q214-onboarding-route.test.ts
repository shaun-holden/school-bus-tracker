// Q214 "Pay first": a pending school with no live subscription lands on the
// plans page; a paid one (or one that just paid) on the pending page. Unit
// tests on the pure helper, plus source pins on the pages that use it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  pendingAdminTarget,
  LIVE_BILLING_STATUSES,
  PAID_FLAG_KEY,
  PAID_FLAG_MAX_MS,
} from '../client/src/lib/onboardingRoute';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const NOW = 1_800_000_000_000;
const MIN = 60 * 1000;
const pending = (billingStatus: string | undefined, hasPayment: boolean) =>
  ({ status: 'pending_approval', billingStatus, hasPayment });

describe('Q214 pendingAdminTarget', () => {
  it('pending + billing none → plans', () => {
    expect(pendingAdminTarget(pending('none', false), null, NOW)).toBe('plans');
  });

  it('pending + canceled with hasPayment true → plans (red if hasPayment alone counts as paid)', () => {
    expect(pendingAdminTarget(pending('canceled', true), null, NOW)).toBe('plans');
  });

  it('pending + a missing billingStatus with hasPayment → plans', () => {
    expect(pendingAdminTarget(pending(undefined, true), null, NOW)).toBe('plans');
  });

  it.each(['trialing', 'active', 'past_due', 'unpaid'])(
    'pending + live status %s with hasPayment → pending (red if the status leaves LIVE_BILLING_STATUSES)',
    (billingStatus) => {
      expect(pendingAdminTarget(pending(billingStatus, true), null, NOW)).toBe('pending');
    },
  );

  it('pending + a live status but hasPayment false → plans (red if the hasPayment check is dropped)', () => {
    expect(pendingAdminTarget(pending('active', false), null, NOW)).toBe('plans');
  });

  it.each([
    ['approved', { status: 'approved', billingStatus: 'none', hasPayment: false }],
    ['rejected', { status: 'rejected', billingStatus: 'none', hasPayment: false }],
    ['an inactive approved school', { status: 'approved', billingStatus: 'canceled', hasPayment: true, isActive: false }],
  ])('%s → pending, never a redirect (red if the status !== pending_approval check is dropped)', (_n, status) => {
    expect(pendingAdminTarget(status, null, NOW)).toBe('pending');
  });

  it('a paid flag 1 minute old → pending (the webhook lag window)', () => {
    expect(pendingAdminTarget(pending('none', false), NOW - MIN, NOW)).toBe('pending');
  });

  it('a paid flag 11 minutes old → plans (red if the flag never expires)', () => {
    expect(PAID_FLAG_MAX_MS).toBe(10 * MIN);
    expect(pendingAdminTarget(pending('none', false), NOW - 11 * MIN, NOW)).toBe('plans');
  });

  it('a paid flag in the future (now < paidAt) → plans (red if a negative age counts)', () => {
    expect(pendingAdminTarget(pending('none', false), NOW + MIN, NOW)).toBe('plans');
  });

  it("LIVE_BILLING_STATUSES equals the server's list in server/billingRules.ts (red if the two drift)", () => {
    const m = read('server/billingRules.ts').match(/export const LIVE_BILLING_STATUSES = \[([^\]]*)\]/);
    expect(m, 'no LIVE_BILLING_STATUSES in billingRules.ts').not.toBeNull();
    const server = [...m![1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
    expect(server.length).toBeGreaterThan(0);
    expect([...LIVE_BILLING_STATUSES]).toEqual(server);
  });
});

// Every `sessionStorage.` in src sits inside a `try {` block (the nearest
// `try {` before it comes after the nearest `catch` before it).
function expectStorageInTry(src: string, name: string) {
  const at = [...src.matchAll(/sessionStorage\./g)].map((m) => m.index!);
  expect(at.length, `${name}: no sessionStorage use`).toBeGreaterThan(0);
  for (const i of at) {
    const before = src.slice(0, i);
    expect(before.lastIndexOf('try {'), `${name}: sessionStorage at ${i} not inside a try`).toBeGreaterThan(before.lastIndexOf('catch'));
  }
}

describe('Q214 source pins', () => {
  const APP = read('client/src/App.tsx');

  it('PendingCompanyGate calls pendingAdminTarget and redirects to /onboarding/plans (red if the redirect is removed)', () => {
    const start = APP.indexOf('function PendingCompanyGate() {');
    expect(start).toBeGreaterThan(-1);
    const gate = APP.slice(start, APP.indexOf('\n}\n', start));
    expect(gate).toMatch(/if \(status && pendingAdminTarget\(status, readPaidFlag\(\), Date\.now\(\)\) === 'plans'\) \{\s*return <Redirect to="\/onboarding\/plans" replace \/>;/);
    // The approval invalidate is still there.
    expect(gate).toContain("queryClient.invalidateQueries({ queryKey: ['/api/auth/user'] });");
    expect(gate).toContain('return <OnboardingPending />;');
  });

  it("the gate's sessionStorage reads and removes are inside a try (red if a try is dropped)", () => {
    // readPaidFlag through the end of PendingCompanyGate (the rest of App.tsx
    // has its own pendingRole storage code, not part of Q214).
    const start = APP.indexOf('function readPaidFlag(): number | null {');
    expect(start).toBeGreaterThan(-1);
    const region = APP.slice(start, APP.indexOf('\n}\n', APP.indexOf('function PendingCompanyGate() {')));
    expect(region).toContain('sessionStorage.getItem(PAID_FLAG_KEY)');
    expect(region).toContain('sessionStorage.removeItem(PAID_FLAG_KEY)');
    expectStorageInTry(region, 'App.tsx gate');
  });

  it('onboarding-success sets PAID_FLAG_KEY inside a try (red if the try around the write is removed)', () => {
    const src = read('client/src/pages/onboarding-success.tsx');
    expect(PAID_FLAG_KEY).toBe('sbt.onboardingPaidAt');
    expect(src).toMatch(/try \{\s*sessionStorage\.setItem\(PAID_FLAG_KEY, String\(Date\.now\(\)\)\);/);
    expectStorageInTry(src, 'onboarding-success.tsx');
  });

  it('onboarding-plans has a Sign Out via logoutThenRedirect, disabled while logging out, and no "No credit card required" (red if the Sign Out is removed)', () => {
    const src = read('client/src/pages/onboarding-plans.tsx');
    expect(src).toMatch(/import \{ logoutThenRedirect \} from "@\/lib\/pushToken";/);
    expect(src).toMatch(/logoutThenRedirect\(logoutAsync, \(\) => \{\s*window\.location\.href = '\/';\s*\}\)/);
    const btnAt = src.indexOf('data-testid="button-plans-logout"');
    expect(btnAt).toBeGreaterThan(-1);
    const tag = src.slice(src.lastIndexOf('<Button', btnAt), src.indexOf('>', btnAt));
    expect(tag).toContain('onClick={signOut}');
    expect(tag).toContain('disabled={isLoggingOut}');
    // Shown only when signed in.
    expect(src.slice(0, btnAt).lastIndexOf('{isAuthenticated && (')).toBeGreaterThan(-1);
    expect(src).toContain('data-testid="link-application-status"');
    expect(src).not.toContain('No credit card required');
    expect(src).toContain("30-day free trial on all plans. You won't be charged until the trial ends.");
  });

  it('auth.tsx Register tab links to /business/signup (red if the link is removed)', () => {
    const src = read('client/src/pages/auth.tsx');
    const at = src.indexOf('data-testid="link-business-signup"');
    expect(at).toBeGreaterThan(-1);
    const tag = src.slice(src.lastIndexOf('<Link', at), src.indexOf('</Link>', at));
    expect(tag).toContain('href="/business/signup"');
    expect(tag).toContain('Signing up a school? Start here');
    // Register tab only: after the register button, before the tab closes.
    expect(at).toBeGreaterThan(src.indexOf('data-testid="button-register"'));
    expect(at).toBeLessThan(src.indexOf('</TabsContent>', src.indexOf('data-testid="button-register"')));
  });
});
