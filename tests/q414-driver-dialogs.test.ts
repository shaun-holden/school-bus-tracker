/**
 * Q414: driver dialog tidy (no fade flip, shared wording) and the still-on-the-bus
 * warning at Arrived at Homebase at the end of a run (warn, never block).
 * Source pins like q401/q406, plus a unit test of onBusTitle.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { onBusTitle } from "../client/src/lib/offDutyCheck";

const src = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const RUN = src("client/src/components/driver/RunView.tsx");
const CARD = src("client/src/components/driver/ChildCheckCard.tsx");
const DRIVER = src("client/src/pages/driver-dashboard.tsx");

function between(text: string, start: string, end: string): string {
  const i = text.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = text.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return text.slice(i, j);
}

describe("Q414 onBusTitle", () => {
  it("gives the singular and plural titles", () => {
    expect(onBusTitle(1)).toBe("1 child is still marked on the bus");
    expect(onBusTitle(3)).toBe("3 children are still marked on the bus");
  });
});

describe("Q414 RunView", () => {
  it("passes this run's still-on-bus count to ChildCheckCard after focus= (red if removed)", () => {
    const card = between(RUN, "<ChildCheckCard", "/>");
    const focus = card.indexOf("focus={props.childCheckFocus}");
    const prop = card.indexOf("stillOnBus={countStillOnBus(attendance)}");
    expect(focus).toBeGreaterThan(0);
    expect(prop).toBeGreaterThan(focus);
  });

  it("the run-time title uses runWord and the shown run, never confirmRun directly", () => {
    const dialog = between(RUN, "<AlertDialog open={confirmRun !== null}", "</AlertDialog>");
    expect(dialog).toContain("runWord(shownRun.current)");
    expect(dialog).not.toContain('confirmRun === "am"');
    expect(RUN).toContain("onClickCapture={() => { if (run !== expectedRun) shownRun.current = run; }}");
  });
});

describe("Q414 ChildCheckCard", () => {
  it("arriveHomebase checks stillOnBus > 0 before any mutate (red if the early branch is removed)", () => {
    const fn = between(CARD, "const arriveHomebase = () =>", ";\n");
    expect(fn).toContain("stillOnBus > 0 ? setConfirmArrive(stillOnBus) : doArrive()");
    expect(fn).not.toContain("mutate(");
    expect(CARD).toContain("stillOnBus = 0,");
  });

  it("the dialog: shared title, the parents line, test ids, after the Arrived at Homebase button", () => {
    const dialog = between(CARD, "<AlertDialog open={confirmArrive !== null}", "</AlertDialog>");
    expect(dialog).toContain('data-testid="dialog-arrive-on-bus"');
    expect(dialog).toContain("{onBusTitle(shownArriveCount.current)}");
    expect(dialog).toContain("Their parents haven't been told they're off the bus.");
    expect(CARD.indexOf("<AlertDialog open={confirmArrive")).toBeGreaterThan(CARD.indexOf('data-testid="button-run-arrive-homebase"'));
  });

  it("\"Arrived anyway\" does the arrive", () => {
    const action = between(CARD, 'data-testid="button-arrive-anyway"', "</AlertDialogAction>");
    expect(action).toContain("doArrive();");
    expect(action).toContain("Arrived anyway");
  });

  it("\"Mark them dropped off\" only closes (no mutation)", () => {
    const cancel = between(CARD, 'data-testid="button-arrive-stay"', "</AlertDialogCancel>");
    expect(cancel).toContain("setConfirmArrive(null)");
    expect(cancel).toContain("Mark them dropped off");
    expect(cancel).not.toMatch(/mutate|mutation|doArrive/i);
  });
});

describe("Q414 End Shift dialog", () => {
  it("the title uses onBusTitle and the kept count", () => {
    const dialog = between(DRIVER, "<AlertDialog open={confirmOffDuty !== null}", "</AlertDialog>");
    expect(dialog).toContain("{onBusTitle(shownOffDutyCount.current)}");
    expect(dialog).not.toContain("${confirmOffDuty}");
  });

  it("\"Mark them dropped off\" opens the Students tab (red if removed)", () => {
    const cancel = between(DRIVER, 'data-testid="button-off-duty-stay"', "</AlertDialogCancel>");
    expect(cancel).toContain('setActiveTab("students");');
  });
});
