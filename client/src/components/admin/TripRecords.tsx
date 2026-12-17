import { Fragment, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Capacitor } from "@capacitor/core";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ArrowLeft, Download, Loader2, Printer } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { apiUrl } from "@/lib/apiBase";
import { friendlyErrorText } from "@/lib/errorText";

// ---- the server's reply shapes (Q393r1) ---------------------------------------------

export interface TripListItem {
  id: string;
  run: "am" | "pm";
  localDate: string;
  driverId: string | null;
  driverName: string | null;
  busId: string | null;
  busNumber: string | null;
  routeName: string | null;
  startedAt: string;
  endedAt: string | null;
  status: "open" | "closed" | "incomplete";
  childrenCheckedAt: string | null;
  childrenCheckedByName: string | null;
  changed: boolean;
}

export interface TripEventItem {
  id: string;
  eventType: string;
  placeName: string | null;
  plannedOrder: number | null;
  occurredAt: string;
  recordedAt: string;
  recordedByName: string | null;
  source: "tap" | "late_driver" | "admin_fix" | string;
  reason: string | null;
  replacesEventId: string | null;
}

interface TripListReply {
  timezone: string;
  trips: TripListItem[];
}

interface TripDetailReply {
  timezone: string;
  trip: TripListItem;
  events: TripEventItem[];
}

// ---- pure helpers (unit-tested) ------------------------------------------------------

type ReportUser = { id?: string | null; role?: string | null; _masterAdminImpersonating?: boolean | null } | null | undefined;

/**
 * R-A: "Fix a time" is for an admin or a Driver + Admin of the school, never a master admin
 * (impersonating or not), and never on the caller's own trip.
 */
export function canFixTrip(user: ReportUser, trip: Pick<TripListItem, "driverId"> | null | undefined): boolean {
  if (!user || !trip) return false;
  if (user.role !== "admin" && user.role !== "driver_admin") return false;
  if (user._masterAdminImpersonating === true) return false;
  if (trip.driverId && trip.driverId === user.id) return false;
  return true;
}

/** Print and CSV download work only on the web dashboard (R-C). */
export function canPrintOrDownload(isNative: boolean): boolean {
  return !isNative;
}

/** A time in the school's zone (the reply's timezone; never a hard-coded zone). */
export function formatTripTime(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  try {
    return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone });
  } catch {
    return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" });
  }
}

/** Today's date (YYYY-MM-DD) in a time zone. */
export function todayInZone(timeZone: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

function zoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return wall - utcMs;
}

/** A wall time ("HH:MM") on a date in the school's zone, as an ISO instant. null when the input is bad. */
export function zonedTimeToIso(localDate: string, hhmm: string, timeZone: string): string | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);
  const t = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!d || !t) return null;
  const h = Number(t[1]);
  const m = Number(t[2]);
  if (h > 23 || m > 59) return null;
  const guess = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), h, m);
  try {
    let at = guess - zoneOffsetMs(guess, timeZone);
    at = guess - zoneOffsetMs(at, timeZone); // once more across a DST change
    return new Date(at).toISOString();
  } catch {
    return null;
  }
}

/** The fix's reason: 3 to 200 characters after trimming (the server's rule). */
export function validFixReason(reason: string): boolean {
  const r = reason.trim();
  return r.length >= 3 && r.length <= 200;
}

const EVENT_LABELS: Record<string, string> = {
  depart_homebase: "Left homebase",
  stop_arrive: "Arrived",
  stop_depart: "Left",
  stop_skip: "Skipped",
  school_arrive: "Arrived",
  school_depart: "Left",
  school_skip: "Skipped",
  children_checked: "Child check",
  arrive_homebase: "Back at homebase",
  auto_closed: "Closed by the office",
  void: "removed",
};

/** Decision F: the types the office may fix (never the child check or a closed-by-the-office row). */
export const FIXABLE_EVENT_TYPES = [
  "stop_arrive",
  "stop_depart",
  "school_arrive",
  "school_depart",
  "stop_skip",
  "school_skip",
  "depart_homebase",
  "arrive_homebase",
] as const;

/** A row can be fixed when its type is fixable and it isn't itself an office fix (void included). */
export function isFixableEvent(e: Pick<TripEventItem, "eventType" | "source">): boolean {
  return (FIXABLE_EVENT_TYPES as readonly string[]).includes(e.eventType) && e.source !== "admin_fix";
}

export function eventLabel(eventType: string): string {
  return EVENT_LABELS[eventType] ?? eventType;
}

export function eventFlag(source: string): string | null {
  if (source === "late_driver") return "late";
  if (source === "admin_fix") return "office fix";
  return null;
}

export type TimelineRow = { event: TripEventItem; depth: number; replaced: boolean };

