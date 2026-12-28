// Q573 + Q572: a bus number is unique per school, not across all schools.
// Two schools may each have bus "Q573-12"; a second one in the same school is
// refused with 409 on add and on edit (also when two requests race); a
// school's bus delete looks only at its own school's active routes. Buses
// without a school stay unique among themselves. Real HTTP + real Postgres;
// each title names the rule whose deletion turns it red. The other school's
// row is seeded first and shown to be there. Logins: 4 (cap 8).
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { buses, routes, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser } from './seed';
import { storage } from '../../server/storage';

const h = useIntegrationHarness();

let adminA: Agent;
let adminB: Agent;
let master: Agent; // unscoped (no school)
let masterAsA: Agent; // impersonating school A

const N12 = 'Q573-12';
const busesNamed = async (busNumber: string) => h.db.select().from(buses).where(eq(buses.busNumber, busNumber));
const listNumbers = async (agent: Agent) => {
  const res = await agent.get('/api/buses');
  expect(res.status).toBe(200);
  return (res.body as Array<{ busNumber: string; companyId: string | null }>);
};

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
  adminB = await h.loginAs('adminB');
  master = await h.loginAs('master');
  masterAsA = await h.loginAs('master');
  expect((await masterAsA.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({})).status).toBe(200);
});

