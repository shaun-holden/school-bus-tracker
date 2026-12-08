// Q231: a landing-page role pick applies only right after a new sign-up, never
// to an existing account (DeShaun 2026-11-30). A one-time "just signed up"
// marker (client/src/lib/pendingRole.ts) is set only by a successful sign-up;
// a successful sign-in to an existing account drops the pick and the marker;
// App.tsx sends the role PATCH only with the marker, once, and clears both
// whatever the answer; sign-out and account delete clear the marker too.
// Behaviour tests run the real useAuth() mutation options in a real
// QueryClient (the Q61b / Q210 / Q226 pattern) and the real pendingRole
// helpers. The App.tsx effect itself (a component, no DOM here) is covered by
// source pins anchored to the effect.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { authMutationOpts, type AuthVars } from './helpers/auth-mutations';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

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
  PENDING_ROLE_KEY,
  JUST_SIGNED_UP_KEY,
  setPendingRole,
  readPendingRole,
  markJustSignedUp,
  readJustSignedUp,
  clearJustSignedUp,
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
const throwingStorage = () => {
  const boom = () => { throw new Error('SecurityError'); };
  return { getItem: vi.fn(boom), setItem: vi.fn(boom), removeItem: vi.fn(boom) };
};
function useMemoryStorage() {
  const store = memoryStorage();
  vi.stubGlobal('sessionStorage', store);
  return store;
}

type Which = '/api/auth/login' | '/api/auth/register' | '/api/auth/logout' | '/api/auth/delete-account';

// Run the real mutation options for `which` from useAuth() in a real QueryClient.
async function runMutation<W extends Which>(which: W, result: 'ok' | 'fail', variables: AuthVars[W]) {
  const { QueryClient, MutationObserver } =
    await vi.importActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  queryClientForHook.current = client;
  mutationOptions.length = 0;
  const { useAuth } = await import('../client/src/hooks/use-auth');
  useAuth();
  const opts = mutationOptions.find((o) => String(o.mutationFn).includes(which));
  expect(opts, `the ${which} mutation options`).toBeDefined();
  if (result === 'ok') apiRequestMock.mockResolvedValueOnce({ id: 'u-new', ok: true }); // Q235: register answers with the new id
  else apiRequestMock.mockRejectedValueOnce(new Error('401: {"message":"nope"}'));
  const observer = new MutationObserver(client, authMutationOpts(opts, which));
  await observer.mutate(variables).catch(() => {});
  return { invalidate };
}

const NEW_PARENT = { email: 'new-parent@example.test', password: 'pw-123456', firstName: 'Test' };
const EXISTING = { email: 'admin-1@example.test', password: 'pw-123456' };

afterEach(() => {
  vi.unstubAllGlobals();
  apiRequestMock.mockReset();
});

describe('Q231 sign-up sets the one-time marker (behaviour)', () => {
  it('pick + sign-up OK → the marker is set before the user refetch, and the pick is sent (red if markJustSignedUp is dropped)', async () => {
    const store = useMemoryStorage();
    setPendingRole('driver');
    const { invalidate } = await runMutation('/api/auth/register', 'ok', NEW_PARENT);
    expect(readJustSignedUp('u-new')).toBe(true);
    expect(store.setItem).toHaveBeenCalledWith(JUST_SIGNED_UP_KEY, 'u-new'); // Q235: the new user's id
    // The marker is written before the /api/auth/user refetch starts.
    const markIdx = store.setItem.mock.calls.findIndex((c) => c[0] === JUST_SIGNED_UP_KEY);
    const setAt = store.setItem.mock.invocationCallOrder[markIdx];
    expect(setAt).toBeLessThan(invalidate.mock.invocationCallOrder[0]);
    // The new user is a parent; the App effect is told to send the pick.
    expect(pendingRoleToApply('parent', 'u-new')).toBe('driver');
  });

  it('a failed sign-up sets no marker, so the pick is dropped and nothing is sent', async () => {
    useMemoryStorage();
    setPendingRole('driver');
    await runMutation('/api/auth/register', 'fail', NEW_PARENT);
    expect(readJustSignedUp('u-new')).toBe(false);
    expect(pendingRoleToApply('parent', 'u-new')).toBeNull();
    expect(readPendingRole()).toBeNull();
  });
});

