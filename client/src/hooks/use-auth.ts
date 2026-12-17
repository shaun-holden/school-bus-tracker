import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { apiRequest, getQueryFn } from "@/lib/queryClient";
import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";
import { clearPushToken, getPushToken, logoutBody, runWhileLoggingOut, setPushToken } from "@/lib/pushToken";
import { LOGOUT_FAILED_KEY } from "@/lib/logoutFlag";
import { clearPendingRole, clearJustSignedUp, markJustSignedUp } from "@/lib/pendingRole";
import { clearPaidFlag } from "@/lib/onboardingRoute";
import { clearLastView } from "@/lib/driverView";
import { toast } from "@/hooks/use-toast";
import type { User } from "@shared/schema";

// /api/auth/user returns req.user, which the server extends with the user's
// company status (HF3). Null when the user has no company.
export type AuthUser = User & {
  companyStatus?: string | null;
  companyIsActive?: boolean | null;
};

interface LoginCredentials {
  email: string;
  password: string;
}

interface RegisterCredentials {
  email: string;
  password: string;
  firstName?: string;
  lastName?: string;
  role?: string;
}

const LOGOUT_REGISTER_WAIT_MS = 3000;

// Cold-start logout: permission is granted but this session has no token yet,
// so ask for it (up to 3 s). Web: always null (web logout is unchanged).
async function nativeLogoutToken(): Promise<string | null> {
  if (!Capacitor.isNativePlatform()) return null;
  const existing = getPushToken();
  if (existing) return existing;
  try {
    const { receive } = await PushNotifications.checkPermissions();
    if (receive !== "granted") return null;
    let settled = false;
    let handle: { remove: () => Promise<void> } | null = null;
    const dropListener = () => {
      if (handle) void handle.remove().catch(() => {});
      handle = null;
    };
    const token = await new Promise<string | null>((resolve) => {
      const finish = (value: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        dropListener();
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), LOGOUT_REGISTER_WAIT_MS);
      void PushNotifications.addListener("registration", ({ value }) => finish(value || null))
        .then((h) => {
          handle = h;
          if (settled) dropListener();
          else void PushNotifications.register().catch(() => finish(null));
        })
        .catch(() => finish(null));
    });
    if (token) setPushToken(token);
    return token;
  } catch {
    return null;
  }
}

// Q207: logoutThenRedirect leaves the LOGOUT_FAILED_KEY note (the key lives in
// lib/logoutFlag.ts, Q210) in sessionStorage when the logout request failed
// (it still reloads). The next /api/auth/user answer decides: a user means the
// session is still live (tell them once); a definite null means it ended. A thrown fetch (offline) decides nothing, so the flag
// stays for the next load that gets an answer.
export { LOGOUT_FAILED_KEY };
export const LOGOUT_FAILED_TEXT = "We couldn't sign you out. Check your connection and try again.";

function readLogoutFailed(): boolean {
  try {
    return sessionStorage.getItem(LOGOUT_FAILED_KEY) === "1";
  } catch {
    return false;
  }
}

function clearLogoutFailed() {
  try {
    sessionStorage.removeItem(LOGOUT_FAILED_KEY);
  } catch {
    // storage unavailable
  }
}

export async function withLogoutFailedCheck<T>(fetchUser: () => Promise<T | null>): Promise<T | null> {
  const user = await fetchUser();
  if (readLogoutFailed()) {
    clearLogoutFailed();
    if (user) {
      toast({ title: "Still signed in", description: LOGOUT_FAILED_TEXT, variant: "destructive" });
    }
  }
  return user;
}

async function unregisterNativePush() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    // Without permission this phone can't get push, so there is nothing to
    // stop. Skipping also avoids touching Firebase for users who never turned
    // push on (on Android, unregister() needs google-services.json, see T3).
    const { receive } = await PushNotifications.checkPermissions();
    if (receive !== "granted") return;
    await PushNotifications.unregister();
  } catch {
    console.warn("Push unregister failed");
  }
}

