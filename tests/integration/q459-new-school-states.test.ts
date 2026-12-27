// Q459: a new school's admin before approval reaches the plans page and
// nothing else. The gate is isCompanyGateAllowed (server/authGate.ts), run
// for every request right after passport.session() (customAuth.ts): a signed-in
// user of a company that is not approved + active gets 403 COMPANY_NOT_ACTIVE
// except on the allow list. hf3-wiring.test.ts checks one blocked route
// (GET /api/schools) and one allowed one (GET /api/business/status); this file
// walks every route in server/routes.ts instead.
//  1. A new school signs up through POST /api/business/register (the real path;
//     mail is mocked in setup.ts, Stripe is mocked below so no call can leave).
//  2. Pending: every route in routes.ts (read from the file as text) is either
//     on the allow list (kept IN this test, so a new entry turns it red) and
//     passes the gate, or answers 403 COMPANY_NOT_ACTIVE.
//  3. A pending admin can't invite staff, make link codes or message anyone:
//     403, and no row is made (read back).
//  4. The master approves it: the same admin in the same session now reaches
//     the office routes and sees only its own, empty lists.
//  5. The master suspends it: refused again. A second new school, rejected:
//     refused.
// Real HTTP + real Postgres. Logins: 3 (cap 8). Register calls: 2 (limit 5).
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { eq } from 'drizzle-orm';
import { companies, directMessages, linkCodes, users } from '@shared/schema';
import { COMPANY_GATE_EXACT_ALLOW, COMPANY_GATE_PREFIX_ALLOW } from '../../server/authGate';
import { useIntegrationHarness, type Agent } from './harness';

// No Stripe call can leave: every client getter fails (the allow-listed billing
// routes then answer their own error, which is past the gate).
vi.mock('../../server/stripeClient', () => ({
  getUncachableStripeClient: vi.fn(async () => { throw new Error('Q459: no Stripe in this test'); }),
  getStripePublishableKey: vi.fn(async () => 'pk_test_fake_q459'),
  getStripeSecretKey: vi.fn(async () => { throw new Error('Q459: no Stripe in this test'); }),
}));

const h = useIntegrationHarness();

/** The allow list, kept here on purpose: a new entry in authGate.ts turns this file red until it is added. */
const ALLOW_PREFIX = ['/api/auth/'];
const ALLOW_EXACT = [
  '/api/business/status',
  '/api/business/create-checkout-session',
  '/api/subscription-plans',
  '/api/stripe/publishable-key',
];
const GATE = { status: 403, code: 'COMPANY_NOT_ACTIVE' };
const NO_ID = '00000000-0000-4000-8000-000000000459';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
const ROUTES: { method: Method; path: string }[] = (() => {
  const src = readFileSync(join(__dirname, '../../server/routes.ts'), 'utf8');
  const seen = new Set<string>();
  const out: { method: Method; path: string }[] = [];
  for (const m of src.matchAll(/app\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)) {
    const k = `${m[1]} ${m[2]}`;
    if (!seen.has(k)) { seen.add(k); out.push({ method: m[1] as Method, path: m[2] }); }
  }
  return out;
})();
const isAllowed = (path: string) => ALLOW_PREFIX.some((p) => path.startsWith(p)) || ALLOW_EXACT.includes(path);
const concrete = (path: string) => path.replace(/:[A-Za-z]+/g, NO_ID);

const SCHOOL = { companyName: 'Q459 New School', companySlug: 'q459-new-school', email: 'q459-owner@sbt.test', password: 'q459-Owner-Pass-1', firstName: 'Qnine', lastName: 'Owner' };
const SCHOOL2 = { companyName: 'Q459 Second School', companySlug: 'q459-second-school', email: 'q459-owner2@sbt.test', password: 'q459-Owner-Pass-2', firstName: 'Qnine', lastName: 'Second' };

let owner: Agent;
let owner2: Agent;
let master: Agent;
let companyId = '';
let company2Id = '';
const pending = new Map<string, { status: number; code: unknown; text: string }>();

const isGate = (r: { status: number; body: unknown }) =>
  r.status === GATE.status && (r.body as { code?: string })?.code === GATE.code;

/** Sign up on a fresh agent; sign in on it if the sign-up did not open a session. */
async function signUp(body: typeof SCHOOL): Promise<{ agent: Agent; companyId: string }> {
  const agent = h.anon();
  const res = await agent.post('/api/business/register').send(body);
  expect(res.status, res.text.slice(0, 160)).toBe(201);
  const id = res.body.company.id as string;
  const probe = await agent.get('/api/business/status');
  if (probe.status === 401) {
    const login = await h.loginAttempt(body.email, body.password, agent);
    expect(login.status, login.text.slice(0, 160)).toBe(200);
  }
  return { agent, companyId: id };
}

beforeAll(async () => {
  master = await h.loginAs('master');
  ({ agent: owner, companyId } = await signUp(SCHOOL));
  const [co] = await h.db.select().from(companies).where(eq(companies.id, companyId));
  expect(co.status, 'a new school starts pending').not.toBe('approved');
  for (const r of ROUTES) {
    const res = await owner[r.method](concrete(r.path)).send(r.method === 'get' ? undefined : {});
    pending.set(`${r.method.toUpperCase()} ${r.path}`, { status: res.status, code: (res.body as { code?: string })?.code, text: res.text });
  }
}, 240_000);

