// Q456: bad input on the driver's day writes. One walk through a day for
// driverA on route A: check-in, duty on, activate route, location, trip start,
// stop done / departure / skip, school arrival and departure, a late event,
// attendance, drop-off, children checked, arrive homebase, deactivate route,
// a vehicle issue, and an office task the driver completes. At each step the
// bad bodies go first: an empty body, an array, an unknown extra field, a
// missing id, a wrong type in each field, an unknown status word, a time far
// in the past and one in the future, a 5,000-character note. Each must be a
// 4xx (never a 500) with only fixed safeIssues texts and the sent value
// nowhere in the reply, and no trip, event, visit, attendance or notice row
// written (read back). Then the correct request goes once and must still work
// (2xx), so the bad ones left nothing behind; the walk goes on from there.
// What the app accepts today is pinned (OUTCOME 'accepted'; the row it wrote is
// put back) and listed in dev2-q456-report.md. q133 covers the location
// ranges, so location only gets the shape cases here. Real HTTP + real
// Postgres. Logins: 2 (cap 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import {
  attendance, buses, busJourneys, driverShiftReports, driverTasks, parentNotifications, routeStopCompletions,
  schoolVisits, studentAttendance, systemNotifications, tripEvents, trips, users, vehicleIssues,
} from '@shared/schema';
import { SAFE_ISSUE_MESSAGES } from '../../server/zodIssues';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

