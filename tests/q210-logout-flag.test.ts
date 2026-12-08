// Q210: the "sign-out didn't finish" note (Q207) clears after a successful
// sign-in, so an old failed sign-out never shows for the next user; and the
// note's key has one name, in client/src/lib/logoutFlag.ts. Behaviour tests run
// the real login mutation options from useAuth() in a real QueryClient (the
// Q61b pattern), plus source scans.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { authMutationOpts } from './helpers/auth-mutations';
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
import { LOGOUT_FAILED_KEY as REEXPORTED_KEY } from '../client/src/hooks/use-auth';
import { logoutThenRedirect } from '../client/src/lib/pushToken';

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

// Run the real login mutation options from useAuth() in a real QueryClient.
async function runLogin(result: 'ok' | 'fail') {
  const { QueryClient, MutationObserver } =
    await vi.importActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  queryClientForHook.current = client;
  mutationOptions.length = 0;
  const { useAuth } = await import('../client/src/hooks/use-auth');
  useAuth();
  const loginOpts = mutationOptions.find((o) => String(o.mutationFn).includes('/api/auth/login'));
  expect(loginOpts, 'the login mutation options').toBeDefined();
  if (result === 'ok') apiRequestMock.mockResolvedValueOnce({ id: 'u1' });
  else apiRequestMock.mockRejectedValueOnce(new Error('401: {"message":"Invalid email or password"}'));
  const observer = new MutationObserver(client, authMutationOpts(loginOpts, '/api/auth/login'));
  await observer.mutate({ email: 'parent@example.test', password: 'pw' }).catch(() => {});
  return { invalidate };
}

afterEach(() => {
  vi.unstubAllGlobals();
  apiRequestMock.mockReset();
});

describe('Q210 (a) a successful sign-in clears the failed sign-out note', () => {
  it('note set, sign in OK → note gone (red if the removal on sign-in success is dropped)', async () => {
    const store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    store.setItem(LOGOUT_FAILED_KEY, '1');
    const { invalidate } = await runLogin('ok');
    expect(store.getItem(LOGOUT_FAILED_KEY)).toBeNull();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['/api/auth/user'] });
  });

  it('the note is gone BEFORE the user refetch starts (so the refetch never toasts "Still signed in")', async () => {
    const store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    store.setItem(LOGOUT_FAILED_KEY, '1');
    let noteAtRefetch: string | null = 'unset';
    const { QueryClient } = await vi.importActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
    const spy = vi.spyOn(QueryClient.prototype, 'invalidateQueries').mockImplementation(async function () {
      noteAtRefetch = store.getItem(LOGOUT_FAILED_KEY);
    });
    try {
      await runLogin('ok');
    } finally {
      spy.mockRestore();
    }
    expect(noteAtRefetch).toBeNull();
  });

  it('a failed sign-in leaves the note alone', async () => {
    const store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    store.setItem(LOGOUT_FAILED_KEY, '1');
    const { invalidate } = await runLogin('fail');
    expect(store.getItem(LOGOUT_FAILED_KEY)).toBe('1');
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('storage that throws (private mode / WKWebView) never breaks sign-in (red if the try/catch is removed)', async () => {
    vi.stubGlobal('sessionStorage', throwingStorage());
    const { invalidate } = await runLogin('ok');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['/api/auth/user'] });
  });

  it('source: login onSuccess calls clearLogoutFailed() before the invalidate, and the removal sits in try/catch', () => {
    const src = read('client/src/hooks/use-auth.ts');
    const loginAt = src.indexOf('const loginMutation = useMutation({');
    expect(loginAt).toBeGreaterThan(-1);
    const loginEnd = src.indexOf('\n  });\n', loginAt);
    expect(loginEnd).toBeGreaterThan(loginAt);
    const login = src.slice(loginAt, loginEnd);
    expect(login).toMatch(/onSuccess: async \(\) => \{[\s\S]*?clearLogoutFailed\(\);\s*(?:\/\/[^\n]*\n\s*)?return queryClient\.invalidateQueries\(\{ queryKey: \["\/api\/auth\/user"\] \}\);/);
    expect(src).toMatch(/function clearLogoutFailed\(\) \{\s*try \{\s*sessionStorage\.removeItem\(LOGOUT_FAILED_KEY\);\s*\} catch \{/);
  });
});

describe('Q210 (b) one shared key name', () => {
  function clientFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? clientFiles(p) : /\.(ts|tsx)$/.test(name) ? [p] : [];
    });
  }

  it('the literal "logoutFailed" appears in client/src only in lib/logoutFlag.ts (red if a file spells it out again)', () => {
    const files = clientFiles(resolve(ROOT, 'client/src'));
    expect(files.length).toBeGreaterThan(50);
    const hits = files
      .filter((f) => /["'`]logoutFailed["'`]/.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(ROOT.length + 1));
    expect(hits).toEqual(['client/src/lib/logoutFlag.ts']);
  });

  it('logoutFlag.ts has no imports; use-auth re-exports the same key', () => {
    const src = read('client/src/lib/logoutFlag.ts');
    expect(src).not.toMatch(/^\s*import\b/m);
    expect(src).toContain('export const LOGOUT_FAILED_KEY = "logoutFailed";');
    expect(REEXPORTED_KEY).toBe(LOGOUT_FAILED_KEY);
    expect(read('client/src/hooks/use-auth.ts')).toContain('import { LOGOUT_FAILED_KEY } from "@/lib/logoutFlag";');
  });

  it('pushToken.ts imports the key from logoutFlag and never imports use-auth (no circular import)', () => {
    const src = read('client/src/lib/pushToken.ts');
    expect(src).toContain('import { LOGOUT_FAILED_KEY } from "@/lib/logoutFlag";');
    expect(src).not.toMatch(/from ["'][^"']*use-auth["']/);
    expect(src).toContain('sessionStorage.setItem(LOGOUT_FAILED_KEY, "1");');
  });

  it('a failed logout still leaves the note under the shared key', async () => {
    const store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    const redirect = vi.fn();
    await logoutThenRedirect(async () => { throw new Error('Failed to fetch'); }, redirect);
    expect(store.getItem(LOGOUT_FAILED_KEY)).toBe('1');
    expect(redirect).toHaveBeenCalledTimes(1);
  });
});
