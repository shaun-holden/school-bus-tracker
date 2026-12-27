// Q458: the parent portal turned off (companies.parentPortalEnabled = false).
// The setting is read in five places in server/ today: link-code create and
// regenerate (admin, 403), link-child (the code's school, 403), a parent's
// messaging contacts (empty list), and the push fence
// (storage.filterPushRecipients drops parents). The parent reads have no check.
//  1. Every signed-in parent route: called by parentA with school A's portal on
//     (it works: a 2xx, the positive control), then off, and the off answer is
//     pinned: GATED (refused or emptied) or OPEN (works the same; listed in
//     dev2-q458-report.md under 'Open with the portal off' for DeShaun).
//  2. Decided already, checked exactly: with the portal off, a driver may still
//     message a parent (stored, no push), and parents get no pushes.
//  3. A parent with children in two schools (parentNull: studentA in school A,
//     studentB in school B): only school A, with the portal off, is affected.
// Every row a call writes is put back. Real HTTP + real Postgres. Logins: 6
// (cap 8).
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  attendance, companies, deviceTokens, directMessages, linkCodes, notificationReads, parentChildLinks,
  parentNotifications, studentCheckIns, students, systemNotifications, users,
} from '@shared/schema';
import { pushService } from '../../server/pushService';
import { linkRedeemIpLimiter, linkRedeemUserLimiter } from '../../server/routes';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

const SOON = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
interface Call { name: string; method: 'get' | 'post' | 'put' | 'patch' | 'delete'; path: () => string; body?: () => Record<string, unknown> }

/** Every signed-in parent route (q452's PARENT_OPEN list, less the public ones), with a body that works. */
const PARENT_CALLS: Call[] = [
  { name: 'GET /api/students', method: 'get', path: () => '/api/students' },
  { name: 'GET /api/students/:id', method: 'get', path: () => `/api/students/${h.ids.studentA}` },
  { name: 'PUT /api/students/:id', method: 'put', path: () => `/api/students/${h.ids.studentA}`, body: () => ({ firstName: 'Qeight' }) },
  { name: 'GET /api/my-children', method: 'get', path: () => '/api/my-children' },
  { name: 'GET /api/parent/children-buses', method: 'get', path: () => '/api/parent/children-buses' },
  { name: 'GET /api/parent/children-attendance', method: 'get', path: () => '/api/parent/children-attendance' },
  { name: 'GET /api/parent/stop-progress/:studentId', method: 'get', path: () => `/api/parent/stop-progress/${h.ids.studentA}` },
  { name: 'GET /api/parent/route-skips', method: 'get', path: () => '/api/parent/route-skips' },
  { name: 'POST /api/students/:studentId/absence', method: 'post', path: () => `/api/students/${h.ids.studentA}/absence`, body: () => ({ date: SOON, notes: 'Q458 away' }) },
  { name: 'GET /api/parent-notifications', method: 'get', path: () => '/api/parent-notifications' },
  { name: 'GET /api/parent-notifications/unread-count', method: 'get', path: () => '/api/parent-notifications/unread-count' },
  { name: 'POST /api/notifications/:id/read', method: 'post', path: () => `/api/notifications/${h.ids.noticeA}/read`, body: () => ({}) },
  { name: 'POST /api/notifications/mark-all-read', method: 'post', path: () => '/api/notifications/mark-all-read', body: () => ({}) },
  { name: 'GET /api/system-notifications', method: 'get', path: () => '/api/system-notifications' },
  { name: 'GET /api/system-notifications/unread-count', method: 'get', path: () => '/api/system-notifications/unread-count' },
  { name: 'GET /api/messages/contacts', method: 'get', path: () => '/api/messages/contacts' },
  { name: 'GET /api/messages/conversations', method: 'get', path: () => '/api/messages/conversations' },
  { name: 'GET /api/messages/conversation/:recipientId', method: 'get', path: () => `/api/messages/conversation/${h.ids.driverA}` },
  { name: 'GET /api/messages/unread-count', method: 'get', path: () => '/api/messages/unread-count' },
  { name: 'POST /api/messages', method: 'post', path: () => '/api/messages', body: () => ({ recipientId: h.ids.driverA, content: 'Q458 from a parent' }) },
  { name: 'POST /api/check-in/enable', method: 'post', path: () => '/api/check-in/enable', body: () => ({ studentId: h.ids.studentA, deviceId: 'q458-phone' }) },
  { name: 'GET /api/check-in/status', method: 'get', path: () => '/api/check-in/status' },
  { name: 'POST /api/check-in/disable', method: 'post', path: () => '/api/check-in/disable', body: () => ({ studentId: h.ids.studentA }) },
  { name: 'POST /api/parent/set-check-in', method: 'post', path: () => '/api/parent/set-check-in', body: () => ({ studentId: h.ids.studentA, status: 'riding' }) },
  { name: 'POST /api/device-tokens', method: 'post', path: () => '/api/device-tokens', body: () => ({ token: 'q458-web-token-0001', platform: 'web' }) },
  { name: 'DELETE /api/device-tokens', method: 'delete', path: () => '/api/device-tokens', body: () => ({ token: 'q458-web-token-0001', platform: 'web' }) },
  { name: 'GET /api/company/features', method: 'get', path: () => '/api/company/features' },
  { name: 'GET /api/business/status', method: 'get', path: () => '/api/business/status' },
];

