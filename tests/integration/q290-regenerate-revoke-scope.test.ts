// Q290: regenerateLinkCode's revoke is tenant-scoped in storage too (CLAUDE.md:
// storage methods take raw ids, so defence in depth). Real Postgres through
// storage (no HTTP, no logins); each title names the clause whose removal
// turns it red (X-1). Seeds: students and codes inserted here, asserted first.
import { describe, it, expect } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { linkCodes, students } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness } from './harness';

const h = useIntegrationHarness();

let seq = 0;
async function newStudent(companyId: string | null): Promise<string> {
  seq += 1;
  const [s] = await h.db.insert(students)
    .values({ companyId, firstName: `Q290-Kid-${seq}`, lastName: 'Seed', parentId: h.ids.adminA })
    .returning({ id: students.id });
  return s.id;
}
async function insertActiveCode(code: string, studentId: string, companyId: string | null): Promise<string> {
  const [row] = await h.db.insert(linkCodes)
    .values({
      code, studentId, companyId, createdById: h.ids.adminA,
      status: 'active', maxUses: 2, usesCount: 0, expiresAt: new Date('2099-01-01T00:00:00Z'),
    })
    .returning({ id: linkCodes.id });
  return row.id;
}
async function statusOf(id: string): Promise<string | null> {
  const [row] = await h.db.select({ status: linkCodes.status }).from(linkCodes).where(eq(linkCodes.id, id));
  return row?.status ?? null;
}
const activeCodesFor = (studentId: string) =>
  h.db.select().from(linkCodes).where(and(eq(linkCodes.studentId, studentId), eq(linkCodes.status, 'active')));

describe('Q290 regenerateLinkCode revokes only inside the given company', () => {
  it('a company-A student, regenerateLinkCode(student, …, companyB) → no code of the student is revoked (red if `eq(linkCodes.companyId, companyId)` scoping is removed from the revoke)', async () => {
    const studentA = await newStudent(h.ids.companyA);
    const codeA = await insertActiveCode('TNT-Q290AAAA', studentA, h.ids.companyA);
    expect(await statusOf(codeA)).toBe('active');

    await storage.regenerateLinkCode(studentA, h.ids.adminB, h.ids.companyB);

    expect(await statusOf(codeA)).toBe('active');
  });

  it('a legacy code with no companyId (a master\'s code before Q228): revoked for the student\'s own company, kept for another company', async () => {
    const studentA = await newStudent(h.ids.companyA);
    const legacy = await insertActiveCode('TNT-Q290LLLL', studentA, null);

    await storage.regenerateLinkCode(studentA, h.ids.adminB, h.ids.companyB);
    expect(await statusOf(legacy)).toBe('active');

    const fresh = await storage.regenerateLinkCode(studentA, h.ids.adminA, h.ids.companyA);
    expect(await statusOf(legacy)).toBe('revoked');
    const active = (await activeCodesFor(studentA)).map((c) => c.id);
    expect(active).toContain(fresh.id);
    expect(active).not.toContain(legacy);
  });

  it('the normal case: regenerate in the student\'s own company → the old code revoked, exactly one active (the new one)', async () => {
    const studentA = await newStudent(h.ids.companyA);
    const old = await insertActiveCode('TNT-Q290OOOO', studentA, h.ids.companyA);
    const fresh = await storage.regenerateLinkCode(studentA, h.ids.adminA, h.ids.companyA);
    expect(await statusOf(old)).toBe('revoked');
    expect((await activeCodesFor(studentA)).map((c) => c.id)).toEqual([fresh.id]);
  });

  it('a null companyId (a student with no school) keeps today\'s behaviour: revoke by studentId', async () => {
    const noSchool = await newStudent(null);
    const old = await insertActiveCode('TNT-Q290NNNN', noSchool, null);
    const fresh = await storage.regenerateLinkCode(noSchool, h.ids.adminA, null);
    expect(await statusOf(old)).toBe('revoked');
    expect((await activeCodesFor(noSchool)).map((c) => c.id)).toEqual([fresh.id]);
  });
});
