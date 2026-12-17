import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { shouldOfferPush, shouldOfferWebPush, pushRoutes, PUSH_TYPES } from "../client/src/lib/pushRoutes";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const DRIVER = read("client/src/pages/driver-dashboard.tsx");
const CARD = read("client/src/components/shared/PushPermissionCard.tsx");

function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `start not found: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `end not found: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

describe("Q391a: a Driver + Admin is offered alerts", () => {
  it("isPushRole accepts driver_admin: shouldOfferPush (native) and shouldOfferWebPush are true", () => {
    expect(shouldOfferPush({ role: "driver_admin" }, true)).toBe(true);
    expect(shouldOfferWebPush({ role: "driver_admin" })).toBe(true);
  });

  it("native-only check still holds for driver_admin: web → shouldOfferPush false", () => {
    expect(shouldOfferPush({ role: "driver_admin" }, false)).toBe(false);
  });

  it("the impersonation check still refuses an impersonating master (even with role driver_admin)", () => {
    expect(shouldOfferPush({ role: "driver_admin", _masterAdminImpersonating: true }, true)).toBe(false);
    expect(shouldOfferWebPush({ role: "driver_admin", _masterAdminImpersonating: true })).toBe(false);
    expect(shouldOfferPush({ role: "driver", _masterAdminImpersonating: true }, true)).toBe(false);
  });

  it("the role allow-list still refuses admin and master_admin", () => {
    for (const role of ["admin", "master_admin"]) {
      expect(shouldOfferPush({ role }, true)).toBe(false);
      expect(shouldOfferWebPush({ role })).toBe(false);
    }
  });

  it("only the offer rule changed: pushRoutes still returns null for driver_admin", () => {
    for (const type of PUSH_TYPES) expect(pushRoutes(type, "driver_admin")).toBeNull();
  });
});

describe("Q391b: the driver's alert card on the main tab", () => {
  // Q393c: the card moved from the overview (and the Messages tab) to just
  // above the tab contents, so it shows on every tab, Run included, once.
  it("the card renders above the tab contents (card placement on every tab, Run included)", () => {
    const above = between(DRIVER, "</TabsList>", "<TabsContent value=");
    expect(above).toContain('<PushPermissionCard role="driver" />');
  });

  it("the card renders exactly once in the dashboard", () => {
    expect(DRIVER.split('<PushPermissionCard role="driver" />').length - 1).toBe(1);
  });

  it("native denied state shows the phone Settings line; the web denied text is unchanged", () => {
    expect(CARD).toContain(`"Alerts are off for this app. Turn them on in your phone's Settings."`);
    expect(CARD).toContain(`"Notifications are blocked for this site. Allow them in your browser's site settings."`);
    expect(CARD).not.toContain("Settings > School Bus Tracker");
  });
});

describe("Q392: the driving-safety popup", () => {
  const TOGGLE = between(DRIVER, "const toggleDutyStatus = () => {", "\n  };");
  const DIALOG = between(DRIVER, "<AlertDialog open={showSafetyDialog}", "</AlertDialog>");

  it("the popup has the exact title, text and a single OK button", () => {
    expect(DIALOG).toContain("<AlertDialogTitle>Drive safely</AlertDialogTitle>");
    expect(DIALOG).toContain("For safety, do not use the app while driving. Only use it when parked safely.");
    expect(DIALOG).not.toContain("AlertDialogCancel");
    expect(DIALOG.match(/<AlertDialogAction/g)?.length).toBe(1);
    expect(DIALOG).toMatch(/>\s*OK\s*<\/AlertDialogAction>/);
  });

  it("going on duty opens the popup, not check-in directly (off-duty branch shows the popup)", () => {
    const onBranch = between(TOGGLE, "if (!isOnDuty) {", "} else {");
    expect(onBranch).toContain("setShowSafetyDialog(true);");
    expect(onBranch).not.toContain("setShowCheckInDialog(true)");
  });

  it("the check-in dialog opens only through the popup's OK", () => {
    const opens = DRIVER.match(/setShowCheckInDialog\(true\)/g) ?? [];
    expect(opens.length).toBe(1);
    const ok = between(DIALOG, "<AlertDialogAction", "</AlertDialogAction>");
    expect(ok).toContain("setShowCheckInDialog(true);");
    expect(ok).toContain("setShowSafetyDialog(false);");
  });

  it("closing the popup another way does nothing but close it (onOpenChange is the plain setter)", () => {
    expect(DRIVER).toContain("<AlertDialog open={showSafetyDialog} onOpenChange={setShowSafetyDialog}>");
  });

  it("End Shift (going off duty) has no popup", () => {
    const offBranch = between(TOGGLE, "} else {", "\n    }");
    expect(offBranch).toContain("toggleDutyMutation.mutate(false);");
    expect(offBranch).not.toContain("setShowSafetyDialog");
    expect(DRIVER.match(/setShowSafetyDialog\(true\)/g)?.length).toBe(1);
  });
});
