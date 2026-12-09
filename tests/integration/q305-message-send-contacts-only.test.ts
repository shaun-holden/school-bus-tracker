// Q305: POST /api/messages sends only to one of the sender's contacts, the
// same list GET /api/messages/contacts returns (one shared helper). Anyone
// else is the same 404 "Recipient not found" as a missing user, with no row
// and no push. A driver's assigned route counts for its contacts (Q71), so
// both screens agree. Real HTTP + real Postgres; pushService is mocked
// (tests/integration/setup.ts). Foreign rows are seeded and asserted (X-1/X-2).
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { companies, directMessages, parentChildLinks, routes, students, users } from '@shared/schema';
import { pushService } from '../../server/pushService';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const ASSIGNED_EMAIL = 'q305-assigned-driver@sbt.test';

type Contact = { id: string; name: string; role: string };

let driverA: Agent;
let driverAdminA: Agent;
let parentA: Agent;
let assignedDriver: Agent;
let assignedDriverId: string;
let parentOther: string;   // child on routeOther (driven by driverA2)
let parentDA: string;      // child on routeDA (driven by driverAdminA)
let parentAssigned: string; // child on routeAssigned (no driverId; assignedDriver's assignedRouteId)
let studentAssigned: string;

const send = () => vi.mocked(pushService.sendToUsers);
const rowsBetween = async (from: string, to: string) =>
  (await h.db.select().from(directMessages).where(and(eq(directMessages.senderId, from), eq(directMessages.recipientId, to)))).length;

async function routeWithLinkedChild(name: string, driverId: string | null, parentId: string): Promise<{ routeId: string; studentId: string }> {
  const [r] = await h.db
    .insert(routes)
    .values({ companyId: h.ids.companyA, name, driverId, schoolId: h.ids.schoolA, busNumber: name })
    .returning({ id: routes.id });
  const [s] = await h.db
    .insert(students)
    .values({ companyId: h.ids.companyA, firstName: `${name}-Kid`, lastName: 'Seed', parentId, schoolId: h.ids.schoolA, routeId: r.id })
    .returning({ id: students.id });
  await h.db.insert(parentChildLinks).values({ parentId, studentId: s.id });
  return { routeId: r.id, studentId: s.id };
}

beforeAll(async () => {
  parentOther = await insertUser(
    { email: 'q305-parent-other@sbt.test', firstName: 'A-ParentOther', lastName: 'Seed', role: 'parent', companyId: h.ids.companyA },
    { password: false },
  );
  parentDA = await insertUser(
    { email: 'q305-parent-da@sbt.test', firstName: 'A-ParentDA', lastName: 'Seed', role: 'parent', companyId: h.ids.companyA },
    { password: false },
  );
  parentAssigned = await insertUser(
    { email: 'q305-parent-assigned@sbt.test', firstName: 'A-ParentAs', lastName: 'Seed', role: 'parent', companyId: h.ids.companyA },
    { password: false },
  );
  await routeWithLinkedChild('Q305-Other', h.ids.driverA2, parentOther);
  await routeWithLinkedChild('Q305-DA', h.ids.driverAdminA, parentDA);
  const assigned = await routeWithLinkedChild('Q305-Assigned', null, parentAssigned);
  studentAssigned = assigned.studentId;
  // A company-A driver who drives nothing and is only ASSIGNED routeAssigned.
  // Q305b: on duty (an off-duty driver's assignedRouteId grants nothing).
  assignedDriverId = await insertUser(
    { email: ASSIGNED_EMAIL, firstName: 'Q305-Assigned', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA, assignedRouteId: assigned.routeId, isOnDuty: true },
    { password: true },
  );

  // Seeds: parentB, driverB and studentB are company B; studentB rides routeB,
  // which driverA does not drive; studentA rides driverA's routeA.
  const [pb] = await h.db.select().from(users).where(eq(users.id, h.ids.parentB));
  expect(pb.companyId).toBe(h.ids.companyB);
  const [sb] = await h.db.select().from(students).where(eq(students.id, h.ids.studentB));
  expect(sb.companyId).toBe(h.ids.companyB);
  const [rb] = await h.db.select().from(routes).where(eq(routes.id, sb.routeId!));
  expect(rb.companyId).toBe(h.ids.companyB);
  expect(rb.driverId).not.toBe(h.ids.driverA);
  const [ra] = await h.db.select().from(routes).where(eq(routes.id, h.ids.routeA));
  expect(ra.driverId).toBe(h.ids.driverA);

  // 4 logins (MAX_LOGINS_PER_FILE is 8).
  driverA = await h.loginAs('driverA');
  driverAdminA = await h.loginAs('driverAdminA');
  parentA = await h.loginAs('parentA');
  assignedDriver = h.anon();
  expect((await h.loginAttempt(ASSIGNED_EMAIL, SEED_PASSWORD, assignedDriver)).status).toBe(200);
});

beforeEach(() => {
  send().mockClear();
});

afterEach(async () => {
  await h.db.update(companies).set({ parentPortalEnabled: true }).where(eq(companies.id, h.ids.companyA));
});

