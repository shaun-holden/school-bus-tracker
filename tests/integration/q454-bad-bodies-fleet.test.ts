// Q454: bad input on the fleet writes (buses, routes, route stops, route
// schools, schools, route skips). Each endpoint gets the same set of bad
// bodies: empty, an array, an unknown extra field, a wrong type in each
// field, an empty and an all-spaces name, a 5,000-character text, a negative
// and a huge number, an impossible date or time. A refusal must be a 400 (never
// a 500) whose details hold only the fixed safeIssues texts, with the sent
// value nowhere in the reply, and nothing written. What the app accepts today
// is pinned as such (OUTCOME 'accepted') and listed in dev2-q454-report.md.
// Each endpoint's valid body gets through (positive control). Every row a
// call touched is put back before the next case. Real HTTP + real Postgres.
// Logins: 1 (cap 8).
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { buses, routeSchools, routeSkips, routeStops, routes, schools } from '@shared/schema';
import { SAFE_ISSUE_MESSAGES } from '../../server/zodIssues';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

type Method = 'post' | 'patch' | 'put';
type Body = Record<string, unknown> | unknown[];
interface Endpoint {
  name: string;
  method: Method;
  path: () => string;
  base: () => Record<string, unknown>;
  /** Text fields (wrong type, '', '   ', 5,000 characters). The first is the "name". */
  strings: string[];
  /** Number fields (wrong type, negative, huge). */
  numbers?: string[];
  /** Date fields (an impossible date, a non-date). */
  dates?: string[];
  /** Time fields (an impossible time). */
  times?: string[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  table: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  scope: () => any;
}

const LONG = 'Q' + 'z'.repeat(4999);
const SENT_NUMBER = 454545;
// A school day 10 days ahead: a no-bus period must start within the next year.
const SOON = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);

const ENDPOINTS: Endpoint[] = [
  {
    name: 'POST /api/buses', method: 'post', path: () => '/api/buses',
    base: () => ({ busNumber: 'Q454-BUS', capacity: 40, make: 'Q454 Make' }),
    strings: ['busNumber', 'make'], numbers: ['capacity', 'year'],
    table: buses, scope: () => eq(buses.companyId, h.ids.companyA),
  },
  {
    name: 'PATCH /api/buses/:id', method: 'patch', path: () => `/api/buses/${h.ids.busA}`,
    base: () => ({ make: 'Q454 Make' }),
    strings: ['make', 'licensePlate'], numbers: ['capacity', 'mileage'], dates: ['nextMaintenanceDate'],
    table: buses, scope: () => eq(buses.companyId, h.ids.companyA),
  },
  {
    name: 'POST /api/routes', method: 'post', path: () => '/api/routes',
    base: () => ({ name: 'Q454 Route' }),
    strings: ['name', 'description'], numbers: ['estimatedDuration'],
    table: routes, scope: () => eq(routes.companyId, h.ids.companyA),
  },
  {
    name: 'PATCH /api/routes/:id', method: 'patch', path: () => `/api/routes/${h.ids.routeA}`,
    base: () => ({ name: 'Q454 Route' }),
    strings: ['name', 'description'], numbers: ['estimatedDuration'],
    table: routes, scope: () => eq(routes.companyId, h.ids.companyA),
  },
  {
    name: 'POST /api/routes/:routeId/stops', method: 'post', path: () => `/api/routes/${h.ids.routeA}/stops`,
    base: () => ({ name: 'Q454 Stop', address: '1 Q454 Way', order: 9, scheduledTime: '07:30' }),
    strings: ['name', 'address'], numbers: ['order'], times: ['scheduledTime'],
    table: routeStops, scope: () => eq(routeStops.routeId, h.ids.routeA),
  },
  {
    name: 'PUT /api/routes/:routeId/schools/reorder', method: 'put', path: () => `/api/routes/${h.ids.routeA}/schools/reorder`,
    base: () => ({ schoolId: h.ids.schoolA, direction: 'down' }),
    strings: ['schoolId', 'direction'],
    table: routeSchools, scope: () => eq(routeSchools.routeId, h.ids.routeA),
  },
  {
    name: 'POST /api/schools', method: 'post', path: () => '/api/schools',
    base: () => ({ name: 'Q454 School', address: '2 Q454 Way' }),
    strings: ['name', 'address'],
    table: schools, scope: () => eq(schools.companyId, h.ids.companyA),
  },
  {
    name: 'PATCH /api/schools/:id', method: 'patch', path: () => `/api/schools/${h.ids.schoolA}`,
    base: () => ({ name: 'Q454 School' }),
    strings: ['name', 'address'],
    table: schools, scope: () => eq(schools.companyId, h.ids.companyA),
  },
  {
    name: 'POST /api/route-skips', method: 'post', path: () => '/api/route-skips',
    base: () => ({ routeId: h.ids.routeA, startDate: SOON, endDate: SOON, reason: 'Q454' }),
    strings: ['routeId', 'reason'], dates: ['startDate', 'endDate'],
    table: routeSkips, scope: () => eq(routeSkips.companyId, h.ids.companyA),
  },
];

