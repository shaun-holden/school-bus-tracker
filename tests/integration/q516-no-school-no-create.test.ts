// Q516: an account without a school can't create rows, and the caller's own
// bus lookup stays in the caller's school.
//  - The seven creates (routes, schools, buses, vehicle issues, driver tasks,
//    students, admin requests): a caller with no school who is not an
//    unscoped master → 400 "No company assigned", nothing written. A normal
//    admin's create still lands in their school.
//  - getBusByDriverId(…, null): a driver with no school is never given another
//    school's bus that names them as driver, but still finds a no-school bus.
//  - The duplicate-driver 400 names no bus number when the bus is in another
//    school; inside the school the text (with the number) stays.
//  - Q557: a master still creates: unscoped (the row has no school) and acting
//    as company A (the row lands in company A).
// Real HTTP + real Postgres. Logins: 6 (cap 8). Every row made here is removed.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import {
  adminRequests, buses, companies, driverTasks, routes, schools, students, users, vehicleIssues,
} from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser } from './seed';

const h = useIntegrationHarness();

const NO_COMPANY = { message: 'No company assigned' };
const OTHER_BUS_TEXT = 'Driver is already assigned to another bus. Please unassign from that bus first.';

let movedAdmin: Agent;
let noSchoolDriver: Agent;
let adminA: Agent;
let driverA: Agent;
let master: Agent;
let masterAsA: Agent;
let movedAdminId: string;
let noSchoolDriverId: string;
let twoSchoolDriverId: string;
const madeUsers: string[] = [];
const madeBuses: string[] = [];
let staffLimitBefore: number | null = null;

const TABLES = { routes, schools, buses, vehicleIssues, driverTasks, students, adminRequests } as const;
async function counts(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const [k, t] of Object.entries(TABLES)) out[k] = (await h.db.select().from(t as any)).length;
  return out;
}

async function addBus(busNumber: string, companyId: string | null, driverId: string | null): Promise<string> {
  const [row] = await h.db.insert(buses).values({ busNumber, companyId, driverId, capacity: 40, status: 'idle' } as any).returning({ id: buses.id });
  madeBuses.push(row.id);
  return row.id;
}

beforeAll(async () => {
  const [co] = await h.db.select({ n: companies.staffUserLimit }).from(companies).where(eq(companies.id, h.ids.companyA));
  staffLimitBefore = co.n;
  await h.db.update(companies).set({ staffUserLimit: 50 }).where(eq(companies.id, h.ids.companyA));

  movedAdminId = await insertUser({ email: 'q516-moved-admin@sbt.test', firstName: 'A-Moved', lastName: 'Admin', role: 'admin', companyId: h.ids.companyA }, { password: true });
  noSchoolDriverId = await insertUser({ email: 'q516-no-school-driver@sbt.test', firstName: 'A-Loose', lastName: 'Driver', role: 'driver', companyId: h.ids.companyA }, { password: true });
  twoSchoolDriverId = await insertUser({ email: 'q516-two-school-driver@sbt.test', firstName: 'A-Two', lastName: 'Driver', role: 'driver', companyId: h.ids.companyA }, { password: false });
  madeUsers.push(movedAdminId, noSchoolDriverId, twoSchoolDriverId);

  for (const [email, id] of [['q516-moved-admin@sbt.test', movedAdminId], ['q516-no-school-driver@sbt.test', noSchoolDriverId]] as const) {
    const agent = h.anon();
    const res = await h.loginAttempt(email, undefined, agent);
    expect(res.status, `login ${id}`).toBe(200);
    if (id === movedAdminId) movedAdmin = agent; else noSchoolDriver = agent;
  }
  adminA = await h.loginAs('adminA');
  driverA = await h.loginAs('driverA');
  master = await h.loginAs('master');
  masterAsA = await h.loginAs('master');
  expect((await masterAsA.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({})).status).toBe(200);

  // Both move out of their school after signing in (the Q450 case).
  await h.db.update(users).set({ companyId: null }).where(inArray(users.id, [movedAdminId, noSchoolDriverId]));
});

