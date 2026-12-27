/**
 * Q465 (lows from Q440b's review): in the edit-route dialog's
 * calculateRouteDurationFromStops, an older run that ends late can't stop a
 * newer run's spinner, closing the dialog ends the spinner, and the
 * "needs at least 2 stops" / "Failed to calculate" messages show only while the
 * dialog is still open for that route. Source pins only, like q440b.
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
const SAME_ROUTE = "if (editingRouteIdRef.current === routeId) {";

describe("Q465 only the newest Calculate run stops the spinner", () => {
  it("each run takes the next number before it turns the spinner on", () => {
    expect(ADMIN).toContain("const calcRunRef = useRef(0);");
    const fn = calcFn();
    const run = fn.indexOf("const run = ++calcRunRef.current;");
    expect(run).toBeGreaterThan(0);
    expect(run).toBeLessThan(fn.indexOf("setIsCalculatingDuration(true);"));
  });

  it("the finally clears the spinner only for the newest run (red if it always clears it)", () => {
    const fin = calcFn().split("} finally {")[1];
    expect(fin).toMatch(/^\s*if \(calcRunRef\.current === run\) setIsCalculatingDuration\(false\);\s*\}\s*$/);
  });

  it("closing the dialog ends the spinner and retires any run (red if the close effect stops doing it)", () => {
    expect(ADMIN).toMatch(
      /useEffect\(\(\) => \{\s*if \(!isEditRouteDialogOpen\) \{\s*calcRunRef\.current \+= 1;\s*setIsCalculatingDuration\(false\);\s*\}\s*\}, \[isEditRouteDialogOpen\]\);/,
    );
  });
});

describe("Q465 no late messages about a route the office has closed", () => {
  it('the "needs at least 2 stops/schools" message comes after the same-route check', () => {
    const fn = calcFn();
    const block = between(fn, "if (routeData.length < 2) {", "return;");
    const check = block.indexOf(SAME_ROUTE);
    expect(check).toBeGreaterThan(0);
    expect(block.indexOf("Route needs at least 2 stops/schools")).toBeGreaterThan(check);
    expect(block.indexOf("toast(")).toBeGreaterThan(check);
  });

  it('the "Failed to calculate" message comes after the same-route check (red if it shows without it)', () => {
    const fn = calcFn();
    const caught = between(fn, "} catch (error) {", "} finally {");
    const check = caught.indexOf(SAME_ROUTE);
    expect(check).toBeGreaterThan(0);
    expect(caught.indexOf("toast(")).toBeGreaterThan(check);
    expect(caught.indexOf("Failed to calculate route duration")).toBeGreaterThan(check);
  });
});

describe("Q465 comments name the Update Route button", () => {
  it('the two Calculate comments say "Update Route", not "Save"', () => {
    expect(ADMIN).toContain("// Q440: the edit-route dialog's calculated duration, not saved until Update Route");
    expect(ADMIN).toContain("// duration; Update Route stores it (closing without saving keeps the old value).");
    expect(ADMIN).not.toContain("not saved until Save");
    expect(ADMIN).not.toContain("duration; Save stores it");
  });
});
