/**
 * Q417: a signed-out parent who taps an alert link signs in and comes back to it;
 * a failed sign-in check (offline) is never "signed out". Pure helpers tested
 * directly; auth.tsx and AuthUnreachable are source pins. No DB.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { redirectForRole, safeRedirectPath } from "../client/src/lib/onboardingRoute";
import { authState } from "../client/src/lib/authState";

const src = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const AUTH = src("client/src/pages/auth.tsx");
const OFFLINE = src("client/src/components/shared/AuthUnreachable.tsx");

function between(text: string, start: string, end: string): string {
  const i = text.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = text.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return text.slice(i, j);
}

describe("Q417 redirectForRole", () => {
  it("a parent comes back to the parent page they tapped", () => {
    expect(redirectForRole("/parent", "parent")).toBe("/parent");
    expect(redirectForRole("/parent/notifications", "parent")).toBe("/parent/notifications");
  });

  it.each(["driver", "admin", "driver_admin", "master_admin", undefined, null])(
    "anyone else (%s) on a parent link goes to '/' (red if any role follows it)",
    (role) => {
      expect(redirectForRole("/parent", role)).toBe("/");
      expect(redirectForRole("/parent/notifications", role)).toBe("/");
    },
  );

  it("other paths are returned as is (sign-up still reaches /onboarding/plans)", () => {
    expect(redirectForRole("/onboarding/plans", undefined)).toBe("/onboarding/plans");
    expect(redirectForRole("/", "driver")).toBe("/");
  });

  it("only the exact parent paths pass the allow-list (no prefix rule)", () => {
    expect(safeRedirectPath("/parent")).toBe("/parent");
    expect(safeRedirectPath("/parent/notifications")).toBe("/parent/notifications");
    expect(safeRedirectPath("/parent/x")).toBe("/");
  });
});

describe("Q417 authState", () => {
  it("a user is 'in'", () => {
    expect(authState({ id: "u1", role: "parent" }, null)).toBe("in");
  });

  it("null (the server said 401/403) is 'out'", () => {
    expect(authState(null, null)).toBe("out");
  });

  it("undefined with an error (offline, server error) is 'unknown', never 'out'", () => {
    expect(authState(undefined, new TypeError("Failed to fetch"))).toBe("unknown");
    expect(authState(undefined, new Error("500: down"))).toBe("unknown");
  });

  it("still loading (undefined, no error) is not 'out'", () => {
    expect(authState(undefined, null)).not.toBe("out");
  });
});

describe("Q417 auth.tsx", () => {
  it("onLogin follows the link only by the signed-in user's role", () => {
    const fn = between(AUTH, "async function onLogin(", "\n  }\n");
    expect(fn).toContain('queryClient.getQueryData<AuthUser | null>(["/api/auth/user"])');
    expect(fn).toContain("const redirectTo = redirectForRole(requestedPath, signedIn?.role);");
    expect(fn.indexOf("await loginAsync(values);")).toBeLessThan(fn.indexOf("redirectForRole("));
  });

  it("onRegister never follows a parent link (role undefined)", () => {
    const fn = between(AUTH, "async function onRegister(", "\n  }\n");
    expect(fn).toContain("const redirectTo = redirectForRole(requestedPath, undefined);");
  });

  it("the requested path still goes through safeRedirectPath first", () => {
    expect(AUTH).toContain('const requestedPath = safeRedirectPath(new URLSearchParams(search).get("redirect"));');
  });
});

describe("Q417 AuthUnreachable", () => {
  it("says it can't reach the server and Retry refetches the sign-in check", () => {
    expect(OFFLINE).toContain("Can't reach SchoolBus Tracker. Check your connection.");
    expect(OFFLINE).toContain('queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] })');
    expect(OFFLINE).toContain("Retry");
  });
});
