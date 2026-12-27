// Q457: bad input on messages, notices, admin requests, company settings,
// device tokens, business registration and forgot-password. Each write gets:
// an empty body, an array, an unknown extra field, a wrong type in each field,
// an empty and an all-spaces text, a 20,000-character text, HTML and script
// text in names and messages, an unknown time zone in settings and an unknown
// audience word in notices. A refusal must be a 4xx (never a 500) with only
// the fixed safeIssues texts and the sent value nowhere in the reply, and
// nothing written (read back). HTML that IS accepted must be stored exactly as
// sent and come back as plain text in a JSON reply. What the app accepts today
// is pinned (OUTCOME 'accepted'; the rows it wrote are put back) and listed in
// dev2-q457-report.md. Each write's valid body gets through (positive control).
// No mail or push leaves the test (tests/integration/setup.ts mocks both; no
// route here calls Stripe). Rate limits are not loosened: business register
// gets 5 calls (registerLimiter: 5 per hour) and forgot-password 8 (authLimiter:
// 10 per 15 minutes); each file has its own limiter store. Real HTTP + real
// Postgres. Logins: 3 (cap 8).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  adminRequests, companies, companyModules, companyRoles, companySettings, deviceTokens, directMessages,
  notificationReads, parentNotifications, passwordCredentials, systemNotifications, users,
} from '@shared/schema';
import { SAFE_ISSUE_MESSAGES } from '../../server/zodIssues';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

type Kind = 'text' | 'name' | 'id' | 'enum' | 'zone' | 'email';
type Body = Record<string, unknown> | unknown[];
type Who = 'adminA' | 'parentA' | 'driverA' | 'anon';
interface Endpoint {
  name: string;
  as: Who;
  method: 'post' | 'patch';
  path: string;
  base: () => Record<string, unknown>;
  fields: Record<string, Kind>;
  /** Rate-limited: only these case labels are sent (plus the control). */
  only?: string[];
}

const LONG = 'Q' + 'z'.repeat(19_999);
const HTML = '<script>alert("q457")</script><b onclick="x()">Q457 & co</b>';
const SENT_NUMBER = 457457;

const ENDPOINTS: Endpoint[] = [
  {
    name: 'POST /api/messages', as: 'parentA', method: 'post', path: '/api/messages',
    base: () => ({ recipientId: h.ids.driverA, content: 'Q457 hello' }),
    fields: { recipientId: 'id', content: 'text' },
  },
  {
    name: 'POST /api/notifications', as: 'adminA', method: 'post', path: '/api/notifications',
    base: () => ({ type: 'info', title: 'Q457 notice', message: 'Q457 the bus is late' }),
    fields: { title: 'name', message: 'text', type: 'enum' },
  },
  {
    name: 'POST /api/system-notifications', as: 'adminA', method: 'post', path: '/api/system-notifications',
    base: () => ({ title: 'Q457 office', message: 'Q457 office note', recipientRole: 'parent' }),
    fields: { title: 'name', message: 'text', recipientRole: 'enum' },
  },
  {
    name: 'POST /api/driver/system-notifications', as: 'driverA', method: 'post', path: '/api/driver/system-notifications',
    base: () => ({ title: 'Q457 driver', message: 'Q457 driver note' }),
    fields: { title: 'name', message: 'text', type: 'enum' },
  },
  {
    name: 'POST /api/admin-requests', as: 'adminA', method: 'post', path: '/api/admin-requests',
    base: () => ({ title: 'Q457 request', description: 'Q457 please check', priority: 'normal', driverId: h.ids.driverA }),
    fields: { title: 'name', description: 'text', priority: 'enum', driverId: 'id' },
  },
  {
    name: 'PATCH /api/my-company', as: 'adminA', method: 'patch', path: '/api/my-company',
    base: () => ({ timezone: 'America/Chicago' }),
    fields: { timezone: 'zone', homebaseAddress: 'text' },
  },
  {
    name: 'POST /api/device-tokens', as: 'parentA', method: 'post', path: '/api/device-tokens',
    base: () => ({ token: 'q457-web-token-0001', platform: 'web' }),
    fields: { token: 'text', platform: 'enum' },
  },
  {
    name: 'POST /api/business/register', as: 'anon', method: 'post', path: '/api/business/register',
    base: () => ({ companyName: 'Q457 School', companySlug: 'q457-school', email: 'q457-owner@sbt.test', password: 'q457-Owner-Pass-1', firstName: 'Qsev', lastName: 'Owner' }),
    fields: { companyName: 'name', email: 'email' },
    only: ['empty body', 'companyName: a number', 'companyName: 20,000 characters', 'companyName: HTML'],
  },
  {
    name: 'POST /api/auth/forgot-password', as: 'anon', method: 'post', path: '/api/auth/forgot-password',
    base: () => ({ email: 'q457-nobody@sbt.test' }),
    fields: { email: 'email' },
    only: ['empty body', 'an array', 'email: a number', 'email: an object', "email: ''", 'email: only spaces', 'email: 20,000 characters'],
  },
];

