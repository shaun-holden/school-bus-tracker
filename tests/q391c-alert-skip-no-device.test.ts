// Q391c: pushService.sendToUsers says what it skipped (no active token, or a
// provider that isn't configured) and pushEvents logs it, ids only, once per
// company day, plus a "Push sent" count. Unit project, no database: storage
// and firebase-admin are mocked, nothing leaves the machine (APNs is never
// configured here, so no http2 connection is made).
//
// Each title names the clause whose deletion (or change) turns it red.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { inspect } from 'util';
import type { DeviceToken } from '@shared/schema';

const m = vi.hoisted(() => ({
  filterPushRecipients: vi.fn(async (ids: string[], _companyId: string | null | undefined) => ids),
  getDeviceTokensForUsers: vi.fn(async (_userIds: string[]): Promise<DeviceToken[]> => []),
  deactivateDeviceTokenById: vi.fn(async (_id: string) => undefined),
  sendEach: vi.fn(async (msgs: unknown[]) => ({
    successCount: msgs.length,
    failureCount: 0,
    responses: msgs.map(() => ({ success: true })),
  })),
}));

vi.mock('../server/storage', () => ({
  storage: {
    filterPushRecipients: m.filterPushRecipients,
    getDeviceTokensForUsers: m.getDeviceTokensForUsers,
    deactivateDeviceTokenById: m.deactivateDeviceTokenById,
  },
}));

vi.mock('firebase-admin', () => {
  const admin = {
    apps: [] as unknown[],
    initializeApp: vi.fn(),
    credential: { cert: vi.fn((x: unknown) => x) },
    messaging: () => ({ sendEach: m.sendEach }),
  };
  return { default: admin, ...admin };
});

// Made-up ids and tokens only.
const CO = 'co-q391c';
const PARENT = 'user-q391c-parent';
const PARENT_2 = 'user-q391c-parent-2';
const FAKE_IOS_TOKEN = 'q391cFAKEiosTOKEN'.repeat(4);
const FAKE_FCM_TOKEN = 'q391cFAKEfcmTOKEN:zz';
const FAKE_FCM_TOKEN_2 = 'q391cFAKEfcmTOKEN2:zz';
const PAYLOAD = { title: 'Bus', body: 'Boarded', data: { type: 'boarded' } };

let seq = 0;
const row = (token: string, platform: 'ios' | 'android' | 'web', userId: string): DeviceToken =>
  ({ id: `dt-q391c-${++seq}`, userId, token, platform, isActive: true, createdAt: new Date(), updatedAt: new Date() });

let out: string[] = [];
let log: ReturnType<typeof vi.spyOn>;
const fmt = (args: unknown[]) => args.map((a) => (typeof a === 'string' ? a : inspect(a, { depth: 5 }))).join(' ');
interface SkipLine { event: string; reason: string; companyId: string | null; userId?: string; platform?: string }
const skipLines = (): SkipLine[] =>
  log.mock.calls.filter((c: unknown[]) => c[0] === 'Push skipped').map((c: unknown[]) => c[1] as SkipLine);
const sentLines = () => log.mock.calls.filter((c: unknown[]) => c[0] === 'Push sent').map((c: unknown[]) => c[1]);

const flush = async (n = 10) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

// Fresh pushService + pushEvents per test: providers are read from env at import.
async function load(env: { fcm: boolean }) {
  vi.resetModules();
  for (const k of ['APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_PRIVATE_KEY', 'APNS_BUNDLE_ID', 'APNS_ENVIRONMENT', 'FIREBASE_SERVICE_ACCOUNT']) {
    vi.stubEnv(k, '');
  }
  if (env.fcm) vi.stubEnv('FIREBASE_SERVICE_ACCOUNT', '{"project_id":"example-q391c"}');
  const events = await import('../server/pushEvents');
  const svc = await import('../server/pushService');
  return { ...events, pushService: svc.pushService };
}

