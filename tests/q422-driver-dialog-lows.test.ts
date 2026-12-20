/**
 * Q422: two lows from READER's Q414 check.
 * (1) Arrived at Homebase's "Mark them dropped off" brings the run's stops and
 *     children into view (scrollIntoView on the list ref, after the dialog closes).
 * (2) The dialogs' keep-last-value refs are written in handlers, never during render.
 * Source pins only (no DB).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const RUN = src("client/src/components/driver/RunView.tsx");
const DRIVER = src("client/src/pages/driver-dashboard.tsx");

function between(text: string, start: string, end: string): string {
  const i = text.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = text.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return text.slice(i, j);
}

/** Statements at the component body's own level (2-space indent) that write the ref. */
const topLevelWrites = (text: string, ref: string) =>
  text.split("\n").filter((l) => /^ {2}\S/.test(l) && new RegExp(`\\b${ref}\\.current\\s*=[^=]`).test(l));

describe("Q422 Arrived: Mark them dropped off shows the child list", () => {
  it("the stay click scrolls the list ref into view (red if scrollIntoView is dropped)", () => {
    const show = between(RUN, "const showChildList = () => {", "\n  };");
    expect(show).toContain('childListRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })');
    expect(show).toContain("DIALOG_CLOSE_MS");
    const click = between(RUN, "const onChildCheckClick = (e: MouseEvent) => {", "\n  };");
    expect(click).toContain('[data-testid="button-arrive-stay"]');
    expect(click).toContain("showChildList()");
  });

  it("the list ref sits on the stops section, and the view's root (around the child-check card) hands clicks to the handler", () => {
    const list = RUN.indexOf('<div ref={childListRef} className="space-y-4" data-testid="run-child-list">');
    expect(list).toBeGreaterThan(0);
    expect(RUN.indexOf("<StopScreen", list)).toBeGreaterThan(list);
    const root = RUN.indexOf('<div className="space-y-4" data-testid="run-view" onClick={onChildCheckClick}>');
    expect(root).toBeGreaterThan(0);
    expect(root).toBeLessThan(list);
    expect(RUN.indexOf("<ChildCheckCard", list)).toBeGreaterThan(list);
  });

  it("only scrolls; no mutation or state write in the stay path", () => {
    const show = between(RUN, "const showChildList = () => {", "\n  };");
    const click = between(RUN, "const onChildCheckClick = (e: MouseEvent) => {", "\n  };");
    expect(show + click).not.toMatch(/mutate|mutation|\bset(?!Timeout\b)[A-Z]\w*\(/);
  });
});

describe("Q422 dialog refs are written in handlers, not during render", () => {
  it("RunView: shownRun is not written at the top level of the body (red if the render write comes back)", () => {
    expect(topLevelWrites(RUN, "shownRun")).toEqual([]);
    const leave = between(RUN, "<Button", 'data-testid="button-leave-homebase"');
    const button = leave.slice(leave.lastIndexOf("<Button"));
    expect(button).toContain("onClickCapture={() => { if (run !== expectedRun) shownRun.current = run; }}");
  });

  it("driver dashboard: shownOffDutyCount is written in toggleDutyStatus, not during render", () => {
    expect(topLevelWrites(DRIVER, "shownOffDutyCount")).toEqual([]);
    const toggle = between(DRIVER, "const toggleDutyStatus = () => {", "\n  };");
    const write = toggle.indexOf("if (stillOnBus > 0) shownOffDutyCount.current = stillOnBus;");
    expect(write).toBeGreaterThan(0);
    expect(write).toBeLessThan(toggle.indexOf("if (stillOnBus > 0) { setConfirmOffDuty(stillOnBus); return; }"));
  });
});
