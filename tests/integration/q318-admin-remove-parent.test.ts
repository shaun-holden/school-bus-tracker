// Q318: an admin removes a parent account of their own school
// (POST /api/admin/parents/:id/remove, the same scrub as delete-account), and
// lists the school's parents (GET /api/admin/parents). Q318b: the admin path
// never deletes a child, only role admin may remove, and every check runs
// inside the locked transaction. Real HTTP + real Postgres. 7 logins
// (MAX_LOGINS_PER_FILE is 8).
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { users, students, parentChildLinks, deviceTokens, passwordCredentials } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const LIST = '/api/admin/parents';
const removeUrl = (id: string) => `/api/admin/parents/${id}/remove`;

interface ParentRow {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  linkedChildren: number;
  otherSchool: boolean;
}

const P1_EMAIL = 'q318-p1@sbt.test';

let adminA: Agent;
let p1: string; // company A, linked to studentA, has a push token and a password
let pNullA: string; // no company, linked only to studentA
let pNullB: string; // no company, linked only to studentB
let pNullAB: string; // no company, linked to studentA and studentB
let pAlinkedB: string; // company A, linked to studentA and studentB
let pInactiveA: string; // company A, already inactive
let pWithNoSchoolKid: string; // company A, parent of a no-school child (no other parent)
let noSchoolKid: string;

const userRow = async (id: string) => (await h.db.select().from(users).where(eq(users.id, id)))[0];
const linksOf = (id: string) => h.db.select().from(parentChildLinks).where(eq(parentChildLinks.parentId, id));
const activeTokensOf = (id: string) =>
  h.db.select().from(deviceTokens).where(and(eq(deviceTokens.userId, id), eq(deviceTokens.isActive, true)));
const credsOf = (id: string) => h.db.select().from(passwordCredentials).where(eq(passwordCredentials.userId, id));

const listIds = async (agent: Agent): Promise<string[]> => {
  const res = await agent.get(LIST);
  expect(res.status).toBe(200);
  return (res.body as ParentRow[]).map(p => p.id);
};

beforeAll(async () => {
  const parent = (email: string, firstName: string, companyId: string | null, isActive = true) =>
    insertUser({ email, firstName, lastName: 'Q318', role: 'parent', companyId, isActive }, { password: true });

  p1 = await parent(P1_EMAIL, 'P1', h.ids.companyA);
  pNullA = await parent('q318-null-a@sbt.test', 'NullA', null);
  pNullB = await parent('q318-null-b@sbt.test', 'NullB', null);
  pNullAB = await parent('q318-null-ab@sbt.test', 'NullAB', null);
  pAlinkedB = await parent('q318-a-linked-b@sbt.test', 'ALinkedB', h.ids.companyA);
  pInactiveA = await parent('q318-inactive-a@sbt.test', 'InactiveA', h.ids.companyA, false);
  pWithNoSchoolKid = await parent('q318b-no-school-kid@sbt.test', 'NoSchoolKid', h.ids.companyA);
  const [kid] = await h.db.insert(students)
    .values({ companyId: null, firstName: 'Q318b-NoSchool', lastName: 'Seed', parentId: pWithNoSchoolKid })
    .returning({ id: students.id });
  noSchoolKid = kid.id;

  await h.db.insert(parentChildLinks).values([
    { parentId: p1, studentId: h.ids.studentA },
    { parentId: pNullA, studentId: h.ids.studentA },
    { parentId: pNullB, studentId: h.ids.studentB },
    { parentId: pNullAB, studentId: h.ids.studentA },
    { parentId: pNullAB, studentId: h.ids.studentB },
    { parentId: pAlinkedB, studentId: h.ids.studentA },
    { parentId: pAlinkedB, studentId: h.ids.studentB },
    { parentId: pWithNoSchoolKid, studentId: noSchoolKid },
  ]);
  await h.db.insert(deviceTokens).values({ userId: p1, token: 'q'.repeat(64), platform: 'ios', isActive: true });

  adminA = await h.loginAs('adminA');
});

