// Q446: no reply carries a password hash, a reset or invitation token, a
// device token or session data, and no non-master reply carries a Stripe id.
// The seeded rows get recognisable fake secrets (and the real seed password
// hashes are read back), straight in the test database. Then every GET route
// (the list read from the server source, ids filled from the seed) is called
// as admin, driver, parent, Driver + Admin, master and an impersonating
// master, and the writes that return a user or a company are called too. Each
// whole JSON reply is walked: no secret value anywhere, no key with a secret
// column's name. Real HTTP + real Postgres.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { companies, deviceTokens, driverInvitations, invitations, passwordCredentials, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

const S = 'SECRET-Q446';
/** Column names (camel and snake case) that must never be a key in a reply. */
const SECRET_KEYS = ['passwordHash', 'password_hash', 'passwordResetToken', 'password_reset_token', 'passwordResetExpires', 'password_reset_expires', 'tokenHash', 'token_hash', 'token', 'sess'];
/** Shown to the master on purpose (MasterAdminPanel reads them); never to anyone else. */
const STRIPE_KEYS = ['stripeCustomerId', 'stripe_customer_id', 'stripeSubscriptionId', 'stripe_subscription_id', 'stripePriceId', 'stripe_price_id'];
const STRIPE_VALUES = [`${S}-cus`, `${S}-sub`, `${S}-price`];

let secretValues: string[] = [];
let resetBefore: Array<{ userId: string; passwordResetToken: string | null }> = [];
let stripeBefore: Array<{ id: string; stripeCustomerId: string | null; stripeSubscriptionId: string | null; stripePriceId: string | null }> = [];
const addedDeviceTokens: string[] = [];
const addedDriverInvites: string[] = [];
const addedInvites: string[] = [];

let adminA: Agent;
let driverA: Agent;
let parentA: Agent;
let driverAdminA: Agent;
let master: Agent;
let impersonator: Agent;

/** Every leak in a reply: a secret value anywhere, or a forbidden key. */
function leaks(body: unknown, forbiddenKeys: string[], values: string[]): string[] {
  const found: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (typeof v === 'string') {
      for (const s of values) if (v.includes(s)) found.push(`${path}: value`);
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${path}[${i}]`));
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (forbiddenKeys.includes(k)) found.push(`${path}.${k}: key`);
        walk(x, `${path}.${k}`);
      }
    }
  };
  walk(body, '$');
  return found;
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
function getRoutes(): string[] {
  const out = new Set<string>();
  for (const file of ['server/routes.ts', 'server/customAuth.ts']) {
    const src = readFileSync(resolve(__dirname, '..', '..', file), 'utf8');
    for (const m of src.matchAll(/app\.(get|post|put|patch|delete)\(\s*['"`](\/api\/[^'"`]*)['"`]/g)) {
      if ((m[1] as Method) === 'get') out.add(m[2]);
    }
  }
  return [...out];
}

/** Fill each :param with a seeded id that fits the path, so by-id reads return rows. */
function fill(path: string): string {
  return path.replace(/:([A-Za-z_]+)/g, (_m, name: string, offset: number) => {
    const before = path.slice(0, offset);
    if (/company/i.test(name) || /\/companies\/$/.test(before)) return h.ids.companyA;
    if (/student/i.test(name) || /\/students\/$/.test(before)) return h.ids.studentA;
    if (/route/i.test(name) || /\/routes\/$/.test(before)) return h.ids.routeA;
    if (/bus/i.test(name) || /\/buses\/$/.test(before)) return h.ids.busA;
    if (/school/i.test(name) || /\/schools\/$/.test(before)) return h.ids.schoolA;
    if (/parent/i.test(name) || /\/parents?\/$/.test(before)) return h.ids.parentA;
    if (/driver|user/i.test(name) || /\/(drivers|users)\/$/.test(before)) return h.ids.driverA;
    return '00000000-0000-4000-8000-000000000446';
  });
}

