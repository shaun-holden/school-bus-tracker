// Q416: the Run tab's day-ended notice uses the school's day from
// trips/current (`today`), and its wording says "An earlier day's trip" when
// the trip is 2+ days old (after a weekend). Unit test, no DB: the helper is
// pure, and RunView.tsx is read as text (a .tsx can't be imported here).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dayEndedText, DAY_ENDED_TEXT, DAY_ENDED_OLDER_TEXT } from '../client/src/lib/runStops';

const RUN = readFileSync(resolve(__dirname, '..', 'client/src/components/driver/RunView.tsx'), 'utf8');

describe('Q416 dayEndedText', () => {
  it('the older-day text is the agreed wording', () => {
    expect(DAY_ENDED_OLDER_TEXT).toBe("An earlier day's trip was left open. Start a new run when you're driving.");
  });

  it('1 day back → "Yesterday\'s trip…"', () => {
    expect(dayEndedText('2026-12-17', '2026-12-18')).toBe(DAY_ENDED_TEXT);
  });

  it('3 days back across a weekend (Friday → Monday) → "An earlier day\'s trip…" (red if 2+ days says "Yesterday\'s")', () => {
    expect(dayEndedText('2026-12-18', '2026-12-21')).toBe(DAY_ENDED_OLDER_TEXT);
    expect(dayEndedText('2026-12-16', '2026-12-18')).toBe(DAY_ENDED_OLDER_TEXT);
  });

  it('a month and a year boundary count by calendar day', () => {
    expect(dayEndedText('2026-11-30', '2026-12-01')).toBe(DAY_ENDED_TEXT);
    expect(dayEndedText('2026-11-29', '2026-12-01')).toBe(DAY_ENDED_OLDER_TEXT);
    expect(dayEndedText('2026-12-31', '2027-01-01')).toBe(DAY_ENDED_TEXT);
  });

  it('the same day, a missing date or an unparsable one → "Yesterday\'s trip…" (never throws)', () => {
    expect(dayEndedText('2026-12-18', '2026-12-18')).toBe(DAY_ENDED_TEXT);
    expect(dayEndedText(null, '2026-12-18')).toBe(DAY_ENDED_TEXT);
    expect(dayEndedText(undefined, '2026-12-18')).toBe(DAY_ENDED_TEXT);
    expect(dayEndedText('not-a-date', '2026-12-18')).toBe(DAY_ENDED_TEXT);
    expect(dayEndedText('2026-12-10', 'bad')).toBe(DAY_ENDED_TEXT);
  });
});

describe('Q416 RunView uses the school day', () => {
  it('the trips/current query type carries today, closedNoticeKind gets tripData?.today ?? localDateString() (red if RunView passes the phone date only)', () => {
    expect(RUN).toContain('useQuery<{ trip: Trip | null; today?: string }>({');
    expect(RUN).toContain('closedNoticeKind(lastTripDateRef.current, tripData?.today ?? localDateString(), closedAt)');
  });

  it('the ended trip\'s date is captured before the ref is cleared, and the notice renders dayEndedText with the school day', () => {
    const capture = RUN.indexOf('const lastDate = lastTripDateRef.current;');
    const cleared = RUN.indexOf('lastTripDateRef.current = null;');
    expect(capture).toBeGreaterThan(-1);
    expect(capture).toBeLessThan(cleared);
    expect(RUN).toContain('setDayEndedFrom(lastDate);');
    expect(RUN).toContain('{dayEndedText(dayEndedFrom, tripData?.today ?? localDateString())}');
  });
});
