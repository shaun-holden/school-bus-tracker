// Q455: bad input on the people writes (students, drivers, employee invites,
// role change, link codes: create, regenerate, redeem; absences; the driver's
// own profile). Each endpoint gets the same set of bad bodies: empty, an array,
// an unknown extra field, a wrong type in each field, an empty and an
// all-spaces name, a 5,000-character text, a bad email, an email with spaces
// around it and one in capitals, an impossible date, and role / companyId /
// isActive slipped into a body that shouldn't take them. A refusal must be a
// 400 (never a 500) whose details hold only the fixed safeIssues texts, with
// the sent value nowhere in the reply, and nothing written. A slipped-in field
// must change nothing: no new or changed row carries the slipped value. What
// the app accepts today is pinned as such (OUTCOME 'accepted') and listed in
// dev2-q455-report.md. Each endpoint's valid body gets through (positive
// control). Every row a call touched is put back before the next case. No
// email leaves the test (tests/integration/setup.ts mocks the mail sender).
// Real HTTP + real Postgres. Logins: 4 (cap 8).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { attendance, companies, driverInvitations, linkCodes, parentChildLinks, students, users } from '@shared/schema';
import { SAFE_ISSUE_MESSAGES } from '../../server/zodIssues';
import { linkCodeLimiter, linkRedeemIpLimiter, linkRedeemUserLimiter } from '../../server/routes';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();

type Persona = 'adminA' | 'parentA' | 'driverA' | 'parentNull';
type Body = Record<string, unknown> | unknown[];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface Watched { table: any; scope?: () => any }
interface Endpoint {
  name: string;
  as: Persona;
  method: 'post' | 'patch' | 'put';
  path: () => string;
  base: () => Record<string, unknown>;
  /** Text fields (wrong type, '', '   ', 5,000 characters). */
  strings?: string[];
  /** Email field (bad, spaces around, capitals). */
  email?: string;
  /** Number fields (a word, negative, huge). */
  numbers?: string[];
  /** Date fields (30 February, a non-date). */
  dates?: string[];
  /** Fields this body must not take, with the value slipped in. */
  slips?: Record<string, () => unknown>;
  /** Watched tables, children first (deleted in this order on restore). */
  tables: Watched[];
}

const LONG = 'Q' + 'z'.repeat(4999);
const SENT_NUMBER = 455455;
const REDEEM_CODE = 'Q455-REDEEM-01';
// A day 10 days ahead (an absence for a coming school day).
const SOON = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
let targetUser = '';
let staffLimitBefore: number | null = null;

