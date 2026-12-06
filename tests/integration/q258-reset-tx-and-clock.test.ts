// Q258: two gaps in the Q255 reset tests.
// (1) resetPasswordAndEndSessions must hand its transaction to
//     deleteSessionsForUser; without it the delete defaults to the global db and
//     runs outside the transaction, and every other test stays green.
// (2) The expiry check must use the app clock (a bound JS Date), never the
//     database clock (now() / CURRENT_TIMESTAMP): password_reset_expires is a
//     plain timestamp holding UTC wall time, so the database clock compares it
//     in the session TimeZone. CI's Postgres runs on UTC, where both clocks give
//     the same answer, so a plain behaviour test can't tell them apart there.
//     Test 2 is a source guard for that reason; test 3 is a behaviour test that
//     moves the TimeZone of ONLY the one transaction under test (SET LOCAL ends
//     with that transaction; no database, role or pool setting is changed).
//
// Storage level only: no reset-password HTTP requests, no logins.
import { describe, it, expect, vi } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';
import { eq, sql } from 'drizzle-orm';
import { passwordCredentials } from '@shared/schema';
import { db } from '../../server/db';
import { storage } from '../../server/storage';
import { useIntegrationHarness } from './harness';
import { SEED_PASSWORD } from './seed';

const h = useIntegrationHarness();
const HOUR = 60 * 60 * 1000;
const sha = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex');
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const credsOf = async (id: string) =>
  (await h.db.select().from(passwordCredentials).where(eq(passwordCredentials.userId, id)))[0];

describe('Q258 the reset transaction and the app clock', () => {
  it('the session delete gets the transaction, not the global db (red if this.deleteSessionsForUser(userId, tx) drops tx)', async () => {
    const id = h.ids.parentA;
    const tokenHash = sha('q258-t1-token-0001');
    await storage.setPasswordResetToken(id, tokenHash, new Date(Date.now() + HOUR));

    const spy = vi.spyOn(storage, 'deleteSessionsForUser'); // pass-through
    try {
      expect(await storage.resetPasswordAndEndSessions(id, await bcrypt.hash('Q258-Pass-111', 4), tokenHash)).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
      const [userArg, executor] = spy.mock.calls[0];
      expect(userArg).toBe(id);
      expect(executor).toBeDefined();
      expect(executor).not.toBe(db);
    } finally {
      spy.mockRestore();
    }
  });

  it('source guard: the resetPasswordAndEndSessions body uses new Date() and no now() / CURRENT_TIMESTAMP (red if the expiry check switches to the database clock)', () => {
    // A text check because CI's database is UTC, where now() and a bound Date
    // agree (test 3 below shows the difference by moving one transaction's zone).
    const here = path.dirname(fileURLToPath(import.meta.url));
    const source = fs.readFileSync(path.resolve(here, '../../server/storage.ts'), 'utf-8');
    const start = source.indexOf('async resetPasswordAndEndSessions(');
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = source.slice(start + 1);
    const next = rest.search(/\n  async \w+\(/);
    expect(next).toBeGreaterThan(0);
    const body = rest.slice(0, next);

    expect(body).toMatch(/gt\(\s*passwordCredentials\.passwordResetExpires\s*,\s*new Date\(\)\s*\)/);
    expect(body).not.toMatch(/now\s*\(\s*\)/i);
    expect(body).not.toMatch(/CURRENT_TIMESTAMP/i);
  });

  it('behaviour: a token expired 1 minute ago stays expired even when the transaction\'s TimeZone is UTC-12 (red if the expiry is compared with now() / CURRENT_TIMESTAMP)', async () => {
    const id = h.ids.adminA;
    const tokenHash = sha('q258-t3-expired-0001');
    await storage.setPasswordResetToken(id, tokenHash, new Date(Date.now() - 60 * 1000));

    // Wrap ONLY the next db.transaction call: move that transaction's TimeZone
    // (SET LOCAL ends with the transaction), then run the real callback.
    const realTransaction = db.transaction.bind(db);
    const seen: { baseZone?: string; zone?: string; dbClockSaysLive?: boolean; pid?: number } = {};
    const spy = vi.spyOn(db, 'transaction').mockImplementationOnce(((cb: (tx: Tx) => Promise<unknown>) =>
      realTransaction(async (tx) => {
        seen.pid = ((await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0] as { pid: number }).pid;
        seen.baseZone = ((await tx.execute(sql`SHOW TimeZone`)).rows[0] as { TimeZone: string }).TimeZone;
        await tx.execute(sql`SET LOCAL TIME ZONE 'Etc/GMT+12'`);
        seen.zone = ((await tx.execute(sql`SHOW TimeZone`)).rows[0] as { TimeZone: string }).TimeZone;
        // Sensitivity check: in this zone the database clock thinks the token is live.
        seen.dbClockSaysLive = ((await tx.execute(
          sql`SELECT (${passwordCredentials.passwordResetExpires} > now()) AS live FROM ${passwordCredentials} WHERE ${passwordCredentials.userId} = ${id}`,
        )).rows[0] as { live: boolean }).live;
        return cb(tx);
      })) as typeof db.transaction);
    try {
      const ok = await storage.resetPasswordAndEndSessions(id, await bcrypt.hash('Q258-Expired-33', 4), tokenHash);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(seen.zone).toBe('Etc/GMT+12');
      expect(seen.dbClockSaysLive).toBe(true);
      expect(ok).toBe(false);
    } finally {
      spy.mockRestore();
    }
    const creds = await credsOf(id);
    expect(await bcrypt.compare(SEED_PASSWORD, creds.passwordHash)).toBe(true);
    expect(creds.passwordResetToken).toBe(tokenHash);

    // Q260b: the zone change did not outlive that transaction, checked on the
    // SAME backend connection (by pg_backend_pid), not whichever pooled
    // connection comes next. After the commit that connection is idle in the
    // pool; checking out every idle client (plain pool.connect(), no pool
    // setting touched) reaches it, and its TimeZone must be back to the zone it
    // had before SET LOCAL. This proves SET LOCAL ended with the transaction and
    // left nothing behind for the next test that gets this connection.
    expect(seen.pid).toBeTypeOf('number');
    expect(seen.baseZone).toBeDefined();
    expect(seen.baseZone).not.toBe('Etc/GMT+12');
    const idle = h.pool.idleCount;
    const clients = [];
    try {
      for (let i = 0; i < idle; i++) clients.push(await h.pool.connect());
      let zoneOnSameBackend: string | undefined;
      for (const c of clients) {
        const pid = (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
        if (pid === seen.pid) zoneOnSameBackend = (await c.query('SHOW TimeZone')).rows[0].TimeZone as string;
      }
      // Q262: say "not found" only when the backend really wasn't found.
      const label = zoneOnSameBackend === undefined
        ? `backend ${seen.pid} not found among ${idle} idle pooled connections`
        : `TimeZone on backend ${seen.pid} after the transaction`;
      expect(zoneOnSameBackend, label).toBe(seen.baseZone);
    } finally {
      for (const c of clients) c.release();
    }
  });
});
