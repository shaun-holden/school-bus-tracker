// Q425 (X-1 sweep B): record-by-id guards for students, route stops, link
// codes and driver tasks. An admin of company A calls each handler on a
// company-B row; the B row is pre-checked as B's, the reply is the masked 404,
// and the row is read back unchanged. Only the handlers with no full X-1 case
// yet are here; the others (and why route stops have none) are listed in
// dev1-q425-report.md. Real HTTP + real Postgres.
import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { students, linkCodes, parentChildLinks } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let adminA: Agent;

const studentB = async () => (await h.db.select().from(students).where(eq(students.id, h.ids.studentB)))[0];
const linkCodeB = async () => (await h.db.select().from(linkCodes).where(eq(linkCodes.id, h.ids.linkCodeB)))[0];
const linksOfStudentB = () =>
  h.db
    .select()
    .from(parentChildLinks)
    .where(and(eq(parentChildLinks.studentId, h.ids.studentB), eq(parentChildLinks.parentId, h.ids.parentB)));

beforeAll(async () => {
  // 1 login (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
});

describe('Q425 students: adminA on company B\'s student (X-1)', () => {
  it('PUT /api/students/:id → 404 "Student not found", studentB unchanged (red if isOutsideCallerTenant(user, existingStudent.companyId) is dropped from the PUT /api/students/:id admin path)', async () => {
    const before = await studentB();
    expect(before.companyId).toBe(h.ids.companyB);
    const res = await adminA.put(`/api/students/${h.ids.studentB}`).send({ firstName: 'Q425-Changed' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Student not found' });
    expect(await studentB()).toEqual(before);
  });

  it('DELETE /api/students/:id → 404 "Student not found", studentB and its parent link still there (red if isOutsideCallerTenant(user, student.companyId) is dropped from the DELETE /api/students/:id admin path)', async () => {
    const before = await studentB();
    expect(before.companyId).toBe(h.ids.companyB);
    const linksBefore = await linksOfStudentB();
    expect(linksBefore).toHaveLength(1);
    const res = await adminA.delete(`/api/students/${h.ids.studentB}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Student not found' });
    expect(await studentB()).toEqual(before);
    expect(await linksOfStudentB()).toEqual(linksBefore);
  });

  it('DELETE /api/students/:studentId/parents/:parentId → 404 "Link not found", parentB stays linked to studentB (red if isOutsideCallerTenant(user, student.companyId) is dropped from DELETE /api/students/:studentId/parents/:parentId)', async () => {
    expect((await studentB()).companyId).toBe(h.ids.companyB);
    const linksBefore = await linksOfStudentB();
    expect(linksBefore).toHaveLength(1);
    const res = await adminA.delete(`/api/students/${h.ids.studentB}/parents/${h.ids.parentB}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Link not found' });
    expect(await linksOfStudentB()).toEqual(linksBefore);
  });
});

describe('Q425 link codes: adminA on company B\'s code (X-1)', () => {
  it('DELETE /api/link-codes/:id → 404 "Link code not found", B\'s code stays active (red if isOutsideCallerTenant(user, codeCompanyId) is dropped from DELETE /api/link-codes/:id)', async () => {
    const before = await linkCodeB();
    expect(before.companyId).toBe(h.ids.companyB);
    expect(before.studentId).toBe(h.ids.studentB);
    expect(before.status).toBe('active');
    const res = await adminA.delete(`/api/link-codes/${h.ids.linkCodeB}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Link code not found' });
    expect(await linkCodeB()).toEqual(before);
  });
});
