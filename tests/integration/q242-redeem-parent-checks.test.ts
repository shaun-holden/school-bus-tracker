// Q242: useLinkCode checks the parent and the code itself. The in-transaction
// users write needs is_active IS NOT FALSE (a NULL still counts as active,
// like the session gate) and role = 'parent'; and the passed codeCompanyId
// must equal the claimed code's own school (for a legacy code with a NULL
// company, its student's school). Any refusal rolls the whole redeem back:
// no link, no claimed use, no company write. Storage level, plus one HTTP
// test for the real S1 sequence (an account deleted while its redeem waits
// on the users row). Each title names the clause whose removal turns it red;
// seeds are asserted first (X-1/X-2), fresh parents per test.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { ipKeyGenerator } from 'express-rate-limit';
import { eq } from 'drizzle-orm';
import { linkCodes, parentChildLinks, students, users } from '@shared/schema';
import { linkRedeemIpLimiter, linkRedeemUserLimiter } from '../../server/routes';
import { storage } from '../../server/storage';
import { useIntegrationHarness, type Agent } from './harness';
import { insertUser, SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const IP_KEYS = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].map((ip) => ipKeyGenerator(ip));

let seq = 0;
async function newStudent(companyId: string): Promise<string> {
  seq += 1;
  const [s] = await h.db.insert(students)
    .values({ companyId, firstName: `Q242-Kid-${seq}`, lastName: 'Seed', parentId: h.ids.adminA })
    .returning({ id: students.id });
  return s.id;
}
// companyId may be NULL: a legacy code (as in q18-c3's helper).
async function insertCode(code: string, studentId: string, companyId: string | null) {
  const [row] = await h.db.insert(linkCodes)
    .values({
      code, studentId, companyId, createdById: h.ids.adminA,
      status: 'active', maxUses: 2, usesCount: 0, expiresAt: new Date('2099-01-01T00:00:00Z'),
    })
    .returning({ id: linkCodes.id });
  return row.id;
}
async function newParent(tag: string, over: Partial<typeof users.$inferInsert> = {}, password = false): Promise<string> {
  return insertUser(
    { email: `q242-${tag}@sbt.test`, firstName: `Q242-${tag}`, lastName: 'Seed', role: 'parent', companyId: null, ...over },
    { password },
  );
}
const userRow = async (id: string) => (await h.db.select().from(users).where(eq(users.id, id)))[0];
const codeRow = async (id: string) => (await h.db.select().from(linkCodes).where(eq(linkCodes.id, id)))[0];
const linksOfParent = (parentId: string) =>
  h.db.select().from(parentChildLinks).where(eq(parentChildLinks.parentId, parentId));

/** A refused redeem left nothing behind. */
async function expectNothingWritten(parentId: string, codeId: string, companyBefore: string | null) {
  expect(await linksOfParent(parentId)).toHaveLength(0);
  expect(await codeRow(codeId)).toMatchObject({ usesCount: 0, status: 'active' });
  expect((await userRow(parentId)).companyId).toBe(companyBefore);
}
function expectRefused(result: { success: boolean; alreadyLinked?: boolean }) {
  expect(result.success).toBe(false);
  expect(result.alreadyLinked).toBeUndefined();
}

describe('Q242 only an active parent (S1)', () => {
  it('a deleted account (deleteOwnAccount) redeeming a company-A code → refused, no link, no claimed use, company_id still NULL (red if "is_active IS NOT FALSE" is dropped)', async () => {
    const id = await newParent('deleted');
    expect(await storage.deleteOwnAccount(id)).toBe('deleted');
    const seeded = await userRow(id);
    expect(seeded).toMatchObject({ role: 'parent', isActive: false, companyId: null });
    const kid = await newStudent(h.ids.companyA);
    const code = await insertCode('Q242-DELETED', kid, h.ids.companyA);
    expectRefused(await storage.useLinkCode('Q242-DELETED', id, h.ids.companyA));
    await expectNothingWritten(id, code, null);
  });

  it('a parent set isActive false redeeming a company-A code → refused, nothing written (red if "is_active IS NOT FALSE" is dropped)', async () => {
    const id = await newParent('inactive', { isActive: false });
    expect(await userRow(id)).toMatchObject({ role: 'parent', isActive: false, companyId: null });
    const kid = await newStudent(h.ids.companyA);
    const code = await insertCode('Q242-INACTIVE', kid, h.ids.companyA);
    expectRefused(await storage.useLinkCode('Q242-INACTIVE', id, h.ids.companyA));
    await expectNothingWritten(id, code, null);
  });

  it('a parent with isActive NULL still links: success, one link, company A (red if the clause is written "is_active = true")', async () => {
    const id = await newParent('nullactive', { isActive: null });
    expect(await userRow(id)).toMatchObject({ role: 'parent', isActive: null, companyId: null });
    const kid = await newStudent(h.ids.companyA);
    const code = await insertCode('Q242-NULLACTIVE', kid, h.ids.companyA);
    const result = await storage.useLinkCode('Q242-NULLACTIVE', id, h.ids.companyA);
    expect(result.success).toBe(true);
    expect(await linksOfParent(id)).toHaveLength(1);
    expect((await codeRow(code)).usesCount).toBe(1);
    expect((await userRow(id)).companyId).toBe(h.ids.companyA);
  });
});