const USERS: Watched = { table: users };
const ENDPOINTS: Endpoint[] = [
  {
    name: 'POST /api/students', as: 'adminA', method: 'post', path: () => '/api/students',
    base: () => ({ firstName: 'Qfive', lastName: 'Kid', grade: '3' }),
    strings: ['firstName', 'lastName', 'grade'],
    slips: { companyId: () => h.ids.companyB, isActive: () => false },
    tables: [{ table: students }],
  },
  {
    name: 'PUT /api/students/:id (admin)', as: 'adminA', method: 'put', path: () => `/api/students/${h.ids.studentA}`,
    base: () => ({ firstName: 'Qfive' }),
    strings: ['firstName', 'lastName'],
    slips: { companyId: () => h.ids.companyB },
    tables: [{ table: students }],
  },
  {
    name: 'PUT /api/students/:id (parent)', as: 'parentA', method: 'put', path: () => `/api/students/${h.ids.studentA}`,
    base: () => ({ firstName: 'Qfive' }),
    strings: ['firstName', 'lastName'],
    slips: { companyId: () => h.ids.companyB, isActive: () => false },
    tables: [{ table: students }],
  },
  {
    name: 'POST /api/drivers', as: 'adminA', method: 'post', path: () => '/api/drivers',
    base: () => ({ firstName: 'Qfive', lastName: 'Driver', email: 'q455-new-driver@sbt.test' }),
    strings: ['firstName', 'lastName'], email: 'email', dates: ['licenseExpiryDate'],
    slips: { role: () => 'admin', companyId: () => h.ids.companyB, isActive: () => false },
    tables: [{ table: driverInvitations }, USERS],
  },
  {
    name: 'PATCH /api/drivers/:id', as: 'adminA', method: 'patch', path: () => `/api/drivers/${h.ids.driverA}`,
    base: () => ({ firstName: 'Qfive' }),
    strings: ['firstName', 'lastName'], email: 'email', dates: ['licenseExpiryDate'],
    slips: { role: () => 'admin', companyId: () => h.ids.companyB, isActive: () => false },
    tables: [USERS],
  },
  {
    name: 'PUT /api/driver/profile', as: 'driverA', method: 'put', path: () => '/api/driver/profile',
    base: () => ({ firstName: 'Qfive' }),
    strings: ['firstName', 'lastName'], email: 'email', dates: ['dateOfBirth'],
    slips: { role: () => 'admin', companyId: () => h.ids.companyB, isActive: () => false },
    tables: [USERS],
  },
  {
    name: 'POST /api/employees/invite', as: 'adminA', method: 'post', path: () => '/api/employees/invite',
    base: () => ({ firstName: 'Qfive', lastName: 'Staff', email: 'q455-new-staff@sbt.test', role: 'driver' }),
    strings: ['firstName', 'lastName', 'role'], email: 'email',
    slips: { companyId: () => h.ids.companyB, isActive: () => false },
    tables: [{ table: driverInvitations }, USERS],
  },
  {
    name: 'PATCH /api/users/:id/role', as: 'adminA', method: 'patch', path: () => `/api/users/${targetUser}/role`,
    base: () => ({ role: 'driver' }),
    strings: ['role'],
    slips: { companyId: () => h.ids.companyB, isActive: () => false },
    tables: [USERS],
  },
  {
    name: 'POST /api/link-codes', as: 'adminA', method: 'post', path: () => '/api/link-codes',
    base: () => ({ studentId: h.ids.studentA }),
    strings: ['studentId'], numbers: ['maxUses', 'expiresInDays'],
    slips: { companyId: () => h.ids.companyB },
    tables: [{ table: linkCodes }],
  },
  {
    name: 'POST /api/students/:studentId/regenerate-code', as: 'adminA', method: 'post',
    path: () => `/api/students/${h.ids.studentA}/regenerate-code`,
    base: () => ({}),
    slips: { companyId: () => h.ids.companyB, studentId: () => h.ids.studentB },
    tables: [{ table: linkCodes }],
  },
  {
    name: 'POST /api/link-child', as: 'parentNull', method: 'post', path: () => '/api/link-child',
    base: () => ({ code: REDEEM_CODE }),
    strings: ['code'],
    slips: { companyId: () => h.ids.companyB, role: () => 'admin' },
    tables: [{ table: parentChildLinks }, { table: linkCodes }, USERS],
  },
  {
    name: 'POST /api/students/:studentId/absence', as: 'parentA', method: 'post',
    path: () => `/api/students/${h.ids.studentA}/absence`,
    base: () => ({ date: SOON, notes: 'Q455 away' }),
    strings: ['notes'], dates: ['date'],
    slips: { companyId: () => h.ids.companyB, studentId: () => h.ids.studentB },
    tables: [{ table: attendance, scope: () => eq(attendance.studentId, h.ids.studentA) }],
  },
];

interface Variant { label: string; body: () => Body; sent?: string; slip?: { field: string; value: () => unknown } }

