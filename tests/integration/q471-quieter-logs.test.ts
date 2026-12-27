// Q471: the request log never carries a reply (it can hold names or emails),
// only method, path, status and time; and a master starting or stopping
// acting as a school logs one line each with the two ids only. Real HTTP +
// real Postgres. The request-log cases use a second app with the log on (the
// harness app has it off). Each title names what turns it red.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import supertest from 'supertest';
import type { Express } from 'express';
import { eq } from 'drizzle-orm';
import { companies, users } from '@shared/schema';
import { createApp } from '../../server/app';
import { SEED_PASSWORD } from './seed';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let loggedApp: Express;
let master: Agent;
let adminA: Agent;
let secrets: string[] = [];

const logSpy = () => vi.spyOn(console, 'log');
const lines = (spy: ReturnType<typeof logSpy>) => spy.mock.calls.map((args) => args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));

beforeAll(async () => {
  ({ app: loggedApp } = await createApp());
  // 2 harness logins (MAX_LOGINS_PER_FILE is 8) + 1 on the logged app.
  master = await h.loginAs('master');
  adminA = await h.loginAs('adminA');
  const [m] = await h.db.select().from(users).where(eq(users.id, h.ids.master));
  const [a] = await h.db.select().from(users).where(eq(users.id, h.ids.adminA));
  const [c] = await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA));
  secrets = [m.email, m.firstName, a.email, a.firstName, a.lastName, c.name].filter((v): v is string => !!v && v.length > 2);
  expect(secrets.length).toBeGreaterThanOrEqual(4);
});

afterEach(() => { vi.restoreAllMocks(); });

describe('Q471 the request log', () => {
  it('a reply that holds the admin\'s name and email leaves no part of it in the log line; method, path and status are there (red if the reply is put back in the log line)', async () => {
    const agent = supertest.agent(loggedApp);
    expect((await agent.post('/api/auth/login').send({ email: 'admin-a@sbt.test', password: SEED_PASSWORD })).status).toBe(200);
    const spy = logSpy();
    const res = await agent.get('/api/auth/user');
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).toContain('admin-a@sbt.test');
    // The log runs on 'finish'; give it a tick.
    await new Promise((r) => setTimeout(r, 20));
    const mine = lines(spy).filter((l) => l.includes('GET /api/auth/user'));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatch(/GET \/api\/auth\/user 200 in \d+ms/);
    for (const s of secrets) expect(mine[0]).not.toContain(s);
    expect(mine[0]).not.toContain('::');
  });
});

describe('Q471 a master switching school', () => {
  it('start logs exactly one line with the master id and the school id, and no name or email (red if the start log is taken out)', async () => {
    const spy = logSpy();
    expect((await master.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({})).status).toBe(200);
    const mine = lines(spy).filter((l) => l.includes('Impersonation started'));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toContain(h.ids.master);
    expect(mine[0]).toContain(h.ids.companyA);
    for (const s of secrets) expect(mine[0]).not.toContain(s);
  });

  it('stop logs exactly one line with both ids; a second stop, with nobody impersonated, logs none', async () => {
    const spy = logSpy();
    expect((await master.post('/api/master-admin/stop-impersonating').send({})).status).toBe(200);
    const first = lines(spy).filter((l) => l.includes('Impersonation stopped'));
    expect(first).toHaveLength(1);
    expect(first[0]).toContain(h.ids.master);
    expect(first[0]).toContain(h.ids.companyA);
    for (const s of secrets) expect(first[0]).not.toContain(s);

    expect((await master.post('/api/master-admin/stop-impersonating').send({})).status).toBe(200);
    expect(lines(spy).filter((l) => l.includes('Impersonation stopped'))).toHaveLength(1);
  });

  it('a refused start logs no such line: an admin gets 403, the master on an unknown school gets 404', async () => {
    const spy = logSpy();
    expect((await adminA.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({})).status).toBe(403);
    expect((await master.post('/api/master-admin/impersonate/00000000-0000-4000-8000-000000000471').send({})).status).toBe(404);
    expect(lines(spy).filter((l) => /impersonation (started|stopped)/i.test(l))).toHaveLength(0);
  });
});
