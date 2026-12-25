// Q393c: the driver Run tab. Unit only (no DB, no DOM, no server import):
// the pure helpers in client/src/lib/runStops.ts, plus source checks on the
// driver dashboard and RunView (the t2b-dropoff-button style).
// Each title names the rule whose deletion turns it red.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildRunOrder,
  stopStatus,
  firstOpenIndex,
  childCheckNeeded,
  isChildCheckError,
  conflictCode,
  tripFromOpenError,
  validReason,
  missedTimeToIso,
  firstNameLabels,
  studentsForItem,
  studentsWithNoStop,
  runStorageKey,
  visitForSchool,
  type Trip,
  type TripEvent,
} from "../client/src/lib/runStops";
import { DRIVER_TABS } from "../client/src/lib/pushRoutes";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const DRIVER = read("client/src/pages/driver-dashboard.tsx");
const RUN = read("client/src/components/driver/RunView.tsx");
const STOP = read("client/src/components/driver/StopScreen.tsx");
// Q395b: the child-check card moved out of RunView into its own component.
const CARD = read("client/src/components/driver/ChildCheckCard.tsx");

function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing after ${start}: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

const STOPS = [
  { id: "s2", name: "Elm", order: 2 },
  { id: "s1", name: "Oak", order: 1 },
  { id: "s3", name: "North School stop", order: 3, schoolId: "sch-b" },
];
const SCHOOLS = [
  { id: "sch-a", name: "Lake School", order: 1 },
  { id: "sch-b", name: "North School", order: 2 },
];

let n = 0;
function ev(eventType: string, place: { routeStopId?: string; schoolId?: string }, at: string, extra: Partial<TripEvent> = {}): TripEvent {
  n += 1;
  return {
    id: `e${n}`,
    eventType,
    routeStopId: place.routeStopId ?? null,
    schoolId: place.schoolId ?? null,
    placeName: null,
    plannedOrder: null,
    occurredAt: at,
    recordedAt: at,
    recordedByName: null,
    source: "tap",
    reason: null,
    replacesEventId: null,
    ...extra,
  };
}
function trip(run: "am" | "pm", events: TripEvent[], extra: Partial<Trip> = {}): Trip {
  return {
    id: `t-${run}`,
    run,
    localDate: "2026-12-16",
    routeId: "r1",
    busId: "b1",
    status: "open",
    startedAt: "2026-12-16T12:00:00.000Z",
    endedAt: null,
    childrenCheckedAt: null,
    childrenCheckedByName: null,
    events,
    ...extra,
  };
}

describe("run order (decision C) with the school-stop dedupe", () => {
  it("AM = pickup stops by order, then schools by order; a school that is a stop shows once, at its stop", () => {
    const items = buildRunOrder(STOPS, SCHOOLS, "am");
    expect(items.map((i) => i.key)).toEqual(["stop:s1", "stop:s2", "school:sch-b", "school:sch-a"]);
    const schoolStop = items[2];
    expect(schoolStop.kind).toBe("school");
    expect(schoolStop.routeStopId).toBe("s3");
  });

  it("PM = schools first, then the stops reversed (red if PM uses the AM order)", () => {
    const items = buildRunOrder(STOPS, SCHOOLS, "pm");
    expect(items.map((i) => i.key)).toEqual(["school:sch-a", "school:sch-b", "stop:s2", "stop:s1"]);
    expect(items.map((i) => i.key)).not.toEqual(buildRunOrder(STOPS, SCHOOLS, "am").map((i) => i.key));
  });

  it("a stop keeps its stopSequence (the order, else its position) for mark-stop-completed", () => {
    const items = buildRunOrder([{ id: "x" }, { id: "y", order: 7 }], [], "am");
    expect(items.map((i) => i.stopSequence)).toEqual([1, 7]);
  });
});

