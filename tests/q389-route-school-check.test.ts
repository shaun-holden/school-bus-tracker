// Q389: warn the office when a route has students whose school isn't on that
// route (T1: a warning, never a block). Unit tests of the pure helper in
// client/src/lib/routeSchoolCheck.ts plus source pins on the admin dashboard.
// No server, no database, no DOM. Each title names the rule whose deletion turns it red.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { offRouteSchools, routeSchoolIdsOf, studentsOffRoute } from "../client/src/lib/routeSchoolCheck";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const ADMIN = read("client/src/pages/admin-dashboard.tsx");
const LIB = read("client/src/lib/routeSchoolCheck.ts");

function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing after ${start}: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

const ON = ["school-on"];

describe("Q389 studentsOffRoute", () => {
  it("counts an active student on the route whose school isn't on it", () => {
    const students = [
      { id: "a", routeId: "r1", schoolId: "school-off", isActive: true },
      { id: "b", routeId: "r1", schoolId: "school-on", isActive: true },
      // isActive missing counts as active.
      { id: "c", routeId: "r1", schoolId: "school-off" },
    ];
    expect(studentsOffRoute(students, "r1", ON).map((s) => s.id)).toEqual(["a", "c"]);
  });

  it("skips an inactive student (red if inactive students are counted)", () => {
    expect(studentsOffRoute([{ id: "a", routeId: "r1", schoolId: "school-off", isActive: false }], "r1", ON)).toEqual([]);
  });

  it("skips a student with no school set", () => {
    const students = [
      { id: "a", routeId: "r1", schoolId: null },
      { id: "b", routeId: "r1", schoolId: "" },
      { id: "c", routeId: "r1" },
    ];
    expect(studentsOffRoute(students, "r1", ON)).toEqual([]);
  });

  it("skips another route's student (red if the route id is ignored)", () => {
    const students = [
      { id: "a", routeId: "r2", schoolId: "school-off" },
      { id: "b", routeId: null, schoolId: "school-off" },
    ];
    expect(studentsOffRoute(students, "r1", ON)).toEqual([]);
  });

  it("while either list is loading (or failed), none: never a false warning", () => {
    const students = [{ id: "a", routeId: "r1", schoolId: "school-off" }];
    expect(studentsOffRoute(students, "r1", null)).toEqual([]);
    expect(studentsOffRoute(students, "r1", undefined)).toEqual([]);
    expect(studentsOffRoute(undefined, "r1", ON)).toEqual([]);
    expect(studentsOffRoute(null, "r1", ON)).toEqual([]);
    // A loaded but empty schools list is a real answer: every school is off the route.
    expect(studentsOffRoute(students, "r1", []).map((s) => s.id)).toEqual(["a"]);
  });

  it("routeSchoolIdsOf reads the schools reply's ids, null while it isn't a list", () => {
    expect(routeSchoolIdsOf([{ id: "s1", name: "x" }, { id: "s2" }, {}])).toEqual(["s1", "s2"]);
    expect(routeSchoolIdsOf(undefined)).toBeNull();
    expect(routeSchoolIdsOf(null)).toBeNull();
  });

  it("offRouteSchools gives school names and counts, largest first, with a fallback name", () => {
    const off = [
      { id: "a", schoolId: "s1" },
      { id: "b", schoolId: "s2" },
      { id: "c", schoolId: "s2" },
      { id: "d", schoolId: "s9" },
    ];
    expect(offRouteSchools(off, [{ id: "s1", name: "North" }, { id: "s2", name: "South" }])).toEqual([
      { schoolId: "s2", name: "South", count: 2 },
      { schoolId: "s1", name: "North", count: 1 },
      { schoolId: "s9", name: "Unknown school", count: 1 },
    ]);
  });

  it("the helper file is pure (no imports)", () => {
    expect(LIB).not.toMatch(/^\s*import\s/m);
    expect(LIB).not.toMatch(/require\(/);
  });
});

describe("Q389 admin dashboard", () => {
  it("the routes list cell uses studentsOffRoute with the cached students list (no new request)", () => {
    const cell = between(ADMIN, "function RouteStopCount(", "\n}\n");
    expect(cell).toContain("studentsOffRoute(students as CheckStudent[] | undefined, routeId, routeSchoolIdsOf(schools))");
    expect(cell).toContain("school not on this route");
    expect(cell).not.toContain('"/api/students"');
    expect(ADMIN).toContain("<RouteStopCount routeId={route.id} students={students} />");
  });

  it("Edit Route shows the amber box under Schools Active on This Route (red if the box is removed)", () => {
    expect(ADMIN).toContain("studentsOffRoute(students as CheckStudent[] | undefined, editingRoute.id, routeSchoolIdsOf(routeSchools))");
    const section = between(ADMIN, "Schools Active on This Route</h4>", "{routeSchools && Array.isArray(routeSchools)");
    const box = between(section, "{editRouteOffCount > 0 && (", "</div>");
    expect(box).toContain("to a school that isn't on it:");
    expect(box).toContain("editRouteOffSchools.map((s) => `${s.name} (${s.count})`).join(\", \")");
    expect(box).toContain("Add the school to the route, or change the students' route.");
  });

  it("the box names schools only, never students, and has no button", () => {
    const section = between(ADMIN, "Schools Active on This Route</h4>", "{routeSchools && Array.isArray(routeSchools)");
    const box = between(section, "{editRouteOffCount > 0 && (", "</div>");
    expect(box).not.toMatch(/firstName|lastName|\.label\b/);
    expect(box).not.toContain("<Button");
  });
});
