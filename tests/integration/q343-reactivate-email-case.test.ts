// Q343: one case-insensitive "is this address another user's" lookup,
// storage.findOtherUserIdByEmail, now used by storage.reactivateDriver.
// Mixed case on BOTH sides (holder `Q343-Mix@...`, archived `q343-mIX@...`)
// is found; the driver's own row is never its own holder.
// Real Postgres; no logins.
import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { users } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness } from './harness';
import { insertUser } from './seed';

const h = useIntegrationHarness();

describe('Q343 storage.findOtherUserIdByEmail', () => {
  it('finds another user whose address differs only in case on both sides (red if the lookup is case-sensitive, i.e. lower() is dropped)', async () => {
    const holder = await insertUser({ email: 'Q343-Mix@sbt.test', firstName: 'Q343', lastName: 'Holder', role: 'driver', companyId: h.ids.companyB }, { password: false });
    expect(await storage.findOtherUserIdByEmail('q343-mIX@SBT.test', h.ids.driverA2)).toBe(holder);
  });

  it('never returns the excluded user itself, and undefined when nobody holds the address', async () => {
    const self = await insertUser({ email: 'q343-self@sbt.test', firstName: 'Q343', lastName: 'Self', role: 'driver', companyId: h.ids.companyA }, { password: false });
    expect(await storage.findOtherUserIdByEmail('Q343-SELF@sbt.test', self)).toBeUndefined();
    expect(await storage.findOtherUserIdByEmail('q343-nobody@sbt.test', self)).toBeUndefined();
  });

  it('reactivateDriver refuses when another account holds the address in mixed case; the driver stays archived with its suffixed email', async () => {
    const archived = await insertUser({ email: 'q343-dRIVER@sbt.test_deleted_1700000000000', firstName: 'Q343', lastName: 'Archived', role: 'driver', companyId: h.ids.companyA, isActive: false }, { password: false });
    await insertUser({ email: 'Q343-Driver@SBT.test', firstName: 'Q343', lastName: 'Taker', role: 'parent', companyId: h.ids.companyB }, { password: false });
    expect(await storage.reactivateDriver(archived, h.ids.companyA)).toBeUndefined();
    const [row] = await h.db.select({ email: users.email, isActive: users.isActive }).from(users).where(eq(users.id, archived));
    expect(row.isActive).toBe(false);
    expect(row.email).toBe('q343-dRIVER@sbt.test_deleted_1700000000000');
  });

  it('reactivateDriver with a free address still restores it as stored (case kept) and activates', async () => {
    const archived = await insertUser({ email: 'Q343-Free@sbt.test_deleted_1700000000000', firstName: 'Q343', lastName: 'Free', role: 'driver', companyId: h.ids.companyA, isActive: false }, { password: false });
    const res = await storage.reactivateDriver(archived, h.ids.companyA);
    expect(res).toMatchObject({ id: archived, isActive: true, email: 'Q343-Free@sbt.test' });
  });
});
