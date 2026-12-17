import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { transformSync } from 'esbuild';
import { backButtonAction } from '../client/src/lib/pushRoutes';
import { shouldResumeDriverView, parseStoredView, type StoredView } from '../client/src/lib/driverView';

// Q384 (stay in Driver view), Q386c (driver first name on the parent map),
// Q388 (Edit Route stays open). Pure helpers run for real; the .tsx parts are
// source scans (no JSX transform in the unit project), and the map's pure
// driverLabel is compiled from its source with esbuild.
const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const APP = read('client/src/App.tsx');
const AUTH = read('client/src/hooks/use-auth.ts');
const DRIVER = read('client/src/pages/driver-dashboard.tsx');
const ADMIN = read('client/src/pages/admin-dashboard.tsx');
const MAP = read('client/src/components/shared/BusTrackingMap.tsx');
const CARD = read('client/src/components/parent/LiveTrackingCard.tsx');

function between(src: string, start: string, end: string): string {
  const a = src.indexOf(start);
  expect(a, `no ${start}`).toBeGreaterThan(-1);
  const b = src.indexOf(end, a + start.length);
  expect(b, `no ${end} after ${start}`).toBeGreaterThan(a);
  return src.slice(a, b);
}

describe('Q384 backButtonAction: the driver screen never goes back', () => {
  it('on /driver → minimize for a driver, even when it can go back (red if the /driver rule is dropped)', () => {
    // Q384b: the rule now takes the role (only driver and driver_admin).
    expect(backButtonAction(true, '/driver', 'driver')).toBe('minimize');
    expect(backButtonAction(false, '/driver', 'driver')).toBe('minimize');
  });

  it('elsewhere, and on /driver/password-setup (exact match), as before', () => {
    expect(backButtonAction(true, '/')).toBe('back');
    expect(backButtonAction(false, '/')).toBe('minimize');
    expect(backButtonAction(true, '/driver/password-setup')).toBe('back');
    expect(backButtonAction(true)).toBe('back');
    expect(backButtonAction(false)).toBe('minimize');
  });

  it('App.tsx passes the path read at event time', () => {
    // Q384b: and the role, from a ref.
    expect(APP).toContain('backButtonAction(canGoBack, window.location.pathname, backRoleRef.current)');
  });
});

describe('Q384 last view: a Driver + Admin on duty comes back to Driver view', () => {
  const ACTIVE = { companyStatus: 'approved', companyIsActive: true };
  const DA = { id: 'u1', role: 'driver_admin', isOnDuty: true, ...ACTIVE };
  const DRIVER_VIEW: StoredView = { userId: 'u1', view: 'driver' };

  it('driver_admin + on duty + stored "driver" for this user at / → redirect', () => {
    expect(shouldResumeDriverView(DA, '/', DRIVER_VIEW)).toBe(true);
  });

  it('off duty → stays (red if the on-duty check is dropped)', () => {
    expect(shouldResumeDriverView({ ...DA, isOnDuty: false }, '/', DRIVER_VIEW)).toBe(false);
    expect(shouldResumeDriverView({ ...DA, isOnDuty: undefined }, '/', DRIVER_VIEW)).toBe(false);
  });

  it('stored "admin", nothing stored, or another user id → stays (red if the view or user check is dropped)', () => {
    expect(shouldResumeDriverView(DA, '/', { userId: 'u1', view: 'admin' })).toBe(false);
    expect(shouldResumeDriverView(DA, '/', null)).toBe(false);
    expect(shouldResumeDriverView(DA, '/', { userId: 'u2', view: 'driver' })).toBe(false);
  });

  it('not on / → no redirect', () => {
    expect(shouldResumeDriverView(DA, '/driver', DRIVER_VIEW)).toBe(false);
    expect(shouldResumeDriverView(DA, '/account', DRIVER_VIEW)).toBe(false);
  });

  it.each(['driver', 'admin', 'parent', 'master_admin'])('role %s → never redirected (red if the role check is dropped)', (role) => {
    expect(shouldResumeDriverView({ ...DA, role }, '/', DRIVER_VIEW)).toBe(false);
  });

  it('a driver_admin of a school that is not active → never redirected', () => {
    expect(shouldResumeDriverView({ ...DA, companyStatus: 'pending' }, '/', DRIVER_VIEW)).toBe(false);
  });

  it('parseStoredView: a malformed value counts as nothing stored', () => {
    expect(parseStoredView(JSON.stringify({ userId: 'u1', view: 'driver' }))).toEqual(DRIVER_VIEW);
    expect(parseStoredView('driver')).toBeNull();
    expect(parseStoredView(JSON.stringify({ userId: 1, view: 'driver' }))).toBeNull();
    expect(parseStoredView(JSON.stringify({ userId: 'u1', view: 'parent' }))).toBeNull();
    expect(parseStoredView(null)).toBeNull();
  });

  it('App.tsx stores "driver" on /driver for a driver_admin and redirects with replace before the Switch', () => {
    expect(APP).toContain("if (location === '/driver' && user?.role === 'driver_admin' && user?.id != null) {");
    expect(APP).toContain("writeLastView(user.id, 'driver');");
    const redirectAt = APP.indexOf('if (shouldResumeDriverView(user, location, readLastView())) {');
    expect(redirectAt).toBeGreaterThan(APP.indexOf('if (isLoading) {'));
    expect(redirectAt).toBeLessThan(APP.indexOf('<Switch>'));
    expect(APP).toContain('return <Redirect to="/driver" replace />;');
  });

  it('App.tsx never stores "admin" (only the Admin view click does)', () => {
    expect(APP).not.toMatch(/writeLastView\([^)]*'admin'\)/);
    expect(DRIVER).toContain("writeLastView((user as any).id, 'admin');");
  });

  it('logout clears the stored view in its finally block (red if the clear is dropped)', () => {
    const fin = between(AUTH, '} finally {\n          await clearNativePushAfterLogout(token, loggedOut);', '}),');
    expect(fin).toContain('clearLastView();');
  });
});

