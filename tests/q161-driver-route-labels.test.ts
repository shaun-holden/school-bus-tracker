/**
 * Q161: the driver's route labels follow the shift route on duty and list all
 * the usual routes off duty (a driver may hold more than one, Q91). The pure
 * helper is tested directly; the two screens are source pins.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { driverRouteLabel, shiftRouteFirst } from "../client/src/lib/driverRouteLabel";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const ADMIN = read("client/src/pages/admin-dashboard.tsx");
const DRIVER = read("client/src/pages/driver-dashboard.tsx");

function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

const A1 = { id: "r1", name: "A1", driverId: "d2" };
const A2 = { id: "r2", name: "A2", driverId: "d2" };
const B1 = { id: "r3", name: "B1", driverId: "d9" };

describe("Q161 driverRouteLabel", () => {
  it("on duty with a shift route shows that route, even when another usual route comes first", () => {
    expect(driverRouteLabel({ id: "d2", isOnDuty: true, assignedRouteId: "r2" }, [A1, A2, B1])).toEqual({ text: "On A2", hasRoute: true });
  });

  it("on duty on a route that no longer names the driver still shows the shift route", () => {
    const taken = { ...A2, driverId: "d9" };
    expect(driverRouteLabel({ id: "d2", isOnDuty: true, assignedRouteId: "r2" }, [A1, taken])).toEqual({ text: "On A2", hasRoute: true });
  });

  it("off duty lists every usual route in list order", () => {
    expect(driverRouteLabel({ id: "d2", isOnDuty: false, assignedRouteId: null }, [A1, B1, A2])).toEqual({ text: "A1, A2", hasRoute: true });
  });

  it("a shift id while off duty is ignored", () => {
    expect(driverRouteLabel({ id: "d2", isOnDuty: false, assignedRouteId: "r2" }, [A1, A2])).toEqual({ text: "A1, A2", hasRoute: true });
  });

  it("no route at all gives \"No route\" (also for a missing list)", () => {
    expect(driverRouteLabel({ id: "d2", isOnDuty: false }, [B1])).toEqual({ text: "No route", hasRoute: false });
    expect(driverRouteLabel({ id: "d2", isOnDuty: true, assignedRouteId: "r2" }, null)).toEqual({ text: "No route", hasRoute: false });
  });

  it("on duty but the shift route isn't in the list falls back to the usual routes", () => {
    expect(driverRouteLabel({ id: "d2", isOnDuty: true, assignedRouteId: "gone" }, [A1, A2])).toEqual({ text: "A1, A2", hasRoute: true });
  });
});

describe("Q161 shiftRouteFirst", () => {
  it("puts the shift route first and keeps the others in order", () => {
    expect(shiftRouteFirst([A1, B1, A2], "r2").map((r) => r.name)).toEqual(["A2", "A1", "B1"]);
  });

  it("no shift route, or one not in the list, keeps the order", () => {
    expect(shiftRouteFirst([A1, A2], null).map((r) => r.name)).toEqual(["A1", "A2"]);
    expect(shiftRouteFirst([A1, A2], "gone").map((r) => r.name)).toEqual(["A1", "A2"]);
  });
});

describe("Q161 admin Drivers row", () => {
  it("the Route cell uses the helper, never the first matching route (red if it goes back to find)", () => {
    expect(ADMIN).toContain('import { driverRouteLabel } from "@/lib/driverRouteLabel";');
    const row = between(ADMIN, "activeDrivers.map((driver: any) => {", "</TableRow>");
    expect(row).toContain("const routeLabel = driverRouteLabel(driver, Array.isArray(routes) ? routes : []);");
    expect(row).not.toContain("routes.find((r: any) => r.driverId === driver.id)");
    const cell = between(row, "data-testid={`text-driver-route-${driver.id}`}", "</TableCell>");
    expect(cell).toContain("<span>{routeLabel.text}</span>");
    expect(cell).toContain("No route");
  });
});

describe("Q161 driver Overview card", () => {
  const card = () => between(DRIVER, "{/* Q161: My routes.", "</Card>");

  it("is titled \"My routes\"", () => {
    expect(card()).toContain("My routes\n");
    expect(DRIVER).not.toContain("Current Route Status");
  });

  it("on duty lists the shift route first", () => {
    expect(card()).toContain("shiftRouteFirst(assignedRoutes, isOnDuty ? assignedRouteId : null).map(");
  });

  it("the Today badge shows only on the shift route while on duty (red if it shows on every route)", () => {
    const badge = between(card(), "{isOnDuty && route.id === assignedRouteId && (", ")}");
    expect(badge).toContain(">Today</Badge>");
    expect(card().match(/>Today<\/Badge>/g)?.length).toBe(1);
  });
});
