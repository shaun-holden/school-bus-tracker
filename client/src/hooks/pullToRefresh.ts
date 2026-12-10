// Q297: the pull-to-refresh gesture as plain logic (no DOM, no React), so the
// rules are unit-tested and the hook (use-pull-to-refresh.ts) only feeds it
// touch coordinates.
//
// Rules: a pull counts only if it STARTS with the page at the top
// (scrollTop <= 0; iOS reports a negative value while bouncing), moves
// mostly DOWN (a mostly-horizontal swipe is ignored), and is released at or
// past the threshold. onRefresh runs at most once per gesture, on release,
// never on a move; a new gesture is ignored until the refresh settles.

export const PULL_THRESHOLD_PX = 70;

export interface PullStart {
  x: number;
  y: number;
  scrollTop: number;
}

/** How far down the finger has pulled, or 0 when the gesture doesn't count. */
export function pullDistance(start: PullStart | null, x: number, y: number): number {
  if (!start || start.scrollTop > 0) return 0;
  const dy = y - start.y;
  const dx = x - start.x;
  if (dy <= 0 || Math.abs(dx) > dy) return 0;
  return dy;
}

/** True when releasing at (x, y) should refresh. */
export function shouldRefresh(start: PullStart | null, x: number, y: number, threshold: number = PULL_THRESHOLD_PX): boolean {
  return pullDistance(start, x, y) >= threshold;
}

export interface PullState {
  /** Current pull distance in px (0 when not pulling). */
  distance: number;
  /** Past the threshold: releasing now refreshes. */
  ready: boolean;
  /** A refresh is running (the spinner shows until it settles). */
  refreshing: boolean;
}

export interface PullGesture {
  /** `target`: where the touch began; a map or a scrolled inner area blocks the pull. */
  start(x: number, y: number, scrollTop: number, target?: PullTargetNode | null): void;
  move(x: number, y: number): PullState;
  /** Ends the gesture; returns the refresh promise when it refreshed, else null. */
  end(): Promise<void> | null;
  cancel(): void;
  state(): PullState;
}

export function createPullGesture(
  onRefresh: () => Promise<unknown> | void,
  onChange: (s: PullState) => void = () => {},
  threshold: number = PULL_THRESHOLD_PX,
  overflowOf: OverflowOf = domOverflowOf,
): PullGesture {
  let begin: PullStart | null = null;
  let last = { x: 0, y: 0 };
  let current: PullState = { distance: 0, ready: false, refreshing: false };

  const set = (next: PullState) => {
    if (next.distance !== current.distance || next.ready !== current.ready || next.refreshing !== current.refreshing) {
      current = next;
      onChange(current);
    }
  };

  return {
    start(x, y, scrollTop, target) {
      if (current.refreshing) return;
      // Q304: the page is already scrolled, so no pull can start: skip the
      // ancestor walk (getComputedStyle per level) on this touch.
      // A blocked start also resets the strip, so a value left by an earlier
      // gesture that never ended can't leak into this one.
      if (scrollTop > 0 || pullBlockedByTarget(target, overflowOf)) {
        begin = null;
        set({ distance: 0, ready: false, refreshing: false });
        return;
      }
      begin = { x, y, scrollTop };
      last = { x, y };
    },
    move(x, y) {
      if (!begin || current.refreshing) return current;
      last = { x, y };
      const distance = pullDistance(begin, x, y);
      set({ distance, ready: distance >= threshold, refreshing: false });
      return current;
    },
    end() {
      if (!begin || current.refreshing) return null;
      const refresh = shouldRefresh(begin, last.x, last.y, threshold);
      begin = null;
      if (!refresh) {
        set({ distance: 0, ready: false, refreshing: false });
        return null;
      }
      set({ distance: 0, ready: false, refreshing: true });
      let run: Promise<unknown>;
      try {
        run = Promise.resolve(onRefresh());
      } catch (err) {
        run = Promise.reject(err);
      }
      return run
        .then(
          () => undefined,
          () => undefined,
        )
        .finally(() => set({ distance: 0, ready: false, refreshing: false }));
    },
    cancel() {
      begin = null;
      if (!current.refreshing) set({ distance: 0, ready: false, refreshing: false });
    },
    state() {
      return current;
    },
  };
}

// Q297b (I2): a touch that starts on the bus map or inside an inner scroll
// area that isn't at its own top is that element's drag, not a page pull.
// Structural types so the rule is tested without a DOM: a real Element fits.
export interface PullTargetNode {
  parentElement: PullTargetNode | null;
  scrollTop?: number;
  classList?: { contains(name: string): boolean };
  hasAttribute?(name: string): boolean;
}

/** The element's computed overflow-y ('' when there is no DOM). */
export type OverflowOf = (el: PullTargetNode) => string;

export const domOverflowOf: OverflowOf = (el) =>
  typeof getComputedStyle === "function" ? getComputedStyle(el as unknown as Element).overflowY : "";

const MAX_ANCESTORS = 64;

/** True when a touch starting at `target` must not start a pull. */
export function pullBlockedByTarget(target: PullTargetNode | null | undefined, overflowOf: OverflowOf = domOverflowOf): boolean {
  let el: PullTargetNode | null | undefined = target;
  for (let i = 0; el && i < MAX_ANCESTORS; i++, el = el.parentElement) {
    if (el.classList?.contains("leaflet-container")) return true;
    const overflowY = overflowOf(el);
    const scroller =
      overflowY === "auto" || overflowY === "scroll" || el.hasAttribute?.("data-radix-scroll-area-viewport") === true;
    if (scroller && (el.scrollTop ?? 0) > 0) return true;
  }
  return false;
}

// Q297b (I1): only the phase is React state; the strip height follows the
// finger through a ref, so a move re-renders nothing.
export type PullPhase = "idle" | "pulling" | "ready" | "refreshing";

export function pullPhase(s: PullState): PullPhase {
  if (s.refreshing) return "refreshing";
  if (s.ready) return "ready";
  return s.distance > 0 ? "pulling" : "idle";
}

/** Wraps an onChange so `onPhase` fires only when the phase changes. */
export function createPhaseTracker(onPhase: (p: PullPhase) => void): (s: PullState) => void {
  let last: PullPhase = "idle";
  return (s) => {
    const p = pullPhase(s);
    if (p !== last) {
      last = p;
      onPhase(p);
    }
  };
}
