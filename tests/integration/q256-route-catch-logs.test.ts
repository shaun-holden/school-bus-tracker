// Q256: three driver catches in server/routes.ts log only a database code (or
// the error's name), never the whole error, which can carry SQL values such as
// a driver's email. Each test makes one storage call throw an error whose
// message holds an address and whose code is '23505'. 1 login.
import { describe, it, expect, beforeAll, afterEach, vi, type MockInstance } from 'vitest';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const ADDRESS = 'q256@example.invalid';
let adminA: Agent;
let spy: MockInstance | undefined;
let capSpy: MockInstance | undefined;
let errSpy: MockInstance | undefined;
let logged: string[] = [];

const boom = () => Object.assign(new Error(`boom ${ADDRESS}`), { code: '23505' });

function captureErrors() {
  logged = [];
  errSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    logged.push(args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? `${a.message} ${JSON.stringify(a)}` : JSON.stringify(a) ?? String(a))).join(' '));
  });
}

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
});

afterEach(() => {
  spy?.mockRestore();
  capSpy?.mockRestore();
  capSpy = undefined;
  errSpy?.mockRestore();
  spy = undefined;
  errSpy = undefined;
});

describe('Q256 driver catches log the code only', () => {
  it('GET /api/drivers/archived catch: console.error("Error fetching archived drivers:", pgError(error)?.code …) → 500 with the same body, logged value 23505, no address', async () => {
    spy = vi.spyOn(storage, 'getArchivedDrivers').mockRejectedValueOnce(boom());
    captureErrors();
    const res = await adminA.get('/api/drivers/archived');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to fetch archived drivers' });
    expect(errSpy).toHaveBeenCalledWith('Error fetching archived drivers:', '23505');
    for (const l of logged) expect(l).not.toContain(ADDRESS);
  });

  it('POST /api/drivers invitation-email catch: console.error("Error sending driver invitation email:", pgError(emailError)?.code …) → the driver is still created, logged value 23505, no address', async () => {
    // Company A is at its staff cap in the seed; the cap is not what this tests.
    // Q260b/Q262: typed as the real return type, so a change to it breaks
    // `npm run check:tests` (tests are type-checked there, not by `npm run check`).
    const allowed: Awaited<ReturnType<typeof storage.canCreateUser>> = { allowed: true };
    capSpy = vi.spyOn(storage, 'canCreateUser').mockResolvedValueOnce(allowed);
    spy = vi.spyOn(storage, 'createDriverInvitation').mockRejectedValueOnce(boom());
    captureErrors();
    const res = await adminA.post('/api/drivers').send({ firstName: 'Q256-New', lastName: 'Driver', email: 'q256-new-driver@sbt.test' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalledWith('Error sending driver invitation email:', '23505');
    for (const l of logged) expect(l).not.toContain(ADDRESS);
  });

  it('POST /api/drivers/:id/send-invitation catch: console.error("Error sending driver invitation:", pgError(error)?.code …) → 500 with the same body, logged value 23505, no address', async () => {
    spy = vi.spyOn(storage, 'hasDriverSetupPassword').mockRejectedValueOnce(boom());
    captureErrors();
    const res = await adminA.post(`/api/drivers/${h.ids.driverA}/send-invitation`);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to send invitation' });
    expect(errSpy).toHaveBeenCalledWith('Error sending driver invitation:', '23505');
    for (const l of logged) expect(l).not.toContain(ADDRESS);
  });
});
