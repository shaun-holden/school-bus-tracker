// Q472: every new password goes through hashPassword (bcrypt cost 12): the
// driver/staff invite setup and the business sign-up no longer hash with cost
// 10. Passwords stored today at cost 10 still sign in (no rehash). The dummy
// hash of the sign-up's constant-time compare is cost 12 too. Real HTTP +
// real Postgres; made-up passwords only. Each title names what turns it red.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { passwordCredentials, users } from '@shared/schema';
import { storage } from '../../server/storage';
import { useIntegrationHarness } from './harness';

const h = useIntegrationHarness();

const COST_12 = /^\$2[aby]\$12\$/;
const hashOf = async (userId: string) => (await h.db.select().from(passwordCredentials).where(eq(passwordCredentials.userId, userId)))[0]?.passwordHash ?? '';
let parentAHashBefore = '';

beforeAll(async () => {
  parentAHashBefore = await hashOf(h.ids.parentA);
  expect(parentAHashBefore).not.toBe('');
});

afterAll(async () => {
  await h.db.update(passwordCredentials).set({ passwordHash: parentAHashBefore }).where(eq(passwordCredentials.userId, h.ids.parentA));
});

describe('Q472 new passwords are cost 12', () => {
  it('an invite setup stores a cost-12 hash, and that password signs in (red if the invite setup hashes with cost 10)', async () => {
    const [d] = await h.db.select().from(users).where(eq(users.id, h.ids.driverA2));
    expect(await hashOf(h.ids.driverA2)).toBe(''); // no password yet in the seed
    const email = d.email ?? '';
    const raw = `q472-invite-${crypto.randomUUID()}`;
    await storage.createDriverInvitation(h.ids.driverA2, email, h.ids.companyA, crypto.createHash('sha256').update(raw).digest('hex'), new Date(Date.now() + 3_600_000));
    const password = 'Q472-made-up-pass-1';
    expect((await h.anon().post('/api/driver-invitation/complete').send({ token: raw, password })).status).toBe(200);
    expect(await hashOf(h.ids.driverA2)).toMatch(COST_12);
    expect((await h.loginAttempt(email, password)).status).toBe(200);
  });

  it('a business sign-up stores a cost-12 hash, and that password signs in (red if the sign-up hashes with cost 10)', async () => {
    const email = 'q472-owner@sbt.test';
    const password = 'Q472-made-up-pass-2';
    const res = await h.anon().post('/api/business/register').send({
      companyName: 'Q472 School', companySlug: `q472-${crypto.randomUUID().slice(0, 8)}`, email, password, firstName: 'Q472', lastName: 'Owner',
    });
    expect([200, 201]).toContain(res.status);
    const [u] = await h.db.select().from(users).where(eq(users.email, email));
    expect(await hashOf(u.id)).toMatch(COST_12);
    expect((await h.loginAttempt(email, password)).status).toBe(200);
  });
});

describe('Q472 existing passwords keep working', () => {
  it('a user whose stored hash is cost 10 still signs in, and the hash is not rewritten', async () => {
    const password = 'Q472-made-up-pass-3';
    const old = await bcrypt.hash(password, 10);
    await h.db.update(passwordCredentials).set({ passwordHash: old }).where(eq(passwordCredentials.userId, h.ids.parentA));
    expect((await h.loginAttempt('parent-a@sbt.test', password)).status).toBe(200);
    expect(await hashOf(h.ids.parentA)).toBe(old);
  });
});

describe('Q472 the sign-up dummy hash', () => {
  it('BUSINESS_REGISTER_DUMMY_HASH in server/routes.ts is a cost-12 bcrypt hash', () => {
    const src = readFileSync(path.join(__dirname, '../../server/routes.ts'), 'utf8');
    const m = src.match(/BUSINESS_REGISTER_DUMMY_HASH = '([^']+)'/);
    expect(m?.[1]).toMatch(COST_12);
    expect(m?.[1]).toHaveLength(60);
  });
});
