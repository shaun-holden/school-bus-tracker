import { useEffect, useRef, useState } from "react";
import { Switch, Route, Redirect, useLocation } from "wouter";
import { Capacitor } from "@capacitor/core";
import { App as CapacitorApp } from "@capacitor/app";
import { queryClient, apiRequest } from "./lib/queryClient";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuth } from "@/hooks/use-auth";
import { useWebPush } from "@/hooks/use-web-push";
import { useNativePush } from "@/hooks/use-native-push";
import { pushRoutes, backButtonAction } from "@/lib/pushRoutes";
import { pendingAdminTarget, isLiveStatus, PAID_FLAG_KEY } from "@/lib/onboardingRoute";
import { canOpenDriverView } from "@/lib/driverView";
import { shouldResumeDriverView, readLastView, writeLastView } from "@/lib/driverView";
import { pendingRoleToApply, clearPendingRole, clearJustSignedUp } from "@/lib/pendingRole";
import { initPushTap, subscribePushTap, takePendingPushTap, hasPendingPushTap } from "@/lib/pushTap";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { OfflineBanner } from "@/components/shared/OfflineBanner";
import { AuthUnreachable } from "@/components/shared/AuthUnreachable";
import { authState } from "@/lib/authState";
import { SplashProvider, useSplash } from "@/lib/splash-context";
import NotFound from "@/pages/not-found";
import Landing from "@/pages/landing";
import AuthPage from "@/pages/auth";
import ResetPasswordPage from "@/pages/reset-password";
import DriverPasswordSetupPage from "@/pages/driver-password-setup";
import RoleSelection from "@/pages/role-selection";
import ParentDashboard from "@/pages/parent-dashboard";
import ParentNotifications from "@/pages/parent-notifications";
import DriverDashboard from "@/pages/driver-dashboard";
import AdminDashboard from "@/pages/admin-dashboard";
import BusinessSignup from "@/pages/business-signup";
import OnboardingPlans from "@/pages/onboarding-plans";
import OnboardingSuccess from "@/pages/onboarding-success";
import OnboardingPending from "@/pages/onboarding-pending";
import PrivacyPolicy from "@/pages/privacy";
import Support from "@/pages/support";
import DeleteAccount from "@/pages/delete-account";
import AccountPage from "@/pages/account";

// Q92: attach the native push-tap listener before React mounts (native only).
initPushTap();

