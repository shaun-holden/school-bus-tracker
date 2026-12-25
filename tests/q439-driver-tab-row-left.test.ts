// Q439: on a narrow phone the driver tab row overflows and scrolls sideways.
// The shared TabsList centres its items (justify-center), and a centred row
// that overflows spills past its left edge where it can't be scrolled to, so
// Run and Overview were cut off. The driver TabsList adds justify-start, which
// cn() (tailwind-merge) keeps over the shared justify-center. Unit only (no DB,
// no DOM): source checks plus the real cn(). Each title names the class or
// order whose removal turns it red.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cn } from "../client/src/lib/utils";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const DRIVER = read("client/src/pages/driver-dashboard.tsx");
const TABS = read("client/src/components/ui/tabs.tsx");

/** The driver dashboard's one TabsList: its className and its body. */
function driverTabsList(): { className: string; body: string } {
  const m = DRIVER.match(/<TabsList className="([^"]*)">([\s\S]*?)<\/TabsList>/);
  expect(m, "driver TabsList").not.toBeNull();
  expect(DRIVER.match(/<TabsList /g) ?? []).toHaveLength(1);
  return { className: m![1], body: m![2] };
}

/** The shared TabsList base classes: the string literal inside its cn() call. */
function sharedBase(): string {
  const start = TABS.indexOf("const TabsList = React.forwardRef");
  const end = TABS.indexOf("TabsList.displayName");
  const m = TABS.slice(start, end).match(/cn\(\s*"([^"]*)"/);
  expect(m, "shared TabsList base").not.toBeNull();
  return m![1];
}

const classes = (s: string) => s.split(/\s+/).filter(Boolean);

describe("Q439 driver tab row starts at the left", () => {
  it("the driver TabsList has justify-start and overflow-x-auto (red if justify-start or overflow-x-auto is removed)", () => {
    const { className } = driverTabsList();
    expect(classes(className)).toContain("justify-start");
    expect(classes(className)).toContain("overflow-x-auto");
  });

  it("cn(shared base, driver className) keeps justify-start and drops justify-center (red if the driver justify-start is removed)", () => {
    const merged = classes(cn(sharedBase(), driverTabsList().className));
    expect(merged).toContain("justify-start");
    expect(merged).not.toContain("justify-center");
    expect(merged).toContain("overflow-x-auto");
  });

  it("Run is still the first trigger and Help the last (red if the Run trigger moves after Overview or Help moves)", () => {
    const values = [...driverTabsList().body.matchAll(/<TabsTrigger value="([^"]+)"/g)].map((m) => m[1]);
    expect(values[0]).toBe("run");
    expect(values[1]).toBe("overview");
    expect(values[values.length - 1]).toBe("help");
  });

  it("the shared TabsList base still has justify-center, so other screens are unchanged (red if justify-center is removed from ui/tabs.tsx)", () => {
    expect(classes(sharedBase())).toContain("justify-center");
  });
});
