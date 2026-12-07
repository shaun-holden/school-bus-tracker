// Q263: the bus-create and route-save 400s never echo the request: details are
// safeIssues(...) = { path, FIXED message } only, never Zod's own message (an
// enum issue's message holds the received value), never receivedData or the
// raw errors. Plus safeIssues unit cases. 1 login (MAX_LOGINS_PER_FILE is 8).
import { describe, it, expect, beforeAll } from 'vitest';
import type { ZodIssue } from 'zod';
import { useIntegrationHarness, type Agent } from './harness';
import { safeIssues, SAFE_ISSUE_MESSAGES, INVALID_VALUE } from '../../server/zodIssues';

const h = useIntegrationHarness();
const SECRET = 'Q263-SECRET-VALUE';
let adminA: Agent;

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
});

type Detail = { path: unknown; message: unknown };

function checkSafeDetails(body: { details?: unknown }): Detail[] {
  expect(Array.isArray(body.details)).toBe(true);
  const details = body.details as Detail[];
  expect(details.length).toBeGreaterThan(0);
  for (const d of details) {
    expect(Object.keys(d).sort()).toEqual(['message', 'path']);
    expect(Array.isArray(d.path)).toBe(true);
    expect(SAFE_ISSUE_MESSAGES).toContain(d.message);
  }
  return details;
}

describe('Q263 bus-create 400 (POST /api/buses)', () => {
  it('a bad body (status and capacity hold a distinctive value): `details: safeIssues(zodError.issues)`, no receivedData, no errors → 400 "Invalid bus data", the value nowhere in the reply', async () => {
    const res = await adminA.post('/api/buses').send({ busNumber: 'Q263-BUS', status: SECRET, capacity: SECRET });
    expect(res.status, res.text).toBe(400);
    expect(res.body.message).toBe('Invalid bus data');
    const details = checkSafeDetails(res.body);
    expect(Object.keys(res.body).sort()).toEqual(['details', 'message']);
    expect(res.text).not.toContain(SECRET);
    expect(res.text).not.toContain('receivedData');
    expect(res.text).not.toContain('"errors"');
    const byPath = Object.fromEntries(details.map((d) => [JSON.stringify(d.path), d.message]));
    expect(byPath['["status"]']).toBe('Not an allowed value');
    expect(byPath['["capacity"]']).toBe('Wrong type');
  });
});

describe('Q263 route-save 400 details (POST and PATCH /api/routes)', () => {
  it('POST with a bad field: `details: safeIssues(validationError.issues)` → 400, every message from the fixed list, the value nowhere in the reply', async () => {
    const res = await adminA.post('/api/routes').send({ name: 'Q263 route', estimatedDuration: SECRET });
    expect(res.status, res.text).toBe(400);
    expect(res.body.message).toBe('Invalid route data');
    const details = checkSafeDetails(res.body);
    expect(details.some((d) => JSON.stringify(d.path) === '["estimatedDuration"]' && d.message === 'Wrong type')).toBe(true);
    expect(res.text).not.toContain(SECRET);
  });

  it('PATCH with a bad field: the same fixed messages, the value nowhere in the reply', async () => {
    const res = await adminA.patch(`/api/routes/${h.ids.routeA}`).send({ estimatedDuration: SECRET });
    expect(res.status, res.text).toBe(400);
    expect(res.body.message).toBe('Invalid route data');
    checkSafeDetails(res.body);
    expect(res.text).not.toContain(SECRET);
  });
});

describe('Q263 safeIssues', () => {
  it('an invalid_enum_value issue whose Zod message holds the received value → the fixed "Not an allowed value" only', () => {
    const issue: ZodIssue = {
      code: 'invalid_enum_value',
      path: ['status'],
      message: `Invalid enum value. Expected 'idle' | 'on_route', received '${SECRET}'`,
      options: ['idle', 'on_route'],
      received: SECRET,
    };
    const out = safeIssues([issue]);
    expect(out).toEqual([{ path: ['status'], message: 'Not an allowed value' }]);
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });

  it('an unknown code → "Invalid value"; a code that is an Object.prototype key is not looked up', () => {
    const custom: ZodIssue = { code: 'custom', path: ['a', 0], message: `bad ${SECRET}` };
    expect(safeIssues([custom])).toEqual([{ path: ['a', 0], message: INVALID_VALUE }]);
    const weird = { code: 'toString', path: ['b'], message: SECRET } as unknown as ZodIssue;
    expect(safeIssues([weird])).toEqual([{ path: ['b'], message: INVALID_VALUE }]);
  });
});
