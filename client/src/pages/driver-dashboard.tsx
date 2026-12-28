import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Progress } from "@/components/ui/progress";
import AppNavigation from "@/components/shared/Navigation";
import { MessagingPortal } from "@/components/shared/MessagingPortal";
import { PushPermissionCard } from "@/components/shared/PushPermissionCard";
import { parseInitialTab } from "@/lib/pushRoutes";
import { Link, useSearch, useLocation } from "wouter";
import { showViewSwitch } from "@/lib/driverView";
import { writeLastView } from "@/lib/driverView";
import { Geolocation } from "@capacitor/geolocation";
import { useQuery, useMutation, type QueryFunctionContext } from "@tanstack/react-query";
import { apiRequest, queryClient, getQueryFn } from "@/lib/queryClient";
import { isUnauthorizedError } from "@/lib/authUtils";
import { friendlyErrorText } from "@/lib/errorText";
import { newNoticeCount, type UnreadNoticeCounts } from "@/lib/noticeBadge";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { 
  MapPin, Clock, Users, CheckCircle, Fuel, AlertTriangle, Clipboard, 
  Plus, UserPlus, Route as RouteIcon, FileText, Settings, Car, 
  Calendar, TrendingUp, BarChart3, Wrench, User, Save, Power, Bus,
  Navigation, Timer, School, Bell, BarChart, MessageCircle, Home
} from "lucide-react";
import { driverCheckInSchema, type DriverCheckIn } from "@shared/schema";
import { Loader2, Send } from "lucide-react";
import { formatStoredDate } from "@/lib/localDate";
import { dropoffState, dropoffErrorText } from "@/lib/dropoff";
import { HelpCenter } from "@/components/shared/HelpCenter";
import { RouteSkipBanner } from "@/components/driver/RouteSkipBanner";
import { RunView } from "@/components/driver/RunView";
import { ChildCheckCard, TRIP_KEY } from "@/components/driver/ChildCheckCard";
import type { Trip } from "@/lib/runStops";
import { childCheckNeeded, currentRunOf, forRun, isChildCheckError } from "@/lib/runStops";
import { countStillOnBus, onBusTitle } from "@/lib/offDutyCheck";
import { myRoutes, shiftRouteFirst } from "@/lib/driverRouteLabel";
import { setKeepAwake } from "@/lib/keepAwake";

// Q301: the driver screen asks for its own route's attendance and tasks
// (?view=driver), so a Driver + Admin gets a driver's data here while the
// admin dashboard keeps company-wide data. The key keeps the plain path
// first, so invalidateQueries({ queryKey: [path] }) still refreshes it
// (prefix match); the URL is built here rather than by joining the key.
const DRIVER_VIEW_PARAM = "view=driver";
function driverViewQuery(path: "/api/student-attendance" | "/api/driver-tasks") {
  return {
    queryKey: [path, { view: "driver" }] as const,
    queryFn: (ctx: QueryFunctionContext) =>
      getQueryFn<unknown>({ on401: "returnNull" })({ ...ctx, queryKey: [`${path}?${DRIVER_VIEW_PARAM}`] }),
  };
}

// Q399b2: the fields the driver screen reads from today's attendance and school-visit rows (JSON dates are strings).
type DriverAttendanceRow = {
  id: string;
  studentId: string;
  status: string | null;
  createdAt: string;
  droppedOffAt: string | null;
  run?: string | null;
};
type DriverVisitRow = {
  id: string;
  schoolId: string;
  arrivedAt: string | null;
  departedAt: string | null;
  run?: string | null;
};

// Schema for driver route broadcast
const driverBroadcastSchema = z.object({
  title: z.string().min(1, "Title is required"),
  message: z.string().min(1, "Message is required"),
  type: z.enum(["info", "delay", "emergency", "route_change"]).default("info"),
});

