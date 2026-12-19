// Q399a2 (decision T2): PATCH /api/my-company accepts only a full IANA time
// zone name (Area/Place, known to Intl) or exactly 'UTC'. Short names, a name
// with a space and non-strings are refused and nothing is saved; a body
// without timezone leaves it untouched. Real HTTP + real Postgres; company A
// starts on America/Chicago and is put back after each test.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies } from '@shared/schema';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const URL = '/api/my-company';
const START = 'America/Chicago';

let adminA: Agent;
let startHomebase: string | null;

const companyA = async () => (await h.db.select().from(companies).where(eq(companies.id, h.ids.companyA)))[0];

beforeAll(async () => {
  // 1 login (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
  const row = await companyA();
  expect(row.timezone).toBe(START);
  startHomebase = row.homebaseAddress;
});

afterEach(async () => {
  await h.db.update(companies).set({ timezone: START, homebaseAddress: startHomebase }).where(eq(companies.id, h.ids.companyA));
});

describe('Q399a2 company time zone: full names only', () => {
  it.each([
    ['EST', 'EST'],
    ['GMT', 'GMT'],
    ['a name with a space', 'America/New York'],
    ['a number', 5],
  ] as const)('%s → 400 and the zone is unchanged (red if any name Intl accepts is saved)', async (_what, timezone) => {
    const res = await adminA.patch(URL).send({ timezone });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'Use a full time zone name such as America/Chicago', field: 'timezone', details: { example: 'America/Chicago' } });
    expect((await companyA()).timezone).toBe(START);
  });

  it.each(['America/Denver', 'UTC'])('%s → 200 and saved', async (timezone) => {
    const res = await adminA.patch(URL).send({ timezone });
    expect(res.status).toBe(200);
    expect((await companyA()).timezone).toBe(timezone);
  });

  it('America/Chicago → 200', async () => {
    const res = await adminA.patch(URL).send({ timezone: 'America/Chicago' });
    expect(res.status).toBe(200);
    expect((await companyA()).timezone).toBe('America/Chicago');
  });

  it('a body with only another field leaves the zone untouched', async () => {
    const res = await adminA.patch(URL).send({ homebaseAddress: '1 Test Way, Example Town' });
    expect(res.status).toBe(200);
    const row = await companyA();
    expect(row.timezone).toBe(START);
    expect(row.homebaseAddress).toBe('1 Test Way, Example Town');
  });
});
