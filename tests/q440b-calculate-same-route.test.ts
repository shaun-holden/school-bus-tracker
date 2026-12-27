/**
 * Q440b (SHELL's Q440 review): a Calculate result, and a save's result, only
 * land on the route they were for. editingRouteIdRef tracks the route the edit
 * dialog is open for; a late result for another route is dropped.
 * Source pins only (no DB), like q440.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ADMIN = readFileSync(resolve(__dirname, "..", "client/src/pages/admin-dashboard.tsx"), "utf8");

function between(text: string, start: string, end: string): string {
  const i = text.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = text.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return text.slice(i, j);
}

const noComments = (t: string) => t.split("\n").map((l) => l.replace(/\/\/.*$/, "")).join("\n");
const calcFn = () => noComments(between(ADMIN, "const calculateRouteDurationFromStops = async (routeId: string) => {", "\n  };"));
const onSuccess = () => noComments(between(ADMIN, "const editRouteMutation = useMutation({", "onError:").split("onSuccess:")[1]);

describe("Q440b the open route is tracked", () => {
  it("the ref exists and handleEditRoute sets it to route.id (red if editingRouteIdRef.current = route.id is removed)", () => {
    expect(ADMIN).toContain("const editingRouteIdRef = useRef<string | null>(null);");
    const open = between(ADMIN, "const handleEditRoute = (route: any) => {", "\n  };");
    expect(open).toContain("editingRouteIdRef.current = route.id;");
  });

  it("closing the dialog sets it to null (red if the close effect stops clearing it)", () => {
    expect(ADMIN).toMatch(/useEffect\(\(\) => \{\s*if \(!isEditRouteDialogOpen\) editingRouteIdRef\.current = null;\s*\}, \[isEditRouteDialogOpen\]\);/);
  });
});

describe("Q440b Calculate applies only to its own route", () => {
  it("returns when editingRouteIdRef.current !== routeId, before setEditDuration and before the Couldn't calculate toast (red if the return is removed)", () => {
    const fn = calcFn();
    const check = fn.indexOf("if (editingRouteIdRef.current !== routeId) return;");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeGreaterThan(fn.indexOf("const duration = await calculateRouteFromStops(routeData);"));
    expect(check).toBeLessThan(fn.indexOf("Couldn't calculate"));
    expect(check).toBeLessThan(fn.indexOf("setEditDuration(duration);"));
  });

  it("the finally still clears isCalculatingDuration", () => {
    expect(calcFn()).toMatch(/\} finally \{\s*if \(calcRunRef\.current === run\) setIsCalculatingDuration\(false\);/);
  });
});

describe("Q440b a save's result applies only to its own route", () => {
  it("onSuccess checks editingRouteIdRef.current === variables.id before setEditingRoute, setEditDuration and editRouteForm.reset (red if the check is removed)", () => {
    const s = onSuccess();
    const same = s.indexOf("const sameRoute = editingRouteIdRef.current === variables.id;");
    expect(same).toBeGreaterThan(0);
    const durationBlock = s.indexOf("if (sameRoute && sent !== null) {");
    const resetBlock = s.indexOf("if (sameRoute) {");
    expect(durationBlock).toBeGreaterThan(same);
    expect(resetBlock).toBeGreaterThan(same);
    expect(s.indexOf("setEditingRoute(")).toBeGreaterThan(durationBlock);
    expect(s.indexOf("setEditDuration(")).toBeGreaterThan(durationBlock);
    expect(s.indexOf("editRouteForm.reset(")).toBeGreaterThan(resetBlock);
    expect(s).toContain("setEditingRoute((r: any) => (r && r.id === variables.id ? { ...r, estimatedDuration: sent } : r));");
  });

  it("the invalidation and the Route saved toast stay outside that check", () => {
    const s = onSuccess();
    const same = s.indexOf("const sameRoute");
    expect(s.indexOf('queryClient.invalidateQueries({ queryKey: ["/api/routes"] });')).toBeLessThan(same);
    // The toast comes after the reset block has closed.
    const reset = s.slice(s.indexOf("if (sameRoute) {"));
    const blockEnd = reset.indexOf("\n      }\n");
    expect(blockEnd).toBeGreaterThan(0);
    expect(reset.indexOf('title: "Route saved"')).toBeGreaterThan(blockEnd);
  });
});

describe("Q440 guard unchanged", () => {
  it("the PATCH body still sends estimatedDuration only under sentDuration !== null", () => {
    const body = noComments(between(ADMIN, "const editRouteMutation = useMutation({", "onSuccess:"));
    expect(body).toContain("...(sentDuration !== null ? { estimatedDuration: sentDuration } : {}),");
  });
});