/** The off answer today: 'open' = works as with the portal on; a number = refused with it; 'empty' = 2xx with an empty list. */
const PORTAL_OFF: Record<string, 'open' | 'empty' | number> = {
  'GET /api/students': 'open',
  'GET /api/students/:id': 'open',
  'PUT /api/students/:id': 'open',
  'GET /api/my-children': 'open',
  'GET /api/parent/children-buses': 'open',
  'GET /api/parent/children-attendance': 'open',
  'GET /api/parent/stop-progress/:studentId': 'open',
  'GET /api/parent/route-skips': 'open',
  'POST /api/students/:studentId/absence': 'open',
  'GET /api/parent-notifications': 'open',
  'GET /api/parent-notifications/unread-count': 'open',
  'POST /api/notifications/:id/read': 'open',
  'POST /api/notifications/mark-all-read': 'open',
  'GET /api/system-notifications': 'open',
  'GET /api/system-notifications/unread-count': 'open',
  'GET /api/messages/contacts': 'empty',
  'GET /api/messages/conversations': 'open',
  'GET /api/messages/conversation/:recipientId': 'open',
  'GET /api/messages/unread-count': 'open',
  'POST /api/messages': 404,
  'POST /api/check-in/enable': 'open',
  'GET /api/check-in/status': 'open',
  'POST /api/check-in/disable': 'open',
  'POST /api/parent/set-check-in': 'open',
  'POST /api/device-tokens': 'open',
  'DELETE /api/device-tokens': 'open',
  'GET /api/company/features': 'open',
  'GET /api/business/status': 'open',
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const WATCHED: any[] = [
  notificationReads, studentCheckIns, deviceTokens, directMessages, attendance, parentChildLinks, linkCodes,
  parentNotifications, systemNotifications, students, users,
];
const key = (r: unknown) => JSON.stringify(r);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const snapshot = async (): Promise<any[][]> => Promise.all(WATCHED.map((t) => h.db.select().from(t)));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function restore(before: any[][]): Promise<void> {
  const now = await snapshot();
  for (let i = 0; i < WATCHED.length; i++) {
    const t = WATCHED[i];
    const was = new Map(before[i].map((r) => [r.id, r]));
    for (const r of now[i]) {
      const old = was.get(r.id);
      if (!old) await h.db.delete(t).where(eq(t.id, r.id));
      else if (key(old) !== key(r)) {
        const { id: _id, ...rest } = old;
        await h.db.update(t).set(rest).where(eq(t.id, r.id));
      }
    }
  }
  const again = await snapshot();
  for (let i = 0; i < WATCHED.length; i++) expect(again[i].map(key).sort(), 'rows put back').toEqual(before[i].map(key).sort());
}

const setPortal = async (companyId: string, on: boolean) => {
  await h.db.update(companies).set({ parentPortalEnabled: on }).where(eq(companies.id, companyId));
};
const SENDERS = ['sendToDevices', 'sendToDevice', 'sendToUser', 'sendToUsers', 'notifyUsersOfAlert', 'notifyNewMessage'] as const satisfies ReadonlyArray<keyof typeof pushService>;
/** Every user id any pushService sender was called for since the last clear. */
function pushedTo(): string[] {
  const ids: string[] = [];
  for (const name of SENDERS) {
    for (const call of vi.mocked(pushService[name]).mock.calls) {
      const first = call[0] as unknown;
      if (Array.isArray(first)) ids.push(...(first as string[]));
      else if (typeof first === 'string') ids.push(first);
    }
  }
  return ids;
}
const flush = () => new Promise((r) => setImmediate(r));
const clearPush = () => { for (const name of SENDERS) vi.mocked(pushService[name]).mockClear(); };
const isEmptyList = (body: unknown) =>
  Array.isArray(body) ? body.length === 0 : !!body && typeof body === 'object' && Object.values(body).some((v) => Array.isArray(v) && v.length === 0);

const ag = {} as Record<'parentA' | 'driverA' | 'driverB' | 'parentNull' | 'adminA' | 'adminB', Agent>;
const sweep = new Map<string, { on: number; off: number; onBody: unknown; offBody: unknown; onText: string; offText: string }>();
let codeA = '';
let codeB = '';

async function call(a: Agent, c: Call) {
  const req = a[c.method](c.path());
  return c.body ? req.send(c.body()) : req;
}

beforeAll(async () => {
  for (const p of ['parentA', 'driverA', 'driverB', 'parentNull', 'adminA', 'adminB'] as const) ag[p] = await h.loginAs(p);
  // Drivers on duty for the message sends (put back in afterAll).
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date() }).where(eq(users.id, h.ids.driverA));
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date() }).where(eq(users.id, h.ids.driverB));
  for (const c of PARENT_CALLS) {
    await setPortal(h.ids.companyA, true);
    let before = await snapshot();
    const on = await call(ag.parentA, c);
    await restore(before);
    await setPortal(h.ids.companyA, false);
    before = await snapshot();
    const off = await call(ag.parentA, c);
    await restore(before);
    sweep.set(c.name, { on: on.status, off: off.status, onBody: on.body, offBody: off.body, onText: on.text, offText: off.text });
  }
  await setPortal(h.ids.companyA, true);

  // Two schools: parentNull (no company) gets studentA (school A) and studentB
  // (school B), plus one new child in each school with a fresh link code.
  await h.db.insert(parentChildLinks).values([
    { parentId: h.ids.parentNull, studentId: h.ids.studentA },
    { parentId: h.ids.parentNull, studentId: h.ids.studentB },
  ]);
  const kids = await h.db.insert(students).values([
    { companyId: h.ids.companyA, firstName: 'Qeight', lastName: 'Akid', parentId: h.ids.adminA },
    { companyId: h.ids.companyB, firstName: 'Qeight', lastName: 'Bkid', parentId: h.ids.adminB },
  ]).returning({ id: students.id });
  codeA = 'Q458-CODE-A-01';
  codeB = 'Q458-CODE-B-01';
  await h.db.insert(linkCodes).values([
    { code: codeA, studentId: kids[0].id, companyId: h.ids.companyA, createdById: h.ids.adminA, status: 'active', maxUses: 2, usesCount: 0, expiresAt: new Date('2099-01-01T00:00:00Z') },
    { code: codeB, studentId: kids[1].id, companyId: h.ids.companyB, createdById: h.ids.adminB, status: 'active', maxUses: 2, usesCount: 0, expiresAt: new Date('2099-01-01T00:00:00Z') },
  ]);
}, 240_000);