describe('Q318 list', () => {
  it("A's list holds A's parents (by companyId, and NULL-company parents linked to A's child) with this school's child count; no B parent, no inactive parent", async () => {
    const res = await adminA.get(LIST);
    expect(res.status).toBe(200);
    const rows = res.body as ParentRow[];
    const byId = new Map(rows.map(r => [r.id, r]));
    for (const id of [h.ids.parentA, p1, pNullA, pNullAB, pAlinkedB]) expect(byId.has(id)).toBe(true);
    expect(byId.get(p1)).toEqual({ id: p1, firstName: 'P1', lastName: 'Q318', email: P1_EMAIL, linkedChildren: 1, otherSchool: false });
    // Linked to A's and B's child: only A's child counts.
    expect(byId.get(pAlinkedB)?.linkedChildren).toBe(1);
    expect(byId.get(pNullAB)?.linkedChildren).toBe(1);
    // Every row is a parent: no staff in the list.
    for (const id of [h.ids.adminA, h.ids.driverA, h.ids.driverAdminA]) expect(byId.has(id)).toBe(false);
    expect(byId.has(pInactiveA)).toBe(false);
  });

  it('otherSchool is true only for the parents linked to a child of another school (B is never named)', async () => {
    const rows = (await adminA.get(LIST)).body as ParentRow[];
    for (const r of rows) {
      expect(r.otherSchool).toBe(r.id === pNullAB || r.id === pAlinkedB);
      expect(Object.keys(r).sort()).toEqual(['email', 'firstName', 'id', 'lastName', 'linkedChildren', 'otherSchool']);
    }
    expect(rows.filter(r => r.otherSchool).length).toBe(2);
  });

  it("X-1: A's list never holds school B's parents (red if the or(companyId = A, NULL + linked to A) filter in getParentAccountsForCompany is removed)", async () => {
    const ids = await listIds(adminA);
    expect(ids).not.toContain(h.ids.parentB);
    expect(ids).not.toContain(pNullB);
    expect(ids).not.toContain(h.ids.parentNull);
  });
});

describe('Q318 remove', () => {
  it('adminA removes P1 → 200; P1 cannot log in, its session is gone, links and push tokens are gone, the row is scrubbed, P1 is not listed; the log has ids only', async () => {
    const p1Agent = h.anon();
    expect((await h.loginAttempt(P1_EMAIL, SEED_PASSWORD, p1Agent)).status).toBe(200);
    expect((await credsOf(p1)).length).toBe(1);
    expect((await activeTokensOf(p1)).length).toBe(1);

    const log = vi.spyOn(console, 'log');
    const res = await adminA.post(removeUrl(p1)).send({});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ removed: true });
    expect(log).toHaveBeenCalledWith('Parent account removed by admin', {
      parentId: p1, adminId: h.ids.adminA, companyId: h.ids.companyA,
    });
    log.mockRestore();

    expect((await p1Agent.get('/api/auth/user')).status).toBe(401);
    expect((await h.loginAttempt(P1_EMAIL)).status).toBe(401);
    expect(await linksOf(p1)).toEqual([]);
    expect(await activeTokensOf(p1)).toEqual([]);
    expect(await credsOf(p1)).toEqual([]);
    const row = await userRow(p1);
    expect(row.email).toBe(`deleted-${p1}@deleted.invalid`);
    expect(row.firstName).toBe('Deleted');
    expect(row.isActive).toBe(false);
    expect(row.companyId).toBeNull();
    expect(row.role).toBe('parent');
    expect(await listIds(adminA)).not.toContain(p1);
    // adminA's own session is untouched.
    expect((await adminA.get('/api/auth/user')).status).toBe(200);
  });

  it('an already removed parent → 404 and not listed; an inactive parent → 404', async () => {
    expect((await adminA.post(removeUrl(p1)).send({})).status).toBe(404);
    expect(await listIds(adminA)).not.toContain(p1);
    const res = await adminA.post(removeUrl(pInactiveA)).send({});
    expect(res.status).toBe(404);
    expect(res.body.message).toBe('Parent not found');
  });

  it('a NULL-company parent linked only to a child of A → removable', async () => {
    expect((await adminA.post(removeUrl(pNullA)).send({})).status).toBe(200);
    expect(await linksOf(pNullA)).toEqual([]);
    expect((await userRow(pNullA)).isActive).toBe(false);
    expect(await listIds(adminA)).not.toContain(pNullA);
  });

  it("X-1: A's admin cannot remove school B's parents → 404, nothing changed (red if `if (!inSchool) return 'not_found'` in removeParentAccountByAdmin is removed)", async () => {
    for (const id of [h.ids.parentB, pNullB]) {
      const res = await adminA.post(removeUrl(id)).send({});
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('Parent not found');
      expect((await userRow(id)).isActive).not.toBe(false);
      expect((await linksOf(id)).length).toBe(1);
      expect((await credsOf(id)).length).toBe(1);
    }
    const bBody = (await adminA.post(removeUrl(h.ids.parentB)).send({})).body;
    for (const random of ['00000000-0000-0000-0000-000000000000', 'q318b-no-such-id']) {
      const res = await adminA.post(removeUrl(random)).send({});
      expect(res.status).toBe(404);
      expect(res.body).toEqual(bBody);
    }
  });

  it('a parent linked to children of A and B → 409 OTHER_SCHOOL and nothing changed (red if the OTHER_SCHOOL check is removed)', async () => {
    for (const id of [pNullAB, pAlinkedB]) {
      const before = await userRow(id);
      const res = await adminA.post(removeUrl(id)).send({});
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('OTHER_SCHOOL');
      expect(await userRow(id)).toEqual(before);
      expect((await linksOf(id)).length).toBe(2);
      expect((await credsOf(id)).length).toBe(1);
    }
    const ids = await listIds(adminA);
    expect(ids).toContain(pNullAB);
    expect(ids).toContain(pAlinkedB);
  });

  it('removeParentAccountByAdmin itself refuses an A+B parent inside the lock → other_school, nothing changed (red if its in-lock OTHER_SCHOOL check is removed)', async () => {
    for (const id of [pNullAB, pAlinkedB]) {
      const before = await userRow(id);
      expect(await storage.removeParentAccountByAdmin(id, h.ids.companyA)).toBe('other_school');
      expect(await userRow(id)).toEqual(before);
      expect((await linksOf(id)).length).toBe(2);
    }
  });

  it('an admin removing a parent never deletes a child: the no-school child (no other parent) stays; only the parent is scrubbed (red if step 2 runs on the admin path)', async () => {
    expect((await adminA.post(removeUrl(pWithNoSchoolKid)).send({})).status).toBe(200);
    const [kid] = await h.db.select().from(students).where(eq(students.id, noSchoolKid));
    expect(kid).toBeDefined();
    expect(kid.firstName).toBe('Q318b-NoSchool');
    expect(await linksOf(pWithNoSchoolKid)).toEqual([]);
    const row = await userRow(pWithNoSchoolKid);
    expect(row.isActive).toBe(false);
    expect(row.email).toBe(`deleted-${pWithNoSchoolKid}@deleted.invalid`);
  });
});

