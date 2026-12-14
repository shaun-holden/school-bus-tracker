// Q360: the new Stop picker in the admin student dialogs sends stopId with
// the chosen routeId. The server must refuse a stop that is on another route
// of the same school (checkStudentForeignKeys: "Stop does not belong to the
// selected route", 400) on both create and edit, and save a stop of the
// chosen route. No HTTP test pinned this before (q339 covers only a missing
// or other-school stored route). Real HTTP + real Postgres. 1 login.
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { routes, routeStops, students } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const MISMATCH = 'Stop does not belong to the selected route';

let adminA: Agent;
let routeX: string; // a second route of school A
let stopX: string; // a stop on routeX

const stuRow = async (id: string) => (await h.db.select().from(students).where(eq(students.id, id)))[0];

beforeAll(async () => {
  const [r] = await h.db.insert(routes).values({ companyId: h.ids.companyA, name: 'Q360-RX', schoolId: h.ids.schoolA }).returning({ id: routes.id });
  routeX = r.id;
  const [s] = await h.db.insert(routeStops).values({ routeId: routeX, name: 'Q360-RX-Stop', address: 'Q360 X St', order: 1 }).returning({ id: routeStops.id });
  stopX = s.id;
  adminA = await h.loginAs('adminA');
});

describe('Q360 student stop must be on the chosen route', () => {
  it('create: route A with a stop of another route → 400 "Stop does not belong to the selected route", nothing saved (red if the stop.routeId !== routeId check is dropped)', async () => {
    const res = await adminA.post('/api/students').send({ firstName: 'Q360', lastName: 'Mismatch', routeId: h.ids.routeA, stopId: stopX });
    expect(res.status, res.text).toBe(400);
    expect(res.body.message).toBe(MISMATCH);
    const rows = await h.db.select({ id: students.id }).from(students).where(eq(students.lastName, 'Mismatch'));
    expect(rows).toHaveLength(0);
  });

  it('create: route A with a stop of route A → 201, saved with that stop', async () => {
    const res = await adminA.post('/api/students').send({ firstName: 'Q360', lastName: 'Match', routeId: h.ids.routeA, stopId: h.ids.stopA1 });
    expect(res.status, res.text).toBe(201);
    const row = await stuRow(res.body.id);
    expect(row.routeId).toBe(h.ids.routeA);
    expect(row.stopId).toBe(h.ids.stopA1);
  });

  it('edit: route A with a stop of another route → 400, student unchanged; then a stop of route A → saved', async () => {
    const created = await adminA.post('/api/students').send({ firstName: 'Q360', lastName: 'Edit', routeId: h.ids.routeA, stopId: null });
    expect(created.status, created.text).toBe(201);
    const id = created.body.id as string;

    const bad = await adminA.put(`/api/students/${id}`).send({ routeId: h.ids.routeA, stopId: stopX });
    expect(bad.status, bad.text).toBe(400);
    expect(bad.body.message).toBe(MISMATCH);
    expect((await stuRow(id)).stopId).toBeNull();

    const good = await adminA.put(`/api/students/${id}`).send({ routeId: h.ids.routeA, stopId: h.ids.stopA1 });
    expect(good.status, good.text).toBe(200);
    const row = await stuRow(id);
    expect(row.routeId).toBe(h.ids.routeA);
    expect(row.stopId).toBe(h.ids.stopA1);
  });
});