describe('Q231 sign-in to an existing account drops the pick (behaviour)', () => {
  it('pick + sign-in OK → the pick and the marker are gone after sign-in, so no PATCH is sent (red if clearPendingRole is dropped from sign-in)', async () => {
    const store = useMemoryStorage();
    setPendingRole('driver');
    markJustSignedUp('u-new'); // a stale marker from an earlier sign-up in this tab
    const { invalidate } = await runMutation('/api/auth/login', 'ok', EXISTING);
    expect(readPendingRole()).toBeNull();
    expect(readJustSignedUp('u-new')).toBe(false);
    // Both are gone before the /api/auth/user refetch starts.
    const removes = store.removeItem.mock.calls
      .map((c, i) => ({ key: c[0], at: store.removeItem.mock.invocationCallOrder[i] }));
    const first = invalidate.mock.invocationCallOrder[0];
    expect(removes.find((r) => r.key === PENDING_ROLE_KEY)!.at).toBeLessThan(first);
    expect(removes.find((r) => r.key === JUST_SIGNED_UP_KEY)!.at).toBeLessThan(first);
    // What the App effect then sees for admin-1: nothing to send.
    expect(pendingRoleToApply('admin', 'u-new')).toBeNull();
  });

  it('a pick alone (no sign-up marker): sign-in OK drops it too', async () => {
    useMemoryStorage();
    setPendingRole('parent');
    await runMutation('/api/auth/login', 'ok', EXISTING);
    expect(readPendingRole()).toBeNull();
  });

  it('sign-in with storage that throws still finishes', async () => {
    vi.stubGlobal('sessionStorage', throwingStorage());
    const { invalidate } = await runMutation('/api/auth/login', 'ok', EXISTING);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['/api/auth/user'] });
  });
});

describe('Q231 pendingRoleToApply: the App effect decision (behaviour)', () => {
  it('pick with no marker (an already signed-in session reloads) → null and the pick is cleared (red if the marker check is dropped)', () => {
    useMemoryStorage();
    setPendingRole('parent');
    expect(pendingRoleToApply('admin', 'u-new')).toBeNull();
    expect(readPendingRole()).toBeNull();
  });

  it('pick + marker + a different role → the pick, and both stay until the PATCH answers', () => {
    useMemoryStorage();
    setPendingRole('driver');
    markJustSignedUp('u-new');
    expect(pendingRoleToApply('parent', 'u-new')).toBe('driver');
    expect(readPendingRole()).toBe('driver');
    expect(readJustSignedUp('u-new')).toBe(true);
  });

  it('pick + marker + the same role → null, both cleared', () => {
    useMemoryStorage();
    setPendingRole('parent');
    markJustSignedUp('u-new');
    expect(pendingRoleToApply('parent', 'u-new')).toBeNull();
    expect(readPendingRole()).toBeNull();
    expect(readJustSignedUp('u-new')).toBe(false);
  });

  it('a marker with no pick → null, the marker cleared', () => {
    useMemoryStorage();
    markJustSignedUp('u-new');
    expect(pendingRoleToApply('parent', 'u-new')).toBeNull();
    expect(readJustSignedUp('u-new')).toBe(false);
  });

  it('storage that throws → null, and nothing throws', () => {
    vi.stubGlobal('sessionStorage', throwingStorage());
    expect(pendingRoleToApply('parent', 'u-new')).toBeNull();
    expect(() => markJustSignedUp('u-new')).not.toThrow();
    expect(() => clearJustSignedUp()).not.toThrow();
    expect(readJustSignedUp('u-new')).toBe(false);
  });
});

describe('Q231 sign-out and account delete clear the marker (behaviour)', () => {
  it.each(['ok', 'fail'] as const)('marker set, sign-out request %s → the marker is gone', async (result) => {
    useMemoryStorage();
    markJustSignedUp('u-new');
    await runMutation('/api/auth/logout', result, undefined);
    expect(readJustSignedUp('u-new')).toBe(false);
  });

  it('marker set, account delete OK → the marker is gone', async () => {
    useMemoryStorage();
    markJustSignedUp('u-new');
    await runMutation('/api/auth/delete-account', 'ok', 'pw-123456');
    expect(readJustSignedUp('u-new')).toBe(false);
  });

  it('a FAILED account delete leaves the marker in place', async () => {
    useMemoryStorage();
    markJustSignedUp('u-new');
    await runMutation('/api/auth/delete-account', 'fail', 'wrong');
    expect(readJustSignedUp('u-new')).toBe(true);
  });
});