describe('Q384 Admin view asks first while on duty', () => {
  it('the header switch runs handleAdminViewClick, which stops the link and opens the confirm only on duty (red if the confirm is dropped)', () => {
    expect(DRIVER).toContain('data-testid="button-admin-view" onClick={handleAdminViewClick}>');
    const handler = between(DRIVER, 'const handleAdminViewClick = (event: React.MouseEvent) => {', '\n  };');
    expect(handler).toMatch(/if \(isOnDuty\) \{\s*event\.preventDefault\(\);\s*setConfirmAdminView\(true\);\s*return;\s*\}/);
  });

  it('the confirm text and its two buttons, Stay in Driver view first', () => {
    const dialog = between(DRIVER, '<AlertDialog open={confirmAdminView}', '</AlertDialog>');
    expect(dialog).toContain("You're on duty. Your bus location stops updating while you're in Admin view.");
    const stay = dialog.indexOf('Stay in Driver view');
    const sw = dialog.indexOf('Switch anyway');
    expect(stay).toBeGreaterThan(-1);
    expect(sw).toBeGreaterThan(stay);
    expect(dialog).toContain('<AlertDialogCancel data-testid="button-stay-driver-view">Stay in Driver view</AlertDialogCancel>');
    expect(dialog).toContain('onClick={goToAdminView}');
  });
});

describe('Q386c the parent map shows the driver first name', () => {
  type Bus = { driverName?: string | null; driverId?: string | null };
  type Driver = { id: string; firstName?: string; lastName?: string };
  function loadDriverLabel(): (bus: Bus, drivers: Driver[]) => string {
    const part = between(MAP, 'interface DriverData {', 'interface BusTrackingMapProps {');
    const js = transformSync(`${part}\nmodule.exports = { driverLabel };`, { loader: 'ts', format: 'cjs' }).code;
    const mod: { exports: any } = { exports: {} };
    new Function('module', 'exports', js)(mod, mod.exports);
    return mod.exports.driverLabel;
  }
  const driverLabel = loadDriverLabel();
  const DRIVERS = [{ id: 'd1', firstName: 'Listfirst', lastName: 'Listlast' }];

  it('a non-empty driverName wins over the driverId lookup (red if driverName is ignored)', () => {
    expect(driverLabel({ driverName: 'Passedname', driverId: 'd1' }, DRIVERS)).toBe('Passedname');
    expect(driverLabel({ driverName: 'Passedname' }, [])).toBe('Passedname');
  });

  it('no name → the driverId lookup as before; both missing → "Unassigned"', () => {
    expect(driverLabel({ driverName: '  ', driverId: 'd1' }, DRIVERS)).toBe('Listfirst Listlast');
    expect(driverLabel({ driverName: null, driverId: 'd9' }, DRIVERS)).toBe('Unknown');
    expect(driverLabel({}, DRIVERS)).toBe('Unassigned');
    expect(driverLabel({ driverName: null, driverId: null }, [])).toBe('Unassigned');
  });

  it('the map popup uses it, and the parent card passes driverFirstName', () => {
    expect(MAP).toContain('{getDriverName(bus)}');
    expect(MAP).toContain('driverName?: string | null;');
    expect(CARD).toContain('driverFirstName?: string | null;');
    expect(CARD).toContain('driverName: bus.driverFirstName ?? null');
  });
});

describe('Q388 Edit Route stays open after a save', () => {
  const onSuccess = () => between(ADMIN, 'const editRouteMutation = useMutation({', 'onError:');

  it('onSuccess no longer closes the dialog (red if setIsEditRouteDialogOpen(false) comes back)', () => {
    expect(onSuccess()).not.toContain('setIsEditRouteDialogOpen(false)');
  });

  it('onSuccess keeps editingRoute, resets the form to the saved values, toasts "Route saved" and refetches routes', () => {
    const block = onSuccess();
    expect(block).not.toContain('setEditingRoute(null)');
    expect(block).not.toMatch(/editRouteForm\.reset\(\)/);
    expect(block).toContain('onSuccess: (_saved, variables) => {');
    expect(block).toMatch(/editRouteForm\.reset\(\{\s*name: variables\.name,\s*description: variables\.description \|\| "",\s*busNumber: variables\.busNumber \|\| "",\s*schoolId: variables\.schoolId \|\| "",\s*\}\);/);
    expect(block).toContain('title: "Route saved"');
    expect(block).toContain('queryClient.invalidateQueries({ queryKey: ["/api/routes"] });');
  });
});
