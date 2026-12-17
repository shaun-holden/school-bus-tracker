import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, type UseMutationResult } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ChevronLeft, ChevronRight, Home, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { friendlyErrorText } from "@/lib/errorText";
import { StopScreen, type ChildAction } from "@/components/driver/StopScreen";
import {
  buildRunOrder,
  childCheckNeeded,
  clockTime,
  conflictCode,
  firstNameLabels,
  firstOpenIndex,
  localDateString,
  missedTimeToIso,
  readRunChoice,
  stopStatus,
  studentsForItem,
  studentsWithNoStop,
  tripFromOpenError,
  validReason,
  visitForSchool,
  writeRunChoice,
  type RunItem,
  type RunKind,
  type Trip,
} from "@/lib/runStops";

export const TRIP_KEY = ["/api/driver/trips/current"] as const;

type AnyMutation<V> = UseMutationResult<any, any, V, any>;

type Student = { id: string; firstName?: string | null; lastName?: string | null; stopId?: string | null; schoolId?: string | null };
type Attendance = { studentId: string; status?: string | null; droppedOffAt?: string | null };
type Visit = { id: string; schoolId: string; routeId?: string | null; arrivedAt?: string | null; departedAt?: string | null };

export interface RunViewProps {
  routeId: string;
  routeName: string;
  routeStops: unknown;
  routeSchools: unknown;
  routeStudents: unknown;
  attendance: unknown;
  schoolVisits: unknown;
  /** Bumped by the dashboard on a 409 CHILD_CHECK_REQUIRED: scroll to the child-check card. */
  childCheckFocus: number;
  markStopCompletedMutation: AnyMutation<{ routeStopId: string; routeId: string; stopSequence: number }>;
  schoolArrivalMutation: AnyMutation<string>;
  schoolDepartureMutation: AnyMutation<string>;
  markAttendanceMutation: AnyMutation<{ studentId: string; status: "present" | "absent" }>;
  dropoffMutation: AnyMutation<{ studentId: string }>;
  arriveHomebaseMutation: AnyMutation<void>;
}

