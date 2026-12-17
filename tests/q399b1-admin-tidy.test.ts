// Q399b1: admin screens tidy. Source pins only (no server, no database, no DOM).
// Each title names the rule whose deletion turns it red.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const JOURNEYS = read("client/src/components/admin/JourneyReports.tsx");
const TRIPS = read("client/src/components/admin/TripRecords.tsx");
const ADMIN = read("client/src/pages/admin-dashboard.tsx");

function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing after ${start}: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

describe("Q399b1 JourneyReports", () => {
  it("the time-zone fallback is UTC, never America/New_York (red if the NY fallback comes back)", () => {
    expect(JOURNEYS).not.toContain("America/New_York");
    expect(JOURNEYS).toContain("const timezone = data?.timezone || 'UTC';");
  });

  it("a failed read shows the error line before the empty state (red if the error branch is dropped)", () => {
    expect(JOURNEYS).toMatch(/const \{ data, isLoading, isError, error, refetch \} = useQuery<JourneyResponse>\(/);
    const errorAt = JOURNEYS.indexOf("{isError ? (");
    expect(errorAt).toBeGreaterThan(0);
    expect(JOURNEYS).toContain(`friendlyErrorText(error, "Couldn't load the journeys. Please try again.")`);
    expect(errorAt).toBeLessThan(JOURNEYS.indexOf("No journey records found for this date range"));
  });

  it("the query throws on 401/403 so a 403 reaches the error line (red if the default fetcher is used)", () => {
    const query = between(JOURNEYS, "useQuery<JourneyResponse>({", "});");
    expect(query).toContain('queryFn: getQueryFn({ on401: "throw" }),');
  });

  it("the date pickers: start max = end; end min = start and max = start + 91 days from a 92-day constant (red if the end max is dropped)", () => {
    expect(JOURNEYS).toContain("export const JOURNEY_MAX_RANGE_DAYS = 92;");
    expect(JOURNEYS).toContain("addDays(d, JOURNEY_MAX_RANGE_DAYS - 1)");
    // Never imported from the server.
    expect(JOURNEYS).not.toMatch(/from ["'][^"']*server/);
    const start = between(JOURNEYS, 'id="startDate"', "/>");
    expect(start).toContain("max={endDate}");
    const end = between(JOURNEYS, 'id="endDate"', "/>");
    expect(end).toContain("min={startDate}");
    expect(end).toContain("max={latestEndDate(startDate)}");
  });
});

describe("Q399b1 TripRecords", () => {
  const dl = () => between(TRIPS, "const downloadCsv = async () => {", "\n  };");

  it("the CSV adds busId and driverId only when the filter isn't \"all\" (T6; red if busId is always added)", () => {
    const d = dl();
    expect(d).toContain('if (busFilter !== "all") csvPath += `&busId=${encodeURIComponent(busFilter)}`;');
    expect(d).toContain('if (driverFilter !== "all") csvPath += `&driverId=${encodeURIComponent(driverFilter)}`;');
    expect(d.split("busId=").length - 1).toBe(1);
    expect(d.split("driverId=").length - 1).toBe(1);
    expect(d).toContain("fetch(apiUrl(csvPath)");
    // The file name is kept.
    expect(d).toContain("a.download = `trips-${date}.csv`;");
  });

  it("the download URL is revoked after 60 seconds", () => {
    expect(dl()).toContain("setTimeout(() => URL.revokeObjectURL(url), 60000);");
  });

  it("a removed (void) row's fallback error asks for the time to put back (red if the old text comes back)", () => {
    expect(TRIPS).toContain(
      'setFixError(fixing.event.eventType === "void" ? "Pick the time to put back." : "Pick a new time, or remove this time.");',
    );
  });
});

describe("Q399b1 admin dashboard", () => {
  it('the bus tracking label says "Auto-refresh: 15s" (the query polls every 15 s)', () => {
    expect(ADMIN).toContain("Auto-refresh: 15s");
    expect(ADMIN).not.toContain("Auto-refresh: 30s");
  });
});
