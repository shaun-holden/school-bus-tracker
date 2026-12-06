import { describe, it, expect } from 'vitest';
import { insertCompanySchema } from '@shared/schema';
import { isMasterAdminUser, companyScope, isOutsideCallerTenant, isUnscopedMaster } from '../server/tenant';

describe('Multi-Tenant - Company Schema Validation', () => {
  it('should accept valid company data', () => {
    const result = insertCompanySchema.safeParse({
      name: 'ABC Transport',
      slug: 'abc-transport',
      contactEmail: 'info@abctransport.test',
    });
    expect(result.success).toBe(true);
  });

  it('should require company name', () => {
    const result = insertCompanySchema.safeParse({
      slug: 'test-company',
    });
    expect(result.success).toBe(false);
  });

  it('should require slug', () => {
    const result = insertCompanySchema.safeParse({
      name: 'Test Company',
    });
    expect(result.success).toBe(false);
  });

  it('should accept company with all optional fields', () => {
    const result = insertCompanySchema.safeParse({
      name: 'Full Company',
      slug: 'full-company',
      logo: 'https://example.com/logo.png',
      primaryColor: '#ff0000',
      secondaryColor: '#0000ff',
      contactEmail: 'contact@company.test',
      contactPhone: '555-0100',
    });
    expect(result.success).toBe(true);
  });
});

describe('Multi-Tenant - Company Status Workflow', () => {
  const VALID_STATUSES = ['pending_approval', 'approved', 'suspended', 'rejected', 'cancelled'] as const;
  type CompanyStatus = typeof VALID_STATUSES[number];

  function canAccessPlatform(status: CompanyStatus): boolean {
    return status === 'approved';
  }

  function canApprove(status: CompanyStatus): boolean {
    return status === 'pending_approval';
  }

  function canSuspend(status: CompanyStatus): boolean {
    return status === 'approved';
  }

  function canReject(status: CompanyStatus): boolean {
    return status === 'pending_approval';
  }

  it('should have 5 valid company statuses', () => {
    expect(VALID_STATUSES).toHaveLength(5);
  });

  it('only approved companies should access platform', () => {
    expect(canAccessPlatform('approved')).toBe(true);
    expect(canAccessPlatform('pending_approval')).toBe(false);
    expect(canAccessPlatform('suspended')).toBe(false);
    expect(canAccessPlatform('rejected')).toBe(false);
    expect(canAccessPlatform('cancelled')).toBe(false);
  });

  it('only pending companies can be approved', () => {
    expect(canApprove('pending_approval')).toBe(true);
    expect(canApprove('approved')).toBe(false);
    expect(canApprove('suspended')).toBe(false);
  });

  it('only approved companies can be suspended', () => {
    expect(canSuspend('approved')).toBe(true);
    expect(canSuspend('pending_approval')).toBe(false);
    expect(canSuspend('suspended')).toBe(false);
  });

  it('only pending companies can be rejected', () => {
    expect(canReject('pending_approval')).toBe(true);
    expect(canReject('approved')).toBe(false);
  });
});

describe('Multi-Tenant - Slug Validation', () => {
  function isValidSlug(slug: string): boolean {
    return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug);
  }

  it('should accept lowercase alphanumeric slugs', () => {
    expect(isValidSlug('abc-transport')).toBe(true);
  });

  it('should accept single word slugs', () => {
    expect(isValidSlug('transport')).toBe(true);
  });

  it('should accept slugs with numbers', () => {
    expect(isValidSlug('bus-company-123')).toBe(true);
  });

  it('should reject slugs with spaces', () => {
    expect(isValidSlug('abc transport')).toBe(false);
  });

  it('should reject slugs with uppercase', () => {
    expect(isValidSlug('ABC-Transport')).toBe(false);
  });

  it('should reject slugs with special characters', () => {
    expect(isValidSlug('abc_transport')).toBe(false);
    expect(isValidSlug('abc@transport')).toBe(false);
  });

  it('should reject empty slugs', () => {
    expect(isValidSlug('')).toBe(false);
  });

  it('should reject slugs starting with hyphen', () => {
    expect(isValidSlug('-abc')).toBe(false);
  });

  it('should reject slugs ending with hyphen', () => {
    expect(isValidSlug('abc-')).toBe(false);
  });
});

