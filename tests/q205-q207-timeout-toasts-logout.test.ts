// Q205: the student Delete / Mark inactive toasts show the timeout text.
// Q207: every Sign Out ends the same way (10 s limit, redirect to '/', a
// one-time "couldn't sign you out" toast if the session is still live).
// M2: a failed student save refetches the list. Plus the LiveTrackingCard
// empty state. Unit tests (real logoutThenRedirect, real
// withLogoutFailedCheck) plus source scans anchored to declarations.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';

const { toastMock } = vi.hoisted(() => ({ toastMock: vi.fn() }));
vi.mock('@/hooks/use-toast', () => ({ toast: (...a: unknown[]) => toastMock(...a) }));
vi.mock('@/lib/queryClient', () => ({ apiRequest: vi.fn(), getQueryFn: () => async () => null }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: {} }));

import { logoutThenRedirect } from '../client/src/lib/pushToken';
import { withLogoutFailedCheck, LOGOUT_FAILED_KEY, LOGOUT_FAILED_TEXT } from '../client/src/hooks/use-auth';

const read = (rel: string) => readFileSync(new URL(`../client/src/${rel}`, import.meta.url), 'utf8');
const ADMIN = read('pages/admin-dashboard.tsx');
const USE_AUTH = read('hooks/use-auth.ts');

// A Map-backed sessionStorage (node has none).
function memoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: vi.fn((k: string) => (m.has(k) ? m.get(k)! : null)),
    setItem: vi.fn((k: string, v: string) => { m.set(k, String(v)); }),
    removeItem: vi.fn((k: string) => { m.delete(k); }),
    clear: () => m.clear(),
  };
}
const throwingStorage = () => {
  const boom = () => { throw new Error('SecurityError'); };
  return { getItem: vi.fn(boom), setItem: vi.fn(boom), removeItem: vi.fn(boom) };
};

// `const <name> = …` up to its top-level close (`\n  });\n` or `\n  };\n`).
function declBlock(name: string): string {
  const start = ADMIN.indexOf(`const ${name} = `);
  expect(start, `no const ${name}`).toBeGreaterThan(-1);
  const stops = [ADMIN.indexOf('\n  };\n', start), ADMIN.indexOf('\n  });\n', start)].filter((n) => n > start);
  return ADMIN.slice(start, Math.min(...stops));
}

describe('Q205 timeout text in student toasts', () => {
  it('studentErrorText returns API_TIMEOUT_MESSAGE on a match, imported from @/lib/queryClient (red if the timeout branch is dropped)', () => {
    expect(ADMIN).toMatch(/import \{[^}]*\bAPI_TIMEOUT_MESSAGE\b[^}]*\} from "@\/lib\/queryClient";/);
    const fn = declBlock('studentErrorText');
    expect(fn).toMatch(/if \(error\?\.message === API_TIMEOUT_MESSAGE\) return API_TIMEOUT_MESSAGE;/);
    // Before the status-prefix parsing.
    expect(fn.indexOf('API_TIMEOUT_MESSAGE')).toBeLessThan(fn.indexOf('/^\\d{3}: '));
  });
});

describe('Q207 one Sign Out path', () => {
  it('the logout apiRequest passes { timeoutMs: 10000 } (red if logout falls back to the 30 s default)', () => {
    expect(USE_AUTH).toMatch(/apiRequest\("\/api\/auth\/logout", "POST", logoutBody\(token\), \{ timeoutMs: 10000 \}\)/);
  });

  it.each(['pages/master-admin-dashboard.tsx', 'pages/onboarding-pending.tsx'])(
    '%s signs out through logoutThenRedirect(logoutAsync, …) to "/", disabled while logging out, with no bare logout() click (red if onClick={() => logout()} comes back)',
    (rel) => {
      const src = read(rel);
      expect(src).toMatch(/import \{ logoutThenRedirect \} from "@\/lib\/pushToken";/);
      expect(src).toMatch(/const \{[^}]*\blogoutAsync\b[^}]*\bisLoggingOut\b[^}]*\} = useAuth\(\);/);
      expect(src).toMatch(/logoutThenRedirect\(logoutAsync, \(\) => \{\s*window\.location\.href = '\/';\s*\}\)/);
      expect(src).not.toMatch(/onClick=\{\(\) => logout\(\)\}/);
      expect(src).not.toMatch(/\blogout\(\)/);
      const btnAt = src.indexOf('onClick={signOut}');
      expect(btnAt).toBeGreaterThan(-1);
      const tag = src.slice(src.lastIndexOf('<Button', btnAt), src.indexOf('>', btnAt));
      expect(tag).toMatch(/disabled=\{isLoggingOut\}/);
    },
  );

  it('the /api/auth/user query runs through withLogoutFailedCheck (red if the check is unwired)', () => {
    const at = USE_AUTH.indexOf('queryKey: ["/api/auth/user"]');
    expect(at).toBeGreaterThan(-1);
    const opts = USE_AUTH.slice(at, USE_AUTH.indexOf('});', at));
    expect(opts).toMatch(/queryFn: \(ctx\) => withLogoutFailedCheck\(\(\) => fetchAuthUser\(ctx\)/);
    expect(USE_AUTH).toMatch(/const fetchAuthUser = getQueryFn<[^>]*>\(\{ on401: "returnNull" \}\);/);
  });
});

