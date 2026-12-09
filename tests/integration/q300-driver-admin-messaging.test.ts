// Q300 (DeShaun 2026-12-09, answer a): a Driver + Admin (driver_admin)
// messages parents and gets message pushes exactly like a driver: parents on
// its own routes only, never the whole school's parents, never company B.
// A plain admin stays refused; masters are unchanged (Q62 tests). Real HTTP +
// real Postgres; pushService is mocked (tests/integration/setup.ts). Foreign
// rows are seeded and asserted to be in company B (X-1/X-2). Each title names
// the clause whose removal turns it red.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { directMessages, parentChildLinks, routes, students, users } from '@shared/schema';
import { pushService } from '../../server/pushService';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser } from './seed';

const h = useIntegrationHarness();

type Contact = { id: string; name: string; role: string };

let driverAdminA: Agent;
let parentA: Agent;
let adminA: Agent;
let routeR: string;
let studentR: string;
let inactiveDriverAdminA: string;

const send = () => vi.mocked(pushService.sendToUsers);

beforeAll(async () => {
  // Route R in company A, driven by the seeded driver_admin; one A student on
  // it, linked to parentA. parentB (company B) is linked to that student by
  // mistake (bad data) and must never show up.
  const [r] = await h.db
    .insert(routes)
    .values({ companyId: h.ids.companyA, name: 'A-Route-DA', driverId: h.ids.driverAdminA, schoolId: h.ids.schoolA, busNumber: 'A-300' })
    .returning({ id: routes.id });
  routeR = r.id;
  const [s] = await h.db
    .insert(students)
    .values({ companyId: h.ids.companyA, firstName: 'A-StudentDA', lastName: 'Seed', parentId: h.ids.parentA, schoolId: h.ids.schoolA, routeId: routeR })
    .returning({ id: students.id });
  studentR = s.id;
  await h.db.insert(parentChildLinks).values([
    { parentId: h.ids.parentA, studentId: studentR },
    { parentId: h.ids.parentB, studentId: studentR },
  ]);
  inactiveDriverAdminA = await insertUser(
    { email: 'q300-da-off@sbt.test', firstName: 'A-DAOff', lastName: 'Seed', role: 'driver_admin', companyId: h.ids.companyA, isActive: false },
    { password: false },
  );

  // Seeds: the foreign rows really are company B; studentA rides routeA,
  // which the driver_admin does not drive.
  const [pb] = await h.db.select().from(users).where(eq(users.id, h.ids.parentB));
  expect(pb.companyId).toBe(h.ids.companyB);
  const [sb] = await h.db.select().from(students).where(eq(students.id, h.ids.studentB));
  expect(sb.companyId).toBe(h.ids.companyB);
  const [da] = await h.db.select().from(users).where(eq(users.id, h.ids.driverAdminA));
  expect({ role: da.role, companyId: da.companyId }).toEqual({ role: 'driver_admin', companyId: h.ids.companyA });
  const [sa] = await h.db.select().from(students).where(eq(students.id, h.ids.studentA));
  expect(sa.companyId).toBe(h.ids.companyA);
  const [ra] = await h.db.select().from(routes).where(eq(routes.id, h.ids.routeA));
  expect(sa.routeId).toBe(h.ids.routeA);
  expect(ra.driverId).not.toBe(h.ids.driverAdminA);

  // 3 logins (MAX_LOGINS_PER_FILE is 8).
  driverAdminA = await h.loginAs('driverAdminA');
  parentA = await h.loginAs('parentA');
  adminA = await h.loginAs('adminA');
});

beforeEach(() => {
  send().mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Q300 contacts', () => {
  it('driver_admin A → GET /api/messages/contacts is 200 with parentA (its route R) and never parentB of company B (red if canAccessMessaging drops driver_admin, or the contacts branch is driver only)', async () => {
    const res = await driverAdminA.get('/api/messages/contacts');
    expect(res.status).toBe(200);
    const contacts = res.body as Contact[];
    const ids = contacts.map(c => c.id);
    expect(ids).toContain(h.ids.parentA);
    expect(ids).not.toContain(h.ids.parentB);
    expect(contacts.every(c => c.role === 'parent')).toBe(true);
  });

  it('parentA → GET /api/messages/contacts lists the driver_admin who drives R (goal 3: getDriversForParent already follows routes.driverId)', async () => {
    const res = await parentA.get('/api/messages/contacts');
    expect(res.status).toBe(200);
    expect((res.body as Contact[]).map(c => c.id)).toContain(h.ids.driverAdminA);
  });

  it('a plain admin → GET /api/messages/contacts is 403 (red if canAccessMessaging lets admin in)', async () => {
    const res = await adminA.get('/api/messages/contacts');
    expect(res.status).toBe(403);
  });
});

