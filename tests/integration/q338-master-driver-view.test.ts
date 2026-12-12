// Q338 (Q315): `?view=driver` gives the driver branch only to a plain driver
// and a Driver + Admin (wantsDriverView). A master impersonating a school who
// sends the marker keeps the ADMIN branch: the school's tasks, not "tasks
// assigned to me" (a master has none). Real HTTP + real Postgres; a foreign
// task in school B is seeded so the admin branch's scope is visible. 1 login.
import { describe, it, expect, beforeAll } from 'vitest';
import { driverTasks } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let master: Agent;
let taskA: string;
let taskB: string;

const task = async (companyId: string, assignedToId: string, assignedById: string, title: string): Promise<string> =>
  (await h.db.insert(driverTasks).values({ companyId, title, assignedToId, assignedById }).returning({ id: driverTasks.id }))[0].id;

beforeAll(async () => {
  taskA = await task(h.ids.companyA, h.ids.driverA, h.ids.adminA, 'Q338 task in A');
  taskB = await task(h.ids.companyB, h.ids.driverB, h.ids.adminB, 'Q338 task in B');

  master = await h.loginAs('master');
  const imp = await master.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({});
  expect(imp.status).toBe(200);
  const me = await master.get('/api/auth/user');
  expect(me.body).toMatchObject({ role: 'master_admin', companyId: h.ids.companyA, _masterAdminImpersonating: true });
});

describe('Q338 an impersonating master ignores ?view=driver', () => {
  it("GET /api/driver-tasks?view=driver as a master impersonating A → the admin branch: A's task, never B's (red if wantsDriverView gives the driver branch to an impersonating master)", async () => {
    const res = await master.get('/api/driver-tasks?view=driver');
    expect(res.status).toBe(200);
    const ids = (res.body as Array<{ id: string }>).map((t) => t.id);
    expect(ids).toContain(taskA);
    expect(ids).not.toContain(taskB);
  });

  it('the same call without the marker gives the same list (the marker changes nothing for a master)', async () => {
    const withMarker = await master.get('/api/driver-tasks?view=driver');
    const without = await master.get('/api/driver-tasks');
    expect(without.status).toBe(200);
    const sort = (b: unknown) => (b as Array<{ id: string }>).map((t) => t.id).sort();
    expect(sort(withMarker.body)).toEqual(sort(without.body));
  });
});
