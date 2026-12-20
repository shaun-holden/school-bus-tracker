/**
 * Q436 (READER's Q422 follow-up): the Arrived warning's "Mark them dropped off"
 * reaches RunView through ChildCheckCard's onStay prop (no root click catch), and
 * ChildCheckCard's kept count is written when the dialog opens, never during render.
 * Source pins only (no DB).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const CARD = src("client/src/components/driver/ChildCheckCard.tsx");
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

describe("Q436 ChildCheckCard onStay prop", () => {
  it("the prop is optional and destructured", () => {
    expect(CARD).toContain("onStay?: () => void;");
    expect(CARD).toMatch(/export function ChildCheckCard\(\{[^}]*\bonStay\b[^}]*\}: ChildCheckCardProps\)/);
  });

  it('"Mark them dropped off" closes the dialog, then calls onStay (red if the call is removed)', () => {
    const stay = between(CARD, 'data-testid="button-arrive-stay"', "</AlertDialogCancel>");
    const close = stay.indexOf("setConfirmArrive(null);");
    const call = stay.indexOf("onStay?.();");
    expect(close).toBeGreaterThan(0);
    expect(call).toBeGreaterThan(close);
    expect(stay).not.toMatch(/mutate|mutation|doArrive/i);
  });

  it("RunView passes showChildList as onStay; the dashboard's no-route card passes none", () => {
    expect(between(RUN, "<ChildCheckCard", "/>")).toContain("onStay={showChildList}");
    expect(RUN).not.toContain("closest(");
    expect(RUN).not.toContain("onChildCheckClick");
    expect(between(DRIVER, "<ChildCheckCard", "/>")).not.toContain("onStay");
  });
});

describe("Q436 the kept arrive count is set when the dialog opens", () => {
  it("no render-time write of shownArriveCount is left (red if it comes back)", () => {
    expect(topLevelWrites(CARD, "shownArriveCount")).toEqual([]);
    expect(CARD).not.toContain("if (confirmArrive !== null) shownArriveCount.current = confirmArrive;");
  });

  it("the setter writes the count before opening; arriveHomebase opens through it", () => {
    const setter = between(CARD, "const setConfirmArrive = (n: number | null) => {", "\n  };");
    const write = setter.indexOf("if (n !== null) shownArriveCount.current = n;");
    expect(write).toBeGreaterThan(0);
    expect(setter.indexOf("setConfirmArriveState(n);")).toBeGreaterThan(write);
    expect(CARD).toContain("const [confirmArrive, setConfirmArriveState] = useState<number | null>(null);");
    expect(between(CARD, "const arriveHomebase = () =>", ";\n")).toContain("setConfirmArrive(stillOnBus)");
  });
});
