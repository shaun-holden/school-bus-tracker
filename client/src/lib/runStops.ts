// Q393c: the driver's Run tab. Pure helpers only (no React, no imports), so a
// Node unit test can import this file.
//
// - the run order: AM = pickup stops then schools; PM = schools then the
//   pickup stops reversed. A route stop that IS a school (stop.schoolId set)
//   is shown as a school at its stop position and dropped from the school list
//   so a school never shows twice;
// - each stop's status comes from the open TRIP's events (arrived / left /
//   skipped), never from the day-level rows, so a PM trip starts fresh;
// - the trip types follow the server's trip JSON (Q393a).

export type RunKind = "am" | "pm";

export type TripEventType =
  | "depart_homebase"
  | "stop_arrive"
  | "stop_depart"
  | "stop_skip"
  | "school_arrive"
  | "school_depart"
  | "school_skip"
  | "children_checked"
  | "arrive_homebase"
  | "auto_closed"
  | "void";

export interface TripEvent {
  id: string;
  eventType: TripEventType | string;
  routeStopId: string | null;
  schoolId: string | null;
  placeName: string | null;
  plannedOrder: number | null;
  occurredAt: string;
  recordedAt: string;
  recordedByName: string | null;
  source: "tap" | "late_driver" | "admin_fix" | string;
  reason: string | null;
  replacesEventId: string | null;
}

export interface Trip {
  id: string;
  run: RunKind;
  localDate: string;
  routeId: string;
  busId: string | null;
  status: "open" | "closed" | "incomplete";
  startedAt: string;
  endedAt: string | null;
  childrenCheckedAt: string | null;
  childrenCheckedByName: string | null;
  events: TripEvent[];
}

export type RunStopInput = {
  id: string;
  name?: string | null;
  order?: number | null;
  schoolId?: string | null;
};
export type RunSchoolInput = { id: string; name?: string | null; order?: number | null };

export type RunItem =
  | { kind: "stop"; key: string; routeStopId: string; schoolId: null; name: string; stopSequence: number }
  | { kind: "school"; key: string; routeStopId: string | null; schoolId: string; name: string; stopSequence: number | null };

const byOrder = <T extends { order?: number | null }>(list: T[]): T[] =>
  list
    .map((item, i) => ({ item, i }))
    .sort((a, b) => (a.item.order ?? a.i + 1) - (b.item.order ?? b.i + 1) || a.i - b.i)
    .map(({ item }) => item);

/** The ordered list of places for one run (decision C), with the school-stop dedupe. */
export function buildRunOrder(
  stops: RunStopInput[] | null | undefined,
  schools: RunSchoolInput[] | null | undefined,
  run: RunKind,
): RunItem[] {
  const sortedStops = byOrder(Array.isArray(stops) ? stops : []);
  const sortedSchools = byOrder(Array.isArray(schools) ? schools : []);
  const schoolName = new Map(sortedSchools.map((s) => [s.id, s.name ?? ""]));
  const stopItems: RunItem[] = sortedStops.map((stop, i) => {
    const stopSequence = stop.order || i + 1;
    if (stop.schoolId) {
      return {
        kind: "school",
        key: `school:${stop.schoolId}`,
        routeStopId: stop.id,
        schoolId: stop.schoolId,
        name: stop.name || schoolName.get(stop.schoolId) || "School",
        stopSequence,
      };
    }
    return { kind: "stop", key: `stop:${stop.id}`, routeStopId: stop.id, schoolId: null, name: stop.name || "Stop", stopSequence };
  });
  const schoolsAsStops = new Set(sortedStops.filter((s) => s.schoolId).map((s) => s.schoolId as string));
  const schoolItems: RunItem[] = sortedSchools
    .filter((s) => !schoolsAsStops.has(s.id))
    .map((s) => ({ kind: "school", key: `school:${s.id}`, routeStopId: null, schoolId: s.id, name: s.name || "School", stopSequence: null }));
  return run === "am" ? [...stopItems, ...schoolItems] : [...schoolItems, ...stopItems.slice().reverse()];
}

export type StopStatus = {
  arrivedAt: string | null;
  leftAt: string | null;
  skippedAt: string | null;
  state: "open" | "arrived" | "left" | "skipped";
};

