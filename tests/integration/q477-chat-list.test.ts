// Q477 (LEAK-6): getConversationsForUser lets the database pick each chat's
// newest message and count the unread ones (two queries plus the one users
// query), instead of loading the whole history. The reply must stay the same:
// the same chats, order, names, 100-character preview, unread numbers, times
// and school filter; two messages at the same time are picked by id.
//  - driverA's chats: parentA (both ways, read and unread, a long text, two
//    messages at the same time), driverAdminA, the master ("School staff"), and
//    one from parentB in company B (never shown with company A's filter).
//  - The old method is written out below (oldConversations) and run over the
//    same messages: equal results for every user, with and without the filter.
// Real HTTP + real Postgres. Logins: 2 (cap 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import { directMessages, users, type DirectMessage } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let driverA: Agent;
const base = Date.UTC(2026, 11, 1, 9, 0, 0);
const at = (min: number) => new Date(base + min * 60_000);
const LONG = 'Q477 ' + 'long text '.repeat(20); // over 100 characters
let tieIds: string[] = [];

/** The method as it was before Q477, written out (ties by id, so the pick is fixed). */
async function oldConversations(userId: string, companyId?: string) {
  const conditions = [or(eq(directMessages.senderId, userId), eq(directMessages.recipientId, userId))];
  if (companyId) conditions.push(eq(directMessages.companyId, companyId));
  const all: DirectMessage[] = await h.db.select().from(directMessages).where(and(...conditions))
    .orderBy(desc(directMessages.createdAt), desc(directMessages.id));
  const map = new Map<string, DirectMessage[]>();
  for (const m of all) {
    const other = m.senderId === userId ? m.recipientId : m.senderId;
    if (!map.has(other)) map.set(other, []);
    map.get(other)!.push(m);
  }
  const others = map.size ? await h.db.select().from(users).where(inArray(users.id, [...map.keys()])) : [];
  const byId = new Map(others.map((u) => [u.id, u]));
  const out = [];
  for (const [other, msgs] of map) {
    const u = byId.get(other);
    let name = 'Unknown';
    if (u) {
      if (u.role === 'master_admin') name = 'School staff';
      else {
        const full = `${u.firstName || ''} ${u.lastName || ''}`.trim();
        name = full || (u.role === 'driver' ? 'Driver' : u.role === 'parent' ? 'Parent'
          : (u.role === 'admin' || u.role === 'driver_admin') ? 'School staff' : 'Unknown');
      }
    }
    out.push({
      recipientId: other, recipientName: name, lastMessage: msgs[0].content.substring(0, 100),
      unreadCount: msgs.filter((m) => m.recipientId === userId && !m.isRead).length,
      lastMessageAt: msgs[0].createdAt || new Date(),
    });
  }
  return out.sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());
}

beforeAll(async () => {
  driverA = await h.loginAs('driverA');
  await h.loginAs('parentA');
  const A = h.ids.companyA;
  const msg = (senderId: string, recipientId: string, content: string, min: number, isRead: boolean, companyId: string = A) =>
    ({ senderId, recipientId, content, companyId, isRead, createdAt: at(min) });
  await h.db.insert(directMessages).values([
    // driverA ↔ parentA: both ways, read and unread, newest is a long text from parentA.
    msg(h.ids.parentA, h.ids.driverA, 'Q477 p1 read', 1, true),
    msg(h.ids.driverA, h.ids.parentA, 'Q477 d1 unread by parent', 2, false),
    msg(h.ids.parentA, h.ids.driverA, 'Q477 p2 unread', 3, false),
    msg(h.ids.parentA, h.ids.driverA, LONG, 30, false),
    // driverA ↔ driverAdminA: newest is driverA's own (unread by the other side).
    msg(h.ids.driverAdminA, h.ids.driverA, 'Q477 da1 read', 5, true),
    msg(h.ids.driverA, h.ids.driverAdminA, 'Q477 d2 to driver admin', 20, false),
    // master → driverA, unread.
    msg(h.ids.master, h.ids.driverA, 'Q477 from the master', 10, false),
    // Company B: parentB → driverA (never with company A's filter), the newest of all.
    msg(h.ids.parentB, h.ids.driverA, 'Q477 company B', 40, false, h.ids.companyB),
  ]);
  // Two messages to driverA at the same time in a new chat (adminA): the pick is by id.
  const tie = await h.db.insert(directMessages).values([
    msg(h.ids.adminA, h.ids.driverA, 'Q477 tie one', 15, false),
    msg(h.ids.adminA, h.ids.driverA, 'Q477 tie two', 15, false),
  ]).returning({ id: directMessages.id });
  tieIds = tie.map((t) => t.id).sort();
});

