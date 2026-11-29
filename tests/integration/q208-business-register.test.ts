// Q208: a repeated business signup that already went through says "You're
// already registered" (only with the right password, for that pending
// school's admin), the email is checked before the slug, a failed signup
// leaves no half-made school, and the register catch never logs the email.
//
// registerLimiter allows 5 requests per IP per hour and counts every request.
// This file makes exactly 5 register POSTs; the first signup is seeded
// through storage. Real HTTP + real Postgres.
// Each title names the clause whose removal turns it red; seeds are asserted first.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { inspect } from 'util';
import { eq, inArray } from 'drizzle-orm';
import bcrypt from 'bcryptjs';
import { companies, users, passwordCredentials } from '@shared/schema';
import { useIntegrationHarness } from './harness';
import { storage } from '../../server/storage';
import { pgError } from '../../server/dbErrors';

const h = useIntegrationHarness();
const PATH = '/api/business/register';
const EMAIL = 'q208-owner@sbt.test';
const PASSWORD = 'q208-Owner-Pass-1';
const SLUG = 'q208-pending-school';
const ROLLBACK_SLUG = 'q208-rollback-school';
const RACE_EMAIL = 'q208-race@sbt.test';
const RACE_SLUG = 'q208-race-school';
const slugs = [SLUG, ROLLBACK_SLUG, RACE_SLUG];

let seededCompanyId: string;
let seededUserId: string;
let companyASlug: string;

const companyBySlug = async (slug: string) => (await h.db.select().from(companies).where(eq(companies.slug, slug)))[0];
const body = (over: Record<string, unknown> = {}) => ({
  companyName: 'Q208 Pending School', companySlug: SLUG, email: EMAIL, password: PASSWORD,
  firstName: 'Q208', lastName: 'Owner', ...over,
});

beforeAll(async () => {
  const { company, user } = await storage.createCompanyWithAdmin({
    id: crypto.randomUUID(),
    name: 'Q208 Pending School',
    slug: SLUG,
    contactEmail: EMAIL,
    status: 'pending_approval',
    billingStatus: 'none',
    isActive: false,
  }, { email: EMAIL, firstName: 'Q208', lastName: 'Owner', role: 'admin' }, await bcrypt.hash(PASSWORD, 10));
  seededCompanyId = company.id;
  seededUserId = user.id;
  companyASlug = (await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA)))[0].slug;
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  // The file's own rows only (credentials cascade with the user).
  await h.db.delete(users).where(eq(users.id, seededUserId));
  await h.db.delete(companies).where(inArray(companies.slug, slugs));
});

describe('Q208 seed', () => {
  it('createCompanyWithAdmin made one pending company, its admin and the credentials', async () => {
    expect(await companyBySlug(SLUG)).toMatchObject({ id: seededCompanyId, status: 'pending_approval' });
    const [u] = await h.db.select().from(users).where(eq(users.id, seededUserId));
    expect(u).toMatchObject({ email: EMAIL, role: 'admin', companyId: seededCompanyId });
    const [c] = await h.db.select().from(passwordCredentials).where(eq(passwordCredentials.userId, seededUserId));
    expect(await bcrypt.compare(PASSWORD, c.passwordHash)).toBe(true);
    expect(companyASlug).toBeTruthy();
  });
});

describe('Q208 POST /api/business/register', () => {
  it('a repeat with the same email, slug and password → 409 ALREADY_REGISTERED (red if the slug is checked before the email, or the repeat answer is removed)', async () => {
    const res = await h.anon().post(PATH).send(body());
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ code: 'ALREADY_REGISTERED', message: "You're already registered. Sign in to choose your plan." });
  });

  it('the same email and slug with a WRONG password → 400 "Email already registered" (red if the password compare is dropped from the repeat answer)', async () => {
    const res = await h.anon().post(PATH).send(body({ password: 'q208-Wrong-Pass-9' }));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'Email already registered' });
  });

  it('a taken email + another school\'s taken slug, right password → the email answer, 400 "Email already registered" (red if the slug is checked before the email, or the repeat ignores the company match)', async () => {
    const res = await h.anon().post(PATH).send(body({ companySlug: companyASlug }));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'Email already registered' });
  });

  it('a users_email_unique race (23505) → 400 "Email already registered", and the register catch never logs the email (red if the raw error is logged)', async () => {
    const err = Object.assign(new Error(`insert into users failed for ${RACE_EMAIL}`), { code: '23505', constraint: 'users_email_unique' });
    vi.spyOn(storage, 'createCompanyWithAdmin').mockRejectedValueOnce(err);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await h.anon().post(PATH).send(body({ email: RACE_EMAIL, companySlug: RACE_SLUG }));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'Email already registered' });
    expect(errors).toHaveBeenCalledWith('Error registering business', { code: '23505', constraint: 'users_email_unique' });
    for (const call of errors.mock.calls) {
      for (const arg of call) expect(inspect(arg, { depth: 10 })).not.toContain(RACE_EMAIL);
    }
    expect(await companyBySlug(RACE_SLUG)).toBeUndefined();
  });

  it('a companies_slug_unique race (23505) → 400 "Company slug already in use" (red if the constraint mapping is removed)', async () => {
    vi.spyOn(storage, 'createCompanyWithAdmin').mockRejectedValueOnce(
      Object.assign(new Error('duplicate key'), { code: '23505', constraint: 'companies_slug_unique' }),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await h.anon().post(PATH).send(body({ email: RACE_EMAIL, companySlug: RACE_SLUG }));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'Company slug already in use' });
  });
});

describe('Q208 storage.createCompanyWithAdmin is one transaction', () => {
  it('an admin email that already exists → throws 23505, and NO company row with that slug is left (red if the company is inserted outside the transaction)', async () => {
    expect(await companyBySlug(ROLLBACK_SLUG)).toBeUndefined();
    let caught: unknown;
    try {
      await storage.createCompanyWithAdmin({
        id: crypto.randomUUID(),
        name: 'Q208 Rollback School',
        slug: ROLLBACK_SLUG,
        status: 'pending_approval',
        billingStatus: 'none',
        isActive: false,
      }, { email: EMAIL, role: 'admin' }, await bcrypt.hash('q208-Other-Pass-2', 4));
    } catch (e) {
      caught = e;
    }
    expect(pgError(caught)?.code).toBe('23505');
    expect(await companyBySlug(ROLLBACK_SLUG)).toBeUndefined();
  });
});
