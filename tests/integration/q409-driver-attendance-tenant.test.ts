// Q409 (SR-1): the driver branch of GET /api/student-attendance keeps to the
// caller's school, with two clauses: (1) a shift route outside the school reads
// [] (shiftRouteIfInTenant, as the Q134 driver reads), and (2) each row must be
// in the caller's school (the shift summary's isOutsideCallerTenant filter).
// Each test seeds a row that only its own clause can refuse. Real HTTP + real
// Postgres.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { users, routes, studentAttendance } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const LIST = '/api/student-attendance';

let driverA: Agent;

async function setShift(assignedRouteId: string): Promise<void> {
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date(), assignedRouteId }).where(eq(users.id, h.ids.driverA));
}

async function seedRow(row: { companyId: string; studentId: string; routeId: string }): Promise<string> {
  const [r] = await h.db.insert(studentAttendance).values({
    ...row, driverId: h.ids.driverA, status: 'present', run: 'am', attendanceDate: new Date(),
  }).returning({ id: studentAttendance.id });
  return r.id;
}

beforeAll(async () => {
  driverA = await h.loginAs('driverA');
});

afterEach(async () => {
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null, assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
  await h.db.delete(studentAttendance).where(eq(studentAttendance.driverId, h.ids.driverA));
});

describe('Q409 GET /api/student-attendance driver branch keeps to the school', () => {
  it('a driver on duty on company B\'s routeB (bad data) gets [] even for its own company-A row on routeB (red if shiftRouteIfInTenant is removed from the GET student-attendance driver branch)', async () => {
    await setShift(h.ids.routeB);
    // Company A on purpose: the row filter would let it through, so only the
    // route clause can refuse.
    const id = await seedRow({ companyId: h.ids.companyA, studentId: h.ids.studentB, routeId: h.ids.routeB });
    expect((await h.db.select().from(routes).where(eq(routes.id, h.ids.routeB)))[0].companyId).toBe(h.ids.companyB);
    expect(await h.db.select().from(studentAttendance).where(eq(studentAttendance.id, id))).toHaveLength(1);

    const res = await driverA.get(LIST);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('a driver on its own routeA gets only its school\'s row, not a company-B row on routeA (red if .filter(a => !isOutsideCallerTenant(user, a.companyId)) is removed from the GET student-attendance driver branch)', async () => {
    await setShift(h.ids.routeA);
    const own = await seedRow({ companyId: h.ids.companyA, studentId: h.ids.studentA, routeId: h.ids.routeA });
    const foreign = await seedRow({ companyId: h.ids.companyB, studentId: h.ids.studentB, routeId: h.ids.routeA });
    expect(await h.db.select().from(studentAttendance).where(eq(studentAttendance.driverId, h.ids.driverA))).toHaveLength(2);
    expect(foreign).not.toBe(own);

    const res = await driverA.get(LIST);
    expect(res.status).toBe(200);
    expect((res.body as Array<{ id: string }>).map(r => r.id)).toEqual([own]);
  });
});
