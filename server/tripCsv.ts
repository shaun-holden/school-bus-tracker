// Q393r1: the office trip report as CSV. Pure (no imports), so unit tests run
// without a database. The route reads the rows; this only formats them.

export type CsvValue = string | number | null | undefined;

// Spreadsheet apps run a cell that starts with one of these as a formula.
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One CSV cell. null/undefined → empty. A value starting with = + - @ TAB or
 * CR gets a leading ' (so it is never run as a formula); then it is quoted,
 * with every " doubled.
 */
export function csvCell(v: CsvValue): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function csvRow(cells: CsvValue[]): string {
  return cells.map(csvCell).join(',');
}

/** Rows joined with CRLF, ending with one. */
export function csvJoin(rows: string[]): string {
  return rows.map((r) => `${r}\r\n`).join('');
}

/** The time of day of `at` in `zone` as HH:MM:SS (24 h); null → null. */
export function zoneTime(at: Date | null | undefined, zone: string): string | null {
  if (!at) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(at);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    const t = `${get('hour')}:${get('minute')}:${get('second')}`;
    if (/^\d{2}:\d{2}:\d{2}$/.test(t)) return t;
  } catch {
    // unknown zone: fall through to UTC
  }
  return at.toISOString().slice(11, 19);
}

export const TRIP_CSV_HEADER = [
  'Date', 'Run', 'Bus', 'Driver', 'Route', 'Row', 'Event', 'Place', 'Time', 'Source',
  'Recorded by', 'Reason', 'Corrects row', 'Trip status', 'Child check by', 'Child check at',
] as const;

// The fields the CSV reads (no ids are ever written).
export type CsvTrip = {
  id: string;
  localDate: string;
  run: string;
  busNumber: string | null;
  driverName: string | null;
  routeName: string | null;
  status: string;
  childrenCheckedByName: string | null;
  childrenCheckedAt: Date | null;
};
export type CsvEvent = {
  id: string;
  tripId: string;
  eventType: string;
  placeName: string | null;
  occurredAt: Date;
  recordedAt: Date;
  recordedByName: string | null;
  source: string;
  reason: string | null;
  replacesEventId: string | null;
};

const byTime = (a: CsvEvent, b: CsvEvent) =>
  a.occurredAt.getTime() - b.occurredAt.getTime() || a.recordedAt.getTime() - b.recordedAt.getTime();

/**
 * One row per event, trips in the given order, events by time within a trip.
 * Row = the event's number within its trip (1, 2, …); Corrects row = the
 * replaced event's number. Times in `zone` as HH:MM:SS.
 */
export function buildTripCsv(tripList: CsvTrip[], events: CsvEvent[], zone: string): string {
  const byTrip = new Map<string, CsvEvent[]>();
  for (const e of events) {
    const list = byTrip.get(e.tripId);
    if (list) list.push(e);
    else byTrip.set(e.tripId, [e]);
  }
  const rows = [csvRow([...TRIP_CSV_HEADER])];
  for (const t of tripList) {
    const list = [...(byTrip.get(t.id) ?? [])].sort(byTime);
    const rowOf = new Map(list.map((e, i) => [e.id, i + 1] as const));
    const checkAt = zoneTime(t.childrenCheckedAt, zone);
    list.forEach((e, i) => {
      rows.push(csvRow([
        t.localDate,
        t.run,
        t.busNumber,
        t.driverName,
        t.routeName,
        i + 1,
        e.eventType,
        e.placeName,
        zoneTime(e.occurredAt, zone),
        e.source,
        e.recordedByName,
        e.reason,
        e.replacesEventId ? rowOf.get(e.replacesEventId) ?? null : null,
        t.status,
        t.childrenCheckedByName,
        checkAt,
      ]));
    });
  }
  return csvJoin(rows);
}
