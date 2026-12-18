/**
 * Q406: going off duty while children are still marked on the bus asks first
 * (warn, never block). The pure count is tested directly; the dashboard wiring
 * is source pins (like q391ab).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { countStillOnBus } from "../client/src/lib/offDutyCheck";

const DRIVER = readFileSync(resolve(__dirname, "..", "client/src/pages/driver-dashboard.tsx"), "utf8");
const LIB = readFileSync(resolve(__dirname, "..", "client/src/lib/offDutyCheck.ts"), "utf8");

function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

describe("Q406 countStillOnBus", () => {
  it("counts boarded children not yet dropped off", () => {
    expect(
      countStillOnBus([
        { studentId: "a", status: "present", droppedOffAt: null },
        { studentId: "b", status: "present", droppedOffAt: null },
      ]),
    ).toBe(2);
  });

  it("a child with a row in both runs counts once", () => {
    expect(
      countStillOnBus([
        { studentId: "a", status: "present", droppedOffAt: null },
        { studentId: "a", status: "present", droppedOffAt: null },
      ]),
    ).toBe(1);
  });

  it("a dropped-off child doesn't count (red if !droppedOffAt is dropped)", () => {
    expect(countStillOnBus([{ studentId: "a", status: "present", droppedOffAt: "2026-12-18T15:00:00.000Z" }])).toBe(0);
  });

  it("an absent or unmarked child doesn't count", () => {
    expect(
      countStillOnBus([
        { studentId: "a", status: "absent", droppedOffAt: null },
        { studentId: "b", status: null, droppedOffAt: null },
      ]),
    ).toBe(0);
  });

  it("a morning child still on the bus counts at the end of the afternoon (both runs)", () => {
    expect(
      countStillOnBus([
        { studentId: "a", status: "present", droppedOffAt: null },
        { studentId: "a", status: "present", droppedOffAt: "2026-12-18T21:00:00.000Z" },
      ]),
    ).toBe(1);
  });

  it("no list gives 0", () => {
    expect(countStillOnBus(undefined)).toBe(0);
    expect(countStillOnBus(null)).toBe(0);
  });

  it("the rule reads status === \"present\" and !droppedOffAt", () => {
    expect(LIB).toContain('row.status === "present" && !row.droppedOffAt');
  });
});

describe("Q406 driver dashboard", () => {
  it("the count reads today's rows of both runs, not the forRun list (red if it counts one run)", () => {
    expect(DRIVER).toContain(
      "const stillOnBus = skipOffDutyWarning ? 0 : countStillOnBus(studentAttendanceData as DriverAttendanceRow[] | undefined);",
    );
    expect(DRIVER).not.toMatch(/countStillOnBus\(runAttendance/);
    // Not between the duty mutation and toggleDutyStatus (q393/q395 read that span).
    const span = between(DRIVER, "const toggleDutyMutation = useMutation({", "const toggleDutyStatus = () => {");
    expect(span).not.toMatch(/stillOnBus|confirmOffDuty/);
  });

  it("an open trip without a child check skips the warning (the server's child-check flow runs)", () => {
    expect(DRIVER).toContain("const skipOffDutyWarning = childCheckNeeded(noRouteOpenTrip);");
  });

  it("the off branch checks the count before going off duty (red if the early return is removed)", () => {
    const toggle = between(DRIVER, "const toggleDutyStatus = () => {", "\n  };");
    const off = between(toggle, "} else {", "\n    }");
    const check = off.indexOf("if (stillOnBus > 0) { setConfirmOffDuty(stillOnBus); return; }");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(off.indexOf("toggleDutyMutation.mutate(false);"));
  });

  it("the dialog: count-only title, the parents line, test ids", () => {
    const dialog = between(DRIVER, '<AlertDialog open={confirmOffDuty !== null}', "</AlertDialog>");
    expect(dialog).toContain('data-testid="dialog-off-duty-on-bus"');
    expect(dialog).toContain('"1 child is still on the bus"');
    expect(dialog).toContain("`${confirmOffDuty} children are still on the bus`");
    expect(dialog).toContain("Their parents haven't been told they're off the bus.");
    expect(dialog).not.toMatch(/firstName|lastName|routeStudents/);
  });

  it("\"Go off duty anyway\" goes off duty and closes the dialog", () => {
    const action = between(DRIVER, 'data-testid="button-off-duty-anyway"', "</AlertDialogAction>");
    expect(action).toContain("toggleDutyMutation.mutate(false);");
    expect(action).toContain("setConfirmOffDuty(null);");
    expect(action).toContain("Go off duty anyway");
  });

  it("\"Mark them dropped off\" only closes the dialog (red if it calls a mutation)", () => {
    const cancel = between(DRIVER, "<AlertDialogCancel className=\"h-12\" data-testid=\"button-off-duty-stay\"", "</AlertDialogCancel>");
    expect(cancel).toContain("onClick={() => setConfirmOffDuty(null)}");
    expect(cancel).toContain("Mark them dropped off");
    expect(cancel).not.toMatch(/mutate|mutation/i);
  });
});
