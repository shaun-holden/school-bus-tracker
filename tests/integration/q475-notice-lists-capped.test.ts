// Q475 (LEAK-7): the office and driver notice lists stop at the newest 200
// (PARENT_NOTICE_LIST_CAP, as the parent list already does since Q88), and a
// parent's unread count is one count query with the same visibility rule and
// read table as before.
//  - 205 company-A notices to all drivers: GET /api/system-notifications gives
//    the newest 200, newest first, to the office (adminA) and to driverA.
//  - The mark-as-read lookup keeps the whole driver list: driverA can still
//    mark the OLDEST notice (number 206 from the top) read.
//  - Company B's notices (newer than all of A's) never show in A's lists.
//  - storage.getUnreadCountForParent equals the old way of counting (the
//    visible list minus this parent's reads) with none, some and all read, and
//    with another parent's reads present; GET /api/parent-notifications/unread-count
//    moves with it.
// Real HTTP + real Postgres. Logins: 3 (cap 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { notificationReads, parentNotifications, systemNotifications, users } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

const CAP = 200;
const MANY = 205;
let adminA: Agent;
let driverA: Agent;
let parentA: Agent;
let aIds: string[] = []; // company A's notices, newest first
let bIds: string[] = [];
let parentNoticeIds: string[] = [];
let otherParent = '';

/** The count as it was before Q475: the visible list minus this parent's reads. */
async function oldUnreadCount(parentId: string): Promise<number> {
  const visible = (await storage.getNotificationsForParent(parentId)).map((n) => n.id);
  if (visible.length === 0) return 0;
  const reads = await h.db.select({ id: notificationReads.notificationId }).from(notificationReads)
    .where(and(eq(notificationReads.parentId, parentId), inArray(notificationReads.notificationId, visible)));
  const read = new Set(reads.map((r) => r.id));
  return visible.filter((id) => !read.has(id)).length;
}

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
  driverA = await h.loginAs('driverA');
  parentA = await h.loginAs('parentA');
  const base = Date.UTC(2026, 10, 1, 12, 0, 0);
  // Company A: 205 notices to all drivers, one minute apart (index 0 = oldest).
  const rowsA = Array.from({ length: MANY }, (_, i) => ({
    companyId: h.ids.companyA, senderId: h.ids.adminA, senderRole: 'admin' as const, recipientRole: 'all_drivers' as const,
    title: `Q475 A ${i}`, message: `Q475 notice ${i}`, createdAt: new Date(base + i * 60_000),
  }));
  const insA = await h.db.insert(systemNotifications).values(rowsA).returning({ id: systemNotifications.id, createdAt: systemNotifications.createdAt });
  aIds = insA.sort((x, y) => y.createdAt!.getTime() - x.createdAt!.getTime()).map((r) => r.id);
  // Company B: 3 notices newer than all of A's.
  const rowsB = Array.from({ length: 3 }, (_, i) => ({
    companyId: h.ids.companyB, senderId: h.ids.adminB, senderRole: 'admin' as const, recipientRole: 'all_drivers' as const,
    title: `Q475 B ${i}`, message: `Q475 B notice ${i}`, createdAt: new Date(base + (MANY + 10 + i) * 60_000),
  }));
  bIds = (await h.db.insert(systemNotifications).values(rowsB).returning({ id: systemNotifications.id })).map((r) => r.id);
  // Parent notices for parentA's school (global), plus another company-A parent.
  const pRows = Array.from({ length: 3 }, (_, i) => ({
    companyId: h.ids.companyA, type: 'info' as const, title: `Q475 P ${i}`, message: `Q475 parent ${i}`,
    createdById: h.ids.adminA, isGlobal: true,
  }));
  await h.db.insert(parentNotifications).values(pRows);
  const [other] = await h.db.insert(users).values({
    email: 'q475-other-parent@sbt.test', firstName: 'Qfive', lastName: 'Other', role: 'parent', companyId: h.ids.companyA,
  }).returning({ id: users.id });
  otherParent = other.id;
  parentNoticeIds = (await storage.getNotificationsForParent(h.ids.parentA)).map((n) => n.id);
});

