import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { CheckCircle, Home, Loader2, MapPin, School } from "lucide-react";
import { dropoffState } from "@/lib/dropoff";
import { clockTime, type RunItem, type StopStatus } from "@/lib/runStops";

export type StopChild = {
  id: string;
  label: string;
  attendance: { status?: string | null; droppedOffAt?: string | null } | null | undefined;
  /** Q397b (D4): marked absent on this morning's run (shown on the PM run only). A hint: the buttons stay enabled. */
  amAbsent?: boolean;
};

export type ChildAction = "present" | "absent" | "dropoff";

/** Q399b2 (item 9): shown when the open trip went away and the driver didn't close it. */
export const OFFICE_CLOSED_TEXT = "The office closed this trip. Start a new run only if you're driving again.";

/**
 * Q393c: one stop or school of the run. Display only: every action is a
 * callback, and each button is disabled only while its own request runs.
 */
export function StopScreen({
  item,
  status,
  tripOpen,
  officeClosed = false,
  children,
  arriving,
  leaving,
  skipping,
  childPending,
  onArrive,
  onLeave,
  onSkip,
  onMissedTime,
  onChild,
}: {
  item: RunItem;
  status: StopStatus;
  tripOpen: boolean;
  /** Q399b2: the trip was closed by the office, not the driver (replaces "Tap Leave homebase first"). */
  officeClosed?: boolean;
  children: StopChild[];
  arriving: boolean;
  leaving: boolean;
  skipping: boolean;
  childPending: (studentId: string, action: ChildAction) => boolean;
  onArrive: () => void;
  onLeave: () => void;
  onSkip: () => void;
  onMissedTime: () => void;
  onChild: (studentId: string, action: ChildAction) => void;
}) {
  const isSchool = item.kind === "school";
  const done = status.state === "left" || status.state === "skipped";
  const blocked = !tripOpen;
  const missedTimeOpen = tripOpen && status.state !== "skipped" && (!status.arrivedAt || !status.leftAt);

  return (
    <Card data-testid={`run-stop-${item.key}`}>
      <CardContent className="p-4 space-y-4">
        <div className="flex items-center gap-2">
          {isSchool ? <School className="w-5 h-5 text-purple-600" /> : <MapPin className="w-5 h-5 text-orange-500" />}
          <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">
            {isSchool ? "School" : "Pickup stop"}
          </span>
        </div>
        <h3 className="text-xl font-semibold text-gray-900">{item.name}</h3>

        {status.state === "skipped" ? (
          <Badge variant="secondary" className="text-base" data-testid="text-stop-skipped">
            Skipped {clockTime(status.skippedAt)}
          </Badge>
        ) : (
          <>
            <Button
              className="w-full h-16 text-lg bg-green-600 hover:bg-green-700 text-white"
              onClick={onArrive}
              disabled={blocked || arriving || !!status.arrivedAt}
              data-testid="button-run-arrive"
            >
              {arriving ? <Loader2 className="w-5 h-5 mr-2 animate-spin" /> : <CheckCircle className="w-5 h-5 mr-2" />}
              {status.arrivedAt ? `Arrived ${clockTime(status.arrivedAt)}` : "I've arrived"}
            </Button>

            {children.length === 0 ? (
              <p className="text-sm text-gray-500 text-center">No children at this stop</p>
            ) : (
              <div className="space-y-3">
                {children.map((child) => {
                  const drop = dropoffState(child.attendance);
                  const present = child.attendance?.status === "present";
                  const absent = child.attendance?.status === "absent";
                  return (
                    <div key={child.id} className="space-y-2" data-testid={`run-child-${child.id}`}>
                      <div className="flex items-center justify-between">
                        <span className="text-lg font-medium">
                          {child.label}
                          {child.amAbsent && (
                            <span className="ml-2 text-sm font-normal text-blue-700" data-testid={`text-am-absent-${child.id}`}>
                              Absent this morning
                            </span>
                          )}
                        </span>
                        {drop === "dropped" && (
                          <span className="text-sm text-green-700">Off the bus {clockTime(child.attendance?.droppedOffAt)}</span>
                        )}
                      </div>
                      <div className="flex gap-2">
                        <Button
                          variant={present ? "default" : "outline"}
                          className={`flex-1 h-14 text-base ${present ? "bg-green-600 hover:bg-green-700 text-white" : ""}`}
                          onClick={() => onChild(child.id, "present")}
                          // Locked after a drop-off (Q68), as on the Students tab.
                          disabled={blocked || drop === "dropped" || childPending(child.id, "present")}
                          data-testid={`button-run-present-${child.id}`}
                        >
                          Present
                        </Button>
                        <Button
                          variant="outline"
                          className="flex-1 h-14 text-base"
                          onClick={() => onChild(child.id, "dropoff")}
                          disabled={blocked || drop !== "can_drop" || childPending(child.id, "dropoff")}
                          data-testid={`button-run-dropoff-${child.id}`}
                        >
                          <Home className="w-4 h-4 mr-1" />
                          Dropped off
                        </Button>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        className={`h-12 ${absent ? "text-blue-700" : "text-gray-500"}`}
                        onClick={() => onChild(child.id, "absent")}
                        disabled={blocked || drop === "dropped" || childPending(child.id, "absent")}
                        data-testid={`button-run-absent-${child.id}`}
                      >
                        {absent ? "Absent" : "Absent?"}
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}

            <Button
              className="w-full h-16 text-lg bg-orange-600 hover:bg-orange-700 text-white"
              onClick={onLeave}
              disabled={blocked || leaving || !status.arrivedAt || !!status.leftAt}
              data-testid="button-run-leave"
            >
              {leaving && <Loader2 className="w-5 h-5 mr-2 animate-spin" />}
              {status.leftAt ? `Left ${clockTime(status.leftAt)}` : "I'm leaving"}
            </Button>

            {!done && !status.arrivedAt && (
              <Button
                variant="ghost"
                className="w-full h-12 text-gray-600"
                onClick={onSkip}
                disabled={blocked || skipping}
                data-testid="button-run-skip"
              >
                Skip this stop today
              </Button>
            )}
          </>
        )}

        {missedTimeOpen && (
          <button
            type="button"
            className="min-h-12 w-full text-sm text-blue-700 underline"
            onClick={onMissedTime}
            data-testid="link-run-missed-time"
          >
            Add a missed time
          </button>
        )}

        {blocked && (
          <p className="text-sm text-center text-gray-600" data-testid="text-stop-blocked">
            {officeClosed ? OFFICE_CLOSED_TEXT : "Tap Leave homebase first"}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
