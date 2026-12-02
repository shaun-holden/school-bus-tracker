// Q83 (SB-5, SB-6): PATCH /api/schools/:id parses its body (companyId, id,
// createdAt can't be written; unknown keys are dropped, an empty result is a
// 400), and GET /api/drivers/:id/invitation-status checks the target is in the
// caller's tenant. Real HTTP + real Postgres; the foreign rows are seeded so
// each guard is reachable (X-1/X-2).
import { describe, it, expect, beforeAll } from 'vitest';
import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import { schools, driverInvitations } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser } from './seed';

const h = useIntegrationHarness();

let adminA: Agent;
let master: Agent;

beforeAll(async () => {
  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  master = await h.loginAs('master');
});

async function schoolRow(id: string) {
  const [row] = await h.db.select().from(schools).where(eq(schools.id, id));
  return row;
}

async function newSchoolA(tag: string) {
  const [row] = await h.db
    .insert(schools)
    .values({ companyId: h.ids.companyA, name: `Q83-${tag}`, address: `Q83-${tag} Rd` })
    .returning();
  expect(row.companyId).toBe(h.ids.companyA);
  return row;
}

describe('Q83 PATCH /api/schools/:id parses the body', () => {
  it('insertSchoolSchema.omit({ companyId: true }): a companyId in the body never moves the school to another company', async () => {
    const before = await newSchoolA('Move');
    expect(h.ids.companyB).not.toBe(h.ids.companyA);
    const res = await adminA.patch(`/api/schools/${before.id}`).send({ companyId: h.ids.companyB, name: 'Q83-New' });
    expect(res.status).toBe(200);
    const after = await schoolRow(before.id);
    expect(after.name).toBe('Q83-New');
    expect(after.companyId).toBe(h.ids.companyA);
  });

  it('insertSchoolSchema omits id and createdAt: they are never overwritten', async () => {
    const before = await newSchoolA('Ids');
    const otherId = crypto.randomUUID();
    const res = await adminA
      .patch(`/api/schools/${before.id}`)
      .send({ id: otherId, createdAt: '2000-01-01', name: 'Q83-Ids-New' });
    expect(res.status).toBe(200);
    const after = await schoolRow(before.id);
    expect(after).toBeDefined();
    expect(after.name).toBe('Q83-Ids-New');
    expect(after.createdAt?.getTime()).toBe(before.createdAt?.getTime());
    expect(await schoolRow(otherId)).toBeUndefined();
  });

  it('nothing left to set after parsing (an unknown key only) → 400, never 500; the row unchanged', async () => {
    const before = await newSchoolA('Unknown');
    const res = await adminA.patch(`/api/schools/${before.id}`).send({ foo: 1 });
    expect(res.status).toBe(400);
    expect(await schoolRow(before.id)).toEqual(before);
  });

  it('ZodError → 400: a wrong-typed field is refused; the row unchanged', async () => {
    const before = await newSchoolA('BadType');
    const res = await adminA.patch(`/api/schools/${before.id}`).send({ name: 123 });
    expect(res.status).toBe(400);
    expect(await schoolRow(before.id)).toEqual(before);
  });
});

describe('Q83 GET /api/drivers/:id/invitation-status tenant check', () => {
  const notFound = { message: 'Driver not found' };

  it('isOutsideCallerTenant(user, target.companyId): admin of A on a school-B driver → 404', async () => {
    const res = await adminA.get(`/api/drivers/${h.ids.driverB}/invitation-status`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual(notFound);
  });

  it('!target: admin of A on a random uuid → 404, the same body', async () => {
    const res = await adminA.get(`/api/drivers/${crypto.randomUUID()}/invitation-status`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual(notFound);
  });

  it('!target.companyId: admin of A on a no-company user → 404, the same body', async () => {
    const res = await adminA.get(`/api/drivers/${h.ids.adminNull}/invitation-status`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual(notFound);
  });

  it("admin of A on A's own invited driver → 200 with exactly the three fields", async () => {
    const driverId = await insertUser(
      { email: 'q83-invited-driver@sbt.test', firstName: 'Q83-Invited', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA },
      { password: false },
    );
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await h.db.insert(driverInvitations).values({
      companyId: h.ids.companyA, driverId, email: 'q83-invited-driver@sbt.test',
      tokenHash: crypto.randomBytes(32).toString('hex'), status: 'pending', expiresAt,
    });
    const res = await adminA.get(`/api/drivers/${driverId}/invitation-status`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      hasSetupPassword: false,
      hasPendingInvitation: true,
      invitationExpiresAt: expiresAt.toISOString(),
    });
  });

  it('an unscoped master on a school-B driver → 200', async () => {
    const res = await master.get(`/api/drivers/${h.ids.driverB}/invitation-status`);
    expect(res.status).toBe(200);
    expect(typeof res.body.hasSetupPassword).toBe('boolean');
  });
});