afterAll(async () => {
  await setPortal(h.ids.companyA, true);
  await setPortal(h.ids.companyB, true);
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null }).where(eq(users.id, h.ids.driverA));
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null }).where(eq(users.id, h.ids.driverB));
});

beforeEach(() => clearPush());

describe('Q458 every parent route, portal on then off', () => {
  it.each(PARENT_CALLS.map((c) => [c.name] as const))('%s', (name) => {
    const r = sweep.get(name)!;
    expect(r.on, `${name} portal on works (${r.onText.slice(0, 120)})`).toBeGreaterThanOrEqual(200);
    expect(r.on, `${name} portal on works (${r.onText.slice(0, 120)})`).toBeLessThan(300);
    const want = PORTAL_OFF[name];
    if (want === 'open') {
      expect(r.off, `${name} portal off: open today (${r.offText.slice(0, 120)})`).toBe(r.on);
      // A read gives the same answer (features shows the flag itself).
      if (name.startsWith('GET ') && name !== 'GET /api/company/features') {
        expect(JSON.stringify(r.offBody), `${name} portal off: the same answer`).toBe(JSON.stringify(r.onBody));
      }
    } else if (want === 'empty') {
      expect(isEmptyList(r.onBody), `${name} portal on: not empty (positive control)`).toBe(false);
      expect(r.off, `${name} portal off`).toBeLessThan(300);
      expect(isEmptyList(r.offBody), `${name} portal off: an empty list (red if the portal check is dropped)`).toBe(true);
    } else {
      expect(r.off, `${name} portal off: refused (red if the portal check is dropped)`).toBe(want);
    }
  });

  it('every parent route has a pinned portal-off answer', () => {
    expect(Object.keys(PORTAL_OFF).sort()).toEqual(PARENT_CALLS.map((c) => c.name).sort());
  });
});

