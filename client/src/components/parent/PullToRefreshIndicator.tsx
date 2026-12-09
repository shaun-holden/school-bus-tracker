import { useRef } from "react";
import { ArrowDown, Loader2 } from "lucide-react";
import { usePullToRefresh } from "@/hooks/use-pull-to-refresh";

// Q297b: the pull-to-refresh strip owns the gesture state, so a pull
// re-renders only this strip (and only when the phase changes), never the
// dashboard. The height follows the finger through the ref (set in the hook).
// In the page flow under the sticky nav (which already pads the top inset):
// it opens as the finger pulls, and stays open while refreshing.
export function PullToRefreshIndicator({ onRefresh }: { onRefresh: () => Promise<unknown> }) {
  const stripRef = useRef<HTMLDivElement>(null);
  const phase = usePullToRefresh(onRefresh, stripRef);

  return (
    <div
      ref={stripRef}
      className="h-0 flex items-center justify-center gap-2 overflow-hidden text-sm text-gray-600"
      role="status"
      aria-live="polite"
      data-testid="pull-to-refresh-indicator"
    >
      {phase === "refreshing" ? (
        <><Loader2 className="w-4 h-4 animate-spin" /> Refreshing…</>
      ) : phase === "idle" ? null : (
        <><ArrowDown className={`w-4 h-4 transition-transform ${phase === "ready" ? "rotate-180" : ""}`} /> {phase === "ready" ? "Release to refresh" : "Pull to refresh"}</>
      )}
    </div>
  );
}