beforeAll(async () => {
  // 6 logins (MAX_LOGINS_PER_FILE is 8), before any credential row changes.
  adminA = await h.loginAs('adminA');
  driverA = await h.loginAs('driverA');
  parentA = await h.loginAs('parentA');
  driverAdminA = await h.loginAs('driverAdminA');
  master = await h.loginAs('master');
  impersonator = await h.loginAs('master');
  expect((await impersonator.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({})).status).toBe(200);

  // The real seed password hashes are secrets too; every user gets a fake reset token.
  const creds = await h.db.select().from(passwordCredentials);
  resetBefore = creds.map((c) => ({ userId: c.userId, passwordResetToken: c.passwordResetToken }));
  for (const [i, c] of creds.entries()) {
    await h.db.update(passwordCredentials).set({ passwordResetToken: `${S}-reset-${i}`, passwordResetExpires: new Date(Date.now() + 3_600_000) })
      .where(eq(passwordCredentials.userId, c.userId));
  }
  secretValues = [...creds.map((c) => c.passwordHash), `${S}-reset-`, `${S}-device-`, `${S}-invite-hash`, `${S}-employee-invite`];

  for (const [who, id] of [['admin', h.ids.adminA], ['driver', h.ids.driverA], ['parent', h.ids.parentA], ['dadmin', h.ids.driverAdminA]] as const) {
    const [row] = await h.db.insert(deviceTokens).values({ userId: id, token: `${S}-device-${who}`, platform: 'ios' }).returning({ id: deviceTokens.id });
    addedDeviceTokens.push(row.id);
  }
  const [di] = await h.db.insert(driverInvitations).values({
    companyId: h.ids.companyA, driverId: h.ids.driverA2, email: 'q446-invite@sbt.test', tokenHash: `${S}-invite-hash`, expiresAt: new Date(Date.now() + 86_400_000),
  }).returning({ id: driverInvitations.id });
  addedDriverInvites.push(di.id);
  const [inv] = await h.db.insert(invitations).values({
    companyId: h.ids.companyA, email: 'q446-employee@sbt.test', token: `${S}-employee-invite`, expiresAt: new Date(Date.now() + 86_400_000),
  }).returning({ id: invitations.id });
  addedInvites.push(inv.id);

  stripeBefore = await h.db.select({ id: companies.id, stripeCustomerId: companies.stripeCustomerId, stripeSubscriptionId: companies.stripeSubscriptionId, stripePriceId: companies.stripePriceId })
    .from(companies).where(inArray(companies.id, [h.ids.companyA, h.ids.companyB]));
  await h.db.update(companies).set({ stripeCustomerId: `${S}-cus`, stripeSubscriptionId: `${S}-sub`, stripePriceId: `${S}-price` })
    .where(inArray(companies.id, [h.ids.companyA, h.ids.companyB]));
});

afterAll(async () => {
  await impersonator.post('/api/master-admin/stop-impersonating').send({});
  for (const r of resetBefore) {
    await h.db.update(passwordCredentials).set({ passwordResetToken: r.passwordResetToken, passwordResetExpires: null }).where(eq(passwordCredentials.userId, r.userId));
  }
  if (addedDeviceTokens.length) await h.db.delete(deviceTokens).where(inArray(deviceTokens.id, addedDeviceTokens));
  if (addedDriverInvites.length) await h.db.delete(driverInvitations).where(inArray(driverInvitations.id, addedDriverInvites));
  if (addedInvites.length) await h.db.delete(invitations).where(inArray(invitations.id, addedInvites));
  for (const c of stripeBefore) {
    await h.db.update(companies).set({ stripeCustomerId: c.stripeCustomerId, stripeSubscriptionId: c.stripeSubscriptionId, stripePriceId: c.stripePriceId }).where(eq(companies.id, c.id));
  }
});

const nonMasterKeys = () => [...SECRET_KEYS, ...STRIPE_KEYS];
const nonMasterValues = () => [...secretValues, ...STRIPE_VALUES];

describe('Q446 setup', () => {
  it('the fake secrets are in place and the GET list is real (red if the setup or the route collector breaks)', async () => {
    const creds = await h.db.select().from(passwordCredentials).where(eq(passwordCredentials.userId, h.ids.adminA));
    expect(creds[0].passwordResetToken).toMatch(/^SECRET-Q446-reset-/);
    expect(creds[0].passwordHash.length).toBeGreaterThan(20);
    const [a] = await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA));
    expect(a.stripeCustomerId).toBe(`${S}-cus`);
    expect(getRoutes().length).toBeGreaterThanOrEqual(60);
  });
});

