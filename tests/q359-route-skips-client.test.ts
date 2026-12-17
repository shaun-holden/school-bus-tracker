import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import {
  formatSkipDates,
  skipHeadline,
  parentSkipLine,
  driverSkipLine,
  bannerItems,
  type RouteSkipDto,
} from '../client/src/lib/routeSkips';

// Q359 Brief B (client): the "No bus days" panel and the parent and driver
// banners. routeSkips.ts is pure and imported directly; the .tsx files are
// scanned (no JSX transform, no jsdom here).
const read = (rel: string) => readFileSync(new URL(`../client/src/${rel}`, import.meta.url), 'utf8');
const PANEL = read('components/admin/RouteSkipsPanel.tsx');
const PARENT_BANNER = read('components/parent/RouteSkipBanner.tsx');
const DRIVER_BANNER = read('components/driver/RouteSkipBanner.tsx');
const HELPERS = read('lib/routeSkips.ts');
const ADMIN = read('pages/admin-dashboard.tsx');
const PARENT = read('pages/parent-dashboard.tsx');
const DRIVER = read('pages/driver-dashboard.tsx');
const NATIVE_PUSH = read('hooks/use-native-push.ts');

const dto = (over: Partial<RouteSkipDto> = {}): RouteSkipDto => ({
  id: 'k1',
  routeId: 'r1',
  routeName: 'Route 5',
  startDate: '2026-12-22',
  endDate: '2026-12-22',
  reason: null,
  activeToday: false,
  createdAt: '2026-12-14T12:00:00.000Z',
  ...over,
});

describe('Q359 date helpers (UTC-anchored, never a day off)', () => {
  it('one day is formatted as "Tue, Dec 22" (red if the formatter reads the date in local time or drops the weekday)', () => {
    expect(formatSkipDates('2026-12-22', '2026-12-22')).toBe('Tue, Dec 22');
    expect(formatSkipDates('2026-12-22', '')).toBe('Tue, Dec 22');
    // The first of a month stays the first (a local-time parse west of UTC
    // would give the last day of the month before).
    expect(formatSkipDates('2027-03-01', '2027-03-01')).toBe('Mon, Mar 1');
  });

  it('a range shows both ends (red if formatSkipDates ignores end)', () => {
    expect(formatSkipDates('2026-12-22', '2026-12-24')).toBe('Tue, Dec 22 – Thu, Dec 24');
    expect(formatSkipDates('2026-12-22', '2026-12-24', { weekday: false })).toBe('Dec 22 – Dec 24');
  });

  it('a year-crossing range keeps both dates right', () => {
    expect(formatSkipDates('2026-12-29', '2027-01-02')).toBe('Tue, Dec 29 – Sat, Jan 2');
  });

  it('the headline says "Not running today" only when the server says activeToday (red if skipHeadline ignores activeToday)', () => {
    expect(skipHeadline(dto({ activeToday: true, startDate: '2026-12-20', endDate: '2026-12-30' }))).toBe('Not running today');
    expect(skipHeadline(dto({ activeToday: false, startDate: '2026-12-22', endDate: '2027-01-02' }))).toBe('Not running Dec 22 – Jan 2');
    expect(skipHeadline(dto({ activeToday: false }))).toBe('Not running Dec 22');
  });

  it('banner lines: parent "No pickup … for Ava (Route 5)", driver "Route 5: …", up to 3 items then +N more', () => {
    expect(parentSkipLine({ ...dto({ activeToday: true }), childFirstNames: ['Ava'] })).toBe('No pickup today for Ava (Route 5)');
    expect(parentSkipLine({ ...dto({ endDate: '2027-01-02' }), childFirstNames: ['Ava', 'Ben'] }))
      .toBe('No pickup Tue, Dec 22 – Sat, Jan 2 for Ava and Ben (Route 5)');
    expect(driverSkipLine(dto({ activeToday: true }))).toBe('Route 5: Not running today');
    expect(bannerItems([1, 2, 3, 4, 5])).toEqual({ shown: [1, 2, 3], more: 2 });
    expect(bannerItems([1])).toEqual({ shown: [1], more: 0 });
    // The helpers never parse a bare date in local time.
    expect(HELPERS).not.toMatch(/new Date\(\s*(date|start|end)\s*\)/);
    expect(HELPERS).toMatch(/new Date\(`\$\{date\}T00:00:00Z`\)/);
    expect(HELPERS).toMatch(/timeZone: "UTC"/);
  });
});