describe('Q475 notice lists stop at the newest 200', () => {
  it('the office list holds exactly the newest 200 of 205, newest first, and no company-B notice (red if the admin list loses its limit)', async () => {
    const res = await adminA.get('/api/system-notifications');
    expect(res.status).toBe(200);
    const ids = (res.body as { id: string }[]).map((n) => n.id);
    expect(ids).toHaveLength(CAP);
    expect(ids).toEqual(aIds.slice(0, CAP));
    expect(ids.filter((id) => bIds.includes(id))).toEqual([]);
  });

  it('the driver list holds exactly the newest 200 of 205, newest first, and no company-B notice (red if the driver list loses its limit)', async () => {
    const res = await driverA.get('/api/system-notifications');
    expect(res.status).toBe(200);
    const ids = (res.body as { id: string }[]).map((n) => n.id);
    expect(ids).toHaveLength(CAP);
    expect(ids).toEqual(aIds.slice(0, CAP));
    expect(ids.filter((id) => bIds.includes(id))).toEqual([]);
  });

  it('storage without a limit still returns every row (205), as before', async () => {
    expect(await storage.getSystemNotificationsForAdmin(h.ids.companyA)).toHaveLength(MANY);
    expect((await storage.getSystemNotificationsForDriver(h.ids.driverA, h.ids.companyA)).length).toBeGreaterThanOrEqual(MANY);
  });

  it('driverA can still mark the oldest notice read, which is past the list cap (red if the mark-as-read lookup gets the limit)', async () => {
    const oldest = aIds[MANY - 1];
    const res = await driverA.patch(`/api/system-notifications/${oldest}/read`).send({});
    expect(res.status, res.text.slice(0, 120)).toBe(200);
  });

  it("driverA can't mark a company-B notice read (404)", async () => {
    const res = await driverA.patch(`/api/system-notifications/${bIds[0]}/read`).send({});
    expect(res.status).toBe(404);
  });
});

describe("Q475 a parent's unread count in one query, the same number as before", () => {
  const markRead = async (parentId: string, ids: string[]) => {
    for (const id of ids) await storage.markNotificationRead(id, parentId);
  };
  const clearReads = async () => {
    await h.db.delete(notificationReads).where(inArray(notificationReads.parentId, [h.ids.parentA, otherParent]));
  };

  it('parentA sees at least the 3 new notices (seed check)', () => {
    expect(parentNoticeIds.length).toBeGreaterThanOrEqual(3);
  });

  it('none read: the count is every visible notice and equals the old count', async () => {
    await clearReads();
    const n = await storage.getUnreadCountForParent(h.ids.parentA);
    expect(n).toBe(parentNoticeIds.length);
    expect(n).toBe(await oldUnreadCount(h.ids.parentA));
  });

  it('some read: the count drops by exactly those and equals the old count', async () => {
    await clearReads();
    await markRead(h.ids.parentA, parentNoticeIds.slice(0, 2));
    const n = await storage.getUnreadCountForParent(h.ids.parentA);
    expect(n).toBe(parentNoticeIds.length - 2);
    expect(n).toBe(await oldUnreadCount(h.ids.parentA));
  });

  it('all read: 0', async () => {
    await clearReads();
    await markRead(h.ids.parentA, parentNoticeIds);
    expect(await storage.getUnreadCountForParent(h.ids.parentA)).toBe(0);
    expect(await oldUnreadCount(h.ids.parentA)).toBe(0);
  });

  it("another parent's reads don't lower parentA's count (red if the read lookup drops the parent filter)", async () => {
    await clearReads();
    await markRead(otherParent, parentNoticeIds);
    expect(await storage.getUnreadCountForParent(h.ids.parentA)).toBe(parentNoticeIds.length);
    expect(await storage.getUnreadCountForParent(otherParent)).toBe(0);
  });

  it('GET /api/parent-notifications/unread-count moves with the count: reading one lowers it by one', async () => {
    await clearReads();
    const before = (await parentA.get('/api/parent-notifications/unread-count')).body.unreadCount as number;
    await markRead(h.ids.parentA, parentNoticeIds.slice(0, 1));
    const after = (await parentA.get('/api/parent-notifications/unread-count')).body.unreadCount as number;
    expect(after).toBe(before - 1);
    await clearReads();
  });

  it('a parent who can see nothing gets 0', async () => {
    expect(await storage.getUnreadCountForParent('00000000-0000-4000-8000-000000000475')).toBe(0);
  });
});
