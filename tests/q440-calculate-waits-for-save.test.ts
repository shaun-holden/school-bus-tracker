/**
 * Q440: in the admin edit-route dialog, "Calculate from Stops" only fills the
 * dialog's duration (editDuration); Save stores it. Closing without saving
 * keeps the route's old duration, and the edit dialog never writes the
 * create-route dialog's calculatedDuration. Source pins only (no DB), like q88-q89.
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
const editMutation = () => noComments(between(ADMIN, "const editRouteMutation = useMutation({", "onError:"));

describe("Q440 Calculate from Stops only fills the dialog", () => {
  it("no PATCH and no route refetch in calculateRouteDurationFromStops (red if the apiRequest PATCH comes back)", () => {
    const fn = calcFn();
    expect(fn).not.toContain("apiRequest(");
    expect(fn).not.toMatch(/['"]PATCH['"]/);
    expect(fn).not.toContain("invalidateQueries");
  });

  it("it never writes the create dialog's calculatedDuration (red if setCalculatedDuration comes back)", () => {
    expect(calcFn()).not.toContain("setCalculatedDuration");
  });

  it("it sets editDuration, and refuses 0 or a non-finite result first (red if the guard is removed)", () => {
    const fn = calcFn();
    const guard = fn.indexOf("if (!Number.isFinite(duration) || duration <= 0) {");
    const set = fn.indexOf("setEditDuration(duration);");
    expect(guard).toBeGreaterThan(0);
    expect(set).toBeGreaterThan(guard);
    const refuse = between(fn, "if (!Number.isFinite(duration) || duration <= 0) {", "}\n");
    expect(refuse).toContain("saved locations");
    expect(refuse).toContain("return;");
    expect(fn).toContain("Tap Update Route to keep it.");
  });
});

describe("Q440 Save stores a calculated duration", () => {
  it("editRouteMutation sends estimatedDuration only under the editDuration !== null guard (red if it is always sent)", () => {
    const fn = editMutation().split("onSuccess:")[0];
    const GUARDED = "...(sentDuration !== null ? { estimatedDuration: sentDuration } : {}),";
    expect(fn).toContain("const sentDuration = editDuration;");
    expect(fn).toContain(GUARDED);
    expect(fn.split(GUARDED).join("")).not.toMatch(/\bestimatedDuration\s*:/);
  });

  it("after a save, the sent duration shows as the route's and editDuration clears (unless recalculated since)", () => {
    const success = editMutation().split("onSuccess:")[1];
    expect(success).toContain("const sent = _saved.sentDuration;");
    expect(success).toContain("setEditingRoute((r: any) => (r && r.id === variables.id ? { ...r, estimatedDuration: sent } : r));");
    expect(success).toContain("setEditDuration((d) => (d === sent ? null : d));");
  });
});

describe("Q440 editDuration resets with the dialog", () => {
  it("handleEditRoute resets editDuration when the dialog opens for a route (red if the reset is removed)", () => {
    const open = between(ADMIN, "const handleEditRoute = (route: any) => {", "\n  };");
    expect(open).toContain("setEditDuration(null);");
  });

  it("closing the dialog (any way) resets it too", () => {
    expect(ADMIN).toMatch(/useEffect\(\(\) => \{\s*if \(!isEditRouteDialogOpen\) setEditDuration\(null\);\s*\}, \[isEditRouteDialogOpen\]\);/);
  });
});

describe("Q440 create dialog and the Route Duration row unchanged", () => {
  it("createRouteMutation still sends calculatedDuration", () => {
    const create = between(ADMIN, "const createRouteMutation = useMutation({", "onSuccess:");
    expect(create).toContain("estimatedDuration: calculatedDuration || null,");
  });

  it("the Route Duration row keeps flex-wrap and gap-2, and shows editDuration ?? the saved value with a not-saved note", () => {
    const i = ADMIN.indexOf('<h4 className="text-sm font-medium text-gray-700">Route Duration</h4>');
    expect(i).toBeGreaterThan(0);
    const rowStart = ADMIN.lastIndexOf('<div className="', ADMIN.lastIndexOf("justify-between", i));
    const rowClass = ADMIN.slice(rowStart, ADMIN.indexOf(">", rowStart));
    expect(rowClass).toContain("flex-wrap");
    expect(rowClass).toContain("gap-2");
    const box = ADMIN.slice(i, ADMIN.indexOf('data-testid="button-calculate-duration"', i));
    expect(box).toContain("editDuration ?? editingRoute.estimatedDuration");
    expect(box).toContain('data-testid="text-duration-not-saved"');
    expect(box).toContain("{editDuration !== null && (");
  });
});
