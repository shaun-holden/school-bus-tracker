/**
 * Q404: the office-closed notice shows once, has no race after the driver's own
 * close, says "day ended" for a trip left open from an earlier day, and a new trip
 * drops an old "Trip closed" time. Plus the Q389 badge wording and the Edit Route
 * list waiting for the schools list. Source pins plus the pure helper.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { closedNoticeKind, DAY_ENDED_TEXT } from "../client/src/lib/runStops";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const RUN = read("client/src/components/driver/RunView.tsx");
const STOP = read("client/src/components/driver/StopScreen.tsx");
const DRIVER = read("client/src/pages/driver-dashboard.tsx");
const ADMIN = read("client/src/pages/admin-dashboard.tsx");

function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

const EFFECT_START = "useEffect(() => {\n    if (trip) {";
const EFFECT_END = "}, [trip?.id, closedAt]);";

describe("Q404 the notice shows once", () => {
  it("StopScreen has no officeClosed prop and its blocked line is plain (red if the prop comes back)", () => {
    expect(STOP).not.toMatch(/officeClosed/);
    const line = between(STOP, "{blocked && (", "</p>");
    const text = line.slice(line.lastIndexOf(">") + 1).trim();
    expect(text).toBe("Tap Leave homebase first");
    expect(RUN).not.toMatch(/officeClosed=\{/);
  });

  it("OFFICE_CLOSED_TEXT stays exported from StopScreen and the header copy stays above Leave homebase", () => {
    expect(STOP).toContain("export const OFFICE_CLOSED_TEXT =");
    const notice = RUN.indexOf("{!trip && officeClosed && (");
    expect(notice).toBeGreaterThan(0);
    expect(notice).toBeLessThan(RUN.indexOf('data-testid="button-leave-homebase"'));
  });
});

describe("Q404 no race after the driver's own close", () => {
  it("onArrived clears the office flag next to setting closedAt (red if removed)", () => {
    const arrived = between(RUN, "onArrived={() => {", "}}");
    expect(arrived).toContain("setClosedAt(new Date().toISOString());");
    expect(arrived).toContain("setOfficeClosed(false);");
  });
});

describe("Q404 a stale closed time is cleared only for a new trip", () => {
  it("the effect clears closedAt only when the trip id changed, before remembering it (red if unconditional)", () => {
    const effect = between(RUN, EFFECT_START, EFFECT_END);
    const clear = effect.indexOf("if (lastTripIdRef.current !== trip.id) setClosedAt(null);");
    expect(clear).toBeGreaterThan(0);
    expect(clear).toBeLessThan(effect.indexOf("lastTripIdRef.current = trip.id;"));
    expect(effect.split("setClosedAt(null)").length - 1).toBe(1);
  });
});

describe("Q404 day-end wording", () => {
  it("the helper says 'day' only when the last trip's date isn't today and the driver didn't close it", () => {
    expect(closedNoticeKind("2026-12-17", "2026-12-18", null)).toBe("day");
    expect(closedNoticeKind("2026-12-18", "2026-12-18", null)).toBe("office");
    expect(closedNoticeKind(null, "2026-12-18", null)).toBe("office");
    expect(closedNoticeKind("2026-12-17", "2026-12-18", "2026-12-18T10:00:00.000Z")).toBeNull();
    expect(closedNoticeKind("2026-12-18", "2026-12-18", "2026-12-18T10:00:00.000Z")).toBeNull();
  });

  it("the text is the agreed wording", () => {
    expect(DAY_ENDED_TEXT).toBe("Yesterday's trip was left open. Start a new run when you're driving.");
  });

  it("RunView remembers the trip's date and picks the notice with the helper and the school's day (red if the office text shows instead, or the phone date is used when the server sends today)", () => {
    expect(RUN).toContain("const lastTripDateRef = useRef<string | null>(null);");
    const effect = between(RUN, EFFECT_START, EFFECT_END);
    expect(effect).toContain("lastTripDateRef.current = trip.localDate;");
    expect(effect).toContain("closedNoticeKind(lastTripDateRef.current, tripData?.today ?? localDateString(), closedAt)");
    expect(effect).toContain('if (kind === "day") setDayEnded(true);');
    expect(effect).toContain("else if (!closedAt) setOfficeClosed(true);");
    const notice = between(RUN, "{!trip && dayEnded && (", ")}");
    expect(notice).toContain("dayEndedText(");
    expect(RUN.indexOf("{!trip && dayEnded && (")).toBeLessThan(RUN.indexOf('data-testid="button-leave-homebase"'));
  });

  it("starting a trip clears the day-end notice (both the start reply and the TRIP_OPEN reply)", () => {
    const start = between(RUN, "const startTrip = useMutation({", "\n  });");
    expect(start.split("setDayEnded(false);").length - 1).toBe(2);
  });
});

describe("Q404 driver dashboard callbacks", () => {
  it("the run rows' find callbacks are typed (no ': any')", () => {
    expect(DRIVER).not.toContain("runAttendance.find((att: any)");
    expect(DRIVER).not.toContain("runVisits.find((visit: any)");
    expect(DRIVER.split("runAttendance.find((att) => att.studentId === student.id)").length - 1).toBe(3);
    expect(DRIVER).toContain("runVisits.find((visit) => visit.schoolId === school.id)");
  });
});

describe("Q404 Q389 tidies", () => {
  it("the routes badge reads 'at a school not on this route' (red if the old wording comes back)", () => {
    const cell = between(ADMIN, "function RouteStopCount(", "\n}\n");
    expect(cell).toContain('{offRouteCount} {offRouteCount === 1 ? "student" : "students"} at a school not on this route');
    expect(cell).not.toContain("students'");
  });

  it("Edit Route waits for the schools list before naming schools (red if computed before it loads)", () => {
    expect(ADMIN).toContain("const editRouteOffSchools = editingRoute?.id && Array.isArray(schools)");
  });
});