interface Variant { label: string; body: () => Body; sent?: string }

function variants(e: Endpoint): Variant[] {
  const v: Variant[] = [
    { label: 'empty body', body: () => ({}) },
    { label: 'an array', body: () => [e.base()] },
    { label: 'an unknown extra field', body: () => ({ ...e.base(), zzQ454Unknown: 'Q454-EXTRA' }) },
  ];
  for (const f of e.strings) {
    v.push({ label: `${f}: a number`, body: () => ({ ...e.base(), [f]: SENT_NUMBER }), sent: String(SENT_NUMBER) });
    v.push({ label: `${f}: an object`, body: () => ({ ...e.base(), [f]: { q454: 'Q454-OBJ' } }), sent: 'Q454-OBJ' });
    v.push({ label: `${f}: ''`, body: () => ({ ...e.base(), [f]: '' }) });
    v.push({ label: `${f}: only spaces`, body: () => ({ ...e.base(), [f]: '   ' }) });
    v.push({ label: `${f}: 5,000 characters`, body: () => ({ ...e.base(), [f]: LONG }), sent: 'zzzzzzzzzz' });
  }
  for (const f of e.numbers ?? []) {
    v.push({ label: `${f}: a word`, body: () => ({ ...e.base(), [f]: 'Q454-WORD' }), sent: 'Q454-WORD' });
    v.push({ label: `${f}: negative`, body: () => ({ ...e.base(), [f]: -5 }) });
    v.push({ label: `${f}: huge`, body: () => ({ ...e.base(), [f]: 1e12 }) });
  }
  for (const f of e.dates ?? []) {
    v.push({ label: `${f}: 30 February`, body: () => ({ ...e.base(), [f]: '2031-02-30' }), sent: '2031-02-30' });
    v.push({ label: `${f}: not a date`, body: () => ({ ...e.base(), [f]: 'Q454-NOTADATE' }), sent: 'Q454-NOTADATE' });
  }
  for (const f of e.times ?? []) {
    v.push({ label: `${f}: 25:99`, body: () => ({ ...e.base(), [f]: '25:99' }), sent: '25:99' });
  }
  return v;
}

/** What each case gives today: 400 = refused cleanly; 'accepted' = taken as is ('Accepted today' in the
 * report); 'gap' = a 500 today (an it.todo, 'Gaps found' in the report); a number = that refusal. */
