// Q515: office forms answer bad input with a clear 400 instead of a 500, and
// nothing is written; a good body works as before. (Change 6, the plain
// driver's school list, was left out of Q515.)
//  - POST /api/routes/:routeId/stops, POST /api/schools: a body the schema
//    refuses → 400 (safeIssues).
//  - POST /api/drivers, PATCH /api/drivers/:id, PUT /api/driver/profile: a
//    date that isn't a date → 400 "Enter a valid date"; empty dates still work.
//  - POST /api/admin-requests: blank or overlong title/description, or an
//    unknown priority → 400.
//  - POST /api/employees/invite: a bad email or a non-text name → its own 400.
//  - GET /api/master-admin/companies/status/:status: an unknown one → 400.
//  - Q557: no 400 repeats the value that was typed.
// Real HTTP + real Postgres. Logins: 3 (cap 8). Changed rows are put back.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { adminRequests, companies, routeStops, schools, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let admin: Agent;
let driver: Agent;
let master: Agent;
let driverBefore: typeof users.$inferSelect;
let driverA2Before: typeof users.$inferSelect;
let staffLimitBefore: number | null = null;

const count = async (t: typeof routeStops | typeof schools | typeof adminRequests | typeof users) =>
  (await h.db.select().from(t as any)).length;

beforeAll(async () => {
  admin = await h.loginAs('adminA');
  driver = await h.loginAs('driverA');
  master = await h.loginAs('master');
  [driverBefore] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
  [driverA2Before] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA2));
  // Company A is at its staff cap in the seed; lift it for this file so the
  // driver and invite writes reach their input checks (put back in afterAll).
  const [co] = await h.db.select({ n: companies.staffUserLimit }).from(companies).where(eq(companies.id, h.ids.companyA));
  staffLimitBefore = co.n;
  await h.db.update(companies).set({ staffUserLimit: 50 }).where(eq(companies.id, h.ids.companyA));
});

afterAll(async () => {
  await h.db.update(companies).set({ staffUserLimit: staffLimitBefore }).where(eq(companies.id, h.ids.companyA));
  await h.db.update(users).set({ dateOfBirth: driverBefore.dateOfBirth }).where(eq(users.id, h.ids.driverA));
  await h.db.update(users).set({ hireDate: driverA2Before.hireDate }).where(eq(users.id, h.ids.driverA2));
});

describe('Q515 route stops and schools: a refused body is a 400', () => {
  it('POST /api/routes/:routeId/stops: a number for the name → 400, no stop added; a good stop is added (red if the 400 is taken out)', async () => {
    const before = await count(routeStops);
    const bad = await admin.post(`/api/routes/${h.ids.routeA}/stops`).send({ name: 515, address: '515 Test St', order: 9 });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe('Invalid stop data');
    expect(Array.isArray(bad.body.details)).toBe(true);
    expect(await count(routeStops)).toBe(before);
    const good = await admin.post(`/api/routes/${h.ids.routeA}/stops`).send({ name: 'A-Q515-Stop', address: '515 Test St', order: 9 });
    expect(good.status).toBe(200);
    expect(await count(routeStops)).toBe(before + 1);
  });

  it('POST /api/schools: an empty body → 400, no school added; a good school is added', async () => {
    const before = await count(schools);
    const bad = await admin.post('/api/schools').send({});
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe('Invalid school data');
    expect(await count(schools)).toBe(before);
    const good = await admin.post('/api/schools').send({ name: 'A-Q515-School', address: '515 School Rd' });
    expect(good.status).toBe(200);
    expect(await count(schools)).toBe(before + 1);
  });
});

describe('Q515 driver dates: a date that is not a date is a 400', () => {
  it('POST /api/drivers: licence expiry "not a date" → 400 Enter a valid date, no user added (red if bad dates get through)', async () => {
    const before = await count(users);
    const bad = await admin.post('/api/drivers').send({ firstName: 'A-Q515', lastName: 'Driver', email: 'q515-new-driver@sbt.test', licenseExpiryDate: 'Q515-NOTADATE' });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ message: 'Enter a valid date' });
    expect(await count(users)).toBe(before);
  });

  it('POST /api/drivers: an empty licence expiry still works', async () => {
    const before = await count(users);
    const good = await admin.post('/api/drivers').send({ firstName: 'A-Q515', lastName: 'Driver', email: 'q515-new-driver@sbt.test', licenseExpiryDate: '' });
    expect(good.status).toBe(200);
    expect(await count(users)).toBe(before + 1);
  });

  it('PATCH /api/drivers/:id: hire date "not a date" → 400, the row unchanged; a real date saves', async () => {
    const bad = await admin.patch(`/api/drivers/${h.ids.driverA2}`).send({ hireDate: 'Q515-NOTADATE' });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ message: 'Enter a valid date' });
    const [same] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA2));
    expect(same.hireDate).toEqual(driverA2Before.hireDate);
    const good = await admin.patch(`/api/drivers/${h.ids.driverA2}`).send({ hireDate: '2026-01-05' });
    expect(good.status).toBe(200);
    const [after] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA2));
    expect(after.hireDate).not.toBeNull();
  });

  it('PUT /api/driver/profile: birth date "not a date" → 400, the row unchanged; an empty one still works', async () => {
    const bad = await driver.put('/api/driver/profile').send({ dateOfBirth: 'Q515-NOTADATE' });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ message: 'Enter a valid date' });
    const [same] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA));
    expect(same.dateOfBirth).toEqual(driverBefore.dateOfBirth);
    const good = await driver.put('/api/driver/profile').send({ dateOfBirth: '' });
    expect(good.status).toBe(200);
  });
});

