// Q405: every route derives the school's zone with companyZone (a blank or
// unknown stored zone is UTC, never a 500); PATCH /api/my-company refuses a
// body that isn't an object; GET and PATCH /api/my-company reply with a fixed
// pick of fields, never the whole companies row; isKnownPgZone logs the code
// of a failed check. Real HTTP + real Postgres. Company A starts on
// America/Chicago and is put back after each test. Every value is made up.
// Each title names the clause whose deletion turns it red.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies, studentCheckIns, type Company } from '@shared/schema';
import { db } from '../../server/db';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const URL = '/api/my-company';
const PICK = ['homebaseAddress', 'id', 'name', 'timezone'];
const HIDDEN: (keyof Company)[] = [
  'stripeCustomerId', 'stripeSubscriptionId', 'stripePriceId', 'ownerUserId',
  'approvedBy', 'suspendedBy', 'suspensionReason',
];
// Made-up values for the fields that must never leave the server.
const SECRET_FIELDS = {
  stripeCustomerId: 'cus_madeup_q405',
  stripeSubscriptionId: 'sub_madeup_q405',
  stripePriceId: 'price_madeup_q405',
  ownerUserId: 'owner-madeup-q405',
  approvedBy: 'approver-madeup-q405',
  suspendedBy: 'suspender-madeup-q405',
  suspensionReason: 'made-up reason q405',
};

let adminA: Agent;
let parentA: Agent;
let startA: Company;
let startB: Company;

const companyRow = async (id: string): Promise<Company> =>
  (await h.db.select().from(companies).where(eq(companies.id, id)))[0];

function restoreFields(c: Company) {
  return {
    timezone: c.timezone,
    homebaseAddress: c.homebaseAddress,
    stripeCustomerId: c.stripeCustomerId,
    stripeSubscriptionId: c.stripeSubscriptionId,
    stripePriceId: c.stripePriceId,
    ownerUserId: c.ownerUserId,
    approvedBy: c.approvedBy,
    suspendedBy: c.suspendedBy,
    suspensionReason: c.suspensionReason,
  };
}

beforeAll(async () => {
  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  parentA = await h.loginAs('parentA');
  startA = await companyRow(h.ids.companyA);
  startB = await companyRow(h.ids.companyB);
  expect(startA.timezone).toBe('America/Chicago');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await h.db.delete(studentCheckIns);
  await h.db.update(companies).set(restoreFields(startA)).where(eq(companies.id, h.ids.companyA));
  await h.db.update(companies).set(restoreFields(startB)).where(eq(companies.id, h.ids.companyB));
});

describe('Q405 one zone helper: a bad stored zone is UTC, never a 500', () => {
  for (const stored of ['', 'Not/AZone', 'EST nonsense']) {
    it(`stored zone ${JSON.stringify(stored)}: POST /api/check-in/enable → 200 as for UTC (red if the check-in enable handler drops companyZone(company?.timezone))`, async () => {
      await h.db.update(companies).set({ timezone: stored }).where(eq(companies.id, h.ids.companyA));
      const res = await parentA.post('/api/check-in/enable').send({ studentId: h.ids.studentA, deviceId: 'made-up-device-q405' });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('waiting');
      const rows = await h.db.select().from(studentCheckIns).where(eq(studentCheckIns.studentId, h.ids.studentA));
      expect(rows).toHaveLength(1);
    });

    it(`stored zone ${JSON.stringify(stored)}: POST /api/parent/set-check-in riding and not_riding → 200 as for UTC (red if the set-check-in handler drops companyZone(company?.timezone))`, async () => {
      await h.db.update(companies).set({ timezone: stored }).where(eq(companies.id, h.ids.companyA));
      const riding = await parentA.post('/api/parent/set-check-in').send({ studentId: h.ids.studentA, status: 'riding' });
      expect(riding.status).toBe(200);
      expect(riding.body.success).toBe(true);
      const notRiding = await parentA.post('/api/parent/set-check-in').send({ studentId: h.ids.studentA, status: 'not_riding' });
      expect(notRiding.status).toBe(200);
      expect(notRiding.body.success).toBe(true);
    });
  }
});