afterAll(async () => {
  if (madeBuses.length) await h.db.delete(buses).where(inArray(buses.id, madeBuses));
  await h.db.delete(vehicleIssues).where(eq(vehicleIssues.description, 'Q516 low tire'));
  await h.db.delete(driverTasks).where(eq(driverTasks.title, 'Q516 task'));
  await h.db.delete(adminRequests).where(eq(adminRequests.title, 'Q516 request'));
  await h.db.delete(students).where(eq(students.firstName, 'Qsixteen'));
  await h.db.delete(schools).where(eq(schools.name, 'Q516 School'));
  await h.db.delete(routes).where(eq(routes.name, 'Q516 Route'));
  await h.db.delete(buses).where(eq(buses.busNumber, 'Q516-OK'));
  if (madeUsers.length) await h.db.delete(users).where(inArray(users.id, madeUsers));
  await h.db.update(companies).set({ staffUserLimit: staffLimitBefore }).where(eq(companies.id, h.ids.companyA));
});

const CREATES: { label: string; path: string; body: () => Record<string, unknown>; table: keyof typeof TABLES; driver?: boolean }[] = [
  { label: 'POST /api/routes', path: '/api/routes', body: () => ({ name: 'Q516 Route' }), table: 'routes' },
  { label: 'POST /api/schools', path: '/api/schools', body: () => ({ name: 'Q516 School', address: '16 Q516 Way' }), table: 'schools' },
  { label: 'POST /api/buses', path: '/api/buses', body: () => ({ busNumber: 'Q516-OK', capacity: 40 }), table: 'buses' },
  { label: 'POST /api/driver-tasks', path: '/api/driver-tasks', body: () => ({ title: 'Q516 task', description: 'Q516 check mirrors', assignedToId: h.ids.driverA, priority: 'normal' }), table: 'driverTasks' },
  { label: 'POST /api/students', path: '/api/students', body: () => ({ firstName: 'Qsixteen', lastName: 'Kid', grade: '3' }), table: 'students' },
  { label: 'POST /api/admin-requests', path: '/api/admin-requests', body: () => ({ title: 'Q516 request', description: 'Q516 please check' }), table: 'adminRequests' },
  { label: 'POST /api/vehicle-issues', path: '/api/vehicle-issues', body: () => ({ busId: h.ids.busA, issueType: 'Tire', description: 'Q516 low tire', severity: 'normal' }), table: 'vehicleIssues', driver: true },
];

describe('Q516 a caller with no school creates nothing', () => {
  it('pre-check: both callers have no school now', async () => {
    const rows = await h.db.select({ id: users.id, companyId: users.companyId }).from(users).where(inArray(users.id, [movedAdminId, noSchoolDriverId]));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.companyId === null)).toBe(true);
  });

  it.each(CREATES.map((c) => [c.label, c] as const))('%s → 400 No company assigned, no row made (red if the check is taken out of this create)', async (_l, c) => {
    const before = await counts();
    const res = await (c.driver ? noSchoolDriver : movedAdmin).post(c.path).send(c.body());
    expect(res.status, res.text.slice(0, 160)).toBe(400);
    expect(res.body).toEqual(NO_COMPANY);
    expect(await counts()).toEqual(before);
  });

  it.each(CREATES.map((c) => [c.label, c] as const))('%s by company A\'s own caller still works and lands in company A', async (_l, c) => {
    const before = await counts();
    const res = await (c.driver ? driverA : adminA).post(c.path).send(c.body());
    expect(res.status, res.text.slice(0, 160)).toBeGreaterThanOrEqual(200);
    expect(res.status).toBeLessThan(300);
    expect((await counts())[c.table]).toBe(before[c.table] + 1);
    const [row] = await h.db.select().from(TABLES[c.table] as any).where(eq((TABLES[c.table] as any).id, res.body.id));
    expect((row as { companyId: string | null }).companyId).toBe(h.ids.companyA);
  });
});

