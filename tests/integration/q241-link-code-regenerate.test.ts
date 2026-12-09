// Q241: regenerateLinkCode takes a per-student transaction lock first, so two
// regenerates for the same student at once run one after the other and leave
// exactly ONE active code; regenerates for different students don't wait for
// each other; and a code clash inside regenerate is retried through the
// savepoint. Real Postgres through storage (no HTTP, no logins). Each title
// names the clause whose removal turns it red; seeds are asserted first (X-1).
import { describe, it, expect, afterEach, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { linkCodes, students } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness } from './harness';

// generateUniqueCode is private on DatabaseStorage; this narrow view lets the
// tests spy on it without making it public (Q264, as in the Q237 tests).
const codeGen = storage as unknown as { generateUniqueCode: (prefix?: string) => string };

const h = useIntegrationHarness();

let seq = 0;
async function newStudent(): Promise<string> {
  seq += 1;
  const [s] = await h.db.insert(students)
    .values({ companyId: h.ids.companyA, firstName: `Q241-Kid-${seq}`, lastName: 'Seed', parentId: h.ids.adminA })
    .returning({ id: students.id });
  return s.id;
}
async function insertActiveCode(code: string, studentId: string): Promise<string> {
  const [row] = await h.db.insert(linkCodes)
    .values({
      code, studentId, companyId: h.ids.companyA, createdById: h.ids.adminA,
      status: 'active', maxUses: 2, usesCount: 0, expiresAt: new Date('2099-01-01T00:00:00Z'),
    })
    .returning({ id: linkCodes.id });
  return row.id;
}
const codesFor = (studentId: string) =>
  h.db.select().from(linkCodes).where(eq(linkCodes.studentId, studentId));
const activeCodesFor = (studentId: string) =>
  h.db.select().from(linkCodes).where(and(eq(linkCodes.studentId, studentId), eq(linkCodes.status, 'active')));
const regenerate = (studentId: string) => storage.regenerateLinkCode(studentId, h.ids.adminA, h.ids.companyA);

interface Gate { promise: Promise<void>; open: () => void }
function gate(): Gate {
  let open!: () => void;
  const promise = new Promise<void>((r) => { open = r; });
  return { promise, open };
}
// Q290: a timer that can be cleared, so a finished race leaves no open handle.
function timeout(ms: number): { promise: Promise<'timeout'>; clear: () => void } {
  let id: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<'timeout'>((r) => { id = setTimeout(() => r('timeout'), ms); });
  return { promise, clear: () => clearTimeout(id) };
}
// Q290: B normally finishes in milliseconds; 8 s is a wide margin for a slow
// runner and still well inside the integration test timeout (20 s). With one
// shared lock key B would wait for A forever (A is held open), so it times out.
const B_LIMIT_MS = 8000;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Q241 regenerate leaves exactly one active code', () => {
  it('two regenerates for the same student at once (5 rounds) → exactly ONE active code, the other new code is revoked, the old code is revoked (red if the advisory lock is removed)', async () => {
    for (let round = 1; round <= 5; round++) {
      const studentId = await newStudent();
      const oldId = await insertActiveCode(`TNT-Q241R${round}AA`, studentId);
      expect(await activeCodesFor(studentId)).toHaveLength(1);

      const [a, b] = await Promise.all([regenerate(studentId), regenerate(studentId)]);
      expect(a.id).not.toBe(b.id);

      const active = await activeCodesFor(studentId);
      expect(active, `round ${round}`).toHaveLength(1);
      expect([a.id, b.id]).toContain(active[0].id);
      const all = await codesFor(studentId);
      const byId = new Map(all.map((c) => [c.id, c.status]));
      expect(byId.get(oldId)).toBe('revoked');
      const loser = active[0].id === a.id ? b.id : a.id;
      expect(byId.get(loser)).toBe('revoked');
      expect(all).toHaveLength(3);
    }
  });

  it('a regenerate for another student does not wait for one in progress (red if every student shares one lock key)', async () => {
    const studentA = await newStudent();
    const studentB = await newStudent();
    await insertActiveCode('TNT-Q241SAAA', studentA);
    await insertActiveCode('TNT-Q241SBBB', studentB);

    // Hold A's regenerate open inside its transaction (after it took its lock).
    const reached = gate();
    const release = gate();
    const real = storage.generateLinkCode.bind(storage);
    vi.spyOn(storage, 'generateLinkCode').mockImplementationOnce(async (...args: Parameters<typeof storage.generateLinkCode>) => {
      reached.open();
      await release.promise;
      return real(...args);
    });
    const runA = regenerate(studentA);
    const limit = timeout(B_LIMIT_MS);
    try {
      await reached.promise;
      // B must finish while A still holds its lock.
      const resultB = await Promise.race([regenerate(studentB), limit.promise]);
      expect(resultB, 'B finished while A was in progress').not.toBe('timeout');
      if (resultB === 'timeout') return;
      expect(resultB.studentId).toBe(studentB);
    } finally {
      limit.clear();
      release.open();
      await runA.catch(() => undefined);
    }
    const a = await runA;
    expect(a.studentId).toBe(studentA);
    expect(await activeCodesFor(studentA)).toHaveLength(1);
    expect(await activeCodesFor(studentB)).toHaveLength(1);
  });

  it('two different students regenerated at once both succeed, each with one active code', async () => {
    const studentA = await newStudent();
    const studentB = await newStudent();
    await insertActiveCode('TNT-Q241DAAA', studentA);
    await insertActiveCode('TNT-Q241DBBB', studentB);
    const [a, b] = await Promise.all([regenerate(studentA), regenerate(studentB)]);
    expect(a.studentId).toBe(studentA);
    expect(b.studentId).toBe(studentB);
    expect((await activeCodesFor(studentA)).map((c) => c.id)).toEqual([a.id]);
    expect((await activeCodesFor(studentB)).map((c) => c.id)).toEqual([b.id]);
  });

  it('a code clash on the first try inside regenerate is retried through the savepoint: the old code is revoked and one new code is active (red if the first clash is rethrown)', async () => {
    const studentId = await newStudent();
    const OLD = 'TNT-Q241CLSH';
    const oldId = await insertActiveCode(OLD, studentId);
    const real = codeGen.generateUniqueCode.bind(storage);
    const spy = vi.spyOn(codeGen, 'generateUniqueCode')
      .mockImplementationOnce(() => OLD)
      .mockImplementation((prefix?: string) => real(prefix));

    const fresh = await regenerate(studentId);

    expect(spy).toHaveBeenCalledTimes(2);
    expect(fresh.code).not.toBe(OLD);
    expect(fresh.status).toBe('active');
    const active = await activeCodesFor(studentId);
    expect(active.map((c) => c.id)).toEqual([fresh.id]);
    const old = (await codesFor(studentId)).find((c) => c.id === oldId);
    expect(old?.status).toBe('revoked');
  });
});
