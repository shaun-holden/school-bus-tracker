// Q584: a school gets an email when it is FIRST approved. The approve route is
// also the panel's "Reactivate" button: approving again, or bringing back a
// suspended school, sends nothing. The approval stands when the email fails.
// The link comes from APP_URL, never from the request's host. Real HTTP + real
// Postgres; the email module is the setup.ts mock, so nothing is sent.
// Made-up names and addresses only. Each title names what turns it red.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { companies } from '@shared/schema';
import { sendSchoolApprovedEmail } from '../../server/emailService';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const sendMock = vi.mocked(sendSchoolApprovedEmail);

const TRUSTED = 'https://q584-trusted.example.test';
const hadAppUrl = 'APP_URL' in process.env;
const savedAppUrl = process.env.APP_URL;

let master: Agent;
let adminA: Agent;
const made: string[] = [];
let n = 0;

const PENDING = { status: 'pending_approval' as const, isActive: false, approvedAt: null, approvedBy: null };

async function makeCo(over: Partial<typeof companies.$inferInsert> = {}): Promise<{ id: string; name: string; email: string }> {
  n += 1;
  const name = `Q584 School ${n}`;
  const email = `q584-office-${n}@example.invalid`;
  const [{ id }] = await h.db
    .insert(companies)
    .values({ name, slug: `q584-school-${n}`, contactEmail: email, ...PENDING, ...over })
    .returning({ id: companies.id });
  made.push(id);
  return { id, name, email };
}
const row = async (id: string) => (await h.db.select().from(companies).where(eq(companies.id, id)))[0];
const approve = (id: string) => master.post(`/api/master-admin/companies/${id}/approve`).send({});

beforeAll(async () => {
  process.env.APP_URL = TRUSTED;
  // 2 logins (MAX_LOGINS_PER_FILE is 8).
  master = await h.loginAs('master');
  adminA = await h.loginAs('adminA');
});

afterAll(async () => {
  if (hadAppUrl) process.env.APP_URL = savedAppUrl;
  else delete process.env.APP_URL;
  if (made.length) await h.db.delete(companies).where(inArray(companies.id, made));
});

beforeEach(() => {
  sendMock.mockReset();
  sendMock.mockImplementation(async () => ({ success: true } as any));
});

describe('Q584 the first approval sends one email', () => {
  it('to its contactEmail, with its own name and the APP_URL link, also with a forged Host (red if the link comes from the request host); approvalEmailSent: true', async () => {
    const co = await makeCo();
    const res = await master
      .post(`/api/master-admin/companies/${co.id}/approve`)
      .set('Host', 'evil.example.test')
      .set('X-Forwarded-Host', 'evil.example.test')
      .set('X-Forwarded-Proto', 'http')
      .send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.company.id).toBe(co.id);
    expect(res.body.approvalEmailSent).toBe(true);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith(co.email, co.name, `${TRUSTED}/`);
    expect(JSON.stringify(sendMock.mock.calls)).not.toContain('evil.example.test');
    expect(await row(co.id)).toMatchObject({ status: 'approved', isActive: true });
  });

  it('a school rejected before it was ever approved, then approved → one email', async () => {
    const co = await makeCo();
    expect((await master.post(`/api/master-admin/companies/${co.id}/reject`).send({})).status).toBe(200);
    expect(sendMock).not.toHaveBeenCalled();
    const res = await approve(co.id);
    expect(res.status).toBe(200);
    expect(res.body.approvalEmailSent).toBe(true);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith(co.email, co.name, `${TRUSTED}/`);
  });
});

