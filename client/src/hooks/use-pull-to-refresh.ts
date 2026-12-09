import { useEffect, useRef, useState, type RefObject } from "react";
import { createPhaseTracker, createPullGesture, type PullPhase, type PullState } from "./pullToRefresh";

// Q297: pull down at the top of the page to refresh (the phone app's
// WKWebView / Android WebView has no native pull-to-refresh). Touch events
// only, so a desktop mouse does nothing. The listeners are passive (they never
// block scrolling) and a move only computes a number; the rules live in
// pullToRefresh.ts. The page scrolls the window, so scrollTop is the
// document's.
//
// Q297b: React state holds only the phase (idle / pulling / ready /
// refreshing), so a pull re-renders the caller a few times, never per move;
// the strip height follows the finger through `stripRef`. A touch that starts
// on the map or inside a scrolled inner area is not a pull.

const REFRESHING_HEIGHT_PX = 40;
const MAX_PULL_PX = 120;

function pageScrollTop(): number {
  return window.scrollY ?? document.scrollingElement?.scrollTop ?? 0;
}

/** Strip height for a pull state: half the pull (capped), fixed while refreshing. */
export function stripHeight(s: PullState): number {
  return s.refreshing ? REFRESHING_HEIGHT_PX : Math.min(s.distance, MAX_PULL_PX) / 2;
}

export function usePullToRefresh(onRefresh: () => Promise<unknown>, stripRef: RefObject<HTMLElement | null>): PullPhase {
  const [phase, setPhase] = useState<PullPhase>("idle");
  // The latest onRefresh, without re-adding the listeners each render.
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;

  useEffect(() => {
    const trackPhase = createPhaseTracker(setPhase);
    const gesture = createPullGesture(
      () => refreshRef.current(),
      (s) => {
        if (stripRef.current) stripRef.current.style.height = `${stripHeight(s)}px`;
        trackPhase(s);
      },
    );

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return gesture.cancel();
      const t = e.touches[0];
      gesture.start(t.clientX, t.clientY, pageScrollTop(), e.target instanceof Element ? e.target : null);
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (t) gesture.move(t.clientX, t.clientY);
    };
    const onEnd = () => {
      void gesture.end();
    };
    const onCancel = () => gesture.cancel();

    const opts: AddEventListenerOptions = { passive: true };
    window.addEventListener("touchstart", onStart, opts);
    window.addEventListener("touchmove", onMove, opts);
    window.addEventListener("touchend", onEnd, opts);
    window.addEventListener("touchcancel", onCancel, opts);
    return () => {
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("touchcancel", onCancel);
    };
  }, [stripRef]);

  return phase;
}
