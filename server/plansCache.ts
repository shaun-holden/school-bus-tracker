// Q335: short in-memory cache for the public plans list
// (GET /api/subscription-plans). Pure: the caller gives the fetch function,
// the clock is injected, so it is unit-testable without the network.
//
// - One shared entry per cache (the list is the same for everyone).
// - A non-empty list is kept for `ttlMs` (60 s by default).
// - An empty list is never kept, and an error is never kept (re-thrown), so
//   plans appear at the next call after an account switch or a seed, and a
//   failed call does not stick.
// - Single flight: while a fetch runs, other callers await the same promise.

export const PLANS_CACHE_TTL_MS = 60_000;

export interface PlansCache<T> {
  get(fetchPlans: () => Promise<T[]>): Promise<T[]>;
  reset(): void;
}

export function createPlansCache<T>(
  now: () => number = Date.now,
  ttlMs: number = PLANS_CACHE_TTL_MS,
): PlansCache<T> {
  let entry: { plans: T[]; at: number } | null = null;
  let inFlight: Promise<T[]> | null = null;
  // A reset while a fetch runs must stop that fetch from filling the cache.
  let generation = 0;

  return {
    get(fetchPlans) {
      if (entry && now() - entry.at < ttlMs) return Promise.resolve(entry.plans);
      if (inFlight) return inFlight;

      const gen = generation;
      // Q339: a fetch that throws synchronously becomes a rejected promise.
      // Called before the async body, so the body's first await always
      // yields and its `finally` runs after `inFlight = run` below (else a
      // sync throw cleared inFlight first and the rejection stayed cached).
      let pending: Promise<T[]>;
      try {
        pending = Promise.resolve(fetchPlans());
      } catch (err) {
        pending = Promise.reject(err);
      }
      const run = (async () => {
        try {
          // Q343: every caller gets this same array, so freeze it: no caller
          // can add, remove or replace plans for the others.
          const plans = Object.freeze(await pending) as T[];
          if (gen === generation && plans.length > 0) {
            entry = { plans, at: now() };
          }
          return plans;
        } finally {
          if (gen === generation) inFlight = null;
        }
      })();
      inFlight = run;
      return run;
    },
    reset() {
      generation += 1;
      entry = null;
      inFlight = null;
    },
  };
}

// The one shared cache the route uses (one entry per process).
const sharedPlansCache = createPlansCache<unknown>();

export function getCachedPlans<T>(fetchPlans: () => Promise<T[]>): Promise<T[]> {
  return sharedPlansCache.get(fetchPlans as () => Promise<unknown[]>) as Promise<T[]>;
}

// Test-only: clears the shared cache between tests that change the mocked list.
export function resetPlansCacheForTests(): void {
  sharedPlansCache.reset();
}