describe("stop status comes from the trip's events", () => {
  const items = buildRunOrder(STOPS, SCHOOLS, "am");
  const [oak, elm, north, lake] = items;

  it("arrived, left and skipped, and the first open stop", () => {
    const t = trip("am", [
      ev("stop_arrive", { routeStopId: "s1" }, "2026-12-16T12:05:00Z"),
      ev("stop_depart", { routeStopId: "s1" }, "2026-12-16T12:07:00Z"),
      ev("stop_skip", { routeStopId: "s2" }, "2026-12-16T12:10:00Z"),
      ev("school_arrive", { schoolId: "sch-b" }, "2026-12-16T12:20:00Z"),
    ]);
    expect(stopStatus(oak, t)).toMatchObject({ state: "left", arrivedAt: "2026-12-16T12:05:00Z", leftAt: "2026-12-16T12:07:00Z" });
    expect(stopStatus(elm, t)).toMatchObject({ state: "skipped", skippedAt: "2026-12-16T12:10:00Z" });
    expect(stopStatus(north, t)).toMatchObject({ state: "arrived" });
    expect(stopStatus(lake, t).state).toBe("open");
    expect(firstOpenIndex(items, t)).toBe(2);
  });

  it("every stop done → the first open index is past the end (the homebase card)", () => {
    const t = trip("am", items.map((it) =>
      ev(it.kind === "school" ? "school_skip" : "stop_skip", it.kind === "school" ? { schoolId: it.schoolId } : { routeStopId: it.routeStopId }, "2026-12-16T12:30:00Z"),
    ));
    expect(firstOpenIndex(items, t)).toBe(items.length);
  });

  it("a new PM trip shows every stop open although the AM trip had events (red if status is read from day rows)", () => {
    const am = trip("am", [
      ev("stop_arrive", { routeStopId: "s1" }, "2026-12-16T12:05:00Z"),
      ev("stop_depart", { routeStopId: "s1" }, "2026-12-16T12:06:00Z"),
      ev("school_arrive", { schoolId: "sch-a" }, "2026-12-16T12:40:00Z"),
    ]);
    expect(stopStatus(oak, am).state).toBe("left");
    const pm = trip("pm", [ev("depart_homebase", {}, "2026-12-16T20:00:00Z")]);
    const pmItems = buildRunOrder(STOPS, SCHOOLS, "pm");
    expect(pmItems.every((it) => stopStatus(it, pm).state === "open")).toBe(true);
    expect(firstOpenIndex(pmItems, pm)).toBe(0);
  });

  it("a correction replaces its original and a void removes it", () => {
    const original = ev("stop_arrive", { routeStopId: "s1" }, "2026-12-16T12:05:00Z");
    const fix = ev("stop_arrive", { routeStopId: "s1" }, "2026-12-16T12:04:00Z", { source: "admin_fix", replacesEventId: original.id, reason: "wrong tap" });
    expect(stopStatus(oak, trip("am", [original, fix])).arrivedAt).toBe("2026-12-16T12:04:00Z");
    const voided = ev("void", { routeStopId: "s1" }, "2026-12-16T12:09:00Z", { replacesEventId: original.id, reason: "not here" });
    expect(stopStatus(oak, trip("am", [original, voided])).state).toBe("open");
  });

  it("RunView reads each stop's status from the trip only, never from the day rows", () => {
    expect(RUN).toContain("const status = item ? stopStatus(item, trip) : null;");
    expect(RUN).not.toMatch(/completedStops/);
    // The day rows (school visits, completed stops) give only the visit id for a school departure.
    expect(RUN).not.toMatch(/\b(?:v|visit|row|cs)\.(?:arrivedAt|departedAt)\b/);
  });
});