describe('Q458 decided: drivers may still message parents, parents get no pushes', () => {
  it('positive control: portal on, driverA → parentA is stored and pushed to parentA', async () => {
    const before = await snapshot();
    const res = await ag.driverA.post('/api/messages').send({ recipientId: h.ids.parentA, content: 'Q458 portal on' });
    await flush();
    expect(res.status).toBe(200);
    expect(pushedTo()).toContain(h.ids.parentA);
    await restore(before);
  });

  it('portal off: driverA → parentA is still stored (200, the row read back) but nothing is pushed (red if the push fence stops dropping parents)', async () => {
    await setPortal(h.ids.companyA, false);
    const before = await snapshot();
    try {
      const res = await ag.driverA.post('/api/messages').send({ recipientId: h.ids.parentA, content: 'Q458 portal off' });
      await flush();
      expect(res.status).toBe(200);
      const rows = await h.db.select().from(directMessages).where(eq(directMessages.id, res.body.id));
      expect(rows.map((r) => [r.senderId, r.recipientId, r.content])).toEqual([[h.ids.driverA, h.ids.parentA, 'Q458 portal off']]);
      expect(pushedTo()).toEqual([]);
    } finally {
      await restore(before);
      await setPortal(h.ids.companyA, true);
    }
  });

  it('positive control: portal on, an office alert to everyone pushes to parentA', async () => {
    const before = await snapshot();
    const res = await ag.adminA.post('/api/notifications').send({ type: 'info', title: 'Q458 alert', message: 'Q458 to all', isGlobal: true });
    await flush();
    expect(res.status).toBe(200);
    expect(pushedTo()).toContain(h.ids.parentA);
    await restore(before);
  });

  it('portal off: the same alert is saved but pushes to no parent (red if the push fence stops dropping parents)', async () => {
    await setPortal(h.ids.companyA, false);
    const before = await snapshot();
    try {
      const res = await ag.adminA.post('/api/notifications').send({ type: 'info', title: 'Q458 alert', message: 'Q458 to all', isGlobal: true });
      await flush();
      expect(res.status).toBe(200);
      expect(pushedTo()).not.toContain(h.ids.parentA);
      expect(pushedTo()).not.toContain(h.ids.parentNull);
    } finally {
      await restore(before);
      await setPortal(h.ids.companyA, true);
    }
  });
});

describe('Q458 a parent with children in two schools: only the school with the portal off is affected', () => {
  beforeAll(async () => {
    await setPortal(h.ids.companyA, false);
    await setPortal(h.ids.companyB, true);
  });
  afterAll(async () => {
    await setPortal(h.ids.companyA, true);
  });

  it('driverA (school A, off) → parentNull: stored, no push; driverB (school B, on) → parentNull: stored and pushed (red if the fence drops by the parent instead of the school)', async () => {
    const before = await snapshot();
    const a = await ag.driverA.post('/api/messages').send({ recipientId: h.ids.parentNull, content: 'Q458 from school A' });
    await flush();
    expect(a.status, a.text.slice(0, 120)).toBe(200);
    expect(pushedTo()).toEqual([]);
    clearPush();
    const b = await ag.driverB.post('/api/messages').send({ recipientId: h.ids.parentNull, content: 'Q458 from school B' });
    await flush();
    expect(b.status, b.text.slice(0, 120)).toBe(200);
    expect(pushedTo()).toContain(h.ids.parentNull);
    await restore(before);
  });

  it("school A's alert to everyone skips parentNull; school B's reaches them", async () => {
    const before = await snapshot();
    expect((await ag.adminA.post('/api/notifications').send({ type: 'info', title: 'Q458 A', message: 'Q458 A all', isGlobal: true })).status).toBe(200);
    await flush();
    expect(pushedTo()).not.toContain(h.ids.parentNull);
    clearPush();
    expect((await ag.adminB.post('/api/notifications').send({ type: 'info', title: 'Q458 B', message: 'Q458 B all', isGlobal: true })).status).toBe(200);
    await flush();
    expect(pushedTo()).toContain(h.ids.parentNull);
    await restore(before);
  });

  it("a code from school A (off) is refused 403; a code from school B (on) links the child (red if link-child's portal check is dropped)", async () => {
    const before = await snapshot();
    for (const k of [`user:${h.ids.parentNull}`]) await linkRedeemUserLimiter.resetKey(k);
    for (const k of ['::ffff:127.0.0.1', '127.0.0.1', '::1']) await linkRedeemIpLimiter.resetKey(k);
    try {
      const a = await ag.parentNull.post('/api/link-child').send({ code: codeA });
      expect(a.status, a.text.slice(0, 120)).toBe(403);
      const b = await ag.parentNull.post('/api/link-child').send({ code: codeB });
      expect(b.status, b.text.slice(0, 120)).toBe(200);
    } finally {
      await restore(before);
    }
  });

  it("parentNull still reads both children with school A's portal off (open today)", async () => {
    const res = await ag.parentNull.get('/api/my-children');
    expect(res.status).toBe(200);
    const ids = (res.body as { id: string }[]).map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining([h.ids.studentA, h.ids.studentB]));
  });
});
