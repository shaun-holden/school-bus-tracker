import { useEffect, useRef } from "react";
import { useMutation, type UseMutationResult } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Home, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { friendlyErrorText } from "@/lib/errorText";
import { childCheckNeeded, clockTime, type Trip } from "@/lib/runStops";

export const TRIP_KEY = ["/api/driver/trips/current"] as const;

export interface ChildCheckCardProps {
  /** Today's open trip. */
  trip: Trip;
  arriveHomebaseMutation: UseMutationResult<any, any, void, any>;
  /** Bumped by the dashboard on a 409 CHILD_CHECK_REQUIRED: scroll to this card. */
  focus: number;
  /** Called after Arrived at Homebase succeeds. */
  onArrived?: () => void;
}

/**
 * Q395b (moved from RunView, Q393c I3): Back at homebase. The child check comes before
 * Arrived at Homebase. Rendered by RunView and by the Run tab when there is no route
 * but today's trip is still open, so End shift's child-check switch always finds it.
 */
export function ChildCheckCard({ trip, arriveHomebaseMutation, focus, onArrived }: ChildCheckCardProps) {
  const { toast } = useToast();
  const refetchTrip = () => queryClient.invalidateQueries({ queryKey: TRIP_KEY });

  const childCheckRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!focus) return;
    void refetchTrip();
    const t = setTimeout(() => childCheckRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 100);
    return () => clearTimeout(t);
  }, [focus]);

  const childrenChecked = useMutation({
    mutationFn: async (tripId: string) => apiRequest(`/api/driver/trips/${tripId}/children-checked`, "POST", {}),
    onSuccess: (reply: { trip?: Trip }) => {
      if (reply?.trip) queryClient.setQueryData(TRIP_KEY, { trip: reply.trip });
      void refetchTrip();
    },
    onError: (err) =>
      toast({ title: "Error", description: friendlyErrorText(err, "Couldn't save the bus check. Please try again."), variant: "destructive" }),
  });

  const needsCheck = childCheckNeeded(trip);
  const checked = !!trip?.childrenCheckedAt;
  // Gated ONLY on this trip's child check (never on the day-level homebase flag).
  const homebaseDisabled = !checked || arriveHomebaseMutation.isPending;
  const arriveHomebase = () =>
    arriveHomebaseMutation.mutate(undefined, {
      onSuccess: () => {
        onArrived?.();
        void refetchTrip();
      },
    });

  return (
    <Card ref={childCheckRef} id="run-child-check" data-testid="card-run-child-check" className={needsCheck ? "border-2 border-orange-400" : ""}>
      <CardContent className="p-4 space-y-4">
        <h3 className="text-lg font-semibold">Back at homebase</h3>
        <label className="flex items-center gap-3 min-h-14 cursor-pointer">
          <input
            type="checkbox"
            className="h-8 w-8 accent-green-600"
            checked={checked}
            disabled={checked || childrenChecked.isPending}
            onChange={(e) => {
              if (e.target.checked && trip) childrenChecked.mutate(trip.id);
            }}
            data-testid="checkbox-children-checked"
          />
          <span className="text-base font-medium">I walked the bus and no child is on board</span>
        </label>
        {checked && trip.childrenCheckedAt && (
          <p className="text-sm text-green-700">Checked {clockTime(trip.childrenCheckedAt)}</p>
        )}
        <Button
          className="w-full h-16 text-lg bg-blue-600 hover:bg-blue-700 text-white"
          onClick={arriveHomebase}
          disabled={homebaseDisabled}
          data-testid="button-run-arrive-homebase"
        >
          {arriveHomebaseMutation.isPending ? <Loader2 className="w-5 h-5 mr-2 animate-spin" /> : <Home className="w-5 h-5 mr-2" />}
          Arrived at Homebase
        </Button>
      </CardContent>
    </Card>
  );
}