// DriverRouteBroadcast Component - allows drivers to send notifications to all route parents
function DriverRouteBroadcast({ 
  assignedRouteId, 
  isOnDuty 
}: { 
  assignedRouteId?: string; 
  isOnDuty: boolean;
}) {
  const { toast } = useToast();
  const [isDialogOpen, setIsDialogOpen] = useState(false);

  const form = useForm<z.infer<typeof driverBroadcastSchema>>({
    resolver: zodResolver(driverBroadcastSchema),
    defaultValues: {
      title: "",
      message: "",
      type: "info",
    },
  });

  const sendNotificationMutation = useMutation({
    mutationFn: async (data: z.infer<typeof driverBroadcastSchema>) => {
      return apiRequest("/api/driver/system-notifications", "POST", {
        ...data,
        routeId: assignedRouteId,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/system-notifications"] });
      queryClient.invalidateQueries({ queryKey: ["/api/system-notifications/unread-count"] });
      setIsDialogOpen(false);
      form.reset();
      toast({
        title: "Success",
        description: "Notification sent to route parents",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: friendlyErrorText(error, "Failed to send notification"),
        variant: "destructive",
      });
    },
  });

  if (!isOnDuty || !assignedRouteId) {
    return (
      <Card className="border-dashed border-gray-300 bg-gray-50">
        <CardContent className="py-6 text-center text-gray-500">
          <Bell className="w-8 h-8 mx-auto mb-2 opacity-50" />
          <p>Go on duty with an assigned route to send notifications to parents</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Bell className="w-5 h-5 text-blue-600" />
              Broadcast to Route Parents
            </CardTitle>
            <CardDescription>
              Send a notification to all parents on your route
            </CardDescription>
          </div>
          <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
            <DialogTrigger asChild>
              <Button>
                <Send className="w-4 h-4 mr-2" />
                Send Alert
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Send Notification to Parents</DialogTitle>
                <DialogDescription>
                  This notification will be sent to all parents with students on your current route.
                </DialogDescription>
              </DialogHeader>
              <Form {...form}>
                <form onSubmit={form.handleSubmit((data) => sendNotificationMutation.mutate(data))} className="space-y-4">
                  <FormField
                    control={form.control}
                    name="type"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Notification Type</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder="Select type" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="info">General Info</SelectItem>
                            <SelectItem value="delay">Delay</SelectItem>
                            <SelectItem value="emergency">Emergency</SelectItem>
                            <SelectItem value="route_change">Route Change</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="title"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Title</FormLabel>
                        <FormControl>
                          <Input {...field} placeholder="e.g. Running 10 minutes late" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="message"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Message</FormLabel>
                        <FormControl>
                          <Textarea {...field} placeholder="Provide details for parents..." />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <div className="flex justify-end space-x-3 pt-4">
                    <Button type="button" variant="outline" onClick={() => setIsDialogOpen(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" disabled={sendNotificationMutation.isPending}>
                      {sendNotificationMutation.isPending ? (
                        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                      ) : (
                        <Send className="w-4 h-4 mr-2" />
                      )}
                      Send
                    </Button>
                  </div>
                </form>
              </Form>
            </DialogContent>
          </Dialog>
        </div>
      </CardHeader>
    </Card>
  );
}

// DriverAdminAlerts Component - shows alerts sent by admin to drivers
function DriverAdminAlerts() {
  const { data: notifications, isLoading } = useQuery({
    queryKey: ["/api/system-notifications"],
    retry: false,
    refetchInterval: 30000,
  });

  const adminAlerts = Array.isArray(notifications)
    ? notifications.filter((n: any) => n.senderRole === 'admin')
    : [];

  // Q526: the label uses the server's count (the list holds 200); also for a
  // Driver + Admin, whose reply counts the office's list.
  const { data: unreadNoticeCounts, isError: unreadNoticeCountsFailed } = useQuery<UnreadNoticeCounts>({
    queryKey: ["/api/system-notifications/unread-count"],
    retry: false,
    refetchInterval: 30000,
  });
  const newOfficeAlerts = newNoticeCount(
    unreadNoticeCountsFailed ? undefined : unreadNoticeCounts?.fromOffice,
    adminAlerts,
  );

  const getTypeIcon = (type: string) => {
    switch (type) {
      case "emergency": return <AlertTriangle className="w-4 h-4 text-red-600" />;
      case "delay": return <Clock className="w-4 h-4 text-orange-600" />;
      case "route_change": return <RouteIcon className="w-4 h-4 text-blue-600" />;
      default: return <Bell className="w-4 h-4 text-gray-600" />;
    }
  };

  const getTypeColor = (type: string) => {
    switch (type) {
      case "emergency": return "border-red-500 bg-red-50";
      case "delay": return "border-orange-500 bg-orange-50";
      case "route_change": return "border-blue-500 bg-blue-50";
      default: return "border-gray-300 bg-gray-50";
    }
  };

  if (isLoading) {
    return (
      <Card>
        <CardContent className="py-6 text-center">
          <Loader2 className="w-6 h-6 animate-spin mx-auto" />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2">
          <Bell className="w-5 h-5 text-purple-600" />
          Admin Alerts
          {newOfficeAlerts > 0 && (
            <Badge className="bg-red-500 text-white" data-testid="badge-new-office-alerts">
              {newOfficeAlerts} new
            </Badge>
          )}
        </CardTitle>
        <CardDescription>
          Important updates from administration
        </CardDescription>
      </CardHeader>
      <CardContent>
        {adminAlerts.length > 0 ? (
          <div className="space-y-3 max-h-64 overflow-y-auto">
            {adminAlerts.slice(0, 5).map((notification: any) => (
              <div 
                key={notification.id}
                className={`p-3 rounded-lg border-l-4 ${getTypeColor(notification.type)}`}
              >
                <div className="flex items-start gap-2">
                  {getTypeIcon(notification.type)}
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <h4 className="font-medium text-sm">{notification.title}</h4>
                      {!notification.isRead && (
                        <Badge variant="destructive" className="text-xs h-4">New</Badge>
                      )}
                    </div>
                    <p className="text-sm text-gray-600 mt-1">{notification.message}</p>
                    <p className="text-xs text-gray-400 mt-1">
                      {new Date(notification.createdAt).toLocaleString()}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-center py-4 text-gray-500">
            <Bell className="w-8 h-8 mx-auto mb-2 opacity-50" />
            <p className="text-sm">No alerts from administration</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// Form schemas
const assignDriverSchema = z.object({
  driverId: z.string().min(1, "Driver selection is required"),
  routeId: z.string().min(1, "Route selection is required"),
  busId: z.string().min(1, "Bus selection is required"),
});

// Q363: the phone's local clock time, e.g. "2:04 pm".
function formatClock(d: Date): string {
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase();
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

// Q363: the Shift Complete box from the off-duty reply's shiftSummary. A reply
// without one (an old server, or the shift report failed) gives the times we
// know and no totals, never zeros.
function shiftSummaryFromReply(reply: unknown, knownStart: Date | null) {
  const s = (reply && typeof reply === 'object' ? (reply as { shiftSummary?: unknown }).shiftSummary : undefined) as
    | Record<string, unknown>
    | undefined;
  const start = typeof s?.shiftStartTime === 'string' ? new Date(s.shiftStartTime) : null;
  const end = typeof s?.shiftEndTime === 'string' ? new Date(s.shiftEndTime) : null;
  const ok = !!s && !!start && !isNaN(start.getTime()) && !!end && !isNaN(end.getTime())
    && isCount(s.durationMinutes) && isCount(s.schoolsVisited) && isCount(s.studentsPresent)
    && isCount(s.studentsAbsent) && isCount(s.studentsDroppedOff);
  if (!ok || !s || !start || !end) {
    return { start: knownStart, end: new Date(), totals: null };
  }
  return {
    start,
    end,
    totals: {
      durationMinutes: s.durationMinutes as number,
      schoolsVisited: s.schoolsVisited as number,
      studentsPresent: s.studentsPresent as number,
      studentsAbsent: s.studentsAbsent as number,
      studentsDroppedOff: s.studentsDroppedOff as number,
    },
  };
}

// Q373: a check-in on another driver's route fails with
// "409: {\"code\":\"ROUTE_HAS_DRIVER\",...}" (throwIfResNotOk). Returns the
// server's question and the current driver's first name, or null for any
// other error.
function routeTakeoverFromError(error: unknown): { message: string; firstName: string | null } | null {
  const text = error instanceof Error ? error.message : String(error ?? "");
  const match = /^409: ([\s\S]*)$/.exec(text);
  if (!match) return null;
  try {
    const body: unknown = JSON.parse(match[1]);
    if (!body || typeof body !== "object") return null;
    const b = body as { code?: unknown; message?: unknown; currentDriverFirstName?: unknown };
    if (b.code !== "ROUTE_HAS_DRIVER" || typeof b.message !== "string") return null;
    return {
      message: b.message,
      firstName: typeof b.currentDriverFirstName === "string" && b.currentDriverFirstName ? b.currentDriverFirstName : null,
    };
  } catch {
    return null;
  }
}

// Q393n2: the check-in reply is the driver who was checked in (trimmed), or null.
type CheckInReply = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  assignedRouteId: string | null;
  isOnDuty: boolean;
} | null;

// The check-in form's empty values (Q395b: the dialog opens with the caller as driverId).
const CHECK_IN_DEFAULTS: DriverCheckIn = {
  driverId: "",
  fuelLevel: "Full",
  interiorClean: true,
  exteriorClean: true,
  routeId: "",
  busId: "",
};

export default function DriverDashboard() {
  const { toast } = useToast();
  const { isAuthenticated, isLoading, user } = useAuth();
  const [currentLocation, setCurrentLocation] = useState({ lat: 40.7128, lng: -74.0060 });
  // A push tap opens "/?tab=messages": only an existing tab value is accepted.
  const search = useSearch();
  const [activeTab, setActiveTab] = useState<string>(() => parseInitialTab(search) ?? "overview");
  useEffect(() => {
    const tab = parseInitialTab(search);
    if (tab) setActiveTab(tab);
  }, [search]);
  const [isOnDuty, setIsOnDuty] = useState((user as any)?.isOnDuty || false);
  // Q393c: "Run" is the default tab when on duty with a route. Set once the
  // user has loaded (the first useState runs before the user arrives); a
  // ?tab= from a push tap wins.
  const runDefaultSet = useRef(false);
  useEffect(() => {
    if (runDefaultSet.current || !user) return;
    runDefaultSet.current = true;
    if (parseInitialTab(search)) return;
    if ((user as any)?.isOnDuty && (user as any)?.assignedRouteId) setActiveTab("run");
  }, [user, search]);
  // Q393c: a 409 CHILD_CHECK_REQUIRED (End shift or the header homebase
  // button) opens the Run tab at its child-check card.
  const [childCheckFocus, setChildCheckFocus] = useState(0);

  // Q383a: the screen stays awake while on duty (the location timer stops
  // when the phone locks). The cleanup lets it sleep again: off duty,
  // leaving this screen, or logout (which unmounts it).
  useEffect(() => {
    if (!isOnDuty) return;
    void setKeepAwake(true);
    return () => {
      void setKeepAwake(false);
    };
  }, [isOnDuty]);
  // Q384: Admin view while on duty asks first (location sending stops there).
  const [confirmAdminView, setConfirmAdminView] = useState(false);
  // Q392: driving-safety popup before going on duty.
  const [showSafetyDialog, setShowSafetyDialog] = useState(false);
  const [, navigate] = useLocation();
  const goToAdminView = () => {
    if ((user as any)?.id != null) writeLastView((user as any).id, 'admin');
    navigate('/');
  };
  const handleAdminViewClick = (event: React.MouseEvent) => {
    if (isOnDuty) {
      event.preventDefault();
      setConfirmAdminView(true);
      return;
    }
    if ((user as any)?.id != null) writeLastView((user as any).id, 'admin');
  };
  const [showDutyDialog, setShowDutyDialog] = useState(false);
  const [showCheckInDialog, setShowCheckInDialog] = useState(false);
  // Q373: the route belongs to another driver; ask before taking it over.
  const [routeTakeover, setRouteTakeover] = useState<{
    message: string;
    firstName: string | null;
    data: DriverCheckIn;
  } | null>(null);
  const [selectedDriverId, setSelectedDriverId] = useState("");
  // Q363: built from the server's off-duty reply (shiftSummary), never from
  // cached data. totals is null when the reply had none ("Totals not available").
  const [shiftSummary, setShiftSummary] = useState<{
    start: Date | null;
    end: Date;
    totals: {
      durationMinutes: number;
      schoolsVisited: number;
      studentsPresent: number;
      studentsAbsent: number;
      studentsDroppedOff: number;
    } | null;
  } | null>(null);

  // Update duty status when user data changes
  useEffect(() => {
    if ((user as any)?.isOnDuty !== undefined) {
      setIsOnDuty((user as any).isOnDuty);
    }
  }, [(user as any)?.isOnDuty]);

  // Initialize check-in form
  const checkInForm = useForm<DriverCheckIn>({
    resolver: zodResolver(driverCheckInSchema),
    defaultValues: CHECK_IN_DEFAULTS,
  });

  // Driver check-in mutation - ties all duty actions together
  const checkInMutation = useMutation({
    mutationFn: async (data: DriverCheckIn & { takeOver?: boolean }) => {
      // Perform check-in which also activates route. A 409 (another driver's
      // route) throws here, so activate-route runs only after a success.
      const result = await apiRequest("/api/driver-check-in", "POST", data);
      
      // Also activate route after check-in. Q395b: activate-route acts on the
      // CALLER's bus, so only when the caller checked in themself.
      if (data.driverId === user?.id) {
        try {
          await apiRequest("/api/driver/activate-route", "POST", {});
        } catch (e) {
          console.log("Route activation after check-in - handled by check-in");
        }
      }
      
      return result;
    },
    onSuccess: async (result: CheckInReply) => {
      setRouteTakeover(null);
      // First, refetch user data to get updated assignedRouteId
      await queryClient.refetchQueries({ queryKey: ["/api/auth/user"] });

      // Q395b: the reply is the driver who was checked in. Only the caller's own
      // check-in changes this screen's duty state, and only as the server says.
      const checkedInSelf = !!result && result.id === user?.id;
      if (checkedInSelf) {
        setIsOnDuty(!!result.isOnDuty);
      }
      setShowCheckInDialog(false);
      checkInForm.reset();
      
      // Now refetch all route-related data with fresh user data
      queryClient.invalidateQueries({ queryKey: ["/api/routes"] });
      queryClient.invalidateQueries({ queryKey: ["/api/drivers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/on-duty-drivers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/buses"] });
      
      // Force refetch route data queries
      await queryClient.refetchQueries({ queryKey: ["/api/driver-route-students"] });
      await queryClient.refetchQueries({ queryKey: ["/api/driver-route-stops"] });
      await queryClient.refetchQueries({ queryKey: ["/api/driver-route-schools"] });
      queryClient.invalidateQueries({ queryKey: ["/api/driver-school-visits"] });
      queryClient.invalidateQueries({ queryKey: ["/api/student-attendance"] });
      queryClient.invalidateQueries({ queryKey: ["/api/messages/contacts"] });
      queryClient.invalidateQueries({ queryKey: ["/api/messages/conversations"] });
      
      if (checkedInSelf) {
        toast({
          title: "Checked In Successfully",
          description: "You are now on duty with route activated. Drive safely!",
        });
      } else {
        // First name only.
        toast({ title: `Checked in ${result?.firstName || "the driver"}` });
      }
    },
    onError: (error, variables) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/auth";
        }, 500);
        return;
      }
      // Q373: the route belongs to another driver; ask (AlertDialog) and keep
      // the check-in dialog open.
      const takeover = routeTakeoverFromError(error);
      if (takeover) {
        const { takeOver: _ignored, ...data } = variables;
        setRouteTakeover({ ...takeover, data });
        return;
      }
      toast({
        title: "Error",
        description: friendlyErrorText(error, "Failed to check in. Please try again."),
        variant: "destructive",
      });
    },
  });

  // Form instances
  const assignDriverForm = useForm({
    resolver: zodResolver(assignDriverSchema),
    defaultValues: {
      driverId: "",
      routeId: "",
      busId: "",
    },
  });

  // Update duty status from user data
  useEffect(() => {
    if (user) {
      setIsOnDuty((user as any).isOnDuty || false);
    }
  }, [user]);

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      toast({
        title: "Unauthorized",
        description: "You are logged out. Logging in again...",
        variant: "destructive",
      });
      setTimeout(() => {
        window.location.href = "/auth";
      }, 500);
      return;
    }
  }, [isAuthenticated, isLoading, toast]);

  const { data: students } = useQuery({
    queryKey: ["/api/students"],
    // A plain driver gets 403 here; they use /api/driver-route-students.
    enabled: !!user && user.role !== 'driver',
    retry: false,
  });

  const { data: routes } = useQuery({
    queryKey: ["/api/routes"],
    enabled: !!user,
    retry: false,
    // Newly assigned route shows within 30 s on duty; paused off duty (initial load still runs).
    refetchInterval: isOnDuty ? 30000 : false,
  });

  // Query for available routes during check-in
  const { data: availableRoutes } = useQuery({
    queryKey: ["/api/available-routes"],
    enabled: !!user && showCheckInDialog,
    retry: false,
  });

  // Query for available buses during check-in
  const { data: availableBuses } = useQuery({
    queryKey: ["/api/available-buses"],
    enabled: !!user && showCheckInDialog,
    retry: false,
  });

  // Query for all drivers from administration for check-in
  const { data: adminDrivers } = useQuery({
    queryKey: ["/api/driver-profiles-checkin"],
    enabled: !!user && showCheckInDialog,
    retry: false,
  });

  // Query for students on assigned route - always enabled when on duty, backend returns empty if no route
  const { data: routeStudents, refetch: refetchRouteStudents } = useQuery({
    queryKey: ["/api/driver-route-students"],
    enabled: !!user && isOnDuty,
    retry: false,
  });

  // Query for route stops - always enabled when on duty, backend returns empty if no route
  const { data: routeStops, refetch: refetchRouteStops } = useQuery({
    queryKey: ["/api/driver-route-stops"],
    enabled: !!user && isOnDuty,
    retry: false,
  });

  // Query for route schools - always enabled when on duty, backend returns empty if no route
  const { data: routeSchools, refetch: refetchRouteSchools } = useQuery({
    queryKey: ["/api/driver-route-schools"],
    enabled: !!user && isOnDuty,
    retry: false,
  });

  // Q415: the shift route's row, from the routes list already loaded (the
  // server adds a covering driver's shift route on duty). There is no
  // GET /api/routes/<id>, so the old per-id query always 404'd.
  const assignedRoute: { id: string; name: string; description?: string; estimatedDuration?: number } | undefined = Array.isArray(routes)
    ? routes.find((r: any) => r.id === (user as any)?.assignedRouteId)
    : undefined;

  // Query for today's school visits (arrival/departure tracking) - always enabled when on duty
  const { data: schoolVisits, refetch: refetchSchoolVisits } = useQuery({
    queryKey: ["/api/driver-school-visits"],
    enabled: !!user && isOnDuty,
    retry: false,
  });

  // Today's bus journey — used to disable the Arrived-at-Homebase button once
  // it has been recorded. The endpoint returns null if no journey has started.
  const { data: todayJourney } = useQuery<{ id: string; arriveHomebaseAt: string | null } | null>({
    queryKey: ["/api/driver/today-journey"],
    enabled: !!user && isOnDuty,
    retry: false,
  });
  const hasArrivedHomebase = !!todayJourney?.arriveHomebaseAt;

  // Query for completed stops today - used to show which stops the driver has arrived at
  const assignedRouteId = (user as any)?.assignedRouteId;

  // Q395b: today's open trip for the Run tab's no-route branch (RunView reads the same key).
  const { data: dashTripData, isError: dashTripError, refetch: retryDashTrip } = useQuery<{ trip: Trip | null }>({
    queryKey: TRIP_KEY,
    enabled: !!user && isOnDuty,
    retry: false,
  });
  const noRouteOpenTrip = dashTripData?.trip && dashTripData.trip.status === "open" ? dashTripData.trip : null;
  const { data: completedStops, refetch: refetchCompletedStops } = useQuery<any[]>({
    queryKey: ["/api/routes", assignedRouteId, "completed-stops"],
    enabled: !!user && isOnDuty && !!assignedRouteId,
    retry: false,
  });

  // Mutation to mark a stop as completed (arrived)
  const markStopCompletedMutation = useMutation({
    mutationFn: async ({ routeStopId, routeId, stopSequence }: { routeStopId: string; routeId: string; stopSequence: number }) => {
      return apiRequest("/api/driver/mark-stop-completed", "POST", {
        routeStopId,
        routeId,
        stopSequence,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/routes", assignedRouteId, "completed-stops"] });
      toast({
        title: "Success",
        description: "Stop marked as arrived. Parents have been notified.",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: friendlyErrorText(error, "Failed to mark stop"),
        variant: "destructive",
      });
    },
  });

  const showChildCheck = () => {
    setActiveTab("run");
    setChildCheckFocus((n) => n + 1);
    queryClient.invalidateQueries({ queryKey: TRIP_KEY });
    toast({ title: "Check the bus for children first", variant: "destructive" });
  };

  // Mutation: explicitly stamp arriveHomebaseAt without going off duty.
  const arriveHomebaseMutation = useMutation({
    mutationFn: async () => apiRequest("/api/driver/arrive-homebase", "POST", {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/driver/today-journey"] });
      queryClient.invalidateQueries({ queryKey: ["/api/driver/trips/current"] });
      toast({
        title: "Arrived at Homebase",
        description: "Arrival logged. Click End Shift when you're ready to go off duty.",
      });
    },
    onError: (error: any) => {
      // Q393c: an open trip with no child check (I3): never a generic error.
      if (isChildCheckError(error)) {
        showChildCheck();
        return;
      }
      toast({
        title: "Error",
        description: friendlyErrorText(error, "Failed to log arrival at homebase"),
        variant: "destructive",
      });
    },
  });

  // Query for today's student attendance - always enabled when on duty
  const { data: studentAttendanceData } = useQuery({
    ...driverViewQuery("/api/student-attendance"),
    enabled: !!user && isOnDuty,
    retry: false,
    refetchInterval: 15000,
  });

  // Q397b: the Students tab and the stops list show only the rows of the run the
  // server writes taps into (`currentRun` from trips/current). Never the Run
  // tab's AM/PM choice: this tab can mark with no trip open.
  const currentRun = currentRunOf(dashTripData);
  // Q399b2 (item 16): the two queries reply `unknown` (driverViewQuery / the default fetcher), so
  // they are narrowed here to the few fields this screen reads.
  const runAttendance = forRun(studentAttendanceData as DriverAttendanceRow[] | undefined, currentRun);
  // Q406: an open trip with no child check goes through the server's child-check flow instead of the warning.
  const skipOffDutyWarning = childCheckNeeded(noRouteOpenTrip);
  // Q406b: children still marked on the bus in the CURRENT run only (runAttendance, what the Students tab shows).
  // An earlier run's rows can't be marked from this screen, so counting them would warn at every End Shift.
  const stillOnBus = skipOffDutyWarning ? 0 : countStillOnBus(runAttendance);
  const [confirmOffDuty, setConfirmOffDuty] = useState<number | null>(null);
  // Q414: keeps the last count while the dialog fades out (no "null children").
  // Q422: written in toggleDutyStatus when the dialog opens, never during render.
  const shownOffDutyCount = useRef(0);
  const runVisits = forRun(schoolVisits as DriverVisitRow[] | undefined, currentRun);
  const runCompletedStops = forRun(completedStops, currentRun);

  const { data: buses } = useQuery({
    queryKey: ["/api/buses"],
    enabled: !!user,
    retry: false,
    refetchInterval: isOnDuty ? 30000 : false,
  });

  const { data: driverTasks } = useQuery({
    ...driverViewQuery("/api/driver-tasks"),
    enabled: !!user,
    retry: false,
    refetchInterval: 30000,
  });

  // Query for all drivers to allow selection
  const { data: allDrivers } = useQuery({
    queryKey: ["/api/driver-names"],
    enabled: !!user,
    retry: false,
  });

  // Query for admin requests and assignments
  const { data: adminRequests } = useQuery({
    queryKey: ["/api/admin-requests"],
    enabled: !!user,
    retry: false,
    refetchInterval: 30000,
  });

  // Query for unread messages count
  const { data: unreadMessagesData } = useQuery<{ unreadCount: number }>({
    queryKey: ["/api/messages/unread-count"],
    enabled: !!user,
    retry: false,
    refetchInterval: 30000, // Refresh every 30 seconds
  });

  // Get pending tasks count (tasks not completed)
  const pendingTasksCount = Array.isArray(driverTasks) 
    ? driverTasks.filter((task: any) => task.status !== 'completed').length 
    : 0;

  // Q415: my usual routes, plus the shift route while on duty (covering another driver's route).
  const assignedRoutes = myRoutes(Array.isArray(routes) ? (routes as any[]) : [], (user as any)?.id, isOnDuty, assignedRouteId);
  // Q415: the My Route Assignments tab lists the usual routes only, never the
  // covering route: its student count needs the company students list, which a
  // plain driver can't load.
  const usualRoutes = assignedRoutes.filter((route: any) => route.driverId === (user as any)?.id);

  // Get bus assigned to current driver (only one bus allowed per driver)
  const assignedBus = Array.isArray(buses) 
    ? buses.find((bus: any) => bus.driverId === (user as any)?.id) 
    : null;

  // Q151: toast only when the assigned bus id changes during this visit. Keyed
  // on the id (the bus object is new on every /api/buses refetch and GPS post);
  // the first load after a mount (reload, remount, user switch) never toasts.
  const lastBusIdRef = useRef<string | null | undefined>(undefined); // undefined = not loaded yet
  const assignedBusId: string | null = assignedBus?.id ?? null;
  const busesLoaded = Array.isArray(buses);
  useEffect(() => {
    if (!busesLoaded) return; // wait for the first /api/buses load
    if (lastBusIdRef.current === undefined) {
      lastBusIdRef.current = assignedBusId; // first load: remember, no toast
      return;
    }
    if (assignedBusId !== lastBusIdRef.current) {
      lastBusIdRef.current = assignedBusId;
      if (assignedBusId && assignedBus) {
        toast({
          title: "Bus Assignment Updated",
          description: `You are now assigned to Bus #${assignedBus.busNumber}`,
          duration: 4000,
        });
      }
    }
  }, [assignedBusId, busesLoaded, toast]);

  // State for location sharing
  const [isLocationSharing, setIsLocationSharing] = useState(false);
  const [lastLocationUpdate, setLastLocationUpdate] = useState<Date | null>(null);
  const [locationError, setLocationError] = useState<string | null>(null);
  const permissionDeniedRef = useRef(false);

  // Auto-update location every 30 seconds when on duty with assigned bus
  useEffect(() => {
    if (!isOnDuty || !assignedBus?.id) {
      setIsLocationSharing(false);
      setLocationError(null);
      permissionDeniedRef.current = false;
      return;
    }

    const updateLocation = async () => {
      // Once the driver has explicitly denied permission, stop polling.
      // OS/browsers cache the denial and won't re-prompt; retrying wastes
      // battery and floods the console. Driver must toggle duty off/on (or
      // change device settings) to re-initiate.
      if (permissionDeniedRef.current) return;

      try {
        // @capacitor/geolocation routes to CoreLocation on iOS, Android's
        // FusedLocationProvider on Android, and navigator.geolocation on web.
        const position = await Geolocation.getCurrentPosition({
          enableHighAccuracy: true,
          timeout: 10000,
        });

        try {
          await apiRequest('/api/driver/update-location', 'POST', {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            speed: position.coords.speed ? Math.round(position.coords.speed * 2.237) : 0 // m/s → mph
          });
          queryClient.invalidateQueries({ queryKey: ['/api/buses'] });
          setIsLocationSharing(true);
          setLastLocationUpdate(new Date());
          setLocationError(null);
        } catch (postError) {
          console.error('Location update failed:', postError);
          setIsLocationSharing(false);
          setLocationError('Could not reach the server. Retrying in 30 seconds.');
        }
      } catch (error: any) {
        // Capacitor preserves W3C `.code` on web; on native iOS/Android the
        // rejection is an Error whose `.message` includes "denied",
        // "unavailable", "timeout" etc. Match both shapes.
        setIsLocationSharing(false);
        const code = error?.code;
        const msg = String(error?.message || '').toLowerCase();
        const isDenied = code === 1 || /denied|disallowed|not authorized/.test(msg);
        const isUnavailable = code === 2 || /unavailable|disabled|location services/.test(msg);
        const isTimeout = code === 3 || /timeout/.test(msg);

        if (isDenied) {
          permissionDeniedRef.current = true;
          setLocationError(
            'Location permission denied. Parents cannot see the bus until you enable location access in your device settings.'
          );
          toast({
            title: 'Location sharing disabled',
            description: 'Parents cannot see the bus. Enable location access in your device settings.',
            variant: 'destructive',
          });
        } else if (isUnavailable) {
          setLocationError('GPS signal unavailable. Retrying in 30 seconds.');
        } else if (isTimeout) {
          setLocationError('GPS signal timed out. Retrying in 30 seconds.');
        } else {
          setLocationError('Location unavailable. Retrying in 30 seconds.');
        }
      }
    };

    updateLocation();
    const intervalId = setInterval(updateLocation, 30000);
    return () => clearInterval(intervalId);
  }, [isOnDuty, assignedBus?.id, toast]);

  // Mutations
  const completeTaskMutation = useMutation({
    mutationFn: async (taskId: string) => {
      return apiRequest(`/api/driver-tasks/${taskId}/complete`, "PUT", {});
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/driver-tasks"] });
      toast({
        title: "Task Completed",
        description: "The task has been marked as completed.",
      });
    },
    onError: (error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/auth";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: "Failed to complete task",
        variant: "destructive",
      });
    },
  });

  // Acknowledge admin request mutation
  const acknowledgeRequestMutation = useMutation({
    mutationFn: async (requestId: string) => {
      return await apiRequest(`/api/admin-requests/${requestId}/acknowledge`, "PATCH", {});
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin-requests"] });
      toast({
        title: "Request Acknowledged",
        description: "Request moved to Recent Communications",
      });
    },
    onError: (error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/auth";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: "Failed to acknowledge request",
        variant: "destructive",
      });
    },
  });

  // Complete admin request mutation
  const completeRequestMutation = useMutation({
    mutationFn: async (requestId: string) => {
      return await apiRequest(`/api/admin-requests/${requestId}/complete`, "PATCH", {});
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin-requests"] });
      toast({
        title: "Request Completed",
        description: "Task marked as completed",
      });
    },
    onError: (error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/auth";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: "Failed to complete request",
        variant: "destructive",
      });
    },
  });

  // Duty status toggle mutation - ties all duty actions together
  const toggleDutyMutation = useMutation({
    mutationFn: async (onDutyStatus: boolean) => {
      // Only for the fallback (a reply without shiftSummary): the start time we know.
      const knownStart = !onDutyStatus && isOnDuty && user?.dutyStartTime ? new Date(user.dutyStartTime) : null;
      // Update duty status
      const result = await apiRequest("/api/driver/duty-status", "PATCH", {
        isOnDuty: onDutyStatus
      });
      // Q363: the Shift Complete box shows the server's numbers for this shift.
      // Q395b: not when the server says nothing changed (already off duty).
      if (!onDutyStatus && isOnDuty && !result?.unchanged) {
        setShiftSummary(shiftSummaryFromReply(result, knownStart));
      }
      
      // Also activate/deactivate route (update bus status) when going on/off duty
      if (onDutyStatus) {
        try {
          await apiRequest("/api/driver/activate-route", "POST", {});
        } catch (e) {
          console.log("Route activation skipped - no bus/route assigned");
        }
      } else if (!result?.unchanged) {
        // Q393n2: not when the server says the driver was already off duty.
        try {
          await apiRequest("/api/driver/deactivate-route", "POST", {});
        } catch (e) {
          console.log("Route deactivation skipped - no bus/route assigned");
        }
      }
      
      return result;
    },
    onSuccess: async (updatedUser) => {
      // First, refetch user data to ensure fresh state
      await queryClient.refetchQueries({ queryKey: ["/api/auth/user"] });
      
      setIsOnDuty(updatedUser.isOnDuty);
      // Q395c: off duty, drop today's trip from the cache (the query is disabled
      // off duty, so its data would linger and show a stale child-check card).
      if (!updatedUser.isOnDuty) {
        queryClient.removeQueries({ queryKey: TRIP_KEY });
      }

      
      // Invalidate all related queries to refresh data
      queryClient.invalidateQueries({ queryKey: ["/api/on-duty-drivers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/buses"] });
      queryClient.invalidateQueries({ queryKey: ["/api/routes"] });
      
      // Force refetch route data queries if going on duty
      if (updatedUser.isOnDuty) {
        await queryClient.refetchQueries({ queryKey: ["/api/driver-route-students"] });
        await queryClient.refetchQueries({ queryKey: ["/api/driver-route-stops"] });
        await queryClient.refetchQueries({ queryKey: ["/api/driver-route-schools"] });
        queryClient.invalidateQueries({ queryKey: ["/api/driver-school-visits"] });
        queryClient.invalidateQueries({ queryKey: ["/api/student-attendance"] });
        queryClient.invalidateQueries({ queryKey: ["/api/messages/contacts"] });
        queryClient.invalidateQueries({ queryKey: ["/api/messages/conversations"] });
      }
      
      // Q395b: the server's no-op reply (already in that state).
      if (updatedUser?.unchanged) {
        toast({ title: updatedUser.isOnDuty ? "You were already on duty" : "You were already off duty" });
        return;
      }

      toast({
        title: updatedUser.isOnDuty ? "Now On Duty" : "Now Off Duty",
        description: updatedUser.isOnDuty 
          ? "You are now on duty - route activated" 
          : "You are now off duty - route deactivated",
      });
    },
    onError: (error: any) => {
      // Q393c: End shift with an open trip and no child check (I3): never a generic error.
      if (isChildCheckError(error)) {
        showChildCheck();
        return;
      }
      console.error("Error toggling duty status:", error);
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/auth";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: "Failed to update duty status",
        variant: "destructive",
      });
    },
  });

  const toggleDutyStatus = () => {
    if (!isOnDuty) {
      // Q392: going on duty shows the driving-safety popup first; its OK opens check-in
      setShowSafetyDialog(true);
    } else {
      // Q406: children still on the bus → warn first (never block); "Go off duty anyway" goes on.
      if (stillOnBus > 0) shownOffDutyCount.current = stillOnBus;
      if (stillOnBus > 0) { setConfirmOffDuty(stillOnBus); return; }
      toggleDutyMutation.mutate(false);
    }
  };



  const handleConfirmDuty = () => {
    if (selectedDriverId) {
      toggleDutyMutation.mutate(true);
      setShowDutyDialog(false);
    }
  };

  // Route activation mutations
  const activateRouteMutation = useMutation({
    mutationFn: async () => {
      return apiRequest("/api/driver/activate-route", "POST", {});
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/buses"] });
      toast({
        title: "Route Activated",
        description: `Your route is now active and visible to administrators.`,
      });
    },
    onError: (error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/auth";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: "Failed to activate route",
        variant: "destructive",
      });
    },
  });

  const deactivateRouteMutation = useMutation({
    mutationFn: async () => {
      return apiRequest("/api/driver/deactivate-route", "POST", {});
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/buses"] });
      toast({
        title: "Route Ended",
        description: `Your route has been deactivated. Shift ended.`,
      });
    },
    onError: (error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/auth";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: "Failed to deactivate route",
        variant: "destructive",
      });
    },
  });

  // School arrival mutation
  const schoolArrivalMutation = useMutation({
    mutationFn: async (schoolId: string) => {
      return await apiRequest("/api/driver-school-arrival", "POST", { schoolId });
    },
    onSuccess: () => {
      refetchSchoolVisits();
      toast({
        title: "Arrival Recorded",
        description: "School arrival time has been successfully recorded.",
      });
    },
    onError: (error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/auth";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: "Failed to record school arrival. Please try again.",
        variant: "destructive",
      });
    },
  });

  // School departure mutation
  const schoolDepartureMutation = useMutation({
    mutationFn: async (visitId: string) => {
      return await apiRequest("/api/driver-school-departure", "POST", { visitId });
    },
    onSuccess: () => {
      refetchSchoolVisits();
      toast({
        title: "Departure Recorded",
        description: "School departure time has been successfully recorded.",
      });
    },
    onError: (error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/auth";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: "Failed to record school departure. Please try again.",
        variant: "destructive",
      });
    },
  });

  // Student attendance mutations
  const markAttendanceMutation = useMutation({
    mutationFn: async ({ studentId, status }: { studentId: string; status: "present" | "absent" }) => {
      return await apiRequest("/api/student-attendance", "POST", { studentId, status });
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ["/api/student-attendance"] });
      const statusColor = variables.status === "present" ? "green" : "blue";
      toast({
        title: "Attendance Recorded",
        description: `Student marked as ${variables.status}`,
        className: variables.status === "present" ? "border-green-500" : "border-blue-500",
      });
    },
    onError: (error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/auth";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: "Failed to record attendance. Please try again.",
        variant: "destructive",
      });
    },
  });

  // T2b: "Off the bus" (E5). The server takes exactly { studentId } (.strict())
  // and answers 200 whether it's the first drop-off or a repeat (no second push).
  const dropoffMutation = useMutation({
    mutationFn: async ({ studentId }: { studentId: string }) => {
      return await apiRequest("/api/driver/student-dropoff", "POST", { studentId });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/student-attendance"] });
      toast({
        title: "Marked off the bus",
        className: "border-green-500",
      });
    },
    onError: (error) => {
      if (isUnauthorizedError(error)) {
        toast({
          title: "Unauthorized",
          description: "You are logged out. Logging in again...",
          variant: "destructive",
        });
        setTimeout(() => {
          window.location.href = "/auth";
        }, 500);
        return;
      }
      toast({
        title: "Error",
        description: dropoffErrorText(error),
        variant: "destructive",
      });
    },
  });

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-lg">Loading...</div>
      </div>
    );
  }

  // Get drivers from API or use fallback
  const availableDrivers = Array.isArray(allDrivers) && allDrivers.length > 0 
    ? allDrivers.map((driver: any) => ({ id: driver.id, name: driver.firstName && driver.lastName ? `${driver.firstName} ${driver.lastName}` : driver.name || 'Unknown Driver' }))
    : [
        { id: "1", name: "John Smith" },
        { id: "2", name: "Sarah Johnson" },
        { id: "3", name: "Mike Wilson" },
      ];

  return (
    <div className="min-h-screen bg-background safe-area-page-below-nav">
      <AppNavigation />
      
      {/* Header */}
      <div className="bg-primary text-white py-4 sm:py-6">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold">Driver Management Dashboard</h1>
              <p className="text-blue-100 text-sm sm:text-base">Comprehensive bus fleet and student management</p>
            </div>
            <div className="flex items-center space-x-3">
              {/* Q294: a Driver + Admin can switch back to the admin dashboard. */}
              {showViewSwitch(user) && (
                <Button asChild size="sm" variant="secondary" data-testid="button-admin-view" onClick={handleAdminViewClick}>
                  <Link href="/">
                    <Settings className="w-4 h-4 mr-2" />
                    Admin view
                  </Link>
                </Button>
              )}
              {isOnDuty && (
                <Button
                  onClick={() => arriveHomebaseMutation.mutate()}
                  disabled={arriveHomebaseMutation.isPending || hasArrivedHomebase}
                  size="sm"
                  className={hasArrivedHomebase
                    ? "bg-blue-900 text-blue-100 cursor-not-allowed"
                    : "bg-blue-600 hover:bg-blue-700 text-white"
                  }
                  data-testid="button-arrive-homebase"
                >
                  <Home className="w-4 h-4 mr-2" />
                  {arriveHomebaseMutation.isPending
                    ? "Logging..."
                    : hasArrivedHomebase
                      ? "Arrived at Homebase"
                      : "Arrived at Homebase"
                  }
                </Button>
              )}
              <Button
                onClick={toggleDutyStatus}
                disabled={toggleDutyMutation.isPending}
                size="sm"
                className={isOnDuty
                  ? "bg-green-600 hover:bg-green-700 text-white"
                  : "bg-gray-600 hover:bg-gray-700 text-white"
                }
                data-testid="button-duty-toggle"
              >
                <Power className="w-4 h-4 mr-2" />
                {toggleDutyMutation.isPending
                  ? "Updating..."
                  : isOnDuty
                    ? "End Shift"
                    : "Start Route from Homebase"
                }
              </Button>
              <Badge
                variant="secondary"
                className={isOnDuty ? "bg-green-500" : "bg-gray-500"}
              >
                <CheckCircle className="w-4 h-4 mr-1" />
                {isOnDuty ? "Available" : "Unavailable"}
              </Badge>
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        {/* Quick Stats */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8">
          <Card>
            <CardContent className="p-6">
              <div className="flex items-center">
                <Users className="h-8 w-8 text-blue-600" />
                <div className="ml-4">
                  {/* Q162: the students on this shift route, the same list as the Students tab.
                      D2 (Q415): off duty the list isn't loaded, so a dash and a hint, not 0. */}
                  <p className="text-2xl font-semibold">{isOnDuty ? (Array.isArray(routeStudents) ? routeStudents.length : 0) : "—"}</p>
                  <p className="text-gray-600">Route Students</p>
                  {!isOnDuty && <p className="text-xs text-gray-500" data-testid="text-route-students-off-duty">Go on duty to see your students</p>}
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <div className="flex items-center">
                <RouteIcon className="h-8 w-8 text-green-600" />
                <div className="ml-4">
                  <p className="text-2xl font-semibold">{Array.isArray(routes) ? routes.length : 0}</p>
                  <p className="text-gray-600">Active Routes</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <div className="flex items-center">
                <Car className="h-8 w-8 text-purple-600" />
                <div className="ml-4">
                  <p className="text-2xl font-semibold">{Array.isArray(buses) ? buses.length : 0}</p>
                  <p className="text-gray-600">Fleet Size</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <div className="flex items-center">
                <Clipboard className="h-8 w-8 text-orange-600" />
                <div className="ml-4">
                  <p className="text-2xl font-semibold">{Array.isArray(driverTasks) ? driverTasks.length : 0}</p>
                  <p className="text-gray-600">Pending Tasks</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Main Content Tabs */}
        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
          <TabsList className="flex w-full justify-start overflow-x-auto no-scrollbar h-auto p-1">
            <TabsTrigger value="run" className="shrink-0" data-testid="tab-run">Run</TabsTrigger>
            <TabsTrigger value="overview" className="shrink-0">Overview</TabsTrigger>
            <TabsTrigger value="admin-requests" className="shrink-0">
              Admin Requests
              {Array.isArray(adminRequests) && adminRequests.length > 0 && (
                <Badge className="ml-1 h-4 w-4 p-0 text-xs bg-red-500">
                  {adminRequests.filter((req: any) => req.status === 'pending').length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="students" className="shrink-0" data-testid="tab-students">
              Students
              {Array.isArray(routeStudents) && routeStudents.length > 0 && (
                <Badge className="ml-1 h-4 w-4 p-0 text-xs bg-blue-500">
                  {routeStudents.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="messages" className="shrink-0 flex items-center gap-2" data-testid="tab-messages">
              <MessageCircle className="w-4 h-4" />
              Messages
              {unreadMessagesData?.unreadCount && unreadMessagesData.unreadCount > 0 && (
                <Badge className="ml-1 h-4 w-4 p-0 text-xs bg-green-500">
                  {unreadMessagesData.unreadCount}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="routes" className="shrink-0">Routes</TabsTrigger>
            <TabsTrigger value="assignments" className="shrink-0">My Assignments</TabsTrigger>
            <TabsTrigger value="tasks" className="shrink-0">
              Tasks
              {pendingTasksCount > 0 && (
                <Badge className="ml-1 h-4 w-4 p-0 text-xs bg-orange-500">
                  {pendingTasksCount}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="help" className="shrink-0">Help</TabsTrigger>
          </TabsList>

          {/* Q393c: shown above every tab's contents, once each */}
          <div className="mt-4">
            {/* Q359: no-bus days (information only); Q393g: above every tab, once */}
            <RouteSkipBanner />
            {/* Q391b: the alert card, until alerts are on */}
            <PushPermissionCard role="driver" />
            {/* Q383a: on duty only; information, no button */}
            {isOnDuty && (
              <div className="mb-4 rounded-md border border-blue-200 bg-blue-50 p-3 text-blue-900" data-testid="banner-keep-screen-open">
                <p className="font-medium">Leave this screen open, then put the phone down.</p>
                <p className="text-sm">Don't touch it while driving. The screen stays on so families can see the bus. Locking the phone or switching apps stops the bus location.</p>
              </div>
            )}
          </div>

          {/* Q393c: Run tab (one stop at a time) */}
          <TabsContent value="run">
            {isOnDuty && assignedRouteId ? (
              <RunView
                routeId={assignedRouteId}
                routeName={assignedRoute?.name ?? "Your route"}
                routeStops={routeStops}
                routeSchools={routeSchools}
                routeStudents={routeStudents}
                attendance={studentAttendanceData}
                schoolVisits={schoolVisits}
                childCheckFocus={childCheckFocus}
                markStopCompletedMutation={markStopCompletedMutation}
                schoolArrivalMutation={schoolArrivalMutation}
                schoolDepartureMutation={schoolDepartureMutation}
                markAttendanceMutation={markAttendanceMutation}
                dropoffMutation={dropoffMutation}
                arriveHomebaseMutation={arriveHomebaseMutation}
              />
            ) : (
              <div className="space-y-4">
                {/* Q395b: no route but today's trip still open (route cleared mid-trip):
                    the child check stays reachable, so End shift's switch to Run lands on it. */}
                {/* Q395c: on duty only (never a stale card after End shift) */}
                {isOnDuty && noRouteOpenTrip && (
                  <ChildCheckCard
                    trip={noRouteOpenTrip}
                    arriveHomebaseMutation={arriveHomebaseMutation}
                    focus={childCheckFocus}
                  />
                )}
                {/* Q395c: a failed trip read is an error, never "no trip". Q399b2 (items 7, 8): the error
                    only with no saved open trip; with one, the card stays and a grey refresh hint shows. */}
                {isOnDuty && dashTripError && (
                  !noRouteOpenTrip ? (
                    <div className="space-y-2 text-center" data-testid="text-run-trip-error">
                      <p className="text-sm text-red-700">Couldn't load the trip.</p>
                      <Button variant="outline" className="h-12" onClick={() => void retryDashTrip()} data-testid="button-run-trip-retry">
                        Try again
                      </Button>
                    </div>
                  ) : (
                    <p className="text-center text-xs text-gray-500" data-testid="text-run-trip-refresh-failed">
                      Couldn't refresh. Showing the last saved trip.{" "}
                      <button type="button" className="min-h-12 underline" onClick={() => void retryDashTrip()} data-testid="button-run-trip-refresh-retry">
                        Try again
                      </button>
                    </p>
                  )
                )}
                <Card>
                  <CardContent className="p-6 text-center text-gray-600">
                    Start your shift with a route to use Run.
                  </CardContent>
                </Card>
              </div>
            )}
          </TabsContent>

          {/* Students Tab */}
          <TabsContent value="students">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Users className="w-5 h-5" />
                  Route Students
                  {(user as any)?.assignedRouteId && assignedRoute && (
                    <Badge variant="outline" className="ml-2">
                      Route: {assignedRoute.name}
                    </Badge>
                  )}
                </CardTitle>
                <CardDescription>
                  {isOnDuty && (user as any)?.assignedRouteId 
                    ? `Students assigned to your current route - ${Array.isArray(routeStudents) ? routeStudents.length : 0} total`
                    : "Students will appear here when you're on duty with an assigned route"
                  }
                </CardDescription>
              </CardHeader>
              <CardContent>
                {!isOnDuty ? (
                  <div className="text-center py-12">
                    <Users className="w-16 h-16 mx-auto mb-4 text-gray-300" />
                    <h3 className="text-lg font-medium text-gray-900 mb-2">Start Route from Homebase to View Students</h3>
                    <p className="text-gray-500 mb-4">Student information will be available once the route starts</p>
                    <Button
                      onClick={toggleDutyStatus}
                      disabled={toggleDutyMutation.isPending}
                      data-testid="button-go-on-duty"
                    >
                      <Power className="w-4 h-4 mr-2" />
                      Start Route from Homebase
                    </Button>
                  </div>
                ) : Array.isArray(routeStudents) && routeStudents.length > 0 ? (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                      {routeStudents.map((student: any) => {
                        const attendance = runAttendance.find((att) => att.studentId === student.id) ?? null;
                        const isMarked = !!attendance;
                        const dropState = dropoffState(attendance);
                        const isDroppingOff =
                          dropoffMutation.isPending && dropoffMutation.variables?.studentId === student.id;
                        return (
                        <Card
                          key={student.id}
                          onClick={() => {
                            if (!isMarked && !markAttendanceMutation.isPending) {
                              markAttendanceMutation.mutate({ studentId: student.id, status: "present" });
                            }
                          }}
                          className={`hover:shadow-md transition-all border-l-4 ${!isMarked ? 'cursor-pointer active:scale-95 active:shadow-inner' : ''} ${
                            attendance?.status === "present"
                              ? "border-l-green-500 bg-green-50"
                              : attendance?.status === "absent"
                                ? "border-l-blue-500 bg-blue-50"
                                : "border-l-gray-300 hover:border-l-green-400"
                          }`}>
                          <CardContent className="p-4">
                            <div className="flex items-start justify-between mb-3">
                              <div>
                                <h4 className="font-medium text-lg">
                                  {student.firstName} {student.lastName}
                                </h4>
                                <p className="text-sm text-gray-600">
                                  Grade {student.grade}
                                </p>
                              </div>
                              <Badge 
                                variant="outline"
                                className={(() => {
                                  const attendance = runAttendance.find((att) => att.studentId === student.id) ?? null;
                                  return attendance?.status === "present" 
                                    ? "bg-green-100 text-green-700 border-green-200" 
                                    : attendance?.status === "absent" 
                                      ? "bg-blue-100 text-blue-700 border-blue-200" 
                                      : "bg-gray-50 text-gray-700";
                                })()}
                              >
                                {(() => {
                                  const attendance = runAttendance.find((att) => att.studentId === student.id) ?? null;
                                  return attendance?.status ? attendance.status.toUpperCase() : "PENDING";
                                })()}
                              </Badge>
                            </div>
                            
                            <div className="space-y-2 text-sm">
                              {(student.school || student.schoolId) && (
                                <div className="flex items-center gap-2">
                                  <School className="w-4 h-4 text-blue-500" />
                                  <span className="text-gray-600">{student.school?.name || `School ID: ${student.schoolId}`}</span>
                                </div>
                              )}
                              {student.stopId && (
                                <div className="flex items-center gap-2">
                                  <MapPin className="w-4 h-4 text-orange-500" />
                                  <span className="text-gray-600">Stop ID: {student.stopId}</span>
                                </div>
                              )}
                              <div className="flex items-center gap-2">
                                <Calendar className="w-4 h-4 text-purple-500" />
                                <span className="text-gray-600">
                                  Joined: {new Date(student.createdAt).toLocaleDateString()}
                                </span>
                              </div>
                            </div>

                            <div className="mt-4 pt-3 border-t" onClick={(e) => e.stopPropagation()}>
                              <div className="space-y-2">
                                {attendance ? (
                                  <div className={`text-sm font-semibold p-3 rounded-lg text-center ${
                                    attendance.status === "present"
                                      ? "bg-green-100 text-green-700"
                                      : "bg-blue-100 text-blue-700"
                                  }`}>
                                    {attendance.status === "present" ? "Present" : "Absent"} at {new Date(attendance.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                    {/* droppedOffAt is set once by POST /api/driver/student-dropoff (E5); dropState "dropped" means present + droppedOffAt, so it's non-null here. */}
                                    {dropState === "dropped" && (
                                      <div className="mt-1" data-testid={`text-dropoff-${student.id}`}>
                                        Off the bus at {new Date(attendance.droppedOffAt!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <p className="text-xs text-center text-gray-500 italic">Tap card to mark Present</p>
                                )}
                                <div className="flex gap-2">
                                  <Button
                                    size="lg"
                                    variant={attendance?.status === "present" ? "default" : "outline"}
                                    className={`flex-1 h-12 text-base ${
                                      attendance?.status === "present"
                                        ? "bg-green-600 hover:bg-green-700 text-white"
                                        : "hover:bg-green-50 hover:text-green-700 hover:border-green-300"
                                    }`}
                                    onClick={() => markAttendanceMutation.mutate({ studentId: student.id, status: "present" })}
                                    // Lock after a drop-off: a status change would clear droppedOffAt (Q68) and re-arm the E5 push.
                                    disabled={markAttendanceMutation.isPending || dropState === "dropped"}
                                    data-testid={`button-mark-present-${student.id}`}
                                    aria-label={`Mark ${student.firstName} ${student.lastName} present`}
                                  >
                                    <CheckCircle className="w-5 h-5 mr-1" />
                                    Present
                                  </Button>
                                  <Button
                                    size="lg"
                                    variant={attendance?.status === "absent" ? "default" : "outline"}
                                    className={`flex-1 h-12 text-base ${
                                      attendance?.status === "absent"
                                        ? "bg-blue-600 hover:bg-blue-700 text-white"
                                        : "hover:bg-blue-50 hover:text-blue-700 hover:border-blue-300"
                                    }`}
                                    onClick={() => markAttendanceMutation.mutate({ studentId: student.id, status: "absent" })}
                                    disabled={markAttendanceMutation.isPending || dropState === "dropped"}
                                    data-testid={`button-mark-absent-${student.id}`}
                                    aria-label={`Mark ${student.firstName} ${student.lastName} absent`}
                                  >
                                    <AlertTriangle className="w-5 h-5 mr-1" />
                                    Absent
                                  </Button>
                                </div>
                                {dropState === "can_drop" && (
                                  <Button
                                    size="lg"
                                    variant="outline"
                                    className="w-full h-12 text-base hover:bg-green-50 hover:text-green-700 hover:border-green-300"
                                    onClick={() => dropoffMutation.mutate({ studentId: student.id })}
                                    disabled={isDroppingOff || !isOnDuty}
                                    data-testid={`button-dropoff-${student.id}`}
                                    aria-label={`Mark ${student.firstName} off the bus`}
                                  >
                                    <Home className="w-5 h-5 mr-1" />
                                    {isDroppingOff ? "Saving..." : "Off the bus"}
                                  </Button>
                                )}
                              </div>
                            </div>
                          </CardContent>
                        </Card>
                        );
                      })}
                    </div>

                    {/* Student Summary */}
                    <Card className="mt-6 bg-blue-50">
                      <CardContent className="p-4">
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
                          <div>
                            <p className="text-2xl font-bold text-blue-600">{routeStudents.length}</p>
                            <p className="text-sm text-gray-600">Total Students</p>
                          </div>
                          <div>
                            <p className="text-2xl font-bold text-green-600">
                              {routeStudents.filter((s: any) => s.isActive).length}
                            </p>
                            <p className="text-sm text-gray-600">Active</p>
                          </div>
                          <div>
                            <p className="text-2xl font-bold text-purple-600">
                              {new Set(routeStudents.map((s: any) => s.grade)).size}
                            </p>
                            <p className="text-sm text-gray-600">Grade Levels</p>
                          </div>
                          <div>
                            <p className="text-2xl font-bold text-orange-600">
                              {routeStudents.filter((s: any) => s.stopId).length}
                            </p>
                            <p className="text-sm text-gray-600">With Stops</p>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  </div>
                ) : (
                  <div className="text-center py-12">
                    <Users className="w-16 h-16 mx-auto mb-4 text-gray-300" />
                    <h3 className="text-lg font-medium text-gray-900 mb-2">No Students on Route</h3>
                    <p className="text-gray-500">
                      No students are currently assigned to route "{assignedRoute?.name}"
                    </p>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Admin Requests Tab */}
          <TabsContent value="admin-requests">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Pending Admin Requests */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center">
                    <AlertTriangle className="w-5 h-5 mr-2 text-red-500" />
                    Pending Admin Requests
                    {Array.isArray(adminRequests) && adminRequests.filter((req: any) => 
                      req.status === 'pending'
                    ).length > 0 && (
                      <Badge className="ml-2 bg-red-500">
                        {adminRequests.filter((req: any) => req.status === 'pending').length} New
                      </Badge>
                    )}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {Array.isArray(adminRequests) && adminRequests.filter((req: any) => 
                    req.status === 'pending'
                  ).length > 0 ? (
                    <div className="space-y-4">
                      {adminRequests.filter((req: any) => req.status === 'pending').map((request: any) => (
                        <div key={request.id} className="border border-red-200 bg-red-50 p-4 rounded-lg">
                          <div className="flex items-center justify-between mb-2">
                            <h4 className="font-semibold text-red-900">{request.title}</h4>
                            <Badge variant="destructive">Urgent</Badge>
                          </div>
                          <p className="text-sm text-red-800 mb-3">{request.description}</p>
                          <div className="flex gap-2">
                            <Button 
                              size="sm" 
                              onClick={() => acknowledgeRequestMutation.mutate(request.id)}
                              disabled={acknowledgeRequestMutation.isPending}
                              data-testid={`button-acknowledge-${request.id}`}
                            >
                              {acknowledgeRequestMutation.isPending ? "Acknowledging..." : "Acknowledge"}
                            </Button>
                            <Button 
                              size="sm" 
                              variant="outline"
                              onClick={() => completeRequestMutation.mutate(request.id)}
                              disabled={completeRequestMutation.isPending}
                              data-testid={`button-complete-${request.id}`}
                            >
                              {completeRequestMutation.isPending ? "Completing..." : "Mark Complete"}
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-center py-8">
                      <CheckCircle className="w-12 h-12 mx-auto mb-4 text-green-500" />
                      <p className="text-gray-500">No pending requests from administration</p>
                      <p className="text-sm text-gray-400">New requests will appear here</p>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Recent Communications */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center">
                    <FileText className="w-5 h-5 mr-2" />
                    Recent Communications
                    {Array.isArray(adminRequests) && adminRequests.filter((req: any) => 
                      req.status === 'acknowledged' || req.status === 'completed'
                    ).length > 0 && (
                      <Badge className="ml-2 bg-blue-500">
                        {adminRequests.filter((req: any) => 
                          req.status === 'acknowledged' || req.status === 'completed'
                        ).length} Processed
                      </Badge>
                    )}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    {Array.isArray(adminRequests) && adminRequests.filter((req: any) => 
                      req.status === 'acknowledged' || req.status === 'completed'
                    ).map((request: any) => (
                      <div key={request.id} className={`border-l-4 ${request.status === 'completed' ? 'border-green-500' : 'border-blue-500'} pl-4 py-2`}>
                        <div className="flex justify-between items-start">
                          <div>
                            <p className="font-medium">{request.title}</p>
                            <p className="text-sm text-gray-600">{request.description}</p>
                          </div>
                          <Badge variant="secondary" className={request.status === 'completed' ? 'bg-green-100 text-green-800' : 'bg-blue-100 text-blue-800'}>
                            {request.status === 'completed' ? 'Completed' : 'Acknowledged'}
                          </Badge>
                        </div>
                      </div>
                    ))}
                    {!(Array.isArray(adminRequests) && adminRequests.some((req: any) =>
                      req.status === 'acknowledged' || req.status === 'completed'
                    )) && (
                      <p className="text-sm text-gray-500" data-testid="text-no-recent-communications">No recent communications</p>
                    )}
                  </div>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* Overview Tab */}
          <TabsContent value="overview">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Q161: My routes. On duty, the shift route is first and marked "Today"; the other usual routes stay listed. */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center">
                    <MapPin className="w-5 h-5 mr-2" />
                    My routes
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {assignedRoutes.length > 0 ? (
                    <div className="space-y-4">
                      {shiftRouteFirst(assignedRoutes, isOnDuty ? assignedRouteId : null).map((route: any, index: number) => (
                        <div key={route.id} className="space-y-4">
                          <div className="flex justify-between items-center">
                            <span className="font-medium flex items-center gap-2">
                              {route.name}
                              {isOnDuty && route.id === assignedRouteId && (
                                <Badge className="bg-blue-100 text-blue-800" data-testid={`badge-route-today-${route.id}`}>Today</Badge>
                              )}
                            </span>
                            <Badge variant="secondary" className={route.isActive ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-800"}>
                              {route.isActive ? "Active" : "Inactive"}
                            </Badge>
                          </div>
                          {route.description && (
                            <p className="text-sm text-gray-600">{route.description}</p>
                          )}
                          {route.estimatedDuration && (
                            <div className="text-sm text-gray-600">
                              <p>Estimated Duration: {Math.floor(route.estimatedDuration / 60)}h {route.estimatedDuration % 60}m</p>
                            </div>
                          )}
                          <div className="text-sm text-gray-500">
                            <p>Route ID: {route.id.substring(0, 8)}...</p>
                            <p>Status: {route.isActive ? "Ready to start" : "Contact admin for activation"}</p>
                          </div>
                          {index < assignedRoutes.length - 1 && <hr className="my-4" />}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-center py-8">
                      <MapPin className="w-12 h-12 mx-auto mb-4 text-gray-300" />
                      <p className="text-gray-500">No route assigned</p>
                      <p className="text-sm text-gray-400">Contact administration to get route assignment</p>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Assigned Bus Status */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center">
                    <Car className="w-5 h-5 mr-2" />
                    Assigned Bus
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {assignedBus ? (
                    <div className="space-y-4">
                      <div className="text-center">
                        <div className="w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center mx-auto mb-4">
                          <Car className="w-8 h-8 text-blue-600" />
                        </div>
                        <p className="text-lg font-semibold">Bus #{assignedBus.busNumber}</p>
                        <p className="text-sm text-gray-500">
                          {assignedBus.make} {assignedBus.model} ({assignedBus.year})
                        </p>
                        {assignedBus.licensePlate && (
                          <p className="text-sm text-gray-500">License: {assignedBus.licensePlate}</p>
                        )}
                      </div>
                      
                      <div className="grid grid-cols-2 gap-4 pt-4 border-t">
                        <div className="text-center">
                          <div className="flex items-center justify-center mb-2">
                            <Fuel className={`w-4 h-4 mr-1 ${
                              assignedBus.fuelLevel === 'F' ? 'text-green-500' :
                              assignedBus.fuelLevel === '¾' || assignedBus.fuelLevel === '3/4' ? 'text-green-400' :
                              assignedBus.fuelLevel === '½' || assignedBus.fuelLevel === '1/2' ? 'text-yellow-500' :
                              assignedBus.fuelLevel === '¼' || assignedBus.fuelLevel === '1/4' ? 'text-orange-500' :
                              assignedBus.fuelLevel === 'E' ? 'text-red-500' : 'text-gray-500'
                            }`} />
                            <span className={`text-lg font-bold ${
                              assignedBus.fuelLevel === 'F' ? 'text-green-600' :
                              assignedBus.fuelLevel === '¾' || assignedBus.fuelLevel === '3/4' ? 'text-green-500' :
                              assignedBus.fuelLevel === '½' || assignedBus.fuelLevel === '1/2' ? 'text-yellow-600' :
                              assignedBus.fuelLevel === '¼' || assignedBus.fuelLevel === '1/4' ? 'text-orange-600' :
                              assignedBus.fuelLevel === 'E' ? 'text-red-600' : 'text-gray-600'
                            }`}>
                              {assignedBus.fuelLevel || 'Unknown'}
                            </span>
                          </div>
                          <p className="text-sm text-gray-600">Fuel Level</p>
                        </div>
                        <div className="text-center">
                          <div className="flex items-center justify-center mb-2">
                            <Clock className="w-4 h-4 text-blue-500 mr-1" />
                            <span className="text-lg font-bold text-blue-600">
                              {assignedBus.mileage ? `${assignedBus.mileage.toLocaleString()}` : 'N/A'}
                            </span>
                          </div>
                          <p className="text-sm text-gray-600">Mileage</p>
                        </div>
                      </div>
                      
                      <div className="grid grid-cols-2 gap-4 pt-4 border-t">
                        <div className="text-center">
                          <div className="flex items-center justify-center mb-2">
                            <Users className="w-4 h-4 text-purple-500 mr-1" />
                            <span className="text-lg font-bold text-purple-600">
                              {assignedBus.capacity || 'N/A'}
                            </span>
                          </div>
                          <p className="text-sm text-gray-600">Capacity</p>
                        </div>
                        <div className="text-center">
                          <div className="flex items-center justify-center mb-2">
                            <Badge 
                              className={`${
                                assignedBus.status === 'on_route' ? 'bg-green-100 text-green-800' :
                                assignedBus.status === 'idle' ? 'bg-blue-100 text-blue-800' :
                                assignedBus.status === 'maintenance' ? 'bg-orange-100 text-orange-800' : 'bg-red-100 text-red-800'
                              }`}
                            >
                              {assignedBus.status === 'on_route' ? 'ACTIVE' : 
                               assignedBus.status === 'idle' ? 'READY' : 
                               assignedBus.status === 'maintenance' ? 'MAINTENANCE' : 'EMERGENCY'}
                            </Badge>
                          </div>
                          <p className="text-sm text-gray-600">Status</p>
                        </div>
                      </div>
                      
                      {/* Location Sharing Status */}
                      <div className="pt-4 border-t mt-4">
                        <div className="flex items-center justify-between mb-3">
                          <div className="flex items-center gap-2">
                            <MapPin className="w-4 h-4 text-blue-500" />
                            <span className="font-medium text-sm">GPS Location Sharing</span>
                          </div>
                          {isOnDuty && isLocationSharing && (
                            <Badge className="bg-green-100 text-green-800 animate-pulse">
                              LIVE
                            </Badge>
                          )}
                        </div>
                        
                        {isOnDuty ? (
                          <div className="space-y-2">
                            {locationError ? (
                              <div className="flex items-start gap-2 text-sm bg-red-50 border border-red-200 rounded p-2">
                                <AlertTriangle className="w-4 h-4 text-red-500 mt-0.5 shrink-0" />
                                <span className="text-red-700">{locationError}</span>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2 text-sm">
                                <div className={`w-2 h-2 rounded-full ${isLocationSharing ? 'bg-green-500 animate-pulse' : 'bg-yellow-500'}`} />
                                <span className={isLocationSharing ? 'text-green-600' : 'text-yellow-600'}>
                                  {isLocationSharing ? 'Sharing location with parents' : 'Starting location sharing...'}
                                </span>
                              </div>
                            )}
                            {lastLocationUpdate && (
                              <p className="text-xs text-gray-500">
                                Last update: {lastLocationUpdate.toLocaleTimeString()}
                              </p>
                            )}
                            {assignedBus.currentLatitude && assignedBus.currentLongitude && (
                              <div className="text-xs text-gray-500">
                                Position: {parseFloat(assignedBus.currentLatitude).toFixed(4)}, {parseFloat(assignedBus.currentLongitude).toFixed(4)}
                              </div>
                            )}
                            <p className="text-xs text-gray-400 mt-2">
                              Location updates every 30 seconds while on duty
                            </p>
                          </div>
                        ) : (
                          <div className="text-center py-2">
                            <p className="text-sm text-gray-500">Location sharing starts when you check in</p>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="text-center py-8">
                      <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
                        <Car className="w-8 h-8 text-gray-400" />
                      </div>
                      <p className="text-gray-500">No bus assigned</p>
                      <p className="text-sm text-gray-400">Contact administration to get bus assignment</p>
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* Messages Tab */}
          <TabsContent value="messages">
            <div className="space-y-6">
              <DriverAdminAlerts />
              <DriverRouteBroadcast 
                assignedRouteId={(user as any)?.assignedRouteId} 
                isOnDuty={isOnDuty} 
              />
              {user?.id && (
                <MessagingPortal currentUserId={user.id} userRole="driver" />
              )}
            </div>
          </TabsContent>

          {/* Routes Tab */}
          <TabsContent value="routes">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <MapPin className="w-5 h-5" />
                  Route Information
                  {(user as any)?.assignedRouteId && assignedRoute && (
                    <Badge variant="outline" className="ml-2">
                      {assignedRoute.name}
                    </Badge>
                  )}
                </CardTitle>
                <CardDescription>
                  {isOnDuty && (user as any)?.assignedRouteId 
                    ? `Your assigned route details and stops`
                    : "Route information will appear here when you're on duty with an assigned route"
                  }
                </CardDescription>
              </CardHeader>
              <CardContent>
                {!isOnDuty ? (
                  <div className="text-center py-12">
                    <MapPin className="w-16 h-16 mx-auto mb-4 text-gray-300" />
                    <h3 className="text-lg font-medium text-gray-900 mb-2">Start Route from Homebase to View Route</h3>
                    <p className="text-gray-500 mb-4">Route information will be available once the route starts</p>
                    <Button
                      onClick={toggleDutyStatus}
                      disabled={toggleDutyMutation.isPending}
                      data-testid="button-go-on-duty-routes"
                    >
                      <Power className="w-4 h-4 mr-2" />
                      Start Route from Homebase
                    </Button>
                  </div>
                ) : (assignedRoute || (Array.isArray(routeStops) && routeStops.length > 0) || (Array.isArray(routeSchools) && routeSchools.length > 0)) ? (
                  <div className="space-y-6">
                    {/* Route Details */}
                    {assignedRoute && (
                      <Card className="bg-blue-50">
                        <CardHeader className="pb-3">
                          <CardTitle className="text-lg">{assignedRoute.name}</CardTitle>
                          {assignedRoute.description && (
                            <CardDescription>{assignedRoute.description}</CardDescription>
                          )}
                        </CardHeader>
                        <CardContent>
                          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                            <div className="text-center">
                              <p className="text-2xl font-bold text-blue-600">
                                {assignedRoute.estimatedDuration || 0}
                              </p>
                              <p className="text-sm text-gray-600">Minutes</p>
                            </div>
                            <div className="text-center">
                              <p className="text-2xl font-bold text-green-600">
                                {Array.isArray(routeStops) ? routeStops.length : 0}
                              </p>
                              <p className="text-sm text-gray-600">Stops</p>
                            </div>
                            <div className="text-center">
                              <p className="text-2xl font-bold text-purple-600">
                                {Array.isArray(routeSchools) ? routeSchools.length : 0}
                              </p>
                              <p className="text-sm text-gray-600">Schools</p>
                            </div>
                            <div className="text-center">
                              <p className="text-2xl font-bold text-orange-600">
                                {Array.isArray(routeStudents) ? routeStudents.length : 0}
                              </p>
                              <p className="text-sm text-gray-600">Students</p>
                            </div>
                          </div>
                        </CardContent>
                      </Card>
                    )}

                    {/* All Stops - Merged School + Route Stops */}
                    <div>
                      <h3 className="text-lg font-medium mb-4 flex items-center gap-2">
                        <MapPin className="w-5 h-5 text-blue-500" />
                        All Stops
                        <Badge variant="secondary" className="ml-2">
                          {(Array.isArray(routeSchools) ? routeSchools.length : 0) + (Array.isArray(routeStops) ? routeStops.length : 0)} stops
                        </Badge>
                      </h3>

                      {((Array.isArray(routeSchools) && routeSchools.length > 0) || (Array.isArray(routeStops) && routeStops.length > 0)) ? (
                        <div className="grid gap-4">
                          {/* School Stops */}
                          {Array.isArray(routeSchools) && routeSchools.map((school: any, index: number) => {
                            const schoolVisit = runVisits.find((visit) => visit.schoolId === school.id) ?? null;
                            const isDeparted = schoolVisit?.departedAt;

                            // Hide departed stops
                            if (isDeparted) return null;

                            return (
                              <Card key={`school-${school.id}`} className={`hover:shadow-md transition-shadow ${schoolVisit?.arrivedAt ? 'border-green-300 bg-green-50' : ''}`}>
                                <CardContent className="p-4">
                                  <div className="flex items-start justify-between mb-3">
                                    <div className="flex items-center gap-3">
                                      <div className={`w-8 h-8 rounded-full flex items-center justify-center ${schoolVisit?.arrivedAt ? 'bg-green-100' : 'bg-blue-100'}`}>
                                        {schoolVisit?.arrivedAt ? (
                                          <CheckCircle className="w-5 h-5 text-green-600" />
                                        ) : (
                                          <School className="w-4 h-4 text-blue-600" />
                                        )}
                                      </div>
                                      <div>
                                        <h4 className="font-medium text-lg">{school.name}</h4>
                                        <p className="text-gray-600 text-sm">{school.address}</p>
                                      </div>
                                    </div>
                                    <Badge variant="outline" className="bg-blue-50 text-blue-700 shrink-0">
                                      School
                                    </Badge>
                                  </div>

                                  <div className="space-y-2">
                                    {schoolVisit?.arrivedAt && (
                                      <div className="flex items-center gap-2 text-green-600 text-sm">
                                        <CheckCircle className="w-4 h-4" />
                                        <span>Arrived: {new Date(schoolVisit.arrivedAt).toLocaleTimeString()}</span>
                                      </div>
                                    )}
                                    {!schoolVisit?.arrivedAt && (
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        className="w-full"
                                        onClick={() => {
                                          const query = encodeURIComponent(school.address || school.name || "");
                                          const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
                                          const url = isIOS
                                            ? `https://maps.apple.com/?daddr=${query}`
                                            : `https://www.google.com/maps/dir/?api=1&destination=${query}`;
                                          window.open(url, "_blank");
                                        }}
                                        aria-label={`Navigate to ${school.name}`}
                                      >
                                        <Navigation className="w-4 h-4 mr-1" />
                                        Navigate
                                      </Button>
                                    )}
                                    {schoolVisit?.arrivedAt && !schoolVisit.departedAt ? (
                                      <Button
                                        size="sm"
                                        onClick={() => schoolDepartureMutation.mutate(schoolVisit.id)}
                                        disabled={schoolDepartureMutation.isPending}
                                        className="w-full bg-orange-600 hover:bg-orange-700"
                                        data-testid={`button-depart-${school.id}`}
                                      >
                                        <Timer className="w-4 h-4 mr-2" />
                                        {schoolDepartureMutation.isPending ? "Recording..." : "Mark Departure"}
                                      </Button>
                                    ) : !schoolVisit ? (
                                      <Button
                                        size="sm"
                                        onClick={() => schoolArrivalMutation.mutate(school.id)}
                                        disabled={schoolArrivalMutation.isPending}
                                        className="w-full bg-green-600 hover:bg-green-700"
                                        data-testid={`button-arrive-${school.id}`}
                                      >
                                        <Timer className="w-4 h-4 mr-2" />
                                        {schoolArrivalMutation.isPending ? "Recording..." : "Mark Arrival"}
                                      </Button>
                                    ) : null}
                                  </div>
                                </CardContent>
                              </Card>
                            );
                          })}

                          {/* Regular Route Stops */}
                          {Array.isArray(routeStops) && routeStops.map((stop: any, index: number) => {
                            const isStopCompleted = runCompletedStops.some((cs: any) => cs.routeStopId === stop.id);
                            const stopSequence = stop.order || index + 1;

                            // Hide completed stops
                            if (isStopCompleted) return null;

                            return (
                              <Card key={`stop-${stop.id}`} className="hover:shadow-md transition-shadow">
                                <CardContent className="p-4">
                                  <div className="flex items-start justify-between mb-3">
                                    <div className="flex items-center gap-3">
                                      <div className="w-8 h-8 bg-orange-100 rounded-full flex items-center justify-center">
                                        <span className="text-orange-600 font-medium text-sm">{stopSequence}</span>
                                      </div>
                                      <div>
                                        <h4 className="font-medium text-lg">{stop.name}</h4>
                                        <p className="text-gray-600 text-sm">{stop.address}</p>
                                      </div>
                                    </div>
                                    <div className="flex flex-col gap-1 items-end">
                                      <Badge variant="outline" className="bg-orange-50 text-orange-700 shrink-0">
                                        Stop
                                      </Badge>
                                      {stop.scheduledTime && (
                                        <Badge variant="secondary" className="text-xs">
                                          {stop.scheduledTime}
                                        </Badge>
                                      )}
                                    </div>
                                  </div>

                                  {isOnDuty && assignedRouteId && (
                                    <div className="flex gap-2">
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        className="flex-1"
                                        onClick={() => {
                                          const query = encodeURIComponent(stop.address || stop.name || "");
                                          const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
                                          const url = isIOS
                                            ? `https://maps.apple.com/?daddr=${query}`
                                            : `https://www.google.com/maps/dir/?api=1&destination=${query}`;
                                          window.open(url, "_blank");
                                        }}
                                        aria-label={`Navigate to ${stop.name}`}
                                      >
                                        <Navigation className="w-4 h-4 mr-1" />
                                        Navigate
                                      </Button>
                                      <Button
                                        size="sm"
                                        className="flex-1 bg-green-600 hover:bg-green-700"
                                        onClick={() => markStopCompletedMutation.mutate({
                                          routeStopId: stop.id,
                                          routeId: assignedRouteId,
                                          stopSequence,
                                        })}
                                        disabled={markStopCompletedMutation.isPending}
                                      >
                                        {markStopCompletedMutation.isPending ? (
                                          <Loader2 className="w-4 h-4 mr-1 animate-spin" />
                                        ) : (
                                          <MapPin className="w-4 h-4 mr-1" />
                                        )}
                                        Arrived
                                      </Button>
                                    </div>
                                  )}
                                </CardContent>
                              </Card>
                            );
                          })}
                        </div>
                      ) : (
                        <Card className="border-dashed">
                          <CardContent className="flex flex-col items-center justify-center py-12">
                            <MapPin className="w-12 h-12 text-gray-300 mb-4" />
                            <h4 className="font-medium text-gray-900 mb-2">No Stops Assigned</h4>
                            <p className="text-gray-500 text-center">
                              No stops are currently assigned to this route
                            </p>
                          </CardContent>
                        </Card>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-12">
                    <MapPin className="w-16 h-16 mx-auto mb-4 text-gray-300" />
                    <h3 className="text-lg font-medium text-gray-900 mb-2">Loading Route Data...</h3>
                    <p className="text-gray-500">Route information is being fetched</p>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* My Assignments Tab */}
          <TabsContent value="assignments">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Bus Selection and Status */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center">
                    <Car className="w-5 h-5 mr-2" />
                    My Bus Assignment
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {Array.isArray(buses) && buses.length > 0 ? (
                    <div className="space-y-4">
                      {buses.map((bus: any) => (
                        <div key={bus.id} className="border rounded-lg p-4">
                          <div className="flex justify-between items-center mb-3">
                            <div>
                              <h4 className="font-semibold">Bus #{bus.busNumber}</h4>
                              <p className="text-sm text-gray-600">{bus.make} {bus.model} ({bus.year})</p>
                            </div>
                            <Badge 
                              variant={
                                bus.status === 'on_route' ? 'default' :
                                bus.status === 'idle' ? 'secondary' :
                                bus.status === 'maintenance' ? 'outline' : 'destructive'
                              }
                              className={
                                bus.status === 'on_route' ? 'bg-green-100 text-green-800' :
                                bus.status === 'idle' ? 'bg-blue-100 text-blue-800' :
                                bus.status === 'maintenance' ? 'bg-orange-100 text-orange-800 border-orange-300' : 'bg-red-100 text-red-800'
                              }
                            >
                              {bus.status === 'on_route' ? 'ACTIVE' : 
                               bus.status === 'idle' ? 'IDLE' : 
                               bus.status === 'maintenance' ? 'MAINTENANCE' : 'EMERGENCY'}
                            </Badge>
                          </div>
                          
                          <div className="grid grid-cols-2 gap-4 text-sm mb-4">
                            <div>
                              <p className="text-gray-600">Capacity</p>
                              <p className="font-medium">{bus.capacity} students</p>
                            </div>
                            <div>
                              <p className="text-gray-600">License Plate</p>
                              <p className="font-medium">{bus.licensePlate}</p>
                            </div>
                            <div>
                              <p className="text-gray-600">Fuel Level</p>
                              <div className="flex items-center">
                                <Fuel className="w-4 h-4 mr-1 text-blue-500" />
                                <span className="font-medium">
                                  {bus.fuelLevel === 'F' ? 'Full' :
                                   bus.fuelLevel === '¾' ? '¾ Full' :
                                   bus.fuelLevel === '½' ? '½ Full' :
                                   bus.fuelLevel === '¼' ? '¼ Full' :
                                   bus.fuelLevel === 'E' ? 'Empty' : 'Full'}
                                </span>
                              </div>
                            </div>
                            <div>
                              <p className="text-gray-600">Mileage</p>
                              <p className="font-medium">{bus.mileage?.toLocaleString() || 0} miles</p>
                            </div>
                          </div>
                          
                          <div className="flex space-x-2">
                            {bus.status === 'idle' ? (
                              <Button 
                                onClick={() => activateRouteMutation.mutate(bus.id)}
                                disabled={activateRouteMutation.isPending}
                                className="flex-1"
                                data-testid={`button-activate-${bus.id}`}
                              >
                                <CheckCircle className="w-4 h-4 mr-2" />
                                {activateRouteMutation.isPending ? 'Starting...' : 'Start Shift'}
                              </Button>
                            ) : bus.status === 'maintenance' ? (
                              <Button 
                                disabled
                                variant="outline"
                                className="flex-1 bg-orange-50 border-orange-300 text-orange-700"
                                data-testid={`button-maintenance-${bus.id}`}
                              >
                                <Wrench className="w-4 h-4 mr-2" />
                                Under Maintenance
                              </Button>
                            ) : (
                              <Button 
                                onClick={() => deactivateRouteMutation.mutate()}
                                disabled={deactivateRouteMutation.isPending}
                                variant="outline"
                                className="flex-1"
                                data-testid={`button-deactivate-${bus.id}`}
                              >
                                <AlertTriangle className="w-4 h-4 mr-2" />
                                {deactivateRouteMutation.isPending ? 'Ending...' : 'End Shift'}
                              </Button>
                            )}
                          </div>
                          
                          {bus.status === 'on_route' && (
                            <div className="mt-4 p-3 bg-green-50 border border-green-200 rounded-md">
                              <div className="flex items-center text-green-800 mb-1">
                                <CheckCircle className="w-4 h-4 mr-2" />
                                <span className="font-medium">Bus is Active</span>
                              </div>
                              <p className="text-sm text-green-700">
                                Your shift has started. The bus is now in active mode and ready for route assignments.
                              </p>
                            </div>
                          )}
                          
                          {bus.status === 'maintenance' && (
                            <div className="mt-4 p-3 bg-orange-50 border border-orange-200 rounded-md">
                              <div className="flex items-center text-orange-800 mb-1">
                                <Wrench className="w-4 h-4 mr-2" />
                                <span className="font-medium">Maintenance Mode</span>
                              </div>
                              <p className="text-sm text-orange-700">
                                This bus is currently under maintenance and unavailable for service. Contact administration for updates.
                              </p>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-center py-8">
                      <Car className="w-12 h-12 mx-auto mb-4 text-gray-300" />
                      <p className="text-gray-500">No bus assigned</p>
                      <p className="text-sm text-gray-400">Contact administration to get a bus assignment</p>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Current Assignments */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center">
                    <Calendar className="w-5 h-5 mr-2" />
                    My Route Assignments
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {usualRoutes.length > 0 ? (
                    <div className="space-y-4">
                      {usualRoutes.map((route: any) => {
                        // Find associated bus and students
                        const routeBus = assignedBus; // Use the driver's assigned bus for all routes
                        const routeStudents = Array.isArray(students) ? students.filter((s: any) => s.routeId === route.id) : [];
                        
                        return (
                          <div key={route.id} className="border rounded-lg p-4" data-testid={`route-card-${route.id}`}>
                            <div className="flex justify-between items-center mb-2">
                              <h4 className="font-semibold">{route.name}</h4>
                              <Badge variant="secondary" className={route.isActive ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-800"}>
                                {route.isActive ? "Active" : "Inactive"}
                              </Badge>
                            </div>
                            {route.description && (
                              <p className="text-sm text-gray-600 mb-3">{route.description}</p>
                            )}
                            <div className="grid grid-cols-2 gap-4 text-sm">
                              <div>
                                <p className="text-gray-600">Assigned Bus</p>
                                <p className="font-medium">
                                  {routeBus ? `#${routeBus.busNumber}` : "No bus assigned"}
                                </p>
                              </div>
                              <div>
                                <p className="text-gray-600">Duration</p>
                                <p className="font-medium">
                                  {route.estimatedDuration 
                                    ? `${Math.floor(route.estimatedDuration / 60)}h ${route.estimatedDuration % 60}m` 
                                    : "Not calculated"}
                                </p>
                              </div>
                              {/* Q426: a plain driver can't load the company students list, so no count (never a false "0") */}
                              {Array.isArray(students) && (
                                <div data-testid={`text-route-assignment-students-${route.id}`}>
                                  <p className="text-gray-600">Students</p>
                                  <p className="font-medium">{routeStudents.length} students</p>
                                </div>
                              )}
                              <div>
                                <p className="text-gray-600">Route ID</p>
                                <p className="font-medium text-xs text-gray-500">{route.id.substring(0, 8)}...</p>
                              </div>
                            </div>
                            <div className="mt-3 pt-3 border-t">
                              <div className="flex items-center justify-between">
                                <div>
                                  <p className="text-sm text-gray-600">Status:</p>
                                  <p className="text-sm font-medium text-green-600">
                                    {route.isActive ? "Ready for service" : "Inactive"}
                                  </p>
                                </div>
                                {assignedBus && (
                                  <div className="flex items-center gap-2">
                                    <RouteIcon className="w-4 h-4 text-green-600" />
                                    <span className="text-sm text-green-600">Bus ready</span>
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="text-center py-8">
                      <Calendar className="w-12 h-12 mx-auto mb-4 text-gray-300" />
                      <p className="text-gray-500">No current assignments</p>
                      <p className="text-sm text-gray-400">Route assignments will appear here when available</p>
                    </div>
                  )}
                </CardContent>
              </Card>

            </div>
          </TabsContent>

          {/* Tasks Tab */}
          <TabsContent value="tasks">
            <Card>
              <CardHeader>
                <CardTitle>My Tasks</CardTitle>
                <CardDescription>
                  View and complete your assigned tasks
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="max-h-[500px] overflow-y-auto">
                  <Table>
                    <TableHeader className="sticky top-0 bg-white dark:bg-gray-900 z-10">
                      <TableRow>
                        <TableHead>Task</TableHead>
                        <TableHead>Priority</TableHead>
                        <TableHead>Due Date</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {Array.isArray(driverTasks) && driverTasks.length > 0 ? (
                        driverTasks.map((task: any) => (
                          <TableRow key={task.id}>
                            <TableCell>
                              <div>
                                <p className="font-medium" data-testid={`task-title-${task.id}`}>{task.title}</p>
                                {task.description && (
                                  <p className="text-sm text-gray-500">{task.description}</p>
                                )}
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge variant={task.priority === 'high' ? 'destructive' : task.priority === 'medium' ? 'default' : 'secondary'}>
                                {task.priority}
                              </Badge>
                            </TableCell>
                            <TableCell>{task.dueDate ? formatStoredDate(task.dueDate, { month: "short", day: "numeric", year: "numeric" }, "en-US") : "No date"}</TableCell>
                            <TableCell>
                              <Badge 
                                variant={task.status === 'completed' ? 'default' : 'outline'}
                                className={task.status === 'completed' ? 'bg-green-100 text-green-800' : ''}
                              >
                                {task.status === 'completed' ? 'Completed' : 'Pending'}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              {task.status !== 'completed' && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => completeTaskMutation.mutate(task.id)}
                                  disabled={completeTaskMutation.isPending}
                                  data-testid={`button-complete-task-${task.id}`}
                                >
                                  <CheckCircle className="w-4 h-4 mr-1" />
                                  Complete
                                </Button>
                              )}
                            </TableCell>
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={5} className="text-center text-gray-500">
                            No tasks assigned to you.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </div>
                {Array.isArray(driverTasks) && driverTasks.length > 0 && (
                  <div className="mt-4 text-sm text-gray-500 text-center">
                    Showing {driverTasks.length} task{driverTasks.length !== 1 ? 's' : ''}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Q370: Help */}
          <TabsContent value="help">
            <HelpCenter role="driver" />
          </TabsContent>
        </Tabs>
      </div>

      {/* Driver Check-in Dialog */}
      <Dialog open={showCheckInDialog} onOpenChange={setShowCheckInDialog}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Power className="h-5 w-5 text-green-500" />
              Driver Check-In
            </DialogTitle>
            <DialogDescription>
              Complete your pre-duty inspection before going on duty. This ensures vehicle safety and compliance.
            </DialogDescription>
          </DialogHeader>
          <Form {...checkInForm}>
            <form onSubmit={checkInForm.handleSubmit((data) => checkInMutation.mutate(data))} className="space-y-6">
              
              {/* Driver Selection */}
              <FormField
                control={checkInForm.control}
                name="driverId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-2">
                      <User className="h-4 w-4" />
                      Select Driver Profile
                    </FormLabel>
                    <p className="text-sm text-gray-600 mb-2">
                      Choose your driver profile from the administration's driver management system
                    </p>
                    <FormControl>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <SelectTrigger data-testid="select-driver">
                          <SelectValue placeholder="Choose which driver profile you are" />
                        </SelectTrigger>
                        <SelectContent>
                          {Array.isArray(adminDrivers) && adminDrivers.length > 0 ? (
                            adminDrivers.map((driver: any) => (
                              <SelectItem key={driver.id} value={driver.id}>
                                <div className="flex items-center gap-3">
                                  <div className="w-8 h-8 bg-blue-100 rounded-full flex items-center justify-center">
                                    <User className="w-4 h-4 text-blue-600" />
                                  </div>
                                  <div className="flex-1">
                                    <div className="font-medium flex items-center gap-2">
                                      {/* Q395b: a Driver + Admin sees their own item as "<first name> (you)" */}
                                      {(user as any)?.role === "driver_admin" && driver.id === user?.id ? (
                                        <>{driver.firstName} (you)</>
                                      ) : (
                                        <>{driver.firstName} {driver.lastName}</>
                                      )}
                                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-blue-100 text-blue-800">
                                        Managed
                                      </span>
                                    </div>
                                    {/* Q301: names and on-duty only; the check-in list carries no contact details. */}
                                  </div>
                                  <div className="text-right">
                                    <div className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${
                                      driver.isOnDuty 
                                        ? 'bg-green-100 text-green-800' 
                                        : 'bg-gray-100 text-gray-800'
                                    }`}>
                                      {driver.isOnDuty ? 'On Duty' : 'Off Duty'}
                                    </div>
                                  </div>
                                </div>
                              </SelectItem>
                            ))
                          ) : (
                            <SelectItem value="no-drivers" disabled>
                              <div className="flex items-center gap-2 text-gray-500">
                                <User className="w-4 h-4" />
                                No drivers available - ask admin to add drivers in Administration → Driver Management
                              </div>
                            </SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Route Selection */}
              <FormField
                control={checkInForm.control}
                name="routeId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-2">
                      <RouteIcon className="h-4 w-4" />
                      Select Route to Drive
                    </FormLabel>
                    <FormControl>
                      <Select onValueChange={field.onChange} defaultValue={field.value}>
                        <SelectTrigger data-testid="select-route">
                          <SelectValue placeholder="Choose which route you'll be driving" />
                        </SelectTrigger>
                        <SelectContent>
                          {Array.isArray(availableRoutes) && availableRoutes.length > 0 ? (
                            availableRoutes.map((route: any) => (
                              <SelectItem key={route.id} value={route.id}>
                                {route.name} ({route.startTime} - {route.endTime})
                              </SelectItem>
                            ))
                          ) : (
                            <SelectItem value="no-routes" disabled>No routes available</SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Vehicle Selection */}
              <FormField
                control={checkInForm.control}
                name="busId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-2">
                      <Bus className="h-4 w-4" />
                      Select Vehicle to Drive
                    </FormLabel>
                    <FormControl>
                      <Select onValueChange={field.onChange} defaultValue={field.value}>
                        <SelectTrigger data-testid="select-bus">
                          <SelectValue placeholder="Choose which vehicle you'll be driving" />
                        </SelectTrigger>
                        <SelectContent>
                          {Array.isArray(availableBuses) && availableBuses.length > 0 ? (
                            availableBuses.map((bus: any) => (
                              <SelectItem key={bus.id} value={bus.id}>
                                Bus #{bus.busNumber} - {bus.make} {bus.model} ({bus.year})
                              </SelectItem>
                            ))
                          ) : (
                            <SelectItem value="no-buses" disabled>No vehicles available</SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Gas Level */}
              <FormField
                control={checkInForm.control}
                name="fuelLevel"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-2">
                      <Fuel className="h-4 w-4" />
                      Current Gas Level
                    </FormLabel>
                    <FormControl>
                      <Select onValueChange={field.onChange} defaultValue={field.value}>
                        <SelectTrigger data-testid="select-fuel-level">
                          <SelectValue placeholder="Select current fuel level" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="Empty">Empty</SelectItem>
                          <SelectItem value="1/4">1/4 Tank</SelectItem>
                          <SelectItem value="1/2">1/2 Tank</SelectItem>
                          <SelectItem value="3/4">3/4 Tank</SelectItem>
                          <SelectItem value="Full">Full Tank</SelectItem>
                        </SelectContent>
                      </Select>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Interior Cleanliness */}
              <FormField
                control={checkInForm.control}
                name="interiorClean"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                    <div className="space-y-0.5">
                      <FormLabel className="flex items-center gap-2">
                        <CheckCircle className="h-4 w-4" />
                        Interior Cleanliness
                      </FormLabel>
                      <div className="text-sm text-gray-600">
                        Is the inside of the bus clean and ready for students?
                      </div>
                    </div>
                    <FormControl>
                      <div className="flex gap-2">
                        <Button
                          type="button"
                          variant={field.value === true ? "default" : "outline"}
                          size="sm"
                          onClick={() => field.onChange(true)}
                          data-testid="button-interior-clean-yes"
                        >
                          Yes
                        </Button>
                        <Button
                          type="button"
                          variant={field.value === false ? "destructive" : "outline"}
                          size="sm"
                          onClick={() => field.onChange(false)}
                          data-testid="button-interior-clean-no"
                        >
                          No
                        </Button>
                      </div>
                    </FormControl>
                  </FormItem>
                )}
              />

              {/* Exterior Cleanliness */}
              <FormField
                control={checkInForm.control}
                name="exteriorClean"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                    <div className="space-y-0.5">
                      <FormLabel className="flex items-center gap-2">
                        <Car className="h-4 w-4" />
                        Exterior Cleanliness
                      </FormLabel>
                      <div className="text-sm text-gray-600">
                        Is the outside of the bus clean and presentable?
                      </div>
                    </div>
                    <FormControl>
                      <div className="flex gap-2">
                        <Button
                          type="button"
                          variant={field.value === true ? "default" : "outline"}
                          size="sm"
                          onClick={() => field.onChange(true)}
                          data-testid="button-exterior-clean-yes"
                        >
                          Yes
                        </Button>
                        <Button
                          type="button"
                          variant={field.value === false ? "destructive" : "outline"}
                          size="sm"
                          onClick={() => field.onChange(false)}
                          data-testid="button-exterior-clean-no"
                        >
                          No
                        </Button>
                      </div>
                    </FormControl>
                  </FormItem>
                )}
              />

              <div className="flex justify-end space-x-2 pt-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowCheckInDialog(false)}
                  disabled={checkInMutation.isPending}
                  data-testid="button-cancel-check-in"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={checkInMutation.isPending}
                  className="bg-green-600 hover:bg-green-700"
                  data-testid="button-submit-check-in"
                >
                  {checkInMutation.isPending ? (
                    <>
                      <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                      Checking In...
                    </>
                  ) : (
                    <>
                      <Power className="h-4 w-4 mr-2" />
                      Complete Check-In & Go On Duty
                    </>
                  )}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Q406: going off duty with children still on the bus: warn, never block */}
      <AlertDialog open={confirmOffDuty !== null} onOpenChange={(open) => { if (!open) setConfirmOffDuty(null); }}>
        <AlertDialogContent data-testid="dialog-off-duty-on-bus">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {onBusTitle(shownOffDutyCount.current)}
            </AlertDialogTitle>
            <AlertDialogDescription>Their parents haven't been told they're off the bus.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-12" data-testid="button-off-duty-stay" onClick={() => { setConfirmOffDuty(null); setActiveTab("students"); }}>
              Mark them dropped off
            </AlertDialogCancel>
            <AlertDialogAction
              className="h-12"
              data-testid="button-off-duty-anyway"
              onClick={() => {
                toggleDutyMutation.mutate(false);
                setConfirmOffDuty(null);
              }}
            >
              Go off duty anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Q392: driving-safety popup; only OK goes on to check-in */}
      <AlertDialog open={showSafetyDialog} onOpenChange={setShowSafetyDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Drive safely</AlertDialogTitle>
            <AlertDialogDescription>
              For safety, do not use the app while driving. Only use it when parked safely.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction
              data-testid="button-safety-ok"
              onClick={() => {
                setShowSafetyDialog(false);
                // Q395b: check in as yourself by default.
                checkInForm.reset({ ...CHECK_IN_DEFAULTS, driverId: user?.id ?? "" });
                setShowCheckInDialog(true);
              }}
            >
              OK
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Q384: on duty, Admin view asks first; staying is the default */}
      <AlertDialog open={confirmAdminView} onOpenChange={setConfirmAdminView}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Switch to Admin view?</AlertDialogTitle>
            <AlertDialogDescription>
              You're on duty. Your bus location stops updating while you're in Admin view.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-stay-driver-view">Stay in Driver view</AlertDialogCancel>
            <AlertDialogAction data-testid="button-switch-admin-view" onClick={goToAdminView}>
              Switch anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Q373: confirm taking over another driver's route */}
      <AlertDialog open={!!routeTakeover} onOpenChange={(open) => { if (!open) setRouteTakeover(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{routeTakeover?.message}</AlertDialogTitle>
            <AlertDialogDescription>
              {/* Q361b: checking in someone else (a Driver + Admin or a master)
                  → families message that driver, not the signed-in user. */}
              {routeTakeover && routeTakeover.data.driverId !== (user as any)?.id
                ? "Families on this route will message the driver you're checking in until the route is moved back."
                : <>{routeTakeover?.firstName ? `${routeTakeover.firstName}'s` : "The other driver's"} families will message you until the route is moved back.</>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-route-takeover">Cancel</AlertDialogCancel>
            <AlertDialogAction
              data-testid="button-confirm-route-takeover"
              disabled={checkInMutation.isPending}
              onClick={() => {
                if (routeTakeover) checkInMutation.mutate({ ...routeTakeover.data, takeOver: true });
              }}
            >
              Take over route
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Shift Summary Dialog */}
      <Dialog open={!!shiftSummary} onOpenChange={(open) => !open && setShiftSummary(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Shift Complete</DialogTitle>
            <DialogDescription>Here's your shift summary:</DialogDescription>
          </DialogHeader>
          {shiftSummary && (
            <div className="py-2">
              <p className="text-center text-lg font-medium" data-testid="text-shift-times">
                {shiftSummary.start ? `${formatClock(shiftSummary.start)} – ${formatClock(shiftSummary.end)}` : `Ended ${formatClock(shiftSummary.end)}`}
              </p>
              {shiftSummary.totals ? (
                <div className="grid grid-cols-2 gap-4 pt-4">
                  <div className="bg-blue-50 rounded-lg p-4 text-center">
                    <p className="text-3xl font-bold text-blue-600">
                      {Math.floor(shiftSummary.totals.durationMinutes / 60)}h {shiftSummary.totals.durationMinutes % 60}m
                    </p>
                    <p className="text-sm text-gray-600 mt-1">Duration</p>
                  </div>
                  <div className="bg-green-50 rounded-lg p-4 text-center">
                    <p className="text-3xl font-bold text-green-600">{shiftSummary.totals.schoolsVisited}</p>
                    <p className="text-sm text-gray-600 mt-1">Schools Visited</p>
                  </div>
                  <div className="bg-purple-50 rounded-lg p-4 text-center">
                    <p className="text-3xl font-bold text-purple-600">{shiftSummary.totals.studentsPresent}</p>
                    <p className="text-sm text-gray-600 mt-1">Picked Up</p>
                  </div>
                  <div className="bg-teal-50 rounded-lg p-4 text-center">
                    <p className="text-3xl font-bold text-teal-600">{shiftSummary.totals.studentsDroppedOff}</p>
                    <p className="text-sm text-gray-600 mt-1">Dropped Off</p>
                  </div>
                  <div className="bg-orange-50 rounded-lg p-4 text-center">
                    <p className="text-3xl font-bold text-orange-600">{shiftSummary.totals.studentsAbsent}</p>
                    <p className="text-sm text-gray-600 mt-1">Absent</p>
                  </div>
                </div>
              ) : (
                <p className="text-center text-sm text-gray-600 pt-4" data-testid="text-shift-totals-unavailable">Totals not available</p>
              )}
            </div>
          )}
          <Button onClick={() => setShiftSummary(null)} className="w-full">
            Done
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
