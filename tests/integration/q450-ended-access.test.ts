// Q450: when access ends, a session opened BEFORE the change stops working on
// its next call. Each case opens the session, shows it gets through (a 200
// read), makes the change, then tries one read and one write and reads back
// that the write did nothing. hf3-wiring.test.ts already covers a suspended
// school (H4 adminA2) and an archived parent (H4 parentB); not repeated here.
// Real HTTP + real Postgres. Each title names what turns it red.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { attendance, companies, schools, users } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let adminA: Agent;
let companyCBefore: Pick<typeof companies.$inferSelect, 'status' | 'isActive'> | null = null;
const userRow = async (id: string) => (await h.db.select().from(users).where(eq(users.id, id)))[0];
const schoolsNamed = (name: string) => h.db.select().from(schools).where(eq(schools.name, name));

beforeAll(async () => {
  // Logins: adminA here, then driverA (twice), parentA, driverAdminA, adminB,
  // adminC and driverB in the cases: 8 (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
});

afterAll(async () => {
  await h.db.update(users).set({ companyId: h.ids.companyB }).where(eq(users.id, h.ids.adminB));
  if (companyCBefore) await h.db.update(companies).set(companyCBefore).where(eq(companies.id, h.ids.companyC));
  await h.db.delete(schools).where(and(eq(schools.name, 'Q450-NoSchool'), isNull(schools.companyId)));
});

describe('Q450 a driver archived by the admin, then reactivated', () => {
  let driverA: Agent;

  it('the old session gets 401 on a read and on PATCH /api/driver/duty-status, isOnDuty unchanged (red if archiving stops ending the session)', async () => {
    driverA = await h.loginAs('driverA');
    expect((await driverA.get('/api/driver-tasks')).status).toBe(200);
    const before = (await userRow(h.ids.driverA)).isOnDuty;

    expect((await adminA.post(`/api/drivers/${h.ids.driverA}/deactivate`).send({})).status).toBe(200);
    expect((await userRow(h.ids.driverA)).isActive).toBe(false);

    expect((await driverA.get('/api/driver-tasks')).status).toBe(401);
    expect((await driverA.patch('/api/driver/duty-status').send({ isOnDuty: !before })).status).toBe(401);
    expect((await userRow(h.ids.driverA)).isOnDuty).toBe(before);
  });

  it('reactivated: the driver sets a password through a new invitation, signs in again and gets driver reads, but admin reads stay 403', async () => {
    expect((await adminA.post(`/api/drivers/${h.ids.driverA}/reactivate`).send({})).status).toBe(200);
    // Archiving removed the password, so the way back is a new invitation.
    const email = (await userRow(h.ids.driverA)).email ?? '';
    expect(email).toBe('driver-a@sbt.test');
    const raw = `q450-invite-${crypto.randomUUID()}`;
    await storage.createDriverInvitation(h.ids.driverA, email, h.ids.companyA, crypto.createHash('sha256').update(raw).digest('hex'), new Date(Date.now() + 3_600_000));
    expect((await h.anon().post('/api/driver-invitation/complete').send({ token: raw, password: 'Q450-made-up-pass-2' })).status).toBe(200);
    driverA = h.anon();
    expect((await h.loginAttempt(email, 'Q450-made-up-pass-2', driverA)).status).toBe(200);
    expect((await driverA.get('/api/driver-tasks')).status).toBe(200);
    expect((await driverA.get('/api/company-users')).status).toBe(403);
    expect((await driverA.post('/api/schools').send({ name: 'Q450-DriverSchool', address: '1 Test Way' })).status).toBe(403);
    expect(await schoolsNamed('Q450-DriverSchool')).toHaveLength(0);
  });

  it('then changed to parent: driver routes refuse on the next call and the duty write does nothing (red if a driver route checks the role the session started with)', async () => {
    expect((await driverA.get('/api/driver-tasks')).status).toBe(200);
    expect((await adminA.patch(`/api/users/${h.ids.driverA}/role`).send({ role: 'parent' })).status).toBe(200);
    const before = (await userRow(h.ids.driverA)).isOnDuty;

    expect((await driverA.get('/api/driver-tasks')).status).toBe(403);
    expect((await driverA.patch('/api/driver/duty-status').send({ isOnDuty: !before })).status).toBe(403);
    expect((await userRow(h.ids.driverA)).isOnDuty).toBe(before);
  });
});

describe('Q450 a parent removed by the admin', () => {
  it('the old session gets 401 on GET /api/parent/children-buses and on an absence write, no attendance row (red if removal stops ending the session)', async () => {
    const parentA = await h.loginAs('parentA');
    expect((await parentA.get('/api/parent/children-buses')).status).toBe(200);

    expect((await adminA.post(`/api/admin/parents/${h.ids.parentA}/remove`).send({})).status).toBe(200);
    const absencesBefore = (await h.db.select().from(attendance).where(eq(attendance.studentId, h.ids.studentA))).length;

    expect((await parentA.get('/api/parent/children-buses')).status).toBe(401);
    const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect((await parentA.post(`/api/students/${h.ids.studentA}/absence`).send({ date: day })).status).toBe(401);
    expect((await h.db.select().from(attendance).where(eq(attendance.studentId, h.ids.studentA)))).toHaveLength(absencesBefore);
  });
});

