// Q290: every advisory lock in server/storage.ts uses a prefixed key
// (`visit:`, `att:`, `stop:`, `link-code-regenerate:`, `device-token:`), so
// two unrelated writes never share a hash key. Source pins (Postgres locks
// can't be observed from a unit test).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = readFileSync(resolve(__dirname, '../server/storage.ts'), 'utf8');

describe('Q290 advisory-lock keys', () => {
  it('registerDeviceToken locks `device-token:${token}`, never the raw token (red if the prefix is removed)', () => {
    const start = src.indexOf('async registerDeviceToken(');
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, src.indexOf('\n  async ', start + 1));
    expect(body).toContain('const lockKey = `device-token:${token}`;');
    expect(body).toContain('pg_advisory_xact_lock(hashtext(${lockKey}))');
    expect(src).not.toMatch(/hashtext\(\$\{token\}\)/);
  });

  it('every pg_advisory_xact_lock in storage.ts hashes a lockKey, and every lockKey starts with a `name:` prefix', () => {
    const locks = src.match(/pg_advisory_xact_lock\(hashtext\(\$\{[^}]+\}\)\)/g) ?? [];
    expect(locks.length).toBeGreaterThanOrEqual(5);
    for (const l of locks) expect(l).toBe('pg_advisory_xact_lock(hashtext(${lockKey}))');
    const keys = src.match(/const lockKey = `[^`]*`/g) ?? [];
    expect(keys.length).toBe(locks.length);
    for (const k of keys) expect(k, k).toMatch(/^const lockKey = `[a-z-]+:/);
  });
});
