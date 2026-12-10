// Q318b: the scrub is now shared by delete-account and the admin removal.
// The parent's own delete-account must keep step 2 exactly: a no-school child
// (company NULL, this parent is its parent, no other parent, no history) is
// deleted with the account. (The admin path keeps that child; see
// q318-admin-remove-parent.test.ts.) Real HTTP + real Postgres. 1 login.
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { students, parentChildLinks, users } from '@shared/schema';
import { useIntegrationHarness } from './harness';
import { SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();

let noSchoolKid: string;

beforeAll(async () => {
  // The same kind of child as the admin-path test: company NULL, parentId =
  // this parent, linked to this parent only.
  const [kid] = await h.db.insert(students)
    .values({ companyId: null, firstName: 'Q318b-SelfNoSchool', lastName: 'Seed', parentId: h.ids.parentA })
    .returning({ id: students.id });
  noSchoolKid = kid.id;
  await h.db.insert(parentChildLinks).values({ parentId: h.ids.parentA, studentId: noSchoolKid });
});

describe('Q318b self-delete still deletes a no-school child', () => {
  it("parentA deletes their own account → 200; their no-school child is deleted, the school's child stays (red if step 2 is off in deleteOwnAccount)", async () => {
    const parentA = await h.loginAs('parentA');
    const res = await parentA.post('/api/auth/delete-account').send({ password: SEED_PASSWORD });
    expect(res.status).toBe(200);

    expect(await h.db.select().from(students).where(eq(students.id, noSchoolKid))).toEqual([]);
    expect((await h.db.select().from(students).where(eq(students.id, h.ids.studentA))).length).toBe(1);
    const [row] = await h.db.select().from(users).where(eq(users.id, h.ids.parentA));
    expect(row.isActive).toBe(false);
  });
});
