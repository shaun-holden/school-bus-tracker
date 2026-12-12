// Q335: 60 s in-memory cache for the public plans list (server/plansCache.ts),
// plus a source check that GET /api/subscription-plans logs no error message.
// Unit only: no DB, no network; fake clock and fake fetch.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { createPlansCache, PLANS_CACHE_TTL_MS, getCachedPlans, resetPlansCacheForTests } from '../server/plansCache';

type Plan = { id: string };
const PLANS: Plan[] = [{ id: 'price_a' }, { id: 'price_b' }, { id: 'price_c' }];

function setup() {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms: number) => { t += ms; } };
  const cache = createPlansCache<Plan>(clock.now);
  return { clock, cache };
}

describe('Q335 plans cache', () => {
  it('TTL is 60 seconds', () => {
    expect(PLANS_CACHE_TTL_MS).toBe(60_000);
  });

  it('second call within 60 s → one fetch; after 60 s → fetched again (red if the TTL check "now() - entry.at < ttlMs" is removed or the entry is not kept)', async () => {
    const { clock, cache } = setup();
    const fetchPlans = vi.fn(async () => PLANS);
    expect(await cache.get(fetchPlans)).toEqual(PLANS);
    clock.advance(59_999);
    expect(await cache.get(fetchPlans)).toEqual(PLANS);
    expect(fetchPlans).toHaveBeenCalledTimes(1);
    clock.advance(1);
    expect(await cache.get(fetchPlans)).toEqual(PLANS);
    expect(fetchPlans).toHaveBeenCalledTimes(2);
  });

  it('an empty list is not cached: the next call fetches again (red if "plans.length > 0" is removed)', async () => {
    const { cache } = setup();
    const fetchPlans = vi.fn<() => Promise<Plan[]>>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(PLANS);
    expect(await cache.get(fetchPlans)).toEqual([]);
    expect(await cache.get(fetchPlans)).toEqual(PLANS);
    expect(fetchPlans).toHaveBeenCalledTimes(2);
  });

  it('a rejected fetch is re-thrown and not cached: the next call fetches again (red if the "finally { inFlight = null }" clear is removed)', async () => {
    const { cache } = setup();
    const boom = Object.assign(new Error('billing down'), { code: 'api_error' });
    const fetchPlans = vi.fn<() => Promise<Plan[]>>()
      .mockRejectedValueOnce(boom)
      .mockResolvedValueOnce(PLANS);
    await expect(cache.get(fetchPlans)).rejects.toBe(boom);
    expect(await cache.get(fetchPlans)).toEqual(PLANS);
    expect(fetchPlans).toHaveBeenCalledTimes(2);
  });

  it('Q339: a fetch that throws synchronously rejects, is not cached, and the next call fetches again (red if the try/catch around the fetch call is dropped)', async () => {
    const { cache } = setup();
    const boom = new Error('sync boom');
    const fetchPlans = vi.fn<() => Promise<Plan[]>>()
      .mockImplementationOnce(() => { throw boom; })
      .mockResolvedValueOnce(PLANS);
    await expect(cache.get(fetchPlans)).rejects.toBe(boom);
    expect(await cache.get(fetchPlans)).toEqual(PLANS);
    expect(fetchPlans).toHaveBeenCalledTimes(2);
  });

  it('two concurrent calls → one fetch, same result (red if the single-flight "if (inFlight) return inFlight" is removed)', async () => {
    const { cache } = setup();
    const releases: Array<(p: Plan[]) => void> = [];
    const fetchPlans = vi.fn(() => new Promise<Plan[]>((r) => { releases.push(r); }));
    const a = cache.get(fetchPlans);
    const b = cache.get(fetchPlans);
    releases.forEach((r) => r(PLANS));
    expect(await a).toEqual(PLANS);
    expect(await b).toEqual(PLANS);
    expect(fetchPlans).toHaveBeenCalledTimes(1);
  });

  it('concurrent callers of a failing fetch all get the error, and one fetch ran', async () => {
    const { cache } = setup();
    const fails: Array<(e: unknown) => void> = [];
    const fetchPlans = vi.fn(() => new Promise<Plan[]>((_, rej) => { fails.push(rej); }));
    const a = cache.get(fetchPlans);
    const b = cache.get(fetchPlans);
    const err = new Error('x');
    fails.forEach((f) => f(err));
    await expect(a).rejects.toBe(err);
    await expect(b).rejects.toBe(err);
    expect(fetchPlans).toHaveBeenCalledTimes(1);
  });

  it('Q343: a caller that changes the result cannot change it for the next caller (red if the Object.freeze on the shared array is removed)', async () => {
    const { cache } = setup();
    const fetchPlans = vi.fn(async () => [{ id: 'price_a' }, { id: 'price_b' }] as Plan[]);
    const first = await cache.get(fetchPlans);
    try { first.push({ id: 'evil' }); } catch { /* frozen: refused */ }
    try { first[0] = { id: 'swapped' }; } catch { /* frozen: refused */ }
    try { first.length = 0; } catch { /* frozen: refused */ }
    const second = await cache.get(fetchPlans);
    expect(fetchPlans).toHaveBeenCalledTimes(1);
    expect(second).toEqual([{ id: 'price_a' }, { id: 'price_b' }]);
    expect(Object.isFrozen(second)).toBe(true);
  });

  it('reset during a fetch: that fetch does not fill the cache', async () => {
    const { cache } = setup();
    let release!: (p: Plan[]) => void;
    const slow = vi.fn(() => new Promise<Plan[]>((r) => { release = r; }));
    const a = cache.get(slow);
    cache.reset();
    release([{ id: 'old' }]);
    expect(await a).toEqual([{ id: 'old' }]);
    const fresh = vi.fn(async () => PLANS);
    expect(await cache.get(fresh)).toEqual(PLANS);
    expect(fresh).toHaveBeenCalledTimes(1);
  });

  it('the shared cache (route) keeps one entry; resetPlansCacheForTests clears it', async () => {
    resetPlansCacheForTests();
    const fetchPlans = vi.fn(async () => PLANS);
    await getCachedPlans(fetchPlans);
    await getCachedPlans(fetchPlans);
    expect(fetchPlans).toHaveBeenCalledTimes(1);
    resetPlansCacheForTests();
    await getCachedPlans(fetchPlans);
    expect(fetchPlans).toHaveBeenCalledTimes(2);
    resetPlansCacheForTests();
  });
});

describe('Q335 GET /api/subscription-plans source', () => {
  const src = readFileSync(resolve(__dirname, '../server/routes.ts'), 'utf8');
  const start = src.indexOf("app.get('/api/subscription-plans'");
  const end = src.indexOf('app.get(', start + 1);
  const handler = src.slice(start, end);

  it('the handler goes through the plans cache', () => {
    expect(start).toBeGreaterThan(-1);
    expect(handler).toContain('getCachedPlans(');
  });

  it('the catch logs name, type and code only, never message (red if "message: e?.message" is put back)', () => {
    const catchPart = handler.slice(handler.indexOf('} catch ('));
    const logCall = catchPart.slice(catchPart.indexOf('console.error('), catchPart.indexOf(');', catchPart.indexOf('console.error(')));
    expect(logCall).toContain('name: e?.name');
    expect(logCall).toContain('type: e?.type');
    expect(logCall).toContain('code: e?.code');
    expect(logCall).not.toMatch(/message/);
    expect(catchPart).not.toMatch(/e\?\.message|error\.message|err\.message/);
  });
});