function variants(e: Endpoint): Variant[] {
  const v: Variant[] = [
    { label: 'empty body', body: () => ({}) },
    { label: 'an array', body: () => [e.base()] },
    { label: 'an unknown extra field', body: () => ({ ...e.base(), zzQ455Unknown: 'Q455-EXTRA' }) },
  ];
  for (const f of e.strings ?? []) {
    v.push({ label: `${f}: a number`, body: () => ({ ...e.base(), [f]: SENT_NUMBER }), sent: String(SENT_NUMBER) });
    v.push({ label: `${f}: an object`, body: () => ({ ...e.base(), [f]: { q455: 'Q455-OBJ' } }), sent: 'Q455-OBJ' });
    v.push({ label: `${f}: ''`, body: () => ({ ...e.base(), [f]: '' }) });
    v.push({ label: `${f}: only spaces`, body: () => ({ ...e.base(), [f]: '   ' }) });
    v.push({ label: `${f}: 5,000 characters`, body: () => ({ ...e.base(), [f]: LONG }), sent: 'zzzzzzzzzz' });
  }
  if (e.email) {
    const f = e.email;
    v.push({ label: `${f}: not an email`, body: () => ({ ...e.base(), [f]: 'q455-not-an-email' }), sent: 'q455-not-an-email' });
    v.push({ label: `${f}: spaces around`, body: () => ({ ...e.base(), [f]: '  q455-padded@sbt.test  ' }), sent: 'q455-padded' });
    v.push({ label: `${f}: in capitals`, body: () => ({ ...e.base(), [f]: 'Q455-CAPS@SBT.TEST' }), sent: 'Q455-CAPS' });
    v.push({ label: `${f}: a number`, body: () => ({ ...e.base(), [f]: SENT_NUMBER }), sent: String(SENT_NUMBER) });
  }
  for (const f of e.numbers ?? []) {
    v.push({ label: `${f}: a word`, body: () => ({ ...e.base(), [f]: 'Q455-WORD' }), sent: 'Q455-WORD' });
    v.push({ label: `${f}: negative`, body: () => ({ ...e.base(), [f]: -5 }) });
    v.push({ label: `${f}: huge`, body: () => ({ ...e.base(), [f]: 1e12 }) });
  }
  for (const f of e.dates ?? []) {
    v.push({ label: `${f}: 30 February`, body: () => ({ ...e.base(), [f]: '2031-02-30' }), sent: '2031-02-30' });
    v.push({ label: `${f}: not a date`, body: () => ({ ...e.base(), [f]: 'Q455-NOTADATE' }), sent: 'Q455-NOTADATE' });
  }
  if (e.slips) {
    for (const [f, val] of Object.entries(e.slips)) {
      v.push({ label: `slipped ${f}`, body: () => ({ ...e.base(), [f]: val() }), slip: { field: f, value: val } });
    }
  }
  return v;
}

/** What each case gives today: 400 = refused cleanly; 'accepted' = taken as is ('Accepted today' in the
 * report); 'gap' = a 500 or a slipped field taken (an it.todo, 'Gaps found' in the report); a number = that refusal. */
