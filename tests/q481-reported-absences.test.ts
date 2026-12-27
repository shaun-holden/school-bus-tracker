// Q481 (DUP-5): the office's "Absences reported by parents" card.
//  - pickReportedAbsences (pure): absences only, one line per child and day
//    (the newest), names from the loaded lists, "Unknown student" / "No route".
//  - Source checks: the card stands in the Attendance tab of the admin
//    dashboard, and the parent's note is never put in as HTML.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { pickReportedAbsences, UNKNOWN_STUDENT, NO_ROUTE } from '../client/src/components/admin/reportedAbsenceRows';

const ROOT = path.join(__dirname, '..');
const CARD = fs.readFileSync(path.join(ROOT, 'client/src/components/admin/ReportedAbsences.tsx'), 'utf8');
const DASH = fs.readFileSync(path.join(ROOT, 'client/src/pages/admin-dashboard.tsx'), 'utf8');

const students = [
  { id: 's1', firstName: 'Ava', lastName: 'Test' },
  { id: 's2', firstName: 'Ben', lastName: 'Test' },
  { id: 's3', firstName: '', lastName: '' },
];
const routes = [{ id: 'r1', name: 'Route North' }];
const row = (o: Record<string, unknown>) => ({ date: '2027-03-10T17:00:00.000Z', routeId: 'r1', isAbsent: true, ...o });

describe('Q481 pickReportedAbsences', () => {
  it('only rows with isAbsent true (red if rows that are not absences show)', () => {
    const lines = pickReportedAbsences([
      row({ id: 'a1', studentId: 's1', notes: 'sick' }),
      row({ id: 'a2', studentId: 's2', isAbsent: false, notes: 'present row' }),
      row({ id: 'a3', studentId: 's2', isAbsent: null }),
    ], students, routes);
    expect(lines.map((l) => l.id)).toEqual(['a1']);
  });

  it('one line per child and day: the newest report wins', () => {
    const lines = pickReportedAbsences([
      row({ id: 'a1', studentId: 's1', notes: 'old', createdAt: '2027-03-09T10:00:00.000Z' }),
      row({ id: 'a2', studentId: 's1', notes: 'new', createdAt: '2027-03-09T12:00:00.000Z' }),
      row({ id: 'a3', studentId: 's1', notes: 'older', createdAt: '2027-03-08T09:00:00.000Z' }),
    ], students, routes);
    expect(lines).toHaveLength(1);
    expect(lines[0].note).toBe('new');
  });

  it('the same child on two days gives two lines', () => {
    const lines = pickReportedAbsences([
      row({ id: 'a1', studentId: 's1' }),
      row({ id: 'a2', studentId: 's1', date: '2027-03-11T17:00:00.000Z' }),
    ], students, routes);
    expect(lines).toHaveLength(2);
  });

  it('names from the lists; unknown child, blank name and missing route', () => {
    const lines = pickReportedAbsences([
      row({ id: 'a1', studentId: 's1', notes: 'n1' }),
      row({ id: 'a2', studentId: 'gone', routeId: 'r9' }),
      row({ id: 'a3', studentId: 's3', routeId: null }),
    ], students, routes);
    const byId = Object.fromEntries(lines.map((l) => [l.id, l]));
    expect(byId.a1).toMatchObject({ studentName: 'Ava Test', routeName: 'Route North', note: 'n1' });
    expect(byId.a2).toMatchObject({ studentName: UNKNOWN_STUDENT, routeName: NO_ROUTE, note: '' });
    expect(byId.a3).toMatchObject({ studentName: UNKNOWN_STUDENT, routeName: NO_ROUTE });
  });

  it('bad input (not arrays, null rows) gives an empty list, never a throw', () => {
    expect(pickReportedAbsences(undefined, undefined, undefined)).toEqual([]);
    expect(pickReportedAbsences({ message: 'x' }, null, 'x')).toEqual([]);
    expect(pickReportedAbsences([null, row({ id: 'a1', studentId: '' })], students, routes)).toEqual([]);
  });
});

describe('Q481 the card on the page', () => {
  it('the Attendance tab shows <ReportedAbsences /> at its top (red if the card is taken out)', () => {
    expect(DASH).toMatch(/import \{ ReportedAbsences \} from "@\/components\/admin\/ReportedAbsences";/);
    const tab = DASH.indexOf('<TabsContent value="attendance">');
    expect(tab).toBeGreaterThan(-1);
    const next = DASH.indexOf('<TabsContent', tab + 1);
    const body = DASH.slice(tab, next === -1 ? undefined : next);
    expect(body).toMatch(/^<TabsContent value="attendance">\s*<ReportedAbsences \/>/);
    expect(DASH.match(/<ReportedAbsences \/>/g)).toHaveLength(1);
  });

  it('the card has the title, the three states and the retry button', () => {
    expect(CARD).toContain('Absences reported by parents');
    expect(CARD).toContain("Couldn't load absences. Try again.");
    expect(CARD).toContain('No absences reported for this day.');
    expect(CARD).toMatch(/onClick=\{\(\) => refetch\(\)\}/);
    expect(CARD).toContain('pickReportedAbsences(data, students, routes)');
  });

  it('reads GET /api/attendance, with no date for the school\'s today, and does not poll', () => {
    expect(CARD).toContain('"/api/attendance"');
    expect(CARD).toContain('/api/attendance?date=${encodeURIComponent(day)}');
    expect(CARD).not.toMatch(/refetchInterval/);
  });

  it('the note is never put in as HTML', () => {
    expect(CARD).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
    expect(CARD).toMatch(/\{line\.note\}/);
  });
});