describe('Q207 logoutThenRedirect leaves a note when logout fails', () => {
  let store: ReturnType<typeof memoryStorage>;
  beforeEach(() => { store = memoryStorage(); vi.stubGlobal('sessionStorage', store); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('a rejecting logout sets logoutFailed and still redirects (red if the failure path sets no flag)', async () => {
    const redirect = vi.fn();
    await expect(logoutThenRedirect(async () => { throw new Error('Timed out'); }, redirect)).resolves.toBeUndefined();
    expect(store.setItem).toHaveBeenCalledWith('logoutFailed', '1');
    expect(store.getItem('logoutFailed')).toBe('1');
    expect(redirect).toHaveBeenCalledTimes(1);
    // The flag is set before the redirect (the redirect reloads the page).
    expect(store.setItem.mock.invocationCallOrder[0]).toBeLessThan(redirect.mock.invocationCallOrder[0]);
  });

  it('a resolving logout sets no flag and redirects', async () => {
    const redirect = vi.fn();
    await logoutThenRedirect(async () => ({ ok: true }), redirect);
    expect(store.setItem).not.toHaveBeenCalled();
    expect(store.getItem('logoutFailed')).toBeNull();
    expect(redirect).toHaveBeenCalledTimes(1);
  });

  it('an unavailable sessionStorage does not throw; the redirect still happens', async () => {
    vi.stubGlobal('sessionStorage', throwingStorage());
    const redirect = vi.fn();
    await expect(logoutThenRedirect(async () => { throw new Error('down'); }, redirect)).resolves.toBeUndefined();
    expect(redirect).toHaveBeenCalledTimes(1);
  });
});

describe('Q207 the next /api/auth/user answer decides', () => {
  let store: ReturnType<typeof memoryStorage>;
  beforeEach(() => {
    toastMock.mockClear();
    store = memoryStorage();
    vi.stubGlobal('sessionStorage', store);
    store.setItem(LOGOUT_FAILED_KEY, '1');
    store.setItem.mockClear();
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('seed: the flag key is the one logoutThenRedirect writes', () => {
    expect(LOGOUT_FAILED_KEY).toBe('logoutFailed');
    expect(store.getItem('logoutFailed')).toBe('1');
  });

  it('user data → one toast and the flag removed (red if a still-signed-in user is not told)', async () => {
    const user = { id: 'u1' };
    await expect(withLogoutFailedCheck(async () => user)).resolves.toBe(user);
    expect(toastMock).toHaveBeenCalledTimes(1);
    expect(toastMock.mock.calls[0][0]).toMatchObject({ description: LOGOUT_FAILED_TEXT });
    expect(LOGOUT_FAILED_TEXT).toBe("We couldn't sign you out. Check your connection and try again.");
    expect(store.getItem(LOGOUT_FAILED_KEY)).toBeNull();

    // Once: the next load has no flag, so no second toast.
    await withLogoutFailedCheck(async () => user);
    expect(toastMock).toHaveBeenCalledTimes(1);
  });

  it('a definite null (signed out) → no toast and the flag removed (red if the toast shows on a null user)', async () => {
    await expect(withLogoutFailedCheck(async () => null)).resolves.toBeNull();
    expect(toastMock).not.toHaveBeenCalled();
    expect(store.getItem(LOGOUT_FAILED_KEY)).toBeNull();
  });

  it('a thrown fetch (offline) → rethrows, no toast, the flag KEPT (red if the flag is removed when the fetch throws)', async () => {
    await expect(withLogoutFailedCheck(async () => { throw new TypeError('Failed to fetch'); })).rejects.toThrow('Failed to fetch');
    expect(toastMock).not.toHaveBeenCalled();
    expect(store.removeItem).not.toHaveBeenCalled();
    expect(store.getItem(LOGOUT_FAILED_KEY)).toBe('1');
  });

  it('no flag → no toast for a signed-in user (control)', async () => {
    store.removeItem(LOGOUT_FAILED_KEY);
    await withLogoutFailedCheck(async () => ({ id: 'u1' }));
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('an unavailable sessionStorage does not throw and shows no toast', async () => {
    vi.stubGlobal('sessionStorage', throwingStorage());
    await expect(withLogoutFailedCheck(async () => ({ id: 'u1' }))).resolves.toEqual({ id: 'u1' });
    expect(toastMock).not.toHaveBeenCalled();
  });
});

describe('M2 a failed student save refetches the list', () => {
  it.each(['createStudentMutation', 'editStudentMutation', 'deleteStudentMutation', 'markStudentInactiveMutation'])(
    '%s onError invalidates ["/api/students"] after the unauthorized return (red if the invalidate is dropped)',
    (name) => {
      const block = declBlock(name);
      // Q210: each anchor must be found before it is sliced or compared, so a
      // moved anchor fails loudly instead of scanning the wrong text.
      const onErrorAt = block.indexOf('onError:');
      expect(onErrorAt, `${name}: no onError`).toBeGreaterThan(-1);
      const onError = block.slice(onErrorAt);
      const unauthAt = onError.indexOf('if (isUnauthorizedError(error))');
      expect(unauthAt, `${name}: no unauthorized return in onError`).toBeGreaterThan(-1);
      const inv = onError.indexOf('queryClient.invalidateQueries({ queryKey: ["/api/students"] })');
      expect(inv, `${name}: no invalidate in onError`).toBeGreaterThan(-1);
      expect(inv).toBeGreaterThan(unauthAt);
    },
  );
});

describe('LiveTrackingCard empty state', () => {
  it('the empty-state sentence no longer repeats "No bus assigned"; the badge still has it (red if the sentence says it again)', () => {
    const src = read('components/parent/LiveTrackingCard.tsx');
    expect(src.match(/No bus assigned/g) ?? []).toHaveLength(1);
    const badgeAt = src.indexOf('No bus assigned');
    expect(src.slice(src.lastIndexOf('<Badge', badgeAt), badgeAt)).toMatch(/^<Badge variant="secondary"/);
    expect(src).toContain('<p>The bus will show here once one is assigned to the route.</p>');
  });
});