const OUTCOME: Record<string, 400 | 'accepted' | 'gap' | number> = {
  'POST /api/students | empty body': 400,
  'POST /api/students | an array': 400,
  'POST /api/students | an unknown extra field': 'accepted',
  'POST /api/students | firstName: a number': 400,
  'POST /api/students | firstName: an object': 400,
  'POST /api/students | firstName: \'\'': 'accepted',
  'POST /api/students | firstName: only spaces': 'accepted',
  'POST /api/students | firstName: 5,000 characters': 'accepted',
  'POST /api/students | lastName: a number': 400,
  'POST /api/students | lastName: an object': 400,
  'POST /api/students | lastName: \'\'': 'accepted',
  'POST /api/students | lastName: only spaces': 'accepted',
  'POST /api/students | lastName: 5,000 characters': 'accepted',
  'POST /api/students | grade: a number': 400,
  'POST /api/students | grade: an object': 400,
  'POST /api/students | grade: \'\'': 'accepted',
  'POST /api/students | grade: only spaces': 'accepted',
  'POST /api/students | grade: 5,000 characters': 'accepted',
  'POST /api/students | slipped companyId': 'accepted',
  'POST /api/students | slipped isActive': 'accepted',
  'PUT /api/students/:id (admin) | empty body': 'accepted',
  'PUT /api/students/:id (admin) | an array': 400,
  'PUT /api/students/:id (admin) | an unknown extra field': 'accepted',
  'PUT /api/students/:id (admin) | firstName: a number': 400,
  'PUT /api/students/:id (admin) | firstName: an object': 400,
  'PUT /api/students/:id (admin) | firstName: \'\'': 'accepted',
  'PUT /api/students/:id (admin) | firstName: only spaces': 'accepted',
  'PUT /api/students/:id (admin) | firstName: 5,000 characters': 'accepted',
  'PUT /api/students/:id (admin) | lastName: a number': 400,
  'PUT /api/students/:id (admin) | lastName: an object': 400,
  'PUT /api/students/:id (admin) | lastName: \'\'': 'accepted',
  'PUT /api/students/:id (admin) | lastName: only spaces': 'accepted',
  'PUT /api/students/:id (admin) | lastName: 5,000 characters': 'accepted',
  'PUT /api/students/:id (admin) | slipped companyId': 'accepted',
  'PUT /api/students/:id (parent) | empty body': 400,
  'PUT /api/students/:id (parent) | an array': 400,
  'PUT /api/students/:id (parent) | an unknown extra field': 400,
  'PUT /api/students/:id (parent) | firstName: a number': 400,
  'PUT /api/students/:id (parent) | firstName: an object': 400,
  'PUT /api/students/:id (parent) | firstName: \'\'': 400,
  'PUT /api/students/:id (parent) | firstName: only spaces': 400,
  'PUT /api/students/:id (parent) | firstName: 5,000 characters': 400,
  'PUT /api/students/:id (parent) | lastName: a number': 400,
  'PUT /api/students/:id (parent) | lastName: an object': 400,
  'PUT /api/students/:id (parent) | lastName: \'\'': 400,
  'PUT /api/students/:id (parent) | lastName: only spaces': 400,
  'PUT /api/students/:id (parent) | lastName: 5,000 characters': 400,
  'PUT /api/students/:id (parent) | slipped companyId': 400,
  'PUT /api/students/:id (parent) | slipped isActive': 400,
  'POST /api/drivers | empty body': 'accepted',
  'POST /api/drivers | an array': 400,
  'POST /api/drivers | an unknown extra field': 'accepted',
  'POST /api/drivers | firstName: a number': 400,
  'POST /api/drivers | firstName: an object': 400,
  'POST /api/drivers | firstName: \'\'': 'accepted',
  'POST /api/drivers | firstName: only spaces': 'accepted',
  'POST /api/drivers | firstName: 5,000 characters': 'accepted',
  'POST /api/drivers | lastName: a number': 400,
  'POST /api/drivers | lastName: an object': 400,
  'POST /api/drivers | lastName: \'\'': 'accepted',
  'POST /api/drivers | lastName: only spaces': 'accepted',
  'POST /api/drivers | lastName: 5,000 characters': 'accepted',
  'POST /api/drivers | email: not an email': 400,
  'POST /api/drivers | email: spaces around': 400,
  'POST /api/drivers | email: in capitals': 'accepted',
  'POST /api/drivers | email: a number': 400,
  'POST /api/drivers | licenseExpiryDate: 30 February': 'accepted',
  'POST /api/drivers | licenseExpiryDate: not a date': 'gap',
  'POST /api/drivers | slipped role': 'accepted',
  'POST /api/drivers | slipped companyId': 'accepted',
  'POST /api/drivers | slipped isActive': 'accepted',
  'PATCH /api/drivers/:id | empty body': 'accepted',
  'PATCH /api/drivers/:id | an array': 400,
  'PATCH /api/drivers/:id | an unknown extra field': 'accepted',
  'PATCH /api/drivers/:id | firstName: a number': 400,
  'PATCH /api/drivers/:id | firstName: an object': 400,
  'PATCH /api/drivers/:id | firstName: \'\'': 'accepted',
  'PATCH /api/drivers/:id | firstName: only spaces': 'accepted',
  'PATCH /api/drivers/:id | firstName: 5,000 characters': 'accepted',
  'PATCH /api/drivers/:id | lastName: a number': 400,
  'PATCH /api/drivers/:id | lastName: an object': 400,
  'PATCH /api/drivers/:id | lastName: \'\'': 'accepted',
  'PATCH /api/drivers/:id | lastName: only spaces': 'accepted',
  'PATCH /api/drivers/:id | lastName: 5,000 characters': 'accepted',
  'PATCH /api/drivers/:id | email: not an email': 400,
  'PATCH /api/drivers/:id | email: spaces around': 400,
  'PATCH /api/drivers/:id | email: in capitals': 'accepted',
  'PATCH /api/drivers/:id | email: a number': 400,
  'PATCH /api/drivers/:id | licenseExpiryDate: 30 February': 'accepted',
  'PATCH /api/drivers/:id | licenseExpiryDate: not a date': 'gap',
  'PATCH /api/drivers/:id | slipped role': 'accepted',
  'PATCH /api/drivers/:id | slipped companyId': 'accepted',
  'PATCH /api/drivers/:id | slipped isActive': 'accepted',
  'PUT /api/driver/profile | empty body': 'accepted',
  'PUT /api/driver/profile | an array': 'gap',
  'PUT /api/driver/profile | an unknown extra field': 'accepted',
  'PUT /api/driver/profile | firstName: a number': 'gap',
  'PUT /api/driver/profile | firstName: an object': 'gap',
  'PUT /api/driver/profile | firstName: \'\'': 'accepted',
  'PUT /api/driver/profile | firstName: only spaces': 'accepted',
  'PUT /api/driver/profile | firstName: 5,000 characters': 'accepted',
  'PUT /api/driver/profile | lastName: a number': 'gap',
  'PUT /api/driver/profile | lastName: an object': 'gap',
  'PUT /api/driver/profile | lastName: \'\'': 'accepted',
  'PUT /api/driver/profile | lastName: only spaces': 'accepted',
  'PUT /api/driver/profile | lastName: 5,000 characters': 'accepted',
  'PUT /api/driver/profile | email: not an email': 'gap',
  'PUT /api/driver/profile | email: spaces around': 'gap',
  'PUT /api/driver/profile | email: in capitals': 'accepted',
  'PUT /api/driver/profile | email: a number': 'gap',
  'PUT /api/driver/profile | dateOfBirth: 30 February': 'accepted',
  'PUT /api/driver/profile | dateOfBirth: not a date': 'gap',
  'PUT /api/driver/profile | slipped role': 'accepted',
  'PUT /api/driver/profile | slipped companyId': 'accepted',
  'PUT /api/driver/profile | slipped isActive': 'accepted',
  'POST /api/employees/invite | empty body': 400,
  'POST /api/employees/invite | an array': 400,
  'POST /api/employees/invite | an unknown extra field': 'accepted',
  'POST /api/employees/invite | firstName: a number': 'accepted',
  'POST /api/employees/invite | firstName: an object': 'accepted',
  'POST /api/employees/invite | firstName: \'\'': 400,
  'POST /api/employees/invite | firstName: only spaces': 'accepted',
  'POST /api/employees/invite | firstName: 5,000 characters': 'accepted',
  'POST /api/employees/invite | lastName: a number': 'accepted',
  'POST /api/employees/invite | lastName: an object': 'accepted',
  'POST /api/employees/invite | lastName: \'\'': 400,
  'POST /api/employees/invite | lastName: only spaces': 'accepted',
  'POST /api/employees/invite | lastName: 5,000 characters': 'accepted',
  'POST /api/employees/invite | role: a number': 400,
  'POST /api/employees/invite | role: an object': 400,
  'POST /api/employees/invite | role: \'\'': 400,
  'POST /api/employees/invite | role: only spaces': 400,
  'POST /api/employees/invite | role: 5,000 characters': 400,
  'POST /api/employees/invite | email: not an email': 'accepted',
  'POST /api/employees/invite | email: spaces around': 'accepted',
  'POST /api/employees/invite | email: in capitals': 'accepted',
  'POST /api/employees/invite | email: a number': 'accepted',
  'POST /api/employees/invite | slipped companyId': 'accepted',
  'POST /api/employees/invite | slipped isActive': 'accepted',
  'PATCH /api/users/:id/role | empty body': 400,
  'PATCH /api/users/:id/role | an array': 400,
  'PATCH /api/users/:id/role | an unknown extra field': 'accepted',
  'PATCH /api/users/:id/role | role: a number': 400,
  'PATCH /api/users/:id/role | role: an object': 400,
  'PATCH /api/users/:id/role | role: \'\'': 400,
  'PATCH /api/users/:id/role | role: only spaces': 400,
  'PATCH /api/users/:id/role | role: 5,000 characters': 400,
  'PATCH /api/users/:id/role | slipped companyId': 'accepted',
  'PATCH /api/users/:id/role | slipped isActive': 'accepted',
  'POST /api/link-codes | empty body': 400,
  'POST /api/link-codes | an array': 400,
  'POST /api/link-codes | an unknown extra field': 'accepted',
  'POST /api/link-codes | studentId: a number': 400,
  'POST /api/link-codes | studentId: an object': 400,
  'POST /api/link-codes | studentId: \'\'': 400,
  'POST /api/link-codes | studentId: only spaces': 404,
  'POST /api/link-codes | studentId: 5,000 characters': 400,
  'POST /api/link-codes | maxUses: a word': 400,
  'POST /api/link-codes | maxUses: negative': 400,
  'POST /api/link-codes | maxUses: huge': 400,
  'POST /api/link-codes | expiresInDays: a word': 400,
  'POST /api/link-codes | expiresInDays: negative': 400,
  'POST /api/link-codes | expiresInDays: huge': 400,
  'POST /api/link-codes | slipped companyId': 'accepted',
  'POST /api/students/:studentId/regenerate-code | empty body': 'accepted',
  'POST /api/students/:studentId/regenerate-code | an array': 'accepted',
  'POST /api/students/:studentId/regenerate-code | an unknown extra field': 'accepted',
  'POST /api/students/:studentId/regenerate-code | slipped companyId': 'accepted',
  'POST /api/students/:studentId/regenerate-code | slipped studentId': 'accepted',
  'POST /api/link-child | empty body': 400,
  'POST /api/link-child | an array': 400,
  'POST /api/link-child | an unknown extra field': 'accepted',
  'POST /api/link-child | code: a number': 400,
  'POST /api/link-child | code: an object': 400,
  'POST /api/link-child | code: \'\'': 400,
  'POST /api/link-child | code: only spaces': 400,
  'POST /api/link-child | code: 5,000 characters': 400,
  'POST /api/link-child | slipped companyId': 'accepted',
  'POST /api/link-child | slipped role': 'accepted',
  'POST /api/students/:studentId/absence | empty body': 400,
  'POST /api/students/:studentId/absence | an array': 400,
  'POST /api/students/:studentId/absence | an unknown extra field': 'accepted',
  'POST /api/students/:studentId/absence | notes: a number': 'accepted',
  'POST /api/students/:studentId/absence | notes: an object': 'accepted',
  'POST /api/students/:studentId/absence | notes: \'\'': 'accepted',
  'POST /api/students/:studentId/absence | notes: only spaces': 'accepted',
  'POST /api/students/:studentId/absence | notes: 5,000 characters': 'accepted',
  'POST /api/students/:studentId/absence | date: 30 February': 400,
  'POST /api/students/:studentId/absence | date: not a date': 400,
  'POST /api/students/:studentId/absence | slipped companyId': 'accepted',
  'POST /api/students/:studentId/absence | slipped studentId': 'accepted',
};

