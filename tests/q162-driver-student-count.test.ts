/**
 * Q162: the driver's top Quick Stats student card counts the students on the
 * shift route (the same list as the Students tab), never the company list a
 * plain driver can't load. Source pins.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const DRIVER = readFileSync(resolve(__dirname, "..", "client/src/pages/driver-dashboard.tsx"), "utf8");

function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

// The first card of the Quick Stats row.
const card = () => between(DRIVER, "{/* Quick Stats */}", "</Card>");

describe("Q162 driver top student count", () => {
  it("the Quick Stats student card reads routeStudents (red if it reads the company list)", () => {
    expect(card()).toContain('{isOnDuty ? (Array.isArray(routeStudents) ? routeStudents.length : 0) : "—"}');
    expect(card()).toContain('{!isOnDuty && <p className="text-xs text-gray-500" data-testid="text-route-students-off-duty">Go on duty to see your students</p>}');
    expect(card()).not.toMatch(/\bstudents\.length/);
  });

  it("the card's label is \"Route Students\" (red if the old label comes back)", () => {
    expect(card()).toContain('<p className="text-gray-600">Route Students</p>');
    expect(card()).not.toContain("Total Students");
  });

  it("the company students query stays for the Assignments list", () => {
    expect(DRIVER).toContain('queryKey: ["/api/students"]');
    expect(DRIVER).toContain("students.filter((s: any) => s.routeId === route.id)");
  });
});
