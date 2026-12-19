// Q403: PATCH /api/my-company checks its body with a schema (homebase at
// most 500 characters, unknown keys dropped), saves the time zone's proper
// name, and refuses a zone Postgres doesn't know (storage.isKnownPgZone; a
// failed probe is a 500 and nothing is saved). Real HTTP + real Postgres.
// Company A starts on America/Chicago and is put back after each test.
// Each title names the clause whose deletion turns it red.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const URL = '/api/my-company';
const START = 'America/Chicago';
const ZONE_MESSAGE = { message: 'Use a full time zone name such as America/Chicago', field: 'timezone', details: { example: 'America/Chicago' } };

let adminA: Agent;
let startHomebaseA: string | null;
let startB: { timezone: string | null; homebaseAddress: string | null };

const companyRow = async (id: string) => (await h.db.select().from(companies).where(eq(companies.id, id)))[0];

beforeAll(async () => {
  // 1 login (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  const a = await companyRow(h.ids.companyA);
  expect(a.timezone).toBe(START);
  startHomebaseA = a.homebaseAddress;
  const b = await companyRow(h.ids.companyB);
  startB = { timezone: b.timezone, homebaseAddress: b.homebaseAddress };
});

afterEach(async () => {
  vi.restoreAllMocks();
  await h.db.update(companies).set({ timezone: START, homebaseAddress: startHomebaseA }).where(eq(companies.id, h.ids.companyA));
});

describe('Q403 the zone\'s proper name', () => {
  it('"america/chicago" → 200 and saved as "America/Chicago" (red if the zone is saved as typed)', async () => {
    await h.db.update(companies).set({ timezone: 'UTC' }).where(eq(companies.id, h.ids.companyA));
    const res = await adminA.patch(URL).send({ timezone: 'america/chicago' });
    expect(res.status).toBe(200);
    expect((await companyRow(h.ids.companyA)).timezone).toBe('America/Chicago');
  });

  it('"UTC" → 200 and saved as "UTC"', async () => {
    const res = await adminA.patch(URL).send({ timezone: 'UTC' });
    expect(res.status).toBe(200);
    expect((await companyRow(h.ids.companyA)).timezone).toBe('UTC');
  });
});

describe('Q403 isKnownPgZone (the real test database)', () => {
  it('America/Chicago → true; Not/AZone → false (red if the catch says true)', async () => {
    expect(await storage.isKnownPgZone('America/Chicago')).toBe(true);
    expect(await storage.isKnownPgZone('Not/AZone')).toBe(false);
  });
});

describe('Q403 the route uses the probe', () => {
  it('probe false → 400 with the exact time-zone message and nothing saved (red if a false probe is treated as OK)', async () => {
    const probe = vi.spyOn(storage, 'isKnownPgZone').mockResolvedValue(false);
    const res = await adminA.patch(URL).send({ timezone: 'America/Denver' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual(ZONE_MESSAGE);
    expect(probe).toHaveBeenCalledWith('America/Denver');
    expect((await companyRow(h.ids.companyA)).timezone).toBe(START);
  });

  it('probe null (the check failed) → 500 and nothing saved (red if a null probe is treated as false)', async () => {
    vi.spyOn(storage, 'isKnownPgZone').mockResolvedValue(null);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await adminA.patch(URL).send({ timezone: 'America/Denver' });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to update company' });
    // Q405: the route no longer logs a fixed word; isKnownPgZone logs the code (mocked here).
    expect(err.mock.calls.filter((c) => c[0] === 'Error updating company:')).toHaveLength(0);
    expect((await companyRow(h.ids.companyA)).timezone).toBe(START);
  });

  it('a homebase-only save never calls the probe', async () => {
    const probe = vi.spyOn(storage, 'isKnownPgZone');
    const res = await adminA.patch(URL).send({ homebaseAddress: '2 Test Way, Example Town' });
    expect(res.status).toBe(200);
    expect(probe).not.toHaveBeenCalled();
  });
});

describe('Q403 the body schema', () => {
  it('a 501-character homebase → 400 and nothing saved; 500 characters → 200 (red if the 500-character limit is dropped)', async () => {
    const long = await adminA.patch(URL).send({ homebaseAddress: 'x'.repeat(501) });
    expect(long.status).toBe(400);
    expect(long.body).toEqual({ message: 'Check the homebase address (500 characters at most)', field: 'homebaseAddress', details: { maxLength: 500 } });
    expect((await companyRow(h.ids.companyA)).homebaseAddress).toBe(startHomebaseA);
    const max = await adminA.patch(URL).send({ homebaseAddress: 'y'.repeat(500) });
    expect(max.status).toBe(200);
  });

  it('an empty homebase "" → 200 and saved as ""; a non-string homebase → 400', async () => {
    const empty = await adminA.patch(URL).send({ homebaseAddress: '' });
    expect(empty.status).toBe(200);
    expect((await companyRow(h.ids.companyA)).homebaseAddress).toBe('');
    expect((await adminA.patch(URL).send({ homebaseAddress: 5 })).status).toBe(400);
  });

  it('an unknown extra key is ignored: 200, and only the supplied field changes', async () => {
    const before = await companyRow(h.ids.companyA);
    const res = await adminA.patch(URL).send({ homebaseAddress: '3 Test Way, Example Town', name: 'Renamed', isActive: false, parentPortalEnabled: false });
    expect(res.status).toBe(200);
    const after = await companyRow(h.ids.companyA);
    expect(after.homebaseAddress).toBe('3 Test Way, Example Town');
    expect(after.name).toBe(before.name);
    expect(after.isActive).toBe(before.isActive);
    expect(after.parentPortalEnabled).toBe(before.parentPortalEnabled);
    expect(after.timezone).toBe(before.timezone);
  });
});

describe('Q403 X-1', () => {
  it('an admin of company A changes only company A\'s row, even with company B\'s id in the body (red if updateCompany is called with anything but user.companyId)', async () => {
    const res = await adminA.patch(URL).send({ homebaseAddress: '4 Test Way, Example Town', timezone: 'America/Denver', companyId: h.ids.companyB, id: h.ids.companyB });
    expect(res.status).toBe(200);
    expect((await companyRow(h.ids.companyA)).homebaseAddress).toBe('4 Test Way, Example Town');
    const b = await companyRow(h.ids.companyB);
    expect({ timezone: b.timezone, homebaseAddress: b.homebaseAddress }).toEqual(startB);
  });
});