type Kind = 'id' | 'text' | 'enum' | 'bool' | 'time' | 'num';
type Body = Record<string, unknown> | unknown[];
interface Step {
  name: string;
  as: 'driverA' | 'adminA';
  method: 'post' | 'patch' | 'put';
  path: () => string;
  base: () => Record<string, unknown>;
  fields?: Record<string, Kind>;
  /** After the control: keep what later steps need. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  after?: (body: any) => void;
}

const LONG = 'Q' + 'z'.repeat(4999);
const SENT_NUMBER = 456456;
const state = { tripId: '', visitId: '', taskId: '' };

const STEPS: Step[] = [
  {
    name: 'POST /api/driver-check-in', as: 'driverA', method: 'post', path: () => '/api/driver-check-in',
    base: () => ({ driverId: h.ids.driverA, fuelLevel: 'Full', interiorClean: true, exteriorClean: true, routeId: h.ids.routeA, busId: h.ids.busA }),
    fields: { driverId: 'id', routeId: 'id', busId: 'id', fuelLevel: 'enum', interiorClean: 'bool' },
  },
  {
    name: 'PATCH /api/driver/duty-status', as: 'driverA', method: 'patch', path: () => '/api/driver/duty-status',
    base: () => ({ isOnDuty: true }),
    fields: { isOnDuty: 'bool' },
  },
  { name: 'POST /api/driver/activate-route', as: 'driverA', method: 'post', path: () => '/api/driver/activate-route', base: () => ({}) },
  {
    name: 'POST /api/driver/update-location', as: 'driverA', method: 'post', path: () => '/api/driver/update-location',
    base: () => ({ latitude: 41.88, longitude: -87.63 }),
    fields: { latitude: 'num', longitude: 'num' },
  },
  {
    name: 'POST /api/driver/trips/start', as: 'driverA', method: 'post', path: () => '/api/driver/trips/start',
    base: () => ({ routeId: h.ids.routeA, run: 'am' }),
    fields: { routeId: 'id', run: 'enum' },
    after: (b) => { state.tripId = b.trip.id; },
  },
  {
    name: 'POST /api/driver/mark-stop-completed', as: 'driverA', method: 'post', path: () => '/api/driver/mark-stop-completed',
    base: () => ({ routeStopId: h.ids.stopA1, routeId: h.ids.routeA }),
    fields: { routeStopId: 'id', routeId: 'id' },
  },
  {
    name: 'POST /api/driver/stop-departure', as: 'driverA', method: 'post', path: () => '/api/driver/stop-departure',
    base: () => ({ routeStopId: h.ids.stopA1, routeId: h.ids.routeA }),
    fields: { routeStopId: 'id', routeId: 'id' },
  },
  {
    name: 'POST /api/driver/stop-skip', as: 'driverA', method: 'post', path: () => '/api/driver/stop-skip',
    base: () => ({ routeId: h.ids.routeA, routeStopId: h.ids.stopA2 }),
    fields: { routeId: 'id', routeStopId: 'id' },
  },
  {
    name: 'POST /api/driver-school-arrival', as: 'driverA', method: 'post', path: () => '/api/driver-school-arrival',
    base: () => ({ schoolId: h.ids.schoolA }),
    fields: { schoolId: 'id' },
    after: (b) => { state.visitId = b.id ?? b.visit?.id; },
  },
  {
    name: 'POST /api/driver-school-departure', as: 'driverA', method: 'post', path: () => '/api/driver-school-departure',
    base: () => ({ visitId: state.visitId }),
    fields: { visitId: 'id' },
  },
  {
    name: 'POST /api/driver/trips/:id/late-event', as: 'driverA', method: 'post', path: () => `/api/driver/trips/${state.tripId}/late-event`,
    base: () => ({ eventType: 'stop_arrive', routeStopId: h.ids.stopA2, occurredAt: new Date().toISOString(), reason: 'Q456 late note' }),
    fields: { eventType: 'enum', routeStopId: 'id', occurredAt: 'time', reason: 'text' },
  },
  {
    name: 'POST /api/student-attendance', as: 'driverA', method: 'post', path: () => '/api/student-attendance',
    base: () => ({ studentId: h.ids.studentA, status: 'present' }),
    fields: { studentId: 'id', status: 'enum' },
  },
  {
    name: 'POST /api/driver/student-dropoff', as: 'driverA', method: 'post', path: () => '/api/driver/student-dropoff',
    base: () => ({ studentId: h.ids.studentA }),
    fields: { studentId: 'id' },
  },
  {
    name: 'POST /api/driver/trips/:id/children-checked', as: 'driverA', method: 'post',
    path: () => `/api/driver/trips/${state.tripId}/children-checked`, base: () => ({}),
  },
  { name: 'POST /api/driver/arrive-homebase', as: 'driverA', method: 'post', path: () => '/api/driver/arrive-homebase', base: () => ({}) },
  { name: 'POST /api/driver/deactivate-route', as: 'driverA', method: 'post', path: () => '/api/driver/deactivate-route', base: () => ({}) },
  {
    name: 'POST /api/vehicle-issues', as: 'driverA', method: 'post', path: () => '/api/vehicle-issues',
    base: () => ({ busId: h.ids.busA, issueType: 'Tire', description: 'Q456 low tire', severity: 'normal' }),
    fields: { busId: 'id', issueType: 'text', description: 'text' },
  },
  {
    name: 'POST /api/driver-tasks', as: 'adminA', method: 'post', path: () => '/api/driver-tasks',
    base: () => ({ title: 'Q456 task', description: 'Q456 check mirrors', assignedToId: h.ids.driverA, priority: 'normal' }),
    fields: { title: 'text', description: 'text', assignedToId: 'id', dueDate: 'time' },
    after: (b) => { state.taskId = b.id; },
  },
  {
    name: 'PUT /api/driver-tasks/:taskId/complete', as: 'driverA', method: 'put', path: () => `/api/driver-tasks/${state.taskId}/complete`,
    base: () => ({ isCompleted: true }),
    fields: { isCompleted: 'bool' },
  },
];

interface Variant { label: string; body: () => Body; sent?: string }

function variants(s: Step): Variant[] {
  const v: Variant[] = [
    { label: 'empty body', body: () => ({}) },
    { label: 'an array', body: () => [s.base()] },
    { label: 'an unknown extra field', body: () => ({ ...s.base(), zzQ456Unknown: 'Q456-EXTRA' }) },
  ];
  const without = (f: string) => () => { const b = s.base(); delete b[f]; return b; };
  for (const [f, kind] of Object.entries(s.fields ?? {})) {
    const set = (val: unknown) => () => ({ ...s.base(), [f]: val });
    if (kind === 'id') {
      v.push({ label: `${f}: missing`, body: without(f) });
      v.push({ label: `${f}: a number`, body: set(SENT_NUMBER), sent: String(SENT_NUMBER) });
      v.push({ label: `${f}: an object`, body: set({ q456: 'Q456-OBJ' }), sent: 'Q456-OBJ' });
      v.push({ label: `${f}: ''`, body: set('') });
    } else if (kind === 'text') {
      v.push({ label: `${f}: a number`, body: set(SENT_NUMBER), sent: String(SENT_NUMBER) });
      v.push({ label: `${f}: ''`, body: set('') });
      v.push({ label: `${f}: 5,000 characters`, body: set(LONG), sent: 'zzzzzzzzzz' });
    } else if (kind === 'enum') {
      v.push({ label: `${f}: an unknown word`, body: set('q456-bogus'), sent: 'q456-bogus' });
      v.push({ label: `${f}: a number`, body: set(SENT_NUMBER), sent: String(SENT_NUMBER) });
    } else if (kind === 'bool') {
      v.push({ label: `${f}: the word 'yes'`, body: set('Q456-yes'), sent: 'Q456-yes' });
      v.push({ label: `${f}: a number`, body: set(SENT_NUMBER), sent: String(SENT_NUMBER) });
    } else if (kind === 'time') {
      v.push({ label: `${f}: far in the past`, body: set('2001-01-01T08:00:00Z') });
      v.push({ label: `${f}: a day in the future`, body: set(new Date(Date.now() + 86_400_000).toISOString()) });
      v.push({ label: `${f}: not a time`, body: set('Q456-NOTATIME'), sent: 'Q456-NOTATIME' });
    } else if (kind === 'num') {
      v.push({ label: `${f}: a word`, body: set('Q456-WORD'), sent: 'Q456-WORD' });
      v.push({ label: `${f}: missing`, body: without(f) });
    }
  }
  return v;
}

/** What each case gives today: a 4xx = refused (nothing written); 'accepted' = taken ('Accepted today' in the
 * report; the row it wrote is put back); 'gap' = a 500 today (an it.todo, 'Gaps found' in the report). */
const OUTCOME: Record<string, number | 'accepted' | 'gap'> = {
  'POST /api/driver-check-in | empty body': 400,
  'POST /api/driver-check-in | an array': 400,
  'POST /api/driver-check-in | an unknown extra field': 'accepted',
  'POST /api/driver-check-in | driverId: missing': 400,
  'POST /api/driver-check-in | driverId: a number': 404,
  'POST /api/driver-check-in | driverId: an object': 404,
  'POST /api/driver-check-in | driverId: \'\'': 400,
  'POST /api/driver-check-in | routeId: missing': 400,
  'POST /api/driver-check-in | routeId: a number': 404,
  'POST /api/driver-check-in | routeId: an object': 404,
  'POST /api/driver-check-in | routeId: \'\'': 400,
  'POST /api/driver-check-in | busId: missing': 400,
  'POST /api/driver-check-in | busId: a number': 404,
  'POST /api/driver-check-in | busId: an object': 404,
  'POST /api/driver-check-in | busId: \'\'': 400,
  'POST /api/driver-check-in | fuelLevel: an unknown word': 'accepted',
  'POST /api/driver-check-in | fuelLevel: a number': 'accepted',
  'POST /api/driver-check-in | interiorClean: the word \'yes\'': 'accepted',
  'POST /api/driver-check-in | interiorClean: a number': 'accepted',
  'PATCH /api/driver/duty-status | empty body': 'accepted',
  'PATCH /api/driver/duty-status | an array': 'accepted',
  'PATCH /api/driver/duty-status | an unknown extra field': 'accepted',
  'PATCH /api/driver/duty-status | isOnDuty: the word \'yes\'': 'accepted',
  'PATCH /api/driver/duty-status | isOnDuty: a number': 'accepted',
  'POST /api/driver/activate-route | empty body': 'accepted',
  'POST /api/driver/activate-route | an array': 'accepted',
  'POST /api/driver/activate-route | an unknown extra field': 'accepted',
  'POST /api/driver/update-location | empty body': 400,
  'POST /api/driver/update-location | an array': 400,
  'POST /api/driver/update-location | an unknown extra field': 'accepted',
  'POST /api/driver/update-location | latitude: a word': 400,
  'POST /api/driver/update-location | latitude: missing': 400,
  'POST /api/driver/update-location | longitude: a word': 400,
  'POST /api/driver/update-location | longitude: missing': 400,
  'POST /api/driver/trips/start | empty body': 400,
  'POST /api/driver/trips/start | an array': 400,
  'POST /api/driver/trips/start | an unknown extra field': 400,
  'POST /api/driver/trips/start | routeId: missing': 400,
  'POST /api/driver/trips/start | routeId: a number': 400,
  'POST /api/driver/trips/start | routeId: an object': 400,
  'POST /api/driver/trips/start | routeId: \'\'': 400,
  'POST /api/driver/trips/start | run: an unknown word': 400,
  'POST /api/driver/trips/start | run: a number': 400,
  'POST /api/driver/mark-stop-completed | empty body': 400,
  'POST /api/driver/mark-stop-completed | an array': 400,
  'POST /api/driver/mark-stop-completed | an unknown extra field': 'accepted',
  'POST /api/driver/mark-stop-completed | routeStopId: missing': 400,
  'POST /api/driver/mark-stop-completed | routeStopId: a number': 400,
  'POST /api/driver/mark-stop-completed | routeStopId: an object': 400,
  'POST /api/driver/mark-stop-completed | routeStopId: \'\'': 400,
  'POST /api/driver/mark-stop-completed | routeId: missing': 400,
  'POST /api/driver/mark-stop-completed | routeId: a number': 400,
  'POST /api/driver/mark-stop-completed | routeId: an object': 400,
  'POST /api/driver/mark-stop-completed | routeId: \'\'': 400,
  'POST /api/driver/stop-departure | empty body': 400,
  'POST /api/driver/stop-departure | an array': 400,
  'POST /api/driver/stop-departure | an unknown extra field': 400,
  'POST /api/driver/stop-departure | routeStopId: missing': 400,
  'POST /api/driver/stop-departure | routeStopId: a number': 400,
  'POST /api/driver/stop-departure | routeStopId: an object': 400,
  'POST /api/driver/stop-departure | routeStopId: \'\'': 400,
  'POST /api/driver/stop-departure | routeId: missing': 400,
  'POST /api/driver/stop-departure | routeId: a number': 400,
  'POST /api/driver/stop-departure | routeId: an object': 400,
  'POST /api/driver/stop-departure | routeId: \'\'': 400,
  'POST /api/driver/stop-skip | empty body': 400,
  'POST /api/driver/stop-skip | an array': 400,
  'POST /api/driver/stop-skip | an unknown extra field': 400,
  'POST /api/driver/stop-skip | routeId: missing': 400,
  'POST /api/driver/stop-skip | routeId: a number': 400,
  'POST /api/driver/stop-skip | routeId: an object': 400,
  'POST /api/driver/stop-skip | routeId: \'\'': 400,
  'POST /api/driver/stop-skip | routeStopId: missing': 400,
  'POST /api/driver/stop-skip | routeStopId: a number': 400,
  'POST /api/driver/stop-skip | routeStopId: an object': 400,
  'POST /api/driver/stop-skip | routeStopId: \'\'': 400,
  'POST /api/driver-school-arrival | empty body': 400,
  'POST /api/driver-school-arrival | an array': 400,
  'POST /api/driver-school-arrival | an unknown extra field': 'accepted',
  'POST /api/driver-school-arrival | schoolId: missing': 400,
  'POST /api/driver-school-arrival | schoolId: a number': 400,
  'POST /api/driver-school-arrival | schoolId: an object': 400,
  'POST /api/driver-school-arrival | schoolId: \'\'': 400,
  'POST /api/driver-school-departure | empty body': 400,
  'POST /api/driver-school-departure | an array': 400,
  'POST /api/driver-school-departure | an unknown extra field': 'accepted',
  'POST /api/driver-school-departure | visitId: missing': 400,
  'POST /api/driver-school-departure | visitId: a number': 400,
  'POST /api/driver-school-departure | visitId: an object': 400,
  'POST /api/driver-school-departure | visitId: \'\'': 400,
  'POST /api/driver/trips/:id/late-event | empty body': 400,
  'POST /api/driver/trips/:id/late-event | an array': 400,
  'POST /api/driver/trips/:id/late-event | an unknown extra field': 400,
  'POST /api/driver/trips/:id/late-event | eventType: an unknown word': 400,
  'POST /api/driver/trips/:id/late-event | eventType: a number': 400,
  'POST /api/driver/trips/:id/late-event | routeStopId: missing': 400,
  'POST /api/driver/trips/:id/late-event | routeStopId: a number': 400,
  'POST /api/driver/trips/:id/late-event | routeStopId: an object': 400,
  'POST /api/driver/trips/:id/late-event | routeStopId: \'\'': 400,
  'POST /api/driver/trips/:id/late-event | occurredAt: far in the past': 400,
  'POST /api/driver/trips/:id/late-event | occurredAt: a day in the future': 400,
  'POST /api/driver/trips/:id/late-event | occurredAt: not a time': 400,
  'POST /api/driver/trips/:id/late-event | reason: a number': 400,
  'POST /api/driver/trips/:id/late-event | reason: \'\'': 400,
  'POST /api/driver/trips/:id/late-event | reason: 5,000 characters': 400,
  'POST /api/student-attendance | empty body': 400,
  'POST /api/student-attendance | an array': 400,
  'POST /api/student-attendance | an unknown extra field': 'accepted',
  'POST /api/student-attendance | studentId: missing': 400,
  'POST /api/student-attendance | studentId: a number': 400,
  'POST /api/student-attendance | studentId: an object': 400,
  'POST /api/student-attendance | studentId: \'\'': 400,
  'POST /api/student-attendance | status: an unknown word': 400,
  'POST /api/student-attendance | status: a number': 400,
  'POST /api/driver/student-dropoff | empty body': 400,
  'POST /api/driver/student-dropoff | an array': 400,
  'POST /api/driver/student-dropoff | an unknown extra field': 400,
  'POST /api/driver/student-dropoff | studentId: missing': 400,
  'POST /api/driver/student-dropoff | studentId: a number': 400,
  'POST /api/driver/student-dropoff | studentId: an object': 400,
  'POST /api/driver/student-dropoff | studentId: \'\'': 400,
  'POST /api/driver/trips/:id/children-checked | empty body': 'accepted',
  'POST /api/driver/trips/:id/children-checked | an array': 'accepted',
  'POST /api/driver/trips/:id/children-checked | an unknown extra field': 'accepted',
  'POST /api/driver/arrive-homebase | empty body': 'accepted',
  'POST /api/driver/arrive-homebase | an array': 'accepted',
  'POST /api/driver/arrive-homebase | an unknown extra field': 'accepted',
  'POST /api/driver/deactivate-route | empty body': 'accepted',
  'POST /api/driver/deactivate-route | an array': 'accepted',
  'POST /api/driver/deactivate-route | an unknown extra field': 'accepted',
  'POST /api/vehicle-issues | empty body': 400,
  'POST /api/vehicle-issues | an array': 400,
  'POST /api/vehicle-issues | an unknown extra field': 'accepted',
  'POST /api/vehicle-issues | busId: missing': 400,
  'POST /api/vehicle-issues | busId: a number': 400,
  'POST /api/vehicle-issues | busId: an object': 400,
  'POST /api/vehicle-issues | busId: \'\'': 400,
  'POST /api/vehicle-issues | issueType: a number': 400,
  'POST /api/vehicle-issues | issueType: \'\'': 'accepted',
  'POST /api/vehicle-issues | issueType: 5,000 characters': 'accepted',
  'POST /api/vehicle-issues | description: a number': 400,
  'POST /api/vehicle-issues | description: \'\'': 'accepted',
  'POST /api/vehicle-issues | description: 5,000 characters': 'accepted',
  'POST /api/driver-tasks | empty body': 400,
  'POST /api/driver-tasks | an array': 400,
  'POST /api/driver-tasks | an unknown extra field': 'accepted',
  'POST /api/driver-tasks | title: a number': 400,
  'POST /api/driver-tasks | title: \'\'': 'accepted',
  'POST /api/driver-tasks | title: 5,000 characters': 'accepted',
  'POST /api/driver-tasks | description: a number': 400,
  'POST /api/driver-tasks | description: \'\'': 'accepted',
  'POST /api/driver-tasks | description: 5,000 characters': 'accepted',
  'POST /api/driver-tasks | assignedToId: missing': 400,
  'POST /api/driver-tasks | assignedToId: a number': 400,
  'POST /api/driver-tasks | assignedToId: an object': 400,
  'POST /api/driver-tasks | assignedToId: \'\'': 404,
  'POST /api/driver-tasks | dueDate: far in the past': 'accepted',
  'POST /api/driver-tasks | dueDate: a day in the future': 'accepted',
  'POST /api/driver-tasks | dueDate: not a time': 400,
  'PUT /api/driver-tasks/:taskId/complete | empty body': 'accepted',
  'PUT /api/driver-tasks/:taskId/complete | an array': 'accepted',
  'PUT /api/driver-tasks/:taskId/complete | an unknown extra field': 'accepted',
  'PUT /api/driver-tasks/:taskId/complete | isCompleted: the word \'yes\'': 400,
  'PUT /api/driver-tasks/:taskId/complete | isCompleted: a number': 400,
};

// Watched tables, children first (new rows are deleted in this order on restore).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const WATCHED: { table: any; scope?: () => any }[] = [
  { table: tripEvents }, { table: routeStopCompletions }, { table: schoolVisits }, { table: studentAttendance },
  { table: attendance }, { table: parentNotifications }, { table: systemNotifications }, { table: vehicleIssues },
  { table: driverTasks }, { table: trips }, { table: busJourneys }, { table: driverShiftReports },
  { table: buses }, { table: users, scope: () => inArray(users.id, [h.ids.driverA, h.ids.adminA]) },
];
// Tables a refused write must not touch (the brief's "no trip, visit, attendance or notice row").
const DAY_TABLES = new Set([tripEvents, routeStopCompletions, schoolVisits, studentAttendance, attendance,
  parentNotifications, systemNotifications, vehicleIssues, driverTasks, trips, busJourneys, driverShiftReports]);

