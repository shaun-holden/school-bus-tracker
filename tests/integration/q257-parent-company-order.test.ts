// Q257: a parent with no companyId gets a school chosen by rule, never by the
// row order of getLinkedStudentsByParentId (which has no ORDER BY). The q65
// "test 6" flake: parentNull is linked to a company-A and a company-B child,
// and [0].companyId picked B whenever Postgres returned that row first.
// Every HTTP test forces the order with a spy (B child first, or last), so
// the bad order happens on every run. 1 login (MAX_LOGINS_PER_FILE is 8).
import { describe, it, expect, beforeAll, afterEach, vi, type MockInstance } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { directMessages, parentChildLinks } from '@shared/schema';
import { storage } from '../../server/storage';
import { inferParentCompanyId } from '../../server/routes';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
let parentNull: Agent;
let spy: MockInstance | undefined;
const SENT = 'q257 null parent about A';
const STRAY_B = 'q257 stray company-B row';

// Calls the real method, then puts the company-B child first or last.
function forceOrder(bFirst: boolean) {
  const real = storage.getLinkedStudentsByParentId.bind(storage);
  spy = vi.spyOn(storage, 'getLinkedStudentsByParentId').mockImplementation(async (parentId: string) => {
    const rows = await real(parentId);
    const isB = (s: { companyId: string | null }) => s.companyId === h.ids.companyB;
    const b = rows.filter(isB);
    const rest = rows.filter((s) => !isB(s));
    return bFirst ? [...b, ...rest] : [...rest, ...b];
  });
}

beforeAll(async () => {
  // parentNull (no company) linked to a company-A child and a company-B child
  // (the foreign row, seeded so the B order is reachable).
  await h.db.insert(parentChildLinks).values([
    { parentId: h.ids.parentNull, studentId: h.ids.studentA },
    { parentId: h.ids.parentNull, studentId: h.ids.studentB },
  ]).onConflictDoNothing();
  // A stray message between parentNull and driverA tagged company B (bad
  // data): shown only if the conversation read is not scoped to company A.
  await h.db.insert(directMessages).values({
    companyId: h.ids.companyB, senderId: h.ids.driverA, recipientId: h.ids.parentNull, content: STRAY_B,
  });
  parentNull = await h.loginAs('parentNull');
});

afterEach(() => {
  spy?.mockRestore();
  spy = undefined;
});

describe('Q257 inferParentCompanyId (unit, no HTTP)', () => {
  const A = 'company-a';
  const B = 'company-b';

  it('the preferred company wins when a linked child is in it, whatever the order', () => {
    expect(inferParentCompanyId([{ companyId: B }, { companyId: A }], A)).toBe(A);
    expect(inferParentCompanyId([{ companyId: A }, { companyId: B }], B)).toBe(B);
  });

  it('one company among the children → it (with no preference, or a preference with no child there)', () => {
    expect(inferParentCompanyId([{ companyId: A }, { companyId: A }])).toBe(A);
    expect(inferParentCompanyId([{ companyId: A }], B)).toBe(A);
  });

  it('two companies and no usable preference → null, never the first row', () => {
    expect(inferParentCompanyId([{ companyId: B }, { companyId: A }])).toBeNull();
    expect(inferParentCompanyId([{ companyId: A }, { companyId: B }], null)).toBeNull();
    expect(inferParentCompanyId([{ companyId: A }, { companyId: B }], 'company-c')).toBeNull();
  });

  it('no linked children → null; children with a null companyId are ignored', () => {
    expect(inferParentCompanyId([])).toBeNull();
    expect(inferParentCompanyId([], A)).toBeNull();
    expect(inferParentCompanyId([{ companyId: null }])).toBeNull();
    expect(inferParentCompanyId([{ companyId: null }, { companyId: A }])).toBe(A);
  });
});

describe('Q257 POST /api/messages for a no-school parent', () => {
  it('1. recipient preference (inferParentCompanyId(senderLinkedStudents, recipient.companyId)), B child first: driverA with studentA → 200 stored in company A; with studentB → 404 "Student not found"', async () => {
    forceOrder(true);
    const ok = await parentNull.post('/api/messages').send({ recipientId: h.ids.driverA, content: SENT, studentId: h.ids.studentA });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const [row] = await h.db.select().from(directMessages)
      .where(and(eq(directMessages.senderId, h.ids.parentNull), eq(directMessages.content, SENT)));
    expect(row.companyId).toBe(h.ids.companyA);
    const foreign = await parentNull.post('/api/messages').send({ recipientId: h.ids.driverA, content: 'q257 about B', studentId: h.ids.studentB });
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual({ message: 'Student not found' });
  });

  it('2. B child last: the same results (the order no longer matters)', async () => {
    forceOrder(false);
    const ok = await parentNull.post('/api/messages').send({ recipientId: h.ids.driverA, content: 'q257 again about A', studentId: h.ids.studentA });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.companyId).toBe(h.ids.companyA);
    const foreign = await parentNull.post('/api/messages').send({ recipientId: h.ids.driverA, content: 'q257 again about B', studentId: h.ids.studentB });
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual({ message: 'Student not found' });
  });
});

describe('Q257 GET /api/messages/conversation/:recipientId for a no-school parent', () => {
  it('3. recipient preference (inferParentCompanyId(…, recipient?.companyId)), B child first: the company-A message from test 1 is shown and the stray company-B row is not', async () => {
    forceOrder(true);
    const res = await parentNull.get(`/api/messages/conversation/${h.ids.driverA}`);
    expect(res.status).toBe(200);
    const contents = (res.body as Array<{ content: string; companyId: string }>).map((m) => m.content);
    expect(contents).toContain(SENT);
    expect(contents).not.toContain(STRAY_B);
    for (const m of res.body as Array<{ companyId: string }>) expect(m.companyId).toBe(h.ids.companyA);
  });
});

describe('Q257 GET /api/messages/contacts for a no-school parent with two schools', () => {
  it.each([true, false])('5. no preference, two schools → null → 200 [] (B child first: %s)', async (bFirst) => {
    forceOrder(bFirst);
    const res = await parentNull.get('/api/messages/contacts');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});