interface Variant { label: string; body: () => Body; sent?: string; html?: string }

function variants(e: Endpoint): Variant[] {
  const v: Variant[] = [
    { label: 'empty body', body: () => ({}) },
    { label: 'an array', body: () => [e.base()] },
    { label: 'an unknown extra field', body: () => ({ ...e.base(), zzQ457Unknown: 'Q457-EXTRA' }) },
  ];
  for (const [f, kind] of Object.entries(e.fields)) {
    const set = (val: unknown) => () => ({ ...e.base(), [f]: val });
    if (kind === 'text' || kind === 'name' || kind === 'email') {
      v.push({ label: `${f}: a number`, body: set(SENT_NUMBER), sent: String(SENT_NUMBER) });
      v.push({ label: `${f}: an object`, body: set({ q457: 'Q457-OBJ' }), sent: 'Q457-OBJ' });
      v.push({ label: `${f}: ''`, body: set('') });
      v.push({ label: `${f}: only spaces`, body: set('   ') });
      v.push({ label: `${f}: 20,000 characters`, body: set(LONG), sent: 'zzzzzzzzzz' });
      if (kind !== 'email') v.push({ label: `${f}: HTML`, body: set(HTML), html: HTML, sent: 'alert(' });
    } else if (kind === 'id') {
      v.push({ label: `${f}: missing`, body: () => { const b = e.base(); delete b[f]; return b; } });
      v.push({ label: `${f}: a number`, body: set(SENT_NUMBER), sent: String(SENT_NUMBER) });
      v.push({ label: `${f}: ''`, body: set('') });
    } else if (kind === 'enum') {
      v.push({ label: `${f}: an unknown word`, body: set('q457-everyone'), sent: 'q457-everyone' });
      v.push({ label: `${f}: a number`, body: set(SENT_NUMBER), sent: String(SENT_NUMBER) });
    } else if (kind === 'zone') {
      v.push({ label: `${f}: an unknown zone`, body: set('Mars/Q457_Olympus'), sent: 'Q457_Olympus' });
      v.push({ label: `${f}: a number`, body: set(SENT_NUMBER), sent: String(SENT_NUMBER) });
      v.push({ label: `${f}: ''`, body: set('') });
    }
  }
  return e.only ? v.filter((x) => e.only!.includes(x.label)) : v;
}

/** What each case gives today: a 4xx = refused (nothing written); 'accepted' = taken ('Accepted today' in the
 * report; the rows it wrote are put back); 'gap' = a 500 today (an it.todo, 'Gaps found' in the report). */