describe('Q446 every GET reply is free of secrets', () => {
  const callers = () => [
    ['adminA', adminA, nonMasterKeys(), nonMasterValues()],
    ['driverA', driverA, nonMasterKeys(), nonMasterValues()],
    ['parentA', parentA, nonMasterKeys(), nonMasterValues()],
    ['driverAdminA', driverAdminA, nonMasterKeys(), nonMasterValues()],
    ['master', master, SECRET_KEYS, secretValues],
    ['impersonator', impersonator, SECRET_KEYS, secretValues],
  ] as const;

  it('no GET route sends a hash, a token, session data or (to a non-master) a Stripe id, and each caller gets at least 20 OK replies (red if any read sends a whole credentials, invitation or device-token row, or a raw company row to a school user)', async () => {
    const found: string[] = [];
    for (const [who, agent, keys, values] of callers()) {
      let ok = 0;
      for (const p of getRoutes()) {
        const res = await agent.get(fill(p));
        if (res.status === 200) ok++;
        for (const l of leaks(res.body, [...keys], [...values])) found.push(`${who} GET ${p} ${l}`);
      }
      expect(ok, `${who}: OK replies`).toBeGreaterThanOrEqual(20);
    }
    expect(found, found.join('\n')).toEqual([]);
  }, 60_000); // Q537: walks every GET route for each caller; 20 s ran out twice on a busy Mac.

  it('the master does get the Stripe ids from the master companies list (by design), so the walk can see them (red if the walk misses nested values)', async () => {
    const res = await master.get('/api/master-admin/companies');
    expect(res.status).toBe(200);
    expect(leaks(res.body, STRIPE_KEYS, STRIPE_VALUES).length).toBeGreaterThan(0);
  });
});

describe('Q446 replies of writes that return a user or a company', () => {
  it('PATCH /api/my-company (adminA) → 200, company A without Stripe ids (red if the raw company row comes back instead of myCompanyReply)', async () => {
    const [a] = await h.db.select({ timezone: companies.timezone }).from(companies).where(eq(companies.id, h.ids.companyA));
    const res = await adminA.patch('/api/my-company').send({ timezone: a.timezone });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.id).toBe(h.ids.companyA);
    expect(leaks(res.body, nonMasterKeys(), nonMasterValues())).toEqual([]);
  });

  it('PATCH /api/users/:id/role (adminA on driverA2: driver_admin, then back to driver) → 200 both times, no secrets (red if the reply carries a credentials or token field)', async () => {
    for (const role of ['driver_admin', 'driver']) {
      const res = await adminA.patch(`/api/users/${h.ids.driverA2}/role`).send({ role });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(leaks(res.body, nonMasterKeys(), nonMasterValues())).toEqual([]);
    }
  });

  it('PATCH /api/drivers/:id (adminA on driverA) → 200, no secrets (red if the reply carries a credentials or token field)', async () => {
    const [d] = await h.db.select({ phone: users.phone }).from(users).where(eq(users.id, h.ids.driverA));
    try {
      const res = await adminA.patch(`/api/drivers/${h.ids.driverA}`).send({ phone: '555-555-0146' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.id).toBe(h.ids.driverA);
      expect(leaks(res.body, nonMasterKeys(), nonMasterValues())).toEqual([]);
    } finally {
      await h.db.update(users).set({ phone: d.phone }).where(eq(users.id, h.ids.driverA));
    }
  });

  it('POST /api/drivers/:id/reactivate (adminA on the archived driver) → 200, no secrets (red if the reply carries a credentials or token field)', async () => {
    const [d] = await h.db.select({ isActive: users.isActive }).from(users).where(eq(users.id, h.ids.driverA_archived));
    expect(d.isActive).toBe(false);
    try {
      const res = await adminA.post(`/api/drivers/${h.ids.driverA_archived}/reactivate`).send({});
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(leaks(res.body, nonMasterKeys(), nonMasterValues())).toEqual([]);
    } finally {
      await h.db.update(users).set({ isActive: false }).where(eq(users.id, h.ids.driverA_archived));
    }
  });

  it('PUT /api/driver/profile (driverA, own profile) → 200, no secrets (red if the reply carries a credentials or token field)', async () => {
    const [d] = await h.db.select({ phone: users.phone }).from(users).where(eq(users.id, h.ids.driverA));
    try {
      const res = await driverA.put('/api/driver/profile').send({ phone: '555-555-0147' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(leaks(res.body, nonMasterKeys(), nonMasterValues())).toEqual([]);
    } finally {
      await h.db.update(users).set({ phone: d.phone }).where(eq(users.id, h.ids.driverA));
    }
  });
});
