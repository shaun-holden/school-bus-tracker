// Q393p2: the office trip records' pure helpers (client/src/lib/tripRecords.ts).
// Pure: no server code, no database, no DOM.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildTimeline,
  canFixRow,
  canFixTrip,
  canPrintOrDownload,
  eventFlag,
  eventLabel,
  formatTripTime,
  rootId,
  todayInZone,
  validFixReason,
  zonedTimeToIso,
  type TripEventItem,
} from "../client/src/lib/tripRecords";

const TRIPS = readFileSync(resolve(__dirname, "..", "client/src/components/admin/TripRecords.tsx"), "utf8");
const LIB = readFileSync(resolve(__dirname, "..", "client/src/lib/tripRecords.ts"), "utf8");

let n = 0;
function ev(over: Partial<TripEventItem>): TripEventItem {
  n += 1;
  return {
    id: `e${String(n).padStart(3, "0")}`,
    eventType: "stop_arrive",
    placeName: "Stop A",
    plannedOrder: 1,
    occurredAt: "2026-12-17T12:00:00.000Z",
    recordedAt: "2026-12-17T12:00:00.000Z",
    recordedByName: "Driver",
    source: "tap",
    reason: null,
    replacesEventId: null,
    ...over,
  };
}

describe("lib has no React or Capacitor", () => {
  it("imports nothing", () => {
    expect(LIB).not.toMatch(/^import /m);
    expect(LIB).not.toMatch(/from ["'](react|@capacitor|@tanstack)/);
    expect(LIB).not.toMatch(/require\(/);
  });
});

describe("zonedTimeToIso", () => {
  it("America/Chicago on the spring-forward day: 03:30 → 08:30Z (CDT)", () => {
    expect(zonedTimeToIso("2026-03-08", "03:30", "America/Chicago")).toBe("2026-03-08T08:30:00.000Z");
  });

  it("the spring gap: 02:30 doesn't exist and moves forward to 03:30 CDT (08:30Z)", () => {
    expect(zonedTimeToIso("2026-03-08", "02:30", "America/Chicago")).toBe("2026-03-08T08:30:00.000Z");
  });

  it("the fall-back day: 01:30 happens twice; the pick is the first (CDT, 06:30Z)", () => {
    expect(zonedTimeToIso("2026-11-01", "01:30", "America/Chicago")).toBe("2026-11-01T06:30:00.000Z");
  });

  it("Q399b1, documented as it behaves today: Europe/London's fall-back 01:30 takes the LATER one (GMT, 01:30Z), not BST's 00:30Z", () => {
    expect(zonedTimeToIso("2026-10-25", "01:30", "Europe/London")).toBe("2026-10-25T01:30:00.000Z");
  });

  it("ordinary days in Chicago (CST and CDT) and Asia/Tokyo (+09:00)", () => {
    expect(zonedTimeToIso("2026-12-17", "07:30", "America/Chicago")).toBe("2026-12-17T13:30:00.000Z");
    expect(zonedTimeToIso("2026-07-01", "07:30", "America/Chicago")).toBe("2026-07-01T12:30:00.000Z");
    expect(zonedTimeToIso("2026-12-17", "00:15", "Asia/Tokyo")).toBe("2026-12-16T15:15:00.000Z");
    expect(zonedTimeToIso("2026-12-17", "07:30", "UTC")).toBe("2026-12-17T07:30:00.000Z");
  });

  it("bad input → null", () => {
    expect(zonedTimeToIso("2026-12-17", "25:00", "UTC")).toBeNull();
    expect(zonedTimeToIso("17/12/2026", "07:30", "UTC")).toBeNull();
    expect(zonedTimeToIso("2026-12-17", "", "UTC")).toBeNull();
    expect(zonedTimeToIso("2026-12-17", "07:30", "Not/AZone")).toBeNull();
  });
});

describe("times, labels, rules", () => {
  it("formatTripTime uses the zone; todayInZone gives that zone's date", () => {
    expect(formatTripTime("2026-12-17T13:30:00.000Z", "America/Chicago")).toBe("7:30 AM");
    expect(formatTripTime(null, "UTC")).toBe("-");
    expect(todayInZone("Asia/Tokyo", new Date("2026-12-16T20:00:00.000Z"))).toBe("2026-12-17");
    expect(todayInZone("America/Chicago", new Date("2026-12-17T03:00:00.000Z"))).toBe("2026-12-16");
  });

  it("canFixTrip: admin true; own trip false; impersonating master false; a driver false", () => {
    const trip = { driverId: "d1" };
    expect(canFixTrip({ id: "a1", role: "admin" }, trip)).toBe(true);
    expect(canFixTrip({ id: "a2", role: "driver_admin" }, trip)).toBe(true);
    expect(canFixTrip({ id: "d1", role: "driver_admin" }, trip)).toBe(false);
    expect(canFixTrip({ id: "m1", role: "admin", _masterAdminImpersonating: true }, trip)).toBe(false);
    expect(canFixTrip({ id: "m1", role: "master_admin" }, trip)).toBe(false);
    expect(canFixTrip({ id: "d2", role: "driver" }, trip)).toBe(false);
    expect(canFixTrip(null, trip)).toBe(false);
  });

  it("validFixReason, canPrintOrDownload, labels and flags", () => {
    expect(validFixReason("  ab ")).toBe(false);
    expect(validFixReason("abc")).toBe(true);
    expect(validFixReason("x".repeat(201))).toBe(false);
    expect(canPrintOrDownload(true)).toBe(false);
    expect(canPrintOrDownload(false)).toBe(true);
    expect(eventLabel("void")).toBe("removed");
    expect(eventLabel("auto_closed")).toBe("Closed by the office");
    expect(eventFlag("admin_fix")).toBe("office fix");
    expect(eventFlag("late_driver")).toBe("late");
    expect(eventFlag("tap")).toBeNull();
  });
});

describe("decision G: the newest fix is current; a fix targets the original", () => {
  const original = ev({ id: "orig", occurredAt: "2026-12-17T12:05:00.000Z" });
  const fix1 = ev({
    id: "fix1",
    source: "admin_fix",
    replacesEventId: "orig",
    occurredAt: "2026-12-17T12:02:00.000Z",
    recordedAt: "2026-12-17T15:00:00.000Z",
  });
  const fix2 = ev({
    id: "fix2",
    source: "admin_fix",
    replacesEventId: "orig",
    occurredAt: "2026-12-17T12:03:00.000Z",
    recordedAt: "2026-12-17T16:00:00.000Z",
  });

  it("original + 2 fixes: only the newest is current; both older rows are replaced", () => {
    const rows = buildTimeline([fix2, original, fix1]);
    expect(rows.map((r) => r.event.id)).toEqual(["orig", "fix1", "fix2"]);
    expect(rows.map((r) => r.replaced)).toEqual([true, true, false]);
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 1]);
    expect(rows.every((r) => r.root.id === "orig")).toBe(true);
    // Only the newest offers Fix.
    expect(rows.map((r) => canFixRow(r))).toEqual([false, false, true]);
  });

  it("ties on recordedAt: the larger id is the newer", () => {
    const a = ev({ id: "fa", source: "admin_fix", replacesEventId: "orig", recordedAt: "2026-12-17T15:00:00.000Z" });
    const b = ev({ id: "fb", source: "admin_fix", replacesEventId: "orig", recordedAt: "2026-12-17T15:00:00.000Z" });
    const rows = buildTimeline([original, b, a]);
    const current = rows.filter((r) => !r.replaced).map((r) => r.event.id);
    expect(current).toEqual(["fb"]);
  });

  it("the Fix target of a fix row is the original's id; a driver row targets itself", () => {
    expect(rootId(fix2)).toBe("orig");
    expect(rootId(original)).toBe("orig");
    // The screen sends the root id, never the row's own id.
    expect(TRIPS).toContain("replacesEventId: rootId(fixing.event), occurredAt,");
    expect(TRIPS).toContain("replacesEventId: rootId(fixing.event), remove: true,");
    expect(TRIPS).not.toContain("replacesEventId: fixing.id");
  });
});

describe("decision H and F: a newest void offers Fix; the child check and the office close never do", () => {
  it("a newest void (a removed time) offers Fix, so the time can be put back", () => {
    const original = ev({ id: "o1" });
    const removed = ev({ id: "v1", eventType: "void", source: "admin_fix", replacesEventId: "o1", recordedAt: "2026-12-17T15:00:00.000Z" });
    const rows = buildTimeline([original, removed]);
    expect(rows[1].event.eventType).toBe("void");
    expect(rows[1].replaced).toBe(false);
    expect(canFixRow(rows[1])).toBe(true);
    expect(canFixRow(rows[0])).toBe(false);
  });

  it("children_checked and auto_closed never offer Fix, nor do their fix rows", () => {
    for (const type of ["children_checked", "auto_closed"]) {
      const root = ev({ id: `r-${type}`, eventType: type });
      const fix = ev({ id: `f-${type}`, eventType: type, source: "admin_fix", replacesEventId: root.id, recordedAt: "2026-12-17T15:00:00.000Z" });
      expect(canFixRow(buildTimeline([root])[0]), type).toBe(false);
      for (const row of buildTimeline([root, fix])) expect(canFixRow(row), `${type} ${row.event.id}`).toBe(false);
    }
  });

  it("each of the 8 fixable driver types offers Fix when current", () => {
    for (const type of ["stop_arrive", "stop_depart", "school_arrive", "school_depart", "stop_skip", "school_skip", "depart_homebase", "arrive_homebase"]) {
      expect(canFixRow(buildTimeline([ev({ eventType: type })])[0]), type).toBe(true);
    }
  });
});
