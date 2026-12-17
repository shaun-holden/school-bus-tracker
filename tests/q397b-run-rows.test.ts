// Q397b: morning and afternoon records, client half. Unit only (no DB, no DOM,
// no server import): the pure run helpers in client/src/lib/runStops.ts, plus
// source checks on RunView, StopScreen, the driver and admin dashboards and the
// parent cards. Each title names the rule whose deletion turns it red.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { amAbsent, currentRunOf, forRun, rowRun, runCounts, visitForSchool } from "../client/src/lib/runStops";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const DRIVER = read("client/src/pages/driver-dashboard.tsx");
const ADMIN = read("client/src/pages/admin-dashboard.tsx");
const RUN = read("client/src/components/driver/RunView.tsx");
const STOP = read("client/src/components/driver/StopScreen.tsx");
const STATUS_CARD = read("client/src/components/parent/StudentStatusCard.tsx");
const LIVE_CARD = read("client/src/components/parent/LiveTrackingCard.tsx");

function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing after ${start}: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

describe("Q397b run helpers", () => {
  it("rowRun: a null or missing run reads as AM (red without the null → am default)", () => {
    expect(rowRun({ run: null })).toBe("am");
    expect(rowRun({})).toBe("am");
    expect(rowRun(null)).toBe("am");
    expect(rowRun({ run: "am" })).toBe("am");
    expect(rowRun({ run: "pm" })).toBe("pm");
  });

  it("forRun keeps only the run's rows, null rows in AM (red if it stops filtering)", () => {
    const rows = [
      { id: "a", run: "am" as const },
      { id: "n", run: null },
      { id: "u" },
      { id: "p", run: "pm" as const },
    ];
    expect(forRun(rows, "am").map((r) => r.id)).toEqual(["a", "n", "u"]);
    expect(forRun(rows, "pm").map((r) => r.id)).toEqual(["p"]);
    expect(forRun(null, "am")).toEqual([]);
    expect(forRun(undefined, "pm")).toEqual([]);
  });

  it("visitForSchool picks the PM visit in PM and the morning one in AM (red if it ignores the run)", () => {
    const visits = [
      { id: "am-visit", schoolId: "s1", routeId: "r1", run: "am" as const },
      { id: "pm-visit", schoolId: "s1", routeId: "r1", run: "pm" as const },
    ];
    expect(visitForSchool(visits, "s1", "r1", "pm")?.id).toBe("pm-visit");
    expect(visitForSchool(visits, "s1", "r1", "am")?.id).toBe("am-visit");
    // A legacy visit (no run) is the AM one; it never answers for PM.
    const legacy = [{ id: "old", schoolId: "s1", routeId: "r1", run: null }];
    expect(visitForSchool(legacy, "s1", "r1", "am")?.id).toBe("old");
    expect(visitForSchool(legacy, "s1", "r1", "pm")).toBeUndefined();
    // Still per route.
    expect(visitForSchool(visits, "s1", "r2", "pm")).toBeUndefined();
  });

  it("amAbsent is true only for an AM absent row (red if a PM or present row counts)", () => {
    expect(amAbsent([{ studentId: "c1", status: "absent", run: "am" }], "c1")).toBe(true);
    expect(amAbsent([{ studentId: "c1", status: "absent", run: null }], "c1")).toBe(true);
    expect(amAbsent([{ studentId: "c1", status: "absent", run: "pm" }], "c1")).toBe(false);
    expect(amAbsent([{ studentId: "c1", status: "present", run: "am" }], "c1")).toBe(false);
    expect(amAbsent([{ studentId: "c2", status: "absent", run: "am" }], "c1")).toBe(false);
    expect(amAbsent(null, "c1")).toBe(false);
  });

  it("currentRunOf: the server's currentRun first, then the open trip's run, then the clock", () => {
    const morning = new Date(2026, 11, 17, 8, 0);
    const afternoon = new Date(2026, 11, 17, 15, 0);
    expect(currentRunOf({ trip: null, currentRun: "pm" }, morning)).toBe("pm");
    expect(currentRunOf({ trip: { run: "am", status: "open" }, currentRun: "am" }, afternoon)).toBe("am");
    // A trip start puts `{ trip }` in the cache with no currentRun: the open trip's run.
    expect(currentRunOf({ trip: { run: "pm", status: "open" } }, morning)).toBe("pm");
    // A closed trip says nothing about now; an older server or no data: the clock.
    expect(currentRunOf({ trip: { run: "pm", status: "closed" } }, morning)).toBe("am");
    expect(currentRunOf(undefined, morning)).toBe("am");
    expect(currentRunOf(null, afternoon)).toBe("pm");
    expect(currentRunOf({ currentRun: "evening" }, new Date(2026, 11, 17, 12, 0))).toBe("pm");
  });

  it("runCounts counts each run apart (red if a child marked AM and PM counts twice in one number)", () => {
    const c = runCounts([
      { status: "present", run: "am" },
      { status: "absent", run: null },
      { status: "present", run: "pm" },
    ]);
    expect(c.am).toEqual({ total: 2, present: 1, absent: 1 });
    expect(c.pm).toEqual({ total: 1, present: 1, absent: 0 });
    expect(runCounts(null).pm).toEqual({ total: 0, present: 0, absent: 0 });
  });
});

