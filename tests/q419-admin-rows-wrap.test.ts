/**
 * Q419: the follow-up to Q418. On a phone these admin rows wrap so every button
 * and badge shows in full: the "Administrator Dashboard" banner, and the
 * "Schools Active on This Route", "Route Duration" and "Stop #n" rows in the
 * route dialogs. Source pins only (no DB).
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
  return ADMIN.slice(start, ADMIN.indexOf('"', start));
}

/** The className of the `justify-between` row just before the anchor. */
function rowBefore(anchor: string): string[] {
  const i = at(anchor);
  const j = ADMIN.lastIndexOf("justify-between", i);
  expect(i - j, `no row near: ${anchor}`).toBeLessThan(400);
  return classAround(j).split(/\s+/);
}

describe("Q419 admin rows wrap on phones", () => {
  it("the Administrator Dashboard banner row and its button/badge group wrap", () => {
    const row = rowBefore('<h1 className="text-2xl font-bold">Administrator Dashboard</h1>');
    expect(row).toContain("flex-wrap");
    expect(row).toContain("gap-2");
    const i = at('<h1 className="text-2xl font-bold">Administrator Dashboard</h1>');
    const view = at('data-testid="button-driver-view"');
    const group = ADMIN.lastIndexOf('<div className="flex', view);
    expect(group).toBeGreaterThan(i);
    const cls = classAround(group + '<div className="'.length).split(/\s+/);
    expect(cls).toContain("flex-wrap");
    expect(cls).not.toContain("space-x-4");
  });

  it("Schools Active on This Route row wraps", () => {
    const row = rowBefore('<h4 className="text-lg font-medium">Schools Active on This Route</h4>');
    expect(row).toContain("flex-wrap");
    expect(row).toContain("gap-2");
  });

  it("Route Duration row wraps", () => {
    const row = rowBefore('<h4 className="text-sm font-medium text-gray-700">Route Duration</h4>');
    expect(row).toContain("flex-wrap");
    expect(row).toContain("gap-2");
  });

  it("Stop #n row wraps", () => {
    const row = rowBefore('<h5 className="font-medium">Stop #{index + 1}</h5>');
    expect(row).toContain("flex-wrap");
    expect(row).toContain("gap-2");
    expect(row).toContain("mb-3");
  });
});
