// Q391d: the push-logging lows in server/pushEvents.ts. logPushResult has its
// own try/catch; push-level skips say "Push skipped"; provider_off is one line
// per company, platform and day with a count; event names are a closed union.
// Unit project, no database: storage and firebase-admin are mocked (as in
// q391c), nothing leaves the machine. Each title names the clause whose
// deletion (or change) turns it red.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
const CO = 'co-q391d';
const U = (n: number) => `user-q391d-${n}`;
const PAYLOAD = { title: 'Bus', body: 'Boarded', data: { type: 'boarded' } };

let seq = 0;
const row = (platform: 'ios' | 'android', userId: string): DeviceToken =>
  ({ id: `dt-q391d-${++seq}`, userId, token: `q391dFAKE${platform}TOKEN${seq}`.padEnd(64, 'x'), platform, isActive: true, createdAt: new Date(), updatedAt: new Date() });

let log: ReturnType<typeof vi.spyOn>;
let err: ReturnType<typeof vi.spyOn>;
interface SkipLine { event: string; reason: string; companyId: string | null; userId?: string; platform?: string; count?: number }
const linesOf = (label: string): SkipLine[] =>
  log.mock.calls.filter((c: unknown[]) => c[0] === label).map((c: unknown[]) => c[1] as SkipLine);
const errLabels = () => err.mock.calls.map((c: unknown[]) => c[0]);

const flush = async (n = 10) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

// Fresh pushService + pushEvents per test (providers are read from env at
// import; the once-per-day skip keys start empty). No provider configured.
async function load() {
  vi.resetModules();
  for (const k of ['APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_PRIVATE_KEY', 'APNS_BUNDLE_ID', 'APNS_ENVIRONMENT', 'FIREBASE_SERVICE_ACCOUNT']) {
    vi.stubEnv(k, '');
  }
  const events = await import('../server/pushEvents');
  const svc = await import('../server/pushService');
  return { ...events, pushService: svc.pushService };
}

beforeEach(() => {
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
  err = vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const level of ['info', 'warn', 'debug'] as const) vi.spyOn(console, level).mockImplementation(() => {});
  m.filterPushRecipients.mockReset().mockImplementation(async (ids: string[]) => ids);
  m.getDeviceTokensForUsers.mockReset().mockResolvedValue([]);
  m.sendEach.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Q391d logPushResult has its own try/catch', () => {
  it('a throwing result log logs "Push result log failed" with the event only, never "Push send failed" (red if the try/catch is dropped)', async () => {
    const { pushToRecipients, pushService } = await load();
    type Summary = Awaited<ReturnType<typeof pushService.sendToUsers>>;
    // noDevice: null makes the result log throw while iterating it.
    vi.spyOn(pushService, 'sendToUsers').mockResolvedValue({ sent: 1, noDevice: null, providerOff: [] } as unknown as Summary);
    await pushToRecipients('boarded', CO, [{ userId: U(1), payload: PAYLOAD }]);
    await flush();
    expect(errLabels()).toContain('Push result log failed');
    expect(errLabels()).not.toContain('Push send failed');
    const failed = err.mock.calls.find((c: unknown[]) => c[0] === 'Push result log failed');
    expect(failed?.[1]).toEqual({ event: 'boarded' });
  });
});

describe('Q391d the skip label', () => {
  it('a provider_off line is "Push skipped"; an E1 no_stop line is still "Parent alert skipped" (red if one label is shared again)', async () => {
    const { pushToRecipients, logParentSkip } = await load();
    m.getDeviceTokensForUsers.mockResolvedValue([row('ios', U(1))]);
    await pushToRecipients('message', CO, [{ userId: U(1), payload: PAYLOAD }]);
    await flush();
    expect(linesOf('Push skipped').map((l) => l.reason)).toEqual(['provider_off']);
    logParentSkip('E1', 'no_stop', { companyId: CO, routeId: 'route-q391d' });
    expect(linesOf('Parent alert skipped').map((l) => [l.event, l.reason])).toEqual([['E1', 'no_stop']]);
    expect(linesOf('Push skipped')).toHaveLength(1);
  });

  it('a no_device line is "Push skipped" too, still per user', async () => {
    const { pushToRecipients } = await load();
    await pushToRecipients('boarded', CO, [{ userId: U(1), payload: PAYLOAD }, { userId: U(2), payload: PAYLOAD }]);
    await flush();
    expect(linesOf('Push skipped').map((l) => [l.reason, l.userId])).toEqual([['no_device', U(1)], ['no_device', U(2)]]);
    expect(linesOf('Parent alert skipped')).toEqual([]);
  });
});

describe('Q391d provider_off: one line per company, platform and day', () => {
  it('3 ios users and 1 android user → exactly 2 lines (count 3 and 1, no userId); a second send that day → no more lines (red if provider_off is logged per user)', async () => {
    const { pushToRecipients } = await load();
    m.getDeviceTokensForUsers.mockResolvedValue([row('ios', U(1)), row('ios', U(2)), row('ios', U(3)), row('android', U(4))]);
    const targets = [1, 2, 3, 4].map((n) => ({ userId: U(n), payload: PAYLOAD }));
    await pushToRecipients('boarded', CO, targets);
    await flush();
    const lines = linesOf('Push skipped');
    expect(lines.map((l) => [l.platform, l.count]).sort()).toEqual([['android', 1], ['ios', 3]]);
    for (const l of lines) {
      expect(l.reason).toBe('provider_off');
      expect(l.companyId).toBe(CO);
      expect(l).not.toHaveProperty('userId');
    }
    await pushToRecipients('boarded', CO, targets);
    await pushToRecipients('message', CO, targets);
    await flush();
    expect(linesOf('Push skipped')).toHaveLength(2);
  });
});

describe('Q399a2 results summed once per call', () => {
  it('3 ios users with 3 DIFFERENT payloads (3 groups) → ONE provider_off line with count 3 and one "Push sent" line (red if logged per group)', async () => {
    const { pushToRecipients } = await load();
    m.getDeviceTokensForUsers.mockImplementation(async (userIds: string[]) => userIds.map((id) => row('ios', id)));
    const targets = [1, 2, 3].map((n) => ({ userId: U(n), payload: { ...PAYLOAD, body: `Boarded ${n}` } }));
    await pushToRecipients('boarded', CO, targets);
    await flush();
    const lines = linesOf('Push skipped');
    expect(lines.map((l) => [l.reason, l.platform, l.count])).toEqual([['provider_off', 'ios', 3]]);
    expect(log.mock.calls.filter((c: unknown[]) => c[0] === 'Push sent')).toHaveLength(1);
  });
});

// Type-only (npm run check:tests): an unknown event name is a type error. If
// the parameter is widened back to string, the unused @ts-expect-error fails
// the type check. Never called.
type PushEvents = typeof import('../server/pushEvents');
export function q391dUnknownEventNamesAreTypeErrors(p: PushEvents): void {
  // @ts-expect-error 'boardedd' is not a PushEventName
  void p.pushToRecipients('boardedd', null, []);
  // @ts-expect-error 'boardedd' is not a ParentSkipEvent or PushEventName
  p.logParentSkip('boardedd', 'no_device', {});
  void p.pushToRecipients('boarded', null, []);
}
