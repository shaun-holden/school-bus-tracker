// Q432: GET /api/attendance (the school's attendance list for a day, parent
// absence notes included) is for admins only. A plain driver or a parent of
// the same school gets 403 with no rows; admin and driver_admin keep the list.
// Real HTTP + real Postgres.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { attendance } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

const DAY = '2026-12-01';
const URL = `/api/attendance?date=${DAY}`;
const NOTE = 'Q432 made-up absence note';

let adminA: Agent;
let driverA: Agent;
let parentA: Agent;
let driverAdminA: Agent;
let rowId: string;

const ids = (body: unknown): string[] => (body as { id: string }[]).map((r) => r.id);

beforeAll(async () => {
  // 4 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  driverA = await h.loginAs('driverA');
  parentA = await h.loginAs('parentA');
  driverAdminA = await h.loginAs('driverAdminA');

  // A company-A row on DAY with a parent absence note (18:00 UTC is DAY in Chicago).
  const [row] = await h.db
    .insert(attendance)
    .values({ companyId: h.ids.companyA, studentId: h.ids.studentA, routeId: h.ids.routeA, date: new Date(`${DAY}T18:00:00Z`), isAbsent: true, notes: NOTE })
    .returning({ id: attendance.id });
  rowId = row.id;
});

afterAll(async () => {
  await h.db.delete(attendance).where(eq(attendance.id, rowId));
});

describe('Q432 GET /api/attendance is admin-only', () => {
  it("pre-check: adminA's list for the day has the row", async () => {
    const res = await adminA.get(URL);
    expect(res.status).toBe(200);
    expect(ids(res.body)).toContain(rowId);
  });

  it('a plain driver of the school → 403, no rows (red if the isAdminRole check is dropped from GET /api/attendance)', async () => {
    const res = await driverA.get(URL);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: 'Unauthorized - admin required' });
    expect(res.text).not.toContain(rowId);
    expect(res.text).not.toContain(NOTE);
  });

  it('a parent of the school → 403, no rows (red if the isAdminRole check is dropped from GET /api/attendance)', async () => {
    const res = await parentA.get(URL);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: 'Unauthorized - admin required' });
    expect(res.text).not.toContain(rowId);
    expect(res.text).not.toContain(NOTE);
  });

  it('driver_admin keeps the attendance list (red if the check allows only role admin)', async () => {
    const res = await driverAdminA.get(URL);
    expect(res.status).toBe(200);
    expect(ids(res.body)).toContain(rowId);
  });
});