describe('Q300 sending', () => {
  it('driver_admin A → parentA about a student on R is 200, the row is saved, and parentA gets a push (red if the send handler\'s related check is driver only)', async () => {
    const res = await driverAdminA.post('/api/messages').send({ recipientId: h.ids.parentA, content: 'Q300 bus is here', studentId: studentR });
    expect(res.status).toBe(200);
    const rows = await h.db.select().from(directMessages).where(eq(directMessages.id, res.body.id));
    expect(rows[0]).toMatchObject({ senderId: h.ids.driverAdminA, recipientId: h.ids.parentA, companyId: h.ids.companyA, studentId: studentR });
    expect(send()).toHaveBeenCalledTimes(1);
    expect(send().mock.calls[0][0]).toEqual([h.ids.parentA]);
  });

  it('driver_admin A with studentA (company A, on routeA it does not drive) → 404 "Student not found", no row (red if the related check skips the route test)', async () => {
    const before = (await h.db.select().from(directMessages).where(eq(directMessages.senderId, h.ids.driverAdminA))).length;
    const res = await driverAdminA.post('/api/messages').send({ recipientId: h.ids.parentA, content: 'Q300 other route', studentId: h.ids.studentA });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Student not found' });
    expect((await h.db.select().from(directMessages).where(eq(directMessages.senderId, h.ids.driverAdminA))).length).toBe(before);
  });

  it('driver_admin A with studentB of company B → 404 "Student not found" (red if student.companyId !== effectiveCompanyId is dropped)', async () => {
    const res = await driverAdminA.post('/api/messages').send({ recipientId: h.ids.parentA, content: 'Q300 other school', studentId: h.ids.studentB });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Student not found' });
  });

  it('a plain admin → POST /api/messages is 403 (red if canAccessMessaging lets admin in)', async () => {
    const res = await adminA.post('/api/messages').send({ recipientId: h.ids.parentA, content: 'Q300 admin' });
    expect(res.status).toBe(403);
    expect(send()).not.toHaveBeenCalled();
  });

  it('parentA → driver_admin A is 200 and the push fence keeps the driver_admin (red if the fence role list drops driver_admin)', async () => {
    const fence = vi.spyOn(storage, 'filterPushRecipients');
    const res = await parentA.post('/api/messages').send({ recipientId: h.ids.driverAdminA, content: 'Q300 thanks', studentId: studentR });
    expect(res.status).toBe(200);
    expect(fence).toHaveBeenCalledTimes(1);
    expect(await fence.mock.results[0].value).toEqual([h.ids.driverAdminA]);
    expect(send()).toHaveBeenCalledTimes(1);
    expect(send().mock.calls[0][0]).toEqual([h.ids.driverAdminA]);
  });

  it('driver_admin A reads the thread with parentA (conversations + conversation are 200 and show both messages)', async () => {
    const list = await driverAdminA.get('/api/messages/conversations');
    expect(list.status).toBe(200);
    expect((list.body as Array<{ recipientId: string }>).map(c => c.recipientId)).toContain(h.ids.parentA);
    const conv = await driverAdminA.get(`/api/messages/conversation/${h.ids.parentA}`);
    expect(conv.status).toBe(200);
    const contents = (conv.body as Array<{ content: string }>).map(m => m.content);
    expect(contents).toEqual(expect.arrayContaining(['Q300 bus is here', 'Q300 thanks']));
  });
});

describe('Q300 push fence', () => {
  it('X-1: filterPushRecipients([driver_admin A], companyB) → [] while driverB is kept for companyB (red if the fence\'s users.companyId = companyId clause is dropped for a non-parent)', async () => {
    expect(await storage.filterPushRecipients([h.ids.driverAdminA, h.ids.driverB], h.ids.companyB)).toEqual([h.ids.driverB]);
  });

  it('company A: an active driver_admin is kept, a plain admin and an inactive driver_admin are dropped (red if the role list drops driver_admin, or admits admin, or the isActive clause is dropped)', async () => {
    const kept = await storage.filterPushRecipients([h.ids.driverAdminA, h.ids.adminA, inactiveDriverAdminA, h.ids.master], h.ids.companyA);
    expect(kept).toEqual([h.ids.driverAdminA]);
  });
});
