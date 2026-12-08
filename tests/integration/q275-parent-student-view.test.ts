// Q275: a parent's student replies never carry students.parentId (the account
// the student was created under: for a link-code parent, ANOTHER user's id)
// or the row timestamps. parentStudentView(student) builds the reply from an
// explicit list of kept keys. Staff replies keep the full row.
// Setup: a company-A student created under parentNull (parentId = another
// user), linked to parentA through a link code. 2 logins (MAX is 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { students, linkCodes } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const CODE = 'Q275-LINK-0001';
const DROPPED = ['parentId', 'createdAt', 'updatedAt'] as const;
const KEPT = ['id', 'companyId', 'firstName', 'lastName', 'grade', 'schoolId', 'routeId', 'stopId', 'isActive'] as const;

let parentA: Agent;
let adminA: Agent;
let studentId: string;
let otherParentId: string;
let linkReply: { body: { student?: Record<string, unknown> }; text: string };

function expectParentView(s: Record<string, unknown>) {
  for (const k of DROPPED) expect(s, k).not.toHaveProperty(k);
  for (const k of KEPT) expect(s, k).toHaveProperty(k);
}

// The raw reply text holds neither the key nor the other user's id.
function expectNoParentIdInText(text: string) {
  expect(text).not.toContain('parentId');
  expect(text).not.toContain(otherParentId);
}

beforeAll(async () => {
  otherParentId = h.ids.parentNull;
  const [row] = await h.db
    .insert(students)
    .values({
      companyId: h.ids.companyA,
      firstName: 'Quinn',
      lastName: 'Q275',
      grade: '4',
      parentId: otherParentId,
      schoolId: h.ids.schoolA,
      routeId: h.ids.routeA,
      stopId: h.ids.stopA1,
    })
    .returning({ id: students.id });
  studentId = row.id;
  await h.db.insert(linkCodes).values({
    companyId: h.ids.companyA,
    code: CODE,
    studentId,
    createdById: h.ids.adminA,
    status: 'active',
    expiresAt: new Date('2099-01-01T00:00:00Z'),
  });
  parentA = await h.loginAs('parentA');
  adminA = await h.loginAs('adminA');
  const res = await parentA.post('/api/link-child').send({ code: CODE });
  expect(res.status, res.text).toBe(200);
  linkReply = res;
});


describe('Q275 parent replies drop parentId and timestamps', () => {
  it('POST /api/link-child: `student: parentStudentView(student)` (without it the reply hands parentA another user\'s id)', () => {
    const s = linkReply.body.student;
    expect(s).toBeDefined();
    expectParentView(s as Record<string, unknown>);
    expect(s).toMatchObject({ id: studentId, firstName: 'Quinn', schoolId: h.ids.schoolA, routeId: h.ids.routeA, stopId: h.ids.stopA1 });
    expectNoParentIdInText(linkReply.text);
  });

  it('GET /api/students/:id parent branch: `res.json(parentStudentView(linkedStudent))` (without it the full row with parentId is sent)', async () => {
    const res = await parentA.get(`/api/students/${studentId}`);
    expect(res.status, res.text).toBe(200);
    expectParentView(res.body);
    expect(res.body).toMatchObject({ id: studentId, firstName: 'Quinn', schoolId: h.ids.schoolA, routeId: h.ids.routeA, stopId: h.ids.stopA1 });
    expectNoParentIdInText(res.text);
  });

  it('GET /api/students parent branch: `...parentStudentView(student)` in the enriched rows (without it every child row carries parentId)', async () => {
    const res = await parentA.get('/api/students');
    expect(res.status, res.text).toBe(200);
    const rows = res.body as Array<Record<string, unknown>>;
    const mine = rows.find((r) => r.id === studentId);
    expect(mine).toBeDefined();
    expectParentView(mine as Record<string, unknown>);
    expect(mine).toHaveProperty('school');
    expect(mine).toHaveProperty('route');
    expectNoParentIdInText(res.text);
  });

  it('GET /api/my-children: `linkedStudents.map(parentStudentView)` (without it every linked child carries parentId)', async () => {
    const res = await parentA.get('/api/my-children');
    expect(res.status, res.text).toBe(200);
    const rows = res.body as Array<Record<string, unknown>>;
    expect(rows.some((r) => r.id === studentId)).toBe(true);
    for (const r of rows) expectParentView(r);
    expectNoParentIdInText(res.text);
  });

  it('PUT /api/students/:id parent branch: `res.json(parentStudentView(updatedByParent))` (without it the updated full row with parentId is sent)', async () => {
    const res = await parentA.put(`/api/students/${studentId}`).send({ firstName: 'Quinn', lastName: 'Q275', grade: '5' });
    expect(res.status, res.text).toBe(200);
    expectParentView(res.body);
    expect(res.body).toMatchObject({ id: studentId, grade: '5' });
    expectNoParentIdInText(res.text);
  });
});

describe('Q275 staff replies unchanged', () => {
  it('GET /api/students/:id as adminA (same company) still has parentId and the timestamps (the helper is parent-only)', async () => {
    const res = await adminA.get(`/api/students/${studentId}`);
    expect(res.status, res.text).toBe(200);
    expect(res.body.parentId).toBe(otherParentId);
    expect(res.body).toHaveProperty('createdAt');
    expect(res.body).toHaveProperty('updatedAt');
  });
});
