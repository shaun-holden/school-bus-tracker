// Q393n2 (decision F): "Fix a time" only on the 8 fixable types, never on an office-fix row
// (void included), never on the child check or a closed-by-the-office row. Source text.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const TRIPS = readFileSync(resolve(__dirname, "..", "client/src/components/admin/TripRecords.tsx"), "utf8");

function between(src: string, start: string, end: string): string {
  const a = src.indexOf(start);
  expect(a, `start marker: ${start}`).toBeGreaterThan(-1);
  const b = src.indexOf(end, a + start.length);
  expect(b, `end marker: ${end}`).toBeGreaterThan(-1);
  return src.slice(a, b);
}

const FIXABLE = [
  "stop_arrive",
  "stop_depart",
  "school_arrive",
  "school_depart",
  "stop_skip",
  "school_skip",
  "depart_homebase",
  "arrive_homebase",
];

describe("Fix a time: fixable rows only", () => {
  it("the list is exactly the 8 types of the server contract (no children_checked, auto_closed or void)", () => {
    const list = between(TRIPS, "export const FIXABLE_EVENT_TYPES = [", "] as const;");
    const types = [...list.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect(types.sort()).toEqual([...FIXABLE].sort());
    for (const never of ["children_checked", "auto_closed", "void"]) expect(list).not.toContain(`"${never}"`);
  });

  it("a row is fixable only for those types and when it isn't an office fix", () => {
    expect(TRIPS).toMatch(
      /export function isFixableEvent\(e: Pick<TripEventItem, "eventType" \| "source">\): boolean \{\s*return \(FIXABLE_EVENT_TYPES as readonly string\[\]\)\.includes\(e\.eventType\) && e\.source !== "admin_fix";\s*\}/,
    );
  });

  it("the Fix a time button is gated on isFixableEvent (red if shown on every row)", () => {
    const cell = between(TRIPS, "{allowFix && (\n                            <TableCell", "</TableCell>");
    expect(cell).toMatch(/\{!replaced && isFixableEvent\(e\) && \(\s*<Button/);
    expect(cell).toContain("Fix a time");
  });

  it("any server error (409 NOT_FIXABLE / TOO_MANY included) still shows the server's message", () => {
    const fix = between(TRIPS, "const fixMutation = useMutation({", "\n  });");
    expect(fix).toContain("onError: (err) => setFixError(friendlyErrorText(err,");
  });
});
