import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarX } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { friendlyErrorText } from "@/lib/errorText";
import { deviceTodayHint, formatSkipDates, ROUTE_SKIP_REASON_MAX, type RouteSkipDto } from "@/lib/routeSkips";

// Q359: the admin "No bus days" panel (Routes tab). Mark a whole route as
// not running for one date or a range; families on the route get a notice
// and a push (sent by the server). Lists current and upcoming no-bus days;
// Cancel tells families the bus is back on. The server checks every rule and
// its `message` is shown as is.

const SKIPS_KEY = ["/api/route-skips"];

export function RouteSkipsPanel() {
  const { toast } = useToast();
  const [routeId, setRouteId] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [reason, setReason] = useState("");
  const [pendingCancel, setPendingCancel] = useState<RouteSkipDto | null>(null);

  // The routes list the dashboard already loads (same key, cached).
  const { data: routes } = useQuery<any[]>({ queryKey: ["/api/routes"] });
  const activeRoutes = Array.isArray(routes) ? routes.filter((r) => r && r.isActive !== false) : [];

  const { data: skips, isLoading } = useQuery<RouteSkipDto[]>({ queryKey: SKIPS_KEY });
  const skipList = Array.isArray(skips) ? skips : [];

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: SKIPS_KEY });
    queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
  };

  const createSkip = useMutation({
    mutationFn: () =>
      apiRequest("/api/route-skips", "POST", {
        routeId,
        startDate,
        endDate: endDate || startDate,
        reason: reason.trim() ? reason.trim() : null,
      }),
    onSuccess: () => {
      refresh();
      setRouteId("");
      setStartDate("");
      setEndDate("");
      setReason("");
      toast({ title: "No bus day saved", description: "Families on this route have been told." });
    },
    onError: (error) => {
      toast({ title: "Not saved", description: friendlyErrorText(error), variant: "destructive" });
    },
  });

  const cancelSkip = useMutation({
    mutationFn: (id: string) => apiRequest(`/api/route-skips/${id}`, "DELETE"),
    onSuccess: () => {
      refresh();
      toast({ title: "Cancelled", description: "Families have been told the bus is back on." });
    },
    onError: (error) => {
      toast({ title: "Not cancelled", description: friendlyErrorText(error), variant: "destructive" });
    },
  });

  const today = deviceTodayHint();
  const canSave = !!routeId && !!startDate && !createSkip.isPending;

  return (
    <Card data-testid="panel-route-skips">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarX className="w-5 h-5 text-red-600" />
          No bus days
        </CardTitle>
        <CardDescription>
          Mark a route as not running on a date or a range of dates. Families on that route get a notice.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <form
          className="grid grid-cols-1 md:grid-cols-2 gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSave) createSkip.mutate();
          }}
        >
          <div className="space-y-1 md:col-span-2">
            <Label htmlFor="route-skip-route">Route</Label>
            <Select value={routeId} onValueChange={setRouteId}>
              <SelectTrigger id="route-skip-route" data-testid="select-route-skip-route">
                <SelectValue placeholder="Choose a route" />
              </SelectTrigger>
              <SelectContent>
                {activeRoutes.map((r) => (
                  <SelectItem key={r.id} value={String(r.id)}>{r.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="route-skip-start">First day</Label>
            <Input
              id="route-skip-start"
              type="date"
              min={today}
              value={startDate}
              onChange={(e) => {
                const v = e.target.value;
                setStartDate(v);
                // The last day defaults to the first day.
                if (!endDate || endDate < v) setEndDate(v);
              }}
              data-testid="input-route-skip-start"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="route-skip-end">Last day</Label>
            <Input
              id="route-skip-end"
              type="date"
              min={startDate || today}
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              data-testid="input-route-skip-end"
            />
          </div>
          <div className="space-y-1 md:col-span-2">
            <Label htmlFor="route-skip-reason">Reason (optional)</Label>
            <Input
              id="route-skip-reason"
              maxLength={ROUTE_SKIP_REASON_MAX}
              placeholder="For example, Winter break"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              data-testid="input-route-skip-reason"
            />
          </div>
          <div className="md:col-span-2">
            <Button type="submit" disabled={!canSave} data-testid="button-save-route-skip">
              {createSkip.isPending ? "Saving..." : "Save"}
            </Button>
          </div>
        </form>

        <div className="space-y-2">
          <h4 className="font-medium">Current and upcoming</h4>
          {isLoading ? (
            <p className="text-sm text-gray-500">Loading...</p>
          ) : skipList.length === 0 ? (
            <p className="text-sm text-gray-500">No no-bus days coming up</p>
          ) : (
            <ul className="space-y-2">
              {skipList.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-3 p-3 border rounded-lg" data-testid={`route-skip-${s.id}`}>
                  <div className="min-w-0">
                    <div className="font-medium flex items-center gap-2">
                      {s.routeName}
                      {s.activeToday && <Badge variant="destructive">Today</Badge>}
                    </div>
                    <div className="text-sm text-gray-600">{formatSkipDates(s.startDate, s.endDate)}</div>
                    {s.reason && <div className="text-sm text-gray-500">{s.reason}</div>}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={cancelSkip.isPending}
                    onClick={() => setPendingCancel(s)}
                    data-testid={`button-cancel-route-skip-${s.id}`}
                  >
                    Cancel
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>

      <AlertDialog open={!!pendingCancel} onOpenChange={(open) => { if (!open) setPendingCancel(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this no-bus day?</AlertDialogTitle>
            <AlertDialogDescription>
              Families on this route will be told the bus is back on.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingCancel) cancelSkip.mutate(pendingCancel.id);
                setPendingCancel(null);
              }}
              data-testid="button-confirm-cancel-route-skip"
            >
              Cancel no-bus day
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
