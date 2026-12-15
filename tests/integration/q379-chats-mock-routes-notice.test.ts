// Q379:
// - LEAK-6: GET /api/messages/conversations loads the other users in ONE
//   query (storage.getUsersByIds), with the same name rule as before: a master
//   admin shows as "School staff", a blank-name driver as "Driver", a missing
//   user as "Unknown", never an email. The messages companyId filter stays.
// - The two mock routes (GET /api/driver-assignments, /api/maintenance-requests)
//   are gone.
// - Q115: POST /api/driver/system-notifications with no route to store (no body
//   routeId, no assignedRouteId) → 404 "Route not found", nothing stored.
// Real HTTP + real Postgres. 2 logins (MAX_LOGINS_PER_FILE is 8).
//
// Each title names the clause whose deletion (or change) turns it red.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { directMessages, systemNotifications, users } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser } from './seed';

const h = useIntegrationHarness();

let parentA: Agent;
let driverA: Agent;
let noNameDriver: string;

type Conv = { recipientId: string; recipientName: string; lastMessage: string; unreadCount: number; lastMessageAt: string };

const notesBy = async (senderId: string) =>
  (await h.db.select().from(systemNotifications).where(eq(systemNotifications.senderId, senderId))).length;

beforeAll(async () => {
  noNameDriver = await insertUser(
    { email: 'q379-noname-driver@sbt.test', firstName: null, lastName: null, role: 'driver', companyId: h.ids.companyA },
    { password: false },
  );
  const t = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000);
  await h.db.insert(directMessages).values([
    // Three company-A threads for parentA: driverA (newest), the master, the no-name driver.
    { senderId: h.ids.driverA, recipientId: h.ids.parentA, content: 'A: bus at the corner', companyId: h.ids.companyA, createdAt: t(5) },
    { senderId: h.ids.parentA, recipientId: h.ids.driverA, content: 'A: thanks', companyId: h.ids.companyA, createdAt: t(10), isRead: false },
    { senderId: h.ids.master, recipientId: h.ids.parentA, content: 'A: from the office', companyId: h.ids.companyA, createdAt: t(20) },
    { senderId: noNameDriver, recipientId: h.ids.parentA, content: 'A: running late', companyId: h.ids.companyA, createdAt: t(30) },
    // Company B rows between the same users (bad data), newer than everything:
    // they must not appear, count as unread or become the last message.
    { senderId: h.ids.driverA, recipientId: h.ids.parentA, content: 'B: must not show', companyId: h.ids.companyB, createdAt: t(1) },
    { senderId: h.ids.driverB, recipientId: h.ids.parentA, content: 'B: must not show either', companyId: h.ids.companyB, createdAt: t(2) },
  ]);
  parentA = await h.loginAs('parentA');
  driverA = await h.loginAs('driverA');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Q379 LEAK-6 conversations list', () => {
  it('3 partners → ONE getUsersByIds call with all 3 ids and no getUser call (red if a per-conversation getUser comes back)', async () => {
    const batch = vi.spyOn(storage, 'getUsersByIds');
    const single = vi.spyOn(storage, 'getUser');
    const res = await parentA.get('/api/messages/conversations');
    expect(res.status).toBe(200);
    expect(batch).toHaveBeenCalledTimes(1);
    expect([...batch.mock.calls[0][0]].sort()).toEqual([h.ids.driverA, h.ids.master, noNameDriver].sort());
    // getUser runs for the caller (session and getCaller), never for a partner.
    const partnerLookups = single.mock.calls.filter(([id]) => id !== h.ids.parentA);
    expect(partnerLookups).toEqual([]);
  });

  it('names, order and counts as before: driverA by name, the master as "School staff", the no-name driver as "Driver", newest first, no email (red if the master_admin → "School staff" rule is dropped)', async () => {
    const res = await parentA.get('/api/messages/conversations');
    expect(res.status).toBe(200);
    const body = res.body as Conv[];
    expect(body.map((c) => c.recipientId)).toEqual([h.ids.driverA, h.ids.master, noNameDriver]);
    expect(body.map((c) => c.recipientName)).toEqual(['A-Driver Seed', 'School staff', 'Driver']);
    expect(body[0].lastMessage).toBe('A: bus at the corner');
    expect(body[0].unreadCount).toBe(1);
    expect(body[1].unreadCount).toBe(1);
    expect(JSON.stringify(body)).not.toMatch(/@/);
  });

  it('a partner missing from the batch result shows as "Unknown" (red if the missing-user fallback changes)', async () => {
    const real = storage.getUsersByIds.bind(storage);
    vi.spyOn(storage, 'getUsersByIds').mockImplementation(async (ids: string[]) =>
      (await real(ids)).filter((u) => u.id !== noNameDriver));
    const res = await parentA.get('/api/messages/conversations');
    const body = res.body as Conv[];
    expect(body.find((c) => c.recipientId === noNameDriver)?.recipientName).toBe('Unknown');
  });

  it("cross-tenant: company B messages between the same users don't appear, aren't unread and aren't the last message (red if the `directMessages.companyId` filter is dropped)", async () => {
    const res = await parentA.get('/api/messages/conversations');
    const body = res.body as Conv[];
    expect(body.find((c) => c.recipientId === h.ids.driverB)).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('B: must not show');
    expect(body.find((c) => c.recipientId === h.ids.driverA)?.unreadCount).toBe(1);
  });

  it('getUsersByIds returns only id, names and role (no email or other columns), and [] for no ids', async () => {
    const rows = await storage.getUsersByIds([h.ids.driverA]);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(['firstName', 'id', 'lastName', 'role']);
    expect(await storage.getUsersByIds([])).toEqual([]);
  });
});

describe('Q379 mock routes removed', () => {
  it.each(['/api/driver-assignments', '/api/maintenance-requests'])('GET %s no longer returns the made-up list (red if the mock route is put back)', async (path) => {
    const res = await parentA.get(path);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body ?? '')).not.toContain('Route A3');
    expect(res.text).not.toContain('Brake inspection');
  });
});

describe('Q379 Q115 route-less driver notice', () => {
  const NOTE = { title: 'Q379 note', message: 'Running late', type: 'info' };

  it('on duty, no body routeId and assignedRouteId null → 404 "Route not found", createSystemNotification not called, nothing stored (red if the `!storedRouteId` refusal is removed)', async () => {
    await h.db.update(users).set({ isOnDuty: true, assignedRouteId: null }).where(eq(users.id, h.ids.driverA));
    const create = vi.spyOn(storage, 'createSystemNotification');
    const before = await notesBy(h.ids.driverA);
    const res = await driverA.post('/api/driver/system-notifications').send(NOTE);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Route not found' });
    expect(create).not.toHaveBeenCalled();
    expect(await notesBy(h.ids.driverA)).toBe(before);
  });

  it('positive control: on duty with assignedRouteId routeA → 200, one row on routeA', async () => {
    await h.db.update(users).set({ isOnDuty: true, assignedRouteId: h.ids.routeA }).where(eq(users.id, h.ids.driverA));
    const before = await notesBy(h.ids.driverA);
    const res = await driverA.post('/api/driver/system-notifications').send(NOTE);
    expect(res.status).toBe(200);
    expect(res.body.routeId).toBe(h.ids.routeA);
    expect(await notesBy(h.ids.driverA)).toBe(before + 1);
  });
});
