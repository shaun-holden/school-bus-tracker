import { useEffect, useRef, useState } from "react";
import { useMutation, type UseMutationResult } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Home, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { friendlyErrorText } from "@/lib/errorText";
import { childCheckNeeded, clockTime, type Trip } from "@/lib/runStops";
import { onBusTitle } from "@/lib/offDutyCheck";

export const TRIP_KEY = ["/api/driver/trips/current"] as const;

export interface ChildCheckCardProps {
  /** Today's open trip. */
  trip: Trip;
  arriveHomebaseMutation: UseMutationResult<any, any, void, any>;
  /** Bumped by the dashboard on a 409 CHILD_CHECK_REQUIRED: scroll to this card. */
  focus: number;
  /** Q414: children of this run still marked on the bus; above 0, Arrived at Homebase warns first (never blocks). */
  stillOnBus?: number;
  /** Called after Arrived at Homebase succeeds. */
  onArrived?: () => void;
  /** Q436: called after the on-bus warning's "Mark them dropped off" closes it (RunView scrolls to its stops). */
  onStay?: () => void;
}

/**
 * Q395b (moved from RunView, Q393c I3): Back at homebase. The child check comes before
 * Arrived at Homebase. Rendered by RunView and by the Run tab when there is no route
 * but today's trip is still open, so End shift's child-check switch always finds it.
 */
export function ChildCheckCard({ trip, arriveHomebaseMutation, focus, stillOnBus = 0, onArrived, onStay }: ChildCheckCardProps) {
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
  const doArrive = () =>
    arriveHomebaseMutation.mutate(undefined, {
      onSuccess: () => {
        onArrived?.();
        void refetchTrip();
      },
    });
  // Q414: children still marked on the bus at the end of a run: warn, never block.
  const [confirmArrive, setConfirmArriveState] = useState<number | null>(null);
  // Keeps the last count while the dialog fades out (no "null children").
  // Q436: written when the dialog opens (in this setter, called from handlers), never during render.
  const shownArriveCount = useRef(0);
  const setConfirmArrive = (n: number | null) => {
    if (n !== null) shownArriveCount.current = n;
    setConfirmArriveState(n);
  };
  const arriveHomebase = () => (stillOnBus > 0 ? setConfirmArrive(stillOnBus) : doArrive());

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
        <AlertDialog open={confirmArrive !== null} onOpenChange={(open) => { if (!open) setConfirmArrive(null); }}>
          <AlertDialogContent data-testid="dialog-arrive-on-bus">
            <AlertDialogHeader>
              <AlertDialogTitle>{onBusTitle(shownArriveCount.current)}</AlertDialogTitle>
              <AlertDialogDescription>Their parents haven't been told they're off the bus.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel className="h-12" data-testid="button-arrive-stay" onClick={() => { setConfirmArrive(null); onStay?.(); }}>
                Mark them dropped off
              </AlertDialogCancel>
              <AlertDialogAction
                className="h-12"
                data-testid="button-arrive-anyway"
                onClick={() => {
                  setConfirmArrive(null);
                  doArrive();
                }}
              >
                Arrived anyway
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
}