describe('Q477 the chat list from the newest message of each chat', () => {
  it("driverA's chats with school A's filter: order, names, previews, unread counts and times (red if the newest pick or the unread count changes)", async () => {
    const list = await storage.getConversationsForUser(h.ids.driverA, h.ids.companyA);
    const [tieContent] = (await h.db.select().from(directMessages).where(eq(directMessages.id, tieIds[1]))).map((m) => m.content);
    expect(list.map((c) => [c.recipientId, c.lastMessage, c.unreadCount, c.lastMessageAt.toISOString()])).toEqual([
      [h.ids.parentA, LONG.substring(0, 100), 2, at(30).toISOString()],
      [h.ids.driverAdminA, 'Q477 d2 to driver admin', 0, at(20).toISOString()],
      [h.ids.adminA, tieContent, 2, at(15).toISOString()],
      [h.ids.master, 'Q477 from the master', 1, at(10).toISOString()],
    ]);
    expect(list[0].lastMessage).toHaveLength(100);
    expect(list.find((c) => c.recipientId === h.ids.master)!.recipientName).toBe('School staff');
  });

  it("company B's message never shows with school A's filter (red if the school filter is dropped)", async () => {
    const list = await storage.getConversationsForUser(h.ids.driverA, h.ids.companyA);
    expect(list.map((c) => c.recipientId)).not.toContain(h.ids.parentB);
    const res = await driverA.get('/api/messages/conversations');
    expect(res.status).toBe(200);
    expect((res.body as { recipientId: string }[]).map((c) => c.recipientId)).not.toContain(h.ids.parentB);
  });

  it("the person's own sent messages are never counted as unread (red if they are)", async () => {
    const list = await storage.getConversationsForUser(h.ids.driverA, h.ids.companyA);
    expect(list.find((c) => c.recipientId === h.ids.driverAdminA)!.unreadCount).toBe(0);
    const parentSide = await storage.getConversationsForUser(h.ids.parentA, h.ids.companyA);
    expect(parentSide.find((c) => c.recipientId === h.ids.driverA)!.unreadCount).toBe(1);
  });

  it('two messages at the same time: the one with the larger id is the preview, every time', async () => {
    for (let i = 0; i < 3; i++) {
      const list = await storage.getConversationsForUser(h.ids.driverA, h.ids.companyA);
      const [two] = await h.db.select().from(directMessages).where(eq(directMessages.id, tieIds[1]));
      expect(list.find((c) => c.recipientId === h.ids.adminA)!.lastMessage).toBe(two.content);
    }
  });

  it('GET /api/messages/conversations gives the same list as storage with school A (names included)', async () => {
    const res = await driverA.get('/api/messages/conversations');
    const list = await storage.getConversationsForUser(h.ids.driverA, h.ids.companyA);
    expect(res.body).toEqual(JSON.parse(JSON.stringify(list)));
  });
});

describe('Q477 the old way and the new way give equal results', () => {
  const people = () => [h.ids.driverA, h.ids.parentA, h.ids.driverAdminA, h.ids.master, h.ids.adminA, h.ids.parentB, h.ids.driverB];
  it.each([['with school A', 'A'], ['with school B', 'B'], ['with no filter', '']] as const)('%s, for every person in the messages', async (_label, which) => {
    const companyId = which === 'A' ? h.ids.companyA : which === 'B' ? h.ids.companyB : undefined;
    for (const userId of people()) {
      const now = await storage.getConversationsForUser(userId, companyId);
      const old = await oldConversations(userId, companyId);
      expect(now, `user ${people().indexOf(userId)}`).toEqual(old);
    }
  });
});
