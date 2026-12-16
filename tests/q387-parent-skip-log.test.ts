// Q387: logParentSkip writes ONE ids-only console line per (event, reason,
// company, studentId or routeId) per company day, and clears its memory
// when it reaches the cap. No database (unit project). The handler skip
// points are pinned in tests/integration/q385s-q386s-parent-bus.test.ts.
//
// Each title names the clause whose deletion (or change) turns it red.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Q387c: pushEvents imports storage → db, which throws without a database
// URL (CI's unit step has none). Mock both before the import, like
// tests/push-payloads.test.ts; logParentSkip uses neither.
vi.mock('../server/storage', () => ({ storage: {} }));
vi.mock('../server/pushService', () => ({ pushService: {} }));

import { logParentSkip, resetParentSkipLog, parentSkipLogSize, PARENT_SKIP_LOG_CAP } from '../server/pushEvents';

// Made-up ids only.
const IDS = { companyId: 'co-q387', routeId: 'route-q387', studentId: 'student-q387', busId: 'bus-q387' };
const NOON = new Date('2026-12-15T18:00:00Z');

let log: ReturnType<typeof vi.spyOn>;
const lines = () => log.mock.calls.filter((c: unknown[]) => c[0] === 'Parent alert skipped');

beforeEach(() => {
  resetParentSkipLog();
  log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Q387 logParentSkip', () => {
  it('logs one line with the event, the reason code and the four ids only (red if any other field is logged)', () => {
    logParentSkip('E1', 'no_stop', IDS, 'America/Chicago', NOON);
    expect(lines()).toEqual([['Parent alert skipped', {
      event: 'E1', reason: 'no_stop', companyId: 'co-q387', routeId: 'route-q387', studentId: 'student-q387', busId: 'bus-q387',
    }]]);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('missing ids are logged as null, never left out or filled from elsewhere', () => {
    logParentSkip('route_alert', 'no_recipients', { companyId: 'co-q387' }, 'UTC', NOON);
    expect(lines()[0][1]).toEqual({ event: 'route_alert', reason: 'no_recipients', companyId: 'co-q387', routeId: null, studentId: null, busId: null });
  });

  it('a second identical call on the same company day logs nothing (red if the once-per-day check is removed)', () => {
    logParentSkip('E4', 'not_on_duty', IDS, 'America/Chicago', NOON);
    logParentSkip('E4', 'not_on_duty', IDS, 'America/Chicago', new Date(NOON.getTime() + 60_000));
    expect(lines()).toHaveLength(1);
  });

  it('the next company day, another reason or another student logs again (red if the key drops the date, the reason or the subject)', () => {
    logParentSkip('E4', 'not_on_duty', IDS, 'America/Chicago', NOON);
    // 18:00Z Dec 15 is Dec 15 in Chicago; +24 h is Dec 16 there.
    logParentSkip('E4', 'not_on_duty', IDS, 'America/Chicago', new Date(NOON.getTime() + 24 * 3600_000));
    logParentSkip('E4', 'no_route', IDS, 'America/Chicago', NOON);
    logParentSkip('E4', 'not_on_duty', { ...IDS, studentId: 'student-q387-2' }, 'America/Chicago', NOON);
    expect(lines()).toHaveLength(4);
  });

  it('the day is the company\'s local day: 03:00Z is still the previous day in Chicago (red if the key uses the UTC date)', () => {
    const lateEvening = new Date('2026-12-16T03:00:00Z'); // Dec 15, 21:00 in Chicago
    logParentSkip('E2', 'no_recipients', IDS, 'America/Chicago', NOON);
    logParentSkip('E2', 'no_recipients', IDS, 'America/Chicago', lateEvening);
    expect(lines()).toHaveLength(1);
  });

  it(`the memory clears when it reaches ${PARENT_SKIP_LOG_CAP} keys (red if the cap check is removed)`, () => {
    for (let i = 0; i < PARENT_SKIP_LOG_CAP; i++) {
      logParentSkip('E1', 'no_recipients', { companyId: 'co-q387', routeId: `route-${i}` }, 'UTC', NOON);
    }
    expect(parentSkipLogSize()).toBe(PARENT_SKIP_LOG_CAP);
    logParentSkip('E1', 'no_recipients', { companyId: 'co-q387', routeId: 'route-next' }, 'UTC', NOON);
    expect(parentSkipLogSize()).toBe(1);
    // After the clear, a key seen before logs again.
    logParentSkip('E1', 'no_recipients', { companyId: 'co-q387', routeId: 'route-0' }, 'UTC', NOON);
    expect(parentSkipLogSize()).toBe(2);
    expect(lines()).toHaveLength(PARENT_SKIP_LOG_CAP + 2);
  });
});