// After logout: if it failed, or there was no token to send, the server can't
// turn this phone off, so unregister instead (B2). Then clear the tray and the
// in-memory token.
async function clearNativePushAfterLogout(token: string | null, loggedOut: boolean) {
  if (!Capacitor.isNativePlatform()) return;
  if (!loggedOut || !token) await unregisterNativePush();
  try {
    await PushNotifications.removeAllDeliveredNotifications();
  } catch {
    // nothing to clear
  }
  clearPushToken();
}

const fetchAuthUser = getQueryFn<AuthUser | null>({ on401: "returnNull" });

// Q235: on a successful sign-in or sign-up, drop every cached query except the
// signed-in user, so a previous user's data (a session that expired without a
// sign-out) never shows to the next one. Not queryClient.clear(): that also
// removes the mounted /api/auth/user query, and the invalidate that follows
// would then have nothing to refetch.
function removeOtherUsersData(client: QueryClient) {
  client.removeQueries({
    predicate: (q) => !(q.queryKey.length === 1 && q.queryKey[0] === "/api/auth/user"),
  });
}

// Q238: drop every other finished sign-in, sign-up or other mutation (and its
// variables, e.g. a previous sign-in's password) from the mutation cache. The
// mutation running this onSuccess is still "pending", so it stays.
function removeFinishedMutations(client: QueryClient) {
  const cache = client.getMutationCache();
  for (const m of cache.getAll()) {
    if (m.state.status === "success" || m.state.status === "error") cache.remove(m);
  }
}