describe('Q515 admin requests', () => {
  const body = (over: Record<string, unknown> = {}) => ({ title: 'Q515 request', description: 'Q515 please check', priority: 'high', driverId: h.ids.driverA, ...over });

  it.each([
    ['a blank title', { title: '   ' }],
    ['a 201-character title', { title: 'x'.repeat(201) }],
    ['a blank description', { description: '' }],
    ['a 5,001-character description', { description: 'x'.repeat(5001) }],
    ['an unknown priority', { priority: 'urgent' }],
    ['a number for the title', { title: 515 }],
  ] as const)('%s → 400, no request added (red if the check is taken out)', async (_label, over) => {
    const before = await count(adminRequests);
    const res = await admin.post('/api/admin-requests').send(body(over));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Invalid request data');
    expect(await count(adminRequests)).toBe(before);
  });

  it('a good request (200 and 5,000 characters, no priority) is added with priority medium', async () => {
    const res = await admin.post('/api/admin-requests').send({ title: 't'.repeat(200), description: 'd'.repeat(5000), driverId: h.ids.driverA });
    expect(res.status).toBe(201);
    const [row] = await h.db.select().from(adminRequests).where(eq(adminRequests.id, res.body.id));
    expect(row).toMatchObject({ priority: 'medium', status: 'pending', companyId: h.ids.companyA });
  });
});

describe('Q515 employee invite', () => {
  const MESSAGE = 'firstName, lastName, email, and role (driver or admin) are required';

  it.each([
    ['a bad email', { email: 'q515-not-an-email' }],
    ['a number for the first name', { firstName: 515 }],
    ['an object for the last name', { lastName: { x: 1 } }],
  ] as const)('%s → its 400, no user made (red if the check is taken out)', async (_label, over) => {
    const before = await count(users);
    const res = await admin.post('/api/employees/invite').send({ firstName: 'A-Q515', lastName: 'Invite', email: 'q515-invite@sbt.test', role: 'driver', ...over });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: MESSAGE });
    expect(await count(users)).toBe(before);
  });

  it('a good invite still makes the user', async () => {
    const before = await count(users);
    const res = await admin.post('/api/employees/invite').send({ firstName: 'A-Q515', lastName: 'Invite', email: 'q515-invite@sbt.test', role: 'driver' });
    expect(res.status).toBe(200);
    expect(await count(users)).toBe(before + 1);
  });
});

describe('Q515 companies by status (master)', () => {
  it('an unknown status → 400 Unknown status; a real one → 200', async () => {
    const bad = await master.get('/api/master-admin/companies/status/q515-nope');
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ message: 'Unknown status' });
    const good = await master.get('/api/master-admin/companies/status/suspended');
    expect(good.status).toBe(200);
    expect((good.body as { id: string }[]).map((c) => c.id)).toContain(h.ids.companyD);
  });
});

describe('Q557 no 400 repeats what was typed', () => {
  // Each bad value carries a marker; the 400's whole text must not hold it.
  const MARK = 'q557echo';
  const CASES: [string, () => Promise<{ status: number; text: string }>][] = [
    ['POST /api/routes/:routeId/stops (a text order)', () => admin.post(`/api/routes/${h.ids.routeA}/stops`).send({ name: 515, address: `${MARK}-addr`, order: `${MARK}-order` })],
    ['POST /api/schools (an object for the name, no address)', () => admin.post('/api/schools').send({ name: { x: `${MARK}-school` } })],
    ['POST /api/drivers (a bad date)', () => admin.post('/api/drivers').send({ firstName: 'A-Q557', lastName: 'Driver', email: 'q557-echo-driver@sbt.test', licenseExpiryDate: `${MARK}-date` })],
    ['PATCH /api/drivers/:id (a bad date)', () => admin.patch(`/api/drivers/${h.ids.driverA2}`).send({ hireDate: `${MARK}-date` })],
    ['PUT /api/driver/profile (a bad date)', () => driver.put('/api/driver/profile').send({ dateOfBirth: `${MARK}-date` })],
    ['POST /api/admin-requests (an unknown priority)', () => admin.post('/api/admin-requests').send({ title: 'Q557 request', description: 'Q557 check', priority: `${MARK}-priority`, driverId: h.ids.driverA })],
    ['POST /api/admin-requests (an overlong title)', () => admin.post('/api/admin-requests').send({ title: `${MARK}-`.repeat(30), description: 'Q557 check', driverId: h.ids.driverA })],
    ['POST /api/employees/invite (a bad email)', () => admin.post('/api/employees/invite').send({ firstName: 'A-Q557', lastName: 'Invite', email: `${MARK}-email`, role: 'driver' })],
    ['GET /api/master-admin/companies/status/:status (unknown)', () => master.get(`/api/master-admin/companies/status/${MARK}-status`)],
  ];

  it.each(CASES)('%s → 400 without the typed value', async (_label, send) => {
    const res = await send();
    expect(res.status).toBe(400);
    expect(res.text.toLowerCase()).not.toContain(MARK);
  });
});