const OUTCOME: Record<string, number | 'accepted' | 'gap'> = {
  'POST /api/messages | empty body': 400,
  'POST /api/messages | an array': 400,
  'POST /api/messages | an unknown extra field': 'accepted',
  'POST /api/messages | recipientId: missing': 400,
  'POST /api/messages | recipientId: a number': 400,
  'POST /api/messages | recipientId: \'\'': 400,
  'POST /api/messages | content: a number': 400,
  'POST /api/messages | content: an object': 400,
  'POST /api/messages | content: \'\'': 400,
  'POST /api/messages | content: only spaces': 'accepted',
  'POST /api/messages | content: 20,000 characters': 400,
  'POST /api/messages | content: HTML': 'accepted',
  'POST /api/notifications | empty body': 400,
  'POST /api/notifications | an array': 400,
  'POST /api/notifications | an unknown extra field': 'accepted',
  'POST /api/notifications | title: a number': 400,
  'POST /api/notifications | title: an object': 400,
  'POST /api/notifications | title: \'\'': 400,
  'POST /api/notifications | title: only spaces': 400,
  'POST /api/notifications | title: 20,000 characters': 400,
  'POST /api/notifications | title: HTML': 'accepted',
  'POST /api/notifications | message: a number': 400,
  'POST /api/notifications | message: an object': 400,
  'POST /api/notifications | message: \'\'': 400,
  'POST /api/notifications | message: only spaces': 400,
  'POST /api/notifications | message: 20,000 characters': 400,
  'POST /api/notifications | message: HTML': 'accepted',
  'POST /api/notifications | type: an unknown word': 400,
  'POST /api/notifications | type: a number': 400,
  'POST /api/system-notifications | empty body': 400,
  'POST /api/system-notifications | an array': 400,
  'POST /api/system-notifications | an unknown extra field': 'accepted',
  'POST /api/system-notifications | title: a number': 400,
  'POST /api/system-notifications | title: an object': 400,
  'POST /api/system-notifications | title: \'\'': 400,
  'POST /api/system-notifications | title: only spaces': 400,
  'POST /api/system-notifications | title: 20,000 characters': 400,
  'POST /api/system-notifications | title: HTML': 'accepted',
  'POST /api/system-notifications | message: a number': 400,
  'POST /api/system-notifications | message: an object': 400,
  'POST /api/system-notifications | message: \'\'': 400,
  'POST /api/system-notifications | message: only spaces': 400,
  'POST /api/system-notifications | message: 20,000 characters': 400,
  'POST /api/system-notifications | message: HTML': 'accepted',
  'POST /api/system-notifications | recipientRole: an unknown word': 400,
  'POST /api/system-notifications | recipientRole: a number': 400,
  'POST /api/driver/system-notifications | empty body': 400,
  'POST /api/driver/system-notifications | an array': 400,
  'POST /api/driver/system-notifications | an unknown extra field': 'accepted',
  'POST /api/driver/system-notifications | title: a number': 400,
  'POST /api/driver/system-notifications | title: an object': 400,
  'POST /api/driver/system-notifications | title: \'\'': 400,
  'POST /api/driver/system-notifications | title: only spaces': 400,
  'POST /api/driver/system-notifications | title: 20,000 characters': 400,
  'POST /api/driver/system-notifications | title: HTML': 'accepted',
  'POST /api/driver/system-notifications | message: a number': 400,
  'POST /api/driver/system-notifications | message: an object': 400,
  'POST /api/driver/system-notifications | message: \'\'': 400,
  'POST /api/driver/system-notifications | message: only spaces': 400,
  'POST /api/driver/system-notifications | message: 20,000 characters': 400,
  'POST /api/driver/system-notifications | message: HTML': 'accepted',
  'POST /api/driver/system-notifications | type: an unknown word': 400,
  'POST /api/driver/system-notifications | type: a number': 400,
  'POST /api/admin-requests | empty body': 'gap',
  'POST /api/admin-requests | an array': 'gap',
  'POST /api/admin-requests | an unknown extra field': 'accepted',
  'POST /api/admin-requests | title: a number': 'accepted',
  'POST /api/admin-requests | title: an object': 'accepted',
  'POST /api/admin-requests | title: \'\'': 'accepted',
  'POST /api/admin-requests | title: only spaces': 'accepted',
  'POST /api/admin-requests | title: 20,000 characters': 'accepted',
  'POST /api/admin-requests | title: HTML': 'accepted',
  'POST /api/admin-requests | description: a number': 'accepted',
  'POST /api/admin-requests | description: an object': 'accepted',
  'POST /api/admin-requests | description: \'\'': 'accepted',
  'POST /api/admin-requests | description: only spaces': 'accepted',
  'POST /api/admin-requests | description: 20,000 characters': 'accepted',
  'POST /api/admin-requests | description: HTML': 'accepted',
  'POST /api/admin-requests | priority: an unknown word': 'accepted',
  'POST /api/admin-requests | priority: a number': 'accepted',
  'POST /api/admin-requests | driverId: missing': 'accepted',
  'POST /api/admin-requests | driverId: a number': 404,
  'POST /api/admin-requests | driverId: \'\'': 'accepted',
  'PATCH /api/my-company | empty body': 'accepted',
  'PATCH /api/my-company | an array': 400,
  'PATCH /api/my-company | an unknown extra field': 'accepted',
  'PATCH /api/my-company | timezone: an unknown zone': 400,
  'PATCH /api/my-company | timezone: a number': 400,
  'PATCH /api/my-company | timezone: \'\'': 400,
  'PATCH /api/my-company | homebaseAddress: a number': 400,
  'PATCH /api/my-company | homebaseAddress: an object': 400,
  'PATCH /api/my-company | homebaseAddress: \'\'': 'accepted',
  'PATCH /api/my-company | homebaseAddress: only spaces': 'accepted',
  'PATCH /api/my-company | homebaseAddress: 20,000 characters': 400,
  'PATCH /api/my-company | homebaseAddress: HTML': 'accepted',
  'POST /api/device-tokens | empty body': 400,
  'POST /api/device-tokens | an array': 400,
  'POST /api/device-tokens | an unknown extra field': 400,
  'POST /api/device-tokens | token: a number': 400,
  'POST /api/device-tokens | token: an object': 400,
  'POST /api/device-tokens | token: \'\'': 400,
  'POST /api/device-tokens | token: only spaces': 'accepted',
  'POST /api/device-tokens | token: 20,000 characters': 400,
  'POST /api/device-tokens | token: HTML': 'accepted',
  'POST /api/device-tokens | platform: an unknown word': 400,
  'POST /api/device-tokens | platform: a number': 400,
  'POST /api/business/register | empty body': 400,
  'POST /api/business/register | companyName: a number': 'accepted',
  'POST /api/business/register | companyName: 20,000 characters': 'accepted',
  'POST /api/business/register | companyName: HTML': 'accepted',
  'POST /api/auth/forgot-password | empty body': 400,
  'POST /api/auth/forgot-password | an array': 400,
  'POST /api/auth/forgot-password | email: a number': 'accepted',
  'POST /api/auth/forgot-password | email: an object': 'accepted',
  'POST /api/auth/forgot-password | email: \'\'': 400,
  'POST /api/auth/forgot-password | email: only spaces': 'accepted',
  'POST /api/auth/forgot-password | email: 20,000 characters': 'accepted',
};

