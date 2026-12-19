// Q246: the plans page sends every signed-in user home except an admin of a
// school that is not active yet, and the sign-in page follows ?redirect= only
// for an exact allow-listed path (CWE-601). Unit tests on the pure helpers,
// plus source pins on the pages that use them (the Q214 style).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { plansPageTarget, safeRedirectPath, SIGN_IN_REDIRECTS } from '../client/src/lib/onboardingRoute';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('Q246 plansPageTarget', () => {
  it('no user (signed out) → null: stays on the plans page', () => {
    expect(plansPageTarget(null)).toBeNull();
    expect(plansPageTarget(undefined)).toBeNull();
  });

  it("an approved, active admin → '/' (red if plansPageTarget never sends anyone home)", () => {
    expect(plansPageTarget({ role: 'admin', companyStatus: 'approved', companyIsActive: true })).toBe('/');
    expect(plansPageTarget({ role: 'admin', companyStatus: 'approved' })).toBe('/');
  });

  it("companyStatus === 'approved': a pending school's admin → null", () => {
    expect(plansPageTarget({ role: 'admin', companyStatus: 'pending_approval', companyIsActive: true })).toBeNull();
  });

  it('companyIsActive !== false: an approved but inactive school\'s admin → null', () => {
    expect(plansPageTarget({ role: 'admin', companyStatus: 'approved', companyIsActive: false })).toBeNull();
  });

  it("role === 'driver_admin' counts as an admin: a pending school's driver_admin → null", () => {
    expect(plansPageTarget({ role: 'driver_admin', companyStatus: 'pending_approval' })).toBeNull();
  });

  it("an approved, active school's driver_admin → '/'", () => {
    expect(plansPageTarget({ role: 'driver_admin', companyStatus: 'approved', companyIsActive: true })).toBe('/');
  });

  it.each([
    ['parent', { role: 'parent', companyStatus: null }],
    ['driver', { role: 'driver', companyStatus: 'pending_approval' }],
    ['master_admin', { role: 'master_admin', companyStatus: null }],
    ['no role yet', { role: null, companyStatus: null }],
    ['an impersonating master (no companyStatus overlay)', { role: 'master_admin', companyStatus: null, companyIsActive: null }],
  ])("a non-admin signed-in user (%s) → '/'", (_name, user) => {
    expect(plansPageTarget(user)).toBe('/');
  });
});

describe('Q246 safeRedirectPath (exact allow-list SIGN_IN_REDIRECTS)', () => {
  it("the allow-list is exactly ['/onboarding/plans', '/parent', '/parent/notifications'] (Q417), and that path is returned as is", () => {
    expect([...SIGN_IN_REDIRECTS]).toEqual(['/onboarding/plans', '/parent', '/parent/notifications']);
    expect(safeRedirectPath('/onboarding/plans')).toBe('/onboarding/plans');
  });

  it.each([
    null,
    undefined,
    '',
    '/',
    '/admin',
    '/onboarding/plans/x',
    ' /onboarding/plans',
    '//evil.example',
    '/\\evil.example',
    '/\t/evil.example',
    '/\n/evil.example',
    'https://evil.example',
    'javascript:alert(1)',
    'onboarding/plans',
    '/parent/x',
    '/parent?x',
    '/parentx',
  ])("anything not exactly allow-listed (%j) → '/' (no prefix rule)", (raw) => {
    expect(safeRedirectPath(raw)).toBe('/');
  });
});

describe('Q246 source pins', () => {
  it('auth.tsx reads the query with useSearch and checks it with safeRedirectPath (no location.split("?"))', () => {
    const src = read('client/src/pages/auth.tsx');
    expect(src).toMatch(/\buseSearch\(\)/);
    expect(src).toMatch(/safeRedirectPath\(new URLSearchParams\(search\)\.get\("redirect"\)\)/);
    expect(src).not.toContain('location.split("?")');
    expect((src.match(/setLocation\(redirectTo\)/g) ?? []).length).toBe(2);
  });

  it("onboarding-plans.tsx: plansPageTarget(user, statusForRule) === '/' renders <Redirect to=\"/\" replace />", () => {
    const src = read('client/src/pages/onboarding-plans.tsx');
    // Q286: the rule also takes the school's billing status.
    expect(src).toMatch(/plansPageTarget\(user, statusForRule\) === '\/'\)\s*\{\s*\n(?:[^\n]*\n){0,3}?[^\n]*<Redirect to="\/" replace \/>/);
  });

  it('onboarding-plans.tsx: the redirect comes after every hook (useQuery, useMutation)', () => {
    const src = read('client/src/pages/onboarding-plans.tsx');
    const gate = src.indexOf("plansPageTarget(user, statusForRule) === '/'");
    expect(gate).toBeGreaterThan(src.indexOf('useQuery<'));
    expect(gate).toBeGreaterThan(src.indexOf('useMutation('));
  });
});
