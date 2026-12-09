// Q294: a Driver + Admin (driver_admin) of an approved, active school can open
// the driver screen at /driver, and switch between it and the admin dashboard.
// Unit tests on the pure helpers App.tsx and the two dashboards use, plus
// source pins on the call sites (the Q246 pattern; no DOM here).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { canOpenDriverView, showViewSwitch, type DriverViewUser } from '../client/src/lib/driverView';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

const ACTIVE = { companyStatus: 'approved', companyIsActive: true } as const;

describe('Q294 canOpenDriverView (the /driver route rule)', () => {
  it('a driver_admin of an approved, active school → true (red if driver_admin is refused)', () => {
    expect(canOpenDriverView({ role: 'driver_admin', ...ACTIVE })).toBe(true);
    expect(canOpenDriverView({ role: 'driver_admin', companyStatus: 'approved' })).toBe(true);
  });

  it.each<[string, DriverViewUser]>([
    ['a pending school', { role: 'driver_admin', companyStatus: 'pending_approval', companyIsActive: true }],
    ['a rejected school', { role: 'driver_admin', companyStatus: 'rejected' }],
    ['an approved but inactive school', { role: 'driver_admin', companyStatus: 'approved', companyIsActive: false }],
    ['no company', { role: 'driver_admin', companyStatus: null }],
  ])("a driver_admin of %s → false (red if a not-yet-active school's driver_admin gets the driver view)", (_name, user) => {
    expect(canOpenDriverView(user)).toBe(false);
  });

  it.each(['admin', 'parent', 'driver', 'master_admin', null])("role %s → false (a driver keeps its own '/' route; masters keep theirs)", (role) => {
    expect(canOpenDriverView({ role, ...ACTIVE })).toBe(false);
  });

  it('signed out → false', () => {
    expect(canOpenDriverView(null)).toBe(false);
    expect(canOpenDriverView(undefined)).toBe(false);
  });
});

describe('Q294 showViewSwitch (the Driver view / Admin view buttons)', () => {
  it('driver_admin → shown', () => {
    expect(showViewSwitch({ role: 'driver_admin', ...ACTIVE })).toBe(true);
  });

  it.each(['admin', 'driver', 'parent', 'master_admin', null])('role %s → hidden (red if the button shows for admin)', (role) => {
    expect(showViewSwitch({ role, ...ACTIVE })).toBe(false);
  });

  it('signed out → hidden', () => {
    expect(showViewSwitch(null)).toBe(false);
  });
});

describe('Q294 source pins', () => {
  it('App.tsx: /driver is routed for canOpenDriverView(user); the driver and master routes are unchanged', () => {
    const app = read('client/src/App.tsx');
    expect(app).toContain('import { canOpenDriverView } from "@/lib/driverView";');
    expect(app).toContain('{canOpenDriverView(user) && <Route path="/driver" component={DriverDashboard} />}');
    expect(app).toContain(`{user?.role === 'driver' && <Route path="/" component={DriverDashboard} />}`);
    expect(app).toContain(`{user?.role === 'master_admin' && <Route path="/driver" component={DriverDashboard} />}`);
  });

  it('admin dashboard: a Driver view button to /driver, gated by showViewSwitch(user)', () => {
    const src = read('client/src/pages/admin-dashboard.tsx');
    const at = src.indexOf('{showViewSwitch(user) && (');
    expect(at).toBeGreaterThan(-1);
    const block = src.slice(at, src.indexOf(')}', at));
    expect(block).toMatch(/<Link href="\/driver">/);
    expect(block).toContain('Driver view');
  });

  it("driver dashboard: an Admin view button to '/', gated by showViewSwitch(user)", () => {
    const src = read('client/src/pages/driver-dashboard.tsx');
    const at = src.indexOf('{showViewSwitch(user) && (');
    expect(at).toBeGreaterThan(-1);
    const block = src.slice(at, src.indexOf(')}', at));
    expect(block).toMatch(/<Link href="\/">/);
    expect(block).toContain('Admin view');
  });
});
