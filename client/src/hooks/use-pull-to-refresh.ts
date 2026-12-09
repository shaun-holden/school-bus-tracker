import { useEffect, useRef, useState } from "react";
import { createPullGesture, type PullState } from "./pullToRefresh";

// Q297: pull down at the top of the page to refresh (the phone app's
// WKWebView / Android WebView has no native pull-to-refresh). Touch events
// only, so a desktop mouse does nothing. The listeners are passive (they never
// block scrolling) and a move only computes a number; the rules live in
// pullToRefresh.ts. The page scrolls the window, so scrollTop is the
// document's.

function pageScrollTop(): number {
  return window.scrollY ?? document.scrollingElement?.scrollTop ?? 0;
}

export function usePullToRefresh(onRefresh: () => Promise<unknown>): PullState {
  const [state, setState] = useState<PullState>({ distance: 0, ready: false, refreshing: false });
  // The latest onRefresh, without re-adding the listeners each render.
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;

  useEffect(() => {
    const gesture = createPullGesture(() => refreshRef.current(), setState);

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return gesture.cancel();
      const t = e.touches[0];
      gesture.start(t.clientX, t.clientY, pageScrollTop());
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
  }, []);

  return state;
}