// Watched tables, children first (new rows are deleted in this order on restore).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const WATCHED: any[] = [
  notificationReads, deviceTokens, directMessages, parentNotifications, systemNotifications, adminRequests,
  passwordCredentials, companySettings, companyModules, companyRoles, users, companies,
];

const agents = {} as Record<Who, Agent>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const results = new Map<string, { status: number; text: string; type: string; body: unknown; changed: boolean; stored: boolean }>();
const controls = new Map<string, { status: number; text: string }>();

const key = (r: unknown) => JSON.stringify(r);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const snapshot = async (): Promise<any[][]> => Promise.all(WATCHED.map((t) => h.db.select().from(t)));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function touched(before: any[][], after: any[][]): any[] {
  const out = [];
  for (let i = 0; i < WATCHED.length; i++) {
    const was = new Map(before[i].map((r) => [r.id, key(r)]));
    for (const r of after[i]) if (was.get(r.id) !== key(r)) out.push(r);
    if (after[i].length < before[i].length) out.push({ removedFrom: i });
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function restore(before: any[][]): Promise<void> {
  const now = await snapshot();
  for (let i = 0; i < WATCHED.length; i++) {
    const t = WATCHED[i];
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
  expect(touched(before, await snapshot()), 'rows put back').toEqual([]);
}

const send = (e: Endpoint, body: Body) => agents[e.as][e.method](e.path).send(body as object);

beforeAll(async () => {
  agents.adminA = await h.loginAs('adminA');
  agents.parentA = await h.loginAs('parentA');
  agents.driverA = await h.loginAs('driverA');
  agents.anon = h.anon();
  // The driver notice needs driverA on duty on route A (put back in afterAll).
  await h.db.update(users).set({ isOnDuty: true, dutyStartTime: new Date() }).where(eq(users.id, h.ids.driverA));
  for (const e of ENDPOINTS) {
    for (const v of variants(e)) {
      const before = await snapshot();
      const res = await send(e, v.body());
      const rows = touched(before, await snapshot());
      const stored = !!v.html && rows.some((r) => Object.values(r).includes(v.html));
      results.set(`${e.name} | ${v.label}`, {
        status: res.status, text: res.text, type: String(res.headers['content-type'] ?? ''), body: res.body,
        changed: rows.length > 0, stored,
      });
      await restore(before);
    }
    const before = await snapshot();
    const res = await send(e, e.base());
    controls.set(e.name, { status: res.status, text: res.text });
    await restore(before);
  }
}, 240_000);

afterAll(async () => {
  await h.db.update(users).set({ isOnDuty: false, dutyStartTime: null }).where(eq(users.id, h.ids.driverA));
});

describe('Q457 bad bodies on messages, notices and settings', () => {
  for (const e of ENDPOINTS) {
    describe(e.name, () => {
      it('control: the valid body gets through (2xx)', () => {
        const c = controls.get(e.name)!;
        expect(c.status, `${e.name} valid body (${c.text.slice(0, 160)})`).toBeGreaterThanOrEqual(200);
        expect(c.status, `${e.name} valid body (${c.text.slice(0, 160)})`).toBeLessThan(300);
      });

      for (const v of variants(e).filter((x) => OUTCOME[`${e.name} | ${x.label}`] === 'gap')) {
        it.todo(`${e.name} | ${v.label}: a 500 instead of a 4xx (Q457 report)`);
      }

      it.each(variants(e).filter((x) => OUTCOME[`${e.name} | ${x.label}`] !== 'gap').map((v) => [v.label, v] as const))('%s', (label, v) => {
        const id = `${e.name} | ${label}`;
        const r = results.get(id)!;
        expect(r.status, `${id}: never a 500 (${r.text.slice(0, 160)})`).not.toBe(500);
        const want = OUTCOME[id];
        if (want === 'accepted') {
          expect(r.status, `${id}: accepted today`).toBeGreaterThanOrEqual(200);
          expect(r.status, `${id}: accepted today`).toBeLessThan(300);
          if (v.html) {
            expect(r.stored, `${id}: the HTML is stored exactly as sent`).toBe(true);
            expect(r.type, `${id}: the reply is JSON, not HTML`).toMatch(/application\/json/);
          }
        } else {
          expect(r.status, `${id} (red if the schema parse is skipped)`).toBe(want);
          expect(r.changed, `${id}: nothing written`).toBe(false);
          const details = (r.body as { details?: unknown })?.details;
          if (Array.isArray(details)) {
            for (const d of details) expect(SAFE_ISSUE_MESSAGES, `${id}: a fixed text`).toContain((d as { message: string }).message);
          }
          if (v.sent) expect(r.text, `${id}: the sent value is not echoed`).not.toContain(v.sent);
        }
      });
    });
  }

  it('every case has a pinned outcome', () => {
    const all = ENDPOINTS.flatMap((e) => variants(e).map((v) => `${e.name} | ${v.label}`)).sort();
    expect(Object.keys(OUTCOME).sort()).toEqual(all);
  });
});