beforeEach(() => {
  out = [];
  log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    out.push(fmt(args));
  });
  for (const level of ['info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      out.push(fmt(args));
    });
  }
  m.filterPushRecipients.mockReset().mockImplementation(async (ids: string[]) => ids);
  m.getDeviceTokensForUsers.mockReset().mockResolvedValue([]);
  m.sendEach.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Q391c: push skips are logged, ids only', () => {
  it('noDevice → one no_device line per kept recipient with no token; the same event again that day logs none (logParentSkip once-per-day key)', async () => {
    const { pushToRecipients } = await load({ fcm: true });
    m.getDeviceTokensForUsers.mockResolvedValue([]);
    await pushToRecipients('boarded', CO, [{ userId: PARENT, payload: PAYLOAD }]);
    await flush();
    expect(skipLines()).toEqual([
      { event: 'boarded', reason: 'no_device', companyId: CO, routeId: null, studentId: null, busId: null, userId: PARENT },
    ]);

    await pushToRecipients('boarded', CO, [{ userId: PARENT, payload: PAYLOAD }]);
    await flush();
    expect(skipLines()).toHaveLength(1);
  });

  it('noDevice is only users WITHOUT a token: a user with a token is not logged no_device', async () => {
    const { pushToRecipients } = await load({ fcm: true });
    m.getDeviceTokensForUsers.mockResolvedValue([row(FAKE_FCM_TOKEN, 'android', PARENT)]);
    await pushToRecipients('boarded', CO, [
      { userId: PARENT, payload: PAYLOAD },
      { userId: PARENT_2, payload: PAYLOAD },
    ]);
    await flush();
    const reasons = skipLines().map((l) => [l.reason, l.userId]);
    expect(reasons).toEqual([['no_device', PARENT_2]]);
  });

  it('providerOff (ios with APNs not configured) → one provider_off line with platform and count (Q391d: no userId)', async () => {
    const { pushToRecipients } = await load({ fcm: true });
    m.getDeviceTokensForUsers.mockResolvedValue([row(FAKE_IOS_TOKEN, 'ios', PARENT)]);
    await pushToRecipients('message', CO, [{ userId: PARENT, payload: PAYLOAD }]);
    await flush();
    expect(skipLines()).toEqual([
      { event: 'message', reason: 'provider_off', companyId: CO, routeId: null, studentId: null, busId: null, platform: 'ios', count: 1 },
    ]);
    expect(sentLines()).toEqual([{ event: 'message', companyId: CO, sent: 0 }]);
  });

  it('providerOff (android with FCM not configured) → provider_off with platform android', async () => {
    const { pushToRecipients } = await load({ fcm: false });
    m.getDeviceTokensForUsers.mockResolvedValue([row(FAKE_FCM_TOKEN, 'android', PARENT)]);
    await pushToRecipients('alert', CO, [{ userId: PARENT, payload: PAYLOAD }]);
    await flush();
    expect(skipLines().map((l) => l.platform)).toEqual(['android']);
    expect(m.sendEach).not.toHaveBeenCalled();
  });

  it('a normal send → no skip line, and "Push sent" sent equals the token count (sent++ on a ready provider)', async () => {
    const { pushToRecipients } = await load({ fcm: true });
    m.getDeviceTokensForUsers.mockResolvedValue([
      row(FAKE_FCM_TOKEN, 'android', PARENT),
      row(FAKE_FCM_TOKEN_2, 'web', PARENT_2),
    ]);
    await pushToRecipients('boarded', CO, [
      { userId: PARENT, payload: PAYLOAD },
      { userId: PARENT_2, payload: PAYLOAD },
    ]);
    await flush();
    expect(skipLines()).toEqual([]);
    expect(sentLines()).toEqual([{ event: 'boarded', companyId: CO, sent: 2 }]);
    expect(m.sendEach).toHaveBeenCalledTimes(1);
  });

  it('sendToUsers returns { sent, noDevice, providerOff } to its caller', async () => {
    const { pushService } = await load({ fcm: true });
    m.getDeviceTokensForUsers.mockResolvedValue([
      row(FAKE_FCM_TOKEN, 'android', PARENT),
      row(FAKE_IOS_TOKEN, 'ios', PARENT),
    ]);
    const r = await pushService.sendToUsers([PARENT, PARENT_2], PAYLOAD);
    expect(r).toEqual({ sent: 1, noDevice: [PARENT_2], providerOff: [{ userId: PARENT, platform: 'ios' }] });
  });

  it('an undefined sendToUsers result (test mocks) → no crash, no skip line, no "Push sent" line (if (!r) return)', async () => {
    const { pushToRecipients, pushService } = await load({ fcm: true });
    type SendResult = Awaited<ReturnType<typeof pushService.sendToUsers>>;
    const spy = vi.spyOn(pushService, 'sendToUsers').mockImplementation(async () => undefined as unknown as SendResult);
    await pushToRecipients('boarded', CO, [{ userId: PARENT, payload: PAYLOAD }]);
    await flush();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(skipLines()).toEqual([]);
    expect(sentLines()).toEqual([]);
    expect(out.join('\n')).not.toContain('Push send failed');
  });

  it('the output never holds a token (summary carries userId, never t.token)', async () => {
    const { pushToRecipients } = await load({ fcm: false });
    m.getDeviceTokensForUsers.mockResolvedValue([
      row(FAKE_IOS_TOKEN, 'ios', PARENT),
      row(FAKE_FCM_TOKEN, 'android', PARENT),
    ]);
    await pushToRecipients('boarded', CO, [
      { userId: PARENT, payload: PAYLOAD },
      { userId: PARENT_2, payload: PAYLOAD },
    ]);
    await flush();
    expect(skipLines().length).toBeGreaterThan(0);
    const all = out.join('\n');
    for (const t of [FAKE_IOS_TOKEN, FAKE_FCM_TOKEN]) {
      expect(all).not.toContain(t);
      expect(all).not.toContain(t.slice(0, 12));
    }
  });
});