describe("Q397b screens use the rows of their run", () => {
  it("RunView filters attendance and visits by its run (red if it uses all rows)", () => {
    expect(RUN).toContain("const attendance = forRun(allAttendance, run);");
    expect(RUN).toContain("const visits = forRun(allVisits, run);");
    // The run in use is the open trip's run.
    expect(RUN).toContain("const run: RunKind = trip?.run ?? chosenRun;");
    // The leave prompt's unmarked count and the child rows read the run's rows.
    const children = between(RUN, "const childrenAt = (target: RunItem) =>", "const [confirmLeave");
    expect(children).toContain("attendance: attendance.find((a) => a.studentId === s.id) ?? null,");
    expect(children).not.toContain("allAttendance.find");
  });

  it("RunView passes the AM-absent hint on the PM run only (red if dropped)", () => {
    const children = between(RUN, "const childrenAt = (target: RunItem) =>", "const [confirmLeave");
    expect(children).toContain('amAbsent: run === "pm" && amAbsent(allAttendance, s.id),');
  });

  it("StopScreen shows \"Absent this morning\" and keeps the buttons enabled (D4; red if the hint is dropped)", () => {
    expect(STOP).toContain("amAbsent?: boolean;");
    const hint = between(STOP, "{child.amAbsent && (", ")}");
    expect(hint).toContain("Absent this morning");
    // The hint never disables a button.
    const disabled = STOP.match(/disabled=\{[^}]*\}/g) ?? [];
    expect(disabled.length).toBeGreaterThan(0);
    for (const d of disabled) expect(d).not.toContain("amAbsent");
  });

  it("the driver Students tab uses the server's currentRun, never the screen's AM/PM choice (red if swapped)", () => {
    expect(DRIVER).toContain("const currentRun = currentRunOf(dashTripData);");
    expect(DRIVER).toContain("const runAttendance = forRun(studentAttendanceData as");
    expect(DRIVER).not.toMatch(/readRunChoice|chosenRun/);
    const students = between(DRIVER, '<TabsContent value="students">', "</TabsContent>");
    expect(students.split("runAttendance.find((att: any) => att.studentId === student.id)").length - 1).toBe(3);
    expect(students).not.toContain("studentAttendanceData.find");
  });

  it("the driver stops list reads this run's visits and completed stops (red if it uses all rows)", () => {
    expect(DRIVER).toContain("const runVisits = forRun(schoolVisits as");
    expect(DRIVER).toContain("const runCompletedStops = forRun(completedStops, currentRun);");
    const routes = between(DRIVER, '<TabsContent value="routes">', '<TabsContent value="assignments">');
    expect(routes).toContain("runVisits.find((visit: any) => visit.schoolId === school.id)");
    expect(routes).toContain("runCompletedStops.some((cs: any) => cs.routeStopId === stop.id)");
    expect(routes).not.toMatch(/schoolVisits\.find|completedStops\.some/);
  });
});

describe("Q397b the admin attendance report", () => {
  const TAB = between(ADMIN, '<TabsContent value="attendance">', '<TabsContent value="reports">');

  it("has a Run column (AM/PM via rowRun)", () => {
    expect(TAB).toContain("<TableHead>Run</TableHead>");
    expect(TAB).toContain("rowRun(record) === 'pm' ? 'PM' : 'AM'");
  });

  it("has a Run filter All / AM / PM that filters the rows (red if the filter line is dropped)", () => {
    expect(ADMIN).toContain("const [attendanceRunFilter, setAttendanceRunFilter] = useState('all');");
    expect(TAB).toContain("<Select value={attendanceRunFilter} onValueChange={setAttendanceRunFilter}>");
    expect(TAB).toContain('<SelectItem value="am">AM</SelectItem>');
    expect(TAB).toContain('<SelectItem value="pm">PM</SelectItem>');
    expect(TAB).toContain("if (attendanceRunFilter !== 'all' && rowRun(record) !== attendanceRunFilter) return false;");
  });

  it("splits the summary cards into AM and PM counts (red if a card counts all rows)", () => {
    expect(ADMIN).toContain("const attendanceCounts = runCounts(");
    for (const k of ["total", "present", "absent"]) {
      expect(TAB).toContain(`AM {attendanceCounts.am.${k}}`);
      expect(TAB).toContain(`PM {attendanceCounts.pm.${k}}`);
    }
    expect(TAB).not.toContain("{attendanceData.length}");
    expect(TAB).not.toContain("attendanceData.filter((record: any) => record.status ===");
  });
});

describe("Q397b parent cards", () => {
  it("both cards type `run` and label the status AM/PM", () => {
    for (const src of [STATUS_CARD, LIVE_CARD]) {
      expect(src).toContain('run?: "am" | "pm" | null;');
      expect(src).toMatch(/rowRun\((studentAttendance|attendance)\) === "pm" \? "PM" : "AM"/);
    }
  });
});