describe('Q450 an admin changed to driver', () => {
  it('admin routes refuse on the next call: GET /api/company-users 403 and POST /api/schools 403, no school (red if the admin check uses the role the session started with)', async () => {
    const driverAdminA = await h.loginAs('driverAdminA');
    expect((await driverAdminA.get('/api/company-users')).status).toBe(200);

    expect((await adminA.patch(`/api/users/${h.ids.driverAdminA}/role`).send({ role: 'driver' })).status).toBe(200);
    expect((await userRow(h.ids.driverAdminA)).role).toBe('driver');

    expect((await driverAdminA.get('/api/company-users')).status).toBe(403);
    expect((await driverAdminA.post('/api/schools').send({ name: 'Q450-Demoted', address: '1 Test Way' })).status).toBe(403);
    expect(await schoolsNamed('Q450-Demoted')).toHaveLength(0);
    // adminA, still an admin, gets through on the same read.
    expect((await adminA.get('/api/company-users')).status).toBe(200);
  });
});

describe('Q450 a user moved to no school', () => {
  it('POST /api/schools: an admin moved to no school gets 400 No company assigned and no school is saved (Q516: red if the no-school check is taken out of the create)', async () => {
    // adminA's beforeAll session (the file is at its login cap); put back in finally.
    await h.db.update(users).set({ companyId: null }).where(eq(users.id, h.ids.adminA));
    try {
      const res = await adminA.post('/api/schools').send({ name: 'Q516-NoSchool', address: '1 Test Way' });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: 'No company assigned' });
      expect(await schoolsNamed('Q516-NoSchool')).toHaveLength(0);
    } finally {
      await h.db.update(users).set({ companyId: h.ids.companyA }).where(eq(users.id, h.ids.adminA));
    }
  });

  it('adminB with no company: GET /api/schools no longer lists company B\'s schools, and a school it creates never lands in company B (red if the list read falls back to all schools)', async () => {
    const adminB = await h.loginAs('adminB');
    const own = await adminB.get('/api/schools');
    expect(own.status).toBe(200);
    expect((own.body as { id: string }[]).map((s) => s.id)).toContain(h.ids.schoolB);

    await h.db.update(users).set({ companyId: null }).where(eq(users.id, h.ids.adminB));

    const after = await adminB.get('/api/schools');
    expect(after.status).toBe(200);
    expect(after.body).toEqual([]);
    expect(after.body).toHaveLength(0);
    // Since Q516 this create is refused (400 No company assigned, the case
    // above checks that). Here: whatever the answer, no school lands in
    // company B, and the list still shows none.
    await adminB.post('/api/schools').send({ name: 'Q450-NoSchool', address: '1 Test Way' });
    expect((await schoolsNamed('Q450-NoSchool')).filter((r) => r.companyId === h.ids.companyB)).toHaveLength(0);
    expect((await adminB.get('/api/schools')).body).toEqual([]);
  });
});

describe('Q450 a rejected school', () => {
  it('adminC\'s old session gets 401 on a read and a write once company C is rejected, no school (red if sessionDecision stops rejecting a rejected company)', async () => {
    const [c] = await h.db.select().from(companies).where(eq(companies.id, h.ids.companyC));
    companyCBefore = { status: c.status, isActive: c.isActive };
    await h.db.update(companies).set({ status: 'approved', isActive: true }).where(eq(companies.id, h.ids.companyC));
    const adminC = await h.loginAs('adminC');
    expect((await adminC.get('/api/schools')).status).toBe(200);

    await h.db.update(companies).set({ status: 'rejected' }).where(eq(companies.id, h.ids.companyC));

    expect((await adminC.get('/api/schools')).status).toBe(401);
    expect((await adminC.post('/api/schools').send({ name: 'Q450-Rejected', address: '1 Test Way' })).status).toBe(401);
    expect(await schoolsNamed('Q450-Rejected')).toHaveLength(0);
  });
});

describe('Q450 a password reset', () => {
  it('driverB\'s old session gets 401 on a read and on the duty write after a reset, isOnDuty unchanged (red if the reset stops ending the sessions)', async () => {
    const driverB = await h.loginAs('driverB');
    expect((await driverB.get('/api/driver-tasks')).status).toBe(200);

    const raw = `q450-reset-${crypto.randomUUID()}`;
    await storage.setPasswordResetToken(h.ids.driverB, crypto.createHash('sha256').update(raw).digest('hex'), new Date(Date.now() + 3_600_000));
    const reset = await h.anon().post('/api/auth/reset-password').send({ token: raw, password: 'Q450-made-up-pass-1' });
    expect(reset.status).toBe(200);
    const before = (await userRow(h.ids.driverB)).isOnDuty;

    expect((await driverB.get('/api/driver-tasks')).status).toBe(401);
    expect((await driverB.patch('/api/driver/duty-status').send({ isOnDuty: !before })).status).toBe(401);
    expect((await userRow(h.ids.driverB)).isOnDuty).toBe(before);
  });
});
