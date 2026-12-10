// Q304: pull-to-refresh follow-ups (from shell-q297b-report). Pure helper
// tests (node, no DOM): a blocked start resets the strip, a start with the
// page already scrolled skips the ancestor walk, cancel resets to 0 / idle,
// and the strip is 40 px while refreshing.
import { describe, it, expect, vi } from 'vitest';
import {
  createPhaseTracker,
  createPullGesture,
  type OverflowOf,
  type PullState,
  type PullTargetNode,
} from '../client/src/hooks/pullToRefresh';
import { stripHeight } from '../client/src/hooks/use-pull-to-refresh';

function node(opts: { cls?: string[]; parent?: PullTargetNode | null } = {}): PullTargetNode {
  const cls = opts.cls ?? [];
  return { parentElement: opts.parent ?? null, scrollTop: 0, classList: { contains: (c) => cls.includes(c) } };
}
const visible: OverflowOf = () => 'visible';

describe('Q304 (1) a blocked start resets the strip', () => {
  it('a gesture left at 75 px (no touchend), then a new touch on the map → state back to 0 / idle (red if the reset is removed)', () => {
    const changes: PullState[] = [];
    const g = createPullGesture(() => Promise.resolve(), (s) => changes.push(s), undefined, visible);
    g.start(100, 100, 0, node());
    g.move(100, 175);
    expect(g.state()).toEqual({ distance: 75, ready: true, refreshing: false });
    g.start(100, 100, 0, node({ parent: node({ cls: ['leaflet-container'] }) }));
    expect(g.state()).toEqual({ distance: 0, ready: false, refreshing: false });
    expect(stripHeight(changes[changes.length - 1])).toBe(0);
    expect(g.end()).toBeNull(); // the blocked gesture can't refresh
  });
});

describe('Q304 (2) the page already scrolled → no ancestor walk', () => {
  it('start with scrollTop 300 never reads the target or its styles (red if the scrolled skip is removed)', () => {
    const overflowOf = vi.fn<OverflowOf>(() => 'visible');
    const contains = vi.fn(() => false);
    const target: PullTargetNode = { parentElement: node(), scrollTop: 0, classList: { contains } };
    const onRefresh = vi.fn();
    const g = createPullGesture(onRefresh, () => {}, undefined, overflowOf);
    g.start(100, 100, 300, target);
    expect(overflowOf).not.toHaveBeenCalled();
    expect(contains).not.toHaveBeenCalled();
    g.move(100, 250);
    expect(g.end()).toBeNull();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('at the top (scrollTop 0) the walk still runs', () => {
    const overflowOf = vi.fn<OverflowOf>(() => 'visible');
    const g = createPullGesture(() => Promise.resolve(), () => {}, undefined, overflowOf);
    g.start(100, 100, 0, node({ parent: node() }));
    expect(overflowOf).toHaveBeenCalled();
  });
});

describe('Q304 (3) cancel and the refreshing strip', () => {
  it('cancel() mid-pull → strip 0 px, phase idle', () => {
    const phases: string[] = [];
    const track = createPhaseTracker((p) => phases.push(p));
    let last: PullState = { distance: 0, ready: false, refreshing: false };
    const g = createPullGesture(() => Promise.resolve(), (s) => { last = s; track(s); }, undefined, visible);
    g.start(100, 100, 0, node());
    g.move(100, 190);
    expect(stripHeight(last)).toBe(45);
    g.cancel();
    expect(g.state()).toEqual({ distance: 0, ready: false, refreshing: false });
    expect(stripHeight(last)).toBe(0);
    expect(phases).toEqual(['ready', 'idle']); // one move straight past the threshold
  });

  it('while refreshing the strip is 40 px; after it settles, 0 px', async () => {
    let settle: () => void = () => {};
    let last: PullState = { distance: 0, ready: false, refreshing: false };
    const g = createPullGesture(() => new Promise<void>((r) => { settle = r; }), (s) => { last = s; }, undefined, visible);
    g.start(100, 100, 0, node());
    g.move(100, 190);
    const p = g.end();
    expect(last.refreshing).toBe(true);
    expect(stripHeight(last)).toBe(40);
    settle();
    await p;
    expect(stripHeight(last)).toBe(0);
  });
});
