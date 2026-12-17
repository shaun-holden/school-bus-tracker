// Q397 (D2): runForTime gives the run of a moment in the company zone:
// 'am' before 12:00 local, else 'pm'. Pure, no database.
import { describe, it, expect } from 'vitest';
import { runForTime } from '../server/tripDay';

describe('Q397a runForTime', () => {
  it('11:59 New York is am, 12:00 New York is pm (red if the boundary moves, e.g. <= 12)', () => {
    // 17 Dec 2026, EST (UTC-5).
    expect(runForTime('America/New_York', new Date('2026-12-17T16:59:00Z'))).toBe('am');
    expect(runForTime('America/New_York', new Date('2026-12-17T17:00:00Z'))).toBe('pm');
    expect(runForTime('America/New_York', new Date('2026-12-17T17:59:59Z'))).toBe('pm');
  });

  it('midnight is am and 23:59 is pm, in local time', () => {
    expect(runForTime('America/New_York', new Date('2026-12-17T05:00:00Z'))).toBe('am');
    expect(runForTime('America/New_York', new Date('2026-12-18T04:59:00Z'))).toBe('pm');
  });

  it('UTC uses the UTC hour', () => {
    expect(runForTime('UTC', new Date('2026-12-17T11:59:00Z'))).toBe('am');
    expect(runForTime('UTC', new Date('2026-12-17T12:00:00Z'))).toBe('pm');
  });

  it('an empty, unknown or offset-shaped zone uses UTC', () => {
    const at = new Date('2026-12-17T13:00:00Z'); // 08:00 in New York, 13:00 UTC
    expect(runForTime('America/New_York', at)).toBe('am');
    for (const z of [null, undefined, '', '  ', 'Not/AZone', '+05:30']) {
      expect(runForTime(z, at)).toBe('pm');
    }
  });

  it('the clock-change days follow local time (spring 8 Mar, autumn 1 Nov 2026)', () => {
    // 8 Mar 2026: EDT (UTC-4) from 02:00 local.
    expect(runForTime('America/New_York', new Date('2026-03-08T15:59:00Z'))).toBe('am');
    expect(runForTime('America/New_York', new Date('2026-03-08T16:00:00Z'))).toBe('pm');
    // 1 Nov 2026: back to EST (UTC-5) from 02:00 local.
    expect(runForTime('America/New_York', new Date('2026-11-01T16:59:00Z'))).toBe('am');
    expect(runForTime('America/New_York', new Date('2026-11-01T17:00:00Z'))).toBe('pm');
  });

  it('another zone: 11:30 Chicago is am, 12:30 Chicago is pm', () => {
    expect(runForTime('America/Chicago', new Date('2026-12-17T17:30:00Z'))).toBe('am');
    expect(runForTime('America/Chicago', new Date('2026-12-17T18:30:00Z'))).toBe('pm');
  });
});
