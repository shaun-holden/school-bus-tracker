// Q393p1 (decision G): the trip's effective start and end (server/tripCsv.ts,
// pure, no database). Every fix targets the original driver event; the
// newest fix (latest recordedAt, then id) is the current value.
import { describe, it, expect } from 'vitest';
import { effectiveTripTimes, newestFirst, type TimesEvent } from '../server/tripCsv';

const ROW_START = new Date('2026-03-20T12:00:00Z');
const ROW_END = new Date('2026-03-20T13:00:00Z');
const trip = { startedAt: ROW_START, endedAt: ROW_END };

const ev = (id: string, extra: Partial<TimesEvent>): TimesEvent => ({
  id,
  eventType: 'depart_homebase',
  source: 'tap',
  replacesEventId: null,
  occurredAt: ROW_START,
  recordedAt: ROW_START,
  ...extra,
});
const depart = ev('d', {});
const arrive = ev('a', { eventType: 'arrive_homebase', occurredAt: ROW_END, recordedAt: ROW_END });
const fix = (id: string, target: TimesEvent, at: string, recorded: string, eventType = target.eventType): TimesEvent =>
  ev(id, { eventType, source: 'admin_fix', replacesEventId: target.id, occurredAt: new Date(at), recordedAt: new Date(recorded) });

describe('effectiveTripTimes', () => {
  it('no fix → the trips row times', () => {
    expect(effectiveTripTimes(trip, [depart, arrive])).toEqual({ startedAt: ROW_START, endedAt: ROW_END });
  });

  it('one start fix → its time; the end is untouched', () => {
    const f = fix('f1', depart, '2026-03-20T11:55:00Z', '2026-03-21T09:00:00Z');
    expect(effectiveTripTimes(trip, [depart, arrive, f])).toEqual({ startedAt: f.occurredAt, endedAt: ROW_END });
  });

  it('two fixes → the newest by recordedAt, whatever the order given (red if the oldest fix is taken)', () => {
    const older = fix('f1', depart, '2026-03-20T11:50:00Z', '2026-03-21T09:00:00Z');
    const newer = fix('f2', depart, '2026-03-20T11:58:00Z', '2026-03-21T10:00:00Z');
    expect(effectiveTripTimes(trip, [newer, depart, older]).startedAt).toEqual(newer.occurredAt);
    expect(effectiveTripTimes(trip, [older, depart, newer]).startedAt).toEqual(newer.occurredAt);
  });

  it('the same recordedAt → the higher id wins', () => {
    const a = fix('f-a', depart, '2026-03-20T11:50:00Z', '2026-03-21T09:00:00Z');
    const b = fix('f-b', depart, '2026-03-20T11:58:00Z', '2026-03-21T09:00:00Z');
    expect(effectiveTripTimes(trip, [a, b, depart]).startedAt).toEqual(b.occurredAt);
    expect([a, b].sort(newestFirst).map((e) => e.id)).toEqual(['f-b', 'f-a']);
  });

  it('a void → the row time (a start or end can\'t be removed)', () => {
    const v = fix('v1', depart, ROW_START.toISOString(), '2026-03-21T09:00:00Z', 'void');
    expect(effectiveTripTimes(trip, [depart, v]).startedAt).toEqual(ROW_START);
  });

  it('a void newer than a fix → the row time; a fix newer than a void → the fix', () => {
    const f = fix('f1', depart, '2026-03-20T11:50:00Z', '2026-03-21T09:00:00Z');
    const v = fix('v1', depart, ROW_START.toISOString(), '2026-03-21T10:00:00Z', 'void');
    expect(effectiveTripTimes(trip, [depart, f, v]).startedAt).toEqual(ROW_START);
    const f2 = fix('f2', depart, '2026-03-20T11:52:00Z', '2026-03-21T11:00:00Z');
    expect(effectiveTripTimes(trip, [depart, f, v, f2]).startedAt).toEqual(f2.occurredAt);
  });

  it('an end fix → the end; an open trip (no row end) gets it too', () => {
    const f = fix('f1', arrive, '2026-03-20T13:05:00Z', '2026-03-21T09:00:00Z');
    expect(effectiveTripTimes(trip, [depart, arrive, f]).endedAt).toEqual(f.occurredAt);
    expect(effectiveTripTimes({ startedAt: ROW_START, endedAt: null }, [depart]).endedAt).toBeNull();
  });

  it('a fix of a stop time leaves the start and end alone', () => {
    const stop = ev('s', { eventType: 'stop_arrive', occurredAt: new Date('2026-03-20T12:10:00Z') });
    const f = fix('f1', stop, '2026-03-20T12:11:00Z', '2026-03-21T09:00:00Z');
    expect(effectiveTripTimes(trip, [depart, arrive, stop, f])).toEqual({ startedAt: ROW_START, endedAt: ROW_END });
  });
});
