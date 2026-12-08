// Q226: (a) a successful sign-up clears the "sign-out didn't finish" note
// before the user refetch (as Q210 does for sign-in); (b) the role picked on
// the landing page lives behind client/src/lib/pendingRole.ts (every storage
// call in try/catch) and is cleared on every sign-out (request OK or failed)
// and after a successful account delete, so it never carries over to the next
// person on the device. Behaviour tests run the real mutation options from
// useAuth() in a real QueryClient (the Q61b / Q210 pattern), plus source scans.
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

import { LOGOUT_FAILED_KEY } from '../client/src/lib/logoutFlag';
import {
  PENDING_ROLE_KEY,
  readPendingRole,
  setPendingRole,
  clearPendingRole,
} from '../client/src/lib/pendingRole';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

// A Map-backed sessionStorage (node has none).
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

type Which = '/api/auth/register' | '/api/auth/logout' | '/api/auth/delete-account';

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
  if (result === 'ok') apiRequestMock.mockResolvedValueOnce({ ok: true });
  else apiRequestMock.mockRejectedValueOnce(new Error('400: {"message":"nope"}'));
  const observer = new MutationObserver(client, authMutationOpts(opts, which));
  await observer.mutate(variables).catch(() => {});
  return { invalidate };
}

afterEach(() => {
  vi.unstubAllGlobals();
  apiRequestMock.mockReset();
});

