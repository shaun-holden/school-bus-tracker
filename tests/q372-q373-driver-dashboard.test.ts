import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';

// Q372: the driver screen no longer draws three made-up notices under
// "Recent Communications". Q373: a check-in on another driver's route
// (409 ROUTE_HAS_DRIVER) opens an AlertDialog, and "Take over route" resends
// the check-in with takeOver: true. No React test harness (no jsdom), so
// these scan the source.
const DRIVER = readFileSync(new URL('../client/src/pages/driver-dashboard.tsx', import.meta.url), 'utf8');

function between(src: string, from: string, to: string): string {
  const a = src.indexOf(from);
  expect(a, `no ${from}`).toBeGreaterThan(-1);
  const b = src.indexOf(to, a + from.length);
  expect(b, `no ${to} after ${from}`).toBeGreaterThan(a);
  return src.slice(a, b);
}

describe('Q372 no fake driver notices', () => {
  it.each(['Maple Street', 'Bus #42', 'Oak Avenue', 'Route Change Notice', 'Maintenance Approved', 'New Student Assignment', 'Emily Johnson'])(
    '"%s" is gone from driver-dashboard.tsx (red if that fake notice comes back)',
    (text) => {
      expect(DRIVER).not.toContain(text);
    },
  );

  it('Recent Communications shows "No recent communications" when no processed request is left (red if the empty line is removed)', () => {
    const card = between(DRIVER, '{/* Recent Communications */}', '</Card>');
    expect(card).toContain('No recent communications');
    expect(card).toContain("req.status === 'acknowledged' || req.status === 'completed'");
  });
});

describe('Q373 check-in asks before taking another driver\'s route', () => {
  it('the check-in onError reads a 409 ROUTE_HAS_DRIVER and opens the takeover prompt (red if the 409 falls through to the error toast)', () => {
    expect(DRIVER).toMatch(/\/\^409: /);
    expect(DRIVER).toContain('b.code !== "ROUTE_HAS_DRIVER"');
    const onError = between(DRIVER, 'onError: (error, variables) => {', 'Failed to check in. Please try again.');
    expect(onError).toContain('routeTakeoverFromError(error)');
    expect(onError).toContain('setRouteTakeover(');
  });

  it('an AlertDialog shows the server message and "Take over route" resubmits with takeOver: true (red if the button stops sending takeOver: true)', () => {
    const dialog = between(DRIVER, '<AlertDialog open={!!routeTakeover}', '</AlertDialog>');
    expect(dialog).toContain('{routeTakeover?.message}');
    expect(dialog).toContain("families will message you until the route is moved back.");
    expect(dialog).toContain('<AlertDialogCancel');
    expect(dialog).toContain('Take over route');
    expect(dialog).toMatch(/checkInMutation\.mutate\(\{ \.\.\.routeTakeover\.data, takeOver: true \}\)/);
  });

  it('Cancel on the AlertDialog leaves the check-in dialog open (red if it closes the check-in dialog)', () => {
    const dialog = between(DRIVER, '<AlertDialog open={!!routeTakeover}', '</AlertDialog>');
    expect(dialog).not.toContain('setShowCheckInDialog(false)');
  });

  it('activate-route is called only after the check-in request succeeds (red if it moves before the check-in POST)', () => {
    const fn = between(DRIVER, 'const checkInMutation = useMutation({', 'onSuccess:');
    const post = fn.indexOf('apiRequest("/api/driver-check-in"');
    const activate = fn.indexOf('apiRequest("/api/driver/activate-route"');
    expect(post).toBeGreaterThan(-1);
    expect(activate).toBeGreaterThan(post);
  });

  it('window.confirm is not used (red if a browser confirm comes back)', () => {
    expect(DRIVER).not.toMatch(/window\.confirm|\bconfirm\(/);
  });
});