describe('Q405 PATCH /api/my-company refuses a body that is not an object', () => {
  it('an array body → 400 "Send the settings as an object" and nothing saved (red if the non-object check is dropped)', async () => {
    const res = await adminA.patch(URL).set('Content-Type', 'application/json').send(JSON.stringify([{ timezone: 'America/Denver' }]));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'Send the settings as an object', details: { expected: 'object' } });
    const row = await companyRow(h.ids.companyA);
    expect(row.timezone).toBe(startA.timezone);
    expect(row.homebaseAddress).toBe(startA.homebaseAddress);
  });

  it('Q413: a bad zone or homebase 400 never echoes the submitted value (red if details carries the input)', async () => {
    const badZone = 'Q413/Made_Up_Zone';
    const zone = await adminA.patch(URL).send({ timezone: badZone });
    expect(zone.status).toBe(400);
    expect(zone.text).not.toContain(badZone);
    const badHomebase = 'Q413-made-up-' + 'z'.repeat(500);
    const homebase = await adminA.patch(URL).send({ homebaseAddress: badHomebase });
    expect(homebase.status).toBe(400);
    expect(homebase.text).not.toContain('Q413-made-up-');
    // Q423: nothing was saved.
    const row = await companyRow(h.ids.companyA);
    expect(row.timezone).toBe(startA.timezone);
    expect(row.homebaseAddress).toBe(startA.homebaseAddress);
  });

  it('a JSON string body → 400 and nothing saved (the JSON parser refuses it before the route)', async () => {
    const res = await adminA.patch(URL).set('Content-Type', 'application/json').send('"America/Denver"');
    expect(res.status).toBe(400);
    const row = await companyRow(h.ids.companyA);
    expect(row.timezone).toBe(startA.timezone);
    expect(row.homebaseAddress).toBe(startA.homebaseAddress);
  });
});

describe('Q405 the settings reply is a fixed pick', () => {
  it('GET /api/my-company has exactly id, name, homebaseAddress, timezone, even when the row holds payment and suspension values (red if the reply is the whole row)', async () => {
    await h.db.update(companies).set(SECRET_FIELDS).where(eq(companies.id, h.ids.companyA));
    // Q413 (X-3): the made-up values really landed.
    expect((await companyRow(h.ids.companyA)).stripeCustomerId).toBe(SECRET_FIELDS.stripeCustomerId);
    const res = await adminA.get(URL);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(PICK);
    for (const k of HIDDEN) expect(res.body).not.toHaveProperty(k);
    const text = JSON.stringify(res.body);
    for (const v of Object.values(SECRET_FIELDS)) expect(text).not.toContain(v);
  });

  it('PATCH /api/my-company replies with the same pick (red if the PATCH reply is the whole row)', async () => {
    await h.db.update(companies).set(SECRET_FIELDS).where(eq(companies.id, h.ids.companyA));
    // Q413 (X-3): the made-up values really landed.
    expect((await companyRow(h.ids.companyA)).stripeCustomerId).toBe(SECRET_FIELDS.stripeCustomerId);
    const res = await adminA.patch(URL).send({ homebaseAddress: '1 Made Up Depot Rd' });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(PICK);
    expect(res.body.homebaseAddress).toBe('1 Made Up Depot Rd');
    const text = JSON.stringify(res.body);
    for (const v of Object.values(SECRET_FIELDS)) expect(text).not.toContain(v);
  });

  it('X-1: admin A\'s GET returns company A\'s row, never company B\'s (red if the handler stops reading getCompanyById(user.companyId))', async () => {
    await h.db.update(companies).set({ homebaseAddress: 'B made-up depot' }).where(eq(companies.id, h.ids.companyB));
    // Q413 (X-3): company B's made-up homebase really landed.
    expect((await companyRow(h.ids.companyB)).homebaseAddress).toBe('B made-up depot');
    const res = await adminA.get(URL);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(h.ids.companyA);
    expect(res.body.id).not.toBe(h.ids.companyB);
    expect(res.body.homebaseAddress).not.toBe('B made-up depot');
  });
});

describe('Q405 isKnownPgZone logs the code of a failed check', () => {
  it('a forced non-22023 error → null and one "Zone check failed:" line with the code only (red if the catch stops logging)', async () => {
    const forced = Object.assign(new Error('made-up failure with private text'), { code: '57014' });
    vi.spyOn(db, 'execute').mockRejectedValueOnce(forced);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await storage.isKnownPgZone('America/Chicago')).toBeNull();
    const lines = err.mock.calls.filter((c) => c[0] === 'Zone check failed:');
    expect(lines).toEqual([['Zone check failed:', '57014']]);
    for (const call of err.mock.calls) {
      for (const arg of call) {
        expect(arg).not.toBeInstanceOf(Error);
        expect(String(arg)).not.toContain('private text');
      }
    }
  });
});