describe('Q359 source checks', () => {
  it('the driver banner has no duty, geolocation or disabled logic (red if the banner touches driver actions)', () => {
    expect(DRIVER_BANNER).not.toMatch(/duty|isOnDuty|geolocation|Geolocation|watchPosition|getCurrentPosition|disabled|useMutation|apiRequest|onClick/i);
    expect(DRIVER_BANNER).toMatch(/queryKey: \["\/api\/driver\/route-skips"\]/);
    // Q393g: the banner moved from the overview to just above the tab contents (every tab), still once.
    const above = DRIVER.slice(DRIVER.indexOf('</TabsList>'), DRIVER.indexOf('<TabsContent value='));
    expect(above).toMatch(/\{\/\* Q359[^}]*\*\/\}\s*<RouteSkipBanner \/>/);
    expect(DRIVER.split('<RouteSkipBanner />').length - 1).toBe(1);
  });

  it('the panel cancels through an AlertDialog, never window.confirm (red if window.confirm is added to the Cancel path)', () => {
    expect(PANEL).not.toMatch(/window\.confirm|\bconfirm\(/);
    expect(PANEL).toMatch(/<AlertDialog open=\{!!pendingCancel\}/);
    expect(PANEL).toContain('Families on this route will be told the bus is back on.');
    const action = PANEL.slice(PANEL.indexOf('<AlertDialogAction'), PANEL.indexOf('</AlertDialogAction>'));
    expect(action).toMatch(/cancelSkip\.mutate\(pendingCancel\.id\)/);
    // The Cancel button only opens the dialog.
    expect(PANEL).toMatch(/onClick=\{\(\) => setPendingCancel\(s\)\}/);
    expect(PANEL).toMatch(/apiRequest\(`\/api\/route-skips\/\$\{id\}`, "DELETE"\)/);
    expect(PANEL).toMatch(/queryClient\.invalidateQueries\(\{ queryKey: SKIPS_KEY \}\);\s*queryClient\.invalidateQueries\(\{ queryKey: \["\/api\/notifications"\] \}\);/);
    expect(PANEL).toContain('friendlyErrorText(error)');
  });

  it('no raw fetch( and no refetchInterval in the new files (red if one is added)', () => {
    for (const [name, src] of Object.entries({ PANEL, PARENT_BANNER, DRIVER_BANNER, HELPERS })) {
      expect(src, name).not.toMatch(/\bfetch\(/);
      expect(src, name).not.toMatch(/refetchInterval/);
    }
    expect(PANEL).toMatch(/apiRequest\("\/api\/route-skips", "POST", \{/);
  });

  it('where each piece renders: panel titled "No bus days" in the Routes tab, parent banner above LiveTrackingCard, foreground key added', () => {
    expect(PANEL).toMatch(/<CardTitle[^>]*>[\s\S]*?No bus days\s*<\/CardTitle>/);
    const routesTab = ADMIN.slice(ADMIN.indexOf('<TabsContent value="routes">'), ADMIN.indexOf('<TabsContent value="students">'));
    expect(routesTab).toContain('<RouteSkipsPanel />');
    expect(ADMIN.match(/<RouteSkipsPanel \/>/g)).toHaveLength(1);
    const bannerAt = PARENT.indexOf('<RouteSkipBanner />');
    expect(bannerAt).toBeGreaterThan(-1);
    expect(bannerAt).toBeLessThan(PARENT.indexOf('<LiveTrackingCard />'));
    expect(PARENT_BANNER).toMatch(/queryKey: \["\/api\/parent\/route-skips"\]/);
    const keys = NATIVE_PUSH.slice(NATIVE_PUSH.indexOf('const FOREGROUND_QUERY_KEYS = ['), NATIVE_PUSH.indexOf('];', NATIVE_PUSH.indexOf('const FOREGROUND_QUERY_KEYS = [')));
    expect(keys).toContain('"/api/parent/route-skips"');
  });
});