// Q214 "Pay first": a pending school with no live subscription goes to the
// plans page instead (every visit, so the iOS cold start too). The success
// page's paid flag covers the minute before Stripe's webhook lands.
function readPaidFlag(): number | null {
  try {
    const raw = sessionStorage.getItem(PAID_FLAG_KEY);
    if (raw === null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

// HF3: admins of a company that is not approved+active get 403s from every
// admin API, so show the pending page instead of an empty dashboard. When the
// pending page's status poll sees approval, refresh the cached user so the
// router switches to the dashboard without waiting for the auth staleTime.
function PendingCompanyGate() {
  const { data: status } = useQuery<{ status: string; isActive: boolean; billingStatus?: string; hasPayment?: boolean }>({
    queryKey: ['/api/business/status'],
    refetchInterval: 10000,
  });
  useEffect(() => {
    if (status?.status === 'approved' && status?.isActive) {
      queryClient.invalidateQueries({ queryKey: ['/api/auth/user'] });
    }
  }, [status]);
  useEffect(() => {
    if (isLiveStatus(status)) {
      try {
        sessionStorage.removeItem(PAID_FLAG_KEY);
      } catch {
        // storage unavailable: nothing to clear
      }
    }
  }, [status]);
  if (status && pendingAdminTarget(status, readPaidFlag(), Date.now()) === 'plans') {
    return <Redirect to="/onboarding/plans" replace />;
  }
  return <OnboardingPending />;
}

function Router() {
  const { isAuthenticated, isLoading, user, error } = useAuth();
  // Q417: 'out' only when the server said signed out; offline is 'unknown', never signed out.
  const auth = authState(user, error);
  const isCompanyActive = user?.companyStatus === 'approved' && user?.companyIsActive !== false;
  const { hide: hideSplash } = useSplash();
  const pendingRolePatchSentRef = useRef(false);
  const [location, navigate] = useLocation();

  // Q384: a Driver + Admin on the driver screen is remembered on this device, so
  // a reload or an app restart while on duty comes back to it (redirect below).
  // "admin" is stored only by the Admin view click, never from here.
  useEffect(() => {
    if (location === '/driver' && user?.role === 'driver_admin' && user?.id != null) {
      writeLastView(user.id, 'driver');
    }
  }, [location, user?.role, user?.id]);

  // A tapped push, kept until auth has loaded. The listener itself is attached
  // at module load (initPushTap, below the imports) so a tap that cold-starts
  // the app isn't lost; here we only wake up and consume it once auth is known.
  // Only the push `type` is kept; the route comes from the pushRoutes
  // allow-list (S-21).
  const [pushTapCount, setPushTapCount] = useState(0);
  useEffect(() => subscribePushTap(() => setPushTapCount((n) => n + 1)), []);

  useEffect(() => {
    if (isLoading || !hasPendingPushTap()) return;
    const tap = takePendingPushTap();
    if (!tap) return;
    // Not logged in, or a role with no route for this type: just open the app.
    const path = user ? pushRoutes(tap.type, user.role) : null;
    console.log("[pushtap] consuming after auth", { type: tap.type, role: user?.role ?? null, path });
    if (path) {
      console.log("[pushtap] navigate", path);
      navigate(path);
    }
  }, [pushTapCount, isLoading, user, navigate]);

  // Q46: Android back button / back swipe goes back in the app, else minimises.
  // Q384b: the role is read at event time too, from a ref kept in step with the user.
  const backRoleRef = useRef<string | null>(null);
  useEffect(() => {
    backRoleRef.current = user?.role ?? null;
  }, [user?.role]);
  useEffect(() => {
    if (Capacitor.getPlatform() !== "android") return;
    const handle = CapacitorApp.addListener("backButton", ({ canGoBack }) => {
      // Q384: the path is read at event time (this effect has [] deps).
      if (backButtonAction(canGoBack, window.location.pathname, backRoleRef.current) === "back") window.history.back();
      else void CapacitorApp.minimizeApp();
    });
    return () => {
      void handle.then((h) => h.remove()).catch(() => {});
    };
  }, []);

  // Web push for a logged-in parent or driver (web only; the phone app uses
  // native push below). The browser prompt only comes from the card's tap (Q61).
  useWebPush(isAuthenticated ? user : null);
  useNativePush(user);

  useEffect(() => {
    if (isAuthenticated && user?.id) {
      // Skip role updates for master_admin users and impersonated sessions
      if (user?.role === 'master_admin' || (user as any)?._masterAdminImpersonating) {
        clearPendingRole();
        clearJustSignedUp();
        return;
      }
      // Q231/Q235: a landing-page pick applies only right after a new sign-up, to
      // the account just created (the marker holds its id), never to an existing
      // account; otherwise it is dropped here.
      const pendingRole = pendingRoleToApply(user?.role, String(user.id));
      if (pendingRole) {
        // Guard against the effect re-running (auth state churn, fast re-renders)
        // before the PATCH answers. Once set, never reset.
        if (pendingRolePatchSentRef.current) return;
        pendingRolePatchSentRef.current = true;
        apiRequest(`/api/users/${user.id}/role`, 'PATCH', { role: pendingRole })
          .then(() => {
            clearPendingRole();
            clearJustSignedUp();
            window.location.reload();
          })
          .catch((err) => {
            // Used at most once: an error answer (e.g. a 403) drops it too.
            clearPendingRole();
            clearJustSignedUp();
            console.error('Failed to apply pending role:', err);
          });
      }
    }
  }, [isAuthenticated, user]);

  // Dismiss the native splash screen the moment auth resolves. We intentionally
  // do NOT gate on isAuthenticated — landing on the Landing page is a valid
  // resolved state and should not leave the user staring at the splash.
  // SplashProvider.hide() is idempotent (guarded by hasHiddenRef), so calling
  // it on every non-loading render is safe.
  useEffect(() => {
    if (!isLoading) {
      void hideSplash();
    }
  }, [isLoading, hideSplash]);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-lg">Loading...</div>
      </div>
    );
  }

  // Q384: a Driver + Admin on duty whose last view on this device was Driver
  // view goes straight back to it (replace: no extra history entry).
  if (shouldResumeDriverView(user, location, readLastView())) {
    return <Redirect to="/driver" replace />;
  }

  return (
    <Switch>
      <Route path="/auth" component={AuthPage} />
      <Route path="/reset-password" component={ResetPasswordPage} />
      <Route path="/driver/password-setup" component={DriverPasswordSetupPage} />
      <Route path="/business/signup" component={BusinessSignup} />
      <Route path="/onboarding/plans" component={OnboardingPlans} />
      <Route path="/onboarding/success" component={OnboardingSuccess} />
      <Route path="/onboarding/pending" component={OnboardingPending} />
      <Route path="/privacy" component={PrivacyPolicy} />
      <Route path="/delete-account" component={DeleteAccount} />
      <Route path="/support" component={Support} />
      {/* Q64b/Q417: a web push tap opens /parent or /parent/notifications, and a phone
          keeps getting pushes after its session expires, so a signed-out visitor
          signs in and comes back (fixed targets, never built from the URL). If the
          sign-in check couldn't reach the server, they get a retry, not sign-in. */}
      {auth === 'out' && <Route path="/parent"><Redirect to="/auth?redirect=/parent" replace /></Route>}
      {auth === 'out' && <Route path="/parent/notifications"><Redirect to="/auth?redirect=/parent/notifications" replace /></Route>}
      {auth === 'unknown' && <Route path="/parent" component={AuthUnreachable} />}
      {auth === 'unknown' && <Route path="/parent/notifications" component={AuthUnreachable} />}
      {!isAuthenticated ? (
        <Route path="/" component={Landing} />
      ) : (
        <>
          <Route path="/select-role" component={RoleSelection} />
          <Route path="/account" component={AccountPage} />
          {!user?.role && <Route path="/" component={RoleSelection} />}
          {user?.role === 'parent' && <Route path="/" component={ParentDashboard} />}
          {user?.role === 'parent' && <Route path="/parent" component={ParentDashboard} />}
          {user?.role === 'parent' && <Route path="/parent/notifications" component={ParentNotifications} />}
          {user?.role === 'driver' && <Route path="/" component={DriverDashboard} />}
          {(user?.role === 'admin' || user?.role === 'driver_admin') && !isCompanyActive && <Route path="/" component={PendingCompanyGate} />}
          {(user?.role === 'master_admin' || ((user?.role === 'admin' || user?.role === 'driver_admin') && isCompanyActive)) && <Route path="/" component={AdminDashboard} />}
          {/* Master admin can view any dashboard */}
          {user?.role === 'master_admin' && <Route path="/driver" component={DriverDashboard} />}
          {/* Q294: a Driver + Admin of an active school also has the driver view */}
          {canOpenDriverView(user) && <Route path="/driver" component={DriverDashboard} />}
          {user?.role === 'master_admin' && <Route path="/parent" component={ParentDashboard} />}
          {user?.role === 'master_admin' && <Route path="/parent/notifications" component={ParentNotifications} />}
          {user?.role === 'master_admin' && <Route path="/admin" component={AdminDashboard} />}
        </>
      )}
      <Route component={NotFound} />
    </Switch>
  );
}

interface AppProps {
  splashShownAt: number | null;
}

function AppShell() {
  const { hide: hideSplash } = useSplash();
  return (
    <ErrorBoundary onError={() => { void hideSplash(); }}>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <OfflineBanner />
          <Toaster />
          <Router />
        </TooltipProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

function App({ splashShownAt }: AppProps) {
  return (
    <SplashProvider shownAt={splashShownAt}>
      <AppShell />
    </SplashProvider>
  );
}

export default App;
