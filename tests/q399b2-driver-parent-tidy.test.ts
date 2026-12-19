// Q399b2: driver and parent screens tidy. Source pins only (no server, no
// database, no DOM). Each title names the rule whose deletion turns it red.
// The web wake lock needed no change: the keep-awake plugin's own web code
// re-takes the lock on visibilitychange (see the report), so there is no
// keepAwake.ts listener to test here.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const DRIVER = read("client/src/pages/driver-dashboard.tsx");
const RUN = read("client/src/components/driver/RunView.tsx");
const STOP = read("client/src/components/driver/StopScreen.tsx");
const LIVE_CARD = read("client/src/components/parent/LiveTrackingCard.tsx");
const MAP = read("client/src/components/shared/BusTrackingMap.tsx");
const RUN_STOPS = read("client/src/lib/runStops.ts");

const OFFICE_CLOSED = "The office closed this trip. Start a new run only if you're driving again.";
const REFRESH_HINT = "Couldn't refresh. Showing the last saved trip.";

function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing after ${start}: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

describe("Q399b2 driver dashboard (no-route branch)", () => {
  const block = () => between(DRIVER, "{isOnDuty && dashTripError && (", "Start your shift with a route to use Run.");

  it("the \"Couldn't load the trip.\" error shows only with no saved open trip (red if !noRouteOpenTrip is dropped)", () => {
    const b = block();
    expect(b).toMatch(/\{isOnDuty && dashTripError && \(\s*!noRouteOpenTrip \? \(\s*<div className="space-y-2 text-center" data-testid="text-run-trip-error">/);
  });

  it("with a saved open trip, a grey refresh hint with Try again shows instead (red if the hint is removed)", () => {
    const b = block();
    const hint = b.slice(b.indexOf(") : ("));
    expect(hint).toContain(REFRESH_HINT);
    expect(hint).toContain("onClick={() => void retryDashTrip()}");
    expect(hint).toContain("text-gray-500");
  });

  it("the attendance and visit rows are narrowed to local row types, with no `as any[]`", () => {
    expect(DRIVER).toContain("const runAttendance = forRun(studentAttendanceData as DriverAttendanceRow[] | undefined, currentRun);");
    expect(DRIVER).toContain("const runVisits = forRun(schoolVisits as DriverVisitRow[] | undefined, currentRun);");
    expect(DRIVER).toContain("type DriverAttendanceRow = {");
    expect(DRIVER).toContain("type DriverVisitRow = {");
    expect(DRIVER).not.toMatch(/forRun\([^)]*\) as any\[\]/);
  });
});

describe("Q399b2 RunView", () => {
  it("both visitForSchool calls pass the run", () => {
    expect(RUN.split("visitForSchool(visits, target.schoolId, routeId, run)").length - 1).toBe(2);
    expect(RUN).not.toContain("visitForSchool(visits, target.schoolId, routeId)");
  });

  it("a failed refetch with a trip shown gives the refresh hint and a Try again (red if the hint is removed)", () => {
    const hint = between(RUN, "{tripError && trip && (", "</p>");
    expect(hint).toContain(REFRESH_HINT);
    expect(hint).toContain("onClick={() => void retryTrip()}");
    // The error block still covers the no-trip case.
    expect(RUN).toContain("{tripError && !trip && (");
  });

  it("remembers the last open trip and flags a close the driver didn't make (red if the notice is removed)", () => {
    expect(RUN).toContain("const lastTripIdRef = useRef<string | null>(null);");
    const effect = between(RUN, "useEffect(() => {\n    if (trip) {", "}, [trip?.id, closedAt]);");
    expect(effect).toContain("lastTripIdRef.current = trip.id;");
    expect(effect).toContain("if (!closedAt) setOfficeClosed(true);");
    // Shown above Leave homebase, and passed to the stop screen.
    const notice = RUN.indexOf("{!trip && officeClosed && (");
    expect(notice).toBeGreaterThan(0);
    expect(notice).toBeLessThan(RUN.indexOf('data-testid="button-leave-homebase"'));
    expect(between(RUN, "{!trip && officeClosed && (", ")}")).toContain("{OFFICE_CLOSED_TEXT}");
    expect(RUN).not.toContain("officeClosed={officeClosed}");
  });

  it("starting a trip clears the notice (both the start reply and the TRIP_OPEN reply)", () => {
    const start = between(RUN, "const startTrip = useMutation({", "\n  });");
    expect(start.split("setOfficeClosed(false);").length - 1).toBe(2);
  });
});

describe("Q399b2 StopScreen", () => {
  it("StopScreen keeps \"Tap Leave homebase first\" and no longer shows the office-closed text (Q404 moved it to RunView; red if the office text comes back here)", () => {
    expect(STOP).toContain(`export const OFFICE_CLOSED_TEXT = "${OFFICE_CLOSED}";`);
    const line = between(STOP, "{blocked && (", "</p>");
    expect(line).toContain("Tap Leave homebase first");
    expect(line).not.toContain("OFFICE_CLOSED_TEXT");
  });
});

describe("Q399b2 parent card and map", () => {
  it('the parent live card says "Auto-refresh: 15s"', () => {
    expect(LIVE_CARD).toContain("Auto-refresh: 15s");
    expect(LIVE_CARD).not.toContain("Auto-refresh: 30s");
  });

  it("a stale bus's map badge uses the grey outline, not the status colour (red if it goes back to the status colour)", () => {
    expect(MAP).toContain('const variant = isStale ? "outline" : getStatusBadgeVariant(status);');
    expect(MAP).toContain('const className = isStale ? "bg-gray-100 text-gray-700 border-gray-300" : variant === "outline" ? "text-gray-700" : undefined;');
  });
});

describe("Q399b2 currentRunOf comment", () => {
  it("says the last fallback is the phone's clock", () => {
    const doc = between(RUN_STOPS, "Q397b: the run the server writes a tap into", "export function currentRunOf(");
    expect(doc).toContain("phone's clock");
    expect(doc).toContain("The server uses the school's zone");
  });
});
