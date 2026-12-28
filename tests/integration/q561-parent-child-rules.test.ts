// Q561: parent and child rules that no test guarded. Each rule below was taken
// out for a moment (Q561 report, mutation table) and every test file naming
// its handler stayed green; each case here turns red with it. Every case title
// names that rule. The other school's row is seeded and first shown to be
// there; a control shows the good request works. Real HTTP + real Postgres.
// Logins: 3 (adminA, parentA, adminB; cap 8). The file's rows go with the per-file reset.
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies, linkCodes, routeSkips } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let adminA: Agent;
let parentA: Agent;

const dayIn = (tz: string, at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(at);
const dayBefore = (d: string) => {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
};

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
  parentA = await h.loginAs('parentA');
});

describe('Q561 revoking an older link code that has no school of its own', () => {
  let legacyCode = '';

  it('pre-check: an active code for company A\'s student with a NULL companyId is there', async () => {
    const [row] = await h.db.insert(linkCodes).values({
      companyId: null, code: 'TNT-Q561LEGA', studentId: h.ids.studentA, createdById: h.ids.adminA,
      status: 'active', expiresAt: new Date('2099-01-01T00:00:00Z'),
    }).returning({ id: linkCodes.id, companyId: linkCodes.companyId });
    legacyCode = row.id;
    expect(row.companyId).toBeNull();
  });

  it('company B\'s admin can\'t revoke it: 404, still active', async () => {
    const adminB = await h.loginAs('adminB');
    expect((await adminB.delete(`/api/link-codes/${legacyCode}`)).status).toBe(404);
    const [row] = await h.db.select().from(linkCodes).where(eq(linkCodes.id, legacyCode));
    expect(row.status).toBe('active');
  });

  it('company A\'s admin can revoke it (red if the code\'s school no longer comes from its student first)', async () => {
    const res = await adminA.delete(`/api/link-codes/${legacyCode}`);
    expect(res.status, res.text.slice(0, 160)).toBe(200);
    const [row] = await h.db.select().from(linkCodes).where(eq(linkCodes.id, legacyCode));
    expect(row.status).toBe('revoked');
  });
});

describe('Q561 a parent\'s no-bus days end on the school\'s own day, not the UTC day', () => {
  // A zone whose day differs from UTC right now: ahead (UTC+14) from 10:00 UTC,
  // behind (UTC-11) before 11:00 UTC.
  const tz = new Date().getUTCHours() >= 10 ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago';
  let todaySkip = '';
  let yesterdaySkip = '';
  let oldTz: string | null = null;

  it('pre-check: company A is set to a zone whose day is not the UTC day; two skips on routeA (local today, local yesterday)', async () => {
    const localToday = dayIn(tz);
    expect(localToday).not.toBe(dayIn('UTC'));
    const [c] = await h.db.select({ timezone: companies.timezone }).from(companies).where(eq(companies.id, h.ids.companyA));
    oldTz = c.timezone;
    await h.db.update(companies).set({ timezone: tz }).where(eq(companies.id, h.ids.companyA));
    const rows = await h.db.insert(routeSkips).values([
      { companyId: h.ids.companyA, routeId: h.ids.routeA, startDate: localToday, endDate: localToday, reason: 'Q561 today', createdById: h.ids.adminA },
      { companyId: h.ids.companyA, routeId: h.ids.routeA, startDate: dayBefore(localToday), endDate: dayBefore(localToday), reason: 'Q561 yesterday', createdById: h.ids.adminA },
    ]).returning({ id: routeSkips.id });
    [todaySkip, yesterdaySkip] = rows.map((r) => r.id);
  });

  it('parentA sees the skip ending today and not the one that ended yesterday (red if today is taken as the UTC day)', async () => {
    try {
      const res = await parentA.get('/api/parent/route-skips');
      expect(res.status).toBe(200);
      const ids = (res.body as Array<{ id: string; activeToday: boolean }>).map((r) => r.id);
      expect(ids).toContain(todaySkip);
      expect(ids).not.toContain(yesterdaySkip);
    } finally {
      await h.db.update(companies).set({ timezone: oldTz }).where(eq(companies.id, h.ids.companyA));
    }
  });
});

describe('Q561 gaps found (not fixed here; see the Q561 report)', () => {
  it.todo('a no-school parent can redeem a suspended school\'s link code and is linked to the child, because POST /api/link-child never checks the school\'s status (routes.ts, link-child handler, before the portal gate)');
  it.todo('a parent who reports the same absence twice for the same child and day gets two absence rows, because POST /api/students/:studentId/absence has no repeat-tap check (routes.ts absence handler, storage.createParentAbsence)');
});