describe('Q557 a master still creates', () => {
  const ADMIN_CREATES = CREATES.filter((c) => !c.driver);
  const MASTERS = [
    { who: 'an unscoped master', tag: 'M', agent: () => master, companyId: () => null },
    { who: 'a master acting as company A', tag: 'MA', agent: () => masterAsA, companyId: () => h.ids.companyA },
  ];
  // An unscoped master's task has no school, so no driver is in it (404
  // "Driver not found", the Q40 rule): that one is left out on purpose.
  const CASES = MASTERS.flatMap((m) => ADMIN_CREATES
    .filter((c) => !(m.tag === 'M' && c.table === 'driverTasks'))
    .map((c) => [`${m.who}: ${c.label}`, m, c] as const));

  it.each(CASES)('%s → created, in the right school (red if the no-school check also stops masters)', async (_l, m, c) => {
    const before = await counts();
    // Bus numbers are unique: each master makes its own.
    const body = c.table === 'buses' ? { ...c.body(), busNumber: `Q516-OK-${m.tag}` } : c.body();
    const res = await m.agent().post(c.path).send(body);
    expect(res.status, res.text.slice(0, 160)).toBeGreaterThanOrEqual(200);
    expect(res.status).toBeLessThan(300);
    expect(res.body).not.toEqual(NO_COMPANY);
    if (c.table === 'buses') madeBuses.push(res.body.id);
    expect((await counts())[c.table]).toBe(before[c.table] + 1);
    const [row] = await h.db.select().from(TABLES[c.table] as any).where(eq((TABLES[c.table] as any).id, res.body.id));
    expect((row as { companyId: string | null }).companyId).toBe(m.companyId());
  });
});

describe('Q516 the caller\'s own bus stays in the caller\'s school', () => {
  let busBId: string;

  it('pre-check: a company B bus names the no-school driver as its driver', async () => {
    busBId = await addBus('B-Q516', h.ids.companyB, noSchoolDriverId);
    const [row] = await h.db.select().from(buses).where(eq(buses.id, busBId));
    expect(row).toMatchObject({ companyId: h.ids.companyB, driverId: noSchoolDriverId, status: 'idle' });
  });

  it('the driver with no school is not given company B\'s bus: 404, and that bus is untouched (red if null means any school)', async () => {
    const [before] = await h.db.select().from(buses).where(eq(buses.id, busBId));
    const res = await noSchoolDriver.post('/api/driver/deactivate-bus').send({});
    expect(res.status).toBe(404);
    expect(res.text).not.toContain('B-Q516');
    const [after] = await h.db.select().from(buses).where(eq(buses.id, busBId));
    expect(after.lastUpdated).toEqual(before.lastUpdated);
  });

  it('the same driver still finds a bus with no school', async () => {
    const looseId = await addBus('N-Q516', null, noSchoolDriverId);
    const res = await noSchoolDriver.post('/api/driver/deactivate-bus').send({});
    expect(res.status).toBe(200);
    expect(res.body.bus.id).toBe(looseId);
  });
});

describe('Q516 the duplicate-driver 400 names no other school\'s bus', () => {
  it('POST /api/buses: the driver is on a company B bus → the plain text, no number, no bus (red if the number is put back)', async () => {
    await addBus('B-Q516-DUP', h.ids.companyB, twoSchoolDriverId);
    const res = await adminA.post('/api/buses').send({ busNumber: 'A-Q516-NEW', capacity: 40, driverId: twoSchoolDriverId });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: OTHER_BUS_TEXT });
    expect(res.text).not.toContain('B-Q516-DUP');
    expect((await h.db.select().from(buses).where(eq(buses.busNumber, 'A-Q516-NEW')))).toHaveLength(0);
  });

  it('PATCH /api/buses/:id: the same → the plain text, busA keeps its driver', async () => {
    const [before] = await h.db.select().from(buses).where(eq(buses.id, h.ids.busA));
    const res = await adminA.patch(`/api/buses/${h.ids.busA}`).send({ driverId: twoSchoolDriverId });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: OTHER_BUS_TEXT });
    expect(res.text).not.toContain('B-Q516-DUP');
    const [after] = await h.db.select().from(buses).where(eq(buses.id, h.ids.busA));
    expect(after.driverId).toBe(before.driverId);
  });

  it('inside the school the text still names the bus', async () => {
    const [busA] = await h.db.select().from(buses).where(eq(buses.id, h.ids.busA));
    const res = await adminA.post('/api/buses').send({ busNumber: 'A-Q516-NEW', capacity: 40, driverId: busA.driverId });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(`Driver is already assigned to Bus #${busA.busNumber}. Please unassign from that bus first.`);
    expect(res.body.conflictingBus).toEqual({ id: busA.id, busNumber: busA.busNumber });
  });
});
