/**
 * Q401: Leave homebase on a run that doesn't match the school-zone time of day
 * asks first (ask, never block). Source pins on RunView.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const RUN = readFileSync(resolve(__dirname, "..", "client/src/components/driver/RunView.tsx"), "utf8");

function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

const dialog = () => between(RUN, "<AlertDialog open={confirmRun !== null}", "</AlertDialog>");

describe("Q401 run-time confirm", () => {
  it("the expected run is the server's school-zone answer from the trip read", () => {
    expect(RUN).toContain("const expectedRun = currentRunOf(tripData);");
    expect(RUN).toContain("const [confirmRun, setConfirmRun] = useState<RunKind | null>(null);");
  });

  it("Leave homebase compares the run with the expected run before starting (red if it starts straight away)", () => {
    const button = between(RUN, "<Button", 'data-testid="button-leave-homebase"');
    const leave = button.slice(button.lastIndexOf("<Button"));
    expect(leave).toContain("onClick={() => (run !== expectedRun ? setConfirmRun(run) : startTrip.mutate(run))}");
    expect(leave).not.toContain("onClick={() => startTrip.mutate(run)}");
  });

  it("the title uses runWord and the shown run (red if it reads confirmRun directly, which flips during the fade-out)", () => {
    expect(dialog()).toContain('data-testid="dialog-run-time"');
    expect(dialog()).toContain("{`It's ${runWord(expectedRun)}. Start the ${runWord(shownRun.current)} run?`}");
    expect(dialog()).not.toContain('confirmRun === "am"');
    expect(RUN).toContain('const runWord = (r: RunKind) => (r === "am" ? "morning" : "afternoon");');
  });

  it("the expected-run action switches the run, then starts it (red if pickRun is dropped)", () => {
    const action = between(dialog(), 'data-testid="button-run-time-expected"', "</AlertDialogAction>");
    const pick = action.indexOf("pickRun(expectedRun);");
    expect(pick).toBeGreaterThan(0);
    expect(pick).toBeLessThan(action.indexOf("startTrip.mutate(expectedRun);"));
    expect(action).toContain("setConfirmRun(null);");
    expect(action).toContain("Start {runWord(expectedRun)} run");
  });

  it("the chosen-run action starts the chosen run, never the expected one", () => {
    const action = between(dialog(), 'data-testid="button-run-time-chosen"', "</AlertDialogAction>");
    expect(action).toContain("if (confirmRun) startTrip.mutate(confirmRun);");
    expect(action).not.toContain("expectedRun");
    expect(action).not.toContain("pickRun(");
    expect(action).toContain("setConfirmRun(null);");
  });

  it("closing the dialog any other way starts nothing", () => {
    expect(dialog()).toContain("onOpenChange={(open) => { if (!open) setConfirmRun(null); }}");
    const cancel = between(dialog(), "<AlertDialogCancel", "</AlertDialogCancel>");
    expect(cancel).not.toMatch(/mutate|pickRun/);
    expect(dialog().match(/startTrip\.mutate\(/g)?.length).toBe(2);
  });
});