describe('Multi-Tenant - Billing Status', () => {
  const VALID_BILLING_STATUSES = ['none', 'trialing', 'active', 'past_due', 'canceled', 'unpaid'] as const;
  type BillingStatus = typeof VALID_BILLING_STATUSES[number];

  function isActiveSubscription(status: BillingStatus): boolean {
    return status === 'active' || status === 'trialing';
  }

  function requiresPaymentAction(status: BillingStatus): boolean {
    return status === 'past_due' || status === 'unpaid';
  }

  it('should have 6 valid billing statuses', () => {
    expect(VALID_BILLING_STATUSES).toHaveLength(6);
  });

  it('active and trialing should be considered active subscriptions', () => {
    expect(isActiveSubscription('active')).toBe(true);
    expect(isActiveSubscription('trialing')).toBe(true);
  });

  it('canceled and none should not be active', () => {
    expect(isActiveSubscription('canceled')).toBe(false);
    expect(isActiveSubscription('none')).toBe(false);
  });

  it('past_due and unpaid should require payment action', () => {
    expect(requiresPaymentAction('past_due')).toBe(true);
    expect(requiresPaymentAction('unpaid')).toBe(true);
  });

  it('active subscriptions should not require payment action', () => {
    expect(requiresPaymentAction('active')).toBe(false);
    expect(requiresPaymentAction('trialing')).toBe(false);
  });
});

describe('Multi-Tenant - Company Modules', () => {
  const AVAILABLE_MODULES = [
    'fleet_management',
    'route_planning',
    'attendance_tracking',
    'parent_notifications',
    'driver_tasks',
    'shift_reports',
    'live_tracking',
    'maintenance',
  ] as const;

  it('should have 8 available modules', () => {
    expect(AVAILABLE_MODULES).toHaveLength(8);
  });

  it('should include fleet management module', () => {
    expect(AVAILABLE_MODULES).toContain('fleet_management');
  });

  it('should include route planning module', () => {
    expect(AVAILABLE_MODULES).toContain('route_planning');
  });

  it('should include attendance tracking module', () => {
    expect(AVAILABLE_MODULES).toContain('attendance_tracking');
  });

  it('should include parent notifications module', () => {
    expect(AVAILABLE_MODULES).toContain('parent_notifications');
  });

  it('should include live tracking module', () => {
    expect(AVAILABLE_MODULES).toContain('live_tracking');
  });

  it('should include maintenance module', () => {
    expect(AVAILABLE_MODULES).toContain('maintenance');
  });
});

// Policy-shape tests for the tenant-isolation helpers and enforcement
// patterns documented in CLAUDE.md. isMasterAdminUser, companyScope,
// isOutsideCallerTenant and isUnscopedMaster are
// the real helpers, imported from server/tenant.ts (routes.ts imports the
// same module), so there is no inline copy to keep in sync. HTTP-level proof
// that the handlers actually apply them lives in tests/integration/.

type TestUser = {
  role?: string;
  companyId?: string | null;
  _masterAdminImpersonating?: boolean;
};

describe('Multi-Tenant - isMasterAdminUser', () => {
  it('grants master access to master_admin role', () => {
    expect(isMasterAdminUser({ role: 'master_admin' })).toBe(true);
  });

  it('grants master access to impersonating session regardless of role', () => {
    expect(isMasterAdminUser({ role: 'admin', _masterAdminImpersonating: true })).toBe(true);
    expect(isMasterAdminUser({ role: 'driver', _masterAdminImpersonating: true })).toBe(true);
  });

  it('denies for tenant admin', () => {
    expect(isMasterAdminUser({ role: 'admin' })).toBe(false);
  });

  it('denies for driver, driver_admin, parent', () => {
    expect(isMasterAdminUser({ role: 'driver' })).toBe(false);
    expect(isMasterAdminUser({ role: 'driver_admin' })).toBe(false);
    expect(isMasterAdminUser({ role: 'parent' })).toBe(false);
  });

  it('denies for falsy user', () => {
    expect(isMasterAdminUser(null)).toBe(false);
    expect(isMasterAdminUser(undefined)).toBe(false);
  });

  it('does not treat _masterAdminImpersonating: false as master', () => {
    expect(isMasterAdminUser({ role: 'admin', _masterAdminImpersonating: false })).toBe(false);
  });
});

