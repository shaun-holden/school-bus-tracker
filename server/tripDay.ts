// Q393a: the company's calendar day for a trip, as YYYY-MM-DD.
// Pure (no imports), so unit tests run without a database.

/**
 * The calendar day of `now` in `timezone` (an IANA name such as
 * America/New_York). An empty or unknown zone falls back to UTC.
 */
export function tripLocalDate(timezone: string | null | undefined, now: Date = new Date()): string {
  const zone = timezone && timezone.trim() ? timezone.trim() : 'UTC';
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
