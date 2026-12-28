// Q526: the "new" labels take the server's count and fall back to the list.
// No database: the real helper (client/src/lib/noticeBadge.ts), plus a read of
// the two pages to show each label is wired to it with its own number.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { newNoticeCount } from '../client/src/lib/noticeBadge';

const list = [{ isRead: false }, { isRead: true }, { isRead: null }, {}];

describe('Q526 newNoticeCount', () => {
  it('takes the server number when it is there, even above the list (red if the label counts the list again)', () => {
    expect(newNoticeCount(250, list)).toBe(250);
    expect(newNoticeCount(0, list)).toBe(0);
  });

  it.each([[undefined], [null], ['5'], [-1], [2.5], [Number.NaN]])('falls back to the list\'s unread rows when the number is %s', (v) => {
    expect(newNoticeCount(v, list)).toBe(3);
  });

  it('an empty list and no number → 0', () => {
    expect(newNoticeCount(undefined, [])).toBe(0);
  });
});

const page = (p: string) => readFileSync(resolve(__dirname, '..', 'client/src/pages', p), 'utf8');

describe('Q526 the two labels use it', () => {
  it('admin-dashboard: the Driver Messages label uses fromDrivers, not on a failed request', () => {
    const src = page('admin-dashboard.tsx');
    expect(src).toMatch(/newNoticeCount\(\s*unreadNoticeCountsFailed \? undefined : unreadNoticeCounts\?\.fromDrivers,\s*driverNotifications,?\s*\)/);
    expect(src).toContain('{newDriverNotices}');
  });

  it('driver-dashboard: the Admin Alerts label uses fromOffice, not on a failed request', () => {
    const src = page('driver-dashboard.tsx');
    expect(src).toMatch(/newNoticeCount\(\s*unreadNoticeCountsFailed \? undefined : unreadNoticeCounts\?\.fromOffice,\s*adminAlerts,?\s*\)/);
    expect(src).toContain('{newOfficeAlerts} new');
  });

  it('every send, read and delete on the office notices refreshes the count too', () => {
    const src = page('admin-dashboard.tsx');
    const tab = src.slice(src.indexOf('function NotificationsTab('), src.indexOf('function teamRoleChoices('));
    const lists = tab.match(/invalidateQueries\(\{ queryKey: \["\/api\/system-notifications"\] \}\);/g) ?? [];
    const counts = tab.match(/invalidateQueries\(\{ queryKey: \["\/api\/system-notifications\/unread-count"\] \}\);/g) ?? [];
    expect(lists.length).toBeGreaterThanOrEqual(3);
    expect(counts.length).toBe(lists.length);
  });
});