/** Events that still count: corrections replace the row they point at; a void removes it. */
function liveEvents(trip: Trip | null | undefined): TripEvent[] {
  if (!trip || !Array.isArray(trip.events)) return [];
  const replaced = new Set(trip.events.map((e) => e.replacesEventId).filter((id): id is string => !!id));
  return trip.events.filter((e) => !replaced.has(e.id) && e.eventType !== "void");
}

function matches(item: RunItem, e: TripEvent): boolean {
  if (item.kind === "school") return !!e.schoolId && e.schoolId === item.schoolId;
  return !!e.routeStopId && e.routeStopId === item.routeStopId;
}

/** A stop's status from the trip's events only (arrived / left / skipped). */
export function stopStatus(item: RunItem, trip: Trip | null | undefined): StopStatus {
  const arriveType = item.kind === "school" ? "school_arrive" : "stop_arrive";
  const departType = item.kind === "school" ? "school_depart" : "stop_depart";
  const skipType = item.kind === "school" ? "school_skip" : "stop_skip";
  let arrivedAt: string | null = null;
  let leftAt: string | null = null;
  let skippedAt: string | null = null;
  for (const e of liveEvents(trip)) {
    if (!matches(item, e)) continue;
    if (e.eventType === arriveType && !arrivedAt) arrivedAt = e.occurredAt;
    else if (e.eventType === departType && !leftAt) leftAt = e.occurredAt;
    else if (e.eventType === skipType && !skippedAt) skippedAt = e.occurredAt;
  }
  const state = skippedAt ? "skipped" : leftAt ? "left" : arrivedAt ? "arrived" : "open";
  return { arrivedAt, leftAt, skippedAt, state };
}

/** The first stop not yet left or skipped; items.length when every stop is done. */
export function firstOpenIndex(items: RunItem[], trip: Trip | null | undefined): number {
  const i = items.findIndex((item) => {
    const s = stopStatus(item, trip).state;
    return s !== "left" && s !== "skipped";
  });
  return i === -1 ? items.length : i;
}

/** The I3 card is needed: an open trip with no child check yet. */
export function childCheckNeeded(trip: Trip | null | undefined): boolean {
  return !!trip && trip.status === "open" && !trip.childrenCheckedAt;
}

