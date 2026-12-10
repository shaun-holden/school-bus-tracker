// Q306: a parent's route-driver contacts (getDriversForParent, the
// routes.driverId part) follow the driver side's rules: active route, active
// user, role driver or driver_admin, and driver and route in the company. And
// the send handler's studentId tag counts the sender's assignedRouteId only
// while it is on duty. Real HTTP + real Postgres; foreign rows seeded and
// asserted (X-1/X-2). Each title names the clause whose removal turns it red.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { parentChildLinks, routes, students, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const P_EMAIL = 'q306-parent@sbt.test';
const D2_EMAIL = 'q306-driver-two@sbt.test';

type Contact = { id: string };

let parentP: Agent;
let driverTwo: Agent;
let parentPId: string;
let d1: string;
let d2: string;
let routeR: string;
let studentR: string;

const contactIds = async () => {
  const res = await parentP.get('/api/messages/contacts');
  expect(res.status).toBe(200);
  return (res.body as Contact[]).map(c => c.id);
};

async function routeWithChild(name: string, driverId: string | null): Promise<{ routeId: string; studentId: string }> {
  const [r] = await h.db
    .insert(routes)
    .values({ companyId: h.ids.companyA, name, driverId, schoolId: h.ids.schoolA, busNumber: name })
    .returning({ id: routes.id });
  const [s] = await h.db
    .insert(students)
    .values({ companyId: h.ids.companyA, firstName: `${name}-Kid`, lastName: 'Seed', parentId: parentPId, schoolId: h.ids.schoolA, routeId: r.id })
    .returning({ id: students.id });
  await h.db.insert(parentChildLinks).values({ parentId: parentPId, studentId: s.id });
  return { routeId: r.id, studentId: s.id };
}

beforeAll(async () => {
  parentPId = await insertUser(
    { email: P_EMAIL, firstName: 'Q306-Parent', lastName: 'Seed', role: 'parent', companyId: h.ids.companyA },
    { password: true },
  );
  d1 = await insertUser(
    { email: 'q306-driver-one@sbt.test', firstName: 'Q306-D1', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA },
    { password: false },
  );
  const r = await routeWithChild('Q306-R', d1);
  routeR = r.routeId;
  studentR = r.studentId;
  // D2 drives another active route with one of P's children (so P is its
  // contact) and is "assigned" R, off duty (a leftover assignedRouteId).
  d2 = await insertUser(
    { email: D2_EMAIL, firstName: 'Q306-D2', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA, assignedRouteId: routeR, isOnDuty: false },
    { password: true },
  );
  await routeWithChild('Q306-R2', d2);

  // Seeds: driverB is company B; adminA is an admin of company A.
  const [drvB] = await h.db.select().from(users).where(eq(users.id, h.ids.driverB));
  expect({ role: drvB.role, companyId: drvB.companyId }).toEqual({ role: 'driver', companyId: h.ids.companyB });
  const [da] = await h.db.select().from(users).where(eq(users.id, h.ids.adminA));
  expect({ role: da.role, companyId: da.companyId }).toEqual({ role: 'admin', companyId: h.ids.companyA });

  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  parentP = h.anon();
  expect((await h.loginAttempt(P_EMAIL, SEED_PASSWORD, parentP)).status).toBe(200);
  driverTwo = h.anon();
  expect((await h.loginAttempt(D2_EMAIL, SEED_PASSWORD, driverTwo)).status).toBe(200);

  // Positive control: D1 (R's listed driver) is P's contact.
  expect(await contactIds()).toContain(d1);
});

afterEach(async () => {
  await h.db.update(routes).set({ isActive: true, driverId: d1 }).where(eq(routes.id, routeR));
  await h.db.update(users).set({ isActive: true }).where(eq(users.id, d1));
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null, assignedRouteId: routeR }).where(eq(users.id, d2));
});

describe('Q306 parent side: a route\'s listed driver', () => {
  it('1. an archived route\'s driver is not a contact and P → D1 is 404; unarchived, it is listed again (red if routes.isActive IS DISTINCT FROM false is dropped)', async () => {
    await h.db.update(routes).set({ isActive: false }).where(eq(routes.id, routeR));
    expect(await contactIds()).not.toContain(d1);
    const res = await parentP.post('/api/messages').send({ recipientId: d1, content: 'Q306 archived' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Recipient not found' });
    await h.db.update(routes).set({ isActive: true }).where(eq(routes.id, routeR));
    expect(await contactIds()).toContain(d1);
  });

  it('2. an inactive driver is not a contact (red if coalesce(users.isActive, true) is dropped)', async () => {
    await h.db.update(users).set({ isActive: false }).where(eq(users.id, d1));
    expect(await contactIds()).not.toContain(d1);
  });

  it('3. an admin set as routes.driverId is not a contact (red if the role filter is dropped)', async () => {
    await h.db.update(routes).set({ driverId: h.ids.adminA }).where(eq(routes.id, routeR));
    expect(await contactIds()).not.toContain(h.ids.adminA);
  });

  it('4. X-1: a company-B driver set as R\'s routes.driverId is not a contact (red if eq(users.companyId, companyId) is dropped from the route-driver part)', async () => {
    await h.db.update(routes).set({ driverId: h.ids.driverB }).where(eq(routes.id, routeR));
    const [rr] = await h.db.select().from(routes).where(eq(routes.id, routeR));
    expect(rr.companyId).toBe(h.ids.companyA);
    expect(await contactIds()).not.toContain(h.ids.driverB);
  });
});

describe('Q306 student tag needs duty on the assigned route', () => {
  it('5. D2 off duty with a leftover assignedRouteId = R → P with R\'s student is 404 "Student not found"; on duty → 200 (red if the duty check is dropped)', async () => {
    const off = await driverTwo.post('/api/messages').send({ recipientId: parentPId, content: 'Q306 off duty', studentId: studentR });
    expect(off.status).toBe(404);
    expect(off.body).toEqual({ message: 'Student not found' });
    await h.db.update(users).set({ isOnDuty: true }).where(eq(users.id, d2));
    const on = await driverTwo.post('/api/messages').send({ recipientId: parentPId, content: 'Q306 on duty', studentId: studentR });
    expect(on.status).toBe(200);
  });
});
