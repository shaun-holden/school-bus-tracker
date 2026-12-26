/**
 * Q440c: the edit-route "not saved yet" messages name the button the admin
 * actually sees ("Update Route"), not "Save". Source pins only (no DB), like q440.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ADMIN = readFileSync(resolve(__dirname, "..", "client/src/pages/admin-dashboard.tsx"), "utf8");

function between(text: string, start: string, end: string): string {
  const i = text.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = text.indexOf(end, i + start.length);
  expect(j, `missing end: ${end}`).toBeGreaterThan(i);
  return text.slice(i, j);
}

describe("Q440c Calculate messages name the Update Route button", () => {
  it('the edit-route submit button still reads "Update Route" (red if its label changes)', () => {
    const button = between(ADMIN, 'data-testid="button-submit-edit-route"', "</Button>");
    expect(button).toContain('{editRouteMutation.isPending ? "Updating..." : "Update Route"}');
  });

  it('the amber note reads "Not saved yet: tap Update Route to keep it" (red if the old note comes back)', () => {
    const note = between(ADMIN, 'data-testid="text-duration-not-saved">', "</p>");
    expect(note.slice('data-testid="text-duration-not-saved">'.length)).toBe("Not saved yet: tap Update Route to keep it");
  });

  it('the "Duration calculated" pop-up says "Tap Update Route to keep it." (red if the old pop-up text comes back)', () => {
    const calc = between(ADMIN, "const calculateRouteDurationFromStops = async (routeId: string) => {", "\n  };");
    const popup = between(calc, 'title: "Duration calculated",', "});");
    expect(popup).toContain("description: `${formatDuration(duration)}. Tap Update Route to keep it.`,");
  });

  it('neither "tap Save to keep it" nor ". Save to keep it." is left in the file', () => {
    expect(ADMIN).not.toContain("tap Save to keep it");
    expect(ADMIN).not.toContain(". Save to keep it.");
  });
});
