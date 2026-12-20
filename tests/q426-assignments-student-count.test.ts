/**
 * Q426 (a Q162 low): My Route Assignments shows "Students: N" only when the
 * company students list loaded. A plain driver can't load it (the query is off
 * for them and the server answers 403), so the line is left out, never a false "0".
 * Source pins only (no DB).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const DRIVER = readFileSync(resolve(__dirname, "..", "client/src/pages/driver-dashboard.tsx"), "utf8");

function between(text: string, start: string, end: string): string {
  const i = text.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = text.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return text.slice(i, j);
}

const list = () => between(DRIVER, "usualRoutes.map((route: any) => {", "</CardContent>");

describe("Q426 My Route Assignments student count", () => {
  it("the Students line is wrapped in the loaded condition (red if it shows unconditionally)", () => {
    const l = list();
    const guard = l.indexOf("{Array.isArray(students) && (");
    const line = l.indexOf("{routeStudents.length} students</p>");
    expect(guard).toBeGreaterThan(0);
    expect(line).toBeGreaterThan(guard);
    // The guard closes right after the Students block, before Route ID.
    const close = l.indexOf(")}", line);
    expect(close).toBeGreaterThan(line);
    expect(close).toBeLessThan(l.indexOf("Route ID</p>"));
    // Only one Students line in the list, the guarded one.
    expect(l.split("{routeStudents.length} students</p>").length - 1).toBe(1);
  });

  it("no fallback text: no 0 and no error text when the list didn't load", () => {
    const l = list();
    const block = between(l, "{Array.isArray(students) && (", "Route ID</p>");
    expect(block).not.toMatch(/: 0\b|"0"|error|Error|couldn't/);
  });

  it("the students query is unchanged (plain drivers still don't load it)", () => {
    expect(DRIVER).toContain("enabled: !!user && user.role !== 'driver',");
  });

  it("the Q415 usual-routes filter is unchanged", () => {
    expect(DRIVER).toContain("const usualRoutes = assignedRoutes.filter((route: any) => route.driverId === (user as any)?.id);");
  });
});