describe('Q573 adding a bus: the number is unique per school', () => {
  it('pre-check: company B adds bus Q573-12 first, and it is there', async () => {
    const res = await adminB.post('/api/buses').send({ busNumber: N12 });
    expect(res.status, res.text.slice(0, 160)).toBe(201);
    expect((await busesNamed(N12)).map((b) => b.companyId)).toEqual([h.ids.companyB]);
  });

  it('company A adds its own Q573-12 too: 201; each list shows only its own (red if the number lookup is not held to the school)', async () => {
    const res = await adminA.post('/api/buses').send({ busNumber: N12 });
    expect(res.status, res.text.slice(0, 160)).toBe(201);
    expect((await busesNamed(N12)).map((b) => b.companyId).sort()).toEqual([h.ids.companyA, h.ids.companyB].sort());
    const a = (await listNumbers(adminA)).filter((b) => b.busNumber === N12);
    const b = (await listNumbers(adminB)).filter((x) => x.busNumber === N12);
    expect(a.map((x) => x.companyId)).toEqual([h.ids.companyA]);
    expect(b.map((x) => x.companyId)).toEqual([h.ids.companyB]);
  });

  it('a second Q573-12 in company A: 409 "Bus number already exists", no row added', async () => {
    const res = await adminA.post('/api/buses').send({ busNumber: N12 });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Bus number already exists');
    expect(await busesNamed(N12)).toHaveLength(2);
  });

  it('two adds of one new number in company A at the same time: one 201, one 409, one row', async () => {
    const n = 'Q573-RACE';
    const [r1, r2] = await Promise.all([
      adminA.post('/api/buses').send({ busNumber: n }),
      adminA.post('/api/buses').send({ busNumber: n }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    expect(await busesNamed(n)).toHaveLength(1);
  });

  it('an add whose pre-check misses a bus added a moment before (a race): the database refuses it and the answer is still 409, no row added (red if the 23505 answer is taken out of the create)', async () => {
    // The other add landed between this add's pre-check and its insert.
    const spy = vi.spyOn(storage, 'getBusByNumber').mockResolvedValueOnce(undefined);
    try {
      const res = await adminA.post('/api/buses').send({ busNumber: N12 });
      expect(spy).toHaveBeenCalled();
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Bus number already exists');
    } finally {
      spy.mockRestore();
    }
    expect(await busesNamed(N12)).toHaveLength(2);
  });

  it('the master acting as school A: Q573-12 is refused (409), a new number lands in school A', async () => {
    expect((await masterAsA.post('/api/buses').send({ busNumber: N12 })).status).toBe(409);
    const res = await masterAsA.post('/api/buses').send({ busNumber: 'Q573-M1' });
    expect(res.status, res.text.slice(0, 160)).toBe(201);
    expect((await busesNamed('Q573-M1')).map((b) => b.companyId)).toEqual([h.ids.companyA]);
  });

  it('two buses without a school with one number: the second is refused (409), one row', async () => {
    const n = 'Q573-NOSCHOOL';
    const first = await master.post('/api/buses').send({ busNumber: n });
    expect(first.status, first.text.slice(0, 160)).toBe(201);
    expect((await master.post('/api/buses').send({ busNumber: n })).status).toBe(409);
    const rows = await h.db.select().from(buses).where(and(eq(buses.busNumber, n), isNull(buses.companyId)));
    expect(rows).toHaveLength(1);
  });
});

describe('Q573 editing a bus number: unique per school', () => {
  let busX = ''; // company A's bus being edited
  let busL = ''; // company A's bus holding routeA's link
  let driverQ = '';

  it('pre-check: company B has bus Q573-B-ONLY; company A has Q573-X and Q573-L (Q573-L linked to routeA)', async () => {
    const [b] = await h.db.insert(buses).values({ companyId: h.ids.companyB, busNumber: 'Q573-B-ONLY' }).returning({ id: buses.id });
    expect(b.id).toBeTruthy();
    const rows = await h.db.insert(buses).values([
      { companyId: h.ids.companyA, busNumber: 'Q573-X' },
      { companyId: h.ids.companyA, busNumber: 'Q573-L', currentRouteId: h.ids.routeA },
    ]).returning({ id: buses.id });
    [busX, busL] = rows.map((r) => r.id);
    // An on-duty A driver on routeA: giving busX this driver would move routeA's link.
    driverQ = await insertUser({ email: 'q573-driver@sbt.test', firstName: 'Q573-Driver', lastName: 'Seed', role: 'driver', companyId: h.ids.companyA, isOnDuty: true, assignedRouteId: h.ids.routeA }, { password: false });
    const [d] = await h.db.select().from(users).where(eq(users.id, driverQ));
    expect(d).toMatchObject({ isOnDuty: true, assignedRouteId: h.ids.routeA });
  });

  it('company A changes Q573-X to a number only company B has: 200', async () => {
    const res = await adminA.patch(`/api/buses/${busX}`).send({ busNumber: 'Q573-B-ONLY' });
    expect(res.status, res.text.slice(0, 160)).toBe(200);
    expect(res.body.busNumber).toBe('Q573-B-ONLY');
  });

  it('to a number company A already has: 409, nothing changed, route links too (red if the PATCH number check is taken out)', async () => {
    const res = await adminA.patch(`/api/buses/${busX}`).send({ busNumber: 'Q573-L', driverId: driverQ });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Bus number already exists');
    const [x] = await h.db.select().from(buses).where(eq(buses.id, busX));
    const [l] = await h.db.select().from(buses).where(eq(buses.id, busL));
    expect(x).toMatchObject({ busNumber: 'Q573-B-ONLY', driverId: null, currentRouteId: null });
    expect(l).toMatchObject({ busNumber: 'Q573-L', currentRouteId: h.ids.routeA });
  });

  it('its own number again: 200', async () => {
    const res = await adminA.patch(`/api/buses/${busX}`).send({ busNumber: 'Q573-B-ONLY', make: 'Q573' });
    expect(res.status, res.text.slice(0, 160)).toBe(200);
  });

  it('two edits racing: the edit whose check misses the other bus gets 409 from the database refusal, not a 500 (red if the PATCH 23505 answer is taken out)', async () => {
    const spy = vi.spyOn(storage, 'getBusByNumber').mockResolvedValueOnce(undefined);
    try {
      const res = await adminA.patch(`/api/buses/${busX}`).send({ busNumber: 'Q573-L' });
      expect(spy).toHaveBeenCalled();
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Bus number already exists');
    } finally {
      spy.mockRestore();
    }
    const [x] = await h.db.select().from(buses).where(eq(buses.id, busX));
    expect(x.busNumber).toBe('Q573-B-ONLY');
  });

  it('the master acting as school A: a number school A has is 409, nothing changed', async () => {
    expect((await masterAsA.patch(`/api/buses/${busX}`).send({ busNumber: 'Q573-L' })).status).toBe(409);
    const [x] = await h.db.select().from(buses).where(eq(buses.id, busX));
    expect(x.busNumber).toBe('Q573-B-ONLY');
  });
});

describe('Q572 deleting a bus looks only at its own school\'s active routes', () => {
  let busD = '';

  it('pre-check: company A has bus Q573-D; company B has an active route with bus number Q573-D', async () => {
    const [d] = await h.db.insert(buses).values({ companyId: h.ids.companyA, busNumber: 'Q573-D' }).returning({ id: buses.id });
    busD = d.id;
    await h.db.insert(routes).values({ companyId: h.ids.companyB, name: 'B-Route-Q573', busNumber: 'Q573-D', isActive: true });
    const rows = await h.db.select().from(routes).where(eq(routes.busNumber, 'Q573-D'));
    expect(rows.map((r) => [r.companyId, r.isActive])).toEqual([[h.ids.companyB, true]]);
  });

  it('company A deletes its Q573-D: 200, gone (red if the active-route check is not held to the bus\'s school)', async () => {
    const res = await adminA.delete(`/api/buses/${busD}`);
    expect(res.status, res.text.slice(0, 160)).toBe(200);
    expect(await h.db.select().from(buses).where(eq(buses.id, busD))).toHaveLength(0);
  });

  it('control: while company A itself has an active route with that number: 400 as today, still there', async () => {
    const [d] = await h.db.insert(buses).values({ companyId: h.ids.companyA, busNumber: 'Q573-D2' }).returning({ id: buses.id });
    await h.db.insert(routes).values({ companyId: h.ids.companyA, name: 'A-Route-Q573', busNumber: 'Q573-D2', isActive: true });
    const res = await adminA.delete(`/api/buses/${d.id}`);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Bus is associated with active route and cannot be deleted');
    expect(await h.db.select().from(buses).where(eq(buses.id, d.id))).toHaveLength(1);
  });
});
