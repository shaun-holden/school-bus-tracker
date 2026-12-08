// Q278: every Zod 400 reply answers `{ message, details: safeIssues(...) }`:
// the field path and a FIXED text only, never Zod's own issues (`errors`),
// whose messages can echo a received value. Each test sends a bad body that
// holds a distinctive value. 2 logins (MAX_LOGINS_PER_FILE is 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { useIntegrationHarness, type Agent } from './harness';
import { SAFE_ISSUE_MESSAGES } from '../../server/zodIssues';

const h = useIntegrationHarness();
const SECRET = 'Q278-SECRET-VALUE';
let adminA: Agent;
let parentA: Agent;

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
  parentA = await h.loginAs('parentA');
});

type Detail = { path: unknown; message: unknown };
type Reply = { status: number; text: string; body: { message?: unknown; details?: unknown } };

// 400, the same message as before, details from the fixed list only, and
// neither the value nor Zod's raw `errors` anywhere in the reply.
function expectSafe400(res: Reply, message: string): Detail[] {
  expect(res.status, res.text).toBe(400);
  expect(res.body.message).toBe(message);
  expect(Object.keys(res.body).sort()).toEqual(['details', 'message']);
  expect(Array.isArray(res.body.details)).toBe(true);
  const details = res.body.details as Detail[];
  expect(details.length).toBeGreaterThan(0);
  for (const d of details) {
    expect(Object.keys(d).sort()).toEqual(['message', 'path']);
    expect(Array.isArray(d.path)).toBe(true);
    expect(SAFE_ISSUE_MESSAGES).toContain(d.message);
  }
  expect(res.text).not.toContain(SECRET);
  expect(res.text).not.toContain('"errors"');
  return details;
}

const at = (details: Detail[], field: string) =>
  details.find((d) => JSON.stringify(d.path) === JSON.stringify([field]))?.message;

describe('Q278 Zod 400 replies send safeIssues only', () => {
  it('PATCH /api/buses/:id (bus UPDATE): `details: safeIssues(error.issues)`, not `errors: error.errors` → 400 "Invalid bus data", the enum value nowhere in the reply', async () => {
    const res = await adminA.patch(`/api/buses/${h.ids.busA}`).send({ status: SECRET });
    const details = expectSafe400(res, 'Invalid bus data');
    expect(at(details, 'status')).toBe('Not an allowed value');
  });

  it('PATCH /api/drivers/:id: `details: safeIssues(error.issues)` → 400 "Invalid driver data", fixed messages only', async () => {
    const res = await adminA.patch(`/api/drivers/${h.ids.driverA}`).send({ email: SECRET });
    const details = expectSafe400(res, 'Invalid driver data');
    expect(at(details, 'email')).toBe('Wrong format');
  });

  it('POST /api/students: `details: safeIssues(error.issues)` → 400 "Invalid student data", fixed messages only', async () => {
    const res = await adminA.post('/api/students').send({ firstName: 'Q278', lastName: 'Kid', isActive: SECRET });
    const details = expectSafe400(res, 'Invalid student data');
    expect(at(details, 'isActive')).toBe('Wrong type');
  });

  it('PUT /api/students/:id: `details: safeIssues(error.issues)` → 400 "Invalid student data", fixed messages only', async () => {
    const res = await adminA.put(`/api/students/${h.ids.studentA}`).send({ isActive: SECRET });
    const details = expectSafe400(res, 'Invalid student data');
    expect(at(details, 'isActive')).toBe('Wrong type');
  });

  it('PATCH /api/schools/:id: `details: safeIssues(error.issues)` → 400 "Invalid school data", fixed messages only', async () => {
    const res = await adminA.patch(`/api/schools/${h.ids.schoolA}`).send({ name: [SECRET] });
    const details = expectSafe400(res, 'Invalid school data');
    expect(at(details, 'name')).toBe('Wrong type');
  });

  it('POST /api/device-tokens: `details: safeIssues(parsed.error.issues)` → 400 "Invalid device token", the enum value nowhere in the reply', async () => {
    const res = await parentA.post('/api/device-tokens').send({ token: 'q278-token', platform: SECRET });
    const details = expectSafe400(res, 'Invalid device token');
    expect(at(details, 'platform')).toBe('Not an allowed value');
  });

  it('POST /api/auth/delete-account (customAuth): `details: safeIssues(parsed.error.issues)` → 400 "Invalid request", fixed messages only, the account untouched', async () => {
    const res = await parentA.post('/api/auth/delete-account').send({ password: [SECRET] });
    const details = expectSafe400(res, 'Invalid request');
    expect(at(details, 'password')).toBe('Wrong type');
    // Still signed in: the bad request deleted nothing.
    expect((await parentA.get('/api/auth/user')).status).toBe(200);
  });
});