describe('Q231 source pins', () => {
  function clientFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? clientFiles(p) : /\.(ts|tsx)$/.test(name) ? [p] : [];
    });
  }

  it('the literal "justSignedUp" appears in client/src only in lib/pendingRole.ts', () => {
    const files = clientFiles(resolve(ROOT, 'client/src'));
    expect(files.length).toBeGreaterThan(50);
    const hits = files
      .filter((f) => /["'`]justSignedUp["'`]/.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(ROOT.length + 1));
    expect(hits).toEqual(['client/src/lib/pendingRole.ts']);
    expect(JUST_SIGNED_UP_KEY).toBe('justSignedUp');
  });

  it('pendingRole.ts has no imports, and each of the 3 new marker storage calls sits in try/catch', () => {
    const src = read('client/src/lib/pendingRole.ts');
    expect(src).not.toMatch(/^\s*import\b/m);
    expect(src.match(/sessionStorage\.\w+\(JUST_SIGNED_UP_KEY/g)?.length).toBe(3);
    const wrapped = src.match(/try \{\s*(return )?sessionStorage\.(getItem|setItem|removeItem)\(JUST_SIGNED_UP_KEY[^;]*;\s*\} catch \{/g);
    expect(wrapped?.length).toBe(3);
  });

  // The App effect, from its decision call to its dependency list.
  function appEffect(): string {
    const app = read('client/src/App.tsx');
    const at = app.indexOf('const pendingRole = pendingRoleToApply(user?.role, String(user.id));');
    expect(at, 'the decision call in the App effect').toBeGreaterThan(-1);
    const start = app.lastIndexOf('useEffect(() => {', at);
    const end = app.indexOf('}, [isAuthenticated, user]);', at);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(at);
    return app.slice(start, end);
  }

  it('App: the effect decides through pendingRoleToApply, sends the PATCH once behind the ref, and reads no storage itself', () => {
    const effect = appEffect();
    expect(effect).toMatch(/_masterAdminImpersonating\) \{\s*clearPendingRole\(\);\s*clearJustSignedUp\(\);\s*return;/);
    expect(effect).toMatch(/if \(pendingRole\) \{[\s\S]*?if \(pendingRolePatchSentRef\.current\) return;\s*pendingRolePatchSentRef\.current = true;\s*apiRequest\(`\/api\/users\/\$\{user\.id\}\/role`, 'PATCH', \{ role: pendingRole \}\)/);
    expect(effect.match(/apiRequest\(/g)).toHaveLength(1);
    expect(effect).not.toMatch(/readPendingRole|sessionStorage/);
  });

  it('App: the pick is used at most once — both cleared on an OK answer (then reload) AND on an error answer (red if the marker is kept after an error)', () => {
    const effect = appEffect();
    expect(effect).toMatch(/\.then\(\(\) => \{\s*clearPendingRole\(\);\s*clearJustSignedUp\(\);\s*window\.location\.reload\(\);/);
    const catchAt = effect.indexOf('.catch((err) => {');
    expect(catchAt).toBeGreaterThan(-1);
    const onError = effect.slice(catchAt, effect.indexOf('});', catchAt));
    expect(onError).toMatch(/clearPendingRole\(\);/);
    expect(onError).toMatch(/clearJustSignedUp\(\);/);
    expect(onError).not.toMatch(/reload/);
  });

  it('use-auth: sign-up marks before the refetch; sign-in clears pick and marker before the refetch; sign-out and delete clear the marker', () => {
    const src = read('client/src/hooks/use-auth.ts');
    const block = (decl: string) => {
      const at = src.indexOf(decl);
      expect(at, decl).toBeGreaterThan(-1);
      return src.slice(at, src.indexOf('\n  });\n', at));
    };
    expect(block('const registerMutation = useMutation({'))
      .toMatch(/onSuccess: async \([^)]*\) => \{[\s\S]*?markJustSignedUp\(data\.id\);[\s\S]*?return queryClient\.invalidateQueries/);
    expect(block('const loginMutation = useMutation({'))
      .toMatch(/onSuccess: async \(\) => \{[\s\S]*?clearPendingRole\(\);\s*clearJustSignedUp\(\);[\s\S]*?return queryClient\.invalidateQueries/);
    expect(block('const logoutMutation = useMutation({'))
      .toMatch(/\} finally \{\s*await clearNativePushAfterLogout\(token, loggedOut\);[\s\S]*?clearPendingRole\(\);\s*clearJustSignedUp\(\);\s*\}/);
    expect(block('const deleteAccountMutation = useMutation({'))
      .toMatch(/clearPendingRole\(\);\s*clearJustSignedUp\(\);\s*return res;/);
    // Only sign-up sets the marker.
    expect(src.match(/markJustSignedUp\(/g)).toHaveLength(1); // Q235: called with the new id
  });
});
