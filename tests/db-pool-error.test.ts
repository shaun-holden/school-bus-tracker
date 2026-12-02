// Q83 (N-10): server/db.ts gives the pg pool an 'error' listener (an idle
// connection that drops must not exit the process) that logs the pg code
// only, and a 10 s connectionTimeoutMillis. Unit test: the database address is
// stubbed with a local _test value and nothing ever connects (pg.Pool is lazy).
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

type PoolLike = { emit: (ev: string, ...args: unknown[]) => boolean; options: { connectionTimeoutMillis?: number }; end: () => Promise<void> };
let pool: PoolLike;

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://localhost:1/q83_pool_unit_test');
  ({ pool } = (await import('../server/db')) as unknown as { pool: PoolLike });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await pool.end();
});

describe('server/db.ts pool', () => {
  it("pool.on('error', …): an idle-connection error doesn't throw and logs the code only", () => {
    const secret = 'q83-made-up-secret-7f3a';
    const err = Object.assign(new Error(`terminating connection; password=${secret} host=db.internal`), { code: '57P01' });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => pool.emit('error', err)).not.toThrow();
      expect(spy).toHaveBeenCalledTimes(1);
      const logged = spy.mock.calls[0].map((a) => (typeof a === 'string' ? a : JSON.stringify(a) ?? String(a))).join(' ');
      expect(logged).toContain('57P01');
      expect(logged).not.toContain(secret);
      expect(logged).not.toContain('terminating connection');
      expect(logged).not.toContain('db.internal');
    } finally {
      spy.mockRestore();
    }
  });

  it("an error without a pg code logs 'unknown'", () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => pool.emit('error', new Error('q83 no code here'))).not.toThrow();
      expect(spy).toHaveBeenCalledTimes(1);
      const logged = spy.mock.calls[0].join(' ');
      expect(logged).toContain('unknown');
      expect(logged).not.toContain('q83 no code here');
    } finally {
      spy.mockRestore();
    }
  });

  it('connectionTimeoutMillis is 10000 on the pool options', () => {
    expect(pool.options.connectionTimeoutMillis).toBe(10000);
  });
});
