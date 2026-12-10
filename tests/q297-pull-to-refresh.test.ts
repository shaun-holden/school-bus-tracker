// Q297: pull-to-refresh on the parent dashboard. The gesture rules are the
// pure helper client/src/hooks/pullToRefresh.ts (tested here directly). The
// suite renders no pages (node environment, .ts tests only), so the hook and
// the page wiring are pinned by source checks (the Q246 / Q286 style).
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createPullGesture, pullDistance, shouldRefresh, PULL_THRESHOLD_PX, type PullStart } from '../client/src/hooks/pullToRefresh';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const TOP: PullStart = { x: 100, y: 100, scrollTop: 0 };

describe('Q297 (1) gesture rules (shouldRefresh)', () => {
  it('a pull of 80 px down from scrollTop 0 → refresh', () => {
    expect(shouldRefresh(TOP, 100, 180)).toBe(true);
  });

  it('a pull of 40 px → no refresh (red if the threshold drops to 0)', () => {
    expect(shouldRefresh(TOP, 100, 140)).toBe(false);
    expect(PULL_THRESHOLD_PX).toBe(70);
  });

  it('a pull of 80 px that starts at scrollTop 200 → no refresh (red if the scrollTop-0 condition is dropped)', () => {
    expect(shouldRefresh({ ...TOP, scrollTop: 200 }, 100, 180)).toBe(false);
  });

  it('a negative scrollTop (iOS bounce at the top) still counts as the top', () => {
    expect(shouldRefresh({ ...TOP, scrollTop: -12 }, 100, 180)).toBe(true);
  });

  it('a mostly-horizontal swipe (dx 150, dy 80) → no refresh', () => {
    expect(shouldRefresh(TOP, 250, 180)).toBe(false);
  });

  it('an upward move or no start → no refresh, distance 0', () => {
    expect(shouldRefresh(TOP, 100, 20)).toBe(false);
    expect(shouldRefresh(null, 100, 180)).toBe(false);
    expect(pullDistance(TOP, 100, 20)).toBe(0);
    expect(pullDistance(TOP, 100, 150)).toBe(50);
  });
});

describe('Q297 (3) one refresh per pull (createPullGesture)', () => {
  it('many moves past the threshold, then release → onRefresh once, on release only (red if it runs on a move)', async () => {
    const onRefresh = vi.fn(() => Promise.resolve());
    const g = createPullGesture(onRefresh);
    g.start(100, 100, 0);
    for (let y = 110; y <= 220; y += 10) g.move(100, y);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(g.state().ready).toBe(true);
    const p = g.end();
    expect(p).not.toBeNull();
    await p;
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(g.end()).toBeNull(); // a second touchend for the same gesture does nothing
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('the spinner (refreshing) stays until the refetch settles; a new pull meanwhile is ignored', async () => {
    let settle: () => void = () => {};
    const onRefresh = vi.fn(() => new Promise<void>((r) => { settle = r; }));
    const g = createPullGesture(onRefresh);
    g.start(100, 100, 0);
    g.move(100, 190);
    const p = g.end();
    expect(g.state().refreshing).toBe(true);
    g.start(100, 100, 0);
    g.move(100, 200);
    expect(g.end()).toBeNull();
    settle();
    await p;
    expect(g.state().refreshing).toBe(false);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('a failed refetch still ends the spinner', async () => {
    const g = createPullGesture(() => Promise.reject(new Error('offline')));
    g.start(100, 100, 0);
    g.move(100, 190);
    await g.end();
    expect(g.state().refreshing).toBe(false);
  });

  it('a short pull or a pull from below the top → release refreshes nothing', () => {
    const onRefresh = vi.fn();
    const g = createPullGesture(onRefresh);
    g.start(100, 100, 0);
    g.move(100, 130);
    expect(g.end()).toBeNull();
    g.start(100, 100, 300);
    g.move(100, 250);
    expect(g.end()).toBeNull();
    expect(onRefresh).not.toHaveBeenCalled();
  });
});

describe('Q297 (2) hook and page wiring (source pins: the suite renders no pages)', () => {
  const hook = read('client/src/hooks/use-pull-to-refresh.ts');
  const page = read('client/src/pages/parent-dashboard.tsx');
  const indicator = read('client/src/components/parent/PullToRefreshIndicator.tsx');

  it('the hook listens to touch events only (no mouse/pointer: desktop does nothing), all passive, and removes them on unmount', () => {
    for (const ev of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
      expect(hook).toContain(`window.addEventListener("${ev}"`);
      expect(hook).toContain(`window.removeEventListener("${ev}"`);
    }
    expect(hook).toMatch(/\{ passive: true \}/);
    expect(hook).not.toMatch(/addEventListener\("(mouse|pointer)/);
    expect(hook.match(/addEventListener\(/g)).toHaveLength(4);
    expect(hook).toContain('createPullGesture(');
  });

  it('the parent dashboard refetches its active queries on a pull and shows the indicator (Q297b: through PullToRefreshIndicator)', () => {
    expect(page).toContain("const refreshPage = () => queryClient.refetchQueries({ type: 'active' });");
    // Q304: declared below the last import line.
    expect(page.indexOf('const refreshPage')).toBeGreaterThan(page.lastIndexOf('\nimport '));
    expect(page).toContain('<PullToRefreshIndicator onRefresh={refreshPage} />');
    expect(indicator).toContain('usePullToRefresh(onRefresh, stripRef)');
    expect(indicator).toContain('data-testid="pull-to-refresh-indicator"');
    expect(indicator).toContain('Release to refresh');
  });

  it('only the parent dashboard uses it for now', () => {
    for (const p of ['client/src/pages/admin-dashboard.tsx', 'client/src/pages/driver-dashboard.tsx']) {
      expect(read(p), p).not.toContain('usePullToRefresh');
    }
  });
});
