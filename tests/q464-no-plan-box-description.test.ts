/**
 * Q464: in the "This school has no plan" box (Q442), both paragraphs sit inside
 * the one AlertDialogDescription, so screen readers announce the whole warning.
 * asChild puts the description on a <div> holding two <p> (a <p> inside a <p>
 * is not valid). Source pins only, like q442.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const PANEL = readFileSync(resolve(__dirname, "..", "client/src/components/admin/MasterAdminPanel.tsx"), "utf8");

function between(text: string, start: string, end: string): string {
  const i = text.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = text.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return text.slice(i, j + end.length);
}

const TEXT1 = "hasn't picked a plan or set up payment.";
const TEXT2 = "If it paid in the last few minutes, cancel, refresh this page and check Billing again.";

const box = () => between(PANEL, '<AlertDialogContent data-testid="dialog-no-plan-warning">', "</AlertDialogContent>");
const description = () => between(box(), "<AlertDialogDescription", "</AlertDialogDescription>");

describe("Q464 the no-plan box has one description holding both paragraphs", () => {
  it("both texts stand inside the same AlertDialogDescription (red if the second paragraph moves out again)", () => {
    const b = box();
    expect(b.split("<AlertDialogDescription").length - 1).toBe(1);
    const d = description();
    expect(d).toContain(TEXT1);
    expect(d).toContain(TEXT2);
  });

  it("the description uses asChild around a <div> of two <p> (red if asChild is removed)", () => {
    const d = description();
    expect(d).toMatch(/^<AlertDialogDescription asChild>\s*<div className="space-y-2">/);
    expect(d.split("<p>").length - 1).toBe(2);
  });

  it("no paragraph of the box is outside the description", () => {
    const b = box();
    const d = description();
    const outside = b.replace(d, "");
    expect(outside).not.toMatch(/<p[\s>]/);
    expect(outside).not.toContain(TEXT2);
    expect(outside).not.toContain(TEXT1);
  });
});
