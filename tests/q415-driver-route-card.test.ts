/**
 * Q415: the driver's own routes include the shift route while on duty (a
 * covering driver), the shift route's row comes from the routes list (there is
 * no GET /api/routes/<id>), the Assignments tab lists the usual routes only,
 * and off duty the Quick Stats student card shows a dash (D2). The pure
 * helpers are tested directly; the screens are source pins.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { driverRouteLabel, myRoutes } from "../client/src/lib/driverRouteLabel";

const DRIVER = readFileSync(resolve(__dirname, "..", "client/src/pages/driver-dashboard.tsx"), "utf8");

function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

const MINE1 = { id: "r1", name: "M1", driverId: "d1" };
const MINE2 = { id: "r2", name: "M2", driverId: "d1" };
const COVER = { id: "r3", name: "C1", driverId: "d9" };
const OTHER = { id: "r4", name: "O1", driverId: "d9" };
const ALL = [MINE1, COVER, MINE2, OTHER];
const ids = (rs: readonly { id: string }[]) => rs.map((r) => r.id);

describe("Q415 myRoutes", () => {
  it("off duty: the usual routes only, even with a stale shift route id", () => {
    expect(ids(myRoutes(ALL, "d1", false, "r3"))).toEqual(["r1", "r2"]);
    expect(ids(myRoutes(ALL, "d1", false, null))).toEqual(["r1", "r2"]);
  });

  it("on duty covering another driver's route: the usual routes plus the shift route, in list order (red if the shift route is ignored)", () => {
    expect(ids(myRoutes(ALL, "d1", true, "r3"))).toEqual(["r1", "r3", "r2"]);
  });

  it("on duty on one of the usual routes: each route once, no duplicate", () => {
    expect(ids(myRoutes(ALL, "d1", true, "r2"))).toEqual(["r1", "r2"]);
  });

  it("no list, or no user id, gives only what can be matched", () => {
    expect(myRoutes(null, "d1", true, "r3")).toEqual([]);
    expect(myRoutes(undefined, "d1", false, null)).toEqual([]);
    expect(ids(myRoutes(ALL, undefined, false, null))).toEqual([]);
    expect(ids(myRoutes(ALL, undefined, true, "r3"))).toEqual(["r3"]);
  });
});

describe("Q415 driverRouteLabel hasRoute", () => {
  it("hasRoute is true for a shift route or a usual route, false for none", () => {
    expect(driverRouteLabel({ id: "d1", isOnDuty: true, assignedRouteId: "r3" }, ALL).hasRoute).toBe(true);
    expect(driverRouteLabel({ id: "d1", isOnDuty: false }, ALL).hasRoute).toBe(true);
    expect(driverRouteLabel({ id: "d5", isOnDuty: false }, ALL)).toEqual({ text: "No route", hasRoute: false });
  });
});

describe("Q415 driver dashboard pins", () => {
  it("assignedRoutes comes from myRoutes (red if it goes back to the usual-only filter)", () => {
    expect(DRIVER).toContain('import { myRoutes, shiftRouteFirst } from "@/lib/driverRouteLabel";');
    expect(DRIVER).toContain("const assignedRoutes = myRoutes(Array.isArray(routes) ? (routes as any[]) : [], (user as any)?.id, isOnDuty, assignedRouteId);");
  });

  it("assignedRoute is read from the routes list, never a per-id /api/routes query (red if the dead query comes back)", () => {
    expect(DRIVER).toContain("routes.find((r: any) => r.id === (user as any)?.assignedRouteId)");
    expect(DRIVER).not.toContain("data: assignedRoute }");
    // A query key ending right after the id (["/api/routes", <id>]) would GET
    // /api/routes/<id>, which doesn't exist. Sub-paths such as completed-stops stay.
    expect(DRIVER).not.toMatch(/\["\/api\/routes",\s*[^\]"]+\]/);
  });

  it("the My Route Assignments tab lists the usual routes only (red if it lists the covering route)", () => {
    expect(DRIVER).toContain("const usualRoutes = assignedRoutes.filter((route: any) => route.driverId === (user as any)?.id);");
    // The tab's title line (the code comment above usualRoutes names the tab too).
    const tab = between(DRIVER, "My Route Assignments\n                  </CardTitle>", "</Card>");
    expect(tab).toContain("usualRoutes.map((route: any) => {");
    expect(tab).not.toContain("assignedRoutes.map(");
  });

  it("D2: off duty the first Quick Stats card shows a dash and the hint, inside the same card (red if it shows 0 again)", () => {
    const card = between(DRIVER, "{/* Quick Stats */}", "</Card>");
    expect(card).toContain('{isOnDuty ? (Array.isArray(routeStudents) ? routeStudents.length : 0) : "—"}');
    expect(card).toContain('data-testid="text-route-students-off-duty">Go on duty to see your students</p>');
    expect(card).toContain("{!isOnDuty && ");
    expect(card).toContain("Route Students");
  });
});
