/**
 * Q442: the master admin is warned before approving (or reactivating) a school
 * whose billing is missing, empty or 'none'. The helper is pure; the panel is
 * pinned by source (no DB, no DOM).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { needsNoPlanWarning } from "../client/src/lib/approvalWarning";

const PANEL = readFileSync(resolve(__dirname, "..", "client/src/components/admin/MasterAdminPanel.tsx"), "utf8");

function between(text: string, start: string, end: string): string {
  const i = text.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = text.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return text.slice(i, j);
}

const count = (text: string, needle: string) => text.split(needle).length - 1;
const requestFn = () => between(PANEL, "const requestApproval = (company: Company, kind: ApprovalKind) => {", "\n  };");
const confirmFn = () => between(PANEL, "const confirmNoPlan = () => {", "\n  };");
const noPlanBox = () => between(PANEL, '<AlertDialog open={noPlanOpen} onOpenChange={setNoPlanOpen}>', "</AlertDialog>");

describe("Q442 needsNoPlanWarning", () => {
  it.each([null, undefined, "", "none"])("true for %j (red if a missing / empty / 'none' billing no longer warns)", (v) => {
    expect(needsNoPlanWarning(v as string | null | undefined)).toBe(true);
  });

  it.each(["trialing", "active", "past_due", "unpaid", "canceled"])("false for %s (red if a school with billing set gets the warning)", (v) => {
    expect(needsNoPlanWarning(v)).toBe(false);
  });
});

describe("Q442 every Approve / Reactivate goes through requestApproval", () => {
  it("approveMutation.mutate( and reactivateMutation.mutate( appear only in requestApproval and confirmNoPlan (red if a button calls a mutation directly)", () => {
    expect(count(PANEL, "approveMutation.mutate(")).toBe(2);
    expect(count(PANEL, "reactivateMutation.mutate(")).toBe(2);
    for (const fn of [requestFn(), confirmFn()]) {
      expect(count(fn, "approveMutation.mutate(company.id)")).toBe(1);
      expect(count(fn, "reactivateMutation.mutate(company.id)")).toBe(1);
    }
  });

  it("all four buttons use requestApproval (red if one details-box or card button calls its mutation directly again)", () => {
    expect(PANEL).toContain('onApprove={() => requestApproval(company, "approve")}');
    expect(PANEL).toContain('onReactivate={() => requestApproval(company, "reactivate")}');
    expect(PANEL).toContain('onClick={() => { setDetailsOpen(false); requestApproval(selectedCompany, "approve"); }}');
    expect(PANEL).toContain('onClick={() => { setDetailsOpen(false); requestApproval(selectedCompany, "reactivate"); }}');
    expect(count(PANEL, "requestApproval(")).toBe(4); // the 4 buttons (the definition is "requestApproval = (")
  });
});

describe("Q442 the warning branch waits for the confirm", () => {
  it("opens the box and does not call a mutation (red if the warning branch also runs the mutation)", () => {
    const fn = requestFn();
    const branch = between(fn, "if (needsNoPlanWarning(company.billingStatus)) {", "return;");
    expect(branch).toContain("setNoPlanTarget({ company, kind });");
    expect(branch).toContain("setNoPlanOpen(true);");
    expect(branch).not.toContain(".mutate(");
    // The direct path comes only after the warning branch has returned.
    expect(fn.indexOf("return;")).toBeLessThan(fn.indexOf("approveMutation.mutate("));
  });

  it("Cancel calls no mutation, and the confirm runs the matching mutation once then closes, disabled while one runs", () => {
    const box = noPlanBox();
    const cancel = between(box, "<AlertDialogCancel", "</AlertDialogCancel>");
    expect(cancel).toContain('data-testid="button-no-plan-cancel"');
    expect(cancel).not.toMatch(/onClick|mutate/);
    const confirm = between(box, "<AlertDialogAction", "</AlertDialogAction>");
    expect(confirm).toContain('data-testid="button-no-plan-confirm"');
    expect(confirm).toContain("disabled={approveMutation.isPending || reactivateMutation.isPending}");
    expect(confirm).toContain("onClick={confirmNoPlan}");
    expect(confirmFn()).toMatch(/else reactivateMutation\.mutate\(company\.id\);\s*setNoPlanOpen\(false\);/);
  });
});

describe("Q442 wording", () => {
  it("the title, both texts and both confirm labels are exact (red if the wording changes)", () => {
    const box = noPlanBox();
    expect(box).toContain('<AlertDialogContent data-testid="dialog-no-plan-warning">');
    expect(box).toContain("<AlertDialogTitle>This school has no plan</AlertDialogTitle>");
    expect(box).toContain(
      "{noPlanTarget?.company.name} hasn't picked a plan or set up payment. If you continue, it can use the app without paying, and the app won't send it to the plans page.",
    );
    expect(box).toContain("If it paid in the last few minutes, cancel, refresh this page and check Billing again.");
    expect(box).toContain('>Cancel</AlertDialogCancel>');
    expect(box).toContain('{noPlanTarget?.kind === "reactivate" ? "Reactivate without a plan" : "Approve without a plan"}');
  });
});