describe('Q584 not a first approval → no email and no field', () => {
  it('approve again → no email, no approvalEmailSent (red if the first-approval check is taken out)', async () => {
    const co = await makeCo();
    expect((await approve(co.id)).status).toBe(200);
    sendMock.mockClear();
    const again = await approve(co.id);
    expect(again.status).toBe(200);
    expect(again.body.success).toBe(true);
    expect(again.body.company.id).toBe(co.id);
    expect('approvalEmailSent' in again.body).toBe(false);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('suspend, then approve (Reactivate) → no email, no field (red if the first-approval check is taken out)', async () => {
    const co = await makeCo();
    expect((await approve(co.id)).status).toBe(200);
    expect((await master.post(`/api/master-admin/companies/${co.id}/suspend`).send({ reason: 'Q584 test' })).status).toBe(200);
    expect(await row(co.id)).toMatchObject({ status: 'suspended', isActive: false });
    sendMock.mockClear();
    const back = await approve(co.id);
    expect(back.status).toBe(200);
    expect('approvalEmailSent' in back.body).toBe(false);
    expect(sendMock).not.toHaveBeenCalled();
    expect(await row(co.id)).toMatchObject({ status: 'approved', isActive: true });
  });

  it('a suspended school that was approved before (approvedAt set) → no email (red if only status is checked)', async () => {
    const co = await makeCo({ status: 'suspended', isActive: false, approvedAt: new Date('2026-01-05T12:00:00Z') });
    const res = await approve(co.id);
    expect(res.status).toBe(200);
    expect('approvalEmailSent' in res.body).toBe(false);
    expect(sendMock).not.toHaveBeenCalled();
  });
});

describe('Q584 two approvals at the same moment', () => {
  it('send one email per school, and exactly one reply carries approvalEmailSent (red if approveCompany drops the row lock)', async () => {
    // Several schools, two approvals each at once, to give a missing lock every chance to show.
    const cos = await Promise.all([1, 2, 3, 4, 5, 6].map(() => makeCo()));
    const replies = await Promise.all(cos.flatMap((co) => [approve(co.id), approve(co.id)]));
    for (const r of replies) expect(r.status, JSON.stringify(r.body)).toBe(200);
    for (const [i, co] of cos.entries()) {
      const pair = [replies[2 * i], replies[2 * i + 1]];
      expect(pair.filter((r) => 'approvalEmailSent' in r.body).length, co.name).toBe(1);
      expect(sendMock.mock.calls.filter((c) => c[0] === co.email).length, co.name).toBe(1);
    }
    expect(sendMock).toHaveBeenCalledTimes(cos.length);
  });

  it('an approval that waits behind another one sees the school approved → no email (red if approveCompany drops the row lock; certain, not a race)', async () => {
    const co = await makeCo();
    let reply: any;
    await h.db.transaction(async (tx) => {
      // "The other approval": this transaction holds the row lock first.
      await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, co.id)).for('update');
      const pending = approve(co.id).then((r) => r);
      // Wait until the request is blocked on that lock (with the lock in
      // approveCompany it waits at its read; without it, at its update).
      const deadline = Date.now() + 10000;
      for (;;) {
        const res: any = await h.db.execute(
          sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if ((res.rows ?? res)[0].n > 0) break;
        if (Date.now() > deadline) throw new Error('the approval never reached the row lock');
        await new Promise((r) => setTimeout(r, 25));
      }
      await tx.update(companies).set({ status: 'approved', isActive: true, approvedAt: new Date() }).where(eq(companies.id, co.id));
      reply = pending;
    });
    const res = await reply;
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect('approvalEmailSent' in res.body).toBe(false);
    expect(sendMock).not.toHaveBeenCalled();
  });
});

describe('Q584 the approval stands when no email goes out', () => {
  it('the email fails (success: false) → 200, approved, approvalEmailSent: false (red if a failed email is reported as sent)', async () => {
    sendMock.mockImplementation(async () => ({ success: false } as any));
    const co = await makeCo();
    const res = await approve(co.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.approvalEmailSent).toBe(false);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(await row(co.id)).toMatchObject({ status: 'approved', isActive: true });
  });

  it('no contactEmail → 200, approved, approvalEmailSent: false, and no send', async () => {
    const co = await makeCo({ contactEmail: null });
    const res = await approve(co.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.approvalEmailSent).toBe(false);
    expect(sendMock).not.toHaveBeenCalled();
    expect(await row(co.id)).toMatchObject({ status: 'approved', isActive: true });
  });

  it('an unknown id → 404 and no send', async () => {
    const res = await approve('00000000-0000-4000-8000-000000000584');
    expect(res.status).toBe(404);
    expect(sendMock).not.toHaveBeenCalled();
  });
});

describe('Q584 only the master', () => {
  it('a school admin → 403, the school stays pending, no email', async () => {
    const co = await makeCo();
    const res = await adminA.post(`/api/master-admin/companies/${co.id}/approve`).send({});
    expect(res.status).toBe(403);
    expect(sendMock).not.toHaveBeenCalled();
    expect(await row(co.id)).toMatchObject({ status: 'pending_approval', isActive: false, approvedAt: null });
  });
});
