// Q541: three small office fixes on the server.
//  - Q518 POST /api/drivers: first and last name must be text that isn't
//    blank → else 400 "First and last name are required", nothing written.
//  - Q523 getBusByDriverId: a fixed order (bus number, then id) in every
//    branch, so a driver wrongly on two buses always gets the same one.
//  - Q525 GET /api/company-users: only id, firstName, lastName, email, role
//    and isActive (what the team card reads), still only the school's people.
// Real HTTP + real Postgres. Logins: 2 (cap 8). Rows made here are removed.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray, like } from 'drizzle-orm';
import { buses, companies, users } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser } from './seed';

const h = useIntegrationHarness();
const NAME_MESSAGE = { message: 'First and last name are required' };

let admin: Agent;
let twoBusDriver: Agent;
let twoBusDriverId: string;
let staffLimitBefore: number | null = null;
const madeBuses: string[] = [];

const userCount = async () => (await h.db.select({ id: users.id }).from(users)).length;
async function addBus(busNumber: string, companyId: string | null): Promise<string> {
  const [row] = await h.db.insert(buses).values({ busNumber, companyId, driverId: twoBusDriverId, capacity: 40, status: 'idle' } as any).returning({ id: buses.id });
  madeBuses.push(row.id);
  return row.id;
}
async function clearBuses() {
  if (madeBuses.length) await h.db.delete(buses).where(inArray(buses.id, madeBuses.splice(0)));
}

beforeAll(async () => {
  const [co] = await h.db.select({ n: companies.staffUserLimit }).from(companies).where(eq(companies.id, h.ids.companyA));
  staffLimitBefore = co.n;
  await h.db.update(companies).set({ staffUserLimit: 50 }).where(eq(companies.id, h.ids.companyA));
  twoBusDriverId = await insertUser({ email: 'q541-two-bus-driver@sbt.test', firstName: 'A-Two', lastName: 'Buses', role: 'driver', companyId: h.ids.companyA }, { password: true });
  admin = await h.loginAs('adminA');
  twoBusDriver = h.anon();
  expect((await h.loginAttempt('q541-two-bus-driver@sbt.test', undefined, twoBusDriver)).status).toBe(200);
});

afterAll(async () => {
  await clearBuses();
  await h.db.delete(users).where(like(users.email, 'q541-%'));
  await h.db.update(companies).set({ staffUserLimit: staffLimitBefore }).where(eq(companies.id, h.ids.companyA));
});

describe('Q518 POST /api/drivers needs a first and last name', () => {
  const body = (over: Record<string, unknown>) => ({ firstName: 'A-Q541', lastName: 'Driver', email: 'q541-new-driver@sbt.test', ...over });

  it.each([
    ['a blank first name', { firstName: '' }],
    ['a first name of only spaces', { firstName: '   ' }],
    ['no last name', { lastName: undefined }],
    ['a number for the first name', { firstName: 541 }],
    ['an object for the last name', { lastName: { x: 1 } }],
  ] as const)('%s → 400, no user made (red if the name check is taken out)', async (_l, over) => {
    const before = await userCount();
    const res = await admin.post('/api/drivers').send(body(over));
    expect(res.status).toBe(400);
    expect(res.body).toEqual(NAME_MESSAGE);
    expect(await userCount()).toBe(before);
    expect(await h.db.select().from(users).where(eq(users.email, 'q541-new-driver@sbt.test'))).toHaveLength(0);
  });

  it('a normal driver is made as today', async () => {
    const before = await userCount();
    const res = await admin.post('/api/drivers').send(body({}));
    expect(res.status).toBe(200);
    expect(await userCount()).toBe(before + 1);
    const [row] = await h.db.select().from(users).where(eq(users.email, 'q541-new-driver@sbt.test'));
    expect(row).toMatchObject({ firstName: 'A-Q541', lastName: 'Driver', role: 'driver', companyId: h.ids.companyA });
  });
});

describe('Q523 a driver on two buses always gets the lower bus number', () => {
  for (const order of [['A-Q541-1', 'A-Q541-2'], ['A-Q541-2', 'A-Q541-1']] as const) {
    it(`rows written ${order.join(' then ')}: the own-bus lookup gives A-Q541-1 each time (red if the order is taken out)`, async () => {
      await clearBuses();
      for (const n of order) await addBus(n, h.ids.companyA);
      for (let i = 0; i < 3; i++) {
        const res = await twoBusDriver.post('/api/driver/deactivate-bus').send({});
        expect(res.status).toBe(200);
        expect(res.body.bus.busNumber).toBe('A-Q541-1');
      }
      expect((await storage.getBusByDriverId(twoBusDriverId))?.busNumber).toBe('A-Q541-1');
      expect((await storage.getBusByDriverId(twoBusDriverId, h.ids.companyA))?.busNumber).toBe('A-Q541-1');
    });

    it(`rows with no school written ${order.join(' then ')}: the no-school lookup gives A-Q541-1`, async () => {
      await clearBuses();
      for (const n of order) await addBus(n, null);
      expect((await storage.getBusByDriverId(twoBusDriverId, null))?.busNumber).toBe('A-Q541-1');
    });
  }
});

describe('Q525 GET /api/company-users sends a short row', () => {
  it('pre-check: company B\'s admin is in the database', async () => {
    const rows = await h.db.select().from(users).where(eq(users.id, h.ids.adminB));
    expect(rows).toHaveLength(1);
    expect(rows[0].companyId).toBe(h.ids.companyB);
  });

  it('exactly id, firstName, lastName, email, role and isActive (red if the whole user row is sent again)', async () => {
    const res = await admin.get('/api/company-users');
    expect(res.status).toBe(200);
    const rows = res.body as Record<string, unknown>[];
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(Object.keys(r).sort()).toEqual(['email', 'firstName', 'id', 'isActive', 'lastName', 'role']);
  });

  it('still the school\'s own people, and no one from company B', async () => {
    const ids = ((await admin.get('/api/company-users')).body as { id: string }[]).map((r) => r.id);
    expect(ids).toContain(h.ids.adminA);
    expect(ids).toContain(h.ids.driverA);
    for (const b of [h.ids.adminB, h.ids.driverB, h.ids.parentB]) expect(ids).not.toContain(b);
  });
});