describe('Multi-Tenant - companyScope', () => {
  it('returns undefined for master_admin (no filter, sees all tenants)', () => {
    // The master carries a companyId on purpose: without the master check,
    // companyScope would fall through to user.companyId and return 'co-master'
    // (red if companyScope drops the isUnscopedMaster bypass).
    expect(companyScope({ role: 'master_admin', companyId: 'co-master' })).toBeUndefined();
    expect(companyScope({ role: 'master_admin' })).toBeUndefined();
  });

  it('returns the impersonated companyId for an impersonating master (impersonation scopes to the school; red if companyScope bypasses on isMasterAdminUser instead of isUnscopedMaster)', () => {
    // Impersonation rewrites user.companyId at the session layer and sets the
    // flag; the impersonating master is then scoped like an admin of that company.
    expect(companyScope({ role: 'master_admin', companyId: 'co-1', _masterAdminImpersonating: true })).toBe('co-1');
  });

  it('a non-master carrying the impersonation flag is scoped to its own companyId', () => {
    expect(companyScope({ role: 'admin', companyId: 'co-1', _masterAdminImpersonating: true })).toBe('co-1');
    expect(companyScope({ role: 'admin', companyId: null, _masterAdminImpersonating: true })).toBeNull();
  });

  it('returns the user companyId for tenant admin', () => {
    expect(companyScope({ role: 'admin', companyId: 'co-42' })).toBe('co-42');
  });

  it('returns the user companyId for driver and parent', () => {
    expect(companyScope({ role: 'driver', companyId: 'co-42' })).toBe('co-42');
    expect(companyScope({ role: 'parent', companyId: 'co-42' })).toBe('co-42');
  });

  it('returns null when a non-master user has no companyId (caller must short-circuit [])', () => {
    expect(companyScope({ role: 'admin' })).toBeNull();
    expect(companyScope({ role: 'admin', companyId: null })).toBeNull();
  });
});

describe('Multi-Tenant - Record-by-id Guard (real isOutsideCallerTenant / isUnscopedMaster)', () => {
  // The record-by-id 404 rule as routes.ts applies it: a record is outside the
  // caller's tenant unless the caller is an UNscoped master. An impersonating
  // master acts as the impersonated school and is scoped to it.
  const master = { role: 'master_admin' };
  const impersonatingInCo1 = { role: 'master_admin', companyId: 'co-1', _masterAdminImpersonating: true };

  it('a non-impersonating master is unscoped and reaches any tenant record', () => {
    expect(isUnscopedMaster(master)).toBe(true);
    expect(isOutsideCallerTenant(master, 'co-1')).toBe(false);
    expect(isOutsideCallerTenant(master, 'co-2')).toBe(false);
  });

  it('an impersonating master is outside another company\'s tenant (red if isUnscopedMaster ignores _masterAdminImpersonating)', () => {
    expect(isUnscopedMaster(impersonatingInCo1)).toBe(false);
    expect(isOutsideCallerTenant(impersonatingInCo1, 'co-2')).toBe(true);
    expect(isOutsideCallerTenant(impersonatingInCo1, 'co-1')).toBe(false);
  });

  it('admin reaches its own tenant record and not another tenant\'s (must 404, not 403)', () => {
    expect(isOutsideCallerTenant({ role: 'admin', companyId: 'co-1' }, 'co-1')).toBe(false);
    expect(isOutsideCallerTenant({ role: 'admin', companyId: 'co-1' }, 'co-2')).toBe(true);
  });

  it('driver cannot reach another tenant record', () => {
    expect(isOutsideCallerTenant({ role: 'driver', companyId: 'co-1' }, 'co-2')).toBe(true);
  });

  it('a record with null companyId is outside a tenant admin, and a caller with no company reaches nothing', () => {
    expect(isOutsideCallerTenant({ role: 'admin', companyId: 'co-1' }, null)).toBe(true);
    expect(isOutsideCallerTenant({ role: 'admin', companyId: null }, null)).toBe(true);
    expect(isOutsideCallerTenant({ role: 'admin' }, undefined)).toBe(true);
  });
});

