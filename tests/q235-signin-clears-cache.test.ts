// Q235: (1) a successful sign-in or sign-up drops every cached query except
// ["/api/auth/user"] before the user refetch, so a previous user's lists (a
// session that expired without a sign-out) never show to the next person in
// the same tab; a failed sign-in leaves the cache alone. (2) The Q231 sign-up
// marker holds the new user's id, so a pick applies only to the account that
// was just created. Behaviour tests run the real useAuth() mutation options in
// a real QueryClient (the Q61b / Q210 / Q226 / Q231 pattern) and the real
// pendingRole helpers; source pins cover the App.tsx call site (no DOM here).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { authMutationOpts } from './helpers/auth-mutations';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { mutationOptions, queryClientForHook, apiRequestMock } = vi.hoisted(() => ({
  mutationOptions: [] as Array<Record<string, unknown>>,
  queryClientForHook: { current: null as unknown },
  apiRequestMock: vi.fn(),
}));
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,
    useQueryClient: () => queryClientForHook.current,
    useQuery: () => ({ data: null, isLoading: false, error: null }),
    useMutation: (opts: Record<string, unknown>) => {
      mutationOptions.push(opts);
      return { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false, error: null, reset: vi.fn() };
    },
  };
});
vi.mock('@/lib/queryClient', () => ({
  apiRequest: (...a: unknown[]) => apiRequestMock(...a),
  getQueryFn: () => async () => null,
}));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: {} }));

import {
  JUST_SIGNED_UP_KEY,
  setPendingRole,
  readPendingRole,
  markJustSignedUp,
  readJustSignedUp,
  pendingRoleToApply,
} from '../client/src/lib/pendingRole';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

function memoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: vi.fn((k: string) => (m.has(k) ? m.get(k)! : null)),
    setItem: vi.fn((k: string, v: string) => { m.set(k, String(v)); }),
    removeItem: vi.fn((k: string) => { m.delete(k); }),
  };
}

const USER_KEY = ['/api/auth/user'];
const OLD_CHILDREN = ['/api/my-children'];
const OLD_MESSAGES = ['/api/messages', 'thread-7'];

type Which = '/api/auth/login' | '/api/auth/register';

// Seed a real QueryClient with the previous user's data, then run the real
// mutation options for `which` from useAuth() against it.
async function runWithSeededCache(which: Which, answer: 'ok' | 'fail', body: unknown = { ok: true }) {
  const { QueryClient, MutationObserver } =
    await vi.importActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  client.setQueryData(USER_KEY, null);
  client.setQueryData(OLD_CHILDREN, [{ id: 'kid-of-previous-user' }]);
  client.setQueryData(OLD_MESSAGES, [{ id: 'm1', body: 'previous user message' }]);
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const remove = vi.spyOn(client, 'removeQueries');
  queryClientForHook.current = client;
  mutationOptions.length = 0;
  const { useAuth } = await import('../client/src/hooks/use-auth');
  useAuth();
  const opts = mutationOptions.find((o) => String(o.mutationFn).includes(which));
  expect(opts, `the ${which} mutation options`).toBeDefined();
  if (answer === 'ok') apiRequestMock.mockResolvedValueOnce(body);
  else apiRequestMock.mockRejectedValueOnce(new Error('401: {"message":"Invalid email or password"}'));
  const observer = new MutationObserver(client, authMutationOpts(opts, which));
  await observer.mutate({ email: 'someone@example.test', password: 'pw-123456' }).catch(() => {});
  return { client, invalidate, remove };
}

afterEach(() => {
  vi.unstubAllGlobals();
  apiRequestMock.mockReset();
});

describe('Q235 sign-in and sign-up drop the previous user\'s cached data (behaviour)', () => {
  it('sign-in OK → the old lists are gone, the user query stays and is refetched (red if the removal is dropped from sign-in)', async () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const { client, invalidate, remove } = await runWithSeededCache('/api/auth/login', 'ok');
    expect(client.getQueryData(OLD_CHILDREN)).toBeUndefined();
    expect(client.getQueryData(OLD_MESSAGES)).toBeUndefined();
    expect(client.getQueryCache().find({ queryKey: USER_KEY, exact: true })).toBeDefined();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: USER_KEY });
    // Removed before the user refetch starts.
    expect(remove.mock.invocationCallOrder[0]).toBeLessThan(invalidate.mock.invocationCallOrder[0]);
  });

  it('sign-up OK → the old lists are gone, the user query stays and is refetched (red if the removal is dropped from sign-up)', async () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const { client, invalidate, remove } = await runWithSeededCache('/api/auth/register', 'ok', { id: 'u-new', email: 'new@example.test' });
    expect(client.getQueryData(OLD_CHILDREN)).toBeUndefined();
    expect(client.getQueryData(OLD_MESSAGES)).toBeUndefined();
    expect(client.getQueryCache().find({ queryKey: USER_KEY, exact: true })).toBeDefined();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: USER_KEY });
    expect(remove.mock.invocationCallOrder[0]).toBeLessThan(invalidate.mock.invocationCallOrder[0]);
  });

  it.each(['/api/auth/login', '/api/auth/register'] as const)(
    'a failed %s (an error answer) leaves the cache as it was (red if the removal also runs on error)',
    async (which) => {
      vi.stubGlobal('sessionStorage', memoryStorage());
      const { client, invalidate } = await runWithSeededCache(which, 'fail');
      expect(client.getQueryData(OLD_CHILDREN)).toEqual([{ id: 'kid-of-previous-user' }]);
      expect(client.getQueryData(OLD_MESSAGES)).toEqual([{ id: 'm1', body: 'previous user message' }]);
      expect(invalidate).not.toHaveBeenCalled();
    },
  );
});