const OUTCOME: Record<string, 400 | 'accepted' | 'gap' | number> = {
  'POST /api/buses | empty body': 400,
  'POST /api/buses | an array': 400,
  'POST /api/buses | an unknown extra field': 'accepted',
  'POST /api/buses | busNumber: a number': 400,
  'POST /api/buses | busNumber: an object': 400,
  'POST /api/buses | busNumber: \'\'': 400,
  'POST /api/buses | busNumber: only spaces': 'accepted',
  'POST /api/buses | busNumber: 5,000 characters': 'accepted',
  'POST /api/buses | make: a number': 400,
  'POST /api/buses | make: an object': 400,
  'POST /api/buses | make: \'\'': 'accepted',
  'POST /api/buses | make: only spaces': 'accepted',
  'POST /api/buses | make: 5,000 characters': 'accepted',
  'POST /api/buses | capacity: a word': 400,
  'POST /api/buses | capacity: negative': 'accepted',
  'POST /api/buses | capacity: huge': 400,
  'POST /api/buses | year: a word': 400,
  'POST /api/buses | year: negative': 'accepted',
  'POST /api/buses | year: huge': 400,
  'PATCH /api/buses/:id | empty body': 'accepted',
  'PATCH /api/buses/:id | an array': 400,
  'PATCH /api/buses/:id | an unknown extra field': 'accepted',
  'PATCH /api/buses/:id | make: a number': 400,
  'PATCH /api/buses/:id | make: an object': 400,
  'PATCH /api/buses/:id | make: \'\'': 'accepted',
  'PATCH /api/buses/:id | make: only spaces': 'accepted',
  'PATCH /api/buses/:id | make: 5,000 characters': 'accepted',
  'PATCH /api/buses/:id | licensePlate: a number': 400,
  'PATCH /api/buses/:id | licensePlate: an object': 400,
  'PATCH /api/buses/:id | licensePlate: \'\'': 'accepted',
  'PATCH /api/buses/:id | licensePlate: only spaces': 'accepted',
  'PATCH /api/buses/:id | licensePlate: 5,000 characters': 'accepted',
  'PATCH /api/buses/:id | capacity: a word': 400,
  'PATCH /api/buses/:id | capacity: negative': 'accepted',
  'PATCH /api/buses/:id | capacity: huge': 400,
  'PATCH /api/buses/:id | mileage: a word': 400,
  'PATCH /api/buses/:id | mileage: negative': 'accepted',
  'PATCH /api/buses/:id | mileage: huge': 400,
  'PATCH /api/buses/:id | nextMaintenanceDate: 30 February': 400,
  'PATCH /api/buses/:id | nextMaintenanceDate: not a date': 400,
  'POST /api/routes | empty body': 400,
  'POST /api/routes | an array': 400,
  'POST /api/routes | an unknown extra field': 'accepted',
  'POST /api/routes | name: a number': 400,
  'POST /api/routes | name: an object': 400,
  'POST /api/routes | name: \'\'': 'accepted',
  'POST /api/routes | name: only spaces': 'accepted',
  'POST /api/routes | name: 5,000 characters': 'accepted',
  'POST /api/routes | description: a number': 400,
  'POST /api/routes | description: an object': 400,
  'POST /api/routes | description: \'\'': 'accepted',
  'POST /api/routes | description: only spaces': 'accepted',
  'POST /api/routes | description: 5,000 characters': 'accepted',
  'POST /api/routes | estimatedDuration: a word': 400,
  'POST /api/routes | estimatedDuration: negative': 'accepted',
  'POST /api/routes | estimatedDuration: huge': 400,
  'PATCH /api/routes/:id | empty body': 'accepted',
  'PATCH /api/routes/:id | an array': 400,
  'PATCH /api/routes/:id | an unknown extra field': 'accepted',
  'PATCH /api/routes/:id | name: a number': 400,
  'PATCH /api/routes/:id | name: an object': 400,
  'PATCH /api/routes/:id | name: \'\'': 'accepted',
  'PATCH /api/routes/:id | name: only spaces': 'accepted',
  'PATCH /api/routes/:id | name: 5,000 characters': 'accepted',
  'PATCH /api/routes/:id | description: a number': 400,
  'PATCH /api/routes/:id | description: an object': 400,
  'PATCH /api/routes/:id | description: \'\'': 'accepted',
  'PATCH /api/routes/:id | description: only spaces': 'accepted',
  'PATCH /api/routes/:id | description: 5,000 characters': 'accepted',
  'PATCH /api/routes/:id | estimatedDuration: a word': 400,
  'PATCH /api/routes/:id | estimatedDuration: negative': 'accepted',
  'PATCH /api/routes/:id | estimatedDuration: huge': 400,
  'POST /api/routes/:routeId/stops | empty body': 'gap',
  'POST /api/routes/:routeId/stops | an array': 'gap',
  'POST /api/routes/:routeId/stops | an unknown extra field': 'accepted',
  'POST /api/routes/:routeId/stops | name: a number': 'gap',
  'POST /api/routes/:routeId/stops | name: an object': 'gap',
  'POST /api/routes/:routeId/stops | name: \'\'': 'accepted',
  'POST /api/routes/:routeId/stops | name: only spaces': 'accepted',
  'POST /api/routes/:routeId/stops | name: 5,000 characters': 'accepted',
  'POST /api/routes/:routeId/stops | address: a number': 'gap',
  'POST /api/routes/:routeId/stops | address: an object': 'gap',
  'POST /api/routes/:routeId/stops | address: \'\'': 'accepted',
  'POST /api/routes/:routeId/stops | address: only spaces': 'accepted',
  'POST /api/routes/:routeId/stops | address: 5,000 characters': 'accepted',
  'POST /api/routes/:routeId/stops | order: a word': 'gap',
  'POST /api/routes/:routeId/stops | order: negative': 'accepted',
  'POST /api/routes/:routeId/stops | order: huge': 'gap',
  'POST /api/routes/:routeId/stops | scheduledTime: 25:99': 'accepted',
  'PUT /api/routes/:routeId/schools/reorder | empty body': 400,
  'PUT /api/routes/:routeId/schools/reorder | an array': 400,
  'PUT /api/routes/:routeId/schools/reorder | an unknown extra field': 'accepted',
  'PUT /api/routes/:routeId/schools/reorder | schoolId: a number': 400,
  'PUT /api/routes/:routeId/schools/reorder | schoolId: an object': 400,
  'PUT /api/routes/:routeId/schools/reorder | schoolId: \'\'': 400,
  'PUT /api/routes/:routeId/schools/reorder | schoolId: only spaces': 404,
  'PUT /api/routes/:routeId/schools/reorder | schoolId: 5,000 characters': 400,
  'PUT /api/routes/:routeId/schools/reorder | direction: a number': 400,
  'PUT /api/routes/:routeId/schools/reorder | direction: an object': 400,
  'PUT /api/routes/:routeId/schools/reorder | direction: \'\'': 400,
  'PUT /api/routes/:routeId/schools/reorder | direction: only spaces': 400,
  'PUT /api/routes/:routeId/schools/reorder | direction: 5,000 characters': 400,
  'POST /api/schools | empty body': 'gap',
  'POST /api/schools | an array': 'gap',
  'POST /api/schools | an unknown extra field': 'accepted',
  'POST /api/schools | name: a number': 'gap',
  'POST /api/schools | name: an object': 'gap',
  'POST /api/schools | name: \'\'': 'accepted',
  'POST /api/schools | name: only spaces': 'accepted',
  'POST /api/schools | name: 5,000 characters': 'accepted',
  'POST /api/schools | address: a number': 'gap',
  'POST /api/schools | address: an object': 'gap',
  'POST /api/schools | address: \'\'': 'accepted',
  'POST /api/schools | address: only spaces': 'accepted',
  'POST /api/schools | address: 5,000 characters': 'accepted',
  'PATCH /api/schools/:id | empty body': 400,
  'PATCH /api/schools/:id | an array': 400,
  'PATCH /api/schools/:id | an unknown extra field': 'accepted',
  'PATCH /api/schools/:id | name: a number': 400,
  'PATCH /api/schools/:id | name: an object': 400,
  'PATCH /api/schools/:id | name: \'\'': 'accepted',
  'PATCH /api/schools/:id | name: only spaces': 'accepted',
  'PATCH /api/schools/:id | name: 5,000 characters': 'accepted',
  'PATCH /api/schools/:id | address: a number': 400,
  'PATCH /api/schools/:id | address: an object': 400,
  'PATCH /api/schools/:id | address: \'\'': 'accepted',
  'PATCH /api/schools/:id | address: only spaces': 'accepted',
  'PATCH /api/schools/:id | address: 5,000 characters': 'accepted',
  'POST /api/route-skips | empty body': 400,
  'POST /api/route-skips | an array': 400,
  'POST /api/route-skips | an unknown extra field': 'accepted',
  'POST /api/route-skips | routeId: a number': 400,
  'POST /api/route-skips | routeId: an object': 400,
  'POST /api/route-skips | routeId: \'\'': 400,
  'POST /api/route-skips | routeId: only spaces': 404,
  'POST /api/route-skips | routeId: 5,000 characters': 404,
  'POST /api/route-skips | reason: a number': 400,
  'POST /api/route-skips | reason: an object': 400,
  'POST /api/route-skips | reason: \'\'': 'accepted',
  'POST /api/route-skips | reason: only spaces': 'accepted',
  'POST /api/route-skips | reason: 5,000 characters': 400,
  'POST /api/route-skips | startDate: 30 February': 400,
  'POST /api/route-skips | startDate: not a date': 400,
  'POST /api/route-skips | endDate: 30 February': 400,
  'POST /api/route-skips | endDate: not a date': 400,
};