describe('Q226 (a) a successful sign-up clears the failed sign-out note (behaviour)', () => {
  it('note set, sign-up OK → note gone before the user refetch (red if clearLogoutFailed is dropped from register)', async () => {
    const store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    store.setItem(LOGOUT_FAILED_KEY, '1');
    let noteAtRefetch: string | null = 'unset';
    const { QueryClient } = await vi.importActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
    const spy = vi.spyOn(QueryClient.prototype, 'invalidateQueries').mockImplementation(async function () {
      noteAtRefetch = store.getItem(LOGOUT_FAILED_KEY);
    });
    try {
      await runMutation('/api/auth/register', 'ok', { email: 'new@example.test', password: 'pw' });
    } finally {
      spy.mockRestore();
    }
    expect(noteAtRefetch).toBeNull();
    expect(store.getItem(LOGOUT_FAILED_KEY)).toBeNull();
  });

  it('a failed sign-up leaves the note alone', async () => {
    const store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    store.setItem(LOGOUT_FAILED_KEY, '1');
    const { invalidate } = await runMutation('/api/auth/register', 'fail', { email: 'new@example.test', password: 'pw' });
    expect(store.getItem(LOGOUT_FAILED_KEY)).toBe('1');
    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe('Q226 (b) the pending role is cleared on sign-out and account delete (behaviour)', () => {
  it('pending role set, sign-out request FAILS → pending role gone (red if clearPendingRole is dropped from sign-out)', async () => {
    const store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    store.setItem(PENDING_ROLE_KEY, 'admin');
    await runMutation('/api/auth/logout', 'fail', undefined);
    expect(store.getItem(PENDING_ROLE_KEY)).toBeNull();
  });

  it('pending role set, sign-out request OK → pending role gone', async () => {
    const store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    store.setItem(PENDING_ROLE_KEY, 'admin');
    await runMutation('/api/auth/logout', 'ok', undefined);
    expect(store.getItem(PENDING_ROLE_KEY)).toBeNull();
  });

  it('pending role set, account delete OK → pending role gone', async () => {
    const store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    store.setItem(PENDING_ROLE_KEY, 'driver');
    await runMutation('/api/auth/delete-account', 'ok', 'pw');
    expect(store.getItem(PENDING_ROLE_KEY)).toBeNull();
  });

  it('a FAILED account delete leaves the pending role in place', async () => {
    const store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    store.setItem(PENDING_ROLE_KEY, 'driver');
    await runMutation('/api/auth/delete-account', 'fail', 'pw');
    expect(store.getItem(PENDING_ROLE_KEY)).toBe('driver');
  });

  it('sign-out with storage that throws still finishes (the clear never breaks it)', async () => {
    vi.stubGlobal('sessionStorage', throwingStorage());
    const { QueryClient } = await vi.importActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
    const clearSpy = vi.spyOn(QueryClient.prototype, 'clear');
    try {
      await runMutation('/api/auth/logout', 'ok', undefined);
      expect(clearSpy).toHaveBeenCalled();
    } finally {
      clearSpy.mockRestore();
    }
  });
});

describe('Q226 (b) pendingRole.ts helpers (behaviour)', () => {
  it('set / read / clear round trip under the one key', () => {
    const store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    expect(PENDING_ROLE_KEY).toBe('pendingRole');
    setPendingRole('parent');
    expect(store.setItem).toHaveBeenCalledWith('pendingRole', 'parent');
    expect(readPendingRole()).toBe('parent');
    clearPendingRole();
    expect(readPendingRole()).toBeNull();
  });

  it('storage that throws: read returns null, set and clear do not throw (red if a try/catch is removed)', () => {
    vi.stubGlobal('sessionStorage', throwingStorage());
    expect(readPendingRole()).toBeNull();
    expect(() => setPendingRole('parent')).not.toThrow();
    expect(() => clearPendingRole()).not.toThrow();
  });
});

describe('Q226 (b) source pins', () => {
  function clientFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? clientFiles(p) : /\.(ts|tsx)$/.test(name) ? [p] : [];
    });
  }

  it('the literal "pendingRole" appears in client/src only in lib/pendingRole.ts (red if a bare storage call comes back)', () => {
    const files = clientFiles(resolve(ROOT, 'client/src'));
    expect(files.length).toBeGreaterThan(50);
    const hits = files
      .filter((f) => /["'`]pendingRole["'`]/.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(ROOT.length + 1));
    expect(hits).toEqual(['client/src/lib/pendingRole.ts']);
  });

  it('pendingRole.ts has no imports, and each of its 3 pick sessionStorage calls sits in try/catch (Q231: 6 in all, with the marker)', () => {
    const src = read('client/src/lib/pendingRole.ts');
    expect(src).not.toMatch(/^\s*import\b/m);
    expect(src.match(/sessionStorage\./g)?.length).toBe(6);
    expect(src.match(/sessionStorage\.\w+\(PENDING_ROLE_KEY/g)?.length).toBe(3);
    const wrapped = src.match(/try \{\s*(return )?sessionStorage\.(getItem|setItem|removeItem)\(PENDING_ROLE_KEY[^;]*;\s*\} catch \{/g);
    expect(wrapped?.length).toBe(3);
    expect(src).toMatch(/export function readPendingRole\(\): string \| null \{\s*try \{\s*return sessionStorage\.getItem\(PENDING_ROLE_KEY\);\s*\} catch \{\s*return null;/);
  });

  it('App.tsx and landing.tsx use the helpers; the App effect keeps its guard, PATCH and reload (Q231: decides via pendingRoleToApply, clears the marker too)', () => {
    const app = read('client/src/App.tsx');
    expect(app).toContain('import { pendingRoleToApply, clearPendingRole, clearJustSignedUp } from "@/lib/pendingRole";');
    const at = app.indexOf('const pendingRole = pendingRoleToApply(user?.role, String(user.id));');
    expect(at).toBeGreaterThan(-1);
    const effectStart = app.lastIndexOf('useEffect(() => {', at);
    expect(effectStart).toBeGreaterThan(-1);
    const effectEnd = app.indexOf('}, [isAuthenticated, user]);', at);
    expect(effectEnd).toBeGreaterThan(at);
    const effect = app.slice(effectStart, effectEnd);
    expect(effect).toMatch(/_masterAdminImpersonating\) \{\s*clearPendingRole\(\);\s*clearJustSignedUp\(\);\s*return;/);
    expect(effect).toContain('if (pendingRolePatchSentRef.current) return;');
    expect(effect).toContain("apiRequest(`/api/users/${user.id}/role`, 'PATCH', { role: pendingRole })");
    expect(effect).toMatch(/\.then\(\(\) => \{\s*clearPendingRole\(\);\s*clearJustSignedUp\(\);\s*window\.location\.reload\(\);/);
    expect(effect).not.toContain('sessionStorage');
    const landing = read('client/src/pages/landing.tsx');
    expect(landing).toContain('import { setPendingRole } from "@/lib/pendingRole";');
    expect(landing).toContain('setPendingRole(selectedRole);');
  });

  it('use-auth: register clears the note before the refetch (Q235: onSuccess takes the register answer); sign-out clears the role in its finally', () => {
    const src = read('client/src/hooks/use-auth.ts');
    const regAt = src.indexOf('const registerMutation = useMutation({');
    expect(regAt).toBeGreaterThan(-1);
    const reg = src.slice(regAt, src.indexOf('\n  });\n', regAt));
    expect(reg).toMatch(/onSuccess: async \([^)]*\) => \{[\s\S]*?clearLogoutFailed\(\);\s*(?:\/\/[^\n]*\n\s*)?return queryClient\.invalidateQueries\(\{ queryKey: \["\/api\/auth\/user"\] \}\);/);
    const outAt = src.indexOf('const logoutMutation = useMutation({');
    expect(outAt).toBeGreaterThan(-1);
    const out = src.slice(outAt, src.indexOf('\n  });\n', outAt));
    // After the push cleanup (t2-round3 pins that the finally starts with it).
    expect(out).toMatch(/\} finally \{\s*await clearNativePushAfterLogout\(token, loggedOut\);[\s\S]*?clearPendingRole\(\);\s*clearJustSignedUp\(\);\s*\}/);
    expect(out).toContain('queryClient.clear();');
  });
});
