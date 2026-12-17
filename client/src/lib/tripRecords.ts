// Q393p2 (moved from TripRecords.tsx, Q393r2): the office trip records' pure helpers.
// No React or Capacitor imports, so a Node unit test can import this file.

// ---- the server's reply shapes (Q393r1) ---------------------------------------------

export interface TripListItem {
  id: string;
  run: "am" | "pm";
  localDate: string;
  driverId: string | null;
  driverName: string | null;
  busId: string | null;
  busNumber: string | null;
  routeName: string | null;
  startedAt: string;
  endedAt: string | null;
  status: "open" | "closed" | "incomplete";
  childrenCheckedAt: string | null;
  childrenCheckedByName: string | null;
  changed: boolean;
}

export interface TripEventItem {
  id: string;
  eventType: string;
  placeName: string | null;
  plannedOrder: number | null;
  occurredAt: string;
  recordedAt: string;
  recordedByName: string | null;
  source: "tap" | "late_driver" | "admin_fix" | string;
  reason: string | null;
  replacesEventId: string | null;
}

// ---- who may fix, where it works ------------------------------------------------------

export type ReportUser = { id?: string | null; role?: string | null; _masterAdminImpersonating?: boolean | null } | null | undefined;

/**
 * R-A: "Fix a time" is for an admin or a Driver + Admin of the school, never a master admin
 * (impersonating or not), and never on the caller's own trip.
 */
export function canFixTrip(user: ReportUser, trip: Pick<TripListItem, "driverId"> | null | undefined): boolean {
  if (!user || !trip) return false;
  if (user.role !== "admin" && user.role !== "driver_admin") return false;
  if (user._masterAdminImpersonating === true) return false;
  if (trip.driverId && trip.driverId === user.id) return false;
  return true;
}

/** Print and CSV download work only on the web dashboard (R-C). */
export function canPrintOrDownload(isNative: boolean): boolean {
  return !isNative;
}

// ---- times in the school's zone -------------------------------------------------------

/** A time in the school's zone (the reply's timezone; never a hard-coded zone). */
export function formatTripTime(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  try {
    return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone });
  } catch {
    return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" });
  }
}

/** Today's date (YYYY-MM-DD) in a time zone. */
export function todayInZone(timeZone: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

function wallParts(utcMs: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
}

const zoneOffsetMs = (utcMs: number, timeZone: string) => wallParts(utcMs, timeZone) - utcMs;

/**
 * A wall time ("HH:MM") on a date in the school's zone, as an ISO instant. null when the input is bad.
 * Across a DST change, for US zones (west of UTC): a repeated time (fall back) takes the
 * FIRST one (daylight time); a time that doesn't exist (the spring gap) moves forward by
 * the gap (02:30 → 03:30). For zones EAST of UTC it is the other way round: a repeated
 * time takes the LATER one, and a gap time moves back (Q399b1; the server accepts either,
 * so this is only fixed if a school outside the US signs up).
 */
export function zonedTimeToIso(localDate: string, hhmm: string, timeZone: string): string | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);
  const t = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!d || !t) return null;
  const h = Number(t[1]);
  const m = Number(t[2]);
  if (h > 23 || m > 59) return null;
  const guess = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), h, m);
  try {
    const first = guess - zoneOffsetMs(guess, timeZone);
    const second = guess - zoneOffsetMs(first, timeZone);
    // The second pass is right unless the wall time doesn't exist (spring gap): then the first.
    const at = wallParts(second, timeZone) === guess ? second : first;
    return new Date(at).toISOString();
  } catch {
    return null;
  }
}

/** The fix's reason: 3 to 200 characters after trimming (the server's rule). */
export function validFixReason(reason: string): boolean {
  const r = reason.trim();
  return r.length >= 3 && r.length <= 200;
}

// ---- events and the timeline ----------------------------------------------------------

const EVENT_LABELS: Record<string, string> = {
  depart_homebase: "Left homebase",
  stop_arrive: "Arrived",
  stop_depart: "Left",
  stop_skip: "Skipped",
  school_arrive: "Arrived",
  school_depart: "Left",
  school_skip: "Skipped",
  children_checked: "Child check",
  arrive_homebase: "Back at homebase",
  auto_closed: "Closed by the office",
  void: "removed",
};

export function eventLabel(eventType: string): string {
  return EVENT_LABELS[eventType] ?? eventType;
}

export function eventFlag(source: string): string | null {
  if (source === "late_driver") return "late";
  if (source === "admin_fix") return "office fix";
  return null;
}

/** Decision F: the types the office may fix (never the child check or a closed-by-the-office row). */
export const FIXABLE_EVENT_TYPES = [
  "stop_arrive",
  "stop_depart",
  "school_arrive",
  "school_depart",
  "stop_skip",
  "school_skip",
  "depart_homebase",
  "arrive_homebase",
] as const;

/** Decision G: a fix always targets the ORIGINAL driver event (a fix row's own target). */
export function rootId(e: Pick<TripEventItem, "id" | "source" | "replacesEventId">): string {
  return e.source === "admin_fix" && e.replacesEventId ? e.replacesEventId : e.id;
}

/** Newest first: the latest recordedAt, ties broken by id (both descending). The server's rule. */
export function newestFirst(a: TripEventItem, b: TripEventItem): number {
  return b.recordedAt.localeCompare(a.recordedAt) || b.id.localeCompare(a.id);
}

/** root = the row itself for a driver row, the original for a fix row. */
export type TimelineRow = { event: TripEventItem; root: TripEventItem; depth: number; replaced: boolean };

/**
 * The detail's timeline: the recorded events in order, each fix indented under the original it
 * replaces, oldest fix first. The original is replaced once it has any fix; of its fixes only the
 * NEWEST is current, every other one is replaced (struck through).
 */
export function buildTimeline(events: TripEventItem[]): TimelineRow[] {
  const ids = new Set(events.map((e) => e.id));
  const byReplaced = new Map<string, TripEventItem[]>();
  for (const e of events) {
    if (e.replacesEventId && ids.has(e.replacesEventId)) {
      const list = byReplaced.get(e.replacesEventId) ?? [];
      list.push(e);
      byReplaced.set(e.replacesEventId, list);
    }
  }
  const top = events
    .filter((e) => !e.replacesEventId || !ids.has(e.replacesEventId))
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.recordedAt.localeCompare(b.recordedAt));
  const rows: TimelineRow[] = [];
  const seen = new Set<string>();
  const walk = (e: TripEventItem, root: TripEventItem, depth: number, siblingReplaced: boolean) => {
    if (seen.has(e.id)) return;
    seen.add(e.id);
    const fixes = byReplaced.get(e.id) ?? [];
    const newest = fixes.slice().sort(newestFirst)[0];
    rows.push({ event: e, root, depth, replaced: siblingReplaced || fixes.length > 0 });
    // Shown oldest first; all but the newest are replaced.
    for (const f of fixes.slice().sort((a, b) => newestFirst(b, a))) walk(f, root, depth + 1, f !== newest);
  };
  for (const e of top) walk(e, e, 0, false);
  return rows;
}

/**
 * A row offers "Fix a time" when it isn't replaced and its ROOT is a fixable driver event.
 * That includes a newest void (decision H: how a removed time is put back); a row whose root is
 * the child check or a closed-by-the-office entry never does.
 */
export function canFixRow(row: Pick<TimelineRow, "root" | "replaced">): boolean {
  if (row.replaced) return false;
  if (row.root.source === "admin_fix") return false;
  return (FIXABLE_EVENT_TYPES as readonly string[]).includes(row.root.eventType);
}