const agents = {} as Record<Step['as'], Agent>;
const results = new Map<string, { status: number; text: string; body: unknown; changed: string[] }>();
const controls = new Map<string, { status: number; text: string }>();

const key = (r: unknown) => JSON.stringify(r);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const snapshot = async (): Promise<any[][]> =>
  Promise.all(WATCHED.map((w) => (w.scope ? h.db.select().from(w.table).where(w.scope()) : h.db.select().from(w.table))));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function changedTables(before: any[][], after: any[][]): string[] {
  const out: string[] = [];
  for (let i = 0; i < WATCHED.length; i++) {
    if (key(before[i].map(key).sort()) !== key(after[i].map(key).sort())) {
      out.push(DAY_TABLES.has(WATCHED[i].table) ? `day:${i}` : `other:${i}`);
    }
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function restore(before: any[][]): Promise<void> {
  const now = await snapshot();
  for (let i = 0; i < WATCHED.length; i++) {
    const t = WATCHED[i].table;
    const was = new Map(before[i].map((r) => [r.id, r]));
    for (const r of now[i]) {
      const old = was.get(r.id);
      if (!old) await h.db.delete(t).where(eq(t.id, r.id));
      else if (key(old) !== key(r)) {
        const { id: _id, ...rest } = old;
        await h.db.update(t).set(rest).where(eq(t.id, r.id));
      }
    }
  }
  const again = await snapshot();
  expect(changedTables(before, again), 'rows put back').toEqual([]);
}

const send = (s: Step, body: Body) => agents[s.as][s.method](s.path()).send(body as object);

beforeAll(async () => {
  agents.driverA = await h.loginAs('driverA');
  agents.adminA = await h.loginAs('adminA');
  for (const s of STEPS) {
    for (const v of variants(s)) {
      const before = await snapshot();
      const res = await send(s, v.body());
      const changed = changedTables(before, await snapshot());
      results.set(`${s.name} | ${v.label}`, { status: res.status, text: res.text, body: res.body, changed });
      await restore(before);
    }
    const res = await send(s, s.base());
    controls.set(s.name, { status: res.status, text: res.text });
    if (res.status >= 200 && res.status < 300) s.after?.(res.body);
  }
}, 240_000);

describe('Q456 bad bodies on the driver day writes', () => {
  for (const s of STEPS) {
    describe(s.name, () => {
      it('control: after the bad bodies, the correct request still works (2xx)', () => {
        const c = controls.get(s.name)!;
        expect(c.status, `${s.name} valid body (${c.text.slice(0, 160)})`).toBeGreaterThanOrEqual(200);
        expect(c.status, `${s.name} valid body (${c.text.slice(0, 160)})`).toBeLessThan(300);
      });

      for (const v of variants(s).filter((x) => OUTCOME[`${s.name} | ${x.label}`] === 'gap')) {
        it.todo(`${s.name} | ${v.label}: a 500 instead of a 4xx (Q456 report)`);
      }

      it.each(variants(s).filter((x) => OUTCOME[`${s.name} | ${x.label}`] !== 'gap').map((v) => [v.label, v] as const))('%s', (label, v) => {
        const id = `${s.name} | ${label}`;
        const r = results.get(id)!;
        expect(r.status, `${id}: never a 500 (${r.text.slice(0, 160)})`).not.toBe(500);
        const want = OUTCOME[id];
        if (want === 'accepted') {
          expect(r.status, `${id}: accepted today`).toBeGreaterThanOrEqual(200);
          expect(r.status, `${id}: accepted today`).toBeLessThan(300);
        } else {
          expect(r.status, `${id} (red if the body check is skipped)`).toBe(want);
          expect(r.changed, `${id}: nothing written`).toEqual([]);
          const details = (r.body as { details?: { message: string }[] })?.details ?? [];
          for (const d of details) expect(SAFE_ISSUE_MESSAGES, `${id}: a fixed text`).toContain(d.message);
          if (v.sent) expect(r.text, `${id}: the sent value is not echoed`).not.toContain(v.sent);
        }
      });
    });
  }

  it('every case has a pinned outcome', () => {
    const all = STEPS.flatMap((s) => variants(s).map((v) => `${s.name} | ${v.label}`)).sort();
    expect(Object.keys(OUTCOME).sort()).toEqual(all);
  });
});
