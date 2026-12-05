// Q259 (pins today's behaviour, DeShaun 2026-12-05): a parent with no
// companyId whose linked children are in TWO schools gets no inferred school
// on GET /api/messages/conversations and /unread-count (Q257 exactly-one rule),
// so storage gets `undefined` and returns the parent's OWN rows across both
// schools. A parent WITH a company stays filtered to it. 2 logins.
import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { directMessages, parentChildLinks, students, users } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
let parentNull: Agent;
let parentA: Agent;

const ids = (res: { body: unknown }) => (res.body as Array<{ recipientId: string }>).map((c) => c.recipientId).sort();

beforeAll(async () => {
  // parentNull (no company) linked to a company-A and a company-B child (the
  // foreign link, seeded here so the file doesn't depend on seedQ8Extras).
  await h.db.insert(parentChildLinks).values([
    { parentId: h.ids.parentNull, studentId: h.ids.studentA },
    { parentId: h.ids.parentNull, studentId: h.ids.studentB },
  ]).onConflictDoNothing();

  // Q260b: this file's preconditions, checked so a changed seed fails here
  // loudly instead of letting a later test pass for the wrong reason.
  const [pn] = await h.db.select().from(users).where(eq(users.id, h.ids.parentNull));
  expect(pn, 'precondition: parentNull exists').toBeDefined();
  expect(pn.companyId, 'precondition: parentNull has a NULL companyId').toBeNull();
  const [sA] = await h.db.select().from(students).where(eq(students.id, h.ids.studentA));
  const [sB] = await h.db.select().from(students).where(eq(students.id, h.ids.studentB));
  expect(sA?.companyId, 'precondition: studentA is in company A').toBe(h.ids.companyA);
  expect(sB?.companyId, 'precondition: studentB is in company B').toBe(h.ids.companyB);
  const links = await h.db.select().from(parentChildLinks).where(eq(parentChildLinks.parentId, h.ids.parentNull));
  const linked = links.map((l) => l.studentId);
  expect(linked, 'precondition: parentNull is linked to studentA').toContain(h.ids.studentA);
  expect(linked, 'precondition: parentNull is linked to studentB').toContain(h.ids.studentB);

  await h.db.insert(directMessages).values([
    // Tests 1-2: one unread message from each school to parentNull.
    { companyId: h.ids.companyA, senderId: h.ids.driverA, recipientId: h.ids.parentNull, content: 'q259 A to null' },
    { companyId: h.ids.companyB, senderId: h.ids.driverB, recipientId: h.ids.parentNull, content: 'q259 B to null' },
    // Test 3: between two OTHER users (unread), in both schools.
    { companyId: h.ids.companyA, senderId: h.ids.driverA2, recipientId: h.ids.adminA, content: 'q259 others A' },
    { companyId: h.ids.companyB, senderId: h.ids.driverB2, recipientId: h.ids.parentB, content: 'q259 others B' },
    // Test 4: parentA (company A) gets one A row and one B row (bad data).
    { companyId: h.ids.companyA, senderId: h.ids.driverA, recipientId: h.ids.parentA, content: 'q259 A to parentA' },
    { companyId: h.ids.companyB, senderId: h.ids.driverB, recipientId: h.ids.parentA, content: 'q259 B to parentA' },
  ]);

  // Q260b X-3: read the foreign rows back right away, so the "absent" / "not
  // filtered" checks below can't pass because a row was never seeded.
  const seeded = await h.db.select().from(directMessages);
  const row = (content: string) => seeded.filter((m) => m.content === content);
  const expectRow = (content: string, companyId: string, senderId: string, recipientId: string) => {
    const r = row(content);
    expect(r, `seeded row "${content}"`).toHaveLength(1);
    expect(r[0], `seeded row "${content}"`).toMatchObject({ companyId, senderId, recipientId, isRead: false });
  };
  expectRow('q259 B to null', h.ids.companyB, h.ids.driverB, h.ids.parentNull);
  expectRow('q259 others A', h.ids.companyA, h.ids.driverA2, h.ids.adminA);
  expectRow('q259 others B', h.ids.companyB, h.ids.driverB2, h.ids.parentB);
  expectRow('q259 B to parentA', h.ids.companyB, h.ids.driverB, h.ids.parentA);

  parentNull = await h.loginAs('parentNull');
  parentA = await h.loginAs('parentA');
});

describe('Q259 a no-school parent with children in two schools', () => {
  it('1. conversations: inferParentCompanyId → null → getConversationsForUser(userId, undefined): 200 with BOTH schools\' senders', async () => {
    const res = await parentNull.get('/api/messages/conversations');
    expect(res.status).toBe(200);
    expect(ids(res)).toEqual([h.ids.driverA, h.ids.driverB].sort());
  });

  it('2. unread-count: inferParentCompanyId → null → getUnreadMessageCount(userId, undefined): { count: 2 }', async () => {
    const res = await parentNull.get('/api/messages/unread-count');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ count: 2 });
  });

  it('3. the undefined company keeps the user filter (senderId/recipientId = caller): messages between other users are in neither the conversations nor the count', async () => {
    const conv = await parentNull.get('/api/messages/conversations');
    expect(conv.status).toBe(200);
    for (const other of [h.ids.driverA2, h.ids.adminA, h.ids.driverB2, h.ids.parentB]) {
      expect(ids(conv)).not.toContain(other);
    }
    expect(JSON.stringify(conv.body)).not.toContain('q259 others');
    const count = await parentNull.get('/api/messages/unread-count');
    expect(count.body).toEqual({ count: 2 });
  });
});

describe('Q259 control: a parent with a company', () => {
  it('4. effectiveCompanyId = user.companyId → company filter kept: parentA sees the company-A row, not the company-B row, in conversations and count', async () => {
    const conv = await parentA.get('/api/messages/conversations');
    expect(conv.status).toBe(200);
    expect(ids(conv)).toContain(h.ids.driverA);
    expect(ids(conv)).not.toContain(h.ids.driverB);
    expect(JSON.stringify(conv.body)).not.toContain('q259 B to parentA');

    const unreadA = await h.db.select().from(directMessages).where(and(
      eq(directMessages.recipientId, h.ids.parentA), eq(directMessages.isRead, false), eq(directMessages.companyId, h.ids.companyA),
    ));
    const count = await parentA.get('/api/messages/unread-count');
    expect(count.status).toBe(200);
    expect(count.body).toEqual({ count: unreadA.length });
  });
});
