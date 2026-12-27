// Q445: every API route refuses a caller with no login. The route list is read
// from the server source (routes.ts, customAuth.ts, and app.ts for the Stripe
// webhook), so a route added later is swept too. Each route is called with no
// session and an empty body and must answer 401, except the short ALLOW list of
// routes that are public on purpose (each with its reason). Proof the sweep
// isn't vacuous: the list holds at least 140 routes, every allow entry still
// exists, and a logged-in admin never gets 401 from any GET route.
// Real HTTP + real Postgres.
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface Route { method: Method; path: string; file: string }

const SOURCES = ['server/routes.ts', 'server/customAuth.ts', 'server/app.ts'];
const DUMMY_ID = '00000000-0000-4000-8000-000000000445';

function collectRoutes(): Route[] {
  const out: Route[] = [];
  const seen = new Set<string>();
  for (const file of SOURCES) {
    const src = readFileSync(resolve(__dirname, '..', '..', file), 'utf8');
    const re = /app\.(get|post|put|patch|delete)\(\s*['"`](\/api\/[^'"`]*)['"`]/g;
    for (const m of src.matchAll(re)) {
      const key = `${m[1].toUpperCase()} ${m[2]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ method: m[1] as Method, path: m[2], file });
    }
  }
  return out;
}

/** Routes that are public on purpose, each with the reason from its code. */
const ALLOW: Record<string, string> = {
  'POST /api/auth/register': 'sign-up: the caller has no account yet',
  'POST /api/auth/login': 'sign-in',
  'POST /api/auth/logout': 'ends whatever session there is; with none it only clears the cookie',
  'POST /api/auth/forgot-password': 'the caller has lost their password',
  'POST /api/auth/reset-password': 'checks the emailed reset token instead of a login',
  'GET /api/driver-invitation/verify': 'checks the emailed invitation token; the driver has no password yet',
  'POST /api/driver-invitation/complete': 'sets the first password from the invitation token',
  'POST /api/business/register': 'a new school signs up',
  'GET /api/subscription-plans': 'the public pricing page',
  'GET /api/stripe/publishable-key': 'the publishable key is public by design (checkout page)',
  'POST /api/stripe/webhook': 'Stripe calls it; it checks the Stripe signature instead of a login',
};

const ROUTES = collectRoutes();
const key = (r: Route) => `${r.method.toUpperCase()} ${r.path}`;
const urlOf = (p: string) => p.replace(/:[A-Za-z_]+/g, DUMMY_ID);
const GUARDED = ROUTES.filter((r) => !(key(r) in ALLOW));

let adminA: Agent;

beforeAll(async () => {
  // 1 login (MAX_LOGINS_PER_FILE is 8).
  adminA = await h.loginAs('adminA');
});

describe('Q445 the route list', () => {
  it('holds at least 140 routes (red if the collector breaks and finds few or none)', () => {
    expect(ROUTES.length).toBeGreaterThanOrEqual(140);
    expect(GUARDED.length).toBeGreaterThanOrEqual(130);
  });

  it('every allow-list entry is still a route (red if a public route is renamed or removed and the allow list is stale)', () => {
    const all = new Set(ROUTES.map(key));
    for (const k of Object.keys(ALLOW)) expect(all.has(k), k).toBe(true);
  });
});

describe('Q445 no login → 401', () => {
  it('every route outside the allow list answers 401 to a caller with no session (red if isAuthenticated is dropped from any of them)', async () => {
    const anon = h.anon();
    const wrong: string[] = [];
    const limited: string[] = [];
    for (const r of GUARDED) {
      const res = await anon[r.method](urlOf(r.path)).send({});
      if (res.status === 429) limited.push(key(r));
      else if (res.status !== 401) wrong.push(`${key(r)} → ${res.status}`);
    }
    expect(wrong, `routes that did not answer 401 with no login:\n${wrong.join('\n')}`).toEqual([]);
    // A rate limiter in front of a route would answer 429; none does today.
    expect(limited).toEqual([]);
  });

  it('GET /api/auth/user with no session → 401 (it checks the session itself)', async () => {
    const res = await h.anon().get('/api/auth/user');
    expect(res.status).toBe(401);
  });
});

describe('Q445 a logged-in caller gets through', () => {
  it('adminA never gets 401 from any GET route outside the allow list, and is still logged in afterwards (red if a route refuses every caller, so "401" proves nothing)', async () => {
    const got401: string[] = [];
    for (const r of GUARDED.filter((x) => x.method === 'get')) {
      const res = await adminA.get(urlOf(r.path));
      if (res.status === 401) got401.push(key(r));
    }
    expect(got401).toEqual([]);
    expect((await adminA.get('/api/auth/user')).status).toBe(200);
  });
});
