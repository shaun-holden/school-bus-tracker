// Q481 (DUP-5): an absence a parent reports reaches the office. The new card
// (client ReportedAbsences) reads GET /api/attendance; this holds the server
// side of that path over real HTTP and Postgres.
//  - parentA reports studentA absent for a day, with a note, through
//    POST /api/students/:id/absence.
//  - A's admin and A's Driver + Admin get that row for that day (isAbsent,
//    the note) from GET /api/attendance?date=...; B's admin doesn't.
//  - With no date, the list is the school's today (an absence reported for
//    today in A's zone shows).
//  - A parent and a driver get 403.
// Logins: 5 (cap 8).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { attendance, companies } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

const DAY = '2027-03-10';
const NOTE = 'Q481 dentist visit <b>not html</b>';
let adminA: Agent;
let driverAdminA: Agent;
let adminB: Agent;
let parentA: Agent;
let driverA: Agent;
let today = '';
const created: string[] = [];

type Row = { id: string; studentId: string; isAbsent: boolean | null; notes: string | null; companyId: string | null };

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
  driverAdminA = await h.loginAs('driverAdminA');
  adminB = await h.loginAs('adminB');
  parentA = await h.loginAs('parentA');
  driverA = await h.loginAs('driverA');
  const [co] = await h.db.select({ tz: companies.timezone }).from(companies).where(eq(companies.id, h.ids.companyA));
  const tz = co?.tz && co.tz.trim() ? co.tz : 'UTC';
  let zone = 'UTC';
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); zone = tz; } catch { /* unknown zone: the server uses UTC too */ }
  today = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date());

  for (const date of [DAY, today]) {
    const res = await parentA.post(`/api/students/${h.ids.studentA}/absence`).send({ date, notes: NOTE });
    expect(res.status, res.text.slice(0, 120)).toBe(200);
    created.push(res.body.id);
  }
});

afterAll(async () => {
  if (created.length) await h.db.delete(attendance).where(inArray(attendance.id, created));
});

describe('Q481 an absence a parent reports reaches the office', () => {
  it("A's admin gets the absence for that day, with the note (red if the list loses it)", async () => {
    const res = await adminA.get(`/api/attendance?date=${DAY}`);
    expect(res.status).toBe(200);
    const row = (res.body as Row[]).find((r) => r.id === created[0]);
    expect(row).toBeDefined();
    expect(row!.studentId).toBe(h.ids.studentA);
    expect(row!.isAbsent).toBe(true);
    expect(row!.notes).toBe(NOTE);
  });

  it("A's Driver + Admin gets it too", async () => {
    const res = await driverAdminA.get(`/api/attendance?date=${DAY}`);
    expect(res.status).toBe(200);
    expect((res.body as Row[]).map((r) => r.id)).toContain(created[0]);
  });

  it('with no date the list is the school\'s today', async () => {
    const res = await adminA.get('/api/attendance');
    expect(res.status).toBe(200);
    const ids = (res.body as Row[]).map((r) => r.id);
    expect(ids).toContain(created[1]);
    expect(ids).not.toContain(created[0]);
  });

  it("B's admin never gets A's absence, for that day or today (red if the list drops the school filter)", async () => {
    for (const q of [`?date=${DAY}`, '']) {
      const res = await adminB.get(`/api/attendance${q}`);
      expect(res.status).toBe(200);
      const rows = res.body as Row[];
      expect(rows.map((r) => r.id)).not.toContain(created[0]);
      expect(rows.map((r) => r.id)).not.toContain(created[1]);
      expect(rows.every((r) => r.companyId === h.ids.companyB)).toBe(true);
    }
  });

  it('a parent and a driver get 403', async () => {
    expect((await parentA.get(`/api/attendance?date=${DAY}`)).status).toBe(403);
    expect((await driverA.get(`/api/attendance?date=${DAY}`)).status).toBe(403);
  });
});