describe('Q318 roles', () => {
  it("a driver_admin of A may list A's parents, but remove → 403 and nothing changes (red if driver_admin is allowed to remove)", async () => {
    const driverAdminA = await h.loginAs('driverAdminA');
    const ids = await listIds(driverAdminA);
    expect(ids).toContain(h.ids.parentA);
    expect(ids).not.toContain(h.ids.parentB);
    const before = await userRow(h.ids.parentA);
    expect((await driverAdminA.post(removeUrl(h.ids.parentA)).send({})).status).toBe(403);
    expect(await userRow(h.ids.parentA)).toEqual(before);
    expect((await linksOf(h.ids.parentA)).length).toBe(1);
    expect(await listIds(driverAdminA)).toContain(h.ids.parentA);
  });

  it('a parent or driver caller → 403 on both routes', async () => {
    for (const persona of ['parentA', 'driverA'] as const) {
      const agent = await h.loginAs(persona);
      expect((await agent.get(LIST)).status).toBe(403);
      expect((await agent.post(removeUrl(h.ids.parentA)).send({})).status).toBe(403);
    }
    expect((await userRow(h.ids.parentA)).isActive).not.toBe(false);
  });

  it('an unscoped master → 403 on both routes; an impersonating master → 403 on remove (refused twice over: isMasterAdminUser and the admin-only role check)', async () => {
    const master = await h.loginAs('master');
    expect((await master.get(LIST)).status).toBe(403);
    expect((await master.post(removeUrl(h.ids.parentA)).send({})).status).toBe(403);
    expect((await master.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({})).status).toBe(200);
    const res = await master.post(removeUrl(h.ids.parentA)).send({});
    expect(res.status).toBe(403);
    expect((await userRow(h.ids.parentA)).isActive).not.toBe(false);
    expect((await linksOf(h.ids.parentA)).length).toBe(1);
  });

  it('a target with role driver, admin or driver_admin → 404, nothing changed (red if the role-is-parent check is removed)', async () => {
    for (const id of [h.ids.driverA, h.ids.driverAdminA, h.ids.adminA]) {
      const res = await adminA.post(removeUrl(id)).send({});
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('Parent not found');
      expect((await userRow(id)).isActive).not.toBe(false);
      expect((await credsOf(id)).length).toBe(1);
    }
  });
});
