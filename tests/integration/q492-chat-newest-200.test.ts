// Q492 (LEAK-14): an open chat (GET /api/messages/conversation/:id) loads only
// its newest 200 messages (CHAT_MESSAGE_CAP), picked newest first by time and
// then id, and handed back oldest first. Opening it still marks every unread
// message as read, also ones older than those 200. The school filter stays.
//  - driverA ↔ parentA: 205 messages (m001 oldest … m205 newest); m150 and
//    m151 share one time; m001 (parentA → driverA) is unread; plus one newer
//    message between the same two people in company B (never shown to A).
//  - driverA ↔ driverAdminA: 3 messages, all come back.
// Real HTTP + real Postgres. Logins: 1 (cap 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { directMessages } from '@shared/schema';
import { CHAT_MESSAGE_CAP } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let driverA: Agent;
const base = Date.UTC(2026, 11, 2, 9, 0, 0);
const at = (min: number) => new Date(base + min * 60_000);
const label = (n: number) => `Q492 m${String(n).padStart(3, '0')}`;
type Row = { id: string; content: string; companyId: string | null };

beforeAll(async () => {
  driverA = await h.loginAs('driverA');
  const A = h.ids.companyA;
  const rows = [];
  for (let n = 1; n <= 205; n++) {
    const fromParent = n % 2 === 1;
    rows.push({
      senderId: fromParent ? h.ids.parentA : h.ids.driverA,
      recipientId: fromParent ? h.ids.driverA : h.ids.parentA,
      content: label(n),
      companyId: A,
      // m001 is the one unread message, older than the newest 200.
      isRead: n !== 1,
      createdAt: at(n === 151 ? 150 : n), // m150 and m151: the same time
    });
  }
  // Same two people, another school, newer than everything: never shown to A.
  rows.push({ senderId: h.ids.parentA, recipientId: h.ids.driverA, content: 'Q492 company B', companyId: h.ids.companyB, isRead: true, createdAt: at(500) });
  // A short chat: 3 messages.
  for (let n = 1; n <= 3; n++) {
    rows.push({ senderId: n === 2 ? h.ids.driverAdminA : h.ids.driverA, recipientId: n === 2 ? h.ids.driverA : h.ids.driverAdminA, content: `Q492 short ${n}`, companyId: A, isRead: true, createdAt: at(n) });
  }
  await h.db.insert(directMessages).values(rows);
});

describe('Q492: a chat loads its newest 200 messages', () => {
  it('the cap is 200', () => {
    expect(CHAT_MESSAGE_CAP).toBe(200);
  });

  it('with 205 messages, the newest 200 come back oldest first and m205 is last (deleting .limit(CHAT_MESSAGE_CAP) or taking the oldest turns this red)', async () => {
    const res = await driverA.get(`/api/messages/conversation/${h.ids.parentA}`);
    expect(res.status).toBe(200);
    const body = res.body as Row[];
    expect(body).toHaveLength(200);
    expect(body[0].content).toBe(label(6));
    expect(body[199].content).toBe(label(205));
    const contents = body.map((m) => m.content);
    expect(contents).not.toContain(label(5));
    expect(contents).not.toContain(label(1));
    const times = body.map((m: any) => new Date(m.createdAt).getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it('two messages with the same time keep a fixed order (by id), on every load', async () => {
    const first = (await driverA.get(`/api/messages/conversation/${h.ids.parentA}`)).body as Row[];
    const second = (await driverA.get(`/api/messages/conversation/${h.ids.parentA}`)).body as Row[];
    expect(second.map((m) => m.id)).toEqual(first.map((m) => m.id));
    const tie = first.filter((m) => m.content === label(150) || m.content === label(151));
    expect(tie).toHaveLength(2);
    expect(tie.map((m) => m.id)).toEqual([...tie.map((m) => m.id)].sort());
  });

  it('with 3 messages, all 3 come back oldest first', async () => {
    const res = await driverA.get(`/api/messages/conversation/${h.ids.driverAdminA}`);
    expect(res.status).toBe(200);
    expect((res.body as Row[]).map((m) => m.content)).toEqual(['Q492 short 1', 'Q492 short 2', 'Q492 short 3']);
  });

  it('after opening, unread is 0 although the unread message was older than the 200', async () => {
    await driverA.get(`/api/messages/conversation/${h.ids.parentA}`);
    const unread = await h.db.select().from(directMessages).where(and(
      eq(directMessages.senderId, h.ids.parentA),
      eq(directMessages.recipientId, h.ids.driverA),
      eq(directMessages.isRead, false),
    ));
    expect(unread).toHaveLength(0);
    const [m001] = await h.db.select().from(directMessages).where(eq(directMessages.content, label(1)));
    expect(m001.isRead).toBe(true);
    const count = await driverA.get('/api/messages/unread-count');
    expect(count.status).toBe(200);
    expect(count.body.count).toBe(0);
  });

  it("a company-B message between the same two people doesn't show (deleting the companyId condition turns this red)", async () => {
    // Q536 (X-3): the foreign row is really there, so "not shown" means filtered out.
    const seeded = await h.db.select().from(directMessages).where(eq(directMessages.content, 'Q492 company B'));
    expect(seeded).toHaveLength(1);
    expect(seeded[0]).toMatchObject({ senderId: h.ids.parentA, recipientId: h.ids.driverA, companyId: h.ids.companyB });
    const res = await driverA.get(`/api/messages/conversation/${h.ids.parentA}`);
    const body = res.body as Row[];
    expect(body.map((m) => m.content)).not.toContain('Q492 company B');
    expect(body.every((m) => m.companyId === h.ids.companyA)).toBe(true);
  });
});
