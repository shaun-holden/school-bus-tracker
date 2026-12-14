import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { transformSync } from 'esbuild';

// Q365 Getting Started checklist, Q366 time-zone setting, Q367 labelled
// assign buttons. Vitest here has no JSX transform, so the component file
// can't be imported. Its done-rules sit in a marked, import-free "pure
// rules" part: the test compiles that part with esbuild and runs the real
// functions. The dashboard wiring is checked by scanning the source.
const ADMIN = readFileSync(new URL('../client/src/pages/admin-dashboard.tsx', import.meta.url), 'utf8');
const GS = readFileSync(new URL('../client/src/components/admin/GettingStarted.tsx', import.meta.url), 'utf8');

type GettingStartedData = {
  timezone?: string | null;
  timezoneChecked: boolean;
  homebaseAddress?: string | null;
  schoolCount: number;
  busCount: number;
  activeRoutes: ReadonlyArray<{ id: string; driverId?: string | null }>;
  routeSchoolCounts: Readonly<Record<string, number | undefined>>;
  driverIds: readonly string[];
  activeStudentCount: number;
  linkedParentCount: number;
};
type Step = { n: number; title: string; text: string; tab: string; goLabel: string; optional?: boolean };

const PURE_START = '// --- Q365 pure rules: start';
const PURE_END = '// --- Q365 pure rules: end ---';
const rules = (() => {
  const a = GS.indexOf(PURE_START);
  const b = GS.indexOf(PURE_END);
  if (a < 0 || b < a) throw new Error('pure-rules markers missing in GettingStarted.tsx');
  const part = GS.slice(a, b);
  // The part must stand alone: no import is used in it.
  if (/\bimport\b/.test(part.replace(/^\/\/.*$/gm, ''))) throw new Error('the pure-rules part uses an import');
  const js = transformSync(part, { loader: 'ts', format: 'cjs' }).code;
  const mod = { exports: {} as Record<string, unknown> };
  new Function('module', 'exports', js)(mod, mod.exports);
  return mod.exports as {
    GETTING_STARTED_STEPS: readonly Step[];
    stepDone: (n: number, d: GettingStartedData) => boolean;
    doneCount: (d: GettingStartedData) => number;
    requiredStepsDone: (d: GettingStartedData) => boolean;
    DEFAULT_TIMEZONE: string;
  };
})();
const { GETTING_STARTED_STEPS, stepDone, doneCount, requiredStepsDone, DEFAULT_TIMEZONE } = rules;

function between(src: string, start: string, end: string): string {
  const a = src.indexOf(start);
  expect(a, `no ${start}`).toBeGreaterThan(-1);
  const b = src.indexOf(end, a + start.length);
  expect(b, `no ${end} after ${start}`).toBeGreaterThan(a);
  return src.slice(a, b);
}

// A school with every step done.
const ALL_DONE: GettingStartedData = {
  timezone: 'America/Chicago',
  timezoneChecked: false,
  homebaseAddress: '1 Depot Rd',
  schoolCount: 2,
  busCount: 1,
  activeRoutes: [{ id: 'r1', driverId: 'd1' }, { id: 'r2', driverId: null }],
  routeSchoolCounts: { r1: 1, r2: 2 },
  driverIds: ['d1'],
  activeStudentCount: 3,
  linkedParentCount: 1,
};
const EMPTY: GettingStartedData = {
  timezone: DEFAULT_TIMEZONE,
  timezoneChecked: false,
  homebaseAddress: null,
  schoolCount: 0,
  busCount: 0,
  activeRoutes: [],
  routeSchoolCounts: {},
  driverIds: [],
  activeStudentCount: 0,
  linkedParentCount: 0,
};

