// Q393r1: the pure CSV helpers of the office trip report (no database).
import { describe, it, expect } from 'vitest';
import { csvCell, csvRow, csvJoin, zoneTime, buildTripCsv, TRIP_CSV_HEADER, type CsvTrip, type CsvEvent } from '../server/tripCsv';

describe('csvCell', () => {
  it('null and undefined give an empty cell', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });

  it('plain text and numbers are quoted', () => {
    expect(csvCell('Elm Street')).toBe('"Elm Street"');
    expect(csvCell(3)).toBe('"3"');
    expect(csvCell('')).toBe('""');
  });

  it('every " is doubled', () => {
    expect(csvCell('Say "hi"')).toBe('"Say ""hi"""');
  });

  it.each([
    ['=', '=SUM(A1)', `"'=SUM(A1)"`],
    ['+', '+1', `"'+1"`],
    ['-', '-2+3', `"'-2+3"`],
    ['@', '@cmd', `"'@cmd"`],
    ['TAB', '\tx', `"'\tx"`],
    ['CR', '\rx', `"'\rx"`],
  ])('a value starting with %s gets a leading quote mark (red if that escape is removed)', (_name, input, out) => {
    expect(csvCell(input)).toBe(out);
  });

  it('a risky character later in the value is left alone', () => {
    expect(csvCell('a=b')).toBe('"a=b"');
  });

  it('a formula with a " is escaped both ways', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
  });
});

describe('csvRow and csvJoin', () => {
  it('cells joined by commas, rows by CRLF with a final CRLF', () => {
    expect(csvRow(['a', null, 2])).toBe('"a",,"2"');
    expect(csvJoin(['x', 'y'])).toBe('x\r\ny\r\n');
  });
});

describe('zoneTime', () => {
  it('HH:MM:SS in the zone, 24 h', () => {
    expect(zoneTime(new Date('2026-03-20T17:05:09Z'), 'America/Chicago')).toBe('12:05:09');
    expect(zoneTime(new Date('2026-03-20T05:00:00Z'), 'America/Chicago')).toBe('00:00:00');
    expect(zoneTime(new Date('2026-03-20T17:05:09Z'), 'UTC')).toBe('17:05:09');
  });

  it('null gives null; an unknown zone falls back to UTC', () => {
    expect(zoneTime(null, 'UTC')).toBeNull();
    expect(zoneTime(new Date('2026-03-20T17:05:09Z'), 'Not/AZone')).toBe('17:05:09');
  });
});

describe('buildTripCsv', () => {
  const trip: CsvTrip = {
    id: 'trip-1', localDate: '2026-03-20', run: 'pm', busNumber: '7', driverName: 'Test Driver', routeName: 'R',
    status: 'open', childrenCheckedByName: null, childrenCheckedAt: null,
    startedAt: new Date('2026-03-20T20:00:00Z'), endedAt: null,
  };
  const ev = (id: string, at: string, extra: Partial<CsvEvent> = {}): CsvEvent => ({
    id, tripId: 'trip-1', eventType: 'stop_arrive', placeName: 'P', occurredAt: new Date(at),
    recordedAt: new Date(at), recordedByName: 'Test Driver', source: 'tap', reason: null, replacesEventId: null, ...extra,
  });

  it('header first, events by time, Row numbers and Corrects row, no ids', () => {
    const csv = buildTripCsv([trip], [
      ev('e2', '2026-03-20T20:10:00Z'),
      ev('e1', '2026-03-20T20:00:00Z', { eventType: 'depart_homebase', placeName: null }),
      ev('e3', '2026-03-20T20:10:00Z', { eventType: 'void', source: 'admin_fix', replacesEventId: 'e2', recordedAt: new Date('2026-03-20T21:00:00Z') }),
    ], 'UTC');
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe(csvRow([...TRIP_CSV_HEADER]));
    expect(lines[1]).toContain('"1","depart_homebase",,"20:00:00"');
    expect(lines[2]).toContain('"2","stop_arrive","P","20:10:00","tap"');
    expect(lines[3]).toContain('"3","void","P","20:10:00","admin_fix","Test Driver",,"2","open",,');
    // Trip start / Trip end: no start or end fix here, so the row's start and no end.
    for (const l of lines.slice(1, 4)) expect(l.endsWith(',"20:00:00",')).toBe(true);
    expect(lines).toHaveLength(5);
    expect(csv).not.toContain('trip-1');
    expect(csv).not.toMatch(/"e\d"/);
  });

  it('Trip start is the newest non-void start fix (red if buildTripCsv uses the trips row times)', () => {
    const csv = buildTripCsv([trip], [
      ev('d', '2026-03-20T20:00:00Z', { eventType: 'depart_homebase', placeName: null }),
      ev('f1', '2026-03-20T19:50:00Z', { eventType: 'depart_homebase', placeName: null, source: 'admin_fix', replacesEventId: 'd', recordedAt: new Date('2026-03-21T09:00:00Z') }),
      ev('f2', '2026-03-20T19:55:00Z', { eventType: 'depart_homebase', placeName: null, source: 'admin_fix', replacesEventId: 'd', recordedAt: new Date('2026-03-21T10:00:00Z') }),
    ], 'UTC');
    const rows = csv.split('\r\n').filter(Boolean).slice(1);
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r.endsWith(',"19:55:00",')).toBe(true);
  });

  it('events of a trip not in the list are left out', () => {
    const csv = buildTripCsv([trip], [ev('x', '2026-03-20T20:00:00Z', { tripId: 'other' })], 'UTC');
    expect(csv.split('\r\n').filter(Boolean)).toHaveLength(1);
  });
});