/** The JSON body of a "<status>: <json>" error thrown by throwIfResNotOk, or null. */
export function apiErrorBody(err: unknown, status: number): Record<string, unknown> | null {
  const text = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const match = /^(\d{3}): ([\s\S]*)$/.exec(text);
  if (!match || Number(match[1]) !== status) return null;
  try {
    const body: unknown = JSON.parse(match[2]);
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The 409 code of an error, e.g. "TRIP_OPEN", or null. */
export function conflictCode(err: unknown): string | null {
  const code = apiErrorBody(err, 409)?.code;
  return typeof code === "string" ? code : null;
}

/** True for the server's 409 { code: 'CHILD_CHECK_REQUIRED' } (arrive-homebase, End shift). */
export function isChildCheckError(err: unknown): boolean {
  return conflictCode(err) === "CHILD_CHECK_REQUIRED";
}

/** The open trip carried by a 409 TRIP_OPEN, or null (then refetch trips/current). */
export function tripFromOpenError(err: unknown): Trip | null {
  const body = apiErrorBody(err, 409);
  if (!body || body.code !== "TRIP_OPEN") return null;
  const trip = body.trip as Trip | undefined;
  return trip && typeof trip === "object" && typeof trip.id === "string" ? trip : null;
}

export const REASON_MIN = 3;
export const REASON_MAX = 200;

/** The missed-time reason rule: 3-200 characters after trimming. */
export function validReason(reason: string | null | undefined): boolean {
  const r = (reason ?? "").trim();
  return r.length >= REASON_MIN && r.length <= REASON_MAX;
}

/**
 * A missed time ("HH:MM" today on the phone) as an ISO instant, or an error
 * text: it must fall between the trip start and now, and the reason must be
 * 3-200 characters.
 */
export function missedTimeToIso(
  hhmm: string,
  reason: string,
  tripStartedAt: string,
  now: Date = new Date(),
): { ok: true; occurredAt: string } | { ok: false; error: string } {
  if (!validReason(reason)) return { ok: false, error: "Give a reason (3 to 200 characters)." };
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return { ok: false, error: "Pick a time." };
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(m[1]), Number(m[2]), 0, 0);
  const start = new Date(tripStartedAt);
  // The start, to the minute (a time picker has no seconds).
  const startMinute = new Date(start.getTime() - (start.getTime() % 60000));
  if (Number.isNaN(at.getTime()) || at.getTime() < startMinute.getTime() || at.getTime() > now.getTime()) {
    return { ok: false, error: "Pick a time between the trip start and now." };
  }
  const occurredAt = at.getTime() < start.getTime() ? start : at;
  return { ok: true, occurredAt: occurredAt.toISOString() };
}

/**
 * Q397b: the run of a day-level row (attendance, school visit, completed stop).
 * A row without `run` (a row from before Q397, or a reply from an older server)
 * reads as AM (D6).
 */
export function rowRun(r: { run?: RunKind | string | null } | null | undefined): RunKind {
  return r?.run === "pm" ? "pm" : "am";
}

/** Q397b: only the rows of this run (null-run rows count as AM). */
export function forRun<R extends { run?: RunKind | string | null }>(
  rows: R[] | null | undefined,
  run: RunKind,
): R[] {
  return (Array.isArray(rows) ? rows : []).filter((r) => rowRun(r) === run);
}

/**
 * Q397b: the run the server writes a tap into, from the trips/current reply
 * (`{ trip, currentRun }`). Without `currentRun` (an older server, or the
 * `{ trip }` a trip start puts in the cache): the open trip's run, else the
 * phone's clock (before noon = AM). The server uses the school's zone; the two
 * agree for a phone in the school's zone. Never the screen's
 * AM/PM choice: the Students tab can mark with no trip open.
 */
export function currentRunOf(data: unknown, now: Date = new Date()): RunKind {
  const d = data as { currentRun?: unknown; trip?: { run?: unknown; status?: unknown } | null } | null | undefined;
  if (d?.currentRun === "am" || d?.currentRun === "pm") return d.currentRun;
  const t = d?.trip;
  if (t && t.status === "open" && (t.run === "am" || t.run === "pm")) return t.run;
  return now.getHours() < 12 ? "am" : "pm";
}

export type RunCount = { total: number; present: number; absent: number };

/** Q397b: attendance counts per run, so a child marked in both runs isn't counted twice in one number. */
export function runCounts(
  rows: { status?: string | null; run?: RunKind | string | null }[] | null | undefined,
): Record<RunKind, RunCount> {
  const out: Record<RunKind, RunCount> = {
    am: { total: 0, present: 0, absent: 0 },
    pm: { total: 0, present: 0, absent: 0 },
  };
  for (const r of Array.isArray(rows) ? rows : []) {
    const c = out[rowRun(r)];
    c.total += 1;
    if (r.status === "present") c.present += 1;
    else if (r.status === "absent") c.absent += 1;
  }
  return out;
}

/** Q397b (D4): this child was marked absent on this morning's run. */
export function amAbsent(
  rows: { studentId: string; status?: string | null; run?: RunKind | string | null }[] | null | undefined,
  studentId: string,
): boolean {
  return (Array.isArray(rows) ? rows : []).some(
    (r) => r.studentId === studentId && r.status === "absent" && rowRun(r) === "am",
  );
}

/**
 * Q393g: today's visit for this school ON THIS ROUTE (the same school can sit on two routes).
 * Q397b: and, given a run, in that run, so a PM "I'm leaving" departs the PM
 * visit, never the morning one (RunView passes visits already cut to its run).
 */
export function visitForSchool<V extends { schoolId: string; routeId?: string | null; run?: RunKind | string | null }>(
  visits: V[] | null | undefined,
  schoolId: string,
  routeId: string,
  run?: RunKind,
): V | undefined {
  return (visits ?? []).find(
    (v) => v.schoolId === schoolId && v.routeId === routeId && (run === undefined || rowRun(v) === run),
  );
}

type NamedStudent = { id: string; firstName?: string | null; lastName?: string | null };

/** First names only; a duplicate first name gets the last-name initial ("Ava R."). */
export function firstNameLabels(students: NamedStudent[] | null | undefined): Map<string, string> {
  const list = Array.isArray(students) ? students : [];
  const count = new Map<string, number>();
  for (const s of list) {
    const first = (s.firstName ?? "").trim();
    count.set(first.toLowerCase(), (count.get(first.toLowerCase()) ?? 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const s of list) {
    const first = (s.firstName ?? "").trim();
    const initial = (s.lastName ?? "").trim().charAt(0).toUpperCase();
    // Q393n2: an empty or blank first name shows as "Student".
    const shown = first || "Student";
    labels.set(s.id, (count.get(first.toLowerCase()) ?? 0) > 1 && initial ? `${shown} ${initial}.` : shown);
  }
  return labels;
}

type RunStudent = NamedStudent & { stopId?: string | null; schoolId?: string | null };

/** The children of one place: a pickup stop by stopId; a school by schoolId (and its stop row). */
export function studentsForItem<T extends RunStudent>(item: RunItem, students: T[] | null | undefined): T[] {
  const list = Array.isArray(students) ? students : [];
  if (item.kind === "stop") return list.filter((s) => s.stopId === item.routeStopId);
  return list.filter((s) => s.schoolId === item.schoolId || (!!item.routeStopId && s.stopId === item.routeStopId));
}

/** "No stop set (N)": children with no stop, or a stop that isn't on this route. */
export function studentsWithNoStop<T extends RunStudent>(
  students: T[] | null | undefined,
  stops: RunStopInput[] | null | undefined,
): T[] {
  const ids = new Set((Array.isArray(stops) ? stops : []).map((s) => s.id));
  return (Array.isArray(students) ? students : []).filter((s) => !s.stopId || !ids.has(s.stopId));
}

/** Q404: shown when the open trip went away because its day ended (no one closed it). */
export const DAY_ENDED_TEXT = "Yesterday's trip was left open. Start a new run when you're driving.";
/** Q416: the same notice when the trip is 2 or more days old (after a weekend). */
export const DAY_ENDED_OLDER_TEXT = "An earlier day's trip was left open. Start a new run when you're driving.";

/**
 * Q416: the day-ended wording. 1 day back → DAY_ENDED_TEXT; 2+ days back →
 * DAY_ENDED_OLDER_TEXT; the same day, a missing or unparsable date →
 * DAY_ENDED_TEXT. Plain YYYY-MM-DD school days (no zone math needed).
 */
export function dayEndedText(lastDate: string | null | undefined, today: string): string {
  const utcDay = (d: string | null | undefined): number | null => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d ?? "");
    return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  };
  const last = utcDay(lastDate);
  const now = utcDay(today);
  if (last === null || now === null) return DAY_ENDED_TEXT;
  const days = Math.round((now - last) / 86_400_000);
  return days >= 2 ? DAY_ENDED_OLDER_TEXT : DAY_ENDED_TEXT;
}

/**
 * Q404: which notice to show when the open trip goes away. null = the driver
 * closed it; "day" = the trip was from an earlier day; "office" = otherwise.
 */
export function closedNoticeKind(
  lastDate: string | null | undefined,
  today: string,
  closedAt: string | null | undefined,
): "office" | "day" | null {
  if (closedAt) return null;
  return lastDate && lastDate !== today ? "day" : "office";
}

/** The phone's calendar day as YYYY-MM-DD. */
export function localDateString(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** The AM/PM switch is remembered per route and local date. */
export function runStorageKey(routeId: string, localDate: string): string {
  return `sbt:run:${routeId}:${localDate}`;
}

export function readRunChoice(routeId: string, localDate: string, now: Date = new Date()): RunKind {
  try {
    const v = globalThis.localStorage?.getItem(runStorageKey(routeId, localDate));
    if (v === "am" || v === "pm") return v;
  } catch {
    // storage unavailable: fall through to the time of day
  }
  return now.getHours() < 12 ? "am" : "pm";
}

export function writeRunChoice(routeId: string, localDate: string, run: RunKind): void {
  try {
    globalThis.localStorage?.setItem(runStorageKey(routeId, localDate), run);
  } catch {
    // storage unavailable: the choice lasts this session only
  }
}

/** A clock time for the screen, e.g. "7:43 AM"; "" for a missing or invalid time. */
export function clockTime(value: string | null | undefined): string {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