describe('Q235 the sign-up marker holds the new user\'s id (behaviour)', () => {
  it('after sign-up OK, the marker holds the id from the register answer', async () => {
    const store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    await runWithSeededCache('/api/auth/register', 'ok', { id: 'u-new', email: 'new@example.test' });
    expect(store.getItem(JUST_SIGNED_UP_KEY)).toBe('u-new');
    expect(readJustSignedUp('u-new')).toBe(true);
    expect(readJustSignedUp('u-other')).toBe(false);
  });

  it('a register answer with no id sets no marker (the pick is then dropped)', async () => {
    const store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    await runWithSeededCache('/api/auth/register', 'ok', { ok: true });
    expect(store.getItem(JUST_SIGNED_UP_KEY)).toBeNull();
  });

  it('a marker for a different id → pendingRoleToApply returns null and clears both (red if the stored id is ignored)', () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    setPendingRole('driver');
    markJustSignedUp('u-someone-else');
    expect(pendingRoleToApply('parent', 'u-me')).toBeNull();
    expect(readPendingRole()).toBeNull();
    expect(readJustSignedUp('u-someone-else')).toBe(false);
  });

  it('the old "1" marker (from before Q235) matches no user', () => {
    const store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    setPendingRole('driver');
    store.setItem(JUST_SIGNED_UP_KEY, '1');
    expect(pendingRoleToApply('parent', 'u-me')).toBeNull();
    expect(readPendingRole()).toBeNull();
  });

  it('an empty id never matches', () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    markJustSignedUp('');
    expect(readJustSignedUp('')).toBe(false);
  });

  it('the matching id with a differing pick → the pick is returned (once the App effect clears both, it is gone)', () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    setPendingRole('driver');
    markJustSignedUp('u-me');
    expect(pendingRoleToApply('parent', 'u-me')).toBe('driver');
    // The App effect clears both after the PATCH answers (Q231); after that
    // the pick is never returned again.
    sessionStorage.removeItem('pendingRole');
    sessionStorage.removeItem(JUST_SIGNED_UP_KEY);
    expect(pendingRoleToApply('parent', 'u-me')).toBeNull();
  });
});

describe('Q235 source pins', () => {
  it('use-auth: one helper drops every query except ["/api/auth/user"] with removeQueries (not clear()), called from both successes before clearLogoutFailed + the refetch', () => {
    const src = read('client/src/hooks/use-auth.ts');
    expect(src).toMatch(/function removeOtherUsersData\(client: QueryClient\) \{\s*client\.removeQueries\(\{\s*predicate: \(q\) => !\(q\.queryKey\.length === 1 && q\.queryKey\[0\] === "\/api\/auth\/user"\),/);
    const block = (decl: string) => {
      const at = src.indexOf(decl);
      expect(at, decl).toBeGreaterThan(-1);
      return src.slice(at, src.indexOf('\n  });\n', at));
    };
    for (const decl of ['const loginMutation = useMutation({', 'const registerMutation = useMutation({']) {
      const b = block(decl);
      expect(b, decl).toMatch(/onSuccess: async \([^)]*\) => \{[\s\S]*?removeOtherUsersData\(queryClient\);[\s\S]*?clearLogoutFailed\(\);\s*(?:\/\/[^\n]*\n\s*)?return queryClient\.invalidateQueries\(\{ queryKey: \["\/api\/auth\/user"\] \}\);/);
      expect(b, decl).not.toMatch(/onError/);
    }
    expect(src.match(/removeOtherUsersData\(queryClient\)/g)).toHaveLength(2);
  });

  it('App: the pending-role effect passes the signed-in user\'s id to pendingRoleToApply', () => {
    const app = read('client/src/App.tsx');
    expect(app).toContain('const pendingRole = pendingRoleToApply(user?.role, String(user.id));');
  });
});
