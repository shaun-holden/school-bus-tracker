// Q393n2 (decision F) + Q393p2 (decisions G, H): "Fix a time" only where the ROOT driver event
// is one of the 8 fixable types; never the child check or a closed-by-the-office row. Since G,
// the newest office-fix row (a newest void included) offers Fix again. Source text.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const TRIPS = read("client/src/components/admin/TripRecords.tsx");
// Q393p2: the list and the rule moved to the lib.
const LIB = read("client/src/lib/tripRecords.ts");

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
    const list = between(LIB, "export const FIXABLE_EVENT_TYPES = [", "] as const;");
    const types = [...list.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect(types.sort()).toEqual([...FIXABLE].sort());
    for (const never of ["children_checked", "auto_closed", "void"]) expect(list).not.toContain(`"${never}"`);
  });

  it("a row is fixable by its ROOT's type, when it isn't replaced (Q393p2 G: an office-fix row may be fixed again)", () => {
    const rule = between(LIB, "export function canFixRow(", "\n}\n");
    expect(rule).toContain("if (row.replaced) return false;");
    expect(rule).toContain("return (FIXABLE_EVENT_TYPES as readonly string[]).includes(row.root.eventType);");
    // The rule looks at the root, never at the row's own source or type.
    expect(rule).not.toContain("row.event");
  });

  it("the Fix a time button is gated on canFixRow (red if shown on every row)", () => {
    const cell = between(TRIPS, "{allowFix && (\n                            <TableCell", "</TableCell>");
    expect(cell).toMatch(/\{canFixRow\(row\) && \(\s*<Button/);
    expect(cell).toContain("Fix a time");
  });

  it("any server error (409 NOT_FIXABLE / TOO_MANY included) still shows the server's message", () => {
    const fix = between(TRIPS, "const fixMutation = useMutation({", "\n  });");
    expect(fix).toContain("onError: (err) => setFixError(friendlyErrorText(err,");
  });
});
