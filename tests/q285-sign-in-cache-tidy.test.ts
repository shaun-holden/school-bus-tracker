// Q285: the sign-in and sign-up mutations hold the password in their
// variables. With gcTime 0 (as delete-account), TanStack drops the settled
// mutation as soon as its last observer goes (the sign-in page unmounts after
// the redirect), instead of keeping it 5 minutes. And Q238's clear step
// (removeFinishedMutations) never removes the in-flight sign-in itself.
// Behaviour tests run the real useAuth() mutation options in a real
// QueryClient through a subscribed MutationObserver (what useMutation does),
// and check the mutation cache itself, not the hook.
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { QueryClient as QueryClientType } from '@tanstack/react-query';
import { authMutationOpts, type AuthPath, type AuthVars } from './helpers/auth-mutations';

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
const PASSWORD = 'q285-Secret-Pass-9';

function memoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: vi.fn((k: string) => (m.has(k) ? m.get(k)! : null)),
    setItem: vi.fn((k: string, v: string) => { m.set(k, String(v)); }),
    removeItem: vi.fn((k: string) => { m.delete(k); }),
  };
}
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

async function realQuery() {
  return vi.importActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
}

// The real useAuth() options for `path` in a real QueryClient, behind a
// subscribed observer (the mounted sign-in page). unmount() = the page goes.
async function setup<P extends AuthPath>(path: P, client?: QueryClientType) {
  const { QueryClient, MutationObserver } = await realQuery();
  const qc = client ?? new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  queryClientForHook.current = qc;
  mutationOptions.length = 0;
  const { useAuth } = await import('../client/src/hooks/use-auth');
  useAuth();
  const opts = authMutationOpts(mutationOptions.find((o) => String(o.mutationFn).includes(path)), path);
  const observer = new MutationObserver(qc, opts);
  const unmount = observer.subscribe(() => {});
  return { client: qc, opts, mutate: (vars: AuthVars[P]) => observer.mutate(vars), unmount };
}

const holdsPassword = (client: QueryClientType) =>
  client.getMutationCache().getAll().some((m) => JSON.stringify(m.state.variables ?? null).includes(PASSWORD));

afterEach(() => {
  vi.unstubAllGlobals();
  apiRequestMock.mockReset();
});

describe('Q285 (1)(2) the password never lingers after sign-in or sign-up', () => {
  it.each([
    ['/api/auth/login', { email: 'parent@example.test', password: PASSWORD }],
    ['/api/auth/register', { email: 'new@example.test', password: PASSWORD }],
  ] as const)('%s OK: once the sign-in page unmounts, plus a tick, no mutation in the cache holds the password (red if gcTime 0 is removed)', async (path, vars) => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const { client, opts, mutate, unmount } = await setup(path);
    expect(opts.gcTime).toBe(0);
    apiRequestMock.mockResolvedValueOnce({ id: 'u1' });
    await mutate(vars);
    // While the page is still mounted, its observer keeps the settled mutation.
    expect(holdsPassword(client)).toBe(true);
    unmount();
    await flush();
    expect(holdsPassword(client)).toBe(false);
    expect(client.getMutationCache().getAll()).toHaveLength(0);
  });

  it('a failed sign-in (wrong password) is dropped the same way once the page goes', async () => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const { client, mutate, unmount } = await setup('/api/auth/login');
    apiRequestMock.mockRejectedValueOnce(new Error('401: {"message":"Invalid email or password"}'));
    await mutate({ email: 'parent@example.test', password: PASSWORD }).catch(() => {});
    unmount();
    await flush();
    expect(holdsPassword(client)).toBe(false);
  });

  it('delete-account keeps its gcTime 0 (unchanged)', async () => {
    const { opts } = await setup('/api/auth/delete-account');
    expect(opts.gcTime).toBe(0);
  });
});

describe('Q285 (3) the clear step leaves the in-flight sign-in in place', () => {
  it.each([
    ['/api/auth/login', { email: 'parent@example.test', password: PASSWORD }],
    ['/api/auth/register', { email: 'new@example.test', password: PASSWORD }],
  ] as const)('%s: while the user refetch runs (after the clear step), the sign-in is still in the cache as pending; its onSuccess finishes and the user loads (red if the clear step also removes pending mutations)', async (path, vars) => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    const { QueryClient, QueryObserver } = await realQuery();
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    client.setQueryData(USER_KEY, null);
    let release!: (u: { id: string }) => void;
    const userFetch = new Promise<{ id: string }>((r) => { release = r; });
    const queryFn = vi.fn(() => userFetch);
    const unsubUser = new QueryObserver(client, { queryKey: USER_KEY, queryFn, staleTime: Infinity }).subscribe(() => {});
    try {
      const { mutate } = await setup(path, client);
      // An earlier, finished sign-in for the clear step to remove.
      apiRequestMock.mockRejectedValueOnce(new Error('401: {"message":"Invalid email or password"}'));
      await mutate({ email: 'other@example.test', password: 'earlier-pw' }).catch(() => {});
      const remove = vi.spyOn(client.getMutationCache(), 'remove');

      apiRequestMock.mockResolvedValueOnce({ id: 'u-new' });
      const done = mutate(vars);
      for (let i = 0; i < 5; i++) await flush();
      // The clear step has run (the refetch started after it).
      expect(queryFn).toHaveBeenCalledTimes(1);
      const pending = client.getMutationCache().getAll().filter((m) => m.state.status === 'pending');
      expect(pending).toHaveLength(1);
      expect(JSON.stringify(pending[0].state.variables)).toContain(PASSWORD);
      expect(remove.mock.calls.map(([m]) => m)).not.toContain(pending[0]);

      release({ id: 'u-new' });
      await done;
      expect(client.getQueryData(USER_KEY)).toEqual({ id: 'u-new' });
    } finally {
      unsubUser();
    }
  });
});
