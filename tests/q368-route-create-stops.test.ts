import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { transformSync } from 'esbuild';

// Q368 + I1 + stops view + Q365 tidy (M1/M2). No React test harness (no
// jsdom), so these scan the source of the admin dashboard and the Getting
// Started component. prepareRouteStops is pure: it is compiled from the
// source with esbuild and run for real.
const ADMIN = readFileSync(new URL('../client/src/pages/admin-dashboard.tsx', import.meta.url), 'utf8');
const GS = readFileSync(new URL('../client/src/components/admin/GettingStarted.tsx', import.meta.url), 'utf8');

// The source from `start` up to (not including) the first `end` after it.
function between(src: string, start: string, end: string): string {
  const a = src.indexOf(start);
  expect(a, `no ${start}`).toBeGreaterThan(-1);
  const b = src.indexOf(end, a + start.length);
  expect(b, `no ${end} after ${start}`).toBeGreaterThan(a);
  return src.slice(a, b);
}

type Row = { name: string; address: string; scheduledTime: string; schoolId?: string };
function loadPrepareRouteStops(): (rows: Row[]) => { kept: Row[]; halfFilled: boolean } {
  const part = between(ADMIN, 'type RouteStopRow =', 'function RouteStopCount(');
  const js = transformSync(`${part}\nmodule.exports = { prepareRouteStops };`, { loader: 'ts', format: 'cjs' }).code;
  const mod: { exports: any } = { exports: {} };
  new Function('module', 'exports', js)(mod, mod.exports);
  return mod.exports.prepareRouteStops;
}

const CREATE = () => between(ADMIN, 'const createRouteMutation = useMutation({', '// Route edit mutation');
const MUTATION_FN = () => between(ADMIN, 'const createRouteMutation = useMutation({', 'onSuccess:');
const ON_SUCCESS = () => between(ADMIN, 'const createRouteMutation = useMutation({', 'onError:').split('onSuccess:')[1];

describe('Q368 Create New Route saves the typed stops', () => {
  it('posts each kept row to /api/routes/${route.id}/stops with its 1-based order and scheduledTime (red if the per-row stops POST is dropped)', () => {
    const fn = MUTATION_FN();
    expect(fn).toMatch(/const \{ kept: keptStops \} = prepareRouteStops\(routeStops\);/);
    expect(fn).toMatch(/for \(let i = 0; i < keptStops\.length; i\+\+\) \{/);
    expect(fn).toContain('await apiRequest(`/api/routes/${route.id}/stops`, "POST", {');
    expect(fn).toMatch(/order: i \+ 1,/);
    expect(fn).toMatch(/\.\.\.\(stop\.scheduledTime \? \{ scheduledTime: stop\.scheduledTime \} : \{\}\),/);
    expect(fn).toMatch(/\.\.\.\(stop\.schoolId \? \{ schoolId: stop\.schoolId \} : \{\}\),/);
    // One after another (awaited in the loop), never Promise.all.
    expect(fn).not.toMatch(/Promise\.all/);
    // A failure never undoes the route: it is counted.
    expect(fn).toMatch(/\} catch \{\s*stopFailures\+\+;\s*\}/);
  });

  it('the stops are posted after POST /api/routes and before the school-link loop (red if the stops loop moves after the school links)', () => {
    const fn = MUTATION_FN();
    const routeAt = fn.indexOf('apiRequest("/api/routes", "POST", routeData)');
    const stopsAt = fn.indexOf('apiRequest(`/api/routes/${route.id}/stops`, "POST"');
    const linksAt = fn.indexOf('apiRequest(`/api/routes/${route.id}/schools/${schoolId}`, "POST", {})');
    const linkedReadAt = fn.indexOf('fetch(apiUrl(`/api/routes/${route.id}/schools`)');
    expect(routeAt).toBeGreaterThan(-1);
    expect(stopsAt, 'stops after the route POST').toBeGreaterThan(routeAt);
    expect(linkedReadAt, 'school-link read after the stops').toBeGreaterThan(stopsAt);
    expect(linksAt, 'school links after the stops').toBeGreaterThan(stopsAt);
  });

  it('blank rows are skipped and a half-filled row refuses the create with a toast before POST /api/routes (red if the submit guard is removed)', () => {
    const prepare = loadPrepareRouteStops();
    const r = prepare([
      { name: 'Depot', address: '1 Yard Rd', scheduledTime: ' 06:30 ' },
      // Q361b: a blank row has no time either (a time-only row now refuses).
      { name: '', address: '', scheduledTime: '  ' },
      { name: ' Oak School Stop ', address: '2 Oak St', scheduledTime: '', schoolId: 's1' },
    ]);
    expect(r.halfFilled).toBe(false);
    expect(r.kept).toEqual([
      { name: 'Depot', address: '1 Yard Rd', scheduledTime: '06:30' },
      { name: 'Oak School Stop', address: '2 Oak St', scheduledTime: '', schoolId: 's1' },
    ]);
    expect(prepare([{ name: 'Corner', address: '  ', scheduledTime: '' }]).halfFilled).toBe(true);
    expect(prepare([{ name: '', address: '3 Elm St', scheduledTime: '' }]).halfFilled).toBe(true);
    expect(prepare([{ name: '', address: '', scheduledTime: '' }])).toEqual({ kept: [], halfFilled: false });

    // The dialog's submit checks first and returns before mutate (so before
    // POST /api/routes).
    const submit = between(ADMIN, '<form onSubmit={routeForm.handleSubmit((data) => {', 'createRouteMutation.mutate(data);');
    // Q361b: the guard keeps the result so the toast can name the row.
    expect(submit).toMatch(/const stopCheck = prepareRouteStops\(routeStops\);\s*if \(stopCheck\.halfFilled\) \{/);
    expect(submit).toContain('description: halfFilledStopMessage(stopCheck.firstHalfFilled),');
    expect(ADMIN).toContain('return "Each stop needs a name and an address";');
    expect(submit).toMatch(/variant: "destructive",\s*\}\);\s*return;\s*\}/);
  });
});

