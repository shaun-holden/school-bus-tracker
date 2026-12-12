// Q339: an admin's student edit that sends back the stored routeId unchanged
// when that route is missing or another school's (the Q323 branch) used to
// clear the route AND the stop and answer 200, silently dropping a NEW stop
// picked in the same save. Now a changed stop is refused with a plain 400
// (never saying which case it was); an unchanged or absent stop is cleared
// as before. Real HTTP + real Postgres. 1 login (MAX_LOGINS_PER_FILE is 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { routes, students } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const MESSAGE = "This student's route no longer exists. Choose a route first, then a stop.";

let adminA: Agent;

const stuRow = async (id: string) => (await h.db.select().from(students).where(eq(students.id, id)))[0];

// A student of school A whose stored route is school B's (the foreign row is
// seeded, so the Q323 branch is reachable: X-1/X-2).
async function insertForeignRouteStudent(firstName: string): Promise<string> {
  const [s] = await h.db.insert(students)
    .values({ companyId: h.ids.companyA, firstName, lastName: 'Q339', parentId: h.ids.parentA, schoolId: h.ids.schoolA, routeId: h.ids.routeB, stopId: h.ids.stopB1 })
    .returning({ id: students.id });
  return s.id;
}

// Old data: a student whose stored route no longer exists. FK triggers are
// off for this one insert only.
async function insertGoneRouteStudent(firstName: string): Promise<string> {
  return await h.db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    const [s] = await tx.insert(students)
      .values({ companyId: h.ids.companyA, firstName, lastName: 'Q339', parentId: h.ids.parentA, schoolId: h.ids.schoolA, routeId: 'q339-no-such-route', stopId: 'q339-no-such-stop' })
      .returning({ id: students.id });
    return s.id;
  });
}

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
});

describe('Q339 student edit: stored route missing or another school\'s', () => {
  it('(a) same route + a NEW stop → 400 with the plain message, student unchanged (red if the "stopId !== existingStudent.stopId" 400 branch is removed)', async () => {
    for (const [id, routeId, stopId] of [
      [await insertForeignRouteStudent('ForeignNewStop'), h.ids.routeB, h.ids.stopB1],
      [await insertGoneRouteStudent('GoneNewStop'), 'q339-no-such-route', 'q339-no-such-stop'],
    ] as const) {
      const res = await adminA.put(`/api/students/${id}`).send({ routeId, stopId: h.ids.stopA1, firstName: 'Changed' });
      expect(res.status, res.text).toBe(400);
      expect(res.body).toEqual({ message: MESSAGE });
      const row = await stuRow(id);
      expect(row.routeId).toBe(routeId);
      expect(row.stopId).toBe(stopId);
      expect(row.firstName).not.toBe('Changed');
    }
    // B's route is untouched.
    const [rb] = await h.db.select().from(routes).where(eq(routes.id, h.ids.routeB));
    expect(rb.companyId).toBe(h.ids.companyB);
  });

  it('(b) same route + the SAME stop → 200, route and stop cleared (Q323 kept; red if the 400 also fires for an unchanged stop)', async () => {
    const foreign = await insertForeignRouteStudent('ForeignSameStop');
    const r1 = await adminA.put(`/api/students/${foreign}`).send({ routeId: h.ids.routeB, stopId: h.ids.stopB1, firstName: 'SavedF' });
    expect(r1.status, r1.text).toBe(200);
    expect(r1.body.routeId).toBeNull();
    expect(r1.body.stopId).toBeNull();
    expect((await stuRow(foreign)).firstName).toBe('SavedF');

    const gone = await insertGoneRouteStudent('GoneSameStop');
    const r2 = await adminA.put(`/api/students/${gone}`).send({ routeId: 'q339-no-such-route', stopId: 'q339-no-such-stop', firstName: 'SavedG' });
    expect(r2.status, r2.text).toBe(200);
    const row = await stuRow(gone);
    expect(row.routeId).toBeNull();
    expect(row.stopId).toBeNull();
    expect(row.firstName).toBe('SavedG');
  });

  it('(c) same route, no stop in the body → 200, route and stop cleared', async () => {
    const id = await insertForeignRouteStudent('ForeignNoStop');
    const res = await adminA.put(`/api/students/${id}`).send({ routeId: h.ids.routeB, firstName: 'SavedC' });
    expect(res.status, res.text).toBe(200);
    const row = await stuRow(id);
    expect(row.routeId).toBeNull();
    expect(row.stopId).toBeNull();
    expect(row.firstName).toBe('SavedC');
  });

  it('(c2) same route, stop sent as null → 200, cleared (null is not a new stop)', async () => {
    const id = await insertForeignRouteStudent('ForeignNullStop');
    const res = await adminA.put(`/api/students/${id}`).send({ routeId: h.ids.routeB, stopId: null });
    expect(res.status, res.text).toBe(200);
    const row = await stuRow(id);
    expect(row.routeId).toBeNull();
    expect(row.stopId).toBeNull();
  });
});