/**
 * The detail's timeline: the recorded events in order, each correction indented under the
 * row it replaces (a correction of a correction one level deeper). A replaced row is marked.
 */
export function buildTimeline(events: TripEventItem[]): TimelineRow[] {
  const ids = new Set(events.map((e) => e.id));
  const byReplaced = new Map<string, TripEventItem[]>();
  for (const e of events) {
    if (e.replacesEventId && ids.has(e.replacesEventId)) {
      const list = byReplaced.get(e.replacesEventId) ?? [];
      list.push(e);
      byReplaced.set(e.replacesEventId, list);
    }
  }
  const byRecorded = (a: TripEventItem, b: TripEventItem) => a.recordedAt.localeCompare(b.recordedAt);
  const top = events
    .filter((e) => !e.replacesEventId || !ids.has(e.replacesEventId))
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || byRecorded(a, b));
  const rows: TimelineRow[] = [];
  const seen = new Set<string>();
  const walk = (e: TripEventItem, depth: number) => {
    if (seen.has(e.id)) return;
    seen.add(e.id);
    const fixes = (byReplaced.get(e.id) ?? []).slice().sort(byRecorded);
    rows.push({ event: e, depth, replaced: fixes.length > 0 });
    for (const f of fixes) walk(f, depth + 1);
  };
  for (const e of top) walk(e, 0);
  return rows;
}

const isTripsKey = (key: readonly unknown[]) => typeof key[0] === "string" && key[0].startsWith("/api/reports/trips");

// ---- the screen ----------------------------------------------------------------------

