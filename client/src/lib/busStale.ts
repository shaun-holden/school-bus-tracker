/**
 * Q385c: a bus that has not sent a location for a while reads "Not updating".
 * Pure helpers; no React, no server imports.
 */

// Matches the server's 2-minute stale rule (Q385s, STALE_BUS_MS in pushEvents).
export const BUS_STALE_MS = 2 * 60 * 1000;

/** A valid Date from a Date or date string; null for null, undefined or an invalid date. */
export function parseBusTime(value: Date | string | null | undefined): Date | null {
  if (value == null || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * True when the bus's last location is more than BUS_STALE_MS old. A missing or
 * invalid time is not stale, and a time in the future (phone clock behind) is fresh.
 */
export function isBusStale(
  lastUpdated: Date | string | null | undefined,
  now: Date | number = Date.now(),
): boolean {
  const last = parseBusTime(lastUpdated);
  if (!last) return false;
  const nowMs = typeof now === "number" ? now : now.getTime();
  return nowMs - last.getTime() > BUS_STALE_MS;
}

/**
 * The phone's local clock time, e.g. "3:56 PM". When the time is not today on the
 * phone's calendar (Q385e), the short weekday and date go first: "Mon Dec 14, 3:56 PM".
 * "" for a missing or invalid time.
 */
export function formatClockTime(
  lastUpdated: Date | string | null | undefined,
  now: Date | number = Date.now(),
): string {
  const last = parseBusTime(lastUpdated);
  if (!last) return "";
  const time = last.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const today = typeof now === "number" ? new Date(now) : now;
  const sameDay =
    last.getFullYear() === today.getFullYear() &&
    last.getMonth() === today.getMonth() &&
    last.getDate() === today.getDate();
  if (sameDay) return time;
  const weekday = last.toLocaleDateString([], { weekday: "short" });
  const month = last.toLocaleDateString([], { month: "short" });
  return `${weekday} ${month} ${last.getDate()}, ${time}`;
}