describe('I1 one honest toast after create', () => {
  it('onSuccess shows exactly one toast: the failure branch and the success branch never both run (red if the success toast follows the failure toast again)', () => {
    const s = ON_SUCCESS();
    const toasts = s.match(/toast\(\{/g) ?? [];
    expect(toasts.length).toBe(2);
    const failAt = s.indexOf('if (stopFailures > 0 || schoolLinkFailed) {');
    const elseAt = s.indexOf('} else {', failAt);
    const successAt = s.indexOf('description: `Route created successfully${durationMsg}`');
    expect(failAt).toBeGreaterThan(-1);
    expect(elseAt).toBeGreaterThan(failAt);
    expect(successAt, 'the success toast is only in the else branch').toBeGreaterThan(elseAt);
    expect(s.slice(failAt, elseAt)).toContain('variant: "destructive"');
    expect(s.slice(failAt, elseAt)).toContain('Open Edit Route to check its stops and schools.');
    expect(s.slice(failAt, elseAt)).toMatch(/failed\.push\(`\$\{stopFailures\} stop/);
    // The new route's stops key is refreshed too.
    expect(s).toMatch(/queryClient\.invalidateQueries\(\{ queryKey: \["\/api\/routes", route\.id, "stops"\] \}\);/);
  });
});

describe('Stops view in Edit Route', () => {
  it('renders the saved stops from routeStopsData sorted by order, with "—" for no time and no edit/delete buttons (red if the Saved stops list is removed)', () => {
    const view = between(ADMIN, 'data-testid="section-saved-stops"', '{/* Current Schools Section */}');
    expect(view).toContain('>Saved stops</h4>');
    expect(view).toMatch(/Array\.isArray\(routeStopsData\) && routeStopsData\.length > 0/);
    expect(view).toMatch(/\.sort\(\(a, b\) => \(Number\(a\?\.order\) \|\| 0\) - \(Number\(b\?\.order\) \|\| 0\)\)/);
    expect(view).toMatch(/\{stop\.name\}/);
    expect(view).toMatch(/\{stop\.address\}/);
    expect(view).toMatch(/\{stop\.scheduledTime \|\| "—"\}/);
    expect(view).toContain('No stops saved yet');
    expect(view).not.toMatch(/<Button|onClick=/);
    // It sits in the Edit Route dialog, fed by the existing stops query.
    expect(ADMIN.indexOf('data-testid="section-saved-stops"')).toBeGreaterThan(ADMIN.indexOf('queryKey: ["/api/routes", editingRoute?.id, "stops"]'));
  });
});

describe('Q365 tidy: lighter checklist loading (M1) and no early switch (M2)', () => {
  it('the parents query and the per-route schools queries carry refetchOnWindowFocus: false; parents runs only with the tab open (red if refetchOnWindowFocus: false is removed from the parents query)', () => {
    const parents = between(GS, 'const parentsQuery = useQuery<unknown>({', '});');
    expect(parents).toMatch(/enabled: input\.enabled && input\.tabOpen,/);
    expect(parents).toMatch(/refetchOnWindowFocus: false,/);
    const schools = between(GS, 'const routeSchoolQueries = useQueries({', '});');
    expect(schools).toMatch(/enabled: input\.enabled && \(!input\.decided \|\| input\.tabOpen\),/);
    expect(schools).toMatch(/refetchOnWindowFocus: false,/);
    // The default-tab decision no longer waits on the parents list.
    expect(between(GS, 'const loaded = input.enabled', 'return { data, loaded };')).not.toMatch(/parentsQuery/);
    // The dashboard passes the flags.
    expect(ADMIN).toMatch(/tabOpen: activeTab === "getting-started",/);
    expect(ADMIN).toMatch(/decided: gettingStartedDecided,/);
  });

  it('the default-tab effect checks the "admin already picked a tab" ref set by the Tabs onValueChange wrapper (red if the effect stops checking it)', () => {
    const wrapper = between(ADMIN, 'const handleTabChange = (value: string) => {', '};');
    expect(wrapper).toMatch(/adminPickedTab\.current = true;/);
    expect(wrapper).toMatch(/setActiveTab\(value\);/);
    expect(ADMIN).toContain('<Tabs value={activeTab} onValueChange={handleTabChange} className="w-full">');
    const effect = between(ADMIN, 'const gettingStartedTabDecided = useRef(false);', '}, [showGettingStarted');
    const pickedAt = effect.indexOf('if (adminPickedTab.current) return;');
    const switchAt = effect.indexOf('setActiveTab("getting-started")');
    expect(pickedAt).toBeGreaterThan(-1);
    expect(switchAt).toBeGreaterThan(pickedAt);
  });
});
