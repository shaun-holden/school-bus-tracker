// Q393a: the company's calendar day for a trip, as YYYY-MM-DD.
// Pure (no imports), so unit tests run without a database.

/**
 * Q393l: the zone of an EXISTING company row. Its timezone column may be
 * empty (NULL); then the app-wide day rule is UTC, the same as the stop and
 * journey day queries use. (A missing company row is a 500 at the caller,
 * never this.)
 * Q393n1: a zone Intl doesn't know is UTC too, so the JS day and the SQL day
 * (which would throw on it) always use the same valid zone.
 */
export function companyZone(timezone: string | null | undefined): string {
  const zone = timezone && timezone.trim() ? timezone.trim() : '';
  if (!zone) return 'UTC';
  // Q393p1: only UTC or an IANA-shaped name (Area/Place, e.g. Etc/GMT+5).
  // A bare offset such as +05:30 is refused: Postgres reads its sign the
  // other way, so the JS and SQL days would disagree.
  if (zone !== 'UTC' && !/^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+$/.test(zone)) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone;
  } catch {
    return 'UTC';
  }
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

/**
 * Q397 (D2): the run of `now` in the company zone: 'am' before 12:00
 * local, else 'pm'. An empty or unknown zone uses UTC (companyZone).
 */
export function runForTime(timezone: string | null | undefined, now: Date = new Date()): 'am' | 'pm' {
  const zone = companyZone(timezone);
  let hour = now.getUTCHours();
  try {
    const h = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' })
      .formatToParts(now)
      .find((p) => p.type === 'hour')?.value;
    const n = Number(h);
    if (h !== undefined && Number.isInteger(n) && n >= 0 && n <= 23) hour = n;
  } catch {
    // unknown zone: the UTC hour above
  }
  return hour < 12 ? 'am' : 'pm';
}