describe("child check (I3) and the 409 codes", () => {
  it("childCheckNeeded: true for an open unchecked trip; false once checked, closed, or no trip", () => {
    expect(childCheckNeeded(trip("am", []))).toBe(true);
    expect(childCheckNeeded(trip("am", [], { childrenCheckedAt: "2026-12-16T13:00:00Z" }))).toBe(false);
    expect(childCheckNeeded(trip("am", [], { status: "closed" }))).toBe(false);
    expect(childCheckNeeded(null)).toBe(false);
  });

  it("isChildCheckError: true for the 409 code text from throwIfResNotOk, false for other errors", () => {
    expect(isChildCheckError(new Error('409: {"code":"CHILD_CHECK_REQUIRED","message":"Check the bus for children first"}'))).toBe(true);
    expect(isChildCheckError(new Error('409: {"code":"TRIP_OPEN"}'))).toBe(false);
    expect(isChildCheckError(new Error('400: {"code":"CHILD_CHECK_REQUIRED"}'))).toBe(false);
    expect(isChildCheckError(new Error("409: Conflict"))).toBe(false);
    expect(isChildCheckError(new Error("Timed out"))).toBe(false);
    expect(isChildCheckError(undefined)).toBe(false);
  });

  it("TRIP_OPEN carries the open trip; other codes are read too", () => {
    const t = trip("am", []);
    const err = new Error(`409: ${JSON.stringify({ code: "TRIP_OPEN", trip: t })}`);
    expect(conflictCode(err)).toBe("TRIP_OPEN");
    expect(tripFromOpenError(err)?.id).toBe("t-am");
    expect(tripFromOpenError(new Error('409: {"code":"TRIP_OPEN"}'))).toBeNull();
    expect(conflictCode(new Error('409: {"code":"NOT_ARRIVED"}'))).toBe("NOT_ARRIVED");
    expect(conflictCode(new Error('409: {"code":"NOT_TODAY"}'))).toBe("NOT_TODAY");
  });

  it("the Run homebase button is gated only on this trip's child check (red if it is enabled before the check)", () => {
    expect(CARD).toContain("const homebaseDisabled = !checked || arriveHomebaseMutation.isPending;");
    expect(CARD).toContain("const checked = !!trip?.childrenCheckedAt;");
    const button = between(CARD, "onClick={arriveHomebase}", 'data-testid="button-run-arrive-homebase"');
    expect(button).toContain("disabled={homebaseDisabled}");
    // The card's order: the checkbox comes before Arrived at Homebase.
    const card = between(CARD, 'data-testid="card-run-child-check"', "</Card>");
    expect(card.indexOf("I walked the bus and no child is on board")).toBeLessThan(card.indexOf("Arrived at Homebase"));
    expect(card).toMatch(/checkbox[\s\S]*childrenChecked\.mutate\(trip\.id\)/);
  });

  it("the Run homebase button never uses the day-level hasArrivedHomebase (red if gated on it)", () => {
    expect(RUN).not.toContain("hasArrivedHomebase");
    const runTab = between(DRIVER, '<TabsContent value="run">', "</TabsContent>");
    expect(runTab).not.toContain("hasArrivedHomebase");
  });

  it("End shift (the duty toggle's onError) handles the child-check code first (red if the branch is dropped)", () => {
    const duty = between(DRIVER, "const toggleDutyMutation = useMutation({", "const toggleDutyStatus = () => {");
    const onError = duty.slice(duty.indexOf("onError:"));
    expect(onError).toMatch(/if \(isChildCheckError\(error\)\) \{\s*showChildCheck\(\);\s*return;\s*\}/);
    expect(onError.indexOf("isChildCheckError(error)")).toBeLessThan(onError.indexOf('description: "Failed to update duty status"'));
  });

  it("the header homebase button's onError handles the child-check code first", () => {
    const hb = between(DRIVER, "const arriveHomebaseMutation = useMutation({", "// Query for today's student attendance");
    const onError = hb.slice(hb.indexOf("onError:"));
    expect(onError).toMatch(/if \(isChildCheckError\(error\)\) \{\s*showChildCheck\(\);\s*return;\s*\}/);
    expect(onError.indexOf("isChildCheckError(error)")).toBeLessThan(onError.indexOf("friendlyErrorText"));
  });

  it("showChildCheck opens the Run tab, scrolls to the card and shows the toast", () => {
    const fn = between(DRIVER, "const showChildCheck = () => {", "};");
    expect(fn).toContain('setActiveTab("run");');
    expect(fn).toContain("setChildCheckFocus((n) => n + 1);");
    expect(fn).toContain('title: "Check the bus for children first"');
    expect(CARD).toMatch(/childCheckRef\.current\?\.scrollIntoView/);
  });
});

