// Q526: GET /api/system-notifications/unread-count gives the office and a
// driver two more numbers for the cards' "new" labels: fromDrivers and
// fromOffice, the unread rows (is_read not true, NULL counts) of that caller's
// own notice list sent by a driver / by the office. No 200 limit (the list
// holds the 200 newest, Q475). `count` is as before (is_read = false, every
// sender). Real HTTP + real Postgres. Logins: 6 (cap 8). Rows made here are removed.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray, like } from 'drizzle-orm';
import { passwordCredentials, systemNotifications } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const KEY = '/api/system-notifications/unread-count';
const TAG = 'Q526-';

let adminA: Agent;
let driverA: Agent;
let driverAdminA: Agent;
let driverA2: Agent;
type Counts = { count: number; fromDrivers: number; fromOffice: number };
const read = async (a: Agent): Promise<Counts> => {
  const res = await a.get(KEY);
  expect(res.status).toBe(200);
  return res.body as Counts;
};

type Row = typeof systemNotifications.$inferInsert;
const add = async (rows: Row[]) =>
  (await h.db.insert(systemNotifications).values(rows).returning({ id: systemNotifications.id })).map((r) => r.id);
const driverSent = (over: Partial<Row> = {}): Row => ({
  companyId: h.ids.companyA, senderId: h.ids.driverA, senderRole: 'driver', recipientRole: 'route_parents',
  title: `${TAG}driver`, message: 'q526', isRead: false, ...over,
});
const officeSent = (over: Partial<Row> = {}): Row => ({
  companyId: h.ids.companyA, senderId: h.ids.adminA, senderRole: 'admin', recipientRole: 'all_drivers',
  title: `${TAG}office`, message: 'q526', isRead: false, ...over,
});

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
  driverA = await h.loginAs('driverA');
  driverAdminA = await h.loginAs('driverAdminA');
  // Q557: the seed gives driverA2 no password; copy driverA's seeded hash
  // onto it (the q77 pattern; test DB only, removed in afterAll).
  const [credA] = await h.db.select().from(passwordCredentials).where(eq(passwordCredentials.userId, h.ids.driverA));
  await h.db.insert(passwordCredentials).values({ userId: h.ids.driverA2, passwordHash: credA.passwordHash });
  driverA2 = await h.loginAs('driverA2');
});

afterAll(async () => {
  await h.db.delete(systemNotifications).where(like(systemNotifications.title, `${TAG}%`));
  await h.db.delete(passwordCredentials).where(eq(passwordCredentials.userId, h.ids.driverA2));
});

describe('Q526 the reply', () => {
  it('the office and a driver get count, fromDrivers and fromOffice, all whole numbers', async () => {
    for (const a of [adminA, driverA, driverAdminA]) {
      const c = await read(a);
      expect(Object.keys(c).sort()).toEqual(['count', 'fromDrivers', 'fromOffice']);
      for (const v of Object.values(c)) expect(Number.isInteger(v) && v >= 0).toBe(true);
    }
  });
});

describe('Q526 past the 200 newest', () => {
  it('the three oldest unread driver notices count while the office list (200) leaves them out (red if the count stays inside the 200 newest)', async () => {
    const before = await read(adminA);
    const base = Date.UTC(2020, 0, 1);
    const rows: Row[] = [];
    for (let i = 0; i < 203; i++) {
      rows.push(driverSent({ title: `${TAG}old-${i}`, isRead: i >= 3, createdAt: new Date(base + i * 60_000) }));
    }
    // Plus 200 newer read rows, so the list's 200 newest never reach the old ones.
    for (let i = 0; i < 200; i++) rows.push(driverSent({ title: `${TAG}new-${i}`, isRead: true }));
    const ids = await add(rows);
    const oldest = ids.slice(0, 3);

    const list = await adminA.get('/api/system-notifications');
    expect(list.body).toHaveLength(200);
    const shown = new Set((list.body as { id: string }[]).map((n) => n.id));
    for (const id of oldest) expect(shown.has(id)).toBe(false);

    const after = await read(adminA);
    expect(after.fromDrivers).toBe(before.fromDrivers + 3);
    expect(after.count).toBe(before.count + 3);
    expect(after.fromOffice).toBe(before.fromOffice);
    await h.db.delete(systemNotifications).where(inArray(systemNotifications.id, ids));
  });
});