describe('Q365 Getting Started steps', () => {
  it('the 11 steps exist in order with their titles, and each Go button names the right tab value (red if a step is dropped, moved or sent to the wrong tab)', () => {
    expect(GETTING_STARTED_STEPS.map((s) => [s.n, s.title, s.tab])).toEqual([
      [1, 'Set your time zone', 'fleet'],
      [2, 'Set your homebase / depot address', 'fleet'],
      [3, 'Add your schools', 'students'],
      [4, 'Add a bus', 'fleet'],
      [5, 'Create a route', 'routes'],
      [6, 'Check each route lists its schools', 'routes'],
      [7, 'Invite your driver', 'drivers'],
      [8, 'Add students', 'students'],
      [9, 'Give each driver a route and a bus', 'drivers'],
      [10, 'Send each family its own link code', 'students'],
      [11, 'Optional: try a test run', 'notifications'],
    ]);
    expect(GETTING_STARTED_STEPS.filter((s) => s.optional).map((s) => s.n)).toEqual([11]);
    expect(GETTING_STARTED_STEPS.find((s) => s.n === 7)!.text).toMatch(/as Driver \(not Administrator\)/);
    expect(GETTING_STARTED_STEPS.find((s) => s.n === 10)!.text).toMatch(/privately, never in a group message/);
    // Every tab a Go button names is a real dashboard tab.
    for (const s of GETTING_STARTED_STEPS) {
      expect(ADMIN, `tab ${s.tab}`).toContain(`<TabsTrigger value="${s.tab}"`);
    }
    // The Go button switches with the dashboard's own setActiveTab.
    expect(GS).toMatch(/onClick=\{\(\) => onGo\(step\.tab\)\}/);
    expect(ADMIN).toMatch(/<GettingStarted data=\{gettingStarted\.data\} onGo=\{setActiveTab\} \/>/);
  });

  it('done-rules: no school → step 3 not done (red if the school count is ignored)', () => {
    expect(stepDone(3, ALL_DONE)).toBe(true);
    expect(stepDone(3, { ...ALL_DONE, schoolCount: 0 })).toBe(false);
  });

  it('done-rules: a route with no schools → step 6 not done; no route at all → not done; a still-loading route → not done (red if step 6 ignores routes with no schools)', () => {
    expect(stepDone(6, ALL_DONE)).toBe(true);
    expect(stepDone(6, { ...ALL_DONE, routeSchoolCounts: { r1: 1, r2: 0 } })).toBe(false);
    expect(stepDone(6, { ...ALL_DONE, routeSchoolCounts: { r1: 1 } })).toBe(false);
    expect(stepDone(6, { ...ALL_DONE, activeRoutes: [] })).toBe(false);
  });

  it('done-rules: a driver without a route → step 9 not done (red if any route driver counts, or none is needed)', () => {
    expect(stepDone(9, ALL_DONE)).toBe(true);
    expect(stepDone(9, { ...ALL_DONE, activeRoutes: [{ id: 'r1', driverId: null }], routeSchoolCounts: { r1: 1 } })).toBe(false);
    // A route whose driver is not an active driver (archived) doesn't count.
    expect(stepDone(9, { ...ALL_DONE, activeRoutes: [{ id: 'r1', driverId: 'gone' }], routeSchoolCounts: { r1: 1 } })).toBe(false);
  });

  it('done-rules: time zone is done when saved once here or not the default; homebase, bus, route, driver, students, parents by count; step 11 never counts', () => {
    expect(stepDone(1, EMPTY)).toBe(false);
    expect(stepDone(1, { ...EMPTY, timezoneChecked: true })).toBe(true);
    expect(stepDone(1, { ...EMPTY, timezone: 'America/Denver' })).toBe(true);
    expect(stepDone(2, { ...ALL_DONE, homebaseAddress: '  ' })).toBe(false);
    expect(stepDone(4, { ...ALL_DONE, busCount: 0 })).toBe(false);
    expect(stepDone(5, { ...ALL_DONE, activeRoutes: [] })).toBe(false);
    expect(stepDone(7, { ...ALL_DONE, driverIds: [] })).toBe(false);
    expect(stepDone(8, { ...ALL_DONE, activeStudentCount: 0 })).toBe(false);
    expect(stepDone(10, { ...ALL_DONE, linkedParentCount: 0 })).toBe(false);
    expect(stepDone(11, ALL_DONE)).toBe(false);
    expect(doneCount(ALL_DONE)).toBe(10);
    expect(doneCount(EMPTY)).toBe(0);
    expect(GS).toMatch(/\{done\} of \{COUNTED_STEP_COUNT\} steps done/);
  });

  it('the default tab: Getting Started while any of steps 1-8 is not done; steps 9-10 do not hold it (red if the rule changes)', () => {
    expect(requiredStepsDone(ALL_DONE)).toBe(true);
    expect(requiredStepsDone({ ...ALL_DONE, linkedParentCount: 0, activeRoutes: [{ id: 'r1', driverId: null }], routeSchoolCounts: { r1: 1 } })).toBe(true);
    expect(requiredStepsDone({ ...ALL_DONE, activeStudentCount: 0 })).toBe(false);
    const effect = between(ADMIN, 'const gettingStartedTabDecided = useRef(false);', '}, [showGettingStarted');
    expect(effect).toMatch(/if \(!requiredStepsDone\(gettingStarted\.data\)\) setActiveTab\("getting-started"\);/);
    expect(effect).toMatch(/gettingStarted\.loaded/);
  });

  it('the dashboard renders the Getting Started tab FIRST and hides it for an unscoped master (red if it moves or shows for a master with no school)', () => {
    expect(ADMIN).toMatch(/const showGettingStarted = !!user && !\(user\?\.role === "master_admin" && !isImpersonating\);/);
    const list = between(ADMIN, '<TabsList', '</TabsList>');
    // The first trigger line inside the list is the Getting Started one.
    const firstTriggerLine = list.split('\n').find((l) => l.includes('<TabsTrigger'))!.trim();
    expect(firstTriggerLine).toBe('{showGettingStarted && <TabsTrigger value="getting-started">Getting Started</TabsTrigger>}');
    expect(ADMIN).toMatch(/\{showGettingStarted && \(\s*<TabsContent value="getting-started">/);
  });

  it('no data beyond counts: the checklist reads no names or emails', () => {
    const render = GS.slice(GS.indexOf('export function GettingStarted('));
    expect(render).not.toMatch(/firstName|lastName|email|\.name\b/);
  });
});

describe('Q366 time-zone setting', () => {
  it('the time-zone save sends only { timezone } to /api/my-company; the homebase save sends only { homebaseAddress } (red if either sends the other field)', () => {
    const tz = between(ADMIN, 'const updateTimezoneMutation = useMutation({', 'onSuccess:');
    expect(tz).toMatch(/apiRequest\("\/api\/my-company", "PATCH", \{ timezone \}\)/);
    expect(tz).not.toMatch(/homebaseAddress/);
    const hb = between(ADMIN, 'const updateHomebaseMutation = useMutation({', 'onSuccess:');
    expect(hb).toMatch(/apiRequest\("\/api\/my-company", "PATCH", \{ homebaseAddress \}\)/);
    expect(hb).not.toMatch(/timezone/);
  });

  it('US zones first then "Other…", the current zone shown, saving marks step 1 checked, a 400 shows its message', () => {
    const zones = between(ADMIN, 'const US_TIME_ZONES', '];');
    const order = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'];
    const at = order.map((z) => zones.indexOf(`"${z}"`));
    expect(at.every((i) => i > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const card = between(ADMIN, 'function TimeZoneSetting(', '// Component to display route stop count');
    expect(card).toMatch(/<SelectItem value=\{OTHER_TIME_ZONE\}>Other…<\/SelectItem>/);
    expect(card).toMatch(/Current: /);
    const save = between(ADMIN, 'const updateTimezoneMutation = useMutation({', '// Change user role mutation');
    expect(save).toMatch(/markTimezoneChecked\(/);
    expect(save).toMatch(/friendlyErrorText\(error, "Failed to update time zone"\)/);
    // The Time zone card sits next to the Homebase card in Fleet Management.
    const fleet = between(ADMIN, '<TabsContent value="fleet">', '{/* Fleet Overview Cards */}');
    expect(fleet).toMatch(/Homebase \/ Depot Address/);
    expect(fleet).toMatch(/<TimeZoneSetting/);
  });
});

describe('Q367 labelled assign buttons', () => {
  it('the Assign Route and Assign Bus buttons on each driver row carry an aria-label and a visible label (red if the aria-label is removed)', () => {
    const route = between(ADMIN, 'data-testid={`button-assign-route-${driver.id}`}', '</Button>');
    expect(route).toMatch(/aria-label="Assign route"/);
    expect(route).toMatch(/\n\s*Route\n/);
    const bus = between(ADMIN, 'data-testid={`button-assign-bus-${driver.id}`}', '</Button>');
    expect(bus).toMatch(/aria-label="Assign bus"/);
    expect(bus).toMatch(/\n\s*Bus\n/);
  });
});
