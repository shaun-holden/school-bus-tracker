// Q384b: Android back minimizes on /driver only for a driver or a Driver + Admin (decision D);
// deleting an account clears the remembered Driver view like logout does. Unit only.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { backButtonAction } from "../client/src/lib/pushRoutes";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const APP = read("client/src/App.tsx");
const AUTH = read("client/src/hooks/use-auth.ts");

describe("backButtonAction on /driver by role", () => {
  it("driver and driver_admin → minimize, whether or not it can go back", () => {
    for (const role of ["driver", "driver_admin"]) {
      expect(backButtonAction(true, "/driver", role), role).toBe("minimize");
      expect(backButtonAction(false, "/driver", role), role).toBe("minimize");
    }
  });

  it("master_admin (and admin, parent) → the normal rule (red if /driver minimizes for any role)", () => {
    for (const role of ["master_admin", "admin", "parent"]) {
      expect(backButtonAction(true, "/driver", role), role).toBe("back");
      expect(backButtonAction(false, "/driver", role), role).toBe("minimize");
    }
  });

  it("no role → the normal rule", () => {
    expect(backButtonAction(true, "/driver")).toBe("back");
    expect(backButtonAction(false, "/driver")).toBe("minimize");
    expect(backButtonAction(true, "/driver", null)).toBe("back");
  });

  it("/driver/password-setup keeps back, even for a driver", () => {
    expect(backButtonAction(true, "/driver/password-setup", "driver")).toBe("back");
  });

  it("App.tsx reads the role at event time from a ref kept in step with the user", () => {
    expect(APP).toContain("const backRoleRef = useRef<string | null>(null);");
    expect(APP).toMatch(/useEffect\(\(\) => \{\s*backRoleRef\.current = user\?\.role \?\? null;\s*\}, \[user\?\.role\]\);/);
    expect(APP).toContain("backButtonAction(canGoBack, window.location.pathname, backRoleRef.current)");
  });
});

describe("delete account clears the device markers like logout", () => {
  const start = AUTH.indexOf("const deleteAccountMutation = useMutation({");
  const block = AUTH.slice(start, AUTH.indexOf("\n  });", start));

  it("the success path calls clearLastView() after the request (red if dropped)", () => {
    expect(start).toBeGreaterThan(-1);
    const req = block.indexOf('await apiRequest("/api/auth/delete-account", "POST"');
    expect(req).toBeGreaterThan(-1);
    const at = block.indexOf("clearLastView();");
    expect(at).toBeGreaterThan(req);
    for (const s of ["clearPaidFlag();", "clearPendingRole();", "clearJustSignedUp();"]) {
      expect(block.indexOf(s), s).toBeGreaterThan(req);
    }
    expect(at).toBeLessThan(block.indexOf("return res;"));
  });
});