describe('Q526 who counts where', () => {
  it('the office\'s own unread alert is not in fromDrivers, but is in fromOffice and count (red if the sender filter is dropped)', async () => {
    const before = await read(adminA);
    const ids = await add([officeSent()]);
    const after = await read(adminA);
    expect(after.fromDrivers).toBe(before.fromDrivers);
    expect(after.fromOffice).toBe(before.fromOffice + 1);
    expect(after.count).toBe(before.count + 1);
    await h.db.delete(systemNotifications).where(inArray(systemNotifications.id, ids));
  });

  it('a NULL is_read counts in fromDrivers; count stays as before (is_read = false only)', async () => {
    const before = await read(adminA);
    const ids = await add([driverSent({ isRead: null })]);
    const after = await read(adminA);
    expect(after.fromDrivers).toBe(before.fromDrivers + 1);
    expect(after.count).toBe(before.count);
    await h.db.delete(systemNotifications).where(inArray(systemNotifications.id, ids));
  });

  it('driverA: an office alert to all drivers counts in fromOffice; one addressed to another driver never does', async () => {
    const before = await read(driverA);
    const mine = await add([officeSent()]);
    const mid = await read(driverA);
    expect(mid.fromOffice).toBe(before.fromOffice + 1);
    expect(mid.fromDrivers).toBe(before.fromDrivers);
    const a2Before = await read(driverA2);
    const theirs = await add([officeSent({ recipientRole: 'driver', recipientId: h.ids.driverA2 })]);
    expect((await read(driverA)).fromOffice).toBe(mid.fromOffice);
    // Q557: the alert addressed to driverA2 does count for driverA2.
    expect((await read(driverA2)).fromOffice).toBe(a2Before.fromOffice + 1);
    await h.db.delete(systemNotifications).where(inArray(systemNotifications.id, [...mine, ...theirs]));
  });

  it('Q557: a driver-sent notice in driverA\'s own list counts in fromDrivers, never in fromOffice (red if the sender rule is dropped from the driver\'s fromOffice)', async () => {
    const before = await read(driverA);
    const ids = await add([
      driverSent({ senderId: h.ids.driverA2, recipientRole: 'driver', recipientId: h.ids.driverA, title: `${TAG}to-driverA` }),
      driverSent({ senderId: h.ids.driverA2, recipientRole: 'all_drivers', title: `${TAG}to-all-drivers` }),
    ]);
    const after = await read(driverA);
    expect(after.fromDrivers).toBe(before.fromDrivers + 2);
    expect(after.count).toBe(before.count + 2);
    expect(after.fromOffice).toBe(before.fromOffice);
    await h.db.delete(systemNotifications).where(inArray(systemNotifications.id, ids));
  });

  it('Q557: a Driver + Admin counts an office alert that only the office list holds (one addressed to driverA2)', async () => {
    const before = await read(driverAdminA);
    const ids = await add([officeSent({ recipientRole: 'driver', recipientId: h.ids.driverA2, title: `${TAG}only-office-list` })]);
    const list = await driverAdminA.get('/api/system-notifications');
    expect(list.status).toBe(200);
    expect((list.body as { id: string }[]).some((n) => n.id === ids[0])).toBe(true);
    const after = await read(driverAdminA);
    expect(after.fromOffice).toBe(before.fromOffice + 1);
    expect(after.count).toBe(before.count + 1);
    await h.db.delete(systemNotifications).where(inArray(systemNotifications.id, ids));
  });

  it('a Driver + Admin\'s fromOffice counts the office list (the same list its page shows)', async () => {
    const before = await read(driverAdminA);
    const ids = await add([officeSent()]);
    expect((await read(driverAdminA)).fromOffice).toBe(before.fromOffice + 1);
    await h.db.delete(systemNotifications).where(inArray(systemNotifications.id, ids));
  });
});

describe('Q526 another school', () => {
  it('company B\'s unread driver notice and office alert never count for company A\'s office or driver (red if the school is dropped from the count)', async () => {
    const adminWithout = await read(adminA);
    const driverWithout = await read(driverA);
    const bIds = await add([
      driverSent({ companyId: h.ids.companyB, senderId: h.ids.driverB, title: `${TAG}B-driver` }),
      officeSent({ companyId: h.ids.companyB, senderId: h.ids.adminB, title: `${TAG}B-office` }),
    ]);
    // Q557: the rows are there, inside this same case.
    const rows = await h.db.select().from(systemNotifications).where(inArray(systemNotifications.id, bIds));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.companyId === h.ids.companyB && r.isRead === false)).toBe(true);
    expect(await read(adminA)).toEqual(adminWithout);
    expect(await read(driverA)).toEqual(driverWithout);
    await h.db.delete(systemNotifications).where(inArray(systemNotifications.id, bIds));
  });

  it('Q557: a master acting as company A gets company A\'s numbers', async () => {
    const master = await h.loginAs('master');
    const imp = await master.post(`/api/master-admin/impersonate/${h.ids.companyA}`).send({});
    expect(imp.status).toBe(200);
    const ids = await add([officeSent({ title: `${TAG}master-view` }), driverSent({ title: `${TAG}master-view-d` })]);
    const asMaster = await read(master);
    expect(asMaster).toEqual(await read(adminA));
    expect(asMaster.fromOffice).toBeGreaterThanOrEqual(1);
    expect(asMaster.fromDrivers).toBeGreaterThanOrEqual(1);
    await h.db.delete(systemNotifications).where(inArray(systemNotifications.id, ids));
  });

  it('a parent\'s reply is still just { count }', async () => {
    const parent = await h.loginAs('parentA');
    const res = await parent.get(KEY);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['count']);
  });
});
