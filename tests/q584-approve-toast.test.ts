/**
 * Q584: the master's approve toast. Only approvalEmailSent === false (the
 * first approval's email failed) changes it; true, and an old server's reply
 * without the field, keep the toast as before. The reactivate toast stays.
 * No DB, no DOM. Each title names what turns it red.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformSync } from "esbuild";

const PANEL = readFileSync(resolve(__dirname, "..", "client/src/components/admin/MasterAdminPanel.tsx"), "utf8");

// The panel has JSX, which this unit project does not transform. So the helper's own
// source is cut out of the file, compiled with esbuild and run: the code under test
// is the code in the panel.
function loadHelper(): (reply: unknown) => { title: string; description: string } {
  const start = PANEL.indexOf("export function approveToastFor(");
  if (start < 0) throw new Error("approveToastFor is missing from the panel");
  const end = PANEL.indexOf("\n}\n", start);
  const src = PANEL.slice(start, end + 2).replace("export function", "function");
  const js = transformSync(src, { loader: "ts" }).code;
  return new Function(`${js}\nreturn approveToastFor;`)();
}
const approveToastFor = loadHelper();
const AS_TODAY = { title: "Company Approved", description: "The company account has been activated." };

describe("Q584 approve toast", () => {
  it("approvalEmailSent: false → the email-failed toast (red if the false branch is taken out)", () => {
    expect(approveToastFor({ success: true, company: {}, approvalEmailSent: false })).toEqual({
      title: "Approved, but the email failed",
      description: "The school wasn't told by email. Let them know they can sign in.",
    });
  });

  it("approvalEmailSent: true → the toast as today", () => {
    expect(approveToastFor({ success: true, company: {}, approvalEmailSent: true })).toEqual(AS_TODAY);
  });

  it("no field (approve again, or an old server) → the toast as today; also for an empty reply", () => {
    expect(approveToastFor({ success: true, company: {} })).toEqual(AS_TODAY);
    expect(approveToastFor(undefined)).toEqual(AS_TODAY);
    expect(approveToastFor(null)).toEqual(AS_TODAY);
  });

  it("the approve mutation returns the reply and its toast uses approveToastFor; the reactivate toast is unchanged", () => {
    const i = PANEL.indexOf("const approveMutation = useMutation({");
    const j = PANEL.indexOf("const rejectMutation = useMutation({");
    expect(i).toBeGreaterThanOrEqual(0);
    const approve = PANEL.slice(i, j);
    expect(approve).toContain('return await apiRequest(`/api/master-admin/companies/${companyId}/approve`, "POST");');
    expect(approve).toContain("toast(approveToastFor(reply));");
    expect(PANEL).toContain('toast({ title: "Company Reactivated", description: "The account has been reactivated." });');
  });
});
