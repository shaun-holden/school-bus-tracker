import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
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
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { friendlyErrorText } from "@/lib/errorText";
import { OFFICE_CLOSED_TEXT, StopScreen, type ChildAction } from "@/components/driver/StopScreen";
import { ChildCheckCard, TRIP_KEY } from "@/components/driver/ChildCheckCard";
import {
  amAbsent,
  buildRunOrder,
  clockTime,
  conflictCode,
  currentRunOf,
  firstNameLabels,
  firstOpenIndex,
  forRun,
  closedNoticeKind,
  dayEndedText,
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
import { countStillOnBus } from "@/lib/offDutyCheck";

export { TRIP_KEY };

type AnyMutation<V> = UseMutationResult<any, any, V, any>;

type Student = { id: string; firstName?: string | null; lastName?: string | null; stopId?: string | null; schoolId?: string | null };
type Attendance = { studentId: string; status?: string | null; droppedOffAt?: string | null; run?: string | null };
type Visit = { id: string; schoolId: string; routeId?: string | null; arrivedAt?: string | null; departedAt?: string | null; run?: string | null };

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

/** Q395b: the server's TRIP_OTHER_ROUTE message (stop-skip while today's trip is on another route). */
export const TRIP_OTHER_ROUTE_TEXT = "Your open trip is on another route. Do the bus check and Arrived at Homebase first.";

/** Q422: a little over the dialog close animation (shadcn AlertDialog fades out in 200 ms). */
const DIALOG_CLOSE_MS = 250;

const asArray = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Q393c: the driver's Run tab (one stop at a time, AM/PM, skip, child check, missed time). */
export function RunView(props: RunViewProps) {
  const { toast } = useToast();
  const { routeId } = props;
  const stops = asArray<{ id: string; name?: string; order?: number; schoolId?: string | null }>(props.routeStops);
  const schools = asArray<{ id: string; name?: string; order?: number }>(props.routeSchools);
  const students = asArray<Student>(props.routeStudents);
  // Q397b: today's rows of BOTH runs; the screen uses only the rows of its run (below).
  const allAttendance = asArray<Attendance>(props.attendance);
  const allVisits = asArray<Visit>(props.schoolVisits);

  const { data: tripData, isError: tripError, refetch: retryTrip } = useQuery<{ trip: Trip | null; today?: string }>({
    queryKey: TRIP_KEY,
    retry: false,
    // Q393n2: while there is a trip, check every 60 s (an office close shows up).
    refetchInterval: (q) => (q.state.data?.trip ? 60_000 : false),
  });
  const trip = tripData?.trip && tripData.trip.status === "open" ? tripData.trip : null;
  const refetchTrip = () => queryClient.invalidateQueries({ queryKey: TRIP_KEY });

  // AM/PM switch (decision C), remembered per route and local date. An open trip's own run wins.
  const today = localDateString();
  const [chosenRun, setChosenRun] = useState<RunKind>(() => readRunChoice(routeId, today));
  const run: RunKind = trip?.run ?? chosenRun;
  // Q397b: a PM run starts fresh: only this run's attendance and visits (a row
  // without a run is AM). Taps land in the trip's run, which is this `run`.
  const attendance = forRun(allAttendance, run);
  const visits = forRun(allVisits, run);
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

  // Q399b2 (item 9): the open trip went away and the driver didn't close it (the
  // office did, or the night sweep). trips/current then answers { trip: null }.
  // Q404: a trip from an earlier day went away because the day ended, not the office.
  const lastTripIdRef = useRef<string | null>(null);
  const lastTripDateRef = useRef<string | null>(null);
  const [officeClosed, setOfficeClosed] = useState(false);
  const [dayEnded, setDayEnded] = useState(false);
  // Q416: the ended trip's school day, for the notice's wording.
  const [dayEndedFrom, setDayEndedFrom] = useState<string | null>(null);
  useEffect(() => {
    if (trip) {
      // Q404: a new trip (from another device or tab) drops an old "Trip closed" time.
      if (lastTripIdRef.current !== trip.id) setClosedAt(null);
      lastTripIdRef.current = trip.id;
      lastTripDateRef.current = trip.localDate;
      setOfficeClosed(false);
      setDayEnded(false);
    } else if (lastTripIdRef.current) {
      // Q416: the school's day from trips/current; the phone's date only for an old server.
      const kind = closedNoticeKind(lastTripDateRef.current, tripData?.today ?? localDateString(), closedAt);
      const lastDate = lastTripDateRef.current;
      lastTripIdRef.current = null;
      lastTripDateRef.current = null;
      setDayEndedFrom(lastDate);
      if (kind === "day") setDayEnded(true);
      else if (!closedAt) setOfficeClosed(true);
    }
  }, [trip?.id, closedAt]);



  const errorToast = (err: unknown, fallback: string) =>
    toast({ title: "Error", description: friendlyErrorText(err, fallback), variant: "destructive" });

  const startTrip = useMutation({
    mutationFn: async (r: RunKind) => apiRequest("/api/driver/trips/start", "POST", { routeId, run: r }),
    onSuccess: (reply: { trip?: Trip }) => {
      setClosedAt(null);
      setOfficeClosed(false);
      setDayEnded(false);
      if (reply?.trip) queryClient.setQueryData(TRIP_KEY, { trip: reply.trip });
      void refetchTrip();
    },
    onError: (err) => {
      // 409 TRIP_OPEN is success: use that trip.
      if (conflictCode(err) === "TRIP_OPEN") {
        const open = tripFromOpenError(err);
        setClosedAt(null);
        setOfficeClosed(false);
        setDayEnded(false);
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
    onError: (err) => {
      // Q393n2: no open trip (e.g. the office closed it): fetch the trip again.
      if (conflictCode(err) === "NO_TRIP") void refetchTrip();
      // Q395b: today's open trip is on another route.
      if (conflictCode(err) === "TRIP_OTHER_ROUTE") {
        toast({ title: TRIP_OTHER_ROUTE_TEXT, variant: "destructive" });
        return;
      }
      errorToast(err, "Couldn't skip this stop. Please try again.");
    },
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
      const visit = visitForSchool(visits, target.schoolId, routeId, run);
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
      // Q397b (D4): on the PM run, a hint for a child marked absent this morning.
      amAbsent: run === "pm" && amAbsent(allAttendance, s.id),
    }));

  const [confirmLeave, setConfirmLeave] = useState<{ item: RunItem; unmarked: number } | null>(null);
  const leave = (target: RunItem) => {
    const unmarked = childrenAt(target).filter((c) => !c.attendance).length;
    if (unmarked > 0) setConfirmLeave({ item: target, unmarked });
    else leaveNow(target);
  };

  const [confirmSkip, setConfirmSkip] = useState<RunItem | null>(null);

  // Q401: the school-zone run from the trip read (server's currentRun). Leave homebase
  // on the other run asks first; a late morning run after noon is real, so never block.
  const expectedRun = currentRunOf(tripData);
  const [confirmRun, setConfirmRun] = useState<RunKind | null>(null);
  const runWord = (r: RunKind) => (r === "am" ? "morning" : "afternoon");
  // Q414: the run the dialog shows; keeps its value while the dialog fades out.
  // Q422: written in Leave homebase's click (capture), never during render.
  const shownRun = useRef<RunKind>("am");
  // Q422: Arrived at Homebase's "Mark them dropped off" brings the stops and their children into view.
  const childListRef = useRef<HTMLDivElement>(null);
  const showChildList = () => {
    // After the dialog's close animation, so the scroll isn't lost under its overlay.
    window.setTimeout(() => childListRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), DIALOG_CLOSE_MS);
  };
  // The Arrived dialog lives in ChildCheckCard; its clicks bubble through the React tree (portal
  // included) up to this view's root, which only reacts to that one button.
  const onChildCheckClick = (e: MouseEvent) => {
    if (e.target instanceof Element && e.target.closest('[data-testid="button-arrive-stay"]')) showChildList();
  };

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
      const visit = visitForSchool(visits, target.schoolId, routeId, run);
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



  const stopCount = items.length;

  return (
    <div className="space-y-4" data-testid="run-view" onClick={onChildCheckClick}>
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
          {/* Q395b: a failed trip read is an error, never "no trip" */}
          {tripError && !trip && (
            <div className="space-y-2 text-center" data-testid="text-trip-error">
              <p className="text-sm text-red-700">Couldn't load today's trip.</p>
              <Button variant="outline" className="h-12" onClick={() => void retryTrip()} data-testid="button-trip-retry">
                Try again
              </Button>
            </div>
          )}
          {/* Q399b2 (item 8): a refetch failed but the saved trip is still shown */}
          {tripError && trip && (
            <p className="text-center text-xs text-gray-500" data-testid="text-trip-refresh-failed">
              Couldn't refresh. Showing the last saved trip.{" "}
              <button type="button" className="min-h-12 underline" onClick={() => void retryTrip()} data-testid="button-trip-refresh-retry">
                Try again
              </button>
            </p>
          )}
          {/* Q399b2 (item 9): above Leave homebase, after a close the driver didn't make */}
          {!trip && officeClosed && (
            <p className="text-center text-sm text-amber-700" data-testid="text-trip-office-closed">
              {OFFICE_CLOSED_TEXT}
            </p>
          )}
          {!trip && dayEnded && (
            <p className="text-center text-sm text-amber-700" data-testid="text-trip-day-ended">
              {dayEndedText(dayEndedFrom, tripData?.today ?? localDateString())}
            </p>
          )}
          {!trip && !tripError && (
            <Button
              className="w-full h-16 text-lg bg-blue-600 hover:bg-blue-700 text-white"
              onClickCapture={() => { if (run !== expectedRun) shownRun.current = run; }}
              onClick={() => (run !== expectedRun ? setConfirmRun(run) : startTrip.mutate(run))}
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

      {/* Q422: the stops and their children; Arrived's "Mark them dropped off" scrolls here */}
      <div ref={childListRef} className="space-y-4" data-testid="run-child-list">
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
      </div>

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

      {/* I3: Back at homebase. The child check comes before Arrived at Homebase (Q395b: its own component). */}
      {trip && (
        <ChildCheckCard
          trip={trip}
          arriveHomebaseMutation={props.arriveHomebaseMutation}
          focus={props.childCheckFocus}
          stillOnBus={countStillOnBus(attendance)}
          onArrived={() => {
            setClosedAt(new Date().toISOString());
            // Q404: a poll that landed first may have flagged the office; the driver closed it.
            setOfficeClosed(false);
            // Q393n2: after the AM trip, the next run is PM.
            if (run === "am") pickRun("pm");
          }}
        />
      )}

      {/* Q401: the chosen run doesn't match the time of day: ask, never block */}
      <AlertDialog open={confirmRun !== null} onOpenChange={(open) => { if (!open) setConfirmRun(null); }}>
        <AlertDialogContent data-testid="dialog-run-time">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {`It's ${runWord(expectedRun)}. Start the ${runWord(shownRun.current)} run?`}
            </AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-12" data-testid="button-run-time-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="h-12"
              data-testid="button-run-time-expected"
              onClick={() => {
                pickRun(expectedRun);
                startTrip.mutate(expectedRun);
                setConfirmRun(null);
              }}
            >
              Start {runWord(expectedRun)} run
            </AlertDialogAction>
            <AlertDialogAction
              className="h-12"
              data-testid="button-run-time-chosen"
              onClick={() => {
                if (confirmRun) startTrip.mutate(confirmRun);
                setConfirmRun(null);
              }}
            >
              Start {runWord(shownRun.current)} run
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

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
