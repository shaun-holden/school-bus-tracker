import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BUS_STALE_MS, isBusStale, formatClockTime } from "../client/src/lib/busStale";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const CARD = read("client/src/components/parent/LiveTrackingCard.tsx");
const MAP = read("client/src/components/shared/BusTrackingMap.tsx");
const ADMIN = read("client/src/pages/admin-dashboard.tsx");

const NOW = new Date("2026-12-15T15:59:00Z").getTime();
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("isBusStale (Q385c): more than 2 minutes since the last location", () => {
  it("BUS_STALE_MS is 2 minutes (matches the server's stale rule)", () => {
    expect(BUS_STALE_MS).toBe(2 * 60 * 1000);
  });

  it("1 min old → false", () => {
    expect(isBusStale(ago(60_000), NOW)).toBe(false);
  });

  it("3 min old → true", () => {
    expect(isBusStale(ago(3 * 60_000), NOW)).toBe(true);
    expect(isBusStale(new Date(NOW - 3 * 60_000), new Date(NOW))).toBe(true);
  });

  it("exactly 2 min → false (strictly greater than)", () => {
    expect(isBusStale(ago(BUS_STALE_MS), NOW)).toBe(false);
  });

  it("null / undefined / not a date → false (invalid-date guard)", () => {
    expect(isBusStale(null, NOW)).toBe(false);
    expect(isBusStale(undefined, NOW)).toBe(false);
    expect(isBusStale("not a date", NOW)).toBe(false);
    expect(isBusStale("", NOW)).toBe(false);
  });

  it("a time in the future (phone clock behind) → false", () => {
    expect(isBusStale(new Date(NOW + 5 * 60_000).toISOString(), NOW)).toBe(false);
  });
});

describe("formatClockTime (Q385c)", () => {
  it("returns the hour and the 2-digit minute", () => {
    const d = new Date(2026, 11, 15, 15, 6);
    const text = formatClockTime(d.toISOString(), new Date(2026, 11, 15, 16, 0));
    expect(text).toMatch(/\b(3|15):06\b/);
  });

  it("Q385e: today → time only, no weekday or date", () => {
    const now = new Date(2026, 11, 15, 16, 0);
    const text = formatClockTime(new Date(2026, 11, 15, 15, 56).toISOString(), now);
    expect(text).toMatch(/^(3:56|15:56)/);
    expect(text).not.toMatch(/Mon|Tue|Dec|14|15,/);
  });

  it("Q385e: another day (yesterday) → short weekday and date first, e.g. Mon Dec 14, 3:56 PM", () => {
    const now = new Date(2026, 11, 15, 8, 0);
    const last = new Date(2026, 11, 14, 15, 56);
    const text = formatClockTime(last.toISOString(), now);
    const weekday = last.toLocaleDateString([], { weekday: "short" });
    const month = last.toLocaleDateString([], { month: "short" });
    expect(text.startsWith(`${weekday} ${month} 14, `)).toBe(true);
    expect(text).toMatch(/(3|15):56/);
  });

  it("Q385e: same clock day number in another month or year is still another day", () => {
    const now = new Date(2026, 11, 15, 16, 0);
    expect(formatClockTime(new Date(2026, 10, 15, 15, 56).toISOString(), now)).toContain(" 15, ");
    expect(formatClockTime(new Date(2025, 11, 15, 15, 56).toISOString(), now)).toContain(" 15, ");
  });

  it("returns an empty string for a missing or invalid time", () => {
    expect(formatClockTime(null)).toBe("");
    expect(formatClockTime("not a date")).toBe("");
  });
});

describe("parent card and map popup (source pins)", () => {
  it("LiveTrackingCard imports isBusStale and shows Not updating / Not updating since", () => {
    expect(CARD).toMatch(/import \{[^}]*\bisBusStale\b[^}]*\} from "@\/lib\/busStale";/);
    expect(CARD).toContain("Not updating since {formatClockTime(bus.lastUpdated)}");
    const stale = CARD.slice(CARD.indexOf("{bus && isStale ? ("), CARD.indexOf(") : bus ? ("));
    expect(stale).toMatch(/<Badge[^>]*>\s*Not updating\s*<\/Badge>/);
    expect(stale).not.toContain("animate-pulse");
  });

  it("the Updated: line uses the bus's lastUpdated, not dataUpdatedAt, when the bus has one", () => {
    const i = CARD.indexOf("{lastSeen");
    expect(i).toBeGreaterThan(0);
    const line = CARD.slice(i, CARD.indexOf("}\n", CARD.indexOf("toLocaleTimeString()", i)));
    const [withBus, withoutBus] = line.split(/\n\s*: dataUpdatedAt/);
    expect(withBus).toContain("Updated: ${formatDistanceToNow(lastSeen");
    expect(withBus).not.toContain("dataUpdatedAt");
    expect(withoutBus).toBeDefined();
    expect(CARD).toContain("const lastSeen = parseBusTime(bus?.lastUpdated);");
  });

  it("only the parent card passes isStale; BusTrackingMap has the prop; admin-dashboard has no isStale", () => {
    expect(MAP).toContain("isStale?: boolean;");
    expect(MAP).toContain("isStale = false");
    expect(MAP).toContain('{isStale ? "Not updating" : bus.status.replace(\'_\', \' \')}');
    expect(CARD).toContain("isStale={isStale}");
    expect(ADMIN).not.toContain("isStale");
  });

  it("Q385e: a stale bus with speed 35 shows -- in the speed tile (stale check in the tile)", () => {
    const tile = CARD.slice(CARD.indexOf('data-testid="current-speed"'), CARD.indexOf("Current Speed</div>"));
    expect(tile).toContain("{!isStale && bus.speed ? `${parseFloat(bus.speed).toFixed(0)} mph` : '--'}");
    // The same expression, evaluated for a stale bus whose database row kept speed 35.
    const show = (isStale: boolean, speed: string | null) =>
      !isStale && speed ? `${parseFloat(speed).toFixed(0)} mph` : "--";
    expect(show(true, "35")).toBe("--");
    expect(show(false, "35")).toBe("35 mph");
  });

  it("Q385e: the map popup's Speed row is gated on !isStale", () => {
    expect(MAP).toContain("{!isStale && bus.speed && parseFloat(bus.speed) > 0 && (");
    expect(MAP.match(/<span className="text-gray-600">Speed:<\/span>/g)?.length).toBe(1);
  });

  it("the No bus assigned texts stay exactly as they were", () => {
    expect(CARD.match(/No bus assigned/g)?.length).toBe(1);
    expect(CARD).toContain("<p>The bus will show here once one is assigned to the route.</p>");
  });
});
