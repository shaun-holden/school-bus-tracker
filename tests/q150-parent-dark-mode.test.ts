/**
 * Q150: dark mode is readable on the parent pages (theme text colour on the page
 * wrapper, fixed dark text on the fixed light surfaces), and the top-bar title
 * goes home. Source pins.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const NOTIFS = read("client/src/pages/parent-notifications.tsx");
const ACCOUNT = read("client/src/pages/account.tsx");
const PARENT = read("client/src/pages/parent-dashboard.tsx");
const CENTER = read("client/src/components/parent/NotificationCenter.tsx");
const MAP = read("client/src/components/shared/BusTrackingMap.tsx");
const NAV = read("client/src/components/shared/Navigation.tsx");

function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

const wrapperOf = (src: string) => {
  const m = src.match(/<div className="font-inter bg-background ([^"]*) min-h-screen safe-area-page-below-nav"/);
  expect(m, "page wrapper").not.toBeNull();
  return m![1];
};

describe("Q150 parent page wrappers", () => {
  it.each([
    ["parent-notifications", NOTIFS],
    ["account", ACCOUNT],
    ["parent-dashboard", PARENT],
  ])("%s uses the theme text colour, not a fixed grey (red if text-gray-800 comes back)", (_name, src) => {
    expect(wrapperOf(src)).toBe("text-foreground");
    expect(src).not.toContain("text-gray-800 min-h-screen");
  });

  it.each([
    ["parent-notifications", NOTIFS],
    ["account", ACCOUNT],
  ])("%s's Back to Dashboard is an outline button", (_name, src) => {
    const back = between(src, "<Button", "Back to Dashboard");
    expect(back).toContain('variant="outline"');
    expect(back).not.toContain('variant="ghost"');
  });
});

describe("Q150 NotificationCenter on the cream card", () => {
  it("the Notifications title is always dark (red if text-gray-900 is removed)", () => {
    expect(CENTER).toMatch(/<CardTitle className="[^"]*\btext-gray-900\b[^"]*">/);
  });

  it("the row type badge has fixed dark text and border", () => {
    expect(CENTER).toContain('<Badge variant="outline" className="text-xs capitalize text-gray-700 border-gray-300">');
  });
});

describe("Q150 map pop-up", () => {
  it("the pop-up wrapper has dark text (red if removed)", () => {
    const popup = between(MAP, "<Popup>", "</Popup>");
    expect(popup).toContain('<div className="p-2 min-w-[200px] text-gray-900">');
  });

  it("Q150b: only an outline (idle) badge gets dark text; filled badges keep theirs; stale keeps its grey classes", () => {
    const helper = between(MAP, "function popupStatusBadge(", "\n}\n");
    expect(helper).toContain('const variant = isStale ? "outline" : getStatusBadgeVariant(status);');
    // Red if every non-stale badge gets text-gray-700 again, if the outline case loses it, or if the stale classes change.
    expect(helper).toContain('const className = isStale ? "bg-gray-100 text-gray-700 border-gray-300" : variant === "outline" ? "text-gray-700" : undefined;');
    expect(helper.match(/text-gray-700/g)?.length).toBe(2);
    // The filled variants are the ones the dark text must not reach.
    const variants = between(MAP, "function getStatusBadgeVariant(", "\n}\n");
    expect(variants).toContain("case 'idle':\n      return 'outline';");
    expect(variants.match(/return 'outline'/g)?.length).toBe(1);
    // The pop-up badge reads the helper, never a fixed class of its own.
    const popup = between(MAP, "<Popup>", "</Popup>");
    expect(popup).toContain("<Badge {...popupStatusBadge(bus.status, isStale)}>");
    expect(popup).not.toMatch(/<Badge[^>]*className=/);
  });
});

describe("Q150 the top-bar title goes home", () => {
  it("the bus icon and the title sit inside <Link href=\"/\"> with aria-label \"SchoolBus Tracker, home\" and a focus ring (red if the Link is removed)", () => {
    const link = between(NAV, '<Link href="/" aria-label="SchoolBus Tracker, home"', "</Link>");
    expect(link).toContain("focus-visible:ring-2");
    expect(link).toContain("min-h-11");
    expect(link).toContain('<i className="fas fa-bus text-white text-2xl mr-3 shrink-0"></i>');
    expect(link).toMatch(/<h1 className="[^"]*\btruncate min-w-0\b[^"]*">SchoolBus Tracker<\/h1>/);
  });
});
