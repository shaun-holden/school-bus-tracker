// Q405 source guard (no DB): server/routes.ts derives every school zone with
// companyZone (server/tripDay.ts), so a blank or unknown stored zone is UTC
// everywhere. The raw `timezone || 'UTC'` form (which passes a bad zone on to
// Postgres) must not come back.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const ROUTES = fs.readFileSync(path.resolve(__dirname, '..', 'server', 'routes.ts'), 'utf8');

describe('Q405 routes.ts zone sites', () => {
  it("has no raw `timezone || 'UTC'` or `?? 'UTC'` fallback left (red if a site goes back to the raw form)", () => {
    const raw = ROUTES.split('\n')
      .map((line, i) => ({ line, n: i + 1 }))
      .filter(({ line }) => /\|\|\s*['"]UTC['"]|\?\?\s*['"]UTC['"]/.test(line));
    expect(raw.map(({ n, line }) => `${n}: ${line.trim()}`)).toEqual([]);
  });

  it('derives zones with companyZone (red if the import is dropped)', () => {
    expect(ROUTES).toMatch(/import \{[^}]*\bcompanyZone\b[^}]*\} from "\.\/tripDay"/);
    expect((ROUTES.match(/companyZone\(/g) ?? []).length).toBeGreaterThanOrEqual(28);
  });
});