describe('Q242 only a parent (role clause)', () => {
  it('a company-A driver with a company-A code → refused, no link, no claimed use, the driver\'s company unchanged (red if "role = \'parent\'" is dropped)', async () => {
    expect(await userRow(h.ids.driverA)).toMatchObject({ role: 'driver', companyId: h.ids.companyA });
    const kid = await newStudent(h.ids.companyA);
    const code = await insertCode('Q242-DRIVER', kid, h.ids.companyA);
    expectRefused(await storage.useLinkCode('Q242-DRIVER', h.ids.driverA, h.ids.companyA));
    await expectNothingWritten(h.ids.driverA, code, h.ids.companyA);
  });

  // Q244: the two admin roles are refused by the same clause.
  for (const [label, key, role] of [
    ['admin', 'adminA', 'admin'],
    ['driver_admin', 'driverAdminA', 'driver_admin'],
  ] as const) {
    it(`a company-A ${label} with a company-A code → refused, no link, no claimed use, its company unchanged (red if "role = 'parent'" is dropped)`, async () => {
      const id = h.ids[key];
      expect(await userRow(id)).toMatchObject({ role, companyId: h.ids.companyA });
      const kid = await newStudent(h.ids.companyA);
      const code = await insertCode(`Q244-${label.toUpperCase()}`, kid, h.ids.companyA);
      expectRefused(await storage.useLinkCode(`Q244-${label.toUpperCase()}`, id, h.ids.companyA));
      await expectNothingWritten(id, code, h.ids.companyA);
    });
  }

  it('the master with a company-A code → refused, the master\'s company still NULL (red if "role = \'parent\'" is dropped)', async () => {
    expect(await userRow(h.ids.master)).toMatchObject({ role: 'master_admin', companyId: null });
    const kid = await newStudent(h.ids.companyA);
    const code = await insertCode('Q242-MASTER', kid, h.ids.companyA);
    expectRefused(await storage.useLinkCode('Q242-MASTER', h.ids.master, h.ids.companyA));
    await expectNothingWritten(h.ids.master, code, null);
  });
});

