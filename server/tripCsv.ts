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

// ---- Q393p1 (decision G): effective trip times ----

export type TimesTrip = { startedAt: Date; endedAt: Date | null };
export type TimesEvent = {
  id: string;
  eventType: string;
  source: string;
  replacesEventId: string | null;
  occurredAt: Date;
  recordedAt: Date;
};

/** Newest first: the latest recordedAt, ties broken by id (descending). */
export function newestFirst(a: TimesEvent, b: TimesEvent): number {
  return b.recordedAt.getTime() - a.recordedAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

/**
 * The trip's start and end as corrected by the office. Every fix targets the
 * original driver event, so the current value of the start (end) is the
 * newest admin_fix of the trip's depart_homebase (arrive_homebase): its time,
 * or the trips row value when that newest fix is a void (a start or end can't
 * be removed). With no fix, the trips row value. The row is never changed.
 */
export function effectiveTripTimes(trip: TimesTrip, events: TimesEvent[]): { startedAt: Date; endedAt: Date | null } {
  const originalType = new Map<string, string>();
  for (const e of events) if (e.source !== 'admin_fix') originalType.set(e.id, e.eventType);
  const current = <T extends Date | null>(type: string, rowValue: T): Date | T => {
    const fixes = events.filter((e) =>
      e.source === 'admin_fix' && !!e.replacesEventId && originalType.get(e.replacesEventId) === type);
    if (fixes.length === 0) return rowValue;
    const newest = [...fixes].sort(newestFirst)[0];
    return newest.eventType === 'void' ? rowValue : newest.occurredAt;
  };
  return { startedAt: current('depart_homebase', trip.startedAt), endedAt: current('arrive_homebase', trip.endedAt) };
}

export const TRIP_CSV_HEADER = [
  'Date', 'Run', 'Bus', 'Driver', 'Route', 'Row', 'Event', 'Place', 'Time', 'Source',
  'Recorded by', 'Reason', 'Corrects row', 'Trip status', 'Child check by', 'Child check at',
  // Q393p1 (DeShaun's A): the trip's EFFECTIVE start and end (the office's newest fix).
  'Trip start', 'Trip end',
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
  startedAt: Date;
  endedAt: Date | null;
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
 * replaced event's number. Times in `zone` as HH:MM:SS. Trip start / Trip
 * end are the effective times (effectiveTripTimes).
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
    const times = effectiveTripTimes(t, list);
    const tripStart = zoneTime(times.startedAt, zone);
    const tripEnd = zoneTime(times.endedAt, zone);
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
        tripStart,
        tripEnd,
      ]));
    });
  }
  return csvJoin(rows);
}
