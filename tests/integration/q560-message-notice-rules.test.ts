// Q560: message and notice rules that no test guarded. Each rule below was
// taken out for a moment (Q560 report, mutation table) and every test file
// naming its handler stayed green; each case here turns red with it. Every
// case title names that rule. The other school's (or other route's) row is
// seeded and first shown to be there; a control shows the good request works.
// Real HTTP + real Postgres. Logins: 3 (cap 8). The file's rows go with the
// per-file reset.
import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { parentChildLinks, parentNotifications, routes, systemNotifications } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser } from './seed';

const h = useIntegrationHarness();

let adminA: Agent;
let parentA: Agent;
let parentNull: Agent; // no school; linked to company A's child only
let bOnlyParent = ''; // no school; linked to company B's child only
let routeA2 = '';

type Notice = { id: string; title: string };
const noticeIds = async (agent: Agent) => {
  const res = await agent.get('/api/parent-notifications');
  expect(res.status).toBe(200);
  return (res.body as Notice[]).map((n) => n.id);
};
const unread = async (agent: Agent) => {
  const res = await agent.get('/api/parent-notifications/unread-count');
  expect(res.status).toBe(200);
  return res.body.unreadCount as number;
};

beforeAll(async () => {
  // parentNull (seeded, no school) is linked to company A's child only.
  const links = await h.db.select().from(parentChildLinks).where(eq(parentChildLinks.parentId, h.ids.parentNull));
  if (!links.some((l) => l.studentId === h.ids.studentA)) {
    await h.db.insert(parentChildLinks).values({ parentId: h.ids.parentNull, studentId: h.ids.studentA });
  }
  // A no-school parent whose only child is company B's.
  bOnlyParent = await insertUser({ email: 'q560-b-only-parent@sbt.test', firstName: 'B-Only', lastName: 'Seed', role: 'parent', companyId: null }, { password: false });
  await h.db.insert(parentChildLinks).values({ parentId: bOnlyParent, studentId: h.ids.studentB });
  // A second route of company A, with no child of parentA on it.
  const [r2] = await h.db.insert(routes).values({ companyId: h.ids.companyA, name: 'A-Route-Q560', schoolId: h.ids.schoolA }).returning({ id: routes.id });
  routeA2 = r2.id;

  // 3 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  parentA = await h.loginAs('parentA');
  parentNull = await h.loginAs('parentNull');
});

describe('Q560 the office\'s notice to one person', () => {
  it('pre-check: the no-school parent\'s only link is to company B\'s child', async () => {
    const links = await h.db.select().from(parentChildLinks).where(eq(parentChildLinks.parentId, bOnlyParent));
    expect(links.map((l) => l.studentId)).toEqual([h.ids.studentB]);
  });

  it('company A\'s office can\'t send to a no-school parent whose children are all in company B: 404, no row (red if the linked-child-in-this-school check is taken out)', async () => {
    const res = await adminA.post('/api/system-notifications').send({ title: 'Q560 to B-only', message: 'Q560', recipientRole: 'parent', recipientId: bOnlyParent });
    expect(res.status).toBe(404);
    expect(await h.db.select().from(systemNotifications).where(eq(systemNotifications.recipientId, bOnlyParent))).toHaveLength(0);
  });

  it('control: it can send to a no-school parent with a child in company A', async () => {
    const res = await adminA.post('/api/system-notifications').send({ title: 'Q560 to A-linked', message: 'Q560', recipientRole: 'parent', recipientId: h.ids.parentNull });
    expect(res.status, res.text.slice(0, 160)).toBeLessThan(300);
    const rows = await h.db.select().from(systemNotifications).where(eq(systemNotifications.recipientId, h.ids.parentNull));
    expect(rows.map((r) => r.companyId)).toEqual([h.ids.companyA]);
  });
});

describe('Q560 a no-school parent sees only the all-parent notices of their children\'s schools', () => {
  it('pre-check: company B\'s and company A\'s all-parent notices are there', async () => {
    const rows = await h.db.select().from(parentNotifications);
    expect(rows.find((r) => r.id === h.ids.noticeB)).toMatchObject({ companyId: h.ids.companyB, isGlobal: true, targetParentId: null });
    expect(rows.find((r) => r.id === h.ids.noticeA)).toMatchObject({ companyId: h.ids.companyA, isGlobal: true, targetParentId: null });
  });

  it('company B\'s all-parent notice is not in the list and can\'t be marked read (red if the child-schools filter is taken out of the no-school parent\'s global notices)', async () => {
    const ids = await noticeIds(parentNull);
    expect(ids).not.toContain(h.ids.noticeB);
    expect((await parentNull.post(`/api/notifications/${h.ids.noticeB}/read`).send({})).status).toBe(404);
  });

  it('control: company A\'s all-parent notice is there, counts as unread, and can be marked read', async () => {
    expect(await noticeIds(parentNull)).toContain(h.ids.noticeA);
    const before = await unread(parentNull);
    expect(before).toBeGreaterThanOrEqual(1);
    expect((await parentNull.post(`/api/notifications/${h.ids.noticeA}/read`).send({})).status).toBe(200);
    expect(await unread(parentNull)).toBe(before - 1);
  });
});

describe('Q560 a route notice reaches only that route\'s parents', () => {
  let otherRouteNotice = '';
  let ownRouteNotice = '';

  it('pre-check: one route notice for routeA2 (no child of parentA on it) and one for routeA, both in company A', async () => {
    const rows = await h.db.insert(systemNotifications).values([
      { companyId: h.ids.companyA, senderId: h.ids.adminA, senderRole: 'admin', recipientRole: 'route_parents', routeId: routeA2, title: 'Q560 other route', message: 'Q560', isRead: false },
      { companyId: h.ids.companyA, senderId: h.ids.adminA, senderRole: 'admin', recipientRole: 'route_parents', routeId: h.ids.routeA, title: 'Q560 own route', message: 'Q560', isRead: false },
    ]).returning({ id: systemNotifications.id });
    [otherRouteNotice, ownRouteNotice] = rows.map((r) => r.id);
    const stored = await h.db.select().from(systemNotifications).where(and(eq(systemNotifications.companyId, h.ids.companyA), eq(systemNotifications.recipientRole, 'route_parents')));
    expect(stored.map((r) => r.id).sort()).toEqual([otherRouteNotice, ownRouteNotice].sort());
  });

  it('parentA doesn\'t see another route\'s notice, can\'t mark it read, and it doesn\'t count (red if the children\'s-routes filter is taken out of route_parents notices)', async () => {
    const before = await unread(parentA);
    expect(await noticeIds(parentA)).not.toContain(otherRouteNotice);
    expect((await parentA.post(`/api/notifications/${otherRouteNotice}/read`).send({})).status).toBe(404);
    const [row] = await h.db.select().from(systemNotifications).where(eq(systemNotifications.id, otherRouteNotice));
    expect(row.isRead).toBe(false);
    expect(await unread(parentA)).toBe(before);
  });

  it('control: parentA sees its own route\'s notice and can mark it read', async () => {
    expect(await noticeIds(parentA)).toContain(ownRouteNotice);
    expect((await parentA.post(`/api/notifications/${ownRouteNotice}/read`).send({})).status).toBe(200);
    const [row] = await h.db.select().from(systemNotifications).where(eq(systemNotifications.id, ownRouteNotice));
    expect(row.isRead).toBe(true);
  });
});
