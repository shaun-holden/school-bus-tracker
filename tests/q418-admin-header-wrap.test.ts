/**
 * Q418: on a phone the admin card headers wrap, so every header button fits and
 * can be tapped (Driver Management's "+ Add" was cut off past the right edge).
 * Source pins only (no DB): each header row that holds a button has `flex-wrap`,
 * and the four stat cards keep their header line unchanged.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ADMIN = readFileSync(
  resolve(__dirname, "..", "client/src/pages/admin-dashboard.tsx"),
  "utf8",
);

function at(anchor: string): number {
  const i = ADMIN.indexOf(anchor);
  expect(i, `missing: ${anchor}`).toBeGreaterThanOrEqual(0);
  expect(ADMIN.lastIndexOf(anchor), `not unique: ${anchor}`).toBe(i);
  return i;
}

function classAround(j: number): string {
  const start = ADMIN.lastIndexOf('className="', j) + 'className="'.length;
  const end = ADMIN.indexOf('"', start);
  return ADMIN.slice(start, end);
}

/** The className of the `justify-between` header row just before the anchor. */
function headerRow(anchor: string): string {
  const i = at(anchor);
  const j = ADMIN.lastIndexOf("justify-between", i);
  expect(i - j, `no header row near: ${anchor}`).toBeLessThan(400);
  return classAround(j);
}

/** The className of the first `<div className="flex …">` after the anchor. */
function groupAfter(anchor: string): string {
  const i = at(anchor);
  const j = ADMIN.indexOf('<div className="flex', i);
  expect(j - i, `no button group near: ${anchor}`).toBeLessThan(400);
  return classAround(j + '<div className="'.length);
}

const wraps = (cls: string) => expect(cls.split(/\s+/)).toContain("flex-wrap");

describe("Q418 Driver Management header wraps on phones", () => {
  it("the header row wraps", () => {
    const row = headerRow("<CardTitle>Driver Management</CardTitle>");
    wraps(row);
    expect(row.split(/\s+/)).toContain("justify-between");
    expect(row).toMatch(/\bgap-[23]\b/);
  });

  it("the button group (Invite Employee, + Add) wraps", () => {
    const group = groupAfter("<CardTitle>Driver Management</CardTitle>");
    wraps(group);
    const i = at("<CardTitle>Driver Management</CardTitle>");
    const btn = ADMIN.indexOf('data-testid="button-invite-employee"', i);
    expect(btn - i).toBeLessThan(800);
  });
});

describe("Q418 other admin headers with buttons wrap", () => {
  it("Driver Tasks (button-create-task)", () => {
    wraps(headerRow("<CardDescription>View and assign tasks to drivers</CardDescription>"));
  });

  it("Notifications Center (view toggle)", () => {
    wraps(headerRow('<h2 className="text-2xl font-bold">Notifications Center</h2>'));
  });

  it("Fleet Inventory", () => {
    wraps(headerRow("<CardTitle>Fleet Inventory</CardTitle>"));
  });

  it("Real-Time Bus Tracking (Refresh)", () => {
    wraps(headerRow("Real-Time Bus Tracking"));
    const legendRow = ADMIN.indexOf("<BusTrackingLegend />", at("Real-Time Bus Tracking"));
    wraps(classAround(ADMIN.lastIndexOf('<div className="', legendRow) + '<div className="'.length));
    wraps(groupAfter("<BusTrackingLegend />"));
  });

  it("Route Management", () => {
    wraps(headerRow("<CardTitle>Route Management</CardTitle>"));
  });

  it("School Management", () => {
    wraps(headerRow("<span>School Management</span>"));
  });

  it("Student Management (button-add-student)", () => {
    wraps(headerRow("<span>Student Management</span>"));
  });
});

describe("Q418 stat cards unchanged", () => {
  it("the 4 stat-card CardHeader lines keep their classes", () => {
    const line =
      '<CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">';
    expect(ADMIN.split(line).length - 1).toBe(4);
  });
});
