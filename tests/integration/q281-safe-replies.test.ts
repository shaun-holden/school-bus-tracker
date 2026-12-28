// Q281: HTTP tests for the 5 Zod 400 replies that only the Q278 source guard
// covered (POST drivers, DELETE device-tokens, the location update, the
// vehicle issue, the driver task), and the fixed bad-JSON / too-large replies
// from the app.ts error handler. Each sends a distinctive value and checks it
// is nowhere in the reply. 3 logins (MAX_LOGINS_PER_FILE is 8).
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { useIntegrationHarness, type Agent } from './harness';
import { SAFE_ISSUE_MESSAGES } from '../../server/zodIssues';
import { clientErrorMessage } from '../../server/app';
import { storage } from '../../server/storage';

const h = useIntegrationHarness();
const SECRET = 'Q281-SECRET-VALUE';
let adminA: Agent;
let parentA: Agent;
let driverA: Agent;

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
  parentA = await h.loginAs('parentA');
  driverA = await h.loginAs('driverA');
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

describe('Q281 the 5 guard-only Zod 400 replies send safeIssues only', () => {
  it('POST /api/drivers: `details: safeIssues(error.issues)` → 400 "Invalid driver data", fixed messages only', async () => {
    // Company A is at its staff cap in the seed; the cap is not what this tests.
    const allowed: Awaited<ReturnType<typeof storage.canCreateUser>> = { allowed: true };
    const capSpy = vi.spyOn(storage, 'canCreateUser').mockResolvedValueOnce(allowed);
    const res = await adminA.post('/api/drivers').send({ firstName: 'Qtwoeightone', lastName: 'Driver', email: SECRET });
    capSpy.mockRestore();
    const details = expectSafe400(res, 'Invalid driver data');
    expect(at(details, 'email')).toBe('Wrong format');
  });

  it('DELETE /api/device-tokens: `details: safeIssues(parsed.error.issues)` → 400 "Invalid device token", the enum value nowhere in the reply', async () => {
    const res = await parentA.delete('/api/device-tokens').send({ token: 'q281-token', platform: SECRET });
    const details = expectSafe400(res, 'Invalid device token');
    expect(at(details, 'platform')).toBe('Not an allowed value');
  });

  it('PUT /api/buses/:busId/location: `details: safeIssues(parsed.error.issues)` → 400 "Invalid location data", fixed messages only', async () => {
    const res = await adminA.put(`/api/buses/${h.ids.busA}/location`).send({ latitude: SECRET, longitude: 0 });
    const details = expectSafe400(res, 'Invalid location data');
    expect(at(details, 'latitude')).toBe('Wrong type');
  });

  it('POST /api/vehicle-issues: `details: safeIssues(error.issues)` → 400 "Invalid vehicle issue", fixed messages only', async () => {
    const res = await driverA.post('/api/vehicle-issues').send({ busId: h.ids.busA, issueType: [SECRET], description: 'q281' });
    const details = expectSafe400(res, 'Invalid vehicle issue');
    expect(at(details, 'issueType')).toBe('Wrong type');
  });

  it('POST /api/driver-tasks: `details: safeIssues(error.issues)` → 400 "Invalid driver task", fixed messages only', async () => {
    const res = await adminA.post('/api/driver-tasks').send({ title: [SECRET], assignedToId: h.ids.driverA });
    const details = expectSafe400(res, 'Invalid driver task');
    expect(at(details, 'title')).toBe('Wrong type');
  });
});

describe('Q281 app.ts error handler: fixed messages below 500', () => {
  it('clientErrorMessage: entity.parse.failed → "Malformed JSON", entity.too.large → "Request body too large", anything else → "Bad request"', () => {
    expect(clientErrorMessage('entity.parse.failed')).toBe('Malformed JSON');
    expect(clientErrorMessage('entity.too.large')).toBe('Request body too large');
    expect(clientErrorMessage('encoding.unsupported')).toBe('Bad request');
    expect(clientErrorMessage(undefined)).toBe('Bad request');
  });

  it('a malformed JSON body (entity.parse.failed) → 400 { message: "Malformed JSON" } only, never err.message (red if the parser text, which quotes the body, comes back)', async () => {
    const res = await parentA
      .post('/api/device-tokens')
      .set('Content-Type', 'application/json')
      .send(`{"a":"${SECRET}`);
    expect(res.status, res.text).toBe(400);
    expect(res.body).toEqual({ message: 'Malformed JSON' });
    expect(res.text).not.toContain(SECRET);
    expect(res.text).not.toMatch(/Unexpected|position|Unterminated|JSON at/);
  });

  it('a body over the JSON limit (entity.too.large) → 413 { message: "Request body too large" } only', async () => {
    const res = await parentA
      .post('/api/device-tokens')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ token: SECRET.repeat(10_000) }));
    expect(res.status, res.text).toBe(413);
    expect(res.body).toEqual({ message: 'Request body too large' });
    expect(res.text).not.toContain(SECRET);
  });
});