describe('Q459 the allow list', () => {
  it("the test's allow list is exactly authGate's (red when an entry is added to or dropped from the gate)", () => {
    expect([...COMPANY_GATE_PREFIX_ALLOW].sort()).toEqual([...ALLOW_PREFIX].sort());
    expect([...COMPANY_GATE_EXACT_ALLOW].sort()).toEqual([...ALLOW_EXACT].sort());
  });

  it('routes.ts was read: every route is under /api and the list is not empty', () => {
    expect(ROUTES.length).toBeGreaterThan(100);
    for (const r of ROUTES) expect(r.path.startsWith('/api/'), r.path).toBe(true);
  });
});

describe('Q459 pending school: every route in routes.ts', () => {
  it.each(ROUTES.map((r) => [`${r.method.toUpperCase()} ${r.path}`, r] as const))('%s', (name, r) => {
    const got = pending.get(name)!;
    if (isAllowed(r.path)) {
      expect({ status: got.status, code: got.code }, `${name}: on the allow list, past the gate (${got.text.slice(0, 120)})`)
        .not.toEqual({ status: GATE.status, code: GATE.code });
    } else {
      expect({ status: got.status, code: got.code }, `${name}: refused by the gate (red if the gate is taken off this path)`)
        .toEqual({ status: GATE.status, code: GATE.code });
    }
  });

  it('positive control: the allow-listed GET /api/business/status answers 200 for the pending admin', async () => {
    const res = await owner.get('/api/business/status');
    expect(res.status).toBe(200);
  });
});

describe('Q459 a pending admin makes nothing', () => {
  it('invite staff, make a link code, send a message: 403 COMPANY_NOT_ACTIVE each, no user, code or message row (red if the gate lets the write through)', async () => {
    const usersBefore = (await h.db.select({ id: users.id }).from(users)).length;
    const codesBefore = (await h.db.select({ id: linkCodes.id }).from(linkCodes)).length;
    const msgsBefore = (await h.db.select({ id: directMessages.id }).from(directMessages)).length;
    const invite = await owner.post('/api/employees/invite').send({ firstName: 'Qnine', lastName: 'Staff', email: 'q459-staff@sbt.test', role: 'driver' });
    const code = await owner.post('/api/link-codes').send({ studentId: h.ids.studentA });
    const msg = await owner.post('/api/messages').send({ recipientId: h.ids.parentA, content: 'Q459 hello' });
    for (const r of [invite, code, msg]) expect(isGate(r), r.text.slice(0, 120)).toBe(true);
    expect((await h.db.select({ id: users.id }).from(users)).length).toBe(usersBefore);
    expect(await h.db.select().from(users).where(eq(users.email, 'q459-staff@sbt.test'))).toEqual([]);
    expect((await h.db.select({ id: linkCodes.id }).from(linkCodes)).length).toBe(codesBefore);
    expect((await h.db.select({ id: directMessages.id }).from(directMessages)).length).toBe(msgsBefore);
  });
});

describe('Q459 approved, then suspended; a second school rejected', () => {
  it('after the master approves it, the same admin in the same session reaches the office routes and sees only empty lists (red if the gate ignores the approval)', async () => {
    const ok = await master.post(`/api/master-admin/companies/${companyId}/approve`).send({});
    expect(ok.status, ok.text.slice(0, 120)).toBe(200);
    for (const path of ['/api/schools', '/api/routes', '/api/buses', '/api/students', '/api/drivers']) {
      const res = await owner.get(path);
      expect(res.status, `${path} (${res.text.slice(0, 120)})`).toBe(200);
      expect(res.body, `${path}: only its own, empty list`).toEqual([]);
    }
  });

  it('after the master suspends it, the same session is refused again (red if the suspended state passes the gate or the session check)', async () => {
    const ok = await master.post(`/api/master-admin/companies/${companyId}/suspend`).send({ reason: 'Q459 test' });
    expect(ok.status, ok.text.slice(0, 120)).toBe(200);
    const res = await owner.get('/api/schools');
    // The session check ends a suspended school's session (sessionDecision 'reject'), before the gate.
    expect(res.status, `suspended: ${res.text.slice(0, 120)}`).toBe(401);
  });

  it('a second new school that the master rejects is refused (red if a rejected school passes the gate or the session check)', async () => {
    ({ agent: owner2, companyId: company2Id } = await signUp(SCHOOL2));
    const pend = await owner2.get('/api/schools');
    expect(isGate(pend), `pending first: ${pend.text.slice(0, 120)}`).toBe(true);
    const ok = await master.post(`/api/master-admin/companies/${company2Id}/reject`).send({ reason: 'Q459 test' });
    expect(ok.status, ok.text.slice(0, 120)).toBe(200);
    const res = await owner2.get('/api/schools');
    // The session check ends a rejected school's session (sessionDecision 'reject'), before the gate.
    expect(res.status, `rejected: ${res.text.slice(0, 120)}`).toBe(401);
  });
});