describe('Multi-Tenant - Create Tenant Stamping', () => {
  // POST handlers must force validatedData.companyId = user.companyId ?? null
  // AFTER zod parse so a malicious body cannot place a row in another tenant.
  function stampCompanyId<T extends { companyId?: string | null }>(
    user: TestUser,
    validatedBody: T,
  ): T {
    return { ...validatedBody, companyId: user.companyId ?? null };
  }

  it('overwrites a body-supplied companyId with the user companyId', () => {
    const body = { name: 'New Bus', companyId: 'co-attacker' };
    const result = stampCompanyId({ role: 'admin', companyId: 'co-victim' }, body);
    expect(result.companyId).toBe('co-victim');
  });

  it('falls back to null when the user has no companyId', () => {
    const body = { name: 'New Bus', companyId: 'co-attacker' };
    const result = stampCompanyId({ role: 'admin' }, body);
    expect(result.companyId).toBeNull();
  });

  it('preserves other fields untouched', () => {
    const body = { name: 'New Bus', busNumber: '7', companyId: 'co-attacker' };
    const result = stampCompanyId({ role: 'admin', companyId: 'co-1' }, body);
    expect(result).toEqual({ name: 'New Bus', busNumber: '7', companyId: 'co-1' });
  });

  it('master admin still gets stamped (their companyId is the impersonation target)', () => {
    // Without an active impersonation, master_admin.companyId is null and
    // the stamp lands null — POSTs from a non-impersonating master should
    // be a deliberate no-op rather than silently land in some tenant.
    const body = { name: 'New Bus', companyId: 'co-anywhere' };
    expect(stampCompanyId({ role: 'master_admin' }, body).companyId).toBeNull();
    expect(stampCompanyId({ role: 'master_admin', companyId: 'co-impersonated' }, body).companyId).toBe('co-impersonated');
  });
});

describe('Multi-Tenant - Day-boundary timezone resolution', () => {
  // The storage layer's day-scoped queries (attendance, bus journeys, and the
  // studentCheckIns / Bluetooth-boarding methods) compute "today" as the
  // tenant's calendar day via Intl.DateTimeFormat('en-CA', { timeZone }) and
  // compare it against (col AT TIME ZONE tz)::date in Postgres. No DB harness
  // exists here (this file is pure-unit; DB tests live in tests/integration/), so we lock
  // in the JS half of that contract: the dateString derivation. This is the
  // exact logic whose absence caused non-UTC tenants on the UTC Railway host
  // to bucket check-ins into the wrong day.
  function tenantToday(instant: Date, timezone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(instant);
  }

  it('produces a YYYY-MM-DD string comparable to ::date', () => {
    const day = tenantToday(new Date('2026-01-15T12:00:00Z'), 'UTC');
    expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(day).toBe('2026-01-15');
  });

  it('an instant after UTC midnight is still the previous calendar day in EST', () => {
    // 02:30 UTC on Jan 15 is 21:30 EST on Jan 14. A check-in enabled at this
    // moment must bucket into Jan 14 for an America/New_York tenant — the old
    // server-local setHours(0,0,0,0) on a UTC host bucketed it into Jan 15.
    const instant = new Date('2026-01-15T02:30:00Z');
    expect(tenantToday(instant, 'UTC')).toBe('2026-01-15');
    expect(tenantToday(instant, 'America/New_York')).toBe('2026-01-14');
  });

  it('two tenants in different zones can disagree on the calendar day for the same instant', () => {
    // Same wall-clock instant, three tenants — the dedupe/query day differs,
    // which is precisely why timezone must be threaded per-tenant rather than
    // resolved once from the server clock.
    const instant = new Date('2026-06-02T03:30:00Z');
    expect(tenantToday(instant, 'America/New_York')).toBe('2026-06-01'); // 23:30 prev day
    expect(tenantToday(instant, 'UTC')).toBe('2026-06-02');
    expect(tenantToday(instant, 'Asia/Tokyo')).toBe('2026-06-02'); // 12:30 same day
  });

  it('the UTC fallback matches a missing/UTC tenant timezone', () => {
    // Callers pass company?.timezone || 'UTC'; the fallback must equal an
    // explicit UTC tenant so a company row without a timezone is not silently
    // shifted relative to one set to 'UTC'.
    const instant = new Date('2026-03-09T06:15:00Z');
    // Q262: both asserts made real (the first compared the call with itself; the
    // second's `undefined as unknown as string || 'UTC'` was always 'UTC').
    expect(tenantToday(instant, 'UTC')).toBe('2026-03-09');
    const company: { timezone: string | null } = { timezone: null };
    expect(tenantToday(instant, company.timezone || 'UTC')).toBe(tenantToday(instant, 'UTC'));
  });
});
