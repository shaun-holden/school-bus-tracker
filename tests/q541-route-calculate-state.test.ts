// Q519: the create-route box and the edit-route box each have their own
// "Calculating..." state, so closing one never stops or changes the other's.
// Reads client/src/pages/admin-dashboard.tsx (no browser, no database).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = readFileSync(resolve(__dirname, '..', 'client/src/pages/admin-dashboard.tsx'), 'utf8');
const body = (start: string, end: string) => {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a + start.length);
  expect(a, start).toBeGreaterThan(-1);
  expect(b, end).toBeGreaterThan(a);
  return src.slice(a, b);
};
const createFn = () => body('const calculateDurationFromStops = async', '// Route stop management functions');
const editFn = () => body('const calculateRouteDurationFromStops = async', '\n  };\n');

describe('Q519 two Calculating states', () => {
  it('both states exist', () => {
    expect(src).toContain('const [isCalculatingDuration, setIsCalculatingDuration] = useState(false);');
    expect(src).toContain('const [isCalculatingCreateDuration, setIsCalculatingCreateDuration] = useState(false);');
  });

  it('the create box turns only its own state on and off (red if both boxes share one state)', () => {
    const fn = createFn();
    expect(fn).toContain('setIsCalculatingCreateDuration(true);');
    expect(fn).toContain('setIsCalculatingCreateDuration(false);');
    expect(fn).not.toContain('setIsCalculatingDuration(');
  });

  it('the create box shows its own state', () => {
    expect(src).toMatch(/\{isCalculatingCreateDuration \? "Calculating\.\.\." :/);
    expect(src).not.toMatch(/\{isCalculatingDuration \? "Calculating\.\.\." :/);
  });

  it('the edit box turns only its own state on and off', () => {
    const fn = editFn();
    expect(fn).toContain('setIsCalculatingDuration(true);');
    expect(fn).not.toContain('setIsCalculatingCreateDuration(');
  });

  it('closing the edit box resets only the edit state', () => {
    const m = src.match(/useEffect\(\(\) => \{\s*if \(!isEditRouteDialogOpen\) \{\s*calcRunRef\.current \+= 1;\s*([^}]*)\}\s*\}, \[isEditRouteDialogOpen\]\);/);
    expect(m).not.toBeNull();
    expect(m![1]).toContain('setIsCalculatingDuration(false);');
    expect(src).not.toMatch(/setIsCalculatingCreateDuration\(false\);\s*\}\s*\}, \[isEditRouteDialogOpen\]\)/);
    expect((src.match(/setIsCalculatingCreateDuration\(/g) ?? []).length).toBe(2);
  });
});
