// Q491 (DUP-15): the combined role checks live in client/src/lib/roles.ts.
//  - A table of all five roles, no role and an unknown one for each helper,
//    with and without acting as a school (impersonating).
//  - A source check that each changed file imports and uses the helper, and no
//    longer writes the replaced check out by hand.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isOfficeRole, isStaffDriverRole, isPlainMaster } from '../client/src/lib/roles';

const read = (p: string) => readFileSync(resolve(__dirname, '..', 'client/src', p), 'utf8');

const ROLES = ['parent', 'driver', 'admin', 'driver_admin', 'master_admin', null, undefined, 'bus_owner'] as const;

describe('Q491 roles.ts helpers', () => {
  it.each([
    ['parent', false], ['driver', false], ['admin', true], ['driver_admin', true],
    ['master_admin', false], [null, false], [undefined, false], ['bus_owner', false],
  ] as const)('isOfficeRole(%s) → %s', (role, want) => {
    expect(isOfficeRole(role)).toBe(want);
  });

  it.each([
    ['parent', false], ['driver', true], ['admin', false], ['driver_admin', true],
    ['master_admin', false], [null, false], [undefined, false], ['bus_owner', false],
  ] as const)('isStaffDriverRole(%s) → %s', (role, want) => {
    expect(isStaffDriverRole(role)).toBe(want);
  });

  it.each(ROLES.map((r) => [r] as const))('isPlainMaster: role %s, not acting as a school', (role) => {
    expect(isPlainMaster({ role })).toBe(role === 'master_admin');
    expect(isPlainMaster({ role, _masterAdminImpersonating: false })).toBe(role === 'master_admin');
    expect(isPlainMaster({ role, _masterAdminImpersonating: null })).toBe(role === 'master_admin');
  });

  it.each(ROLES.map((r) => [r] as const))('isPlainMaster: role %s, acting as a school → false', (role) => {
    expect(isPlainMaster({ role, _masterAdminImpersonating: true })).toBe(false);
  });

  it('isPlainMaster: no user → false', () => {
    expect(isPlainMaster(null)).toBe(false);
    expect(isPlainMaster(undefined)).toBe(false);
  });

  it('roles.ts is pure: no imports', () => {
    expect(read('lib/roles.ts')).not.toMatch(/^\s*import\s/m);
  });
});

describe('Q491 the changed files use the helpers', () => {
  it('App.tsx: the two office-role route checks', () => {
    const src = read('App.tsx');
    expect(src).toMatch(/import \{ isOfficeRole \} from "@\/lib\/roles";/);
    expect(src).toContain('{isOfficeRole(user?.role) && !isCompanyActive && <Route path="/" component={PendingCompanyGate} />}');
    expect(src).toContain("(isOfficeRole(user?.role) && isCompanyActive)");
    expect(src).not.toContain("user?.role === 'admin' || user?.role === 'driver_admin'");
  });

  it('lib/onboardingRoute.ts: isSchoolAdminRole uses isOfficeRole', () => {
    const src = read('lib/onboardingRoute.ts');
    expect(src).toMatch(/import \{ isOfficeRole \} from '\.\/roles';/);
    expect(src).toMatch(/function isSchoolAdminRole\([^)]*\): boolean \{\s*return isOfficeRole\(role\);\s*\}/);
  });

  it('lib/pushRoutes.ts: the push role rule and the back-button rule use isStaffDriverRole', () => {
    const src = read('lib/pushRoutes.ts');
    expect(src).toMatch(/import \{ isStaffDriverRole \} from "\.\/roles";/);
    expect(src).toContain('return user.role === "parent" || isStaffDriverRole(user.role);');
    expect(src).toContain('if (path === "/driver" && isStaffDriverRole(role)) return "minimize";');
    expect(src).not.toMatch(/role === "driver" \|\| (user\.)?role === "driver_admin"/);
  });

  it('pages/admin-dashboard.tsx: my-company query, Parents tab and the member badge', () => {
    const src = read('pages/admin-dashboard.tsx');
    expect(src).toMatch(/import \{ isOfficeRole, isPlainMaster \} from "@\/lib\/roles";/);
    const at = src.indexOf('queryKey: ["/api/my-company"],');
    expect(at).toBeGreaterThan(-1);
    expect(src.slice(at, at + 200)).toContain("enabled: !!user && (isOfficeRole(user?.role) || user?.role === 'master_admin'),");
    expect(src).toContain('{!isPlainMaster(user as any) && <TabsTrigger value="parents">Parents</TabsTrigger>}');
    expect(src).toContain("isOfficeRole(member.role) ? 'default' :");
    expect(src).not.toContain("member.role === 'admin' || member.role === 'driver_admin'");
  });
});
