// Q296: with STAGING_INVITE_LINKS=true, the routes that make a password-setup
// link also return it as `setupLink` (staging email is off); with the flag off
// the reply has no setupLink key; a request whose Host is the live domain
// never gets one. Real HTTP + real Postgres (email is mocked in setup.ts).
// Each title names the clause whose removal turns it red; seeds asserted (X-1).
import crypto from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { companies, driverInvitations, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const INVITE = '/api/employees/invite';
const TOKEN_IN_LINK = /\/driver\/password-setup\?token=([0-9a-f]{64})$/;

let adminA: Agent;
let adminB: Agent;
let driverA: Agent;
let seq = 0;
const nextEmail = () => `q296-invite-${++seq}@sbt.test`;
const invitee = (role: 'driver' | 'admin' = 'driver') => ({ firstName: 'Q296', lastName: `Invitee${seq + 1}`, email: nextEmail(), role });
const userByEmail = async (email: string) => (await h.db.select().from(users).where(eq(users.email, email)))[0];
const invitationsFor = (id: string) => h.db.select().from(driverInvitations).where(eq(driverInvitations.driverId, id));

beforeAll(async () => {
  // Room for the new staff (the seeded Professional cap is 5).
  await h.db.update(companies).set({ staffUserLimit: null }).where(inArray(companies.id, [h.ids.companyA, h.ids.companyB]));
  // 3 logins here + 1 sign-in by the invited employee (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  adminB = await h.loginAs('adminB');
  driverA = await h.loginAs('driverA');
});

afterAll(async () => {
  await h.db.update(companies).set({ staffUserLimit: 5 }).where(inArray(companies.id, [h.ids.companyA, h.ids.companyB]));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Q296 flag off: replies are as today', () => {
  it('invite as admin A → 200, the user is created, and the reply has NO setupLink key (red if setupLink is always added)', async () => {
    vi.stubEnv('STAGING_INVITE_LINKS', '');
    const body = invitee();
    const res = await adminA.post(INVITE).send(body);
    expect(res.status, res.text).toBe(200);
    expect(res.body).not.toHaveProperty('setupLink');
    expect(res.text).not.toContain('password-setup');
    const row = await userByEmail(body.email);
    expect(row?.companyId).toBe(h.ids.companyA);
    expect(await invitationsFor(row.id)).toHaveLength(1);
  });

  it('a value other than exactly "true" (e.g. "1") also gives no setupLink', async () => {
    vi.stubEnv('STAGING_INVITE_LINKS', '1');
    const res = await adminA.post(INVITE).send(invitee());
    expect(res.status, res.text).toBe(200);
    expect(res.body).not.toHaveProperty('setupLink');
  });
});

describe('Q296 flag on: the reply carries the setup link', () => {
  it('invite → setupLink whose token hashes to the stored invitation; the link sets the password and the employee can sign in', async () => {
    vi.stubEnv('STAGING_INVITE_LINKS', 'true');
    const body = invitee();
    const res = await adminA.post(INVITE).send(body);
    expect(res.status, res.text).toBe(200);
    expect(typeof res.body.setupLink).toBe('string');
    const m = TOKEN_IN_LINK.exec(res.body.setupLink);
    expect(m, res.body.setupLink).not.toBeNull();
    const token = m![1];

    const row = await userByEmail(body.email);
    const inv = await invitationsFor(row.id);
    expect(inv).toHaveLength(1);
    expect(inv[0].tokenHash).toBe(crypto.createHash('sha256').update(token).digest('hex'));

    const PASSWORD = 'q296-Setup-Pass-1';
    const done = await h.anon().post('/api/driver-invitation/complete').send({ token, password: PASSWORD });
    expect(done.status, done.text).toBe(200);
    const login = await h.loginAttempt(body.email, PASSWORD);
    expect(login.status, login.text).toBe(200);
  });

  it('flag on but Host is the live domain (www.schoolbustracker.org) → no setupLink (red if the live-host guard is dropped)', async () => {
    vi.stubEnv('STAGING_INVITE_LINKS', 'true');
    const res = await adminA.post(INVITE).set('Host', 'www.schoolbustracker.org').send(invitee());
    expect(res.status, res.text).toBe(200);
    expect(res.body).not.toHaveProperty('setupLink');
  });

  it('flag on but Host is schoolbustracker.org → no setupLink', async () => {
    vi.stubEnv('STAGING_INVITE_LINKS', 'true');
    const res = await adminA.post(INVITE).set('Host', 'schoolbustracker.org').send(invitee());
    expect(res.status, res.text).toBe(200);
    expect(res.body).not.toHaveProperty('setupLink');
  });

  it('POST /api/drivers (auto-invite) and POST /api/drivers/:id/send-invitation also return setupLink when on, and none when off', async () => {
    vi.stubEnv('STAGING_INVITE_LINKS', 'true');
    const email = nextEmail();
    const created = await adminA.post('/api/drivers').send({ firstName: 'Q296', lastName: 'Driver', email });
    expect(created.status, created.text).toBe(200);
    expect(created.body.setupLink).toMatch(TOKEN_IN_LINK);
    const again = await adminA.post(`/api/drivers/${created.body.id}/send-invitation`).send({});
    expect(again.status, again.text).toBe(200);
    expect(again.body.message).toBe('Invitation sent successfully');
    expect(again.body.setupLink).toMatch(TOKEN_IN_LINK);
    expect(again.body.setupLink).not.toBe(created.body.setupLink);

    vi.stubEnv('STAGING_INVITE_LINKS', '');
    const off = await adminA.post(`/api/drivers/${created.body.id}/send-invitation`).send({});
    expect(off.status, off.text).toBe(200);
    expect(off.body).toEqual({ message: 'Invitation sent successfully' });
  });
});

describe('Q296 refusals carry no link (flag on)', () => {
  it('company B\'s admin cannot invite into company A: a body companyId is ignored and the employee lands in B (red if `companyId: requestingUser.companyId` in the createEmployee call is replaced by the body\'s companyId)', async () => {
    vi.stubEnv('STAGING_INVITE_LINKS', 'true');
    const body = { ...invitee(), companyId: h.ids.companyA };
    const res = await adminB.post(INVITE).send(body);
    expect(res.status, res.text).toBe(200);
    const row = await userByEmail(body.email);
    expect(row.companyId).toBe(h.ids.companyB);
    expect(row.companyId).not.toBe(h.ids.companyA);
  });

  it('a driver (not an admin) → 403, no setupLink, no user created', async () => {
    vi.stubEnv('STAGING_INVITE_LINKS', 'true');
    const body = invitee();
    const res = await driverA.post(INVITE).send(body);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: 'Unauthorized - admin required' });
    expect(res.text).not.toContain('password-setup');
    expect(await userByEmail(body.email)).toBeUndefined();
  });

  it('send-invitation for another company\'s driver → 404, no setupLink', async () => {
    vi.stubEnv('STAGING_INVITE_LINKS', 'true');
    const res = await adminA.post(`/api/drivers/${h.ids.driverB2}/send-invitation`).send({});
    expect(res.status).toBe(404);
    expect(res.text).not.toContain('password-setup');
  });
});
