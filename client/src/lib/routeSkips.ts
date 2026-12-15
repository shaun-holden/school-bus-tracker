// Q359: route skip days ("No bus days"), client side. The API contract is in
// the approved plan (plans/q359-route-skip-days-approved.md); the DTO is
// declared here on purpose (no import from shared/schema.ts). Pure, no
// imports: Node unit tests import it.
//
// Dates are company-LOCAL calendar dates ("YYYY-MM-DD"). They are formatted
// anchored to UTC midnight with timeZone "UTC", so a date never shifts a day
// (never `new Date("YYYY-MM-DD")` read in local time). The server decides
// "today" (`activeToday`); the client does no time-zone math.

export type RouteSkipDto = {
  id: string;
  routeId: string;
  routeName: string;
  startDate: string;
  endDate: string;
  reason: string | null;
  activeToday: boolean;
  createdAt: string;
};

export type ParentRouteSkipDto = RouteSkipDto & { childFirstNames: string[] };

export const ROUTE_SKIP_REASON_MAX = 100;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const WITH_WEEKDAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
const NO_WEEKDAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

// One "YYYY-MM-DD" as "Mon, Dec 22" (or "Dec 22"). A value that isn't a real
// date is shown as it came.
function formatOne(date: string, weekday: boolean): string {
  if (!DATE_ONLY.test(date)) return date;
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return (weekday ? WITH_WEEKDAY : NO_WEEKDAY).format(d);
}

// "Mon, Dec 22" for one day, "Mon, Dec 22 – Fri, Jan 2" for a range.
export function formatSkipDates(start: string, end: string, opts: { weekday?: boolean } = {}): string {
  const weekday = opts.weekday !== false;
  const first = formatOne(start, weekday);
  if (!end || end === start) return first;
  return `${first} – ${formatOne(end, weekday)}`;
}

// "Not running today" while the skip covers the company's today, otherwise
// "Not running Dec 22 – Jan 2" (or one date).
export function skipHeadline(dto: Pick<RouteSkipDto, "startDate" | "endDate" | "activeToday">): string {
  if (dto.activeToday) return "Not running today";
  return `Not running ${formatSkipDates(dto.startDate, dto.endDate, { weekday: false })}`;
}

// "Ava", "Ava and Ben", "Ava, Ben and Cy".
function joinNames(names: string[]): string {
  const list = names.filter((n) => typeof n === "string" && n.trim().length > 0).map((n) => n.trim());
  if (list.length <= 1) return list[0] ?? "";
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

// Parent banner line: "No pickup today for Ava (Route 5)" or
// "No pickup Mon, Dec 22 – Fri, Jan 2 for Ava (Route 5)".
export function parentSkipLine(dto: ParentRouteSkipDto): string {
  const when = dto.activeToday ? "today" : formatSkipDates(dto.startDate, dto.endDate);
  const names = joinNames(dto.childFirstNames ?? []);
  return names ? `No pickup ${when} for ${names} (${dto.routeName})` : `No pickup ${when} (${dto.routeName})`;
}

// Driver banner line: "Route 5: Not running today" (or the dates).
export function driverSkipLine(dto: RouteSkipDto): string {
  return `${dto.routeName}: ${skipHeadline(dto)}`;
}

// The parent banner shows up to 3 items, then "+N more".
export const BANNER_MAX_ITEMS = 3;
export function bannerItems<T>(items: T[]): { shown: T[]; more: number } {
  return { shown: items.slice(0, BANNER_MAX_ITEMS), more: Math.max(0, items.length - BANNER_MAX_ITEMS) };
}

// The device's own today as "YYYY-MM-DD", for the date inputs' `min` only (a
// hint: the server checks against the company's today).
export function deviceTodayHint(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