describe('Q242 only the code\'s own school (storage level by design: the route derives codeCompanyId from the same code row)', () => {
  it('a no-company parent, a company-A code, codeCompanyId = company B → refused, no link, no claimed use, company_id still NULL (red if the claimed code\'s company is not compared with codeCompanyId)', async () => {
    const id = await newParent('wrongschool');
    expect(await userRow(id)).toMatchObject({ role: 'parent', companyId: null });
    const kid = await newStudent(h.ids.companyA);
    const code = await insertCode('Q242-WRONGSCHOOL', kid, h.ids.companyA);
    expectRefused(await storage.useLinkCode('Q242-WRONGSCHOOL', id, h.ids.companyB));
    await expectNothingWritten(id, code, null);
  });

  it('a legacy code (company NULL) for a company-A student, codeCompanyId = company B → refused, nothing written (red if the legacy code skips the student-school read)', async () => {
    const id = await newParent('legacy-b');
    const kid = await newStudent(h.ids.companyA);
    const code = await insertCode('Q242-LEGACY-B', kid, null);
    expect(await codeRow(code)).toMatchObject({ companyId: null, studentId: kid });
    expectRefused(await storage.useLinkCode('Q242-LEGACY-B', id, h.ids.companyB));
    await expectNothingWritten(id, code, null);
  });

  it('Q244: a legacy code (company NULL) whose student also has company NULL, codeCompanyId = company A → refused, nothing written (red if a NULL own school is let through: "ownCompanyId !== null && …")', async () => {
    const id = await newParent('legacy-nostudentschool');
    expect(await userRow(id)).toMatchObject({ role: 'parent', companyId: null });
    const [orphan] = await h.db.insert(students)
      .values({ companyId: null, firstName: 'Q244-Orphan', lastName: 'Seed', parentId: h.ids.adminA })
      .returning({ id: students.id });
    const [stu] = await h.db.select().from(students).where(eq(students.id, orphan.id));
    expect(stu.companyId).toBeNull();
    const code = await insertCode('Q244-LEGACY-ORPHAN', orphan.id, null);
    expect(await codeRow(code)).toMatchObject({ companyId: null, studentId: orphan.id });
    expectRefused(await storage.useLinkCode('Q244-LEGACY-ORPHAN', id, h.ids.companyA));
    await expectNothingWritten(id, code, null);
  });

  it('the same kind of legacy code, codeCompanyId = company A → success, one link, company A (red if a NULL code company is refused outright)', async () => {
    const id = await newParent('legacy-a');
    const kid = await newStudent(h.ids.companyA);
    const code = await insertCode('Q242-LEGACY-A', kid, null);
    expect(await codeRow(code)).toMatchObject({ companyId: null, studentId: kid });
    const result = await storage.useLinkCode('Q242-LEGACY-A', id, h.ids.companyA);
    expect(result.success).toBe(true);
    expect(await linksOfParent(id)).toHaveLength(1);
    expect((await codeRow(code)).usesCount).toBe(1);
    expect((await userRow(id)).companyId).toBe(h.ids.companyA);
  });
});

describe('Q242 HTTP: the account is deleted while its redeem waits on the users row (S1)', () => {
  let agent: Agent;
  let parentId: string;

  beforeAll(async () => {
    parentId = await newParent('s1-http', {}, true);
    agent = h.anon();
    expect((await h.loginAttempt('q242-s1-http@sbt.test', SEED_PASSWORD, agent)).status).toBe(200);
  });
  const resetLimiters = async () => {
    await linkRedeemUserLimiter.resetKey(`user:${parentId}`);
    for (const key of IP_KEYS) await linkRedeemIpLimiter.resetKey(key);
  };
  beforeEach(resetLimiters);
  afterAll(resetLimiters);

  it('redeem blocked on the parent row while another transaction sets is_active false and company_id NULL → 400 "Invalid or expired code", no link, no claimed use, company_id NULL (red if "is_active IS NOT FALSE" is dropped)', async () => {
    expect(await userRow(parentId)).toMatchObject({ role: 'parent', isActive: true, companyId: null });
    const kid = await newStudent(h.ids.companyA);
    const code = await insertCode('Q242-S1-HTTP', kid, h.ids.companyA);

    const holder = await h.pool.connect();
    let released = false;
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [parentId]);
      const { rows: [{ pid: holderPid }] } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');

      const pending = agent.post('/api/link-child').send({ code: 'Q242-S1-HTTP' }).then((r) => r);

      // Wait until the redeem's backend is blocked on a lock held by the holder.
      const deadline = Date.now() + 10_000;
      let waiting = false;
      while (Date.now() < deadline) {
        const { rows } = await h.pool.query(
          `SELECT pid FROM pg_stat_activity
            WHERE wait_event_type = 'Lock' AND $1 = ANY(pg_blocking_pids(pid))`,
          [holderPid],
        );
        if (rows.length > 0) { waiting = true; break; }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(waiting, 'the redeem never waited on the users row').toBe(true);

      await holder.query('UPDATE users SET is_active = false, company_id = NULL WHERE id = $1', [parentId]);
      await holder.query('COMMIT');
      released = true;
      // X-3: both writes really landed.
      expect(await userRow(parentId)).toMatchObject({ isActive: false, companyId: null });

      const res = await pending;
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: 'Invalid or expired code' });
      await expectNothingWritten(parentId, code, null);
    } finally {
      if (!released) await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
    }
  });
});
