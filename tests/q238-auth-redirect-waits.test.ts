// Q238: (1) loginAsync / registerAsync resolve only after the new user is
// fetched (onSuccess returns the refetch), so a redirect right after them sees
// the new user. (2) Sign-in and sign-up first cancel in-flight queries (an old
// answer never lands) and drop other finished mutations (a previous sign-in's
// variables). (3) The Q214 "just paid" flag is cleared on sign-in, sign-up,
// sign-out and delete-account. Behaviour tests run the real useAuth() mutation
// options in a real QueryClient (the Q61b / Q210 / Q235 pattern).
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { QueryClient as QueryClientType } from '@tanstack/react-query';
import { authMutationOpts, type AuthPath, type AuthVars } from './helpers/auth-mutations';
import { PAID_FLAG_KEY } from '../client/src/lib/onboardingRoute';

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

const USER_KEY = ['/api/auth/user'];

function memoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: vi.fn((k: string) => (m.has(k) ? m.get(k)! : null)),
    setItem: vi.fn((k: string, v: string) => { m.set(k, String(v)); }),
    removeItem: vi.fn((k: string) => { m.delete(k); }),
  };
}

interface Deferred<T> { promise: Promise<T>; resolve: (v: T) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

// Let pending promise callbacks and timers run.
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

async function realQuery() {
  return vi.importActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
}

// A real QueryClient, the real useAuth() options for `path`, and a mutate()
// that behaves like the hook's mutateAsync.
async function setup<P extends AuthPath>(path: P, client?: QueryClientType) {
  const { QueryClient, MutationObserver } = await realQuery();
  const qc = client ?? new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  queryClientForHook.current = qc;
  mutationOptions.length = 0;
  const { useAuth } = await import('../client/src/hooks/use-auth');
  useAuth();
  const opts = authMutationOpts(mutationOptions.find((o) => String(o.mutationFn).includes(path)), path);
  const mutate = (vars: AuthVars[P]) => new MutationObserver(qc, opts).mutate(vars);
  return { client: qc, mutate };
}

afterEach(() => {
  vi.unstubAllGlobals();
  apiRequestMock.mockReset();
});

describe('Q238 (1) sign-in and sign-up resolve only after the new user is fetched', () => {
  it.each([
    ['/api/auth/login', { email: 'parent@example.test', password: 'pw-123456' }],
    ['/api/auth/register', { email: 'new@example.test', password: 'pw-123456' }],
  ] as const)('%s: the promise is still pending while the user refetch runs (red if onSuccess does not return the refetch)', async (path, vars) => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const { QueryClient, QueryObserver } = await realQuery();
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    // The mounted user query (App.tsx), showing no user yet.
    client.setQueryData(USER_KEY, null);
    const userFetch = deferred<{ id: string }>();
    const queryFn = vi.fn(() => userFetch.promise);
    const unsub = new QueryObserver(client, { queryKey: USER_KEY, queryFn, staleTime: Infinity }).subscribe(() => {});
    try {
      const { mutate } = await setup(path, client);
      apiRequestMock.mockResolvedValueOnce({ id: 'u-new' });
      let settled = false;
      const done = mutate(vars).then(() => { settled = true; });
      for (let i = 0; i < 5; i++) await flush();
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(settled).toBe(false);
      userFetch.resolve({ id: 'u-new' });
      await done;
      expect(settled).toBe(true);
      // By the time it resolves, the cache already holds the new user.
      expect(client.getQueryData(USER_KEY)).toEqual({ id: 'u-new' });
    } finally {
      unsub();
    }
  });
});

