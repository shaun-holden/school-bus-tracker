// Q297b: pull-to-refresh follow-up (reader-check-q297 I1 + I2).
// I2: a touch starting on the bus map or inside an inner scroller that isn't at
//     its own top is not a pull (pure rule: pullBlockedByTarget, used by the
//     gesture's start).
// I1: a pull never re-renders ParentDashboard per move. The suite runs in node
//     with no DOM or React renderer (no jsdom / test renderer installed), so the
//     render count is measured where React state is set (the phase tracker the
//     hook feeds setState from), and the page wiring is pinned by source.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createPhaseTracker,
  createPullGesture,
  pullBlockedByTarget,
  type OverflowOf,
  type PullTargetNode,
} from '../client/src/hooks/pullToRefresh';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

type FakeNode = PullTargetNode & { overflowY?: string };
function node(opts: { cls?: string[]; overflowY?: string; scrollTop?: number; radix?: boolean; parent?: FakeNode | null } = {}): FakeNode {
  const cls = opts.cls ?? [];
  return {
    parentElement: opts.parent ?? null,
    scrollTop: opts.scrollTop ?? 0,
    overflowY: opts.overflowY ?? 'visible',
    classList: { contains: (c: string) => cls.includes(c) },
    hasAttribute: (a: string) => a === 'data-radix-scroll-area-viewport' && opts.radix === true,
  };
}
const overflowOf: OverflowOf = (el) => (el as FakeNode).overflowY ?? '';

/** One full pull from the page top (scrollTop 0): 10 moves, 100 px down, release. */
function pull(target: PullTargetNode | null) {
  const onRefresh = vi.fn(() => Promise.resolve());
  const g = createPullGesture(onRefresh, () => {}, undefined, overflowOf);
  g.start(100, 100, 0, target);
  for (let i = 1; i <= 10; i++) g.move(100, 100 + i * 10);
  const p = g.end();
  return { onRefresh, p };
}

describe('Q297b (1) a touch that starts on the bus map is not a pull', () => {
  it('touch inside .leaflet-container (a map tile two levels down) → no refresh (red if the leaflet check is dropped)', () => {
    const page = node();
    const map = node({ cls: ['leaflet-container'], parent: page });
    const tile = node({ parent: node({ parent: map }) });
    expect(pullBlockedByTarget(tile, overflowOf)).toBe(true);
    const { onRefresh, p } = pull(tile);
    expect(p).toBeNull();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('the same pull starting on plain page content → refresh', async () => {
    const { onRefresh, p } = pull(node({ parent: node() }));
    expect(p).not.toBeNull();
    await p;
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});

describe('Q297b (2) a touch inside an inner scroller only counts when that scroller is at its top', () => {
  for (const kind of ['overflow-y auto', 'overflow-y scroll', 'Radix ScrollArea viewport'] as const) {
    const make = (scrollTop: number) => {
      const page = node();
      const scroller =
        kind === 'Radix ScrollArea viewport'
          ? node({ radix: true, scrollTop, parent: page })
          : node({ overflowY: kind.endsWith('auto') ? 'auto' : 'scroll', scrollTop, parent: page });
      return node({ parent: node({ parent: scroller }) }); // a row inside the list
    };

    it(`${kind} at scrollTop 50 → no refresh (red if the inner-scroller check is dropped)`, () => {
      expect(pullBlockedByTarget(make(50), overflowOf)).toBe(true);
      const { onRefresh, p } = pull(make(50));
      expect(p).toBeNull();
      expect(onRefresh).not.toHaveBeenCalled();
    });

    it(`${kind} at scrollTop 0 → refresh allowed`, async () => {
      expect(pullBlockedByTarget(make(0), overflowOf)).toBe(false);
      const { onRefresh, p } = pull(make(0));
      await p;
      expect(onRefresh).toHaveBeenCalledTimes(1);
    });
  }

  it('a scrolled element that is not a scroller (overflow visible) does not block', () => {
    expect(pullBlockedByTarget(node({ scrollTop: 50, parent: node() }), overflowOf)).toBe(false);
  });

  it('no target (not an Element) behaves as before: the page rule alone decides', () => {
    expect(pullBlockedByTarget(null, overflowOf)).toBe(false);
  });
});

describe('Q297b (3) no re-render per move', () => {
  it('10 touchmoves during one pull + release → React state set at most 3 times (pulling, ready, refreshing)', async () => {
    const renders = vi.fn();
    const heights: number[] = [];
    const track = createPhaseTracker(renders);
    const g = createPullGesture(
      () => Promise.resolve(),
      (s) => {
        heights.push(s.distance); // the strip height path (a ref in the hook, no render)
        track(s);
      },
      undefined,
      overflowOf,
    );
    g.start(100, 100, 0, node());
    for (let i = 1; i <= 10; i++) g.move(100, 100 + i * 10);
    expect(heights).toHaveLength(10); // every move still moves the strip
    const p = g.end();
    expect(renders.mock.calls.map((c) => c[0])).toEqual(['pulling', 'ready', 'refreshing']);
    expect(renders.mock.calls.length).toBeLessThanOrEqual(3);
    await p;
    expect(renders).toHaveBeenLastCalledWith('idle'); // settle
  });

  const page = read('client/src/pages/parent-dashboard.tsx');
  const hook = read('client/src/hooks/use-pull-to-refresh.ts');
  const indicator = read('client/src/components/parent/PullToRefreshIndicator.tsx');

  it('ParentDashboard holds no pull state (red if the per-move setState goes back into the page)', () => {
    expect(page).not.toContain('usePullToRefresh');
    expect(page).not.toMatch(/\bpull\.(distance|ready|refreshing)\b/);
    // Q304: narrowed to the pull state, so unrelated page state stays allowed:
    // no state named for a pull, and no touch listeners in the page.
    expect(page).not.toMatch(/const\s*\[\s*\w*(pull|distance|refresh)\w*\s*,\s*\w+\s*\]\s*=\s*useState/i);
    expect(page).not.toMatch(/touch(start|move|end|cancel)/);
    expect(page).toContain('<PullToRefreshIndicator onRefresh={refreshPage} />');
  });

  it('the hook keeps only the phase in React state; the strip height goes through the ref', () => {
    expect(hook).toContain('useState<PullPhase>("idle")');
    expect(hook.match(/useState\b/g)).toHaveLength(2); // the import + the phase
    expect(hook).toContain('createPhaseTracker(setPhase)');
    expect(hook).toContain('stripRef.current.style.height');
    expect(hook).toContain('gesture.start(t.clientX, t.clientY, pageScrollTop(), e.target instanceof Element ? e.target : null)');
    expect(indicator).not.toMatch(/useState\b/);
    expect(indicator).toContain('ref={stripRef}');
  });
});