describe("missed time (I4)", () => {
  const start = "2026-12-16T12:00:00.000Z";
  const now = new Date("2026-12-16T13:30:00.000Z");
  const hhmm = (iso: string) => {
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  it("the reason rule: under 3 characters (or empty) is refused, 3-200 accepted (red if an empty reason is accepted)", () => {
    expect(validReason("")).toBe(false);
    expect(validReason("  ")).toBe(false);
    expect(validReason("ok")).toBe(false);
    expect(validReason(" ab ")).toBe(false);
    expect(validReason("forgot")).toBe(true);
    expect(validReason("x".repeat(200))).toBe(true);
    expect(validReason("x".repeat(201))).toBe(false);
    expect(missedTimeToIso(hhmm("2026-12-16T12:30:00Z"), "", start, now).ok).toBe(false);
  });

  it("the time must fall between the trip start and now", () => {
    const ok = missedTimeToIso(hhmm("2026-12-16T12:30:00Z"), "forgot to tap", start, now);
    expect(ok).toEqual({ ok: true, occurredAt: "2026-12-16T12:30:00.000Z" });
    expect(missedTimeToIso(hhmm("2026-12-16T11:59:00Z"), "forgot to tap", start, now).ok).toBe(false);
    expect(missedTimeToIso(hhmm("2026-12-16T13:31:00Z"), "forgot to tap", start, now).ok).toBe(false);
  });

  it("RunView sends the late event with the trimmed reason and handles 409 NOT_TODAY", () => {
    expect(RUN).toContain("`/api/driver/trips/${tripId}/late-event`");
    expect(RUN).toContain("reason: missed.reason.trim(),");
    expect(RUN).toContain('"Only today\'s trip can be changed. Ask the office."');
  });
});

describe("children on the stop screen", () => {
  it("duplicate first names get the last-name initial; unique ones stay first names only", () => {
    const labels = firstNameLabels([
      { id: "1", firstName: "Ava", lastName: "Reed" },
      { id: "2", firstName: "Ava", lastName: "Stone" },
      { id: "3", firstName: "Leo", lastName: "Hart" },
    ]);
    expect(labels.get("1")).toBe("Ava R.");
    expect(labels.get("2")).toBe("Ava S.");
    expect(labels.get("3")).toBe("Leo");
  });

  it('Q393n2: an empty or blank first name shows as "Student" (red if the fallback is dropped)', () => {
    const labels = firstNameLabels([
      { id: "a", firstName: " " },
      { id: "b", firstName: null },
      { id: "c", firstName: "" , lastName: "Hart" },
    ]);
    expect(labels.get("a")).toBe("Student");
    expect(labels.get("b")).toBe("Student");
    // Three blank names count as duplicates: the initial is added to "Student".
    expect(labels.get("c")).toBe("Student H.");
  });
});

describe("Q393n2: Run tab polish", () => {
  it('after the AM trip\'s Arrived at Homebase, the run switches to PM (red if dropped)', () => {
    const arrived = between(RUN, "onArrived={() => {", "}}");
    expect(arrived).toContain("setClosedAt(new Date().toISOString());");
    expect(arrived).toContain('if (run === "am") pickRun("pm");');
  });

  it("the trip refetches every 60 s while there is a trip, and the skip's NO_TRIP refetches it", () => {
    expect(RUN).toContain("refetchInterval: (q) => (q.state.data?.trip ? 60_000 : false),");
    const skip = between(RUN, "const skipStop = useMutation({", "const stopDeparture = useMutation({");
    expect(skip).toContain('if (conflictCode(err) === "NO_TRIP") void refetchTrip();');
  });

  it("the trip error block shows only without a cached trip (red if !trip is dropped)", () => {
    expect(RUN).toContain("{tripError && !trip && (");
    expect(RUN).not.toMatch(/\{tripError && \(/);
  });

  it("a stop's children by stopId; a school's by schoolId and its stop row; no-stop children in their own card", () => {
    const kids = [
      { id: "a", firstName: "A", stopId: "s1", schoolId: "sch-a" },
      { id: "b", firstName: "B", stopId: "s3", schoolId: null },
      { id: "c", firstName: "C", stopId: null, schoolId: "sch-b" },
      { id: "d", firstName: "D", stopId: "gone", schoolId: null },
    ];
    const items = buildRunOrder(STOPS, SCHOOLS, "am");
    expect(studentsForItem(items[0], kids).map((k) => k.id)).toEqual(["a"]);
    expect(studentsForItem(items[2], kids).map((k) => k.id)).toEqual(["b", "c"]);
    expect(studentsWithNoStop(kids, STOPS).map((k) => k.id)).toEqual(["c", "d"]);
  });

  it("the AM/PM choice is remembered per route and local date", () => {
    expect(runStorageKey("r1", "2026-12-16")).toBe("sbt:run:r1:2026-12-16");
  });

  it("buttons are at least 48 px tall and the stop buttons wait for Leave homebase", () => {
    expect(STOP).toContain("Tap Leave homebase first");
    expect(STOP).toMatch(/h-16[^"]*"\s*onClick=\{onArrive\}/);
    for (const src of [STOP, RUN]) {
      const buttons = src.match(/<Button\b[^>]*>/g) ?? [];
      expect(buttons.length).toBeGreaterThan(0);
      for (const b of buttons) expect(b, b).toMatch(/className=(?:"|\{`)[^"`]*\bh-(?:12|14|16)\b/);
    }
    expect(RUN).toContain('data-testid="button-leave-homebase"');
    expect(RUN).toContain('"/api/driver/trips/start", "POST", { routeId, run: r }');
  });
});

describe("dashboard wiring", () => {
  it('"run" is in DRIVER_TABS', () => {
    expect(DRIVER_TABS).toContain("run");
  });

  it("the Run tab is the first trigger and the default when on duty with a route (set once the user has loaded)", () => {
    const list = between(DRIVER, '<TabsList className="flex w-full justify-start overflow-x-auto no-scrollbar h-auto p-1">', "</TabsList>");
    expect(list.indexOf('<TabsTrigger value="run"')).toBeGreaterThanOrEqual(0);
    expect(list.indexOf('<TabsTrigger value="run"')).toBe(list.indexOf("<TabsTrigger value="));
    const effect = between(DRIVER, "const runDefaultSet = useRef(false);", "}, [user, search]);");
    expect(effect).toContain("if (runDefaultSet.current || !user) return;");
    expect(effect).toContain('if ((user as any)?.isOnDuty && (user as any)?.assignedRouteId) setActiveTab("run");');
    const firstContent = DRIVER.indexOf("<TabsContent value=");
    expect(DRIVER.indexOf('<TabsContent value="run">')).toBe(firstContent);
  });

  it("the keep-awake banner and the alert card sit above the tab contents, once each (red if the banner goes back to the overview)", () => {
    const above = between(DRIVER, "</TabsList>", "<TabsContent value=");
    expect(above).toContain('<PushPermissionCard role="driver" />');
    expect(above).toContain('data-testid="banner-keep-screen-open"');
    expect(DRIVER.split('<PushPermissionCard role="driver" />').length - 1).toBe(1);
    expect(DRIVER.split('data-testid="banner-keep-screen-open"').length - 1).toBe(1);
    const overview = between(DRIVER, '<TabsContent value="overview">', "</TabsContent>");
    expect(overview).not.toContain("banner-keep-screen-open");
  });

  it("Q393g: the no-bus banner sits above the tab contents, once (red if it goes back to the overview or renders twice)", () => {
    const above = between(DRIVER, "</TabsList>", "<TabsContent value=");
    expect(above).toContain("<RouteSkipBanner />");
    expect(DRIVER.split("<RouteSkipBanner />").length - 1).toBe(1);
    const overview = between(DRIVER, '<TabsContent value="overview">', "</TabsContent>");
    expect(overview).not.toContain("RouteSkipBanner");
  });

  it("Q393g: the school visit lookup matches this route as well as the school (red if the route match is dropped)", () => {
    const visits = [
      { id: "other-route", schoolId: "s1", routeId: "r2" },
      { id: "this-route", schoolId: "s1", routeId: "r1" },
    ];
    expect(visitForSchool(visits, "s1", "r1")?.id).toBe("this-route");
    expect(visitForSchool(visits, "s1", "r2")?.id).toBe("other-route");
    // Only the other route visited today: no visit (as if none today).
    expect(visitForSchool([visits[0]], "s1", "r1")).toBeUndefined();
    expect(visitForSchool(null, "s1", "r1")).toBeUndefined();
    expect(RUN).not.toMatch(/visits\.find\(/);
    expect(RUN.split("visitForSchool(visits, target.schoolId, routeId, run)").length - 1).toBe(2);
  });
});