export function useAuth() {
  const queryClient = useQueryClient();

  const userQuery = useQuery<AuthUser | null>({
    queryKey: ["/api/auth/user"],
    queryFn: (ctx) => withLogoutFailedCheck(() => fetchAuthUser(ctx) as Promise<AuthUser | null>),
    retry: false,
    refetchOnWindowFocus: true,
    staleTime: 5 * 60 * 1000,
  });

  const loginMutation = useMutation({
    mutationFn: async (credentials: LoginCredentials) => {
      return await apiRequest("/api/auth/login", "POST", credentials);
    },
    // Q285: the variables hold the password; gcTime 0 drops the settled
    // mutation as soon as its last observer goes (the sign-in page unmounts),
    // not after the default 5 minutes (as delete-account does).
    gcTime: 0,
    onSuccess: async () => {
      // Q231: signing in to an existing account drops any landing-page pick,
      // so it is never applied to that account.
      clearPendingRole();
      clearJustSignedUp();
      // Q238: a previous school's "just paid" flag never carries over.
      clearPaidFlag();
      // Q238: stop the previous user's in-flight queries, so their answers never land.
      await queryClient.cancelQueries();
      // Q235: drop the previous user's cached data before the user refetch.
      removeOtherUsersData(queryClient);
      removeFinishedMutations(queryClient);
      // Q210: a successful sign-in ends any old "sign-out didn't finish" note, before the user refetch, so the next user never sees it.
      clearLogoutFailed();
      // Q238: returned, so loginAsync resolves only after the new user is fetched.
      return queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] });
    },
  });

  const registerMutation = useMutation({
    mutationFn: async (credentials: RegisterCredentials) => {
      return await apiRequest("/api/auth/register", "POST", credentials);
    },
    // Q285: as for sign-in, the password never lingers in the mutation cache.
    gcTime: 0,
    onSuccess: async (data: { id?: unknown } | null | undefined) => {
      // Q231/Q235: only a successful sign-up lets App.tsx apply the landing-page
      // pick, once, and only to the account it just created (its id).
      if (typeof data?.id === "string" && data.id) markJustSignedUp(data.id);
      // Q238: as for sign-in: drop the paid flag, stop in-flight queries.
      clearPaidFlag();
      await queryClient.cancelQueries();
      removeOtherUsersData(queryClient);
      removeFinishedMutations(queryClient);
      // Q226: a successful sign-up ends any old "sign-out didn't finish" note
      // too (as Q210 does for sign-in), before the user refetch.
      clearLogoutFailed();
      // Q238: returned, so registerAsync resolves only after the new user is fetched.
      return queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] });
    },
  });

  const logoutMutation = useMutation({
    mutationFn: () =>
      // Send this phone's push token so the server turns off push on this phone only (T4a).
      // The hook's registration listener ignores tokens while this runs.
      runWhileLoggingOut(async () => {
        let token: string | null = null;
        let loggedOut = false;
        try {
          token = await nativeLogoutToken();
          // Q207: 10 s, not the 30 s default; the redirect waits on this.
          const res = await apiRequest("/api/auth/logout", "POST", logoutBody(token), { timeoutMs: 10000 });
          loggedOut = true;
          return res;
        } finally {
          await clearNativePushAfterLogout(token, loggedOut);
          // Q226/Q231: the role pick and the sign-up marker on this device never
          // carry over to the next person, whether or not the logout request worked.
          // Q238: nor does the paid flag. Q384: nor does the remembered Driver view.
          clearLastView();
          clearPaidFlag();
          clearPendingRole();
          clearJustSignedUp();
        }
      }),
    onSuccess: () => {
      // Wipe all cached data so the next user on this device doesn't see
      // the previous user's buses, students, messages, etc.
      queryClient.clear();
    },
  });

  // Q59: parent/driver deletes their own account. Runs with the "logging out"
  // flag on, so the registration listener can't re-send this phone's token.
  const deleteAccountMutation = useMutation({
    mutationFn: (password: string) =>
      runWhileLoggingOut(async () => {
        const res = await apiRequest("/api/auth/delete-account", "POST", { password });
        // Only after the 200. On a throw (wrong password, on duty, ...) nothing changes.
        // The server already turned this phone's token off; unregister so the OS
        // stops delivering, then clear the tray, the in-memory token,
        // the Bluetooth check-in id, the pending role (Q226)
        // and the sign-up marker (Q231), and the paid flag (Q238).
        await unregisterNativePush();
        if (Capacitor.isNativePlatform()) {
          try {
            await PushNotifications.removeAllDeliveredNotifications();
          } catch {
            // nothing to clear
          }
        }
        clearPushToken();
        try {
          localStorage.removeItem("bluetooth_device_id");
        } catch {
          // storage unavailable
        }
        // Q384b: the same device markers as logout, the remembered Driver view included.
        clearLastView();
        clearPaidFlag();
        clearPendingRole();
        clearJustSignedUp();
        return res;
      }),
    // The variables are the password: with gcTime 0, the reset() after a failed
    // delete lets TanStack drop the mutation (and the password) on the next tick,
    // instead of keeping it in the mutation cache for the default 5 minutes.
    gcTime: 0,
    onSuccess: () => {
      // The account is gone: drop every cached query.
      queryClient.clear();
    },
  });

  return {
    user: userQuery.data,
    isLoading: userQuery.isLoading,
    isAuthenticated: !!userQuery.data,
    error: userQuery.error,
    login: loginMutation.mutate,
    loginAsync: loginMutation.mutateAsync,
    isLoggingIn: loginMutation.isPending,
    loginError: loginMutation.error,
    register: registerMutation.mutate,
    registerAsync: registerMutation.mutateAsync,
    isRegistering: registerMutation.isPending,
    registerError: registerMutation.error,
    logout: logoutMutation.mutate,
    logoutAsync: logoutMutation.mutateAsync,
    isLoggingOut: logoutMutation.isPending,
    deleteAccountAsync: deleteAccountMutation.mutateAsync,
    isDeletingAccount: deleteAccountMutation.isPending,
    resetDeleteAccount: deleteAccountMutation.reset,
  };
}
