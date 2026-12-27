// Q483 (LEAK-15): the Routes tab asks for each route's schools once. The
// Total Stops card (TotalStopsDisplay) used to fetch every route's schools a
// second time; now it reads React Query with RouteStopCount's key, so both
// share one answer per route.
//  - Source: TotalStopsDisplay has no fetch of its own, uses useQueries with
//    ["/api/routes", route.id, "schools"] (the same key as RouteStopCount),
//    and still shows "..." while loading.
//  - sumRouteSchoolCounts (between the Q483-sum markers, compiled with esbuild
//    and run here): the total of the schools replies; a failed route counts 0.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { transformSync } from 'esbuild';

const DASH = fs.readFileSync(path.join(__dirname, '..', 'client/src/pages/admin-dashboard.tsx'), 'utf8');

/** A top-level function's source: from its `function Name(` to the next top-level `function ` / `const ` / `// `. */
function topLevelFn(name: string): string {
  const start = DASH.indexOf(`\nfunction ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const rest = DASH.slice(start + 1);
  const next = rest.slice(1).search(/\n(function |const |export |\/\/ )/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

type Sum = (replies: { data?: unknown }[]) => number;
function loadSum(): Sum {
  const start = DASH.indexOf('// Q483-sum-start');
  const end = DASH.indexOf('// Q483-sum-end');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const js = transformSync(DASH.slice(start, end), { loader: 'ts', format: 'cjs' }).code;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function(`${js}\nreturn sumRouteSchoolCounts;`)() as Sum;
}

const KEY = 'queryKey: ["/api/routes", route.id, "schools"]';

describe('Q483 the Total Stops card shares the route-schools answers', () => {
  const card = topLevelFn('TotalStopsDisplay');
  const row = topLevelFn('RouteStopCount');

  it('the card has no fetch of its own (red if the own fetch comes back)', () => {
    expect(card).not.toMatch(/\bfetch\(/);
    expect(card).not.toMatch(/apiUrl\(/);
    expect(card).not.toMatch(/useEffect|AbortController|setTotalStops/);
  });

  it("the card uses useQueries with RouteStopCount's key (red if the card gets its own key)", () => {
    expect(card).toContain('useQueries({');
    expect(card).toContain(KEY);
    expect(row).toContain('queryKey: ["/api/routes", routeId, "schools"]');
    // Same shape: the same three parts, the id in the middle.
    const cardKey = card.match(/queryKey: \[([^\]]+)\]/)![1].split(',').map((p) => p.trim());
    const rowKey = row.match(/queryKey: \[([^\]]+)\]/)![1].split(',').map((p) => p.trim());
    expect(cardKey[0]).toBe(rowKey[0]);
    expect(cardKey[2]).toBe(rowKey[2]);
    expect(cardKey).toHaveLength(3);
    expect(rowKey).toHaveLength(3);
  });

  it('both ask with retry: false, so a failed route answers once and counts 0', () => {
    expect(card).toMatch(/retry: false/);
    expect(row).toMatch(/retry: false/);
  });

  it('the loading look stays: "..." while any route is still pending', () => {
    expect(card).toContain('const isLoading = replies.some((r) => r.isPending);');
    expect(card).toContain('{isLoading ? "..." : totalStops}');
    expect(card).toContain('const totalStops = sumRouteSchoolCounts(replies);');
  });
});

describe('Q483 sumRouteSchoolCounts', () => {
  const sum = loadSum();
  it('adds each route\'s schools', () => {
    expect(sum([{ data: [1, 2] }, { data: [1] }, { data: [] }])).toBe(3);
  });
  it('a failed route (no data, an error body, null) counts 0', () => {
    expect(sum([{ data: [1, 2, 3] }, {}, { data: { message: 'Failed' } }, { data: null }])).toBe(3);
  });
  it('no routes → 0', () => {
    expect(sum([])).toBe(0);
  });
});
