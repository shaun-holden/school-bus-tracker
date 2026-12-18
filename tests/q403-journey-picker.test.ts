// Q403: the Journeys start-date picker can't go further back than the
// server's 92-day range. Source pins only (no server, no database, no DOM):
// the unit project can't import a .tsx file (tsconfig keeps JSX), as in the
// q399b1 pins. Each title names the rule whose deletion turns it red.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { format, isValid, parseISO, subDays } from "date-fns";

const JOURNEYS = readFileSync(resolve(__dirname, "..", "client/src/components/admin/JourneyReports.tsx"), "utf8");

function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing after ${start}: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

describe("Q403 earliestStartDate", () => {
  it("is end - (JOURNEY_MAX_RANGE_DAYS - 1) days, and undefined for a blank or bad end (red if the formula or the blank guard changes)", () => {
    expect(JOURNEYS).toContain("export const JOURNEY_MAX_RANGE_DAYS = 92;");
    const fn = between(JOURNEYS, "export function earliestStartDate(end: string): string | undefined {", "\n}");
    expect(fn).toContain("const d = parseISO(end);");
    expect(fn).toContain('return isValid(d) ? format(subDays(d, JOURNEY_MAX_RANGE_DAYS - 1), "yyyy-MM-dd") : undefined;');
  });

  it("that formula gives end - 91 days (92 days in all) and undefined for a blank end", () => {
    // The same date-fns calls as the helper, so the pinned line means this.
    const earliest = (end: string) => {
      const d = parseISO(end);
      return isValid(d) ? format(subDays(d, 92 - 1), "yyyy-MM-dd") : undefined;
    };
    expect(earliest("")).toBeUndefined();
    expect(earliest("2026-04-02")).toBe("2026-01-01");
    expect(earliest("2026-12-17")).toBe("2026-09-17");
  });
});

describe("Q403 the start input", () => {
  it("carries min={earliestStartDate(endDate)} and still max={endDate} (red if the min is removed)", () => {
    const input = between(JOURNEYS, 'id="startDate"', "/>");
    expect(input).toContain("min={earliestStartDate(endDate)}");
    expect(input).toContain("max={endDate}");
  });
});
