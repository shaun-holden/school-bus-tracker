import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { transformSync } from 'esbuild';

// Q361b + Q375b: small screen fixes (route create, take-over wording, No bus
// days) and the docs. No React test harness (no jsdom), so these scan the
// source; the route-stop rules are pure and are compiled from the source with
// esbuild and run for real (the q368 pattern).
const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const ADMIN = read('client/src/pages/admin-dashboard.tsx');
const DRIVER = read('client/src/pages/driver-dashboard.tsx');
const PANEL = read('client/src/components/admin/RouteSkipsPanel.tsx');
const README = read('README.md');
const STAGING = read('STAGING.md');

function between(src: string, start: string, end: string): string {
  const a = src.indexOf(start);
  expect(a, `no ${start}`).toBeGreaterThan(-1);
  const b = src.indexOf(end, a + start.length);
  expect(b, `no ${end} after ${start}`).toBeGreaterThan(a);
  return src.slice(a, b);
}

type Row = { name: string; address: string; scheduledTime: string; schoolId?: string };
type Rules = {
  prepareRouteStops: (rows: Row[]) => { kept: Row[]; halfFilled: boolean; firstHalfFilled?: Row };
  halfFilledStopMessage: (row?: Row) => string;
};
function loadRules(): Rules {
  const part = between(ADMIN, 'type RouteStopRow =', 'function RouteStopCount(');
  const js = transformSync(`${part}\nmodule.exports = { prepareRouteStops, halfFilledStopMessage };`, { loader: 'ts', format: 'cjs' }).code;
  const mod: { exports: any } = { exports: {} };
  new Function('module', 'exports', js)(mod, mod.exports);
  return mod.exports;
}

describe('Q361b Create New Route', () => {
  it('a row with only a time refuses the create instead of being dropped (red if a time-only row is skipped silently again)', () => {
    const { prepareRouteStops } = loadRules();
    const r = prepareRouteStops([
      { name: 'Depot', address: '1 Yard Rd', scheduledTime: '06:30' },
      { name: '', address: '', scheduledTime: '07:15' },
    ]);
    expect(r.halfFilled).toBe(true);
    expect(r.firstHalfFilled).toEqual({ name: '', address: '', scheduledTime: '07:15' });
    // A truly blank row (whitespace only) is still skipped.
    expect(prepareRouteStops([{ name: ' ', address: '', scheduledTime: ' ' }])).toEqual({ kept: [], halfFilled: false });
  });

  it('a school-filled stop with no saved address names the school in the toast (red if the toast stops naming it)', () => {
    const { prepareRouteStops, halfFilledStopMessage } = loadRules();
    const r = prepareRouteStops([
      { name: 'Oak Elementary', address: '', scheduledTime: '', schoolId: 's1' },
      { name: 'Corner', address: '', scheduledTime: '' },
    ]);
    expect(halfFilledStopMessage(r.firstHalfFilled)).toBe('Oak Elementary has no saved address. Type one into its stop.');
    // Not from a school, or no row: the general text.
    expect(halfFilledStopMessage({ name: 'Corner', address: '', scheduledTime: '' })).toBe('Each stop needs a name and an address');
    expect(halfFilledStopMessage({ name: '', address: '', scheduledTime: '07:00' })).toBe('Each stop needs a name and an address');
    expect(halfFilledStopMessage(undefined)).toBe('Each stop needs a name and an address');
    // The submit guard uses it.
    const submit = between(ADMIN, '<form onSubmit={routeForm.handleSubmit((data) => {', 'createRouteMutation.mutate(data);');
    expect(submit).toContain('description: halfFilledStopMessage(stopCheck.firstHalfFilled),');
  });

  it('Saved stops are numbered 1, 2, 3 by list position after sorting by order (red if the number shows stop.order again)', () => {
    const view = between(ADMIN, 'data-testid="section-saved-stops"', '{/* Current Schools Section */}');
    expect(view).toMatch(/\.sort\(\(a, b\) => \(Number\(a\?\.order\) \|\| 0\) - \(Number\(b\?\.order\) \|\| 0\)\)\s*\.map\(\(stop: any, index: number\) => \(/);
    expect(view).toMatch(/\{index \+ 1\}/);
    expect(view).not.toMatch(/\{stop\.order\}/);
  });
});

describe('Q361b take-over wording', () => {
  it('checking in another driver says families will message the driver being checked in; the self case keeps its text (red if the self text shows for another driver)', () => {
    const dialog = between(DRIVER, '<AlertDialog open={!!routeTakeover}', '</AlertDialog>');
    const other = "Families on this route will message the driver you're checking in until the route is moved back.";
    const self = 'families will message you until the route is moved back.';
    const condAt = dialog.indexOf('routeTakeover && routeTakeover.data.driverId !== (user as any)?.id');
    const otherAt = dialog.indexOf(other);
    const elseAt = dialog.indexOf(':', otherAt + other.length);
    const selfAt = dialog.indexOf(self);
    expect(condAt).toBeGreaterThan(-1);
    expect(otherAt, 'the other-driver text is the true branch').toBeGreaterThan(condAt);
    expect(selfAt, 'the self text is only in the false branch').toBeGreaterThan(elseAt);
    expect(dialog.slice(condAt, otherAt)).toMatch(/\?\s*"$/);
  });
});

describe('Q375b No bus days panel', () => {
  it('a hint under the reason field says families see it (red if the hint is removed)', () => {
    const reason = between(PANEL, '<Label htmlFor="route-skip-reason">', '</div>');
    expect(reason).toContain('placeholder="For example, Winter break"');
    expect(reason).toContain("Families see this. Don't include names.");
  });

  it('an unscoped master admin sees "Open a school first to add no bus days." instead of the form (red if the form shows for an unscoped master)', () => {
    expect(PANEL).toMatch(/const noSchool = \(user as any\)\?\.role === "master_admin" && !\(user as any\)\?\._masterAdminImpersonating;/);
    const branch = between(PANEL, '{noSchool ? (', '<form');
    expect(branch).toContain('Open a school first to add no bus days.');
    expect(branch).toMatch(/\) : \(\s*$/);
  });
});

describe('Q361 docs', () => {
  it('no VITE_-prefixed publishable key name is left in README.md or STAGING.md (red if it comes back)', () => {
    for (const [name, doc] of Object.entries({ README, STAGING })) {
      expect(doc, name).not.toMatch(/VITE_STRIPE_PUBLISHABLE/);
      expect(doc, name).toContain('`STRIPE_PUBLISHABLE_KEY`');
    }
  });
});
