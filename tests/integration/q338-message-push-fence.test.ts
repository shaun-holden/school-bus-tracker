// Q338: restores the #17 red-if after Q337. POST /api/messages must push only
// through pushToRecipients (the fence, storage.filterPushRecipients). A send
// that SUCCEEDS but whose recipient the fence drops: driverA messages parentA
// (a contact: studentA is on driverA's route A) while school A's parent portal
// is off. The send rule doesn't look at the portal, so the message is saved
// (200); the fence drops a parent when the portal is off, so no push goes out.
// A push that bypassed the fence would be caught here. 1 login.
// Q344: the fenced case checks EVERY pushService sender (all are vi.fn mocks
// in setup.ts), so a bypass through sendToUser, notifyNewMessage, etc. is
// caught too, not only sendToUsers.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { companies } from '@shared/schema';
import { pushService } from '../../server/pushService';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

let driverA: Agent;
const pushMock = () => vi.mocked(pushService.sendToUsers);

// Every public method of pushService except close() sends. Listed by name so
// a typo fails the type check; the length check below fails if setup.ts gains
// a sender this list misses.
const SENDERS = ['sendToDevices', 'sendToDevice', 'sendToUser', 'sendToUsers', 'notifyUsersOfAlert', 'notifyNewMessage'] as const satisfies ReadonlyArray<keyof typeof pushService>;
const senderMocks = () => SENDERS.map((name) => ({ name, fn: vi.mocked(pushService[name]) }));

const setPortal = async (on: boolean) => {
  await h.db.update(companies).set({ parentPortalEnabled: on }).where(eq(companies.id, h.ids.companyA));
};

beforeAll(async () => {
  driverA = await h.loginAs('driverA');
});

beforeEach(() => {
  for (const { fn } of senderMocks()) fn.mockClear();
});

describe('Q338 message push goes through the fence (#17)', () => {
  it('positive control: portal on, driverA → parentA → 200 and one push to parentA', async () => {
    await setPortal(true);
    const res = await driverA.post('/api/messages').send({ recipientId: h.ids.parentA, content: 'Portal on' });
    expect(res.status).toBe(200);
    expect(pushMock()).toHaveBeenCalledTimes(1);
    const [ids] = pushMock().mock.calls[0] as [string[], unknown];
    expect(ids).toEqual([h.ids.parentA]);
  });

  it("portal off: the send still succeeds (200, message saved) but the fence drops parentA, so no push (red if the message push bypasses pushToRecipients, #17)", async () => {
    await setPortal(false);
    try {
      const res = await driverA.post('/api/messages').send({ recipientId: h.ids.parentA, content: 'Portal off' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ recipientId: h.ids.parentA, content: 'Portal off' });
      // Q348: flush pending work first, so a push fired a tick later can't
      // slip past the zero-call checks.
      await new Promise((r) => setImmediate(r));
      expect(pushMock()).not.toHaveBeenCalled();
      // Q344: no other sender either.
      const publicMethods = Object.keys(pushService).filter((k) => k !== 'close').sort();
      expect(publicMethods).toEqual([...SENDERS].sort());
      await new Promise((r) => setImmediate(r));
      for (const { name, fn } of senderMocks()) {
        expect({ name, calls: fn.mock.calls.length }).toEqual({ name, calls: 0 });
      }
    } finally {
      await setPortal(true);
    }
  });
});