const asArray = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Q393c: the driver's Run tab (one stop at a time, AM/PM, skip, child check, missed time). */
export function RunView(props: RunViewProps) {
  const { toast } = useToast();
  const { routeId } = props;
  const stops = asArray<{ id: string; name?: string; order?: number; schoolId?: string | null }>(props.routeStops);
  const schools = asArray<{ id: string; name?: string; order?: number }>(props.routeSchools);
  const students = asArray<Student>(props.routeStudents);
  const attendance = asArray<Attendance>(props.attendance);
  const visits = asArray<Visit>(props.schoolVisits);

  const { data: tripData } = useQuery<{ trip: Trip | null }>({ queryKey: TRIP_KEY, retry: false });
  const trip = tripData?.trip && tripData.trip.status === "open" ? tripData.trip : null;
  const refetchTrip = () => queryClient.invalidateQueries({ queryKey: TRIP_KEY });

  // AM/PM switch (decision C), remembered per route and local date. An open trip's own run wins.
  const today = localDateString();
  const [chosenRun, setChosenRun] = useState<RunKind>(() => readRunChoice(routeId, today));
  const run: RunKind = trip?.run ?? chosenRun;
  const pickRun = (next: RunKind) => {
    setChosenRun(next);
    writeRunChoice(routeId, today, next);
  };

  const items = useMemo(() => buildRunOrder(stops, schools, run), [stops, schools, run]);
  const labels = useMemo(() => firstNameLabels(students), [students]);
  const noStop = useMemo(() => studentsWithNoStop(students, stops), [students, stops]);

  // Where the run opens: the first stop not yet left or skipped. Prev/Next/the picker override it.
  const [pickedIndex, setPickedIndex] = useState<number | null>(null);
  useEffect(() => setPickedIndex(null), [trip?.id]);
  const openIndex = firstOpenIndex(items, trip);
  const index = Math.min(pickedIndex ?? openIndex, Math.max(items.length - 1, 0));
  const item: RunItem | undefined = items[index];
  const status = item ? stopStatus(item, trip) : null;
  const [closedAt, setClosedAt] = useState<string | null>(null);

  // The child-check card: scrolled into view on a 409 CHILD_CHECK_REQUIRED from the dashboard.
  const childCheckRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!props.childCheckFocus) return;
    void refetchTrip();
    const t = setTimeout(() => childCheckRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 100);
    return () => clearTimeout(t);
  }, [props.childCheckFocus]);

  const errorToast = (err: unknown, fallback: string) =>
    toast({ title: "Error", description: friendlyErrorText(err, fallback), variant: "destructive" });

  const startTrip = useMutation({
    mutationFn: async (r: RunKind) => apiRequest("/api/driver/trips/start", "POST", { routeId, run: r }),
    onSuccess: (reply: { trip?: Trip }) => {
      setClosedAt(null);
      if (reply?.trip) queryClient.setQueryData(TRIP_KEY, { trip: reply.trip });
      void refetchTrip();
    },
    onError: (err) => {
      // 409 TRIP_OPEN is success: use that trip.
      if (conflictCode(err) === "TRIP_OPEN") {
        const open = tripFromOpenError(err);
        setClosedAt(null);
        if (open) queryClient.setQueryData(TRIP_KEY, { trip: open });
        void refetchTrip();
        return;
      }
      errorToast(err, "Couldn't start the trip. Please try again.");
    },
  });

  const skipStop = useMutation({
    mutationFn: async (target: RunItem) =>
      apiRequest(
        "/api/driver/stop-skip",
        "POST",
        target.kind === "school" ? { routeId, schoolId: target.schoolId } : { routeId, routeStopId: target.routeStopId },
      ),
    onSuccess: () => {
      setPickedIndex(null);
      void refetchTrip();
    },
    onError: (err) => errorToast(err, "Couldn't skip this stop. Please try again."),
  });

  const stopDeparture = useMutation({
    mutationFn: async (routeStopId: string) => apiRequest("/api/driver/stop-departure", "POST", { routeStopId, routeId }),
    onSuccess: () => {
      setPickedIndex(null);
      void refetchTrip();
      queryClient.invalidateQueries({ queryKey: ["/api/routes", routeId, "completed-stops"] });
    },
    onError: (err) => {
      if (conflictCode(err) === "NOT_ARRIVED") {
        toast({ title: "Tap I've arrived first", variant: "destructive" });
        return;
      }
      errorToast(err, "Couldn't record leaving. Please try again.");
    },
  });

  const childrenChecked = useMutation({
    mutationFn: async (tripId: string) => apiRequest(`/api/driver/trips/${tripId}/children-checked`, "POST", {}),
    onSuccess: (reply: { trip?: Trip }) => {
      if (reply?.trip) queryClient.setQueryData(TRIP_KEY, { trip: reply.trip });
      void refetchTrip();
    },
    onError: (err) => errorToast(err, "Couldn't save the bus check. Please try again."),
  });

  const lateEvent = useMutation({
    mutationFn: async (body: { tripId: string; eventType: string; routeStopId?: string; schoolId?: string; occurredAt: string; reason: string }) => {
      const { tripId, ...rest } = body;
      return apiRequest(`/api/driver/trips/${tripId}/late-event`, "POST", rest);
    },
    onSuccess: () => {
      setMissed(null);
      void refetchTrip();
      toast({ title: "Missed time saved" });
    },
    onError: (err) => {
      if (conflictCode(err) === "NOT_TODAY") {
        toast({ title: "Only today's trip can be changed. Ask the office.", variant: "destructive" });
        return;
      }
      errorToast(err, "Couldn't save the missed time. Please try again.");
    },
  });

  // ---- actions on the current stop -------------------------------------------------
  const afterTap = { onSuccess: () => void refetchTrip() };

  const arrive = (target: RunItem) => {
    if (target.kind === "school") props.schoolArrivalMutation.mutate(target.schoolId, afterTap);
    else
      props.markStopCompletedMutation.mutate(
        { routeStopId: target.routeStopId, routeId, stopSequence: target.stopSequence },
        afterTap,
      );
  };

  const leaveNow = (target: RunItem) => {
    if (target.kind === "school") {
      // driver-school-departure takes only the visit id: today's visit for that school on this route.
      const visit = visitForSchool(visits, target.schoolId, routeId);
      if (!visit) {
        toast({ title: "Tap I've arrived first", variant: "destructive" });
        return;
      }
      props.schoolDepartureMutation.mutate(visit.id, {
        onSuccess: () => {
          setPickedIndex(null);
          void refetchTrip();
        },
      });
    } else {
      stopDeparture.mutate(target.routeStopId);
    }
  };

  const childrenAt = (target: RunItem) =>
    studentsForItem(target, students).map((s) => ({
      id: s.id,
      label: labels.get(s.id) ?? "",
      attendance: attendance.find((a) => a.studentId === s.id) ?? null,
    }));

  const [confirmLeave, setConfirmLeave] = useState<{ item: RunItem; unmarked: number } | null>(null);
  const leave = (target: RunItem) => {
    const unmarked = childrenAt(target).filter((c) => !c.attendance).length;
    if (unmarked > 0) setConfirmLeave({ item: target, unmarked });
    else leaveNow(target);
  };

  const [confirmSkip, setConfirmSkip] = useState<RunItem | null>(null);

  const onChild = (studentId: string, action: ChildAction) => {
    if (action === "dropoff") props.dropoffMutation.mutate({ studentId });
    else props.markAttendanceMutation.mutate({ studentId, status: action });
  };
  const childPending = (studentId: string, action: ChildAction) => {
    if (action === "dropoff") return props.dropoffMutation.isPending && props.dropoffMutation.variables?.studentId === studentId;
    const v = props.markAttendanceMutation.variables;
    return props.markAttendanceMutation.isPending && v?.studentId === studentId && v?.status === action;
  };

  const isArriving = (target: RunItem) =>
    target.kind === "school"
      ? props.schoolArrivalMutation.isPending && props.schoolArrivalMutation.variables === target.schoolId
      : props.markStopCompletedMutation.isPending && props.markStopCompletedMutation.variables?.routeStopId === target.routeStopId;
  const isLeaving = (target: RunItem) => {
    if (target.kind === "school") {
      const visit = visitForSchool(visits, target.schoolId, routeId);
      return !!visit && props.schoolDepartureMutation.isPending && props.schoolDepartureMutation.variables === visit.id;
    }
    return stopDeparture.isPending && stopDeparture.variables === target.routeStopId;
  };
  const isSkipping = (target: RunItem) =>
    skipStop.isPending && skipStop.variables?.key === target.key;

  // ---- missed time -------------------------------------------------------------------
  const [missed, setMissed] = useState<{ item: RunItem; kind: "arrive" | "depart"; time: string; reason: string; error: string | null } | null>(null);
  const openMissed = (target: RunItem) => {
    const s = stopStatus(target, trip);
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    setMissed({ item: target, kind: s.arrivedAt ? "depart" : "arrive", time: hhmm, reason: "", error: null });
  };
  const saveMissed = () => {
    if (!missed || !trip) return;
    const checked = missedTimeToIso(missed.time, missed.reason, trip.startedAt);
    if (!checked.ok) {
      setMissed({ ...missed, error: checked.error });
      return;
    }
    const target = missed.item;
    const prefix = target.kind === "school" ? "school" : "stop";
    lateEvent.mutate({
      tripId: trip.id,
      eventType: `${prefix}_${missed.kind}`,
      ...(target.kind === "school" ? { schoolId: target.schoolId } : { routeStopId: target.routeStopId }),
      occurredAt: checked.occurredAt,
      reason: missed.reason.trim(),
    });
  };

  // ---- child check (I3) and homebase -------------------------------------------------
  const needsCheck = childCheckNeeded(trip);
  const checked = !!trip?.childrenCheckedAt;
  // Gated ONLY on this trip's child check (never on the day-level homebase flag).
  const homebaseDisabled = !checked || props.arriveHomebaseMutation.isPending;
  const arriveHomebase = () =>
    props.arriveHomebaseMutation.mutate(undefined, {
      onSuccess: () => {
        setClosedAt(new Date().toISOString());
        void refetchTrip();
      },
    });

  const stopCount = items.length;

  return (
    <div className="space-y-4" data-testid="run-view">
      {/* Top: route, Stop N of M, the list picker, the AM / PM switch */}
      <Card>
        <CardContent className="p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-lg font-semibold">{props.routeName}</span>
            {stopCount > 0 && (
              <span className="text-sm text-gray-600" data-testid="text-run-position">
                Stop {Math.min(index + 1, stopCount)} of {stopCount}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <div className="flex rounded-md border overflow-hidden" role="group" aria-label="AM or PM run">
              {(["am", "pm"] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`h-12 px-5 text-base font-medium ${run === r ? "bg-blue-600 text-white" : "bg-white text-gray-700"}`}
                  onClick={() => pickRun(r)}
                  disabled={!!trip}
                  data-testid={`button-run-${r}`}
                >
                  {r.toUpperCase()}
                </button>
              ))}
            </div>
            {stopCount > 0 && (
              <Select value={String(index)} onValueChange={(v) => setPickedIndex(Number(v))}>
                <SelectTrigger className="h-12 flex-1" data-testid="select-run-stop">
                  <SelectValue placeholder="All stops" />
                </SelectTrigger>
                <SelectContent>
                  {items.map((it, i) => {
                    const s = stopStatus(it, trip);
                    const mark = s.state === "skipped" ? " (skipped)" : s.state === "left" ? " (done)" : s.state === "arrived" ? " (here)" : "";
                    return (
                      <SelectItem key={it.key} value={String(i)}>
                        {i + 1}. {it.name}
                        {mark}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            )}
          </div>
          {!trip && (
            <Button
              className="w-full h-16 text-lg bg-blue-600 hover:bg-blue-700 text-white"
              onClick={() => startTrip.mutate(run)}
              disabled={startTrip.isPending}
              data-testid="button-leave-homebase"
            >
              {startTrip.isPending && <Loader2 className="w-5 h-5 mr-2 animate-spin" />}
              Leave homebase
            </Button>
          )}
          {!trip && closedAt && (
            <p className="text-center text-sm text-green-700" data-testid="text-trip-closed">
              Trip closed {clockTime(closedAt)}
            </p>
          )}
        </CardContent>
      </Card>

      {item && status ? (
        <>
          <StopScreen
            item={item}
            status={status}
            tripOpen={!!trip}
            children={childrenAt(item)}
            arriving={isArriving(item)}
            leaving={isLeaving(item)}
            skipping={isSkipping(item)}
            childPending={childPending}
            onArrive={() => arrive(item)}
            onLeave={() => leave(item)}
            onSkip={() => setConfirmSkip(item)}
            onMissedTime={() => openMissed(item)}
            onChild={onChild}
          />
          <div className="flex justify-between gap-2">
            <Button variant="outline" className="h-14 flex-1" onClick={() => setPickedIndex(Math.max(index - 1, 0))} disabled={index === 0}>
              <ChevronLeft className="w-5 h-5 mr-1" /> Prev
            </Button>
            <Button
              variant="outline"
              className="h-14 flex-1"
              onClick={() => setPickedIndex(Math.min(index + 1, stopCount - 1))}
              disabled={index >= stopCount - 1}
            >
              Next stop <ChevronRight className="w-5 h-5 ml-1" />
            </Button>
          </div>
        </>
      ) : (
        <Card>
          <CardContent className="p-4 text-center text-gray-600">This route has no stops or schools yet.</CardContent>
        </Card>
      )}

      {/* E: children with no stop */}
      {noStop.length > 0 && (
        <Card data-testid="card-run-no-stop">
          <CardContent className="p-4 space-y-3">
            <h3 className="text-lg font-semibold">No stop set ({noStop.length})</h3>
            <p className="text-sm text-gray-600">Ask the office to set a stop. Parents of these children get no stop alert.</p>
            {noStop.map((s) => {
              const row = attendance.find((a) => a.studentId === s.id);
              return (
                <div key={s.id} className="flex items-center gap-2">
                  <span className="flex-1 text-base">{labels.get(s.id)}</span>
                  <Button
                    variant={row?.status === "present" ? "default" : "outline"}
                    className="h-12"
                    onClick={() => onChild(s.id, "present")}
                    disabled={!trip || !!row?.droppedOffAt || childPending(s.id, "present")}
                  >
                    Present
                  </Button>
                  <Button
                    variant="outline"
                    className="h-12"
                    onClick={() => onChild(s.id, "dropoff")}
                    disabled={!trip || row?.status !== "present" || !!row?.droppedOffAt || childPending(s.id, "dropoff")}
                  >
                    Dropped off
                  </Button>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* I3: Back at homebase. The child check comes before Arrived at Homebase. */}
      {trip && (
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
              {props.arriveHomebaseMutation.isPending ? <Loader2 className="w-5 h-5 mr-2 animate-spin" /> : <Home className="w-5 h-5 mr-2" />}
              Arrived at Homebase
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Skip confirm (H) */}
      <AlertDialog open={!!confirmSkip} onOpenChange={(open) => { if (!open) setConfirmSkip(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Skip {confirmSkip?.name} today?</AlertDialogTitle>
            <AlertDialogDescription>The stop is saved as skipped with the time.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-12">Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="h-12"
              data-testid="button-confirm-skip"
              onClick={() => {
                if (confirmSkip) skipStop.mutate(confirmSkip);
                setConfirmSkip(null);
              }}
            >
              Skip
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Leaving with unmarked children: ask, never block */}
      <AlertDialog open={!!confirmLeave} onOpenChange={(open) => { if (!open) setConfirmLeave(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmLeave?.unmarked === 1 ? "1 child not marked." : `${confirmLeave?.unmarked} children not marked.`} Leave anyway?
            </AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-12">Stay</AlertDialogCancel>
            <AlertDialogAction
              className="h-12"
              onClick={() => {
                if (confirmLeave) leaveNow(confirmLeave.item);
                setConfirmLeave(null);
              }}
            >
              Leave anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Missed time (I4): today, between the trip start and now, with a reason */}
      <Dialog open={!!missed} onOpenChange={(open) => { if (!open) setMissed(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a missed time</DialogTitle>
            <DialogDescription>{missed?.item.name}</DialogDescription>
          </DialogHeader>
          {missed && (
            <div className="space-y-3">
              <div className="flex gap-2">
                {(["arrive", "depart"] as const)
                  .filter((k) => {
                    const s = stopStatus(missed.item, trip);
                    return k === "arrive" ? !s.arrivedAt : !s.leftAt;
                  })
                  .map((k) => (
                    <Button
                      key={k}
                      variant={missed.kind === k ? "default" : "outline"}
                      className="h-12 flex-1"
                      onClick={() => setMissed({ ...missed, kind: k, error: null })}
                    >
                      {k === "arrive" ? "Arrived" : "Left"}
                    </Button>
                  ))}
              </div>
              <Input
                type="time"
                className="h-12"
                value={missed.time}
                onChange={(e) => setMissed({ ...missed, time: e.target.value, error: null })}
                data-testid="input-missed-time"
              />
              <Textarea
                placeholder="Reason (required)"
                maxLength={200}
                value={missed.reason}
                onChange={(e) => setMissed({ ...missed, reason: e.target.value, error: null })}
                data-testid="input-missed-reason"
              />
              {missed.error && <p className="text-sm text-red-600">{missed.error}</p>}
            </div>
          )}
          <DialogFooter>
            <Button
              className="h-12"
              onClick={saveMissed}
              disabled={lateEvent.isPending || !missed || !validReason(missed.reason)}
              data-testid="button-save-missed-time"
            >
              {lateEvent.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