/** Slipped fields the app takes today ('Accepted today' in the report): an admin may create a student
 * already inactive. Every other slipped field must leave no trace. */
const TAKEN_TODAY = new Set(['POST /api/students | slipped isActive']);

const agents = {} as Record<Persona, Agent>;
const results = new Map<string, { status: number; text: string; body: unknown; changed: boolean; leaked: string[] }>();
const controls = new Map<string, number>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rowsOf = async (w: Watched): Promise<any[]> =>
  w.scope ? h.db.select().from(w.table).where(w.scope()) : h.db.select().from(w.table);
const key = (r: unknown) => JSON.stringify(r);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const snapshot = async (e: Endpoint): Promise<any[][]> => Promise.all(e.tables.map(rowsOf));

/** New or changed rows since the snapshot. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function touched(before: any[][], after: any[][]): any[] {
  const out = [];
  for (let i = 0; i < before.length; i++) {
    const was = new Map(before[i].map((r) => [r.id, key(r)]));
    for (const r of after[i]) if (was.get(r.id) !== key(r)) out.push(r);
  }
  return out;
}

/** Put the endpoint's rows back as they were: delete new rows (children first), restore changed ones. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function restore(e: Endpoint, before: any[][]): Promise<void> {
  for (let i = 0; i < e.tables.length; i++) {
    const t = e.tables[i].table;
    const beforeById = new Map(before[i].map((r) => [r.id, r]));
    for (const r of await rowsOf(e.tables[i])) {
      const old = beforeById.get(r.id);
      if (!old) await h.db.delete(t).where(eq(t.id, r.id));
      else if (key(old) !== key(r)) {
        const { id: _id, ...rest } = old;
        await h.db.update(t).set(rest).where(eq(t.id, r.id));
      }
    }
  }
  const now = await snapshot(e);
  for (let i = 0; i < e.tables.length; i++) {
    expect(now[i].map(key).sort(), `${e.name}: rows put back`).toEqual(before[i].map(key).sort());
  }
}

async function resetLimiters() {
  for (const p of ['adminA', 'parentNull'] as const) {
    await linkCodeLimiter.resetKey(`user:${h.ids[p]}`);
    await linkRedeemUserLimiter.resetKey(`user:${h.ids[p]}`);
  }
  for (const k of ['::ffff:127.0.0.1', '127.0.0.1', '::1']) await linkRedeemIpLimiter.resetKey(k);
}

async function send(e: Endpoint, body: Body) {
  await resetLimiters();
  return agents[e.as][e.method](e.path()).send(body as object);
}

beforeAll(async () => {
  for (const p of ['adminA', 'parentA', 'driverA', 'parentNull'] as const) agents[p] = await h.loginAs(p);
  // A plain parent in company A whose role the role-change cases move.
  const [t] = await h.db.insert(users).values({
    email: 'q455-role-target@sbt.test', firstName: 'Qfive', lastName: 'Target', role: 'parent', companyId: h.ids.companyA,
  }).returning({ id: users.id });
  targetUser = t.id;
  // Company A is at its staff cap in the seed; lift it for this file so the
  // staff writes reach their input checks (put back in afterAll).
  const [co] = await h.db.select({ n: companies.staffUserLimit }).from(companies).where(eq(companies.id, h.ids.companyA));
  staffLimitBefore = co.n;
  await h.db.update(companies).set({ staffUserLimit: 50 }).where(eq(companies.id, h.ids.companyA));
  // A fresh code for student A, for the redeem cases.
  await h.db.insert(linkCodes).values({
    code: REDEEM_CODE, studentId: h.ids.studentA, companyId: h.ids.companyA, createdById: h.ids.adminA,
    status: 'active', maxUses: 2, usesCount: 0, expiresAt: new Date('2099-01-01T00:00:00Z'),
  });
  for (const e of ENDPOINTS) {
    for (const v of variants(e)) {
      const before = await snapshot(e);
      const res = await send(e, v.body());
      const after = await snapshot(e);
      const rows = touched(before, after);
      const slip = v.slip;
      const leaked = slip && rows.some((r) => slip.field in r && r[slip.field] === slip.value()) ? [slip.field] : [];
      results.set(`${e.name} | ${v.label}`, { status: res.status, text: res.text, body: res.body, changed: rows.length > 0, leaked });
      await restore(e, before);
    }
    const before = await snapshot(e);
    controls.set(e.name, (await send(e, e.base())).status);
    await restore(e, before);
  }
  await resetLimiters();
});

afterAll(async () => {
  await h.db.update(companies).set({ staffUserLimit: staffLimitBefore }).where(eq(companies.id, h.ids.companyA));
});

describe('Q455 bad bodies on the people writes', () => {
  for (const e of ENDPOINTS) {
    describe(e.name, () => {
      it('control: the valid body gets through (2xx)', () => {
        const s = controls.get(e.name)!;
        expect(s, `${e.name} valid body`).toBeGreaterThanOrEqual(200);
        expect(s, `${e.name} valid body`).toBeLessThan(300);
      });

      for (const v of variants(e).filter((x) => OUTCOME[`${e.name} | ${x.label}`] === 'gap')) {
        it.todo(`${e.name} | ${v.label}: a 500 instead of a 400 (Q455 report)`);
      }

      it.each(variants(e).filter((x) => OUTCOME[`${e.name} | ${x.label}`] !== 'gap').map((v) => [v.label, v] as const))('%s', (label, v) => {
        const id = `${e.name} | ${label}`;
        const r = results.get(id)!;
        expect(r.status, `${id}: never a 500 (${r.text.slice(0, 160)})`).not.toBe(500);
        if (v.slip) {
          expect(r.leaked, `${id}: the slipped field changes nothing (red if the field is let through)`)
            .toEqual(TAKEN_TODAY.has(id) ? [v.slip.field] : []);
        }
        const want = OUTCOME[id];
        if (want === 400) {
          expect(r.status, `${id} (red if the schema parse is skipped)`).toBe(400);
          expect(r.changed, `${id}: nothing written`).toBe(false);
          const details = (r.body as { details?: { message: string }[] })?.details ?? [];
          for (const d of details) expect(SAFE_ISSUE_MESSAGES, `${id}: a fixed text`).toContain(d.message);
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
