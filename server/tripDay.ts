// Q393a: the company's calendar day for a trip, as YYYY-MM-DD.
// Pure (no imports), so unit tests run without a database.

/**
 * Q393l: the zone of an EXISTING company row. Its timezone column may be
 * empty (NULL); then the app-wide day rule is UTC, the same as the stop and
 * journey day queries use. (A missing company row is a 500 at the caller,
 * never this.)
 */
export function companyZone(timezone: string | null | undefined): string {
  return timezone && timezone.trim() ? timezone.trim() : 'UTC';
}

/**
 * The calendar day of `now` in `timezone` (an IANA name such as
 * America/New_York). An empty or unknown zone falls back to UTC.
 */
export function tripLocalDate(timezone: string | null | undefined, now: Date = new Date()): string {
  const zone = companyZone(timezone);
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    const y = get('year');
    const m = get('month');
    const d = get('day');
    if (/^\d{4}$/.test(y) && /^\d{2}$/.test(m) && /^\d{2}$/.test(d)) return `${y}-${m}-${d}`;
  } catch {
    // unknown zone: fall through to UTC
  }
  return now.toISOString().slice(0, 10);
}
