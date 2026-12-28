// Q447: a bad or unknown id in a route's :param gets a clean 4xx, never a 5xx,
// never a 2xx from a write, and never a reply that repeats the raw id or
// carries database error text. Every route with a :param is read from
// server/routes.ts as text (so later routes are swept too) and called with
// three ids (a well-formed id that doesn't exist, `not-an-id`, and a
// 300-character string) by every role. Real HTTP + real Postgres.
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface Route { method: Method; path: string }

const UNKNOWN = '00000000-0000-4000-8000-000000000447';
const NOT_AN_ID = 'not-an-id';
const LONG = 'q447'.repeat(75); // 300 characters
const BAD_IDS = [UNKNOWN, NOT_AN_ID, LONG];

/** Database or driver error text that must never reach a reply. */
const DB_TEXT = /invalid input syntax|invalid input value|enum|violates|duplicate key|relation "|column "|syntax error|Failed query|drizzle|postgres|value too long|ECONN|stack/i;

/** GETs that answer 200 with an empty list or null on purpose for an id that matches nothing (name: why). */
const EMPTY_OK: Record<string, string> = {
  'GET /api/messages/conversation/:recipientId': 'a thread with nobody is an empty message list, like a thread with no messages yet; it names no one',
};

/** Real gaps this sweep found, left for COACH (each is an it.todo below); kept out of the sweep. */
// Q515: the one gap (companies/status/:status) answers 400 "Unknown status" now,
// so it is back in the sweep. None is left.
const KNOWN_GAPS: Record<string, string> = {};

function paramRoutes(): Route[] {
  const src = readFileSync(resolve(__dirname, '..', '..', 'server/routes.ts'), 'utf8');
  const out: Route[] = [];
  const seen = new Set<string>();
  for (const m of src.matchAll(/app\.(get|post|put|patch|delete)\(\s*['"`](\/api\/[^'"`]*:[^'"`]*)['"`]/g)) {
    const k = `${m[1].toUpperCase()} ${m[2]}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ method: m[1] as Method, path: m[2] });
  }
  return out;
}

const ALL_ROUTES = paramRoutes();
const ROUTES = ALL_ROUTES.filter((r) => !(`${r.method.toUpperCase()} ${r.path}` in KNOWN_GAPS));
const key = (r: Route) => `${r.method.toUpperCase()} ${r.path}`;
const withId = (p: string, id: string) => p.replace(/:[A-Za-z_]+/g, encodeURIComponent(id));

/** An empty list or null: what a GET may answer on purpose for an id that matches nothing. */
const isEmpty = (b: unknown) => b === null || (Array.isArray(b) && b.length === 0) || (b !== null && typeof b === 'object' && Object.keys(b).length === 0);

let callers: Array<[string, Agent]> = [];

beforeAll(async () => {
  // 5 logins (MAX_LOGINS_PER_FILE is 8). The master goes last: a route that
  // took a bad company id for impersonation would scope it.
  callers = [
    ['adminA', await h.loginAs('adminA')],
    ['driverAdminA', await h.loginAs('driverAdminA')],
    ['driverA', await h.loginAs('driverA')],
    ['parentA', await h.loginAs('parentA')],
    ['master', await h.loginAs('master')],
  ];
});

describe('Q447 the route list', () => {
  it('holds at least 50 routes with a :param, and every known gap is still a route (red if the collector breaks)', () => {
    expect(ALL_ROUTES.length).toBeGreaterThanOrEqual(50);
    const all = new Set(ALL_ROUTES.map((r) => `${r.method.toUpperCase()} ${r.path}`));
    for (const k of Object.keys(KNOWN_GAPS)) expect(all.has(k), k).toBe(true);
  });
});

describe('Q447 bad and unknown ids', () => {
  it('every :param route, every role, three bad ids → a 4xx (or an empty 200 for a named GET), never a 5xx or a 2xx write, never the raw id or database text in the reply (red if a not-found check is removed or a catch block sends the raw error)', async () => {
    const found: string[] = [];
    const emptyGets = new Set<string>();
    for (const [who, agent] of callers) {
      for (const r of ROUTES) {
        for (const id of BAD_IDS) {
          const res = await agent[r.method](withId(r.path, id)).send({});
          const text = res.text ?? '';
          const label = `${who} ${key(r)} id=${id === LONG ? 'LONG' : id} → ${res.status}`;
          if (res.status >= 500) found.push(`${label} (5xx) ${text.slice(0, 120)}`);
          else if (res.status >= 200 && res.status < 300) {
            if (r.method !== 'get') found.push(`${label} (write answered 2xx)`);
            else if (!isEmpty(res.body)) found.push(`${label} (GET 200 with data) ${text.slice(0, 120)}`);
            else if (!(key(r) in EMPTY_OK)) emptyGets.add(key(r));
          }
          if (id !== UNKNOWN && text.includes(id)) found.push(`${label} (repeats the raw id)`);
          if (DB_TEXT.test(text)) found.push(`${label} (database text) ${text.slice(0, 120)}`);
        }
      }
    }
    expect(found, found.join('\n')).toEqual([]);
    expect([...emptyGets], `GETs answering an empty 200 that are not in EMPTY_OK:\n${[...emptyGets].join('\n')}`).toEqual([]);
  }, 600_000);
});

describe('Q447 a caller with real ids gets through', () => {
  /** Fill each :param with a seeded id that fits the path. */
  const fill = (path: string) => path.replace(/:([A-Za-z_]+)/g, (_m, name: string, offset: number) => {
    const before = path.slice(0, offset);
    if (/company/i.test(name) || /\/companies\/$/.test(before)) return h.ids.companyA;
    if (/student/i.test(name) || /\/students\/$/.test(before)) return h.ids.studentA;
    if (/route/i.test(name) || /\/routes\/$/.test(before)) return h.ids.routeA;
    if (/bus/i.test(name) || /\/buses\/$/.test(before)) return h.ids.busA;
    if (/school/i.test(name) || /\/schools\/$/.test(before)) return h.ids.schoolA;
    if (/driver|user/i.test(name) || /\/(drivers|users)\/$/.test(before)) return h.ids.driverA;
    return UNKNOWN;
  });

  it('adminA gets at least 5 replies of 200 with data from the :param GET routes when the ids are real (red if every route refuses every id, so the 4xx above proves nothing)', async () => {
    const admin = callers[0][1];
    let ok = 0;
    for (const r of ROUTES.filter((x) => x.method === 'get')) {
      const res = await admin.get(fill(r.path));
      if (res.status === 200 && !isEmpty(res.body)) ok++;
    }
    expect(ok).toBeGreaterThanOrEqual(5);
  });
});

describe('Q447 gaps found (Q447 report)', () => {
  it('even the known gap\'s 500 carries no database text and does not repeat the raw id (red if its catch block sends the raw error)', async () => {
    const master = callers[4][1];
    for (const id of [NOT_AN_ID, LONG]) {
      const res = await master.get(`/api/master-admin/companies/status/${encodeURIComponent(id)}`);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.text).not.toMatch(DB_TEXT);
      expect(res.text).not.toContain(id);
    }
  });

  it('GET /api/master-admin/companies/status/:status: an unknown status gets 400 Unknown status, a real one 200 (Q515: red if the status check is removed)', async () => {
    const master = callers[4][1];
    const bad = await master.get(`/api/master-admin/companies/status/${encodeURIComponent(NOT_AN_ID)}`);
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ message: 'Unknown status' });
    const good = await master.get('/api/master-admin/companies/status/approved');
    expect(good.status).toBe(200);
    expect(Array.isArray(good.body)).toBe(true);
  });
});