describe('Q238 (2) sign-in and sign-up stop the previous user\'s work', () => {
  it.each([
    ['/api/auth/login', { email: 'parent@example.test', password: 'pw-123456' }],
    ['/api/auth/register', { email: 'new@example.test', password: 'pw-123456' }],
  ] as const)('%s: a user fetch in flight from before never lands in the cache (red if cancelQueries is dropped)', async (path, vars) => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const { QueryClient } = await realQuery();
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    client.setQueryData(USER_KEY, null);
    // A refetch of the previous user started before sign-in (nothing mounted,
    // so the invalidate after sign-in does not replace it).
    const oldFetch = deferred<{ id: string }>();
    const inFlight = client.fetchQuery({ queryKey: USER_KEY, queryFn: () => oldFetch.promise, staleTime: 0 }).catch(() => null);
    const { mutate } = await setup(path, client);
    apiRequestMock.mockResolvedValueOnce({ id: 'u-new' });
    await mutate(vars);
    oldFetch.resolve({ id: 'u-previous' });
    await inFlight;
    await flush();
    expect(client.getQueryData(USER_KEY)).not.toEqual({ id: 'u-previous' });
  });

  it('a successful sign-in drops an earlier failed sign-in (and its password) from the mutation cache', async () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const { client, mutate } = await setup('/api/auth/login');
    apiRequestMock.mockRejectedValueOnce(new Error('401: {"message":"Invalid email or password"}'));
    await mutate({ email: 'other@example.test', password: 'earlier-pw' }).catch(() => {});
    const has = (pw: string) =>
      client.getMutationCache().getAll().some((m) => JSON.stringify(m.state.variables ?? null).includes(pw));
    expect(has('earlier-pw')).toBe(true);
    apiRequestMock.mockResolvedValueOnce({ id: 'u1' });
    await mutate({ email: 'parent@example.test', password: 'pw-123456' });
    expect(has('earlier-pw')).toBe(false);
  });
});

describe('Q238 (3) the paid flag never carries over', () => {
  const paidStore = () => {
    const store = memoryStorage();
    store.setItem(PAID_FLAG_KEY, String(Date.now()));
    vi.stubGlobal('sessionStorage', store);
    vi.stubGlobal('localStorage', memoryStorage());
    return store;
  };

  it('sign-in OK clears it (red if clearPaidFlag is dropped from sign-in)', async () => {
    const store = paidStore();
    const { mutate } = await setup('/api/auth/login');
    apiRequestMock.mockResolvedValueOnce({ id: 'u1' });
    await mutate({ email: 'parent@example.test', password: 'pw-123456' });
    expect(store.getItem(PAID_FLAG_KEY)).toBeNull();
  });

  it('sign-up OK clears it (red if clearPaidFlag is dropped from sign-up)', async () => {
    const store = paidStore();
    const { mutate } = await setup('/api/auth/register');
    apiRequestMock.mockResolvedValueOnce({ id: 'u-new' });
    await mutate({ email: 'new@example.test', password: 'pw-123456' });
    expect(store.getItem(PAID_FLAG_KEY)).toBeNull();
  });

  it('a failed sign-in leaves it alone', async () => {
    const store = paidStore();
    const { mutate } = await setup('/api/auth/login');
    apiRequestMock.mockRejectedValueOnce(new Error('401: {"message":"Invalid email or password"}'));
    await mutate({ email: 'parent@example.test', password: 'wrong' }).catch(() => {});
    expect(store.getItem(PAID_FLAG_KEY)).not.toBeNull();
  });

  it.each(['ok', 'fail'] as const)('sign-out (%s) clears it in the finally (red if clearPaidFlag is dropped from sign-out)', async (answer) => {
    const store = paidStore();
    const { mutate } = await setup('/api/auth/logout');
    if (answer === 'ok') apiRequestMock.mockResolvedValueOnce({ ok: true });
    else apiRequestMock.mockRejectedValueOnce(new Error('network down'));
    await mutate(undefined).catch(() => {});
    expect(store.getItem(PAID_FLAG_KEY)).toBeNull();
  });

  it('delete-account OK clears it (red if clearPaidFlag is dropped from delete-account)', async () => {
    const store = paidStore();
    const { mutate } = await setup('/api/auth/delete-account');
    apiRequestMock.mockResolvedValueOnce({ ok: true });
    await mutate('pw-123456');
    expect(store.getItem(PAID_FLAG_KEY)).toBeNull();
  });

  it('clearPaidFlag survives storage that throws', async () => {
    const boom = () => { throw new Error('SecurityError'); };
    vi.stubGlobal('sessionStorage', { getItem: vi.fn(boom), setItem: vi.fn(boom), removeItem: vi.fn(boom) });
    const { clearPaidFlag } = await import('../client/src/lib/onboardingRoute');
    expect(() => clearPaidFlag()).not.toThrow();
  });
});