let admin: Agent;
const results = new Map<string, { status: number; text: string; body: unknown; changed: boolean }>();
const controls = new Map<string, number>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rowsOf = async (e: Endpoint): Promise<any[]> => h.db.select().from(e.table).where(e.scope());
const key = (r: unknown) => JSON.stringify(r);

/** Put the endpoint's rows back as they were: delete new rows, restore changed ones. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function restore(e: Endpoint, before: any[]): Promise<void> {
  const after = await rowsOf(e);
  const beforeById = new Map(before.map((r) => [r.id, r]));
  for (const r of after) {
    const old = beforeById.get(r.id);
    if (!old) await h.db.delete(e.table).where(eq(e.table.id, r.id));
    else if (key(old) !== key(r)) {
      const { id: _id, ...rest } = old;
      await h.db.update(e.table).set(rest).where(eq(e.table.id, r.id));
    }
  }
  expect((await rowsOf(e)).map(key).sort(), `${e.name}: rows put back`).toEqual(before.map(key).sort());
}

async function send(e: Endpoint, body: Body) {
  const req = admin[e.method](e.path());
  return req.send(body as object);
}

beforeAll(async () => {
  admin = await h.loginAs('adminA');
  // Two schools on route A, so the reorder has something to move.
  const [extra] = await h.db.insert(schools).values({ companyId: h.ids.companyA, name: 'Q454 Second', address: '3 Q454 Way' }).returning({ id: schools.id });
  await h.db.insert(routeSchools).values([
    { routeId: h.ids.routeA, schoolId: h.ids.schoolA, order: 0 },
    { routeId: h.ids.routeA, schoolId: extra.id, order: 1 },
  ]);
  for (const e of ENDPOINTS) {
    for (const v of variants(e)) {
      const before = await rowsOf(e);
      const res = await send(e, v.body());
      const after = await rowsOf(e);
      results.set(`${e.name} | ${v.label}`, {
        status: res.status, text: res.text, body: res.body,
        changed: key(after.map(key).sort()) !== key(before.map(key).sort()),
      });
      await restore(e, before);
    }
    const before = await rowsOf(e);
    controls.set(e.name, (await send(e, e.base())).status);
    await restore(e, before);
  }
});

describe('Q454 bad bodies on the fleet writes', () => {
  for (const e of ENDPOINTS) {
    describe(e.name, () => {
      it('control: the valid body gets through (2xx)', () => {
        const s = controls.get(e.name)!;
        expect(s, `${e.name} valid body`).toBeGreaterThanOrEqual(200);
        expect(s, `${e.name} valid body`).toBeLessThan(300);
      });

      for (const v of variants(e).filter((x) => OUTCOME[`${e.name} | ${x.label}`] === 'gap')) {
        it.todo(`${e.name} | ${v.label}: a 500 instead of a 400 (Q454 report)`);
      }

      it.each(variants(e).filter((x) => OUTCOME[`${e.name} | ${x.label}`] !== 'gap').map((v) => [v.label, v] as const))('%s', (label, v) => {
        const id = `${e.name} | ${label}`;
        const r = results.get(id)!;
        expect(r.status, `${id}: never a 500 (${r.text.slice(0, 160)})`).not.toBe(500);
        const want = OUTCOME[id];
        if (want === 400) {
          expect(r.status, `${id} (red if the schema parse is skipped)`).toBe(400);
          expect(r.changed, `${id}: nothing written`).toBe(false);
          const details = (r.body as { details?: { message: string }[] })?.details ?? [];
          for (const d of details) expect(SAFE_ISSUE_MESSAGES, `${id}: a fixed text (red if the raw parse error is sent)`).toContain(d.message);
          if (v.sent) expect(r.text, `${id}: the sent value is not echoed`).not.toContain(v.sent);
        } else if (want === 'accepted') {
          expect(r.status, `${id}: accepted today`).toBeGreaterThanOrEqual(200);
          expect(r.status, `${id}: accepted today`).toBeLessThan(300);
        } else {
          expect(r.status, id).toBe(want);
          expect(r.changed, `${id}: nothing written`).toBe(false);
        }
      });
    });
  }

  it('every case has a pinned outcome', () => {
    const all = ENDPOINTS.flatMap((e) => variants(e).map((v) => `${e.name} | ${v.label}`)).sort();
    expect(Object.keys(OUTCOME).sort()).toEqual(all);
  });
});