describe('Q305 refused: not a contact (404 "Recipient not found", no row, no push)', () => {
  it('1. driverA → a parent on another route of the same school (red if the Q305 contact check is removed, or runs after the write)', async () => {
    const res = await driverA.post('/api/messages').send({ recipientId: parentOther, content: 'Q305 wrong route' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Recipient not found' });
    expect(await rowsBetween(h.ids.driverA, parentOther)).toBe(0);
    expect(send()).not.toHaveBeenCalled();
  });

  it('2. driverA → an admin of the same school, and → another driver, are 404 (red if the contact check is removed)', async () => {
    for (const to of [h.ids.adminA, h.ids.driverA2]) {
      const res = await driverA.post('/api/messages').send({ recipientId: to, content: 'Q305 staff' });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ message: 'Recipient not found' });
      expect(await rowsBetween(h.ids.driverA, to)).toBe(0);
    }
    expect(send()).not.toHaveBeenCalled();
  });

  it('4a. parentA → a driver who drives none of its children\'s routes is 404 (red if the contact check is removed)', async () => {
    const res = await parentA.post('/api/messages').send({ recipientId: h.ids.driverA2, content: 'Q305 not my driver' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Recipient not found' });
    expect(await rowsBetween(h.ids.parentA, h.ids.driverA2)).toBe(0);
    expect(send()).not.toHaveBeenCalled();
  });

  it('4b. parentA with the parent portal off → its own child\'s driver is 404 (the contacts list is [] then; red if the helper drops the portal rule)', async () => {
    await h.db.update(companies).set({ parentPortalEnabled: false }).where(eq(companies.id, h.ids.companyA));
    const res = await parentA.post('/api/messages').send({ recipientId: h.ids.driverA, content: 'Q305 portal off' });
    expect(res.status).toBe(404);
    expect(send()).not.toHaveBeenCalled();
  });

  it('5. X-1: driverA → parentB of company B (child on company B\'s routeB) is 404 (two layers: red only if both recipientInCompany and the Q305 contact check are removed)', async () => {
    const res = await driverA.post('/api/messages').send({ recipientId: h.ids.parentB, content: 'Q305 other school' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Recipient not found' });
    expect(await rowsBetween(h.ids.driverA, h.ids.parentB)).toBe(0);
    expect(send()).not.toHaveBeenCalled();
  });
});

describe('Q305 allowed: a contact', () => {
  it('3a. driverA → parentA (child on its routeA) → 200 and a push', async () => {
    const res = await driverA.post('/api/messages').send({ recipientId: h.ids.parentA, content: 'Q305 on my route' });
    expect(res.status).toBe(200);
    expect(send().mock.calls[0][0]).toEqual([h.ids.parentA]);
  });

  it('3b. driver_admin A → the parent on its route → 200', async () => {
    const res = await driverAdminA.post('/api/messages').send({ recipientId: parentDA, content: 'Q305 driver admin' });
    expect(res.status).toBe(200);
  });

  it('4c. parentA → its child\'s driver (driverA) → 200', async () => {
    const res = await parentA.post('/api/messages').send({ recipientId: h.ids.driverA, content: 'Q305 my driver' });
    expect(res.status).toBe(200);
  });

  it('7. a driver only ASSIGNED a route lists that route\'s parent in contacts and can message it, with its child as studentId (red if getParentsForDriver drops the assigned route)', async () => {
    const contacts = await assignedDriver.get('/api/messages/contacts');
    expect(contacts.status).toBe(200);
    expect((contacts.body as Contact[]).map(c => c.id)).toEqual([parentAssigned]);
    const res = await assignedDriver.post('/api/messages').send({ recipientId: parentAssigned, content: 'Q305 assigned', studentId: studentAssigned });
    expect(res.status).toBe(200);
    expect(await rowsBetween(assignedDriverId, parentAssigned)).toBe(1);
  });
});

describe('Q305 the send rule equals the contacts list', () => {
  const candidates = () => [
    h.ids.parentA, h.ids.parentB, h.ids.parentNull, parentOther, parentDA, parentAssigned,
    h.ids.driverA, h.ids.driverA2, h.ids.driverAdminA, h.ids.driverB, assignedDriverId,
    h.ids.adminA, h.ids.adminB, h.ids.master,
  ];

  for (const who of ['driverA', 'parentA'] as const) {
    it(`6. ${who}: the ids POST /api/messages accepts are exactly the ids GET /api/messages/contacts returns`, async () => {
      const agent = who === 'driverA' ? driverA : parentA;
      const listed = ((await agent.get('/api/messages/contacts')).body as Contact[]).map(c => c.id);
      expect(listed.length).toBeGreaterThan(0);
      const ids = Array.from(new Set([...candidates(), ...listed]));
      const accepted: string[] = [];
      for (const id of ids) {
        const res = await agent.post('/api/messages').send({ recipientId: id, content: `Q305 same list ${who}` });
        expect([200, 404]).toContain(res.status);
        if (res.status === 200) accepted.push(id);
      }
      expect(accepted.sort()).toEqual([...listed].sort());
    });
  }
});

describe('Q305 an old thread with someone who is no longer a contact', () => {
  it('can be read (200) but not answered (404, no new row)', async () => {
    await h.db.insert(directMessages).values({ senderId: parentOther, recipientId: h.ids.driverA, content: 'Q305 old thread', companyId: h.ids.companyA });
    const read = await driverA.get(`/api/messages/conversation/${parentOther}`);
    expect(read.status).toBe(200);
    expect((read.body as Array<{ content: string }>).map(m => m.content)).toContain('Q305 old thread');
    const reply = await driverA.post('/api/messages').send({ recipientId: parentOther, content: 'Q305 reply' });
    expect(reply.status).toBe(404);
    expect(await rowsBetween(h.ids.driverA, parentOther)).toBe(0);
  });
});