/** Q393r2: the office's trip records (list, detail, Fix a time, print, CSV). */
export function TripRecords() {
  const { user } = useAuth();
  const { toast } = useToast();
  const isNative = Capacitor.isNativePlatform();
  const webTools = canPrintOrDownload(isNative);

  const [date, setDate] = useState(() => todayInZone(Intl.DateTimeFormat().resolvedOptions().timeZone));
  const [datePicked, setDatePicked] = useState(false);
  const [driverFilter, setDriverFilter] = useState("all");
  const [busFilter, setBusFilter] = useState("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [fixing, setFixing] = useState<TripEventItem | null>(null);
  const [fixTime, setFixTime] = useState("");
  const [fixRemove, setFixRemove] = useState(false);
  const [fixReason, setFixReason] = useState("");
  const [fixError, setFixError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const { data, isLoading, isError } = useQuery<TripListReply>({
    queryKey: [`/api/reports/trips?date=${date}`],
  });
  const timezone = data?.timezone || "UTC";

  // The default date is today in the school's zone (the reply's), until the office picks one.
  useEffect(() => {
    if (!data?.timezone || datePicked) return;
    const today = todayInZone(data.timezone);
    if (today !== date) setDate(today);
  }, [data?.timezone, datePicked]);

  const allTrips = data?.trips ?? [];
  const drivers = useMemo(
    () => Array.from(new Map(allTrips.filter((t) => t.driverId).map((t) => [t.driverId!, t.driverName || "Driver"])).entries()),
    [allTrips],
  );
  const buses = useMemo(
    () => Array.from(new Map(allTrips.filter((t) => t.busId).map((t) => [t.busId!, t.busNumber || "Bus"])).entries()),
    [allTrips],
  );
  const trips = allTrips.filter(
    (t) => (driverFilter === "all" || t.driverId === driverFilter) && (busFilter === "all" || t.busId === busFilter),
  );

  const { data: detail, isLoading: detailLoading } = useQuery<TripDetailReply>({
    queryKey: [`/api/reports/trips/${selectedId}`],
    enabled: !!selectedId,
  });
  const detailZone = detail?.timezone || timezone;
  const timeline = useMemo(() => buildTimeline(detail?.events ?? []), [detail?.events]);
  const allowFix = canFixTrip(user as ReportUser, detail?.trip);

  const fixMutation = useMutation({
    mutationFn: async (body: { replacesEventId: string; occurredAt?: string; remove?: true; reason: string }) =>
      apiRequest(`/api/admin/trips/${selectedId}/events`, "POST", body),
    onSuccess: () => {
      setFixing(null);
      queryClient.invalidateQueries({ predicate: (q) => isTripsKey(q.queryKey) });
      toast({ title: "Time fixed" });
    },
    // 400 / 403 / 404: the server's own message.
    onError: (err) => setFixError(friendlyErrorText(err, "Couldn't fix the time. Please try again.")),
  });

  const openFix = (event: TripEventItem) => {
    setFixing(event);
    setFixTime("");
    setFixRemove(false);
    setFixReason("");
    setFixError(null);
  };

  const submitFix = () => {
    if (!fixing || !detail) return;
    if (!validFixReason(fixReason)) {
      setFixError("A reason of 3 to 200 characters is required.");
      return;
    }
    if (fixRemove) {
      fixMutation.mutate({ replacesEventId: fixing.id, remove: true, reason: fixReason.trim() });
      return;
    }
    const occurredAt = zonedTimeToIso(detail.trip.localDate, fixTime, detailZone);
    if (!occurredAt) {
      setFixError("Pick a new time, or remove this time.");
      return;
    }
    fixMutation.mutate({ replacesEventId: fixing.id, occurredAt, reason: fixReason.trim() });
  };

  // CSV: the raw fetch pattern (apiRequest parses JSON), then a blob download.
  const downloadCsv = async () => {
    setDownloading(true);
    try {
      const res = await fetch(apiUrl(`/api/reports/trips.csv?date=${encodeURIComponent(date)}`), { credentials: "include" });
      if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `trips-${date}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast({ title: "Error", description: friendlyErrorText(err, "Couldn't download the CSV. Please try again."), variant: "destructive" });
    } finally {
      setDownloading(false);
    }
  };

  const statusBadge = (t: TripListItem) => (
    <div className="flex flex-wrap gap-1">
      {t.status === "closed" && <Badge className="bg-green-100 text-green-800 hover:bg-green-100">Closed</Badge>}
      {t.status === "incomplete" && <Badge className="bg-orange-100 text-orange-800 hover:bg-orange-100">Incomplete</Badge>}
      {t.status === "open" && <Badge className="bg-blue-100 text-blue-800 hover:bg-blue-100">Open</Badge>}
      {t.changed && <Badge variant="outline">Changed</Badge>}
    </div>
  );

  const childCheck = (t: TripListItem, zone: string) =>
    t.childrenCheckedAt ? `${t.childrenCheckedByName || "Driver"}, ${formatTripTime(t.childrenCheckedAt, zone)}` : "-";

  const tools = webTools ? (
    <div className="flex flex-wrap gap-2 print:hidden">
      <Button variant="outline" onClick={() => window.print()} data-testid="button-trips-print">
        <Printer className="w-4 h-4 mr-2" />
        Print / Save as PDF
      </Button>
      <Button variant="outline" onClick={downloadCsv} disabled={downloading} data-testid="button-trips-csv">
        {downloading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Download className="w-4 h-4 mr-2" />}
        Download CSV
      </Button>
    </div>
  ) : (
    <p className="text-sm text-gray-600 print:hidden" data-testid="text-trips-web-only">
      Use the web dashboard to print or download.
    </p>
  );

  return (
    <div className="space-y-4" data-testid="trip-records">
      {/* List */}
      <Card className={selectedId ? "print:hidden" : ""}>
        <CardHeader>
          <CardTitle>Trip records</CardTitle>
          <CardDescription>Each run as the driver recorded it. Times in the school's time zone ({timezone}).</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end gap-4 print:hidden">
            <div className="space-y-1">
              <Label htmlFor="trip-records-date">Date</Label>
              <Input
                id="trip-records-date"
                type="date"
                value={date}
                onChange={(e) => {
                  setDatePicked(true);
                  setSelectedId(null);
                  if (e.target.value) setDate(e.target.value);
                }}
                className="w-44"
                data-testid="input-trips-date"
              />
            </div>
            <div className="space-y-1">
              <Label>Bus</Label>
              <Select value={busFilter} onValueChange={setBusFilter}>
                <SelectTrigger className="w-40" data-testid="select-trips-bus">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All buses</SelectItem>
                  {buses.map(([id, label]) => (
                    <SelectItem key={id} value={id}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Driver</Label>
              <Select value={driverFilter} onValueChange={setDriverFilter}>
                <SelectTrigger className="w-48" data-testid="select-trips-driver">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All drivers</SelectItem>
                  {drivers.map(([id, label]) => (
                    <SelectItem key={id} value={id}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {!selectedId && tools}
          </div>

          {isLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin" />
            </div>
          ) : isError ? (
            <p className="text-sm text-red-700" data-testid="text-trips-error">Couldn't load the trips. Please try again.</p>
          ) : trips.length === 0 ? (
            <p className="text-sm text-gray-600" data-testid="text-trips-empty">No trips on this day.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Run</TableHead>
                  <TableHead>Driver</TableHead>
                  <TableHead>Bus</TableHead>
                  <TableHead>Left at</TableHead>
                  <TableHead>Back at</TableHead>
                  <TableHead>Child check</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {trips.map((t) => (
                  <TableRow
                    key={t.id}
                    className={`cursor-pointer ${selectedId === t.id ? "bg-muted" : ""}`}
                    onClick={() => setSelectedId(t.id)}
                    data-testid={`row-trip-${t.id}`}
                  >
                    <TableCell className="font-medium">{t.run === "am" ? "AM" : "PM"}</TableCell>
                    <TableCell>{t.driverName || "-"}</TableCell>
                    <TableCell>{t.busNumber || "-"}</TableCell>
                    <TableCell>{formatTripTime(t.startedAt, timezone)}</TableCell>
                    <TableCell>{formatTripTime(t.endedAt, timezone)}</TableCell>
                    <TableCell>{childCheck(t, timezone)}</TableCell>
                    <TableCell>{statusBadge(t)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Detail */}
      {selectedId && (
        <Card data-testid="card-trip-detail">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button variant="ghost" className="print:hidden" onClick={() => setSelectedId(null)} data-testid="button-trip-back">
                <ArrowLeft className="w-4 h-4 mr-2" />
                All trips
              </Button>
              {tools}
            </div>
            {detail && (
              <>
                <CardTitle>
                  {detail.trip.run === "am" ? "AM" : "PM"} run, {detail.trip.localDate}
                </CardTitle>
                <CardDescription>
                  {detail.trip.routeName || "Route"} · Bus {detail.trip.busNumber || "-"} · {detail.trip.driverName || "-"} · Left{" "}
                  {formatTripTime(detail.trip.startedAt, detailZone)} · Back {formatTripTime(detail.trip.endedAt, detailZone)} · Child check{" "}
                  {childCheck(detail.trip, detailZone)} · Times in {detailZone}
                </CardDescription>
                {statusBadge(detail.trip)}
              </>
            )}
          </CardHeader>
          <CardContent>
            {detailLoading || !detail ? (
              <div className="flex justify-center py-8">
                <Loader2 className="w-6 h-6 animate-spin" />
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Place</TableHead>
                    <TableHead>What happened</TableHead>
                    <TableHead>Time</TableHead>
                    <TableHead>Recorded by</TableHead>
                    <TableHead>Note</TableHead>
                    {allowFix && <TableHead className="print:hidden" />}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {timeline.map(({ event: e, depth, replaced }) => {
                    const flag = eventFlag(e.source);
                    const strike = replaced ? "line-through text-gray-400" : "";
                    return (
                      <Fragment key={e.id}>
                        <TableRow data-testid={`row-trip-event-${e.id}`}>
                          <TableCell className={strike} style={{ paddingLeft: `${1 + depth * 1.5}rem` }}>
                            {depth > 0 && <span className="mr-1 text-gray-400">↳</span>}
                            {e.placeName || "-"}
                          </TableCell>
                          <TableCell className={strike}>{eventLabel(e.eventType)}</TableCell>
                          <TableCell className={strike}>{e.eventType === "void" ? "-" : formatTripTime(e.occurredAt, detailZone)}</TableCell>
                          <TableCell className={strike}>{e.recordedByName || "-"}</TableCell>
                          <TableCell>
                            {flag && (
                              <span className="text-sm">
                                <Badge variant="outline" className="mr-1">
                                  {flag}
                                </Badge>
                                {e.reason}
                              </span>
                            )}
                          </TableCell>
                          {allowFix && (
                            <TableCell className="print:hidden">
                              {!replaced && isFixableEvent(e) && (
                                <Button size="sm" variant="outline" onClick={() => openFix(e)} data-testid={`button-fix-time-${e.id}`}>
                                  Fix a time
                                </Button>
                              )}
                            </TableCell>
                          )}
                        </TableRow>
                      </Fragment>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {/* Fix a time (admin / Driver + Admin, never a master, never their own trip) */}
      <Dialog open={!!fixing} onOpenChange={(open) => { if (!open) setFixing(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Fix a time</DialogTitle>
            <DialogDescription>
              {fixing ? `${fixing.placeName || "Trip"}: ${eventLabel(fixing.eventType)} at ${formatTripTime(fixing.occurredAt, detailZone)}` : ""}
              . The recorded time stays in the history.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1">
              <Label htmlFor="fix-time">New time (same day, {detailZone})</Label>
              <Input
                id="fix-time"
                type="time"
                value={fixTime}
                disabled={fixRemove}
                onChange={(e) => setFixTime(e.target.value)}
                data-testid="input-fix-time"
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={fixRemove}
                onChange={(e) => setFixRemove(e.target.checked)}
                data-testid="checkbox-fix-remove"
              />
              Remove this time
            </label>
            <div className="space-y-1">
              <Label htmlFor="fix-reason">Reason (required)</Label>
              <Textarea
                id="fix-reason"
                value={fixReason}
                maxLength={200}
                onChange={(e) => setFixReason(e.target.value)}
                data-testid="input-fix-reason"
              />
            </div>
            {fixError && <p className="text-sm text-red-700" data-testid="text-fix-error">{fixError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFixing(null)}>
              Cancel
            </Button>
            <Button
              onClick={submitFix}
              disabled={fixMutation.isPending || !validFixReason(fixReason) || (!fixRemove && !fixTime)}
              data-testid="button-fix-save"
            >
              {fixMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
