// Q393a: the trip's local day (server/tripDay.ts, pure) and the keep-forever
// rule as a source check: server/storage.ts never updates or deletes a
// trip_events row. Unit project: no database, no server import that needs one.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { tripLocalDate, companyZone } from '../server/tripDay';

describe('Q393n1 companyZone', () => {
  it('a zone Intl does not know gives UTC (red if companyZone drops the Intl check)', () => {
    expect(companyZone('Not/AZone')).toBe('UTC');
    expect(companyZone(' Mars/Base ')).toBe('UTC');
  });

  it('Q393p1: a bare offset gives UTC; UTC, Etc/GMT+5 and a 3-part IANA name are kept (green on Node 20 either way: its Intl already refuses offsets, so this is no mutation)', () => {
    expect(companyZone('+05:30')).toBe('UTC');
    expect(companyZone('-0300')).toBe('UTC');
    expect(companyZone('UTC')).toBe('UTC');
    expect(companyZone('Etc/GMT+5')).toBe('Etc/GMT+5');
    expect(companyZone('America/Argentina/Buenos_Aires')).toBe('America/Argentina/Buenos_Aires');
  });

  it('a valid zone is kept (trimmed); empty or null gives UTC', () => {
    expect(companyZone('America/Chicago')).toBe('America/Chicago');
    expect(companyZone(' Europe/London ')).toBe('Europe/London');
    expect(companyZone('')).toBe('UTC');
    expect(companyZone(null)).toBe('UTC');
  });
});

describe('Q393a tripLocalDate', () => {
  it('a late-evening time in an Eastern school is still that school\'s day (UTC is already tomorrow)', () => {
    // 2026-12-16 22:30 in New York = 2026-12-17 03:30 UTC.
    const now = new Date('2026-12-17T03:30:00Z');
    expect(tripLocalDate('America/New_York', now)).toBe('2026-12-16');
    expect(tripLocalDate('UTC', now)).toBe('2026-12-17');
  });

  it('just after local midnight it is the new day', () => {
    // 2026-12-17 00:05 in New York = 05:05 UTC.
    expect(tripLocalDate('America/New_York', new Date('2026-12-17T05:05:00Z'))).toBe('2026-12-17');
  });

  it('summer time is followed (EDT, UTC-4)', () => {
    // 2026-07-01 23:30 EDT = 2026-07-02 03:30 UTC.
    expect(tripLocalDate('America/New_York', new Date('2026-07-02T03:30:00Z'))).toBe('2026-07-01');
  });

  it('an empty, missing or unknown zone falls back to UTC', () => {
    const now = new Date('2026-12-17T03:30:00Z');
    expect(tripLocalDate(null, now)).toBe('2026-12-17');
    expect(tripLocalDate(undefined, now)).toBe('2026-12-17');
    expect(tripLocalDate('', now)).toBe('2026-12-17');
    expect(tripLocalDate('Not/AZone', now)).toBe('2026-12-17');
  });

  it('always gives YYYY-MM-DD', () => {
    expect(tripLocalDate('Asia/Tokyo', new Date('2026-01-05T16:00:00Z'))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('Q393a keep forever (I1): trip_events is add-only in storage', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../server/storage.ts'), 'utf8');

  it('server/storage.ts has no update(tripEvents and no delete(tripEvents', () => {
    expect(src.replace(/\s+/g, '')).not.toContain('update(tripEvents');
    expect(src.replace(/\s+/g, '')).not.toContain('delete(tripEvents');
  });

  it('server/storage.ts does write trip_events (the check above reads the right file)', () => {
    expect(src).toContain('insert(tripEvents)');
  });

  it('trips rows are never deleted', () => {
    expect(src.replace(/\s+/g, '')).not.toContain('delete(trips)');
  });
});
