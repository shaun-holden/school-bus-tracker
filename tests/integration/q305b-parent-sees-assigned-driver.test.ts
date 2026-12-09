// Q305b: a parent's contacts include a substitute driver ASSIGNED its child's
// route (users.assignedRouteId, Q91), so the parent can reply to a driver who
// messaged it. Only while that driver is on duty on an active route, is a
// driver or Driver + Admin, is active, and driver and route are in the
// parent's company. The driver side (getParentsForDriver) counts its
// assigned route under the same duty + active-route rule (S1, S2), so both
// sides agree. Real HTTP + real Postgres; pushService is mocked
// (tests/integration/setup.ts). Foreign rows are seeded and asserted (X-1/X-2).
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { directMessages, parentChildLinks, routes, students, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const SUB_EMAIL = 'q305b-sub-driver@sbt.test';
const PARENT_EMAIL = 'q305b-parent@sbt.test';

type Contact = { id: string; name: string; role: string };

let routeR: string;       // driverId = driverA2 (D1); the parent's child rides it
let routeU: string;       // unrelated route of company A (none of the parent's children)
let studentR: string;
let parentId: string;
let subId: string;        // D2: driver, assigned routeR, on duty
let subAdminId: string;   // Driver + Admin, assigned routeR, on duty
let foreignId: string;    // company B driver, assignedRouteId = routeR's id
let inactiveId: string;   // inactive driver assigned routeR
let adminAssignedId: string; // admin with assignedRouteId = routeR
let unrelatedId: string;  // driver on duty assigned routeU
let parent: Agent;
let sub: Agent;

const contactIds = async (a: Agent) => {
  const res = await a.get('/api/messages/contacts');
  expect(res.status).toBe(200);
  return (res.body as Contact[]).map(c => c.id);
};
const rowsBetween = async (from: string, to: string) =>
  (await h.db.select().from(directMessages).where(and(eq(directMessages.senderId, from), eq(directMessages.recipientId, to)))).length;
const driver = (email: string, values: Partial<typeof users.$inferInsert>) =>
  insertUser(
    { email, firstName: 'Q305b', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA, isOnDuty: true, ...values },
    { password: false },
  );

beforeAll(async () => {
  parentId = await insertUser(
    { email: PARENT_EMAIL, firstName: 'Q305b-Parent', lastName: 'Seed', role: 'parent', companyId: h.ids.companyA },
    { password: true },
  );
  const [r] = await h.db
    .insert(routes)
    .values({ companyId: h.ids.companyA, name: 'Q305b-R', driverId: h.ids.driverA2, schoolId: h.ids.schoolA, busNumber: 'Q305b-R' })
    .returning({ id: routes.id });
  routeR = r.id;
  const [u] = await h.db
    .insert(routes)
    .values({ companyId: h.ids.companyA, name: 'Q305b-U', driverId: null, schoolId: h.ids.schoolA, busNumber: 'Q305b-U' })
    .returning({ id: routes.id });
  routeU = u.id;
  const [s] = await h.db
    .insert(students)
    .values({ companyId: h.ids.companyA, firstName: 'Q305b-Kid', lastName: 'Seed', parentId, schoolId: h.ids.schoolA, routeId: routeR })
    .returning({ id: students.id });
  studentR = s.id;
  await h.db.insert(parentChildLinks).values({ parentId, studentId: studentR });

  subId = await insertUser(
    { email: SUB_EMAIL, firstName: 'Q305b-Sub', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA, assignedRouteId: routeR, isOnDuty: true },
    { password: true },
  );
  subAdminId = await driver('q305b-sub-da@sbt.test', { role: 'driver_admin', assignedRouteId: routeR });
  foreignId = await driver('q305b-foreign@sbt.test', { companyId: h.ids.companyB, assignedRouteId: routeR });
  inactiveId = await driver('q305b-inactive@sbt.test', { isActive: false, assignedRouteId: routeR });
  adminAssignedId = await driver('q305b-admin@sbt.test', { role: 'admin', assignedRouteId: routeR });
  unrelatedId = await driver('q305b-unrelated@sbt.test', { assignedRouteId: routeU });

  // The foreign driver is company B, assigned a company A route (X-1 seed).
  const [fb] = await h.db.select().from(users).where(eq(users.id, foreignId));
  expect(fb.companyId).toBe(h.ids.companyB);
  expect(fb.assignedRouteId).toBe(routeR);
  expect(fb.isOnDuty).toBe(true);

  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  parent = h.anon();
  expect((await h.loginAttempt(PARENT_EMAIL, SEED_PASSWORD, parent)).status).toBe(200);
  sub = h.anon();
  expect((await h.loginAttempt(SUB_EMAIL, SEED_PASSWORD, sub)).status).toBe(200);
});

afterEach(async () => {
  await h.db.update(users).set({ isOnDuty: true }).where(eq(users.id, subId));
  await h.db.update(routes).set({ isActive: true }).where(eq(routes.id, routeR));
});

describe('Q305b allowed: the substitute driver and the parent see each other', () => {
  it('1. D2 (assigned R, on duty) messages P → 200; P lists D2 and D1; P replies to D2 → 200 (red if getDriversForParent drops the assigned drivers)', async () => {
    const out = await sub.post('/api/messages').send({ recipientId: parentId, content: 'Q305b sub → parent', studentId: studentR });
    expect(out.status).toBe(200);
    expect(await rowsBetween(subId, parentId)).toBe(1);

    const ids = await contactIds(parent);
    expect(ids).toContain(subId);
    expect(ids).toContain(h.ids.driverA2);
    expect(ids.filter(id => id === subId)).toHaveLength(1); // deduplicated

    const reply = await parent.post('/api/messages').send({ recipientId: subId, content: 'Q305b reply' });
    expect(reply.status).toBe(200);
    expect(await rowsBetween(parentId, subId)).toBe(1);
  });

  it('2. a Driver + Admin assigned R (on duty) is in P\'s contacts', async () => {
    expect(await contactIds(parent)).toContain(subAdminId);
  });
});

describe('Q305b refused (not listed; a send to them is 404, no row)', () => {
  const refused = async (to: string) => {
    const before = await rowsBetween(parentId, to); // test 1's reply to D2 stays
    const res = await parent.post('/api/messages').send({ recipientId: to, content: 'Q305b refused' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Recipient not found' });
    expect(await rowsBetween(parentId, to)).toBe(before);
  };

  it('3. X-1: a company B driver whose assignedRouteId is R is not listed and P → it is 404 (red if `eq(users.companyId, companyId)` is removed from the assigned-driver query)', async () => {
    expect(await contactIds(parent)).not.toContain(foreignId);
    await refused(foreignId);
  });

  it('4a. an inactive driver assigned R is not listed (red if the coalesce(isActive, true) condition is removed)', async () => {
    expect(await contactIds(parent)).not.toContain(inactiveId);
    await refused(inactiveId);
  });

  it('4b. an admin with assignedRouteId R is not listed (red if the driver / driver_admin role condition is removed)', async () => {
    expect(await contactIds(parent)).not.toContain(adminAssignedId);
    await refused(adminAssignedId);
  });

  it('5a. D2 off duty (still assigned R): not in P\'s contacts, P → D2 is 404, and P is not in D2\'s contacts (red if either side drops the on-duty condition)', async () => {
    await h.db.update(users).set({ isOnDuty: false }).where(eq(users.id, subId));
    const [d2] = await h.db.select().from(users).where(eq(users.id, subId));
    expect(d2.assignedRouteId).toBe(routeR);
    expect(await contactIds(parent)).not.toContain(subId);
    await refused(subId);
    expect(await contactIds(sub)).not.toContain(parentId);
  });

  it('5b. R archived (D2 on duty): not in P\'s contacts, P → D2 is 404, and P is not in D2\'s contacts (red if either side drops the route-active condition)', async () => {
    await h.db.update(routes).set({ isActive: false }).where(eq(routes.id, routeR));
    expect(await contactIds(parent)).not.toContain(subId);
    await refused(subId);
    expect(await contactIds(sub)).not.toContain(parentId);
  });

  it('6. a driver assigned a route none of P\'s children ride is not listed; P → it is 404', async () => {
    expect(await contactIds(parent)).not.toContain(unrelatedId);
    await refused(unrelatedId);
  });

  it('sanity: with D2 on duty and R active, D2 lists P (the 5a/5b baseline)', async () => {
    expect(await contactIds(sub)).toContain(parentId);
  });
});
