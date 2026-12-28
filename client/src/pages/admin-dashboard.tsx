import { useEffect, useState, useMemo, useRef } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import Navigation from "@/components/shared/Navigation";
import { BusTrackingMap, BusTrackingLegend } from "@/components/shared/BusTrackingMap";
import { useQuery, useQueries, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient, API_TIMEOUT_MESSAGE } from "@/lib/queryClient";
import { apiUrl } from "@/lib/apiBase";
import { friendlyErrorText } from "@/lib/errorText";
import { newNoticeCount, type UnreadNoticeCounts } from "@/lib/noticeBadge";
import { Link } from "wouter";
import { showRebuyNotice, type PendingStatus } from "@/lib/onboardingRoute";
import { showViewSwitch } from "@/lib/driverView";
import { formatStoredDate } from "@/lib/localDate";
import { rowRun, runCounts } from "@/lib/runStops";
import { offRouteSchools, routeSchoolIdsOf, studentsOffRoute, type CheckStudent } from "@/lib/routeSchoolCheck";
import { driverRouteLabel } from "@/lib/driverRouteLabel";
import { isUnauthorizedError } from "@/lib/authUtils";
import { isOfficeRole, isPlainMaster } from "@/lib/roles";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { 
  Users, UserCheck, Car, Settings, Plus, FileText, Calendar, 
  AlertTriangle, CheckCircle, Fuel, Wrench, Shield, MapPin, Edit, Clock, X, Calculator,
  Trash2, GraduationCap, Route as RouteIcon, Loader2, ChevronUp, ChevronDown, Edit2, Eye,
  Power, User, MessageSquare, Bell, Send, Archive, RotateCcw, RefreshCw, ClipboardList,
  ShieldAlert, ArrowLeft
} from "lucide-react";
import { calculateRouteDuration, formatDuration, geocodeAddress, calculateRouteFromStops, type Coordinates } from "@/lib/distanceUtils";
import { ShiftReports } from "@/components/admin/ShiftReports";
import { MasterAdminPanel } from "@/components/admin/MasterAdminPanel";
import { JourneyReports } from "@/components/admin/JourneyReports";
import { TripRecords } from "@/components/admin/TripRecords";
import { LinkCodeButton } from "@/components/admin/LinkCodeManager";
import { ParentAccounts } from "@/components/admin/ParentAccounts";
import { HelpCenter } from "@/components/shared/HelpCenter";
import { RouteSkipsPanel } from "@/components/admin/RouteSkipsPanel";
import { ReportedAbsences } from "@/components/admin/ReportedAbsences";
import { GettingStarted, useGettingStartedData, requiredStepsDone, markTimezoneChecked, DEFAULT_TIMEZONE } from "@/components/admin/GettingStarted";

// Form schema for adding buses
const addBusSchema = z.object({
  busNumber: z.string().min(1, "Bus number is required"),
  make: z.string().min(1, "Make is required"),
  model: z.string().min(1, "Model is required"),
  year: z.coerce.number().min(1990, "Invalid year").max(new Date().getFullYear() + 1, "Invalid year"),
  capacity: z.coerce.number().min(1, "Capacity must be at least 1").max(200, "Invalid capacity"),
  licensePlate: z.string().min(1, "License plate is required"),
  status: z.enum(["idle", "on_route", "maintenance", "emergency", "inactive"]),
  fuelLevel: z.string().optional(),
  mileage: z.coerce.number().min(0, "Invalid mileage").optional(),
});

// Form schema for creating routes  
const routeSchema = z.object({
  name: z.string().min(1, "Route name is required"),
  description: z.string().optional(),
  busNumber: z.string().optional(),
  schoolId: z.string().optional(),
});

// School schema for validation
const schoolSchema = z.object({
  name: z.string().min(1, "School name is required"),
  address: z.string().min(1, "School address is required"),
});

const studentSchema = z.object({
  firstName: z.string().min(1, "First name is required"),
  lastName: z.string().min(1, "Last name is required"),
  grade: z.string().optional(),
  schoolId: z.string().optional(),
  routeId: z.string().optional(),
  stopId: z.string().optional(),
  isActive: z.boolean().default(true),
});

// Driver schema for validation
const driverSchema = z.object({
  firstName: z.string().min(1, "First name is required"),
  lastName: z.string().min(1, "Last name is required"),
  email: z.string().email("Invalid email address"),
  phone: z.string().min(10, "Phone number must be at least 10 digits"),
  address: z.string().optional(),
  licenseNumber: z.string().min(1, "License number is required"),
  licenseState: z.string().min(2, "License state is required"),
  licenseExpiryDate: z.string().optional(),
  hireDate: z.string().optional(),
  emergencyContactName: z.string().optional(),
  emergencyContactPhone: z.string().optional(),
});

// Route assignment schema
const routeAssignmentSchema = z.object({
  driverId: z.string().min(1, "Driver is required"),
  routeId: z.string().min(1, "Route is required"),
});

// Bus assignment schema
const busAssignmentSchema = z.object({
  driverId: z.string().min(1, "Driver is required"),
  busId: z.string().min(1, "Bus is required"),
});

// Invite employee schema
const inviteEmployeeSchema = z.object({
  firstName: z.string().min(1, "First name is required"),
  lastName: z.string().min(1, "Last name is required"),
  email: z.string().email("Invalid email address"),
  role: z.enum(["driver", "admin"]),
});

// Notification schema for parent alerts
const notificationSchema = z.object({
  type: z.enum(["delay", "emergency", "info", "route_change"]),
  title: z.string().min(1, "Title is required").max(100, "Title must be 100 characters or fewer"),
  message: z.string().min(1, "Message is required").max(300, "Message must be 300 characters or fewer"),
  routeId: z.string().optional(),
  busId: z.string().optional(),
  isGlobal: z.boolean().default(false),
  estimatedDelay: z.coerce.number().int("Delay must be a whole number").min(0, "Delay can't be negative").optional(),
});

// Q366: the school's time zone. US zones first, then "Other…" for any IANA
// name (the server validates it).
const US_TIME_ZONES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "America/New_York", label: "Eastern" },
  { value: "America/Chicago", label: "Central" },
  { value: "America/Denver", label: "Mountain" },
  { value: "America/Phoenix", label: "Arizona" },
  { value: "America/Los_Angeles", label: "Pacific" },
  { value: "America/Anchorage", label: "Alaska" },
  { value: "Pacific/Honolulu", label: "Hawaii" },
];
const OTHER_TIME_ZONE = "other";

function TimeZoneSetting({ current, saving, onSave }: { current: string; saving: boolean; onSave: (timezone: string) => void }) {
  const isUs = US_TIME_ZONES.some((z) => z.value === current);
  const [choice, setChoice] = useState<string>(isUs ? current : OTHER_TIME_ZONE);
  const [other, setOther] = useState<string>(isUs ? "" : current);
  useEffect(() => {
    const us = US_TIME_ZONES.some((z) => z.value === current);
    setChoice(us ? current : OTHER_TIME_ZONE);
    setOther(us ? "" : current);
  }, [current]);
  const value = choice === OTHER_TIME_ZONE ? other.trim() : choice;
  const currentLabel = US_TIME_ZONES.find((z) => z.value === current)?.label;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2">
          <Clock className="w-5 h-5 text-orange-600" />
          Time zone
        </CardTitle>
        <CardDescription>
          Times on reports and alerts use your school's time zone.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap gap-3">
          <Select value={choice} onValueChange={setChoice}>
            <SelectTrigger className="w-56" data-testid="select-timezone" aria-label="Time zone">
              <SelectValue placeholder="Select a time zone" />
            </SelectTrigger>
            <SelectContent>
              {US_TIME_ZONES.map((z) => (
                <SelectItem key={z.value} value={z.value}>{z.label} ({z.value})</SelectItem>
              ))}
              <SelectItem value={OTHER_TIME_ZONE}>Other…</SelectItem>
            </SelectContent>
          </Select>
          {choice === OTHER_TIME_ZONE && (
            <Input
              value={other}
              onChange={(e) => setOther(e.target.value)}
              placeholder="e.g. America/Puerto_Rico"
              className="flex-1 min-w-48"
              aria-label="Other time zone"
              data-testid="input-timezone-other"
            />
          )}
          <Button onClick={() => value && onSave(value)} disabled={saving || !value} data-testid="button-save-timezone">
            {saving ? "Saving..." : "Save"}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground mt-2">
          Current: {currentLabel ? `${currentLabel} (${current})` : current}
        </p>
      </CardContent>
    </Card>
  );
}

// Component to display route stop count based on schools
// Q368: the Create New Route dialog's stop rows, in on-screen order. A row
// with nothing typed (no name, address or time) is skipped; a row with only
// some of name / address (Q361b: or only a time) is "half filled" and
// refuses the create before anything is sent. `firstHalfFilled` is the first
// such row, so the toast can name it.
type RouteStopRow = { name: string; address: string; scheduledTime: string; schoolId?: string };
function prepareRouteStops(rows: RouteStopRow[]): { kept: RouteStopRow[]; halfFilled: boolean; firstHalfFilled?: RouteStopRow } {
  const kept: RouteStopRow[] = [];
  let halfFilled = false;
  let firstHalfFilled: RouteStopRow | undefined;
  for (const row of rows) {
    const name = row.name.trim();
    const address = row.address.trim();
    const time = row.scheduledTime.trim();
    if (!name && !address && !time) continue;
    if (!name || !address) {
      halfFilled = true;
      if (!firstHalfFilled) firstHalfFilled = row;
      continue;
    }
    kept.push({ ...row, name, address, scheduledTime: row.scheduledTime.trim() });
  }
  return firstHalfFilled ? { kept, halfFilled, firstHalfFilled } : { kept, halfFilled };
}

// Q361b: the half-filled toast. A stop filled from a school whose address
// isn't saved names that school; anything else gets the general text.
function halfFilledStopMessage(row?: RouteStopRow): string {
  if (row?.schoolId && row.name.trim() && !row.address.trim()) {
    return `${row.name.trim()} has no saved address. Type one into its stop.`;
  }
  return "Each stop needs a name and an address";
}

function RouteStopCount({ routeId, students }: { routeId: string; students?: unknown }) {
  const { data: schools } = useQuery({
    queryKey: ["/api/routes", routeId, "schools"],
    retry: false,
  });

  const schoolCount = Array.isArray(schools) ? schools.length : 0;
  // Q389: students on this route whose school isn't one of its schools (the dashboard's
  // cached /api/students list and this cell's own schools reply; no new request).
  const offRouteCount = studentsOffRoute(students as CheckStudent[] | undefined, routeId, routeSchoolIdsOf(schools)).length;
  
  return (
    <div className="flex items-center space-x-1">
      <MapPin className="w-4 h-4 text-gray-400" />
      <span>{schoolCount} {schoolCount === 1 ? 'stop' : 'stops'}</span>
      {schoolCount > 0 && (
        <Badge variant="secondary" className="ml-1">
          {schoolCount} {schoolCount === 1 ? 'school' : 'schools'}
        </Badge>
      )}
      {offRouteCount > 0 && (
        <Badge variant="outline" className="ml-1 border-amber-300 bg-amber-50 text-amber-800" data-testid={`badge-route-off-school-${routeId}`}>
          {offRouteCount} {offRouteCount === 1 ? "student" : "students"} at a school not on this route
        </Badge>
      )}
    </div>
  );
}

// Q483-sum-start
// Q483 (LEAK-15): the Total Stops number from each route's schools reply. A
// route whose reply failed (or isn't an array) counts 0, as before.
function sumRouteSchoolCounts(replies: { data?: unknown }[]): number {
  return replies.reduce((sum, r) => sum + (Array.isArray(r?.data) ? r.data.length : 0), 0);
}
// Q483-sum-end

// Component to display total stops count with accurate school-based counting.
// Q483: one React Query per route with RouteStopCount's key, so the table row
// and this card share one answer per route (no second request), and the total
// follows when a route's schools change (the same key is invalidated).
function TotalStopsDisplay({ routes }: { routes: any }) {
  const routeList: any[] = Array.isArray(routes) ? routes : [];
  const replies = useQueries({
    queries: routeList.map((route: any) => ({
      queryKey: ["/api/routes", route.id, "schools"],
      retry: false,
    })),
  });
  const isLoading = replies.some((r) => r.isPending);
  const totalStops = sumRouteSchoolCounts(replies);

  return (
    <div className="text-3xl font-bold">
      {isLoading ? "..." : totalStops}
    </div>
  );
}

// Task form validation schema
const taskFormSchema = z.object({
  title: z.string().min(1, "Task title is required"),
  description: z.string().optional(),
  assignedToId: z.string().min(1, "Please select a driver"),
  priority: z.enum(["normal", "high", "urgent"]),
  dueDate: z.string().optional(),
});

// Driver Tasks Section Component for Admin Dashboard
function DriverTasksSection({ drivers }: { drivers: any }) {
  const { toast } = useToast();
  const [isCreateTaskDialogOpen, setIsCreateTaskDialogOpen] = useState(false);

  const taskForm = useForm<z.infer<typeof taskFormSchema>>({
    resolver: zodResolver(taskFormSchema),
    defaultValues: {
      title: "",
      description: "",
      assignedToId: "",
      priority: "normal",
      dueDate: "",
    },
  });

  const { data: tasks, isLoading: tasksLoading } = useQuery({
    queryKey: ["/api/driver-tasks"],
    retry: false,
  });

  const createTaskMutation = useMutation({
    mutationFn: async (data: any) => {
      return apiRequest("/api/driver-tasks", "POST", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/driver-tasks"] });
      setIsCreateTaskDialogOpen(false);
      taskForm.reset();
      toast({
        title: "Success",
        description: "Task assigned to driver",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: friendlyErrorText(error, "Failed to create task"),
        variant: "destructive",
      });
    },
  });

  const getDriverName = (driverId: string) => {
    if (!Array.isArray(drivers)) return "Unknown";
    const driver = drivers.find((d: any) => d.id === driverId);
    return driver ? `${driver.firstName} ${driver.lastName}` : "Unknown";
  };

  const getPriorityColor = (priority: string) => {
    switch (priority) {
      case "urgent": return "bg-red-100 text-red-800";
      case "high": return "bg-orange-100 text-orange-800";
      default: return "bg-gray-100 text-gray-800";
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap justify-between items-center gap-2">
          <div>
            <CardTitle className="flex items-center">
              <FileText className="w-5 h-5 mr-2" />
              Driver Tasks
            </CardTitle>
            <CardDescription>View and assign tasks to drivers</CardDescription>
          </div>
          <Dialog open={isCreateTaskDialogOpen} onOpenChange={setIsCreateTaskDialogOpen}>
            <DialogTrigger asChild>
              <Button data-testid="button-create-task">
                <Plus className="w-4 h-4 mr-2" />
                Assign Task
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Assign New Task</DialogTitle>
                <DialogDescription>Create a task and assign it to a driver</DialogDescription>
              </DialogHeader>
              <Form {...taskForm}>
                <form onSubmit={taskForm.handleSubmit((data) => createTaskMutation.mutate(data))} className="space-y-4">
                  <FormField
                    control={taskForm.control}
                    name="title"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Task Title *</FormLabel>
                        <FormControl>
                          <Input 
                            {...field} 
                            placeholder="e.g. Vehicle inspection" 
                            data-testid="input-task-title"
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={taskForm.control}
                    name="description"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Description</FormLabel>
                        <FormControl>
                          <Textarea 
                            {...field} 
                            placeholder="Task details..." 
                            data-testid="input-task-description"
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={taskForm.control}
                    name="assignedToId"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Assign To *</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger data-testid="select-task-driver">
                              <SelectValue placeholder="Select driver" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {Array.isArray(drivers) && drivers.map((driver: any) => (
                              <SelectItem key={driver.id} value={driver.id}>
                                {driver.firstName} {driver.lastName}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <div className="grid grid-cols-2 gap-4">
                    <FormField
                      control={taskForm.control}
                      name="priority"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Priority</FormLabel>
                          <Select onValueChange={field.onChange} value={field.value}>
                            <FormControl>
                              <SelectTrigger data-testid="select-task-priority">
                                <SelectValue placeholder="Select priority" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              <SelectItem value="normal">Normal</SelectItem>
                              <SelectItem value="high">High</SelectItem>
                              <SelectItem value="urgent">Urgent</SelectItem>
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={taskForm.control}
                      name="dueDate"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Due Date</FormLabel>
                          <FormControl>
                            <Input 
                              type="date" 
                              {...field} 
                              data-testid="input-task-duedate"
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <div className="flex justify-end space-x-3 pt-4">
                    <Button type="button" variant="outline" onClick={() => setIsCreateTaskDialogOpen(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" disabled={createTaskMutation.isPending} data-testid="button-submit-task">
                      {createTaskMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                      Assign Task
                    </Button>
                  </div>
                </form>
              </Form>
            </DialogContent>
          </Dialog>
        </div>
      </CardHeader>
      <CardContent>
        {tasksLoading ? (
          <div className="flex items-center justify-center py-4">
            <Loader2 className="w-6 h-6 animate-spin" />
          </div>
        ) : Array.isArray(tasks) && tasks.length > 0 ? (
          <div className="max-h-[300px] overflow-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Task</TableHead>
                <TableHead>Assigned To</TableHead>
                <TableHead>Priority</TableHead>
                <TableHead>Due Date</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.map((task: any) => (
                <TableRow key={task.id} data-testid={`task-row-${task.id}`}>
                  <TableCell>
                    <div>
                      <div className="font-medium">{task.title}</div>
                      {task.description && (
                        <div className="text-sm text-gray-500 whitespace-pre-wrap">{task.description}</div>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>{getDriverName(task.assignedToId)}</TableCell>
                  <TableCell>
                    <Badge className={getPriorityColor(task.priority)}>
                      {task.priority}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {task.dueDate ? formatStoredDate(task.dueDate) : "-"}
                  </TableCell>
                  <TableCell>
                    {task.isCompleted ? (
                      <Badge className="bg-green-100 text-green-800">
                        <CheckCircle className="w-3 h-3 mr-1" />
                        Completed
                      </Badge>
                    ) : (
                      <Badge variant="outline">Pending</Badge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </div>
        ) : (
          <div className="text-center py-4">
            <FileText className="w-8 h-8 text-gray-400 mx-auto mb-2" />
            <p className="text-gray-500 text-sm">No tasks assigned yet</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// Notifications Tab Component
function NotificationsTab({ routes, buses }: { routes: any; buses: any }) {
  const { toast } = useToast();
  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false);
  const [notificationView, setNotificationView] = useState<'parent' | 'driver' | 'system'>('parent');
  const [alertRecipient, setAlertRecipient] = useState<'parent' | 'driver'>('parent');
  const [isTaskDialogOpen, setIsTaskDialogOpen] = useState(false);
  const [selectedNotificationForTask, setSelectedNotificationForTask] = useState<any>(null);

  const taskForm = useForm<z.infer<typeof taskFormSchema>>({
    resolver: zodResolver(taskFormSchema),
    defaultValues: {
      title: "",
      description: "",
      assignedToId: "",
      priority: "normal",
      dueDate: "",
    },
  });

  const form = useForm<z.infer<typeof notificationSchema>>({
    resolver: zodResolver(notificationSchema),
    defaultValues: {
      type: "info",
      title: "",
      message: "",
      routeId: "",
      busId: "",
      isGlobal: false,
      estimatedDelay: undefined,
    },
  });

  const { data: notifications, isLoading } = useQuery({
    queryKey: ["/api/notifications"],
    retry: false,
    refetchInterval: 30000,
  });

  const { data: systemNotifications, isLoading: systemNotificationsLoading } = useQuery({
    queryKey: ["/api/system-notifications"],
    retry: false,
    refetchInterval: 30000,
  });

  // Q526: the Driver Messages label uses the server's count (the list holds 200).
  const { data: unreadNoticeCounts, isError: unreadNoticeCountsFailed } = useQuery<UnreadNoticeCounts>({
    queryKey: ["/api/system-notifications/unread-count"],
    retry: false,
    refetchInterval: 30000,
  });

  const { data: drivers } = useQuery({
    queryKey: ["/api/drivers"],
    retry: false,
  });

  const markAsReadMutation = useMutation({
    mutationFn: async (id: string) => {
      return apiRequest(`/api/system-notifications/${id}/read`, "PATCH");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/system-notifications"] });
      queryClient.invalidateQueries({ queryKey: ["/api/system-notifications/unread-count"] });
    },
  });

  const createNotificationMutation = useMutation({
    mutationFn: async (data: z.infer<typeof notificationSchema>) => {
      const payload = {
        ...data,
        routeId: data.routeId && data.routeId !== "all" ? data.routeId : null,
        busId: data.busId && data.busId !== "none" ? data.busId : null,
      };
      return apiRequest("/api/notifications", "POST", payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
      setIsCreateDialogOpen(false);
      form.reset();
      toast({
        title: "Success",
        description: "Notification sent to parents",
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

  const createDriverAlertMutation = useMutation({
    mutationFn: async (data: z.infer<typeof notificationSchema>) => {
      return apiRequest("/api/system-notifications", "POST", {
        title: data.title,
        message: data.message,
        type: data.type,
        recipientRole: 'all_drivers',
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/system-notifications"] });
      queryClient.invalidateQueries({ queryKey: ["/api/system-notifications/unread-count"] });
      setIsCreateDialogOpen(false);
      form.reset();
      toast({
        title: "Success",
        description: "Alert sent to all drivers",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: friendlyErrorText(error, "Failed to send alert to drivers"),
        variant: "destructive",
      });
    },
  });

  const deleteNotificationMutation = useMutation({
    mutationFn: async (id: string) => {
      return apiRequest(`/api/notifications/${id}`, "DELETE");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
      toast({
        title: "Success",
        description: "Notification deleted",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to delete notification",
        variant: "destructive",
      });
    },
  });

  const deleteSystemNotificationMutation = useMutation({
    mutationFn: async (id: string) => {
      return apiRequest(`/api/system-notifications/${id}`, "DELETE");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/system-notifications"] });
      queryClient.invalidateQueries({ queryKey: ["/api/system-notifications/unread-count"] });
      toast({
        title: "Success",
        description: "Notification deleted",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to delete notification",
        variant: "destructive",
      });
    },
  });

  const createTaskFromNotificationMutation = useMutation({
    mutationFn: async (data: any) => {
      return apiRequest("/api/driver-tasks", "POST", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/driver-tasks"] });
      setIsTaskDialogOpen(false);
      setSelectedNotificationForTask(null);
      taskForm.reset();
      toast({
        title: "Success",
        description: "Task created from notification",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: friendlyErrorText(error, "Failed to create task"),
        variant: "destructive",
      });
    },
  });

  const openTaskDialogFromNotification = (notification: any) => {
    const priority = notification.type === 'emergency' ? 'urgent' : 
                     notification.type === 'delay' ? 'high' : 'normal';
    taskForm.reset({
      title: notification.title,
      description: `${notification.message}\n\n(Created from notification sent on ${new Date(notification.createdAt).toLocaleString()})`,
      assignedToId: "",
      priority,
      dueDate: "",
    });
    setSelectedNotificationForTask(notification);
    setIsTaskDialogOpen(true);
  };

  const notificationType = form.watch("type");

  const getTypeColor = (type: string) => {
    switch (type) {
      case "emergency": return "bg-red-100 text-red-800 border-red-200";
      case "delay": return "bg-orange-100 text-orange-800 border-orange-200";
      case "route_change": return "bg-blue-100 text-blue-800 border-blue-200";
      default: return "bg-gray-100 text-gray-800 border-gray-200";
    }
  };

  const getTypeIcon = (type: string) => {
    switch (type) {
      case "emergency": return <AlertTriangle className="w-4 h-4 text-red-600" />;
      case "delay": return <Clock className="w-4 h-4 text-orange-600" />;
      case "route_change": return <RouteIcon className="w-4 h-4 text-blue-600" />;
      default: return <Bell className="w-4 h-4 text-gray-600" />;
    }
  };

  const getDriverName = (senderId: string) => {
    if (!Array.isArray(drivers)) return "Driver";
    const driver = drivers.find((d: any) => d.id === senderId);
    return driver ? `${driver.firstName} ${driver.lastName}` : "Driver";
  };

  const driverNotifications = Array.isArray(systemNotifications) 
    ? systemNotifications.filter((n: any) => n.senderRole === 'driver')
    : [];

  const newDriverNotices = newNoticeCount(
    unreadNoticeCountsFailed ? undefined : unreadNoticeCounts?.fromDrivers,
    driverNotifications,
  );

  const adminToDriverAlerts = Array.isArray(systemNotifications)
    ? systemNotifications.filter((n: any) => n.senderRole === 'admin' && n.recipientRole === 'all_drivers')
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <div>
          <h2 className="text-2xl font-bold">Notifications Center</h2>
          <p className="text-gray-600">Manage alerts and view messages</p>
        </div>
        <div className="flex items-center space-x-2">
          <div className="flex rounded-lg border p-1">
            <Button 
              variant={notificationView === 'parent' ? 'default' : 'ghost'} 
              size="sm"
              onClick={() => setNotificationView('parent')}
            >
              Parent Alerts
            </Button>
            <Button 
              variant={notificationView === 'driver' ? 'default' : 'ghost'} 
              size="sm"
              onClick={() => setNotificationView('driver')}
            >
              Driver Alerts
            </Button>
            <Button 
              variant={notificationView === 'system' ? 'default' : 'ghost'} 
              size="sm"
              onClick={() => setNotificationView('system')}
              className="relative"
            >
              Driver Messages
              {newDriverNotices > 0 && (
                <Badge className="ml-1 h-5 min-w-[20px] p-0 text-xs bg-red-500" data-testid="badge-new-driver-notices">
                  {newDriverNotices}
                </Badge>
              )}
            </Button>
          </div>
          <Dialog open={isCreateDialogOpen} onOpenChange={(open) => {
            setIsCreateDialogOpen(open);
            if (open) {
              setAlertRecipient(notificationView === 'driver' ? 'driver' : 'parent');
            }
          }}>
            {(notificationView === 'parent' || notificationView === 'driver') && (
              <DialogTrigger asChild>
                <Button data-testid="button-create-notification">
                  <Plus className="w-4 h-4 mr-2" />
                  Send Alert
                </Button>
              </DialogTrigger>
            )}
            <DialogContent className="sm:max-w-[500px]">
            <DialogHeader>
              <DialogTitle>Send {alertRecipient === 'driver' ? 'Driver' : 'Parent'} Alert</DialogTitle>
              <DialogDescription>
                {alertRecipient === 'driver' 
                  ? 'Create a notification to alert all drivers about important updates.'
                  : 'Create a notification to alert parents about important updates.'}
              </DialogDescription>
            </DialogHeader>
            <Form {...form}>
              <form onSubmit={form.handleSubmit((data) => 
                alertRecipient === 'driver' 
                  ? createDriverAlertMutation.mutate(data)
                  : createNotificationMutation.mutate(data)
              )} className="space-y-4">
                <FormField
                  control={form.control}
                  name="type"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Alert Type *</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger data-testid="select-notification-type">
                            <SelectValue placeholder="Select type" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="emergency">
                            <span className="flex items-center">
                              <AlertTriangle className="w-4 h-4 mr-2 text-red-600" />
                              Emergency
                            </span>
                          </SelectItem>
                          <SelectItem value="delay">
                            <span className="flex items-center">
                              <Clock className="w-4 h-4 mr-2 text-orange-600" />
                              Delay
                            </span>
                          </SelectItem>
                          <SelectItem value="route_change">
                            <span className="flex items-center">
                              <RouteIcon className="w-4 h-4 mr-2 text-blue-600" />
                              Route Change
                            </span>
                          </SelectItem>
                          <SelectItem value="info">
                            <span className="flex items-center">
                              <Bell className="w-4 h-4 mr-2 text-gray-600" />
                              General Info
                            </span>
                          </SelectItem>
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
                      <FormLabel>Title *</FormLabel>
                      <FormControl>
                        <Input {...field} maxLength={100} placeholder="e.g. Bus 42 Delayed" data-testid="input-notification-title" />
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
                      <FormLabel>Message *</FormLabel>
                      <FormControl>
                        <Textarea {...field} maxLength={300} placeholder="Describe the situation..." data-testid="input-notification-message" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {notificationType === "delay" && (
                  <FormField
                    control={form.control}
                    name="estimatedDelay"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Estimated Delay (minutes)</FormLabel>
                        <FormControl>
                          <Input type="number" {...field} placeholder="e.g. 15" data-testid="input-estimated-delay" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}

                <FormField
                  control={form.control}
                  name="routeId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Affected Route (optional)</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger data-testid="select-notification-route">
                            <SelectValue placeholder="All routes" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="all">All routes</SelectItem>
                          {Array.isArray(routes) && routes.map((route: any) => (
                            <SelectItem key={route.id} value={route.id}>
                              {route.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="busId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Affected Bus (optional)</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger data-testid="select-notification-bus">
                            <SelectValue placeholder="Select bus" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="none">No specific bus</SelectItem>
                          {Array.isArray(buses) && buses.map((bus: any) => (
                            <SelectItem key={bus.id} value={bus.id}>
                              Bus {bus.busNumber}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <div className="flex justify-end space-x-3 pt-4">
                  <Button type="button" variant="outline" onClick={() => setIsCreateDialogOpen(false)}>
                    Cancel
                  </Button>
                  <Button 
                    type="submit" 
                    disabled={alertRecipient === 'driver' ? createDriverAlertMutation.isPending : createNotificationMutation.isPending} 
                    data-testid="button-send-notification"
                  >
                    {(alertRecipient === 'driver' ? createDriverAlertMutation.isPending : createNotificationMutation.isPending) ? (
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    ) : (
                      <Send className="w-4 h-4 mr-2" />
                    )}
                    Send Alert
                  </Button>
                </div>
              </form>
            </Form>
          </DialogContent>
        </Dialog>
        </div>
      </div>

      {notificationView === 'parent' ? (
        <>
          {isLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin" />
            </div>
          ) : Array.isArray(notifications) && notifications.length > 0 ? (
            <div className="space-y-3">
              {notifications.map((notification: any) => (
                <Card key={notification.id} className={`border-l-4 ${getTypeColor(notification.type)}`}>
                  <CardContent className="p-4">
                    <div className="flex items-start justify-between">
                      <div className="flex items-start space-x-3">
                        <div className="mt-1">{getTypeIcon(notification.type)}</div>
                        <div>
                          <div className="flex items-center space-x-2">
                            <h3 className="font-semibold">{notification.title}</h3>
                            <Badge variant="outline" className="text-xs">
                              {notification.type.replace("_", " ")}
                            </Badge>
                            {notification.estimatedDelay != null && notification.estimatedDelay > 0 && (
                              <Badge variant="secondary" className="text-xs">
                                ~{notification.estimatedDelay} min delay
                              </Badge>
                            )}
                          </div>
                          <p className="text-gray-600 mt-1">{notification.message}</p>
                          <p className="text-xs text-gray-400 mt-2">
                            Sent {new Date(notification.createdAt).toLocaleString()}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center space-x-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => openTaskDialogFromNotification(notification)}
                          title="Create task from this notification"
                        >
                          <ClipboardList className="w-4 h-4 text-blue-500 hover:text-blue-700" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => deleteNotificationMutation.mutate(notification.id)}
                          disabled={deleteNotificationMutation.isPending}
                          data-testid={`button-delete-notification-${notification.id}`}
                        >
                          <Trash2 className="w-4 h-4 text-gray-400 hover:text-red-500" />
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-12">
                <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mb-4">
                  <Bell className="w-8 h-8 text-gray-400" />
                </div>
                <h3 className="text-lg font-medium text-gray-900 mb-2">No Notifications Sent</h3>
                <p className="text-gray-500 text-center max-w-md">
                  Use the "Send Alert" button to notify parents about delays, emergencies, or route changes.
                </p>
              </CardContent>
            </Card>
          )}
        </>
      ) : notificationView === 'driver' ? (
        <>
          {systemNotificationsLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin" />
            </div>
          ) : adminToDriverAlerts.length > 0 ? (
            <div className="space-y-3">
              {adminToDriverAlerts.map((notification: any) => (
                <Card key={notification.id} className={`border-l-4 ${getTypeColor(notification.type)}`}>
                  <CardContent className="p-4">
                    <div className="flex items-start justify-between">
                      <div className="flex items-start space-x-3">
                        <div className="mt-1">{getTypeIcon(notification.type)}</div>
                        <div>
                          <div className="flex items-center space-x-2">
                            <h3 className="font-semibold">{notification.title}</h3>
                            <Badge variant="outline" className="text-xs bg-purple-100 text-purple-800">
                              To: All Drivers
                            </Badge>
                            <Badge variant="outline" className="text-xs">
                              {notification.type.replace("_", " ")}
                            </Badge>
                          </div>
                          <p className="text-gray-600 mt-1">{notification.message}</p>
                          <p className="text-xs text-gray-400 mt-2">
                            Sent {new Date(notification.createdAt).toLocaleString()}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center space-x-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => deleteSystemNotificationMutation.mutate(notification.id)}
                          disabled={deleteSystemNotificationMutation.isPending}
                        >
                          <Trash2 className="w-4 h-4 text-gray-400 hover:text-red-500" />
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-12">
                <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mb-4">
                  <Bell className="w-8 h-8 text-gray-400" />
                </div>
                <h3 className="text-lg font-medium text-gray-900 mb-2">No Driver Alerts Sent</h3>
                <p className="text-gray-500 text-center max-w-md">
                  Use the "Send Alert" button to notify drivers about important updates.
                </p>
              </CardContent>
            </Card>
          )}
        </>
      ) : (
        <>
          {systemNotificationsLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin" />
            </div>
          ) : driverNotifications.length > 0 ? (
            <div className="space-y-3">
              {driverNotifications.map((notification: any) => (
                <Card 
                  key={notification.id} 
                  className={`border-l-4 ${notification.isRead ? 'border-gray-200 bg-gray-50' : 'border-blue-500 bg-blue-50'}`}
                >
                  <CardContent className="p-4">
                    <div className="flex items-start justify-between">
                      <div className="flex items-start space-x-3">
                        <div className="mt-1">
                          <MessageSquare className={`w-4 h-4 ${notification.isRead ? 'text-gray-400' : 'text-blue-600'}`} />
                        </div>
                        <div>
                          <div className="flex items-center space-x-2">
                            <h3 className="font-semibold">{notification.title}</h3>
                            <Badge variant="outline" className="text-xs bg-blue-100 text-blue-800">
                              From: {getDriverName(notification.senderId)}
                            </Badge>
                            {!notification.isRead && (
                              <Badge className="text-xs bg-red-500">New</Badge>
                            )}
                          </div>
                          <p className="text-gray-600 mt-1">{notification.message}</p>
                          <p className="text-xs text-gray-400 mt-2">
                            Sent {new Date(notification.createdAt).toLocaleString()}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center space-x-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => openTaskDialogFromNotification(notification)}
                          title="Create task from this message"
                        >
                          <ClipboardList className="w-4 h-4 text-blue-500 hover:text-blue-700" />
                        </Button>
                        {!notification.isRead && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => markAsReadMutation.mutate(notification.id)}
                            disabled={markAsReadMutation.isPending}
                          >
                            <CheckCircle className="w-4 h-4 mr-1" />
                            Mark Read
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => deleteSystemNotificationMutation.mutate(notification.id)}
                          disabled={deleteSystemNotificationMutation.isPending}
                        >
                          <Trash2 className="w-4 h-4 text-gray-400 hover:text-red-500" />
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          ) : (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-12">
                <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mb-4">
                  <MessageSquare className="w-8 h-8 text-gray-400" />
                </div>
                <h3 className="text-lg font-medium text-gray-900 mb-2">No Driver Messages</h3>
                <p className="text-gray-500 text-center max-w-md">
                  Messages from drivers to parents will appear here.
                </p>
              </CardContent>
            </Card>
          )}
        </>
      )}

      {/* Create Task from Notification Dialog */}
      <Dialog open={isTaskDialogOpen} onOpenChange={setIsTaskDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Task from Notification</DialogTitle>
            <DialogDescription>
              Convert this notification into a task and assign it to a driver
            </DialogDescription>
          </DialogHeader>
          <Form {...taskForm}>
            <form onSubmit={taskForm.handleSubmit((data) => createTaskFromNotificationMutation.mutate(data))} className="space-y-4">
              <FormField
                control={taskForm.control}
                name="title"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Task Title *</FormLabel>
                    <FormControl>
                      <Input {...field} placeholder="e.g. Follow up on delay" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={taskForm.control}
                name="description"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Description</FormLabel>
                    <FormControl>
                      <Textarea {...field} placeholder="Task details..." rows={4} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={taskForm.control}
                name="assignedToId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Assign To *</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Select driver" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {Array.isArray(drivers) && drivers.map((driver: any) => (
                          <SelectItem key={driver.id} value={driver.id}>
                            {driver.firstName} {driver.lastName}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={taskForm.control}
                name="priority"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Priority</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Select priority" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="normal">Normal</SelectItem>
                        <SelectItem value="high">High</SelectItem>
                        <SelectItem value="urgent">Urgent</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={taskForm.control}
                name="dueDate"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Due Date (Optional)</FormLabel>
                    <FormControl>
                      <Input type="date" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="flex justify-end space-x-3 pt-4">
                <Button type="button" variant="outline" onClick={() => setIsTaskDialogOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={createTaskFromNotificationMutation.isPending}>
                  {createTaskFromNotificationMutation.isPending ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <ClipboardList className="w-4 h-4 mr-2" />
                  )}
                  Create Task
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// Q482-choices-start
// Q482 (DUP-15): the role choices the Team Members card offers, matching what
// PATCH /api/users/:id/role accepts from the caller. An admin or a master may
// pick any of the four. A Driver + Admin may only move a Parent or Driver
// between Parent and Driver; for an Administrator or a Driver + Admin member
// there is no dropdown (null), because the server refuses that change.
const ROLE_CHOICES: { value: string; label: string }[] = [
  { value: "parent", label: "Parent" },
  { value: "driver", label: "Driver" },
  { value: "admin", label: "Administrator" },
  { value: "driver_admin", label: "Driver + Admin" },
];
function teamRoleChoices(callerRole: string | null | undefined, memberRole: string | null | undefined): { value: string; label: string }[] | null {
  if (callerRole !== "driver_admin") return ROLE_CHOICES;
  if (memberRole === "admin" || memberRole === "driver_admin") return null;
  return ROLE_CHOICES.filter((c) => c.value === "parent" || c.value === "driver");
}
// Q482-choices-end

export default function AdminDashboard() {
  const { toast } = useToast();
  const { isAuthenticated, isLoading, user } = useAuth();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [editingBus, setEditingBus] = useState<any>(null);
  const [isDeleteBusDialogOpen, setIsDeleteBusDialogOpen] = useState(false);
  const [deletingBus, setDeletingBus] = useState<any>(null);
  // Q170: route archive / restore / delete
  const [showArchivedRoutes, setShowArchivedRoutes] = useState(false);
  const [archivingRoute, setArchivingRoute] = useState<any>(null);
  const [deletingRoute, setDeletingRoute] = useState<any>(null);
  const [deleteRouteConfirm, setDeleteRouteConfirm] = useState("");
  const [isDriverDialogOpen, setIsDriverDialogOpen] = useState(false);
  const [editingDriver, setEditingDriver] = useState<any>(null);
  const [isInviteEmployeeDialogOpen, setIsInviteEmployeeDialogOpen] = useState(false);
  // Q296: the setup link the server sends back on staging only (STAGING_INVITE_LINKS).
  const [inviteSetupLink, setInviteSetupLink] = useState<string | null>(null);
  const [showSuccessDialog, setShowSuccessDialog] = useState(false);
  const [successMessage, setSuccessMessage] = useState("");
  const [showStudentSuccessDialog, setShowStudentSuccessDialog] = useState(false);
  const [studentSuccessMessage, setStudentSuccessMessage] = useState("");
  const [isRouteDialogOpen, setIsRouteDialogOpen] = useState(false);
  const [isEditRouteDialogOpen, setIsEditRouteDialogOpen] = useState(false);
  const [editingRoute, setEditingRoute] = useState<any>(null);
  // Q362: schoolId is set when a stop was filled from "Quick Fill from School".
  const [routeStops, setRouteStops] = useState<Array<{ name: string; address: string; scheduledTime: string; schoolId?: string }>>([
    { name: '', address: '', scheduledTime: '' }
  ]);
  const [isAddSchoolDialogOpen, setIsAddSchoolDialogOpen] = useState(false);
  const [isEditSchoolDialogOpen, setIsEditSchoolDialogOpen] = useState(false);
  const [editingSchool, setEditingSchool] = useState<any>(null);
  const [isDeleteSchoolDialogOpen, setIsDeleteSchoolDialogOpen] = useState(false);
  const [schoolToDelete, setSchoolToDelete] = useState<any>(null);
  const [isStudentDialogOpen, setIsStudentDialogOpen] = useState(false);
  const [isEditStudentDialogOpen, setIsEditStudentDialogOpen] = useState(false);
  const [editingStudent, setEditingStudent] = useState<any>(null);
  // Q180: the student whose Delete dialog is open (null = closed)
  const [studentToDelete, setStudentToDelete] = useState<any>(null);
  const [showAddSchoolInRoute, setShowAddSchoolInRoute] = useState(false);
  const [activeTab, setActiveTab] = useState("fleet");
  const [calculatedDuration, setCalculatedDuration] = useState<number>(0);
  // Q519: the edit-route box's Calculate spinner (Q465 runs, reset on close).
  const [isCalculatingDuration, setIsCalculatingDuration] = useState(false);
  // Q519: the create-route box's own "Calculating..." state, so closing one box
  // never stops or changes the other's.
  const [isCalculatingCreateDuration, setIsCalculatingCreateDuration] = useState(false);
  // Q440: the edit-route dialog's calculated duration, not saved until Update Route
  // (calculatedDuration belongs to the create-route dialog).
  const [editDuration, setEditDuration] = useState<number | null>(null);
  useEffect(() => {
    if (!isEditRouteDialogOpen) setEditDuration(null);
  }, [isEditRouteDialogOpen]);
  // Q440b: the route the edit dialog is open for; a late Calculate or save
  // result for another route must not land on it.
  const editingRouteIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isEditRouteDialogOpen) editingRouteIdRef.current = null;
  }, [isEditRouteDialogOpen]);
  // Q465: each Calculate run gets a number; only the newest one may turn the
  // spinner off. Closing the dialog ends the spinner and retires any run.
  const calcRunRef = useRef(0);
  useEffect(() => {
    if (!isEditRouteDialogOpen) {
      calcRunRef.current += 1;
      setIsCalculatingDuration(false);
    }
  }, [isEditRouteDialogOpen]);
  const [selectedSchoolForRoute, setSelectedSchoolForRoute] = useState<string>("");
  const [addSchoolToCurrentRoute, setAddSchoolToCurrentRoute] = useState(false);
  const [isRouteAssignmentDialogOpen, setIsRouteAssignmentDialogOpen] = useState(false);
  const [selectedDriver, setSelectedDriver] = useState<any>(null);
  const [isBusAssignmentDialogOpen, setIsBusAssignmentDialogOpen] = useState(false);
  const [driverViewMode, setDriverViewMode] = useState<'active' | 'archived'>('active');
  const [isDeactivateDriverDialogOpen, setIsDeactivateDriverDialogOpen] = useState(false);
  const [driverToDeactivate, setDriverToDeactivate] = useState<any>(null);
  const [attendanceStatusFilter, setAttendanceStatusFilter] = useState('all');
  const [attendanceRouteFilter, setAttendanceRouteFilter] = useState('all');
  const [attendanceDriverFilter, setAttendanceDriverFilter] = useState('all');
  const [attendanceSearchFilter, setAttendanceSearchFilter] = useState('');
  // Q397b: All / AM / PM (a row without a run is AM).
  const [attendanceRunFilter, setAttendanceRunFilter] = useState('all');

  // School reordering functions
  const moveSchoolUp = async (schoolId: string, currentIndex: number) => {
    if (currentIndex === 0 || !editingRoute) return;

    try {
      await apiRequest(`/api/routes/${editingRoute.id}/schools/reorder`, 'PUT', {
        schoolId,
        direction: 'up'
      });

      // Invalidate and refetch route schools
      queryClient.invalidateQueries({ 
        queryKey: ["/api/routes", editingRoute.id, "schools"] 
      });

      toast({
        title: "Success",
        description: "School moved up successfully",
      });
    } catch (error) {
      console.error("Error moving school up");
      toast({
        title: "Error",
        description: "Failed to move school up",
        variant: "destructive",
      });
    }
  };

  const moveSchoolDown = async (schoolId: string, currentIndex: number) => {
    if (!editingRoute || !routeSchools || currentIndex === routeSchools.length - 1) return;

    try {
      await apiRequest(`/api/routes/${editingRoute.id}/schools/reorder`, 'PUT', {
        schoolId,
        direction: 'down'
      });

      // Invalidate and refetch route schools
      queryClient.invalidateQueries({ 
        queryKey: ["/api/routes", editingRoute.id, "schools"] 
      });

      toast({
        title: "Success",
        description: "School moved down successfully",
      });
    } catch (error) {
      console.error("Error moving school down");
      toast({
        title: "Error",
        description: "Failed to move school down",
        variant: "destructive",
      });
    }
  };

  // Calculate route duration from actual addresses
  const calculateRouteDurationFromStops = async (routeId: string) => {
    const run = ++calcRunRef.current;
    try {
      setIsCalculatingDuration(true);

      // Fetch both route stops and route schools
      const [stopsResponse, schoolsResponse] = await Promise.all([
        fetch(apiUrl(`/api/routes/${routeId}/stops`), { credentials: 'include' }),
        fetch(apiUrl(`/api/routes/${routeId}/schools`), { credentials: 'include' }),
      ]);
      const stops = await stopsResponse.json();
      const routeSchoolsList = await schoolsResponse.json();


      // Use schools as stops if we have more schools than route_stops, or if stops are empty
      let routeData: any[] = [];
      if (Array.isArray(routeSchoolsList) && routeSchoolsList.length >= 2) {
        routeData = routeSchoolsList.map((school: any, i: number) => ({
          name: school.name,
          address: school.address,
          latitude: school.latitude,
          longitude: school.longitude,
          order: school.order ?? i
        }));
      } else if (Array.isArray(stops) && stops.length >= 2) {
        routeData = stops;
      }

      if (routeData.length < 2) {
        // Q465: only while the dialog is still open for this route.
        if (editingRouteIdRef.current === routeId) {
          toast({
            title: "Info",
            description: `Route needs at least 2 stops/schools to calculate duration. Found ${Math.max(stops?.length || 0, routeSchoolsList?.length || 0)}.`,
          });
        }
        return;
      }

      // Calculate duration from addresses. Q440: only fills the dialog's
      // duration; Update Route stores it (closing without saving keeps the old value).
      const duration = await calculateRouteFromStops(routeData);
      // Q440b: the admin closed this route's dialog (or opened another) meanwhile: drop it.
      if (editingRouteIdRef.current !== routeId) return;
      if (!Number.isFinite(duration) || duration <= 0) {
        toast({
          title: "Couldn't calculate",
          description: "The stops need saved locations to calculate a duration.",
        });
        return;
      }
      setEditDuration(duration);

      toast({
        title: "Duration calculated",
        description: `${formatDuration(duration)}. Tap Update Route to keep it.`,
      });

    } catch (error) {
      console.error("Error calculating route duration");
      // Q465: only while the dialog is still open for this route.
      if (editingRouteIdRef.current === routeId) {
        toast({
          title: "Error",
          description: "Failed to calculate route duration",
          variant: "destructive",
        });
      }
    } finally {
      // Q465: an older run that ends late must not stop a newer run's spinner.
      if (calcRunRef.current === run) setIsCalculatingDuration(false);
    }
  };

  // Form for adding buses
  const addBusForm = useForm<z.infer<typeof addBusSchema>>({
    resolver: zodResolver(addBusSchema),
    defaultValues: {
      busNumber: "",
      make: "",
      model: "",
      year: new Date().getFullYear(),
      capacity: 50,
      licensePlate: "",
      status: "idle",
      fuelLevel: "F",
      mileage: 0,
    },
  });

  // Form for editing buses
  const editBusForm = useForm<z.infer<typeof addBusSchema>>({
    resolver: zodResolver(addBusSchema),
    defaultValues: {
      busNumber: "",
      make: "",
      model: "",
      year: new Date().getFullYear(),
      capacity: 50,
      licensePlate: "",
      status: "idle",
      fuelLevel: "F",
      mileage: 0,
    },
  });

  // Form for creating routes
  const routeForm = useForm({
    resolver: zodResolver(routeSchema),
    defaultValues: {
      name: "",
      description: "",
      busNumber: "",
      schoolId: "",
    },
  });

  // Form for editing routes
  const editRouteForm = useForm({
    resolver: zodResolver(routeSchema),
    defaultValues: {
      name: "",
      description: "",
      busNumber: "",
      schoolId: "",
    },
  });

  // Form for adding schools
  const schoolForm = useForm({
    resolver: zodResolver(schoolSchema),
    defaultValues: {
      name: "",
      address: "",
    },
  });

  const studentForm = useForm<z.infer<typeof studentSchema>>({
    resolver: zodResolver(studentSchema),
    defaultValues: {
      firstName: "",
      lastName: "",
      grade: "",
      schoolId: "",
      routeId: "",
      stopId: "",
      isActive: true,
    },
  });

  const editStudentForm = useForm<z.infer<typeof studentSchema>>({
    resolver: zodResolver(studentSchema),
    defaultValues: {
      firstName: "",
      lastName: "",
      grade: "",
      schoolId: "",
      routeId: "",
      stopId: "",
      isActive: true,
    },
  });

  // Form for adding/editing drivers
  const driverForm = useForm<z.infer<typeof driverSchema>>({
    resolver: zodResolver(driverSchema),
    defaultValues: {
      firstName: "",
      lastName: "",
      email: "",
      phone: "",
      address: "",
      licenseNumber: "",
      licenseState: "",
      licenseExpiryDate: "",
      hireDate: "",
      emergencyContactName: "",
      emergencyContactPhone: "",
    },
  });

  const inviteEmployeeForm = useForm<z.infer<typeof inviteEmployeeSchema>>({
    resolver: zodResolver(inviteEmployeeSchema),
    defaultValues: { firstName: "", lastName: "", email: "", role: "driver" },
  });

  // Form for route assignment
  const routeAssignmentForm = useForm<z.infer<typeof routeAssignmentSchema>>({
    resolver: zodResolver(routeAssignmentSchema),
    defaultValues: {
      driverId: "",
      routeId: "",
    },
  });

  // Form for bus assignment
  const busAssignmentForm = useForm<z.infer<typeof busAssignmentSchema>>({
    resolver: zodResolver(busAssignmentSchema),
    defaultValues: {
      driverId: "",
      busId: "",
    },
  });

  // Route creation mutation
  const createRouteMutation = useMutation({
    mutationFn: async (data: z.infer<typeof routeSchema>) => {
      // Transform the data to match the database schema
      const routeData = {
        name: data.name,
        description: data.description || null,
        busNumber: data.busNumber || null,
        schoolId: data.schoolId || null,
        driverId: null, // Will be assigned later
        isActive: true,
        estimatedDuration: calculatedDuration || null,
      };
      // Q368: the typed stops (blank rows skipped). The dialog's submit
      // refuses half-filled rows before this runs.
      const { kept: keptStops } = prepareRouteStops(routeStops);
      // Q362: the schools the stops were filled from, once each.
      const stopSchoolIds = Array.from(new Set(keptStops.map((s) => s.schoolId).filter((id): id is string => !!id)));
      const route = await apiRequest("/api/routes", "POST", routeData);
      // Q368: save each kept stop, one after another so the order holds,
      // BEFORE the school links (linking skips a school that already has a
      // stop on the route, so no duplicates). A failure never undoes the
      // route: it is counted and reported.
      let stopFailures = 0;
      if (route?.id) {
        for (let i = 0; i < keptStops.length; i++) {
          const stop = keptStops[i];
          try {
            await apiRequest(`/api/routes/${route.id}/stops`, "POST", {
              name: stop.name,
              address: stop.address,
              order: i + 1,
              ...(stop.scheduledTime ? { scheduledTime: stop.scheduledTime } : {}),
              ...(stop.schoolId ? { schoolId: stop.schoolId } : {}),
            });
          } catch {
            stopFailures++;
          }
        }
      }
      // Q362: link each of those schools to the new route (skipping any
      // already linked). A failure never undoes the route: it is reported.
      let schoolLinkFailed = false;
      if (route?.id && stopSchoolIds.length > 0) {
        try {
          const linkedRes = await fetch(apiUrl(`/api/routes/${route.id}/schools`), { credentials: 'include' });
          const linked = linkedRes.ok ? await linkedRes.json() : [];
          const linkedIds = new Set(Array.isArray(linked) ? linked.map((s: any) => s.id) : []);
          for (const schoolId of stopSchoolIds) {
            if (linkedIds.has(schoolId)) continue;
            try {
              await apiRequest(`/api/routes/${route.id}/schools/${schoolId}`, "POST", {});
            } catch {
              schoolLinkFailed = true;
            }
          }
        } catch {
          schoolLinkFailed = true;
        }
      }
      return { route, schoolLinkFailed, stopFailures };
    },
    onSuccess: ({ route, schoolLinkFailed, stopFailures }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/routes"] });
      if (route?.id) {
        queryClient.invalidateQueries({ queryKey: ["/api/routes", route.id, "stops"] });
      }
      routeForm.reset();
      setIsRouteDialogOpen(false);
      setRouteStops([{ name: '', address: '', scheduledTime: '' }]);
      const durationMsg = calculatedDuration > 0 ? ` with estimated duration of ${formatDuration(calculatedDuration)}` : "";
      setCalculatedDuration(0);
      // I1: TOAST_LIMIT is 1, so show exactly ONE toast: a later toast
      // would replace the failure message at once.
      if (stopFailures > 0 || schoolLinkFailed) {
        const failed: string[] = [];
        if (stopFailures > 0) failed.push(`${stopFailures} stop${stopFailures === 1 ? "" : "s"}`);
        if (schoolLinkFailed) failed.push("some schools");
        const verb = failed.length === 1 && stopFailures === 1 ? "wasn't" : "weren't";
        toast({
          title: "Route saved",
          description: `Route saved, but ${failed.join(" and ")} ${verb} saved. Open Edit Route to check its stops and schools.`,
          variant: "destructive",
        });
      } else {
        toast({
          title: "Success",
          description: `Route created successfully${durationMsg}`,
        });
      }
    },
    onError: (error) => {
      console.error("Error creating route");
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
        description: friendlyErrorText(error, "Failed to create route"),
        variant: "destructive",
      });
    },
  });

  // Route edit mutation
  const editRouteMutation = useMutation({
    mutationFn: async (data: z.infer<typeof routeSchema> & { id: string }) => {
      const { id, ...updateData } = data;
      // Send only what the edit dialog edits (Q89). No driverId / isActive /
      // schoolId: those would clear the driver, reactivate an inactive route or
      // touch the school. Q440: the duration only when Calculate filled it.
      const sentDuration = editDuration;
      const routeData = {
        name: updateData.name,
        description: updateData.description || null,
        busNumber: !updateData.busNumber || updateData.busNumber === "unassigned" ? null : updateData.busNumber,
        ...(sentDuration !== null ? { estimatedDuration: sentDuration } : {}),
      };
      await apiRequest(`/api/routes/${id}`, "PATCH", routeData);
      return { sentDuration };
    },
    onSuccess: (_saved, variables) => {
      queryClient.invalidateQueries({ queryKey: ["/api/routes"] });
      // Q440b: the dialog updates below only if it is still open for the saved route.
      const sameRoute = editingRouteIdRef.current === variables.id;
      // Q440: a saved duration shows as the route's own; clear it unless it was recalculated since.
      const sent = _saved.sentDuration;
      if (sameRoute && sent !== null) {
        setEditingRoute((r: any) => (r && r.id === variables.id ? { ...r, estimatedDuration: sent } : r));
        setEditDuration((d) => (d === sent ? null : d));
      }
      // Q388: the dialog stays open after a save (stops, schools and Calculate
      // still need editingRoute); the form shows what was just saved. It closes
      // only by its own Close / Cancel.
      if (sameRoute) {
        editRouteForm.reset({
          name: variables.name,
          description: variables.description || "",
          busNumber: variables.busNumber || "",
          schoolId: variables.schoolId || "",
        });
      }
      toast({
        title: "Route saved",
      });
    },
    onError: (error) => {
      console.error("Error updating route");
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
        description: friendlyErrorText(error, "Failed to update route"),
        variant: "destructive",
      });
    },
  });

  // Calculate route duration based on stops
  const calculateDurationFromStops = async (stops: typeof routeStops) => {
    if (stops.length < 2 || stops.some(stop => !stop.address)) {
      setCalculatedDuration(0);
      return;
    }

    setIsCalculatingCreateDuration(true);
    try {
      // Get coordinates for each stop
      const coordinates: Coordinates[] = [];
      for (const stop of stops) {
        if (stop.address) {
          const coords = await geocodeAddress(stop.address);
          if (coords) {
            coordinates.push(coords);
          }
        }
      }

      if (coordinates.length >= 2) {
        const duration = calculateRouteDuration(coordinates);
        setCalculatedDuration(duration);
      }
    } catch (error) {
      console.error("Error calculating duration");
    } finally {
      setIsCalculatingCreateDuration(false);
    }
  };

  // Route stop management functions
  const addRouteStop = () => {
    const newStops = [...routeStops, { name: '', address: '', scheduledTime: '' }];
    setRouteStops(newStops);
  };

  const removeRouteStop = (index: number) => {
    setRouteStops(routeStops.filter((_, i) => i !== index));
  };

  const updateRouteStop = (index: number, field: string, value: string) => {
    const updatedStops = routeStops.map((stop, i) => 
      i === index ? { ...stop, [field]: value } : stop
    );
    setRouteStops(updatedStops);
    
    // Recalculate duration when addresses change
    if (field === 'address') {
      calculateDurationFromStops(updatedStops);
    }
  };

  // Handle route edit
  const handleEditRoute = (route: any) => {
    setEditingRoute(route);
    setEditDuration(null);
    editingRouteIdRef.current = route.id;
    editRouteForm.reset({
      name: route.name,
      description: route.description || "",
      busNumber: route.busNumber || "",
      schoolId: route.schoolId || "",
    });
    setIsEditRouteDialogOpen(true);
  };

  // Handle maintenance toggle
  const handleMaintenanceToggle = (busId: string, newStatus: z.infer<typeof addBusSchema>['status']) => {
    const bus = Array.isArray(buses) ? buses.find((b: any) => b.id === busId) : null;
    if (bus) {
      editBusMutation.mutate({
        id: busId,
        busNumber: bus.busNumber,
        make: bus.make,
        model: bus.model,
        year: bus.year,
        capacity: bus.capacity,
        licensePlate: bus.licensePlate,
        status: newStatus,
        fuelLevel: bus.fuelLevel,
        mileage: bus.mileage,
      });
    }
  };

  // Q172: throwIfResNotOk makes server errors like `409: {"message":"..."}`.
  // Show the server's own message; anything that doesn't parse keeps `fallback`.
  const studentErrorText = (error: any, fallback: string): string => {
    // Q205: a request that hit the time limit says so (no status prefix).
    if (error?.message === API_TIMEOUT_MESSAGE) return API_TIMEOUT_MESSAGE;
    const match = /^\d{3}: ([\s\S]*)$/.exec(String(error?.message ?? ""));
    if (match) {
      try {
        const body = JSON.parse(match[1]);
        if (typeof body?.message === "string" && body.message) return body.message;
      } catch {
        // not JSON: keep the existing text
      }
    }
    return fallback;
  };

  // Student creation mutation
  const createStudentMutation = useMutation({
    mutationFn: async (data: z.infer<typeof studentSchema>) => {
      // Check for duplicate name
      if (Array.isArray(students)) {
        const duplicate = students.find((student: any) => 
          student.firstName.toLowerCase() === data.firstName.toLowerCase() && 
          student.lastName.toLowerCase() === data.lastName.toLowerCase()
        );
        if (duplicate) {
          throw new Error(`A student named ${data.firstName} ${data.lastName} already exists in the system.`);
        }
      }
      
      // Validate school-route association
      // Q168: "none" (picked "No ... assigned") and "" (never touched) both mean no value.
      const schoolId = data.schoolId === "none" || data.schoolId === "" ? null : data.schoolId;
      const routeId = data.routeId === "none" || data.routeId === "" ? null : data.routeId;

      if (schoolId && routeId) {
        const response = await fetch(apiUrl(`/api/routes/${routeId}/schools`), { credentials: 'include' });
        if (response.ok) {
          const routeSchools = await response.json();
          const schoolOnRoute = Array.isArray(routeSchools) && routeSchools.some((s: any) => s.id === schoolId);
          if (!schoolOnRoute) {
            const schoolName = Array.isArray(schools) ? schools.find((s: any) => s.id === schoolId)?.name : 'Selected school';
            const routeName = routeById.get(routeId)?.name ?? 'the selected route';
            throw new Error(`${schoolName} is not associated with ${routeName}. Please add the school to the route first, or select a different school/route combination.`);
          }
        }
      }

      // Q360: "none" / "" (or no route) means no stop.
      const stopId = !routeId || data.stopId === "none" || !data.stopId ? null : data.stopId;

      // Q168: send null (not undefined) so JSON keeps the key and the field is stored empty
      const processedData = {
        ...data,
        schoolId: schoolId,
        routeId: routeId,
        stopId: stopId,
      };
      return await apiRequest("/api/students", "POST", processedData);
    },
    onSuccess: (newStudent) => {
      queryClient.invalidateQueries({ queryKey: ["/api/students"] });
      studentForm.reset({
        firstName: "",
        lastName: "",
        grade: "",
        schoolId: "",
        routeId: "",
        stopId: "",
        isActive: true,
      });
      setIsStudentDialogOpen(false);
      
      // Show success popup
      setStudentSuccessMessage(`${newStudent.firstName} ${newStudent.lastName} has been added successfully to the student roster.`);
      setShowStudentSuccessDialog(true);
      
      // Auto-hide after 5 seconds
      setTimeout(() => {
        setShowStudentSuccessDialog(false);
      }, 5000);
    },
    onError: (error) => {
      console.error("Error creating student");
      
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
      // M2: the save may have landed before the failure; refetch the list.
      queryClient.invalidateQueries({ queryKey: ["/api/students"] });
      // Check if it's a duplicate error
      if (error?.message?.includes("already exists in the system")) {
        toast({
          title: "Duplicate Entry",
          description: error.message,
          variant: "destructive",
        });
      } else {
        toast({
          title: "Error",
          description: studentErrorText(error, error?.message || "Failed to create student. Please check all required fields."),
          variant: "destructive",
        });
      }
    },
  });

  // Student edit mutation
  const editStudentMutation = useMutation({
    mutationFn: async (data: z.infer<typeof studentSchema> & { id: string }) => {
      const { id, ...updateData } = data;
      
      // Check for duplicate name (excluding current student)
      if (Array.isArray(students)) {
        const duplicate = students.find((student: any) => 
          student.id !== id &&
          student.firstName.toLowerCase() === updateData.firstName.toLowerCase() && 
          student.lastName.toLowerCase() === updateData.lastName.toLowerCase()
        );
        if (duplicate) {
          throw new Error(`A student named ${updateData.firstName} ${updateData.lastName} already exists in the system.`);
        }
      }
      
      // Validate school-route association
      // Q168: "none" and "" both clear the field (null), so "No route assigned" really unassigns.
      const schoolId = updateData.schoolId === "none" || updateData.schoolId === "" ? null : updateData.schoolId;
      const routeId = updateData.routeId === "none" || updateData.routeId === "" ? null : updateData.routeId;

      if (schoolId && routeId) {
        const response = await fetch(apiUrl(`/api/routes/${routeId}/schools`), { credentials: 'include' });
        if (response.ok) {
          const routeSchools = await response.json();
          const schoolOnRoute = Array.isArray(routeSchools) && routeSchools.some((s: any) => s.id === schoolId);
          if (!schoolOnRoute) {
            const schoolName = Array.isArray(schools) ? schools.find((s: any) => s.id === schoolId)?.name : 'Selected school';
            const routeName = routeById.get(routeId)?.name ?? 'the selected route';
            throw new Error(`${schoolName} is not associated with ${routeName}. Please add the school to the route first, or select a different school/route combination.`);
          }
        }
      }

      // Q360: "none" / "" (or no route) means no stop.
      const stopId = !routeId || updateData.stopId === "none" || !updateData.stopId ? null : updateData.stopId;

      // Q168: send null (not undefined) so JSON keeps the key and the PUT clears the field
      const processedData = {
        ...updateData,
        schoolId: schoolId,
        routeId: routeId,
        stopId: stopId,
      };
      return await apiRequest(`/api/students/${id}`, "PUT", processedData);
    },
    onSuccess: (updatedStudent) => {
      queryClient.invalidateQueries({ queryKey: ["/api/students"] });
      editStudentForm.reset();
      setIsEditStudentDialogOpen(false);
      setEditingStudent(null);
      
      // Show success popup for edit
      setStudentSuccessMessage(`${updatedStudent.firstName} ${updatedStudent.lastName} has been updated successfully.`);
      setShowStudentSuccessDialog(true);
      
      // Auto-hide after 5 seconds
      setTimeout(() => {
        setShowStudentSuccessDialog(false);
      }, 5000);
    },
    onError: (error) => {
      console.error("Error updating student");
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
      // M2: the save may have landed before the failure; refetch the list.
      queryClient.invalidateQueries({ queryKey: ["/api/students"] });
      // Check if it's a duplicate error
      if (error?.message?.includes("already exists in the system")) {
        toast({
          title: "Duplicate Entry",
          description: error.message,
          variant: "destructive",
        });
      } else {
        toast({
          title: "Error",
          description: studentErrorText(error, error?.message || "Failed to update student. Please check all required fields."),
          variant: "destructive",
        });
      }
    },
  });

  // Student delete mutation
  const deleteStudentMutation = useMutation({
    mutationFn: async (studentId: string) => {
      return await apiRequest(`/api/students/${studentId}`, "DELETE");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/students"] });
      // Q188: the Delete dialog closes only once the DELETE succeeds
      setStudentToDelete(null);
      
      // Show success popup for delete
      setStudentSuccessMessage("Student has been removed from the roster successfully.");
      setShowStudentSuccessDialog(true);
      
      // Auto-hide after 5 seconds
      setTimeout(() => {
        setShowStudentSuccessDialog(false);
      }, 5000);
    },
    onError: (error) => {
      console.error("Error deleting student");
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
      // M2: the save may have landed before the failure; refetch the list.
      queryClient.invalidateQueries({ queryKey: ["/api/students"] });
      toast({
        title: "Error",
        description: studentErrorText(error, "Failed to delete student"),
        variant: "destructive",
      });
    },
  });

  // Q180: "Mark inactive instead" from the Delete dialog; sends only isActive
  const markStudentInactiveMutation = useMutation({
    mutationFn: async (student: any) => {
      return await apiRequest(`/api/students/${student.id}`, "PUT", { isActive: false });
    },
    onSuccess: (_data, student) => {
      queryClient.invalidateQueries({ queryKey: ["/api/students"] });
      setStudentToDelete(null);
      toast({
        title: "Marked inactive",
        description: `${student.firstName} ${student.lastName} is now inactive`,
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
      // M2: the save may have landed before the failure; refetch the list.
      queryClient.invalidateQueries({ queryKey: ["/api/students"] });
      toast({
        title: "Error",
        description: studentErrorText(error, "Failed to mark the student inactive."),
        variant: "destructive",
      });
    },
  });

  // Handle edit student
  const handleEditStudent = (student: any) => {
    setEditingStudent(student);
    editStudentForm.reset({
      firstName: student.firstName,
      lastName: student.lastName,
      grade: student.grade || "",
      schoolId: student.schoolId || "",
      routeId: student.routeId || "",
      stopId: student.stopId || "",
      // Q180: NULL counts as active (the column is nullable), so the form never fails silently
      isActive: student.isActive !== false,
    });
    setIsEditStudentDialogOpen(true);
  };

  // Q180: open the Delete dialog, which offers "Mark inactive instead"
  const handleDeleteStudent = (student: any) => {
    setStudentToDelete(student);
  };

  // Handle delete driver
  const handleDeleteDriver = (driverId: string) => {
    toast({
      title: "Info",
      description: "Delete driver functionality coming soon",
    });
  };

  // Driver mutations
  const createDriverMutation = useMutation({
    mutationFn: async (data: z.infer<typeof driverSchema>) => {
      return await apiRequest("/api/drivers", "POST", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/drivers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/drivers/active"] });
      queryClient.invalidateQueries({ queryKey: ["/api/drivers/archived"] });
      driverForm.reset();
      setIsDriverDialogOpen(false);
      toast({
        title: "Success",
        description: "Driver added successfully",
      });
    },
    onError: (error: any) => {
      console.error("Create driver error");
      toast({
        title: "Error",
        description: friendlyErrorText(error, "Failed to add driver"),
        variant: "destructive",
      });
    },
  });

  const editDriverMutation = useMutation({
    mutationFn: async (data: z.infer<typeof driverSchema>) => {
      if (!editingDriver) return;
      return await apiRequest(`/api/drivers/${editingDriver.id}`, "PATCH", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/drivers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/drivers/active"] });
      queryClient.invalidateQueries({ queryKey: ["/api/drivers/archived"] });
      setEditingDriver(null);
      setIsDriverDialogOpen(false);
      driverForm.reset();
      toast({
        title: "Success",
        description: "Driver updated successfully",
      });
    },
    onError: (error: any) => {
      console.error("Edit driver error");
      toast({
        title: "Error",
        description: friendlyErrorText(error, "Failed to update driver"),
        variant: "destructive",
      });
    },
  });

  const inviteEmployeeMutation = useMutation({
    mutationFn: async (data: z.infer<typeof inviteEmployeeSchema>) => {
      return await apiRequest("/api/employees/invite", "POST", data);
    },
    onSuccess: (data: { setupLink?: unknown } | null | undefined) => {
      queryClient.invalidateQueries({ queryKey: ["/api/drivers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/drivers/active"] });
      inviteEmployeeForm.reset();
      // Q296: on staging the reply carries the setup link; keep the dialog
      // open and show it to copy. Otherwise as before.
      if (typeof data?.setupLink === "string" && data.setupLink) {
        setInviteSetupLink(data.setupLink);
        return;
      }
      setIsInviteEmployeeDialogOpen(false);
      toast({
        title: "Invitation Sent",
        description: "The employee has been added and an invitation email has been sent.",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: friendlyErrorText(error, "Failed to send invitation"),
        variant: "destructive",
      });
    },
  });

  const deactivateDriverMutation = useMutation({
    mutationFn: async (driverId: string) => {
      return await apiRequest(`/api/drivers/${driverId}/deactivate`, "POST");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/drivers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/drivers/active"] });
      queryClient.invalidateQueries({ queryKey: ["/api/drivers/archived"] });
      queryClient.invalidateQueries({ queryKey: ["/api/buses"] });
      setIsDeactivateDriverDialogOpen(false);
      setDriverToDeactivate(null);
      toast({
        title: "Driver Archived",
        description: "Driver has been deactivated and moved to archive. Their bus and route assignments have been cleared.",
      });
    },
    onError: (error: any) => {
      console.error("Deactivate driver error");
      toast({
        title: "Error",
        description: friendlyErrorText(error, "Failed to deactivate driver"),
        variant: "destructive",
      });
    },
  });

  const reactivateDriverMutation = useMutation({
    mutationFn: async (driverId: string) => {
      return await apiRequest(`/api/drivers/${driverId}/reactivate`, "POST");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/drivers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/drivers/active"] });
      queryClient.invalidateQueries({ queryKey: ["/api/drivers/archived"] });
      toast({
        title: "Driver Reactivated",
        description: "Driver has been restored to active status.",
      });
    },
    onError: (error: any) => {
      console.error("Reactivate driver error");
      toast({
        title: "Error",
        description: friendlyErrorText(error, "Failed to reactivate driver"),
        variant: "destructive",
      });
    },
  });

  const sendDriverInvitationMutation = useMutation({
    mutationFn: async (driverId: string) => {
      return await apiRequest(`/api/drivers/${driverId}/send-invitation`, "POST");
    },
    onSuccess: () => {
      toast({
        title: "Invitation Sent",
        description: "Password setup email has been sent to the driver.",
      });
    },
    onError: (error: any) => {
      console.error("Send invitation error");
      toast({
        title: "Error",
        description: friendlyErrorText(error, "Failed to send invitation"),
        variant: "destructive",
      });
    },
  });

  // School creation mutation
  const createSchoolMutation = useMutation({
    mutationFn: async (data: z.infer<typeof schoolSchema>) => {
      return await apiRequest("/api/schools", "POST", data);
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/schools"] });
      schoolForm.reset();
      setIsAddSchoolDialogOpen(false);
      
      // If we're adding school from route context, add it to the current route
      if (addSchoolToCurrentRoute && editingRoute) {
        addSchoolToRouteMutation.mutate({
          routeId: editingRoute.id,
          schoolId: data.id
        });
        setAddSchoolToCurrentRoute(false);
        toast({
          title: "Success",
          description: "School created and added to route successfully.",
        });
      } else {
        // Q247: stay on the current tab.
        toast({
          title: "Success",
          description: "School added successfully.",
        });
      }
    },
    onError: (error) => {
      console.error("Error creating school");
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
        description: friendlyErrorText(error, "Failed to create school"),
        variant: "destructive",
      });
    },
  });

  // Edit school mutation
  const editSchoolMutation = useMutation({
    mutationFn: async (data: { id: string; name: string; address: string }) => {
      const { id, ...updateData } = data;
      return await apiRequest(`/api/schools/${id}`, "PATCH", updateData);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/schools"] });
      setIsEditSchoolDialogOpen(false);
      setEditingSchool(null);
      toast({ title: "Success", description: "School updated successfully." });
    },
    onError: (error: any) => {
      toast({ title: "Error", description: friendlyErrorText(error, "Failed to update school"), variant: "destructive" });
    },
  });

  // Delete school mutation
  const deleteSchoolMutation = useMutation({
    mutationFn: async (id: string) => {
      return await apiRequest(`/api/schools/${id}`, "DELETE");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/schools"] });
      queryClient.invalidateQueries({ queryKey: ["/api/students"] });
      queryClient.invalidateQueries({ queryKey: ["/api/routes"] });
      setIsDeleteSchoolDialogOpen(false);
      setSchoolToDelete(null);
      toast({ title: "Success", description: "School deleted successfully." });
    },
    onError: (error: any) => {
      toast({ title: "Error", description: friendlyErrorText(error, "Failed to delete school"), variant: "destructive" });
    },
  });

  // Update company homebase mutation
  const updateHomebaseMutation = useMutation({
    mutationFn: async (homebaseAddress: string) => {
      return await apiRequest("/api/my-company", "PATCH", { homebaseAddress });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-company"] });
      toast({ title: "Success", description: "Homebase address updated." });
    },
    onError: (error: any) => {
      toast({ title: "Error", description: friendlyErrorText(error, "Failed to update homebase"), variant: "destructive" });
    },
  });

  // Q366: the school's time zone. Sends { timezone } only (never the
  // homebase); the server checks it is a real IANA name and answers 400.
  const updateTimezoneMutation = useMutation({
    mutationFn: async (timezone: string) => {
      return await apiRequest("/api/my-company", "PATCH", { timezone });
    },
    onSuccess: () => {
      markTimezoneChecked((myCompany as any)?.id);
      queryClient.invalidateQueries({ queryKey: ["/api/my-company"] });
      toast({ title: "Success", description: "Time zone updated." });
    },
    onError: (error: any) => {
      toast({ title: "Error", description: friendlyErrorText(error, "Failed to update time zone"), variant: "destructive" });
    },
  });

  // Change user role mutation
  const changeRoleMutation = useMutation({
    mutationFn: async ({ userId, role }: { userId: string; role: string }) => {
      return await apiRequest(`/api/users/${userId}/role`, "PATCH", { role });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/company-users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/drivers"] });
      toast({ title: "Success", description: "User role updated successfully." });
    },
    onError: (error: unknown) => {
      // Q330: shows the server's message (e.g. the last-admin 409).
      toast({ title: "Error", description: friendlyErrorText(error, "Failed to update role"), variant: "destructive" });
    },
  });

  // Edit bus mutation
  const editBusMutation = useMutation({
    mutationFn: async (data: z.infer<typeof addBusSchema> & { id: string }) => {
      const { id, ...updateData } = data;
      return await apiRequest(`/api/buses/${id}`, "PATCH", updateData);
    },
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["/api/buses"] });
      editBusForm.reset();
      setEditDialogOpen(false);
      setEditingBus(null);
      
      // Special success message for maintenance status
      if (variables.status === 'maintenance') {
        toast({
          title: "Bus Placed Under Maintenance",
          description: `Bus #${variables.busNumber} has been moved to maintenance mode and is no longer available for routes.`,
        });
      } else {
        toast({
          title: "Success",
          description: "Bus updated successfully",
        });
      }
    },
    onError: (error) => {
      console.error("Error updating bus");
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
        description: friendlyErrorText(error, "Failed to update bus"),
        variant: "destructive",
      });
    },
  });

  // Q170: a 400 or 409 from the route endpoints carries the server's message
  // ("409: {\"message\":...}"); anything else is a generic error.
  const routeActionError = (error: any) => {
    if (isUnauthorizedError(error)) {
      toast({ title: "Unauthorized", description: "You are logged out. Logging in again...", variant: "destructive" });
      setTimeout(() => { window.location.href = "/auth"; }, 500);
      return;
    }
    const match = /^(\d{3}): ([\s\S]*)$/.exec(String(error?.message ?? ""));
    let description = "Couldn't update the route";
    if (match && (match[1] === "400" || match[1] === "409")) {
      try {
        const body = JSON.parse(match[2]);
        if (typeof body?.message === "string") description = body.message;
      } catch {
        // not JSON: keep the generic text
      }
    }
    toast({ title: "Error", description, variant: "destructive" });
  };
  const invalidateRouteLists = () => queryClient.invalidateQueries({ queryKey: ["/api/routes"] });

  const archiveRouteMutation = useMutation({
    mutationFn: async (routeId: string) => apiRequest(`/api/routes/${routeId}/archive`, "POST"),
    onSuccess: () => {
      invalidateRouteLists();
      setArchivingRoute(null);
      toast({ title: "Success", description: "Route archived" });
    },
    onError: (error) => {
      setArchivingRoute(null);
      routeActionError(error);
    },
  });

  const restoreRouteMutation = useMutation({
    mutationFn: async (routeId: string) => apiRequest(`/api/routes/${routeId}/restore`, "POST"),
    onSuccess: () => {
      invalidateRouteLists();
      toast({ title: "Success", description: "Route restored" });
    },
    onError: routeActionError,
  });

  const deleteRouteMutation = useMutation({
    mutationFn: async ({ routeId, confirmName }: { routeId: string; confirmName: string }) =>
      apiRequest(`/api/routes/${routeId}`, "DELETE", { confirmName }),
    onSuccess: () => {
      invalidateRouteLists();
      setDeletingRoute(null);
      setDeleteRouteConfirm("");
      toast({ title: "Success", description: "Route deleted" });
    },
    onError: (error) => {
      setDeletingRoute(null);
      setDeleteRouteConfirm("");
      routeActionError(error);
    },
  });

  // Delete bus mutation
  const deleteBusMutation = useMutation({
    mutationFn: async (busId: string) => {
      return await apiRequest(`/api/buses/${busId}`, "DELETE");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/buses"] });
      setIsDeleteBusDialogOpen(false);
      setDeletingBus(null);
      toast({
        title: "Success",
        description: "Bus deleted successfully",
      });
    },
    onError: (error) => {
      console.error("Error deleting bus");
      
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
        description: friendlyErrorText(error, "Bus is associated with active route and cannot be deleted"),
        variant: "destructive",
      });
    },
  });

  // Add school to route mutation
  const addSchoolToRouteMutation = useMutation({
    mutationFn: async ({ routeId, schoolId }: { routeId: string; schoolId: string }) => {
      return await apiRequest(`/api/routes/${routeId}/schools/${schoolId}`, "POST", {});
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/routes", editingRoute?.id, "schools"] });
      queryClient.invalidateQueries({ queryKey: ["/api/routes", editingRoute?.id, "stops"] });
      setSelectedSchoolForRoute("");
      toast({
        title: "Success",
        description: "School added to route successfully",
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
        description: friendlyErrorText(error, "Failed to add school to route"),
        variant: "destructive",
      });
    },
  });


  // Route assignment mutation
  const assignRouteToDriverMutation = useMutation({
    mutationFn: async (data: z.infer<typeof routeAssignmentSchema>) => {
      return await apiRequest(`/api/routes/${data.routeId}`, "PATCH", {
        driverId: data.routeId ? data.driverId : null
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/routes"] });
      queryClient.invalidateQueries({ queryKey: ["/api/drivers"] });
      routeAssignmentForm.reset();
      setIsRouteAssignmentDialogOpen(false);
      setSelectedDriver(null);
      toast({
        title: "Success",
        description: "Route assigned to driver successfully",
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
        description: friendlyErrorText(error, "Failed to assign route to driver"),
        variant: "destructive",
      });
    },
  });

  // Bus assignment mutation
  const assignBusToDriverMutation = useMutation({
    mutationFn: async (data: z.infer<typeof busAssignmentSchema>) => {
      return await apiRequest(`/api/buses/${data.busId}`, "PATCH", {
        driverId: data.busId ? data.driverId : null
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/buses"] });
      queryClient.invalidateQueries({ queryKey: ["/api/drivers"] });
      busAssignmentForm.reset();
      setIsBusAssignmentDialogOpen(false);
      setSelectedDriver(null);
      toast({
        title: "Success",
        description: "Bus assigned to driver successfully",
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
      // Check for duplicate assignment error
      if (error?.message?.includes("already assigned to Bus")) {
        toast({
          title: "Duplicate Assignment",
          description: friendlyErrorText(error),
          variant: "destructive",
        });
      } else {
        toast({
          title: "Error",
          description: friendlyErrorText(error, "Failed to assign bus to driver"),
          variant: "destructive",
        });
      }
    },
  });

  // Function to open edit dialog
  const handleEditBus = (bus: any) => {
    setEditingBus(bus);
    editBusForm.reset({
      busNumber: bus.busNumber || "",
      make: bus.make || "",
      model: bus.model || "",
      year: bus.year || new Date().getFullYear(),
      capacity: bus.capacity || 50,
      licensePlate: bus.licensePlate || "",
      status: bus.status || "idle",
      fuelLevel: bus.fuelLevel || "F",
      mileage: bus.mileage || 0,
    });
    setEditDialogOpen(true);
  };

  const handleDeleteBus = (bus: any) => {
    setDeletingBus(bus);
    setIsDeleteBusDialogOpen(true);
  };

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

  const { data: buses, refetch: refetchBuses, isLoading: busesLoading, isFetching: busesFetching, dataUpdatedAt } = useQuery<any[]>({
    queryKey: ["/api/buses"],
    enabled: !!user,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnMount: true,
    refetchInterval: 15000,
  });

  const { data: students } = useQuery({
    queryKey: ["/api/students"],
    enabled: !!user,
    retry: false,
  });

  const { data: routes } = useQuery({
    queryKey: ["/api/routes"],
    enabled: !!user,
    retry: false,
  });

  // Q170: archived routes. Q172: loaded whenever the admin is, so the student
  // and attendance tables can still name a route after it is archived. The
  // Routes tab switch only picks which list the route table shows.
  const { data: archivedRoutes, isFetched: archivedRoutesFetched } = useQuery({
    queryKey: ["/api/routes", { archived: true }],
    queryFn: () => apiRequest("/api/routes?archived=1", "GET"),
    enabled: !!user,
    retry: false,
  });
  // Q172b: the Route cells wait for both lists. isFetched (TanStack v5) is true after
  // the first fetch settles, success or error, so a failed archived list falls back to
  // "Unknown Route" instead of "Loading..." forever.
  const routeListsLoaded = Array.isArray(routes) && archivedRoutesFetched;
  const routeTableRows: any[] | undefined = (showArchivedRoutes ? archivedRoutes : routes) as any[] | undefined;

  // Q172: one id -> route lookup over the active and archived lists (no per-row fetch).
  const routeById = useMemo(() => {
    const map = new Map<string, any>();
    for (const list of [routes, archivedRoutes]) {
      if (Array.isArray(list)) for (const r of list) map.set(r.id, r);
    }
    return map;
  }, [routes, archivedRoutes]);
  // "(archived)" comes from the row's own flag, not from which list it came from.
  const routeDisplayName = (routeId: string): string => {
    const route = routeById.get(routeId);
    if (!route) return "Unknown Route";
    return route.isActive === false ? `${route.name} (archived)` : route.name;
  };

  // Helper function to get school count for a route (each school = 1 stop)
  const getRouteStopCount = async (routeId: string) => {
    try {
      const response = await fetch(apiUrl(`/api/routes/${routeId}/schools`), {
        credentials: 'include',
      });
      if (response.ok) {
        const schools = await response.json();
        return Array.isArray(schools) ? schools.length : 0;
      }
    } catch (error) {
      console.error("Error fetching route schools");
    }
    return 0;
  };

  const { data: schools } = useQuery({
    queryKey: ["/api/schools"],
    enabled: !!user,
    retry: false,
  });

  const { data: companyUsers } = useQuery({
    queryKey: ["/api/company-users"],
    // Q482: a Driver + Admin reads the list too (the server allows it).
    enabled: !!user && (user?.role === 'admin' || user?.role === 'master_admin' || user?.role === 'driver_admin'),
    retry: false,
  });

  const { data: myCompany } = useQuery({
    queryKey: ["/api/my-company"],
    enabled: !!user && (isOfficeRole(user?.role) || user?.role === 'master_admin'),
    retry: false,
  });

  // Q149: the "Test: Simulate Bus Location" card shows only where the server
  // switches the simulator on (staging). A deploy flag: no polling.
  const { data: gpsSim } = useQuery<{ enabled: boolean }>({
    queryKey: ['/api/gps-simulator'],
    enabled: !!user,
    retry: false,
  });

  const { data: drivers } = useQuery({
    queryKey: ["/api/drivers"],
    enabled: !!user,
    retry: false,
  });

  const { data: activeDrivers } = useQuery({
    queryKey: ["/api/drivers/active"],
    enabled: !!user,
    retry: false,
  });

  const { data: archivedDrivers } = useQuery({
    queryKey: ["/api/drivers/archived"],
    enabled: !!user,
    retry: false,
  });

  const { data: onDutyDrivers } = useQuery({
    queryKey: ["/api/on-duty-drivers"],
    enabled: !!user,
    retry: false,
    refetchInterval: 30000,
  });

  const { data: unreadNotificationCount } = useQuery<{ count: number }>({
    queryKey: ["/api/system-notifications/unread-count"],
    enabled: !!user,
    retry: false,
    refetchInterval: 30000,
  });

  // Query for student attendance data
  const { data: attendanceData, refetch: refetchAttendanceData } = useQuery({
    queryKey: ["/api/student-attendance"],
    enabled: !!user,
    retry: false,
    refetchInterval: 15000,
  });
  // Q397b: the summary cards count each run apart (a child can be marked AM and PM).
  const attendanceCounts = runCounts(Array.isArray(attendanceData) ? attendanceData : []);

  // Fetch schools for the currently editing route
  const { data: routeSchools } = useQuery<any[]>({
    queryKey: ["/api/routes", editingRoute?.id, "schools"],
    enabled: !!editingRoute?.id,
    retry: false,
  });
  // Q389 (T1): students on the open route whose school isn't on it. A warning only: saving is unchanged.
  // Q404: wait for the schools list, so the names never flash as "Unknown school".
  const editRouteOffSchools = editingRoute?.id && Array.isArray(schools)
    ? offRouteSchools(
        studentsOffRoute(students as CheckStudent[] | undefined, editingRoute.id, routeSchoolIdsOf(routeSchools)),
        schools,
      )
    : [];
  const editRouteOffCount = editRouteOffSchools.reduce((n, s) => n + s.count, 0);

  // Fetch stops for the currently editing route
  const { data: routeStopsData } = useQuery({
    queryKey: ["/api/routes", editingRoute?.id, "stops"],
    enabled: !!editingRoute?.id,
    retry: false,
  });

  // Q360: the Stop picker in the Add / Edit Student dialogs lists the stops
  // of the route chosen in that dialog (one query for that route only).
  const addStudentRouteId = studentForm.watch("routeId");
  const editStudentRouteId = editStudentForm.watch("routeId");
  const addStudentRouteChosen = !!addStudentRouteId && addStudentRouteId !== "none";
  const editStudentRouteChosen = !!editStudentRouteId && editStudentRouteId !== "none";
  const { data: addStudentRouteStops } = useQuery<any[]>({
    queryKey: ["/api/routes", addStudentRouteId, "stops"],
    enabled: isStudentDialogOpen && addStudentRouteChosen,
    retry: false,
  });
  const { data: editStudentRouteStops } = useQuery<any[]>({
    queryKey: ["/api/routes", editStudentRouteId, "stops"],
    enabled: isEditStudentDialogOpen && editStudentRouteChosen,
    retry: false,
  });

  // Add bus mutation with comprehensive error handling
  const addBusMutation = useMutation({
    mutationFn: async (data: z.infer<typeof addBusSchema>) => {
      try {
        const result = await apiRequest("/api/buses", "POST", data);
        return result;
      } catch (error) {
        console.error("Frontend: API request failed");
        throw error;
      }
    },
    onSuccess: (newBus) => {
      // Immediately update the local cache with the new bus
      queryClient.setQueryData(["/api/buses"], (oldData: any) => {
        const newData = oldData ? [...oldData, newBus] : [newBus];
        return newData;
      });
      
      // Complete cache reset and immediate refetch
      queryClient.removeQueries({ queryKey: ["/api/buses"] });
      queryClient.invalidateQueries({ queryKey: ["/api/buses"] });
      
      // Immediate refetch with promise chain for reliability
      refetchBuses().then(() => {
        setTimeout(() => {
          refetchBuses();
        }, 50);
      });
      
      // Reset form and close dialog
      addBusForm.reset();
      setIsDialogOpen(false);
      
      // Show success popup dialog
      setSuccessMessage(`Bus #${newBus.busNumber} (${newBus.make} ${newBus.model}) has been successfully added to your fleet!`);
      setShowSuccessDialog(true);
    },
    onError: (error: any) => {
      console.error("Frontend: Error adding bus");
      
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
      
      let errorMessage = "Failed to add bus to fleet";
      if (error?.message?.includes("already exists")) {
        errorMessage = "Bus number already exists in the fleet";
      } else if (error?.message) {
        errorMessage = friendlyErrorText(error, "Failed to add bus to fleet");
      }
      
      toast({
        title: "Error",
        description: errorMessage,
        variant: "destructive",
      });
    },
  });

  // Calculate assignedBuses for driver operations (must be before conditional returns for hooks rules)
  const assignedBuses = useMemo(() => {
    if (!Array.isArray(buses)) return [];
    return buses;
  }, [buses]);
  const activeBuses = Array.isArray(buses) ? buses.filter((bus: any) => bus.status === 'on_route') : [];
  const idleBuses = Array.isArray(buses) ? buses.filter((bus: any) => bus.status === 'idle') : [];
  const maintenanceBuses = Array.isArray(buses) ? buses.filter((bus: any) => bus.status === 'maintenance') : [];
  const availableBuses = idleBuses.length;

  // Hooks must run on every render, so they stay above the loading return (Q32).
  const isImpersonating = !!(user as any)?._masterAdminImpersonating;
  // Q393r2: the Reports tab's inner switch.
  const [reportsView, setReportsView] = useState<"trips" | "journeys">("trips");

  // Q286: a cancelled school's admin gets a way back to the plans page. Same
  // key as App.tsx and the plans page (shared cache), no polling; never
  // fetched for a master admin.
  const isSchoolAdmin = user?.role === 'admin' || user?.role === 'driver_admin';
  const { data: billingStatus } = useQuery<PendingStatus>({
    queryKey: ['/api/business/status'],
    enabled: isSchoolAdmin,
  });
  const rebuyNotice = showRebuyNotice(user?.role, billingStatus);

  // Q365: the Getting Started checklist. Hidden for an unscoped master admin
  // (no school), like the Parents tab. While a required step (1-8) is not
  // done, the dashboard opens on it; decided once, after the data settles.
  const showGettingStarted = !!user && !(user?.role === "master_admin" && !isImpersonating);
  // Q368 (M1): the checklist's extra queries run for the first decision,
  // then only while its tab is open. (M2): once the admin picks a tab
  // themselves, the decision never moves them to Getting Started.
  const [gettingStartedDecided, setGettingStartedDecided] = useState(false);
  const adminPickedTab = useRef(false);
  const handleTabChange = (value: string) => {
    adminPickedTab.current = true;
    setActiveTab(value);
  };
  const gettingStarted = useGettingStartedData({
    enabled: showGettingStarted,
    tabOpen: activeTab === "getting-started",
    decided: gettingStartedDecided,
    myCompany,
    schools,
    buses,
    routes,
    activeDrivers,
    students,
  });
  const gettingStartedTabDecided = useRef(false);
  useEffect(() => {
    if (gettingStartedTabDecided.current || !showGettingStarted) return;
    if (!adminPickedTab.current && !gettingStarted.loaded) return;
    gettingStartedTabDecided.current = true;
    setGettingStartedDecided(true);
    if (adminPickedTab.current) return;
    if (!requiredStepsDone(gettingStarted.data)) setActiveTab("getting-started");
  }, [showGettingStarted, gettingStarted.loaded, gettingStarted.data, activeTab]);

  const stopImpersonatingMutation = useMutation({
    mutationFn: () => apiRequest('/api/master-admin/stop-impersonating', 'POST'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/auth/user'] });
      window.location.href = '/';
    },
  });

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-lg">Loading...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background safe-area-page-below-nav">
      {/* Q393r2: the dashboard chrome never prints (print:hidden). Q490: this
          wrapper is what sticks (sticky top-0 z-50): the bar inside can only
          stick within its parent, which is just as tall as the bar. */}
      <div className="sticky top-0 z-50 print:hidden">
        <Navigation />
      </div>
      {isImpersonating && (
        <div className="bg-orange-500 text-white px-4 py-2 flex items-center justify-between print:hidden">
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4" />
            <span className="text-sm font-medium">
              Master Admin View — You are managing this company as an admin
            </span>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="text-orange-700 border-orange-200 bg-white hover:bg-orange-50 h-7 text-xs"
            onClick={() => stopImpersonatingMutation.mutate()}
            disabled={stopImpersonatingMutation.isPending}
          >
            <ArrowLeft className="w-3 h-3 mr-1" />
            {stopImpersonatingMutation.isPending ? "Exiting..." : "Exit to Master Admin"}
          </Button>
        </div>
      )}
      
      {/* Header */}
      <div className="bg-primary text-white py-6 print:hidden">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="text-2xl font-bold">Administrator Dashboard</h1>
              <p className="text-blue-100">Comprehensive fleet and operations management</p>
            </div>
            <div className="flex flex-wrap items-center gap-4">
              {/* Q294: a Driver + Admin can switch to the driver screen. */}
              {showViewSwitch(user) && (
                <Button asChild size="sm" variant="secondary" data-testid="button-driver-view">
                  <Link href="/driver">
                    <Car className="w-4 h-4 mr-1" />
                    Driver view
                  </Link>
                </Button>
              )}
              <Badge variant="secondary" className="bg-green-500">
                <CheckCircle className="w-4 h-4 mr-1" />
                System Online
              </Badge>
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        {rebuyNotice && (
          <div className="mb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900 print:hidden" role="status" data-testid="notice-subscription-ended">
            <span className="text-sm">
              Your subscription has ended. Your school is on the free Starter level (3 staff, no parent portal).
            </span>
            <Button asChild size="sm" data-testid="button-choose-plan">
              <Link href="/onboarding/plans">Choose a plan</Link>
            </Button>
          </div>
        )}

        {/* Quick Stats */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8 print:hidden">
          <Card>
            <CardContent className="p-6">
              <div className="flex items-center">
                <Car className="h-8 w-8 text-blue-600" />
                <div className="ml-4">
                  <p className="text-2xl font-semibold">{Array.isArray(buses) ? buses.length : 0}</p>
                  <p className="text-gray-600">Total Fleet</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <div className="flex items-center">
                <Users className="h-8 w-8 text-green-600" />
                <div className="ml-4">
                  <p className="text-2xl font-semibold">{Array.isArray(students) ? students.length : 0}</p>
                  <p className="text-gray-600">Students</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <div className="flex items-center">
                <RouteIcon className="h-8 w-8 text-purple-600" />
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
                <CheckCircle className="h-8 w-8 text-orange-600" />
                <div className="ml-4">
                  <p className="text-2xl font-semibold">{activeBuses.length}</p>
                  <p className="text-gray-600">Active Buses</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Main Content Tabs */}
        <Tabs value={activeTab} onValueChange={handleTabChange} className="w-full">
          <TabsList className="flex flex-wrap gap-1 h-auto p-1 [@media(min-width:768px)_and_(min-height:500px)]:sticky [@media(min-width:768px)_and_(min-height:500px)]:top-[calc(4rem+env(safe-area-inset-top))] z-40 bg-background shadow-sm print:hidden">
            {showGettingStarted && <TabsTrigger value="getting-started">Getting Started</TabsTrigger>}
            <TabsTrigger value="help">Help</TabsTrigger>
            <TabsTrigger value="fleet">Fleet Management</TabsTrigger>
            <TabsTrigger value="live-map" className="flex items-center">
              <MapPin className="w-4 h-4 mr-1" />
              Live Map
            </TabsTrigger>
            <TabsTrigger value="maintenance" className="flex items-center">
              <Wrench className="w-4 h-4 mr-1" />
              Maintenance
            </TabsTrigger>
            <TabsTrigger value="routes">Routes</TabsTrigger>
            <TabsTrigger value="students">Students & Schools</TabsTrigger>
            {!isPlainMaster(user as any) && <TabsTrigger value="parents">Parents</TabsTrigger>}
            <TabsTrigger value="drivers">Drivers</TabsTrigger>
            <TabsTrigger value="active-drivers" className="flex items-center">
              <CheckCircle className="w-4 h-4 mr-1" />
              On-Duty
              {Array.isArray(onDutyDrivers) && onDutyDrivers.length > 0 && (
                <Badge className="ml-1 h-4 w-4 p-0 text-xs bg-green-500">
                  {onDutyDrivers.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="active-buses" className="flex items-center">
              <Car className="w-4 h-4 mr-1" />
              Active Buses
              {Array.isArray(buses) && buses.filter((bus: any) => bus.driverId).length > 0 && (
                <Badge className="ml-1 h-4 w-4 p-0 text-xs bg-blue-500">
                  {buses.filter((bus: any) => bus.driverId).length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="attendance" className="flex items-center">
              <Users className="w-4 h-4 mr-1" />
              Attendance
              {Array.isArray(attendanceData) && attendanceData.length > 0 && (
                <Badge className="ml-1 h-4 w-4 p-0 text-xs bg-purple-500">
                  {attendanceData.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="reports">Reports</TabsTrigger>
            <TabsTrigger value="shift-reports" className="flex items-center">
              <Clock className="w-4 h-4 mr-1" />
              Shift Reports
            </TabsTrigger>
            <TabsTrigger value="notifications" className="flex items-center">
              <Bell className="w-4 h-4 mr-1" />
              Notifications
              {unreadNotificationCount && unreadNotificationCount.count > 0 && (
                <Badge className="ml-1 h-5 min-w-[20px] p-0 text-xs bg-red-500 animate-pulse">
                  {unreadNotificationCount.count}
                </Badge>
              )}
            </TabsTrigger>
            {user?.role === "master_admin" && (
              <TabsTrigger value="master-admin" className="flex items-center">
                <Shield className="w-4 h-4 mr-1" />
                Master Admin
              </TabsTrigger>
            )}
          </TabsList>

          {/* Q365: Getting Started checklist */}
          {showGettingStarted && (
            <TabsContent value="getting-started">
              <GettingStarted data={gettingStarted.data} onGo={setActiveTab} />
            </TabsContent>
          )}

          {/* Q370: Help (every admin role, an unscoped master included) */}
          <TabsContent value="help">
            <HelpCenter role="admin" />
          </TabsContent>

          {/* Fleet Management Tab */}
          <TabsContent value="fleet">
            <div className="space-y-6">
              <p className="text-sm text-muted-foreground">
                Add drivers from the Drivers tab → Invite Employee.
              </p>

              {/* Homebase Address Setting, and Q366: Time zone next to it */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2">
                    <MapPin className="w-5 h-5 text-orange-600" />
                    Homebase / Depot Address
                  </CardTitle>
                  <CardDescription>
                    Set your company's homebase address. This is recorded when drivers start and end their journeys.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="flex gap-3">
                    <Input
                      id="homebase-address"
                      placeholder="e.g. 123 Main Street, Atlanta, GA 30301"
                      defaultValue={(myCompany as any)?.homebaseAddress || ''}
                      className="flex-1"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          updateHomebaseMutation.mutate((e.target as HTMLInputElement).value);
                        }
                      }}
                    />
                    <Button
                      onClick={() => {
                        const input = document.getElementById('homebase-address') as HTMLInputElement;
                        if (input?.value) {
                          updateHomebaseMutation.mutate(input.value);
                        }
                      }}
                      disabled={updateHomebaseMutation.isPending}
                    >
                      {updateHomebaseMutation.isPending ? "Saving..." : "Save"}
                    </Button>
                  </div>
                  {(myCompany as any)?.homebaseAddress && (
                    <p className="text-sm text-green-600 mt-2 flex items-center gap-1">
                      <CheckCircle className="w-3 h-3" />
                      Current: {(myCompany as any).homebaseAddress}
                    </p>
                  )}
                </CardContent>
              </Card>
              <TimeZoneSetting
                current={(myCompany as any)?.timezone || DEFAULT_TIMEZONE}
                saving={updateTimezoneMutation.isPending}
                onSave={(timezone) => updateTimezoneMutation.mutate(timezone)}
              />
              </div>

              {/* Fleet Overview Cards */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center text-green-600">
                      <CheckCircle className="w-5 h-5 mr-2" />
                      Active Buses
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-3xl font-bold">{activeBuses.length}</div>
                    <p className="text-sm text-gray-600 mt-1">Currently on routes</p>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center text-blue-600">
                      <Car className="w-5 h-5 mr-2" />
                      Available Buses
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-3xl font-bold">{availableBuses}</div>
                    <p className="text-sm text-gray-600 mt-1">Ready for assignment</p>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center text-orange-600">
                      <Wrench className="w-5 h-5 mr-2" />
                      In Maintenance
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-3xl font-bold">{maintenanceBuses.length}</div>
                    <p className="text-sm text-gray-600 mt-1">Under service</p>
                  </CardContent>
                </Card>
              </div>

              {/* Fleet Management Table */}
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap justify-between items-center gap-2">
                    <CardTitle>Fleet Inventory</CardTitle>
                    <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
                      <DialogTrigger asChild>
                        <Button data-testid="button-add-bus">
                          <Plus className="w-4 h-4 mr-2" />
                          Add Bus to Fleet
                        </Button>
                      </DialogTrigger>
                      <DialogContent className="sm:max-w-[600px]">
                        <DialogHeader>
                          <DialogTitle>Add New Bus to Fleet</DialogTitle>
                          <DialogDescription>
                            Enter the bus details to add it to your fleet inventory.
                          </DialogDescription>
                        </DialogHeader>
                        <Form {...addBusForm}>
                          <form onSubmit={addBusForm.handleSubmit((data) => addBusMutation.mutate(data))} className="space-y-4">
                            <div className="grid grid-cols-2 gap-4">
                              <FormField
                                control={addBusForm.control}
                                name="busNumber"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Bus Number *</FormLabel>
                                    <FormControl>
                                      <Input {...field} placeholder="e.g. 42" data-testid="input-bus-number" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                              <FormField
                                control={addBusForm.control}
                                name="licensePlate"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>License Plate *</FormLabel>
                                    <FormControl>
                                      <Input {...field} placeholder="e.g. ABC-1234" data-testid="input-license-plate" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                            </div>
                            
                            <div className="grid grid-cols-2 gap-4">
                              <FormField
                                control={addBusForm.control}
                                name="make"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Make *</FormLabel>
                                    <FormControl>
                                      <Input {...field} placeholder="e.g. Blue Bird" data-testid="input-make" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                              <FormField
                                control={addBusForm.control}
                                name="model"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Model *</FormLabel>
                                    <FormControl>
                                      <Input {...field} placeholder="e.g. Vision" data-testid="input-model" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                              <FormField
                                control={addBusForm.control}
                                name="year"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Year *</FormLabel>
                                    <FormControl>
                                      <Input {...field} type="number" min="1990" max={new Date().getFullYear() + 1} data-testid="input-year" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                              <FormField
                                control={addBusForm.control}
                                name="capacity"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Capacity *</FormLabel>
                                    <FormControl>
                                      <Input {...field} type="number" min="1" max="200" placeholder="50" data-testid="input-capacity" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                              <FormField
                                control={addBusForm.control}
                                name="status"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Initial Status</FormLabel>
                                    <Select onValueChange={field.onChange} defaultValue={field.value}>
                                      <FormControl>
                                        <SelectTrigger data-testid="select-status">
                                          <SelectValue />
                                        </SelectTrigger>
                                      </FormControl>
                                      <SelectContent>
                                        <SelectItem value="idle">Idle</SelectItem>
                                        <SelectItem value="on_route">On Route</SelectItem>
                                        <SelectItem value="maintenance">Maintenance</SelectItem>
                                        <SelectItem value="emergency">Emergency</SelectItem>
                                      </SelectContent>
                                    </Select>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                              <FormField
                                control={addBusForm.control}
                                name="fuelLevel"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Fuel Level</FormLabel>
                                    <Select onValueChange={field.onChange} value={field.value}>
                                      <FormControl>
                                        <SelectTrigger data-testid="select-fuel-level">
                                          <SelectValue placeholder="Select fuel level" />
                                        </SelectTrigger>
                                      </FormControl>
                                      <SelectContent>
                                        <SelectItem value="F">Full (F)</SelectItem>
                                        <SelectItem value="¾">¾ Full</SelectItem>
                                        <SelectItem value="½">½ Full</SelectItem>
                                        <SelectItem value="¼">¼ Full</SelectItem>
                                        <SelectItem value="E">Empty (E)</SelectItem>
                                      </SelectContent>
                                    </Select>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                            </div>

                            <FormField
                              control={addBusForm.control}
                              name="mileage"
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel>Current Mileage</FormLabel>
                                  <FormControl>
                                    <Input {...field} type="number" min="0" placeholder="0" data-testid="input-mileage" />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />

                            <div className="flex justify-end space-x-2 pt-4">
                              <Button variant="outline" type="button" onClick={() => setIsDialogOpen(false)}>Cancel</Button>
                              <Button type="submit" disabled={addBusMutation.isPending} data-testid="button-submit-bus">
                                {addBusMutation.isPending ? "Adding..." : "Add Bus"}
                              </Button>
                            </div>
                          </form>
                        </Form>
                      </DialogContent>
                    </Dialog>
                  </div>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Bus #</TableHead>
                        <TableHead>Make/Model</TableHead>
                        <TableHead>License Plate</TableHead>
                        <TableHead>Capacity</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Fuel Level</TableHead>
                        <TableHead>Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {Array.isArray(buses) && buses.length > 0 ? (
                        buses
                          .sort((a: any, b: any) => parseInt(a.busNumber) - parseInt(b.busNumber))
                          .map((bus: any) => (
                          <TableRow key={bus.id}>
                            <TableCell className="font-medium" data-testid={`bus-number-${bus.id}`}>
                              #{bus.busNumber}
                            </TableCell>
                            <TableCell>
                              {bus.make || 'Blue Bird'} {bus.model || 'Vision'}
                              <div className="text-sm text-gray-500">{bus.year || '2020'}</div>
                            </TableCell>
                            <TableCell>{bus.licensePlate || 'ABC-1234'}</TableCell>
                            <TableCell>{bus.capacity || 50} students</TableCell>
                            <TableCell>
                              <Badge 
                                variant={
                                  bus.status === 'on_route' ? 'default' :
                                  bus.status === 'idle' ? 'secondary' :
                                  bus.status === 'maintenance' ? 'outline' : 
                                  bus.status === 'inactive' ? 'outline' : 'destructive'
                                }
                                className={
                                  bus.status === 'on_route' ? 'bg-green-100 text-green-800' :
                                  bus.status === 'idle' ? 'bg-blue-100 text-blue-800' :
                                  bus.status === 'maintenance' ? 'bg-orange-100 text-orange-800 border-orange-300' : 
                                  bus.status === 'inactive' ? 'bg-gray-100 text-gray-800 border-gray-300' : 'bg-red-100 text-red-800'
                                }
                              >
                                {bus.status === 'on_route' ? (
                                  <div className="flex items-center">
                                    <RouteIcon className="w-3 h-3 mr-1" />
                                    On Route
                                  </div>
                                ) : bus.status === 'idle' ? (
                                  <div className="flex items-center">
                                    <CheckCircle className="w-3 h-3 mr-1" />
                                    Available
                                  </div>
                                ) : bus.status === 'maintenance' ? (
                                  <div className="flex items-center">
                                    <Wrench className="w-3 h-3 mr-1" />
                                    Under Maintenance
                                  </div>
                                ) : bus.status === 'inactive' ? (
                                  <div className="flex items-center">
                                    <Power className="w-3 h-3 mr-1" />
                                    Inactive
                                  </div>
                                ) : (
                                  <div className="flex items-center">
                                    <AlertTriangle className="w-3 h-3 mr-1" />
                                    Emergency
                                  </div>
                                )}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center">
                                <Fuel className="w-4 h-4 mr-1 text-blue-500" />
                                {bus.fuelLevel === 'F' ? 'Full' :
                                 bus.fuelLevel === '¾' ? '¾ Full' :
                                 bus.fuelLevel === '½' ? '½ Full' :
                                 bus.fuelLevel === '¼' ? '¼ Full' :
                                 bus.fuelLevel === 'E' ? 'Empty' : bus.fuelLevel || 'Full'}
                              </div>
                            </TableCell>
                            <TableCell className="text-right">
                              <div className="flex space-x-2">
                                <Button 
                                  variant="outline" 
                                  size="sm"
                                  onClick={() => handleEditBus(bus)}
                                  data-testid={`button-edit-${bus.id}`}
                                >
                                  <Edit className="w-4 h-4 mr-1" />
                                  Edit
                                </Button>
                                <Button 
                                  variant="outline" 
                                  size="sm"
                                  onClick={() => handleDeleteBus(bus)}
                                  className="text-red-600 hover:text-red-800 hover:bg-red-50"
                                  data-testid={`button-delete-${bus.id}`}
                                >
                                  <Trash2 className="w-4 h-4" />
                                </Button>
                                {bus.status !== 'maintenance' && (
                                  <Button 
                                    variant="outline" 
                                    size="sm"
                                    onClick={() => handleMaintenanceToggle(bus.id, 'maintenance')}
                                    className="text-orange-600 hover:text-orange-700 hover:bg-orange-50"
                                    data-testid={`button-maintenance-${bus.id}`}
                                  >
                                    <Wrench className="w-4 h-4" />
                                  </Button>
                                )}
                                {bus.status === 'maintenance' && (
                                  <Button 
                                    variant="outline" 
                                    size="sm"
                                    onClick={() => handleMaintenanceToggle(bus.id, 'idle')}
                                    className="text-green-600 hover:text-green-700 hover:bg-green-50"
                                    data-testid={`button-restore-${bus.id}`}
                                  >
                                    <CheckCircle className="w-4 h-4" />
                                  </Button>
                                )}
                                <Button variant="outline" size="sm" data-testid={`button-track-bus-${bus.id}`}>
                                  <MapPin className="w-4 h-4" />
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={7} className="text-center text-gray-500 py-8">
                            No buses in fleet. Add buses to get started.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>

              {/* Edit Bus Dialog */}
              <Dialog open={editDialogOpen} onOpenChange={setEditDialogOpen}>
                <DialogContent className="sm:max-w-[600px]">
                  <DialogHeader>
                    <DialogTitle>Edit Bus Details</DialogTitle>
                    <DialogDescription>
                      Update the bus information below.
                    </DialogDescription>
                  </DialogHeader>
                  <Form {...editBusForm}>
                    <form onSubmit={editBusForm.handleSubmit((data) => {
                      if (editingBus) {
                        editBusMutation.mutate({ ...data, id: editingBus.id });
                      }
                    })} className="space-y-4">
                      <div className="grid grid-cols-2 gap-4">
                        <FormField
                          control={editBusForm.control}
                          name="busNumber"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Bus Number *</FormLabel>
                              <FormControl>
                                <Input {...field} placeholder="e.g. 42" data-testid="edit-input-bus-number" />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={editBusForm.control}
                          name="licensePlate"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>License Plate *</FormLabel>
                              <FormControl>
                                <Input {...field} placeholder="e.g. ABC-123" data-testid="edit-input-license-plate" />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={editBusForm.control}
                          name="make"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Make</FormLabel>
                              <FormControl>
                                <Input {...field} placeholder="e.g. Blue Bird" data-testid="edit-input-make" />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={editBusForm.control}
                          name="model"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Model</FormLabel>
                              <FormControl>
                                <Input {...field} placeholder="e.g. Vision" data-testid="edit-input-model" />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={editBusForm.control}
                          name="year"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Year</FormLabel>
                              <FormControl>
                                <Input {...field} type="number" min="1990" max={new Date().getFullYear() + 1} data-testid="edit-input-year" />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={editBusForm.control}
                          name="capacity"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Capacity</FormLabel>
                              <FormControl>
                                <Input {...field} type="number" min="1" max="100" placeholder="50" data-testid="edit-input-capacity" />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={editBusForm.control}
                          name="status"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Status</FormLabel>
                              <Select onValueChange={field.onChange} value={field.value}>
                                <FormControl>
                                  <SelectTrigger data-testid="edit-select-status">
                                    <SelectValue placeholder="Select status" />
                                  </SelectTrigger>
                                </FormControl>
                                <SelectContent>
                                  <SelectItem value="idle">Available</SelectItem>
                                  <SelectItem value="on_route">On Route</SelectItem>
                                  <SelectItem value="maintenance">
                                    <div className="flex items-center">
                                      <Wrench className="w-4 h-4 mr-2 text-orange-500" />
                                      Place Under Maintenance
                                    </div>
                                  </SelectItem>
                                  <SelectItem value="inactive">
                                    <div className="flex items-center">
                                      <Power className="w-4 h-4 mr-2 text-gray-500" />
                                      Make Inactive
                                    </div>
                                  </SelectItem>
                                  <SelectItem value="emergency">Emergency</SelectItem>
                                </SelectContent>
                              </Select>
                              <FormMessage />
                              {field.value === "maintenance" && (
                                <div className="mt-3 p-4 bg-orange-50 border border-orange-200 rounded-lg">
                                  <div className="flex items-center text-orange-800 mb-2">
                                    <AlertTriangle className="w-4 h-4 mr-2" />
                                    <span className="font-medium">Maintenance Mode Active</span>
                                  </div>
                                  <p className="text-sm text-orange-700 mb-3">
                                    This bus will be removed from active service and unavailable for route assignments until maintenance is completed.
                                  </p>
                                  <div className="space-y-2">
                                    <div className="flex items-center text-sm text-orange-800">
                                      <CheckCircle className="w-3 h-3 mr-2" />
                                      <span>Bus will be flagged as "Under Maintenance"</span>
                                    </div>
                                    <div className="flex items-center text-sm text-orange-800">
                                      <CheckCircle className="w-3 h-3 mr-2" />
                                      <span>Route assignments will be automatically suspended</span>
                                    </div>
                                    <div className="flex items-center text-sm text-orange-800">
                                      <CheckCircle className="w-3 h-3 mr-2" />
                                      <span>Maintenance timestamp will be logged</span>
                                    </div>
                                  </div>
                                </div>
                              )}
                              {field.value === "inactive" && (
                                <div className="mt-3 p-4 bg-gray-50 border border-gray-200 rounded-lg">
                                  <div className="flex items-center text-gray-800 mb-2">
                                    <Power className="w-4 h-4 mr-2" />
                                    <span className="font-medium">Inactive Status</span>
                                  </div>
                                  <p className="text-sm text-gray-700 mb-3">
                                    This bus will be removed from active fleet and unavailable for assignments until reactivated.
                                  </p>
                                  <div className="space-y-2">
                                    <div className="flex items-center text-sm text-gray-800">
                                      <CheckCircle className="w-3 h-3 mr-2" />
                                      <span>Bus will be flagged as "Inactive"</span>
                                    </div>
                                    <div className="flex items-center text-sm text-gray-800">
                                      <CheckCircle className="w-3 h-3 mr-2" />
                                      <span>Will not appear in driver assignment lists</span>
                                    </div>
                                    <div className="flex items-center text-sm text-gray-800">
                                      <CheckCircle className="w-3 h-3 mr-2" />
                                      <span>Can be reactivated by changing status to Available</span>
                                    </div>
                                  </div>
                                </div>
                              )}
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={editBusForm.control}
                          name="fuelLevel"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>Fuel Level</FormLabel>
                              <Select onValueChange={field.onChange} value={field.value}>
                                <FormControl>
                                  <SelectTrigger data-testid="edit-select-fuel-level">
                                    <SelectValue placeholder="Select fuel level" />
                                  </SelectTrigger>
                                </FormControl>
                                <SelectContent>
                                  <SelectItem value="F">Full (F)</SelectItem>
                                  <SelectItem value="¾">¾ Full</SelectItem>
                                  <SelectItem value="½">½ Full</SelectItem>
                                  <SelectItem value="¼">¼ Full</SelectItem>
                                  <SelectItem value="E">Empty (E)</SelectItem>
                                </SelectContent>
                              </Select>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </div>

                      <FormField
                        control={editBusForm.control}
                        name="mileage"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>Current Mileage</FormLabel>
                            <FormControl>
                              <Input {...field} type="number" min="0" placeholder="0" data-testid="edit-input-mileage" />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />

                      <div className="flex justify-end space-x-2 pt-4">
                        <Button variant="outline" type="button" onClick={() => setEditDialogOpen(false)}>Cancel</Button>
                        <Button type="submit" disabled={editBusMutation.isPending} data-testid="button-update-bus">
                          {editBusMutation.isPending ? "Updating..." : "Update Bus"}
                        </Button>
                      </div>
                    </form>
                  </Form>
                </DialogContent>
              </Dialog>

              {/* Delete Bus Confirmation Dialog */}
              <AlertDialog open={isDeleteBusDialogOpen} onOpenChange={setIsDeleteBusDialogOpen}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Delete Bus</AlertDialogTitle>
                    <AlertDialogDescription>
                      Are you sure you want to delete Bus #{deletingBus?.busNumber}? This action cannot be undone.
                      {deletingBus && (
                        <div className="mt-2 p-3 bg-gray-50 rounded-md">
                          <div className="text-sm text-gray-600">
                            <strong>Bus Details:</strong><br />
                            • Bus #{deletingBus.busNumber}<br />
                            • {deletingBus.make} {deletingBus.model} ({deletingBus.year})<br />
                            • License: {deletingBus.licensePlate}
                          </div>
                        </div>
                      )}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <Button variant="outline" onClick={() => setIsDeleteBusDialogOpen(false)}>
                      Cancel
                    </Button>
                    <AlertDialogAction
                      onClick={() => {
                        if (deletingBus) {
                          deleteBusMutation.mutate(deletingBus.id);
                        }
                      }}
                      className="bg-red-600 hover:bg-red-700"
                      disabled={deleteBusMutation.isPending}
                      data-testid="button-confirm-delete-bus"
                    >
                      {deleteBusMutation.isPending ? "Deleting..." : "Delete Bus"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>

            </div>
          </TabsContent>

          {/* Live Map Tab */}
          <TabsContent value="live-map">
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="flex items-center">
                    <MapPin className="w-5 h-5 mr-2" />
                    Real-Time Bus Tracking
                  </CardTitle>
                  <div className="flex flex-wrap items-center gap-4">
                    <BusTrackingLegend />
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-gray-500">
                        {dataUpdatedAt ? `Updated: ${new Date(dataUpdatedAt).toLocaleTimeString()}` : ''}
                      </span>
                      <Badge variant="outline" className="text-xs">
                        Auto-refresh: 15s
                      </Badge>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => refetchBuses()}
                        disabled={busesFetching}
                        data-testid="button-refresh-map"
                      >
                        {busesFetching ? (
                          <Loader2 className="w-4 h-4 mr-1 animate-spin" />
                        ) : (
                          <RefreshCw className="w-4 h-4 mr-1" />
                        )}
                        Refresh
                      </Button>
                    </div>
                  </div>
                </div>
                <CardDescription>
                  View real-time locations of all buses in your fleet. Map auto-updates every 30 seconds.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {busesLoading ? (
                  <div className="flex items-center justify-center h-[500px]">
                    <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
                  </div>
                ) : (
                  <BusTrackingMap 
                    buses={Array.isArray(buses) ? buses : []}
                    drivers={Array.isArray(drivers) ? drivers : []}
                    height="500px"
                  />
                )}
                
                <div className="mt-4 grid grid-cols-1 md:grid-cols-4 gap-4">
                  <Card className="bg-green-50 border-green-200">
                    <CardContent className="p-4">
                      <div className="flex items-center gap-2">
                        <div className="w-3 h-3 rounded-full bg-green-500"></div>
                        <span className="font-medium text-green-800">On Route</span>
                      </div>
                      <p className="text-2xl font-bold text-green-900 mt-1">
                        {Array.isArray(buses) ? buses.filter((b: any) => b.status === 'on_route').length : 0}
                      </p>
                    </CardContent>
                  </Card>
                  
                  <Card className="bg-blue-50 border-blue-200">
                    <CardContent className="p-4">
                      <div className="flex items-center gap-2">
                        <div className="w-3 h-3 rounded-full bg-blue-500"></div>
                        <span className="font-medium text-blue-800">Idle</span>
                      </div>
                      <p className="text-2xl font-bold text-blue-900 mt-1">
                        {Array.isArray(buses) ? buses.filter((b: any) => b.status === 'idle').length : 0}
                      </p>
                    </CardContent>
                  </Card>
                  
                  <Card className="bg-orange-50 border-orange-200">
                    <CardContent className="p-4">
                      <div className="flex items-center gap-2">
                        <div className="w-3 h-3 rounded-full bg-orange-500"></div>
                        <span className="font-medium text-orange-800">Maintenance</span>
                      </div>
                      <p className="text-2xl font-bold text-orange-900 mt-1">
                        {Array.isArray(buses) ? buses.filter((b: any) => b.status === 'maintenance').length : 0}
                      </p>
                    </CardContent>
                  </Card>
                  
                  <Card className="bg-purple-50 border-purple-200">
                    <CardContent className="p-4">
                      <div className="flex items-center gap-2">
                        <MapPin className="w-3 h-3 text-purple-500" />
                        <span className="font-medium text-purple-800">With Location</span>
                      </div>
                      <p className="text-2xl font-bold text-purple-900 mt-1">
                        {Array.isArray(buses) ? buses.filter((b: any) => b.currentLatitude && b.currentLongitude).length : 0}
                      </p>
                    </CardContent>
                  </Card>
                </div>
                
                {/* Test Location Simulation (Q149: staging only) */}
                {gpsSim?.enabled === true && (
                <Card className="mt-4 border-dashed border-gray-300">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm flex items-center gap-2">
                      <Settings className="w-4 h-4" />
                      Test: Simulate Bus Location
                    </CardTitle>
                    <CardDescription className="text-xs">
                      For testing purposes only. Click to set a sample location for buses.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="flex flex-wrap gap-2">
                      {Array.isArray(buses) && buses.slice(0, 5).map((bus: any) => (
                        <Button
                          key={bus.id}
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            const lat = 33.749 + (Math.random() - 0.5) * 0.1;
                            const lng = -84.388 + (Math.random() - 0.5) * 0.1;
                            const speed = Math.floor(Math.random() * 45);
                            try {
                              await apiRequest(`/api/buses/${bus.id}/location`, 'PUT', {
                                latitude: lat.toString(),
                                longitude: lng.toString(),
                                speed: speed.toString()
                              });
                              queryClient.invalidateQueries({ queryKey: ['/api/buses'] });
                              toast({
                                title: "Location Simulated",
                                description: `Bus #${bus.busNumber} placed at ${lat.toFixed(4)}, ${lng.toFixed(4)}`,
                              });
                            } catch (error) {
                              toast({
                                title: "Error",
                                description: "Failed to simulate location. Admin role required.",
                                variant: "destructive",
                              });
                            }
                          }}
                          data-testid={`button-simulate-location-${bus.busNumber}`}
                        >
                          <MapPin className="w-3 h-3 mr-1" />
                          Bus #{bus.busNumber}
                        </Button>
                      ))}
                    </div>
                  </CardContent>
                </Card>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Maintenance Tab */}
          <TabsContent value="maintenance">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="flex items-center">
                    <Wrench className="w-5 h-5 mr-2" />
                    Buses Under Maintenance
                  </CardTitle>
                  <Badge variant="outline" className="bg-orange-50 text-orange-700 border-orange-300">
                    {maintenanceBuses.length} in maintenance
                  </Badge>
                </div>
                <CardDescription>
                  Monitor and manage buses that are currently under maintenance or service
                </CardDescription>
              </CardHeader>
              <CardContent>
                {maintenanceBuses.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Bus #</TableHead>
                        <TableHead>Make/Model</TableHead>
                        <TableHead>License Plate</TableHead>
                        <TableHead>Fuel Level</TableHead>
                        <TableHead>Maintenance Status</TableHead>
                        <TableHead>Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {maintenanceBuses.map((bus: any) => (
                        <TableRow key={bus.id}>
                          <TableCell className="font-medium">
                            #{bus.busNumber}
                          </TableCell>
                          <TableCell>
                            {bus.make || 'Blue Bird'} {bus.model || 'Vision'}
                            <div className="text-sm text-gray-500">{bus.year || '2020'}</div>
                          </TableCell>
                          <TableCell>{bus.licensePlate || 'ABC-1234'}</TableCell>
                          <TableCell>
                            <div className="flex items-center">
                              <Fuel className="w-4 h-4 mr-1 text-blue-500" />
                              {bus.fuelLevel === 'F' ? 'Full' :
                               bus.fuelLevel === '¾' ? '¾ Full' :
                               bus.fuelLevel === '½' ? '½ Full' :
                               bus.fuelLevel === '¼' ? '¼ Full' :
                               bus.fuelLevel === 'E' ? 'Empty' : bus.fuelLevel || 'Full'}
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="bg-orange-50 border border-orange-200 rounded-lg p-3">
                              <div className="flex items-center text-orange-800 mb-2">
                                <Wrench className="w-4 h-4 mr-2" />
                                <span className="font-medium">Under Maintenance</span>
                              </div>
                              <p className="text-sm text-orange-700">
                                Bus is currently unavailable for service
                              </p>
                            </div>
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex space-x-2">
                              <Button 
                                variant="outline" 
                                size="sm"
                                onClick={() => handleEditBus(bus)}
                                data-testid={`button-edit-maintenance-${bus.id}`}
                              >
                                <Edit className="w-4 h-4 mr-1" />
                                Edit
                              </Button>
                              <Button 
                                variant="outline" 
                                size="sm"
                                onClick={() => handleMaintenanceToggle(bus.id, 'idle')}
                                className="text-green-600 hover:text-green-700 hover:bg-green-50"
                                data-testid={`button-restore-maintenance-${bus.id}`}
                              >
                                <CheckCircle className="w-4 h-4 mr-1" />
                                Restore to Service
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <div className="text-center py-12">
                    <Wrench className="w-16 h-16 mx-auto mb-4 text-gray-300" />
                    <h3 className="text-lg font-medium text-gray-900 mb-2">No Buses Under Maintenance</h3>
                    <p className="text-gray-500 mb-6">
                      All buses are currently available for service. When buses require maintenance, they will appear here.
                    </p>
                    <div className="bg-green-50 border border-green-200 rounded-lg p-4 max-w-md mx-auto">
                      <div className="flex items-center text-green-800">
                        <CheckCircle className="w-5 h-5 mr-2" />
                        <span className="font-medium">Fleet Status: All Operational</span>
                      </div>
                      <p className="text-sm text-green-700 mt-1">
                        Your entire fleet is ready for route assignments.
                      </p>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="routes">
            <div className="space-y-6">
              {/* Route Overview Cards */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center text-blue-600">
                      <RouteIcon className="w-5 h-5 mr-2" />
                      Active Routes
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-3xl font-bold">{Array.isArray(routes) ? routes.filter((r: any) => r.isActive).length : 0}</div>
                    <p className="text-sm text-gray-600 mt-1">Currently running</p>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center text-green-600">
                      <MapPin className="w-5 h-5 mr-2" />
                      Total Stops
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <TotalStopsDisplay routes={routes} />
                    <p className="text-sm text-gray-600 mt-1">Schools across all routes</p>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center text-purple-600">
                      <Clock className="w-5 h-5 mr-2" />
                      Avg Duration
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-3xl font-bold">
                      {Array.isArray(routes) && routes.length > 0 ? (
                        routes.filter((r: any) => r.estimatedDuration && r.estimatedDuration > 0).length > 0 ? 
                          Math.round(routes.reduce((sum: number, r: any) => sum + (r.estimatedDuration || 0), 0) / routes.filter((r: any) => r.estimatedDuration && r.estimatedDuration > 0).length) :
                          'Not calculated'
                      ) : 'No routes'}
                    </div>
                    <p className="text-sm text-gray-600 mt-1">
                      {Array.isArray(routes) && routes.length > 0 ? 
                        `Minutes per route (${routes.filter((r: any) => r.estimatedDuration && r.estimatedDuration > 0).length}/${routes.length} calculated)` : 
                        'Minutes per route'}
                    </p>
                  </CardContent>
                </Card>
              </div>

              {/* Route Management Table */}
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap justify-between items-center gap-2">
                    <CardTitle>Route Management</CardTitle>
                    <Dialog open={isRouteDialogOpen} onOpenChange={setIsRouteDialogOpen}>
                      <DialogTrigger asChild>
                        <Button data-testid="button-add-route">
                          <Plus className="w-4 h-4 mr-2" />
                          Create New Route
                        </Button>
                      </DialogTrigger>
                      <DialogContent className="sm:max-w-[800px] max-h-[90vh] overflow-y-auto">
                        <DialogHeader>
                          <DialogTitle>Create New Route</DialogTitle>
                          <DialogDescription>
                            Set up a new bus route with multiple stops and full addresses.
                          </DialogDescription>
                        </DialogHeader>
                        <Form {...routeForm}>
                          <form onSubmit={routeForm.handleSubmit((data) => {
                            // Q368: a stop with only a name or only an address
                            // (Q361b: or only a time) refuses the create
                            // before anything is sent.
                            const stopCheck = prepareRouteStops(routeStops);
                            if (stopCheck.halfFilled) {
                              toast({
                                title: "Check your stops",
                                description: halfFilledStopMessage(stopCheck.firstHalfFilled),
                                variant: "destructive",
                              });
                              return;
                            }
                            createRouteMutation.mutate(data);
                          })} className="space-y-6">
                            <div className="grid grid-cols-2 gap-4">
                              <FormField
                                control={routeForm.control}
                                name="name"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Route Name *</FormLabel>
                                    <FormControl>
                                      <Input {...field} placeholder="e.g. Morning Route A" data-testid="input-route-name" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                              <FormField
                                control={routeForm.control}
                                name="busNumber"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Assigned Bus</FormLabel>
                                    <Select onValueChange={field.onChange} value={field.value}>
                                      <FormControl>
                                        <SelectTrigger data-testid="select-bus-number">
                                          <SelectValue placeholder="Select a bus" />
                                        </SelectTrigger>
                                      </FormControl>
                                      <SelectContent>
                                        {Array.isArray(buses) && buses.map((bus: any) => (
                                          <SelectItem key={bus.id} value={bus.busNumber}>
                                            Bus #{bus.busNumber} - {bus.make} {bus.model}
                                          </SelectItem>
                                        ))}
                                      </SelectContent>
                                    </Select>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                            </div>

                            <FormField
                              control={routeForm.control}
                              name="description"
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel>Description</FormLabel>
                                  <FormControl>
                                    <Input {...field} placeholder="Brief description of the route" data-testid="input-route-description" />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />

                            <div>
                              <div className="flex justify-between items-center mb-4">
                                <h4 className="text-lg font-medium">Route Stops</h4>
                                <div className="flex items-center space-x-2">
                                  <Calculator className="w-4 h-4 text-blue-600" />
                                  <span className="text-sm text-gray-600">
                                    {isCalculatingCreateDuration ? "Calculating..." :
                                     calculatedDuration > 0 ? `Est. Duration: ${formatDuration(calculatedDuration)}` : "Add addresses to calculate"}
                                  </span>
                                </div>
                              </div>
                              <div className="space-y-4">
                                {routeStops.map((stop, index) => (
                                  <Card key={index} className="p-4">
                                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                                      <h5 className="font-medium">Stop #{index + 1}</h5>
                                      {routeStops.length > 1 && (
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="sm"
                                          onClick={() => removeRouteStop(index)}
                                          data-testid={`button-remove-stop-${index}`}
                                        >
                                          <X className="w-4 h-4" />
                                        </Button>
                                      )}
                                    </div>
                                    <div className="mb-3">
                                      <label className="text-sm font-medium">Quick Fill from School</label>
                                      <Select
                                        value=""
                                        onValueChange={(schoolId) => {
                                          const school = Array.isArray(schools) ? schools.find((s: any) => s.id === schoolId) : null;
                                          if (school) {
                                            const updatedStops = routeStops.map((s, i) =>
                                              i === index ? { ...s, name: school.name, address: school.address || '', schoolId: school.id } : s
                                            );
                                            setRouteStops(updatedStops);
                                            calculateDurationFromStops(updatedStops);
                                          }
                                        }}
                                      >
                                        <SelectTrigger data-testid={`select-school-stop-${index}`}>
                                          <SelectValue placeholder="Select a school to auto-fill..." />
                                        </SelectTrigger>
                                        <SelectContent>
                                          {Array.isArray(schools) && schools.map((school: any) => (
                                            <SelectItem key={school.id} value={school.id}>
                                              {school.name} {school.address ? `- ${school.address}` : ''}
                                            </SelectItem>
                                          ))}
                                        </SelectContent>
                                      </Select>
                                    </div>
                                    <div className="grid grid-cols-2 gap-4">
                                      <div>
                                        <label className="text-sm font-medium">Stop Name *</label>
                                        <Input
                                          value={stop.name}
                                          onChange={(e) => updateRouteStop(index, 'name', e.target.value)}
                                          placeholder="e.g. Oak Street & Main Ave"
                                          data-testid={`input-stop-name-${index}`}
                                        />
                                      </div>
                                      <div>
                                        <label className="text-sm font-medium">Scheduled Time</label>
                                        <Input
                                          type="time"
                                          value={stop.scheduledTime}
                                          onChange={(e) => updateRouteStop(index, 'scheduledTime', e.target.value)}
                                          data-testid={`input-stop-time-${index}`}
                                        />
                                      </div>
                                    </div>
                                    <div className="mt-4">
                                      <label className="text-sm font-medium">Full Address *</label>
                                      <Input
                                        value={stop.address}
                                        onChange={(e) => updateRouteStop(index, 'address', e.target.value)}
                                        placeholder="e.g. 123 Oak Street, Springfield, IL 62701"
                                        data-testid={`input-stop-address-${index}`}
                                        className="mt-1"
                                      />
                                      <p className="text-xs text-gray-500 mt-1">
                                        Include street address, city, state, and ZIP code — or select a school above
                                      </p>
                                    </div>
                                  </Card>
                                ))}
                              </div>
                              <Button
                                type="button"
                                variant="outline"
                                onClick={addRouteStop}
                                className="mt-4"
                                data-testid="button-add-stop"
                              >
                                <Plus className="w-4 h-4 mr-2" />
                                Add Another Stop
                              </Button>
                            </div>

                            <div className="flex justify-end space-x-2">
                              <Button
                                type="button"
                                variant="outline"
                                onClick={() => setIsRouteDialogOpen(false)}
                                data-testid="button-cancel-route"
                              >
                                Cancel
                              </Button>
                              <Button 
                                type="submit" 
                                disabled={createRouteMutation.isPending}
                                data-testid="button-submit-route"
                              >
                                {createRouteMutation.isPending ? "Creating..." : "Create Route"}
                              </Button>
                            </div>
                          </form>
                        </Form>
                      </DialogContent>
                    </Dialog>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="flex items-center space-x-2 mb-4">
                    <Switch
                      id="show-archived-routes"
                      checked={showArchivedRoutes}
                      onCheckedChange={setShowArchivedRoutes}
                      data-testid="switch-show-archived-routes"
                    />
                    <Label htmlFor="show-archived-routes">Show archived routes</Label>
                  </div>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Route Name</TableHead>
                        <TableHead>Assigned Bus</TableHead>
                        <TableHead>Duration</TableHead>
                        <TableHead>Stops</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {Array.isArray(routeTableRows) && routeTableRows.length > 0 ? (
                        routeTableRows.map((route: any) => (
                          <TableRow key={route.id}>
                            <TableCell className="font-medium" data-testid={`route-name-${route.id}`}>
                              {route.name}
                              <div className="text-sm text-gray-500">{route.description}</div>
                            </TableCell>
                            <TableCell>
                              {route.busNumber ? `Bus #${route.busNumber}` : 'Unassigned'}
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center space-x-1">
                                <Clock className="w-4 h-4 text-gray-400" />
                                <span>{route.estimatedDuration ? formatDuration(route.estimatedDuration) : 'Not set'}</span>
                              </div>
                            </TableCell>
                            <TableCell>
                              <RouteStopCount routeId={route.id} students={students} />
                            </TableCell>
                            <TableCell>
                              <Badge variant={route.isActive === false ? 'secondary' : 'default'}>
                                {route.isActive === false ? 'Archived' : 'Active'}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right">
                              <div className="flex space-x-2">
                                {route.isActive === false ? (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => restoreRouteMutation.mutate(route.id)}
                                    disabled={restoreRouteMutation.isPending}
                                    data-testid={`button-restore-route-${route.id}`}
                                  >
                                    <RotateCcw className="w-4 h-4 mr-1" />
                                    Restore
                                  </Button>
                                ) : (
                                  <>
                                    <Button 
                                      variant="outline" 
                                      size="sm" 
                                      onClick={() => handleEditRoute(route)}
                                      data-testid={`button-edit-route-${route.id}`}
                                    >
                                      <Edit className="w-4 h-4 mr-1" />
                                      Edit
                                    </Button>
                                    <Button variant="outline" size="sm" data-testid={`button-view-route-${route.id}`}>
                                      <MapPin className="w-4 h-4" />
                                    </Button>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      onClick={() => setArchivingRoute(route)}
                                      data-testid={`button-archive-route-${route.id}`}
                                    >
                                      <Archive className="w-4 h-4 mr-1" />
                                      Archive
                                    </Button>
                                  </>
                                )}
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="text-red-600"
                                  onClick={() => { setDeleteRouteConfirm(""); setDeletingRoute(route); }}
                                  data-testid={`button-delete-route-${route.id}`}
                                >
                                  <Trash2 className="w-4 h-4 mr-1" />
                                  Delete
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={6} className="text-center text-gray-500 py-8">
                            {showArchivedRoutes
                              ? "No archived routes."
                              : "No routes created yet. Create your first route to get started."}
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>

                  {/* Q170: archive route confirm */}
                  <AlertDialog open={!!archivingRoute} onOpenChange={(open) => { if (!open) setArchivingRoute(null); }}>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Archive route?</AlertDialogTitle>
                        <AlertDialogDescription>
                          It disappears from route lists. Past trips keep it. You can restore it later.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <Button variant="outline" onClick={() => setArchivingRoute(null)} data-testid="button-cancel-archive-route">
                          Cancel
                        </Button>
                        <AlertDialogAction
                          onClick={() => { if (archivingRoute) archiveRouteMutation.mutate(archivingRoute.id); }}
                          disabled={archiveRouteMutation.isPending}
                          data-testid="button-confirm-archive-route"
                        >
                          {archiveRouteMutation.isPending ? "Archiving..." : "Archive"}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>

                  {/* Q170: delete route permanently, behind the typed name */}
                  <AlertDialog
                    open={!!deletingRoute}
                    onOpenChange={(open) => { if (!open) { setDeletingRoute(null); setDeleteRouteConfirm(""); } }}
                  >
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Delete route permanently?</AlertDialogTitle>
                        <AlertDialogDescription>
                          This can't be undone. Only a route with no students, buses or past trips can be deleted; otherwise archive it.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <div className="space-y-2">
                        <Label htmlFor="delete-route-confirm">Type {deletingRoute?.name} to confirm</Label>
                        <Input
                          id="delete-route-confirm"
                          value={deleteRouteConfirm}
                          onChange={(e) => setDeleteRouteConfirm(e.target.value)}
                          autoComplete="off"
                          data-testid="input-delete-route-confirm"
                        />
                      </div>
                      <AlertDialogFooter>
                        <Button
                          variant="outline"
                          onClick={() => { setDeletingRoute(null); setDeleteRouteConfirm(""); }}
                          data-testid="button-cancel-delete-route"
                        >
                          Cancel
                        </Button>
                        <AlertDialogAction
                          onClick={() => {
                            if (deletingRoute) {
                              deleteRouteMutation.mutate({ routeId: deletingRoute.id, confirmName: deleteRouteConfirm });
                            }
                          }}
                          className="bg-red-600 hover:bg-red-700"
                          disabled={!deletingRoute || deleteRouteConfirm !== deletingRoute.name || deleteRouteMutation.isPending}
                          data-testid="button-confirm-delete-route"
                        >
                          {deleteRouteMutation.isPending ? "Deleting..." : "Delete"}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </CardContent>
              </Card>

              {/* Q359: No bus days */}
              <RouteSkipsPanel />
            </div>
          </TabsContent>

          <TabsContent value="students">
            <div className="space-y-6">
              {/* Students Overview Cards */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">Total Students</CardTitle>
                    <Users className="w-4 h-4 text-muted-foreground" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold">{Array.isArray(students) ? students.length : 0}</div>
                  </CardContent>
                </Card>
                
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">Active Students</CardTitle>
                    <UserCheck className="w-4 h-4 text-green-600" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold">
                      {Array.isArray(students) ? students.filter((s: any) => s.isActive !== false).length : 0}
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">Students with Routes</CardTitle>
                    <RouteIcon className="w-4 h-4 text-blue-600" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold">
                      {Array.isArray(students) ? students.filter((s: any) => s.routeId).length : 0}
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">Students with Schools</CardTitle>
                    <GraduationCap className="w-4 h-4 text-purple-600" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold">
                      {Array.isArray(students) ? students.filter((s: any) => s.schoolId).length : 0}
                    </div>
                  </CardContent>
                </Card>
              </div>

              {/* School Management */}
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="flex items-center space-x-2">
                      <GraduationCap className="w-5 h-5" />
                      <span>School Management</span>
                    </CardTitle>
                    <Button onClick={() => {
                      schoolForm.reset({ name: '', address: '' });
                      setIsAddSchoolDialogOpen(true);
                    }}>
                      <Plus className="w-4 h-4 mr-2" />
                      Add School
                    </Button>
                  </div>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>School Name</TableHead>
                        <TableHead>Address</TableHead>
                        <TableHead>Students</TableHead>
                        <TableHead>Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {Array.isArray(schools) && schools.length > 0 ? (
                        schools.map((school: any) => (
                          <TableRow key={school.id}>
                            <TableCell className="font-medium">{school.name}</TableCell>
                            <TableCell className="max-w-[300px]">
                              <span className="text-sm text-gray-600 whitespace-pre-wrap">{school.address}</span>
                            </TableCell>
                            <TableCell>
                              {Array.isArray(students) ? students.filter((s: any) => s.schoolId === school.id).length : 0}
                            </TableCell>
                            <TableCell>
                              <div className="flex space-x-2">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    setEditingSchool(school);
                                    schoolForm.reset({ name: school.name, address: school.address });
                                    setIsEditSchoolDialogOpen(true);
                                  }}
                                >
                                  <Edit2 className="w-4 h-4" />
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="text-red-600 hover:text-red-700"
                                  onClick={() => {
                                    setSchoolToDelete(school);
                                    setIsDeleteSchoolDialogOpen(true);
                                  }}
                                >
                                  <Trash2 className="w-4 h-4" />
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={4} className="text-center text-gray-500 py-8">
                            No schools added yet. Click "Add School" to get started.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>

              {/* Student Management */}
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="flex items-center space-x-2">
                      <Users className="w-5 h-5" />
                      <span>Student Management</span>
                    </CardTitle>
                    <Button onClick={() => setIsStudentDialogOpen(true)} data-testid="button-add-student">
                      <Plus className="w-4 h-4 mr-2" />
                      Add Student
                    </Button>
                  </div>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="sticky left-0 z-10 bg-background">Name</TableHead>
                        <TableHead>Actions</TableHead>
                        <TableHead>Grade</TableHead>
                        <TableHead>School</TableHead>
                        <TableHead>Route</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {Array.isArray(students) && students.length > 0 ? (
                        students.map((student: any) => (
                          <TableRow key={student.id}>
                            <TableCell className="font-medium sticky left-0 z-10 bg-background" data-testid={`student-name-${student.id}`}>
                              {student.firstName} {student.lastName}
                            </TableCell>
                            <TableCell>
                              <div className="flex space-x-2">
                                <LinkCodeButton student={student} />
                                <Button 
                                  variant="outline" 
                                  size="sm"
                                  onClick={() => handleEditStudent(student)}
                                  aria-label="Edit student"
                                  title="Edit student"
                                  data-testid={`button-edit-student-${student.id}`}
                                >
                                  <Edit className="w-4 h-4" />
                                </Button>
                                <Button 
                                  variant="outline" 
                                  size="sm"
                                  onClick={() => handleDeleteStudent(student)}
                                  aria-label="Delete student"
                                  title="Delete student"
                                  disabled={deleteStudentMutation.isPending}
                                  className="text-red-500 hover:text-red-700"
                                  data-testid={`button-delete-student-${student.id}`}
                                >
                                  {deleteStudentMutation.isPending && deleteStudentMutation.variables === student.id ? (
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                  ) : (
                                    <Trash2 className="w-4 h-4" />
                                  )}
                                </Button>
                              </div>
                            </TableCell>
                            <TableCell>{student.grade || 'N/A'}</TableCell>
                            <TableCell>
                              {student.schoolId ? (
                                <div className="flex items-center space-x-2">
                                  <div className="w-2 h-2 bg-blue-500 rounded-full"></div>
                                  <span className="text-sm">
                                    {Array.isArray(schools) ? 
                                      schools.find((s: any) => s.id === student.schoolId)?.name || 'Unknown School' : 
                                      'Loading...'
                                    }
                                  </span>
                                </div>
                              ) : (
                                <span className="text-gray-400 text-sm">No school assigned</span>
                              )}
                            </TableCell>
                            <TableCell>
                              {student.routeId ? (
                                <div className="flex items-center space-x-2">
                                  <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                                  <span className="text-sm">
                                    {routeListsLoaded ?
                                      routeDisplayName(student.routeId) :
                                      'Loading...'
                                    }
                                  </span>
                                </div>
                              ) : (
                                <span className="text-gray-400 text-sm">No route assigned</span>
                              )}
                            </TableCell>
                            <TableCell>
                              <Badge variant={student.isActive !== false ? "default" : "secondary"} data-testid={`badge-student-status-${student.id}`}>
                                {student.isActive !== false ? "Active" : "Inactive"}
                              </Badge>
                            </TableCell>
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={6} className="text-center text-gray-500 py-8">
                            No students registered yet. Add your first student to get started.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          <TabsContent value="parents">
            <ParentAccounts />
          </TabsContent>

          <TabsContent value="drivers">
            <div className="space-y-6">
              {/* Driver Overview Cards */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center text-blue-600">
                      <Users className="w-5 h-5 mr-2" />
                      Total Drivers
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-3xl font-bold">{Array.isArray(drivers) ? drivers.length : 0}</div>
                    <p className="text-sm text-gray-600 mt-1">Registered drivers</p>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center text-green-600">
                      <CheckCircle className="w-5 h-5 mr-2" />
                      On Duty Drivers
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-3xl font-bold">
                      {Array.isArray(onDutyDrivers) ? onDutyDrivers.length : 0}
                    </div>
                    <p className="text-sm text-gray-600 mt-1">Currently on duty</p>
                    {Array.isArray(onDutyDrivers) && onDutyDrivers.length > 0 && (
                      <div className="mt-2 space-y-1">
                        {onDutyDrivers.slice(0, 3).map((driver: any) => (
                          <div key={driver.id} className="text-xs text-gray-600">
                            {driver.firstName} {driver.lastName}
                          </div>
                        ))}
                        {onDutyDrivers.length > 3 && (
                          <div className="text-xs text-gray-500">
                            +{onDutyDrivers.length - 3} more
                          </div>
                        )}
                      </div>
                    )}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center text-orange-600">
                      <Clock className="w-5 h-5 mr-2" />
                      On Duty
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-3xl font-bold">
                      {Array.isArray(drivers) ? drivers.filter((d: any) => d.isActive && assignedBuses.some((b: any) => b.driverId === d.id && b.status === 'on_route')).length : 0}
                    </div>
                    <p className="text-sm text-gray-600 mt-1">Currently driving</p>
                  </CardContent>
                </Card>
              </div>

              {/* Driver Management Section */}
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap justify-between items-center gap-2">
                    <CardTitle>Driver Management</CardTitle>
                    <div className="flex flex-wrap gap-2">
                      <Dialog
                        open={isInviteEmployeeDialogOpen}
                        onOpenChange={(open) => {
                          setIsInviteEmployeeDialogOpen(open);
                          if (!open) setInviteSetupLink(null);
                        }}
                      >
                        <DialogTrigger asChild>
                          <Button variant="outline" data-testid="button-invite-employee">
                            <Send className="w-4 h-4 mr-2" />
                            Invite Employee
                          </Button>
                        </DialogTrigger>
                        <DialogContent className="sm:max-w-[440px]">
                          <DialogHeader>
                            <DialogTitle>Invite Employee</DialogTitle>
                            <DialogDescription>
                              Enter the employee's details and choose their role. They will receive an email to set up their password.
                            </DialogDescription>
                          </DialogHeader>
                          {inviteSetupLink && (
                            <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3" data-testid="invite-setup-link">
                              <Label htmlFor="invite-setup-link-input" className="text-amber-900">Staging only: share this setup link</Label>
                              <div className="flex gap-2">
                                <Input id="invite-setup-link-input" readOnly value={inviteSetupLink} onFocus={(e) => e.currentTarget.select()} />
                                <Button
                                  type="button"
                                  variant="outline"
                                  data-testid="button-copy-setup-link"
                                  onClick={async () => {
                                    try {
                                      await navigator.clipboard.writeText(inviteSetupLink);
                                      toast({ title: "Link copied" });
                                    } catch {
                                      toast({ title: "Couldn't copy the link. Select it and copy it by hand.", variant: "destructive" });
                                    }
                                  }}
                                >
                                  Copy link
                                </Button>
                              </div>
                            </div>
                          )}
                          <Form {...inviteEmployeeForm}>
                            <form onSubmit={inviteEmployeeForm.handleSubmit((data) => inviteEmployeeMutation.mutate(data))} className="space-y-4">
                              <div className="grid grid-cols-2 gap-3">
                                <FormField
                                  control={inviteEmployeeForm.control}
                                  name="firstName"
                                  render={({ field }) => (
                                    <FormItem>
                                      <FormLabel>First Name</FormLabel>
                                      <FormControl>
                                        <Input placeholder="Jane" {...field} />
                                      </FormControl>
                                      <FormMessage />
                                    </FormItem>
                                  )}
                                />
                                <FormField
                                  control={inviteEmployeeForm.control}
                                  name="lastName"
                                  render={({ field }) => (
                                    <FormItem>
                                      <FormLabel>Last Name</FormLabel>
                                      <FormControl>
                                        <Input placeholder="Smith" {...field} />
                                      </FormControl>
                                      <FormMessage />
                                    </FormItem>
                                  )}
                                />
                              </div>
                              <FormField
                                control={inviteEmployeeForm.control}
                                name="email"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Email Address</FormLabel>
                                    <FormControl>
                                      <Input type="email" placeholder="jane@example.com" {...field} />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                              <FormField
                                control={inviteEmployeeForm.control}
                                name="role"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Role</FormLabel>
                                    <Select onValueChange={field.onChange} defaultValue={field.value}>
                                      <FormControl>
                                        <SelectTrigger>
                                          <SelectValue placeholder="Select a role" />
                                        </SelectTrigger>
                                      </FormControl>
                                      <SelectContent>
                                        <SelectItem value="driver">Driver</SelectItem>
                                        <SelectItem value="admin">Administrator</SelectItem>
                                      </SelectContent>
                                    </Select>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                              <Button type="submit" className="w-full" disabled={inviteEmployeeMutation.isPending}>
                                {inviteEmployeeMutation.isPending ? (
                                  <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Sending Invitation...</>
                                ) : (
                                  <><Send className="w-4 h-4 mr-2" />Send Invitation</>
                                )}
                              </Button>
                            </form>
                          </Form>
                        </DialogContent>
                      </Dialog>
                      <Dialog open={isDriverDialogOpen} onOpenChange={setIsDriverDialogOpen}>
                        <DialogTrigger asChild>
                          <Button data-testid="button-add-driver">
                            <Plus className="w-4 h-4 mr-2" />
                            Add Driver
                          </Button>
                        </DialogTrigger>
                      <DialogContent className="sm:max-w-[600px]">
                        <DialogHeader>
                          <DialogTitle>
                            {editingDriver ? "Edit Driver Information" : "Add New Driver"}
                          </DialogTitle>
                        </DialogHeader>
                        <Form {...driverForm}>
                          <form onSubmit={driverForm.handleSubmit((data) => (editingDriver ? editDriverMutation : createDriverMutation).mutate(data))} className="space-y-4">
                            <div className="grid grid-cols-2 gap-4">
                              <FormField
                                control={driverForm.control}
                                name="firstName"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>First Name *</FormLabel>
                                    <FormControl>
                                      <Input {...field} placeholder="John" data-testid="input-driver-firstname" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />

                              <FormField
                                control={driverForm.control}
                                name="lastName"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Last Name *</FormLabel>
                                    <FormControl>
                                      <Input {...field} placeholder="Doe" data-testid="input-driver-lastname" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                              <FormField
                                control={driverForm.control}
                                name="email"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Email *</FormLabel>
                                    <FormControl>
                                      <Input {...field} type="email" placeholder="john.doe@example.com" data-testid="input-driver-email" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />

                              <FormField
                                control={driverForm.control}
                                name="phone"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Phone Number *</FormLabel>
                                    <FormControl>
                                      <Input {...field} placeholder="(555) 123-4567" data-testid="input-driver-phone" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                            </div>

                            <FormField
                              control={driverForm.control}
                              name="address"
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel>Home Address</FormLabel>
                                  <FormControl>
                                    <Input {...field} placeholder="123 Main St, Springfield, IL 62701" data-testid="input-driver-address" />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />

                            <div className="grid grid-cols-2 gap-4">
                              <FormField
                                control={driverForm.control}
                                name="licenseNumber"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Driver's License Number *</FormLabel>
                                    <FormControl>
                                      <Input {...field} placeholder="D123456789" data-testid="input-driver-license" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />

                              <FormField
                                control={driverForm.control}
                                name="licenseState"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>License State *</FormLabel>
                                    <FormControl>
                                      <Input {...field} placeholder="GA" data-testid="input-driver-license-state" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                              <FormField
                                control={driverForm.control}
                                name="licenseExpiryDate"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>License Expiry Date</FormLabel>
                                    <FormControl>
                                      <Input {...field} type="date" data-testid="input-driver-license-expiry" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />

                              <FormField
                                control={driverForm.control}
                                name="hireDate"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Hire Date</FormLabel>
                                    <FormControl>
                                      <Input {...field} type="date" data-testid="input-driver-hire-date" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                              <FormField
                                control={driverForm.control}
                                name="emergencyContactName"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Emergency Contact Name</FormLabel>
                                    <FormControl>
                                      <Input {...field} placeholder="Jane Doe" data-testid="input-driver-emergency-name" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />

                              <FormField
                                control={driverForm.control}
                                name="emergencyContactPhone"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Emergency Contact Phone</FormLabel>
                                    <FormControl>
                                      <Input {...field} placeholder="(555) 987-6543" data-testid="input-driver-emergency-phone" />
                                    </FormControl>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                            </div>

                            <div className="flex justify-end space-x-2">
                              <Button
                                type="button"
                                variant="outline"
                                onClick={() => {
                                  setIsDriverDialogOpen(false);
                                  setEditingDriver(null);
                                  driverForm.reset();
                                }}
                                data-testid="button-cancel-driver"
                              >
                                Cancel
                              </Button>
                              <Button 
                                type="submit" 
                                disabled={createDriverMutation.isPending || editDriverMutation.isPending}
                                data-testid="button-submit-driver"
                              >
                                {(createDriverMutation.isPending || editDriverMutation.isPending) ? "Saving..." : 
                                 editingDriver ? "Update Driver" : "Add Driver"}
                              </Button>
                            </div>
                          </form>
                        </Form>
                      </DialogContent>
                    </Dialog>
                  </div>
                  </div>
                </CardHeader>
                <CardContent>
                  {/* Active/Archived Tabs */}
                  <div className="flex items-center gap-2 mb-4 border-b pb-3">
                    <Button
                      variant={driverViewMode === 'active' ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => setDriverViewMode('active')}
                    >
                      Active Drivers ({Array.isArray(activeDrivers) ? activeDrivers.length : 0})
                    </Button>
                    <Button
                      variant={driverViewMode === 'archived' ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => setDriverViewMode('archived')}
                    >
                      <Archive className="w-4 h-4 mr-2" />
                      Archived ({Array.isArray(archivedDrivers) ? archivedDrivers.length : 0})
                    </Button>
                  </div>

                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Driver Name</TableHead>
                        <TableHead>Phone Number</TableHead>
                        <TableHead>License</TableHead>
                        {driverViewMode === 'active' && (
                          <>
                            <TableHead>Assigned Bus</TableHead>
                            <TableHead>Assigned Route</TableHead>
                          </>
                        )}
                        <TableHead>Status</TableHead>
                        <TableHead>Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {driverViewMode === 'active' ? (
                        Array.isArray(activeDrivers) && activeDrivers.length > 0 ? (
                        activeDrivers.map((driver: any) => {
                          const assignedBus = Array.isArray(buses) ? buses.find((b: any) => b.driverId === driver.id) : null;
                          // Q161: the shift route on duty, else every usual route (a driver may hold more than one, Q91).
                          const routeLabel = driverRouteLabel(driver, Array.isArray(routes) ? routes : []);
                          return (
                            <TableRow key={driver.id}>
                              <TableCell>
                                <div className="flex items-center space-x-3">
                                  <div className="w-8 h-8 bg-blue-100 rounded-full flex items-center justify-center">
                                    <Users className="w-4 h-4 text-blue-600" />
                                  </div>
                                  <div>
                                    <div className="font-medium" data-testid={`text-driver-name-${driver.id}`}>
                                      {driver.firstName} {driver.lastName}
                                    </div>
                                    <div className="text-sm text-gray-500">{driver.email}</div>
                                  </div>
                                </div>
                              </TableCell>
                              <TableCell data-testid={`text-driver-phone-${driver.id}`}>
                                {driver.phone || 'Not provided'}
                              </TableCell>
                              <TableCell>
                                <div className="text-sm">
                                  <div>{driver.licenseNumber || 'Not provided'}</div>
                                  <div className="text-gray-500">{driver.licenseState || ''}</div>
                                </div>
                              </TableCell>
                              <TableCell data-testid={`text-driver-bus-${driver.id}`}>
                                {assignedBus ? (
                                  <div className="flex items-center space-x-2">
                                    <Car className="w-4 h-4 text-blue-600" />
                                    <span>Bus #{assignedBus.busNumber}</span>
                                  </div>
                                ) : (
                                  <span className="text-gray-500">No assignment</span>
                                )}
                              </TableCell>
                              <TableCell data-testid={`text-driver-route-${driver.id}`}>
                                {/* Q415: branch on hasRoute, never on the display text */}
                                {routeLabel.hasRoute ? (
                                  <div className="flex items-center space-x-2">
                                    <RouteIcon className="w-4 h-4 text-green-600" />
                                    <span>{routeLabel.text}</span>
                                  </div>
                                ) : (
                                  <span className="text-gray-500">No route</span>
                                )}
                              </TableCell>
                              <TableCell>
                                <Badge variant={driver.isActive ? "default" : "secondary"} data-testid={`badge-driver-status-${driver.id}`}>
                                  {driver.isActive ? "Active" : "Inactive"}
                                </Badge>
                              </TableCell>
                              <TableCell>
                                <div className="flex items-center space-x-2">
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => {
                                      setEditingDriver(driver);
                                      driverForm.reset({
                                        firstName: driver.firstName || '',
                                        lastName: driver.lastName || '',
                                        email: driver.email || '',
                                        phone: driver.phone || '',
                                        address: driver.address || '',
                                        licenseNumber: driver.licenseNumber || '',
                                        licenseState: driver.licenseState || '',
                                        licenseExpiryDate: driver.licenseExpiryDate ? new Date(driver.licenseExpiryDate).toISOString().split('T')[0] : '',
                                        hireDate: driver.hireDate ? new Date(driver.hireDate).toISOString().split('T')[0] : '',
                                        emergencyContactName: driver.emergencyContactName || '',
                                        emergencyContactPhone: driver.emergencyContactPhone || '',
                                      });
                                      setIsDriverDialogOpen(true);
                                    }}
                                    data-testid={`button-edit-driver-${driver.id}`}
                                  >
                                    <Edit2 className="w-4 h-4" />
                                  </Button>
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => {
                                      setSelectedDriver(driver);
                                      setIsRouteAssignmentDialogOpen(true);
                                    }}
                                    data-testid={`button-assign-route-${driver.id}`}
                                    aria-label="Assign route"
                                    title="Assign route"
                                  >
                                    <RouteIcon className="w-4 h-4 mr-1" />
                                    Route
                                  </Button>
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => {
                                      setSelectedDriver(driver);
                                      busAssignmentForm.setValue("driverId", driver.id);
                                      setIsBusAssignmentDialogOpen(true);
                                    }}
                                    data-testid={`button-assign-bus-${driver.id}`}
                                    aria-label="Assign bus"
                                    title="Assign bus"
                                  >
                                    <Car className="w-4 h-4 mr-1" />
                                    Bus
                                  </Button>
                                  {driver.email && (
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      className="text-blue-600 hover:bg-blue-50"
                                      onClick={() => sendDriverInvitationMutation.mutate(driver.id)}
                                      disabled={sendDriverInvitationMutation.isPending}
                                      title="Send password setup invitation"
                                      data-testid={`button-send-invitation-${driver.id}`}
                                    >
                                      <Send className="w-4 h-4" />
                                    </Button>
                                  )}
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    className="text-red-600 hover:bg-red-50"
                                    onClick={() => {
                                      setDriverToDeactivate(driver);
                                      setIsDeactivateDriverDialogOpen(true);
                                    }}
                                    data-testid={`button-deactivate-driver-${driver.id}`}
                                  >
                                    <Archive className="w-4 h-4" />
                                  </Button>
                                </div>
                              </TableCell>
                            </TableRow>
                          );
                        })
                      ) : (
                        <TableRow>
                          <TableCell colSpan={7} className="text-center py-8">
                            <div className="flex flex-col items-center space-y-3">
                              <Users className="w-12 h-12 text-gray-400" />
                              <div>
                                <p className="text-lg font-medium text-gray-900">No active drivers</p>
                                <p className="text-gray-500">Add your first driver to get started</p>
                              </div>
                            </div>
                          </TableCell>
                        </TableRow>
                      )
                      ) : (
                        /* Archived Drivers View */
                        Array.isArray(archivedDrivers) && archivedDrivers.length > 0 ? (
                        archivedDrivers.map((driver: any) => (
                          <TableRow key={driver.id} className="bg-gray-50">
                            <TableCell>
                              <div className="flex items-center space-x-3">
                                <div className="w-8 h-8 bg-gray-200 rounded-full flex items-center justify-center">
                                  <Users className="w-4 h-4 text-gray-500" />
                                </div>
                                <div>
                                  <div className="font-medium text-gray-600">
                                    {driver.firstName} {driver.lastName}
                                  </div>
                                  <div className="text-sm text-gray-400">{driver.email}</div>
                                </div>
                              </div>
                            </TableCell>
                            <TableCell className="text-gray-500">
                              {driver.phone || 'Not provided'}
                            </TableCell>
                            <TableCell>
                              <div className="text-sm text-gray-500">
                                <div>{driver.licenseNumber || 'Not provided'}</div>
                                <div className="text-gray-400">{driver.licenseState || ''}</div>
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge variant="secondary" className="bg-gray-200 text-gray-600">
                                Archived
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <Button
                                variant="outline"
                                size="sm"
                                className="text-green-600 hover:bg-green-50"
                                onClick={() => reactivateDriverMutation.mutate(driver.id)}
                                disabled={reactivateDriverMutation.isPending}
                                data-testid={`button-reactivate-driver-${driver.id}`}
                              >
                                <RotateCcw className="w-4 h-4 mr-2" />
                                Reactivate
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={5} className="text-center py-8">
                            <div className="flex flex-col items-center space-y-3">
                              <Archive className="w-12 h-12 text-gray-400" />
                              <div>
                                <p className="text-lg font-medium text-gray-900">No archived drivers</p>
                                <p className="text-gray-500">Deactivated drivers will appear here</p>
                              </div>
                            </div>
                          </TableCell>
                        </TableRow>
                      )
                      )}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>

              {/* Driver Tasks Section */}
              <DriverTasksSection drivers={drivers} />

              {/* Deactivate Driver Confirmation Dialog */}
              <AlertDialog open={isDeactivateDriverDialogOpen} onOpenChange={setIsDeactivateDriverDialogOpen}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Archive Driver</AlertDialogTitle>
                    <AlertDialogDescription>
                      Are you sure you want to deactivate {driverToDeactivate?.firstName} {driverToDeactivate?.lastName}?
                      {driverToDeactivate && (
                        <div className="mt-2 p-3 bg-orange-50 rounded-md">
                          <div className="text-sm text-orange-800">
                            <strong>This action will:</strong><br />
                            • Remove the driver from active driver list<br />
                            • Clear their bus and route assignments<br />
                            • Set them to off-duty status<br />
                            • Move them to the Archive section
                          </div>
                        </div>
                      )}
                      <div className="mt-2 text-sm">
                        You can reactivate the driver later from the Archive section.
                      </div>
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <Button variant="outline" onClick={() => {
                      setIsDeactivateDriverDialogOpen(false);
                      setDriverToDeactivate(null);
                    }}>
                      Cancel
                    </Button>
                    <AlertDialogAction
                      onClick={() => {
                        if (driverToDeactivate) {
                          deactivateDriverMutation.mutate(driverToDeactivate.id);
                        }
                      }}
                      className="bg-orange-600 hover:bg-orange-700"
                      disabled={deactivateDriverMutation.isPending}
                      data-testid="button-confirm-deactivate-driver"
                    >
                      {deactivateDriverMutation.isPending ? "Archiving..." : "Archive Driver"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>

              {/* Team Members & Role Management */}
              <Card>
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <CardTitle className="flex items-center space-x-2">
                      <Shield className="w-5 h-5" />
                      <span>Team Members & Roles</span>
                    </CardTitle>
                  </div>
                  <CardDescription>
                    Manage user roles for all members in your company. Change roles between Parent, Driver, and Admin.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Name</TableHead>
                        <TableHead>Email</TableHead>
                        <TableHead>Current Role</TableHead>
                        <TableHead>Change Role</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {Array.isArray(companyUsers) && companyUsers.length > 0 ? (
                        companyUsers.map((member: any) => (
                          <TableRow key={member.id}>
                            <TableCell className="font-medium">
                              {member.firstName} {member.lastName}
                            </TableCell>
                            <TableCell>{member.email}</TableCell>
                            <TableCell>
                              <Badge variant={
                                isOfficeRole(member.role) ? 'default' :
                                member.role === 'master_admin' ? 'default' :
                                member.role === 'driver' ? 'secondary' : 'outline'
                              }>
                                {member.role === 'master_admin' ? 'Master Admin' :
                                 member.role === 'driver_admin' ? 'Driver + Admin' :
                                 member.role === 'admin' ? 'Admin' :
                                 member.role === 'driver' ? 'Driver' : 'Parent'}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              {member.role === 'master_admin' ? (
                                <span className="text-sm text-gray-400">Protected</span>
                              ) : member.id === user?.id ? (
                                // Q330: no dropdown on the caller's own row.
                                <span className="text-sm text-gray-500" data-testid="text-own-role">You can't change your own role</span>
                              ) : teamRoleChoices(user?.role, member.role) === null ? (
                                // Q482: a Driver + Admin can't change an administrator's role.
                                <span className="text-sm text-gray-500" data-testid="text-admin-only-role">Only an administrator can change this</span>
                              ) : (
                                <Select
                                  value={member.role}
                                  onValueChange={(newRole) => {
                                    if (newRole !== member.role) {
                                      changeRoleMutation.mutate({ userId: member.id, role: newRole });
                                    }
                                  }}
                                >
                                  <SelectTrigger className="w-[180px]">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {(teamRoleChoices(user?.role, member.role) ?? []).map((choice) => (
                                      <SelectItem key={choice.value} value={choice.value}>{choice.label}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              )}
                            </TableCell>
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={4} className="text-center text-gray-500 py-8">
                            No team members found.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* Active Drivers Tab */}
          <TabsContent value="active-drivers">
            <div className="space-y-6">
              {/* Active Drivers Header */}
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-2xl font-bold">On-Duty Drivers</h2>
                  <p className="text-gray-600">Real-time view of drivers currently on duty</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge 
                    variant="secondary" 
                    className={`${Array.isArray(onDutyDrivers) && onDutyDrivers.length > 0 ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-800'}`}
                  >
                    {Array.isArray(onDutyDrivers) ? onDutyDrivers.length : 0} Active
                  </Badge>
                </div>
              </div>

              {/* Active Drivers List */}
              {Array.isArray(onDutyDrivers) && onDutyDrivers.length > 0 ? (
                <div className="grid gap-6">
                  {onDutyDrivers.map((driver: any) => {
                    const dutyStartTime = driver.dutyStartTime ? new Date(driver.dutyStartTime) : null;
                    const hoursOnDuty = dutyStartTime 
                      ? Math.floor((new Date().getTime() - dutyStartTime.getTime()) / (1000 * 60 * 60))
                      : 0;
                    const minutesOnDuty = dutyStartTime 
                      ? Math.floor(((new Date().getTime() - dutyStartTime.getTime()) % (1000 * 60 * 60)) / (1000 * 60))
                      : 0;

                    return (
                      <Card key={driver.id} className="border-l-4 border-l-green-500">
                        <CardHeader className="pb-4">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center space-x-4">
                              <div className="w-12 h-12 bg-green-100 rounded-full flex items-center justify-center">
                                <User className="w-6 h-6 text-green-600" />
                              </div>
                              <div>
                                <h3 className="text-xl font-semibold">
                                  {driver.firstName} {driver.lastName}
                                </h3>
                                <div className="flex items-center space-x-4 text-sm text-gray-600">
                                  <span className="flex items-center">
                                    <Power className="w-4 h-4 mr-1 text-green-600" />
                                    On Duty
                                  </span>
                                  {dutyStartTime && (
                                    <span className="flex items-center">
                                      <Clock className="w-4 h-4 mr-1" />
                                      {hoursOnDuty}h {minutesOnDuty}m
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                            <Badge className="bg-green-100 text-green-800 border-green-300">
                              Available
                            </Badge>
                          </div>
                        </CardHeader>
                        <CardContent>
                          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
                            {/* Contact Information */}
                            <div className="space-y-2">
                              <h4 className="font-medium text-gray-900">Contact</h4>
                              <div className="space-y-1 text-sm">
                                {driver.phone && (
                                  <div className="flex items-center text-gray-600">
                                    <span className="w-16">Phone:</span>
                                    <span>{driver.phone}</span>
                                  </div>
                                )}
                                {driver.email && (
                                  <div className="flex items-center text-gray-600">
                                    <span className="w-16">Email:</span>
                                    <span>{driver.email}</span>
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* License Information */}
                            <div className="space-y-2">
                              <h4 className="font-medium text-gray-900">License</h4>
                              <div className="space-y-1 text-sm">
                                {driver.licenseNumber && (
                                  <div className="flex items-center text-gray-600">
                                    <span className="w-16">Number:</span>
                                    <span>{driver.licenseNumber}</span>
                                  </div>
                                )}
                                {driver.licenseState && (
                                  <div className="flex items-center text-gray-600">
                                    <span className="w-16">State:</span>
                                    <span>{driver.licenseState}</span>
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Emergency Contact */}
                            <div className="space-y-2">
                              <h4 className="font-medium text-gray-900">Emergency Contact</h4>
                              <div className="space-y-1 text-sm">
                                {driver.emergencyContactName && (
                                  <div className="flex items-center text-gray-600">
                                    <span className="w-16">Name:</span>
                                    <span>{driver.emergencyContactName}</span>
                                  </div>
                                )}
                                {driver.emergencyContactPhone && (
                                  <div className="flex items-center text-gray-600">
                                    <span className="w-16">Phone:</span>
                                    <span>{driver.emergencyContactPhone}</span>
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Assigned Bus */}
                            <div className="space-y-2">
                              <h4 className="font-medium text-gray-900 flex items-center gap-2">
                                <Car className="w-4 h-4 text-blue-600" />
                                Assigned Bus
                              </h4>
                              <div className="space-y-1 text-sm">
                                {(() => {
                                  const assignedBus = Array.isArray(buses) 
                                    ? buses.find((bus: any) => bus.driverId === driver.id) 
                                    : null;
                                  
                                  if (assignedBus) {
                                    return (
                                      <>
                                        <div className="flex items-center text-gray-600">
                                          <span className="w-16">Bus:</span>
                                          <span className="font-medium">#{assignedBus.busNumber}</span>
                                        </div>
                                        <div className="flex items-center text-gray-600">
                                          <span className="w-16">Vehicle:</span>
                                          <span>{assignedBus.make} {assignedBus.model}</span>
                                        </div>
                                        <div className="flex items-center text-gray-600">
                                          <span className="w-16">Status:</span>
                                          <Badge 
                                            variant="secondary" 
                                            className={`text-xs ${
                                              assignedBus.status === 'available' ? 'bg-green-100 text-green-800' :
                                              assignedBus.status === 'on_route' ? 'bg-blue-100 text-blue-800' :
                                              assignedBus.status === 'maintenance' ? 'bg-red-100 text-red-800' :
                                              'bg-gray-100 text-gray-800'
                                            }`}
                                          >
                                            {assignedBus.status === 'on_route' ? 'Active' : 
                                             assignedBus.status === 'available' ? 'Available' :
                                             assignedBus.status === 'maintenance' ? 'Maintenance' : 
                                             assignedBus.status}
                                          </Badge>
                                        </div>
                                        <div className="flex items-center text-gray-600">
                                          <span className="w-16">Fuel:</span>
                                          <span>{assignedBus.fuelLevel || 'Unknown'}</span>
                                        </div>
                                      </>
                                    );
                                  } else {
                                    return (
                                      <div className="text-gray-500 text-xs">
                                        No bus assigned
                                      </div>
                                    );
                                  }
                                })()}
                              </div>
                            </div>

                            {/* Employment Info */}
                            <div className="space-y-2">
                              <h4 className="font-medium text-gray-900">Employment</h4>
                              <div className="space-y-1 text-sm">
                                {driver.hireDate && (
                                  <div className="flex items-center text-gray-600">
                                    <span className="w-16">Hired:</span>
                                    <span>{formatStoredDate(driver.hireDate)}</span>
                                  </div>
                                )}
                                {dutyStartTime && (
                                  <div className="flex items-center text-gray-600">
                                    <span className="w-16">On Duty:</span>
                                    <span>{dutyStartTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Action Buttons */}
                          <div className="flex items-center space-x-2 mt-6 pt-4 border-t">
                            <Button 
                              variant="outline" 
                              size="sm"
                              onClick={() => {
                                toast({
                                  title: "Feature Coming Soon",
                                  description: "Driver communication features will be available soon",
                                });
                              }}
                              data-testid={`button-contact-driver-${driver.id}`}
                            >
                              <MessageSquare className="w-4 h-4 mr-2" />
                              Contact
                            </Button>
                            <Button 
                              variant="outline" 
                              size="sm"
                              onClick={() => {
                                toast({
                                  title: "Feature Coming Soon",
                                  description: "Live location tracking will be available soon",
                                });
                              }}
                              data-testid={`button-track-driver-${driver.id}`}
                            >
                              <MapPin className="w-4 h-4 mr-2" />
                              Track Location
                            </Button>
                            <Button 
                              variant="outline" 
                              size="sm"
                              onClick={() => {
                                setEditingDriver(driver);
                                setIsDriverDialogOpen(true);
                              }}
                              data-testid={`button-edit-driver-${driver.id}`}
                            >
                              <Edit2 className="w-4 h-4 mr-2" />
                              Edit Details
                            </Button>
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              ) : (
                <Card>
                  <CardContent className="flex flex-col items-center justify-center py-12">
                    <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mb-4">
                      <Users className="w-8 h-8 text-gray-400" />
                    </div>
                    <h3 className="text-lg font-medium text-gray-900 mb-2">No Drivers On Duty</h3>
                    <p className="text-gray-500 text-center max-w-md">
                      There are currently no drivers on duty. Drivers can mark themselves as on duty from their dashboard to appear here.
                    </p>
                  </CardContent>
                </Card>
              )}
            </div>
          </TabsContent>

          {/* Active Buses Tab */}
          <TabsContent value="active-buses">
            <div className="space-y-6">
              {/* Active Buses Header */}
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-2xl font-bold">Active Bus Fleet</h2>
                  <p className="text-gray-600">Real-time view of buses currently assigned to drivers</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge 
                    variant="secondary" 
                    className={`${Array.isArray(buses) && buses.filter((bus: any) => bus.driverId).length > 0 ? 'bg-blue-100 text-blue-800' : 'bg-gray-100 text-gray-800'}`}
                  >
                    {Array.isArray(buses) ? buses.filter((bus: any) => bus.driverId).length : 0} Assigned
                  </Badge>
                </div>
              </div>

              {/* Active Buses List */}
              {Array.isArray(buses) && buses.filter((bus: any) => bus.driverId).length > 0 ? (
                <div className="grid gap-6">
                  {buses
                    .filter((bus: any) => bus.driverId) // Only show buses with assigned drivers
                    .map((bus: any) => {
                      const assignedDriver = Array.isArray(drivers) 
                        ? drivers.find((driver: any) => driver.id === bus.driverId) 
                        : null;
                      
                      const assignedRoute = Array.isArray(routes)
                        ? routes.find((route: any) => route.driverId === bus.driverId)
                        : null;

                      return (
                        <Card key={bus.id} className="border-l-4 border-l-blue-500">
                          <CardHeader className="pb-4">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center space-x-4">
                                <div className="w-12 h-12 bg-blue-100 rounded-full flex items-center justify-center">
                                  <Car className="w-6 h-6 text-blue-600" />
                                </div>
                                <div>
                                  <h3 className="text-xl font-semibold">
                                    Bus #{bus.busNumber}
                                  </h3>
                                  <div className="flex items-center space-x-4 text-sm text-gray-600">
                                    <span>{bus.make} {bus.model} ({bus.year})</span>
                                    <span className="flex items-center">
                                      <Users className="w-4 h-4 mr-1" />
                                      {bus.capacity} seats
                                    </span>
                                  </div>
                                </div>
                              </div>
                              <Badge 
                                className={`${
                                  bus.status === 'available' ? 'bg-green-100 text-green-800' :
                                  bus.status === 'on_route' ? 'bg-blue-100 text-blue-800' :
                                  bus.status === 'maintenance' ? 'bg-red-100 text-red-800' :
                                  'bg-gray-100 text-gray-800'
                                }`}
                              >
                                {bus.status === 'on_route' ? 'On Route' : 
                                 bus.status === 'available' ? 'Available' :
                                 bus.status === 'maintenance' ? 'Maintenance' : 
                                 bus.status}
                              </Badge>
                            </div>
                          </CardHeader>
                          <CardContent>
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                              {/* Driver Information */}
                              <div className="space-y-2">
                                <h4 className="font-medium text-gray-900 flex items-center gap-2">
                                  <User className="w-4 h-4" />
                                  Assigned Driver
                                </h4>
                                <div className="space-y-1 text-sm">
                                  {assignedDriver ? (
                                    <>
                                      <div className="flex items-center text-gray-600">
                                        <span className="w-16">Name:</span>
                                        <span className="font-medium">{assignedDriver.firstName} {assignedDriver.lastName}</span>
                                      </div>
                                      <div className="flex items-center text-gray-600">
                                        <span className="w-16">Phone:</span>
                                        <span>{assignedDriver.phone || 'N/A'}</span>
                                      </div>
                                      <div className="flex items-center text-gray-600">
                                        <span className="w-16">Status:</span>
                                        <Badge 
                                          variant="secondary" 
                                          className={`text-xs ${assignedDriver.isOnDuty ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-800'}`}
                                        >
                                          {assignedDriver.isOnDuty ? 'On Duty' : 'Off Duty'}
                                        </Badge>
                                      </div>
                                    </>
                                  ) : (
                                    <div className="text-gray-500 text-xs">
                                      No driver information
                                    </div>
                                  )}
                                </div>
                              </div>

                              {/* Vehicle Details */}
                              <div className="space-y-2">
                                <h4 className="font-medium text-gray-900">Vehicle Details</h4>
                                <div className="space-y-1 text-sm">
                                  <div className="flex items-center text-gray-600">
                                    <span className="w-16">License:</span>
                                    <span>{bus.licensePlate || 'N/A'}</span>
                                  </div>
                                  <div className="flex items-center text-gray-600">
                                    <span className="w-16">Mileage:</span>
                                    <span>{bus.mileage ? `${bus.mileage.toLocaleString()} mi` : 'N/A'}</span>
                                  </div>
                                  <div className="flex items-center text-gray-600">
                                    <span className="w-16">Fuel:</span>
                                    <span className="flex items-center gap-1">
                                      <span>{bus.fuelLevel || 'Unknown'}</span>
                                      {bus.fuelLevel && (
                                        <div className={`w-2 h-2 rounded-full ${
                                          bus.fuelLevel === 'F' ? 'bg-green-500' :
                                          bus.fuelLevel === '¾' || bus.fuelLevel === '3/4' ? 'bg-green-400' :
                                          bus.fuelLevel === '½' || bus.fuelLevel === '1/2' ? 'bg-yellow-500' :
                                          bus.fuelLevel === '¼' || bus.fuelLevel === '1/4' ? 'bg-orange-500' :
                                          bus.fuelLevel === 'E' ? 'bg-red-500' :
                                          'bg-gray-400'
                                        }`} />
                                      )}
                                    </span>
                                  </div>
                                </div>
                              </div>

                              {/* Route Assignment */}
                              <div className="space-y-2">
                                <h4 className="font-medium text-gray-900 flex items-center gap-2">
                                  <RouteIcon className="w-4 h-4" />
                                  Assigned Route
                                </h4>
                                <div className="space-y-1 text-sm">
                                  {assignedRoute ? (
                                    <>
                                      <div className="flex items-center text-gray-600">
                                        <span className="w-16">Route:</span>
                                        <span className="font-medium">{assignedRoute.name}</span>
                                      </div>
                                      <div className="flex items-center text-gray-600">
                                        <span className="w-16">Status:</span>
                                        <Badge 
                                          variant="secondary" 
                                          className={`text-xs ${assignedRoute.isActive === false ? 'bg-gray-100 text-gray-800' : 'bg-green-100 text-green-800'}`}
                                        >
                                          {assignedRoute.isActive === false ? 'Archived' : 'Active'}
                                        </Badge>
                                      </div>
                                      {assignedRoute.estimatedDuration && (
                                        <div className="flex items-center text-gray-600">
                                          <span className="w-16">Duration:</span>
                                          <span>{Math.floor(assignedRoute.estimatedDuration / 60)}h {assignedRoute.estimatedDuration % 60}m</span>
                                        </div>
                                      )}
                                    </>
                                  ) : (
                                    <div className="text-gray-500 text-xs">
                                      No route assigned
                                    </div>
                                  )}
                                </div>
                              </div>

                              {/* Actions */}
                              <div className="space-y-2">
                                <h4 className="font-medium text-gray-900">Actions</h4>
                                <div className="space-y-2">
                                  <Button 
                                    variant="outline" 
                                    size="sm"
                                    className="w-full text-left justify-start"
                                    onClick={() => handleEditBus(bus)}
                                    data-testid={`button-edit-bus-${bus.id}`}
                                  >
                                    <Edit2 className="w-4 h-4 mr-2" />
                                    Edit Bus
                                  </Button>
                                  <Button 
                                    variant="outline" 
                                    size="sm"
                                    className="w-full text-left justify-start"
                                    onClick={() => {
                                      toast({
                                        title: "Feature Coming Soon",
                                        description: "Live bus tracking will be available soon",
                                      });
                                    }}
                                    data-testid={`button-track-bus-${bus.id}`}
                                  >
                                    <MapPin className="w-4 h-4 mr-2" />
                                    Track Bus
                                  </Button>
                                </div>
                              </div>
                            </div>
                          </CardContent>
                        </Card>
                      );
                    })}
                </div>
              ) : (
                <Card>
                  <CardContent className="flex flex-col items-center justify-center py-12">
                    <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mb-4">
                      <Car className="w-8 h-8 text-gray-400" />
                    </div>
                    <h3 className="text-lg font-medium text-gray-900 mb-2">No Active Buses</h3>
                    <p className="text-gray-500 text-center max-w-md">
                      There are currently no buses assigned to drivers. Use the bus assignment feature in the Drivers tab to assign buses to drivers.
                    </p>
                  </CardContent>
                </Card>
              )}
            </div>
          </TabsContent>

          <TabsContent value="attendance">
            <ReportedAbsences />
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Users className="w-6 h-6" />
                  Student Attendance
                </CardTitle>
                <CardDescription>
                  View today's student attendance records marked by drivers
                </CardDescription>
              </CardHeader>
              <CardContent>
                {Array.isArray(attendanceData) && attendanceData.length > 0 ? (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                      <Card>
                        <CardContent className="p-4">
                          <div className="flex items-center justify-between">
                            <div>
                              <p className="text-sm font-medium text-gray-600">Total Records</p>
                              <p className="text-2xl font-bold text-gray-900" data-testid="text-attendance-total">
                                AM {attendanceCounts.am.total} <span className="text-gray-400">·</span> PM {attendanceCounts.pm.total}
                              </p>
                            </div>
                            <Users className="w-8 h-8 text-blue-500" />
                          </div>
                        </CardContent>
                      </Card>
                      <Card>
                        <CardContent className="p-4">
                          <div className="flex items-center justify-between">
                            <div>
                              <p className="text-sm font-medium text-gray-600">Present Students</p>
                              <p className="text-2xl font-bold text-green-600" data-testid="text-attendance-present">
                                AM {attendanceCounts.am.present} <span className="text-gray-400">·</span> PM {attendanceCounts.pm.present}
                              </p>
                            </div>
                            <CheckCircle className="w-8 h-8 text-green-500" />
                          </div>
                        </CardContent>
                      </Card>
                      <Card>
                        <CardContent className="p-4">
                          <div className="flex items-center justify-between">
                            <div>
                              <p className="text-sm font-medium text-gray-600">Absent Students</p>
                              <p className="text-2xl font-bold text-blue-600" data-testid="text-attendance-absent">
                                AM {attendanceCounts.am.absent} <span className="text-gray-400">·</span> PM {attendanceCounts.pm.absent}
                              </p>
                            </div>
                            <X className="w-8 h-8 text-blue-500" />
                          </div>
                        </CardContent>
                      </Card>
                    </div>

                    {/* Filters */}
                    <div className="flex flex-wrap gap-3 p-4 bg-gray-50 rounded-lg border">
                      <div className="flex items-center gap-2">
                        <Label className="text-sm font-medium whitespace-nowrap">Status:</Label>
                        <Select value={attendanceStatusFilter} onValueChange={setAttendanceStatusFilter}>
                          <SelectTrigger className="w-[130px] h-9">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">All</SelectItem>
                            <SelectItem value="present">Present</SelectItem>
                            <SelectItem value="absent">Absent</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="flex items-center gap-2">
                        <Label className="text-sm font-medium whitespace-nowrap">Run:</Label>
                        <Select value={attendanceRunFilter} onValueChange={setAttendanceRunFilter}>
                          <SelectTrigger className="w-[110px] h-9" data-testid="select-attendance-run">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">All</SelectItem>
                            <SelectItem value="am">AM</SelectItem>
                            <SelectItem value="pm">PM</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="flex items-center gap-2">
                        <Label className="text-sm font-medium whitespace-nowrap">Route:</Label>
                        <Select value={attendanceRouteFilter} onValueChange={setAttendanceRouteFilter}>
                          <SelectTrigger className="w-[160px] h-9">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">All Routes</SelectItem>
                            {Array.isArray(routes) && routes.map((route: any) => (
                              <SelectItem key={route.id} value={route.id}>{route.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="flex items-center gap-2">
                        <Label className="text-sm font-medium whitespace-nowrap">Driver:</Label>
                        <Select value={attendanceDriverFilter} onValueChange={setAttendanceDriverFilter}>
                          <SelectTrigger className="w-[170px] h-9">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">All Drivers</SelectItem>
                            {Array.isArray(drivers) && drivers.map((driver: any) => (
                              <SelectItem key={driver.id} value={driver.id}>
                                {driver.firstName} {driver.lastName}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="flex items-center gap-2">
                        <Label className="text-sm font-medium whitespace-nowrap">Search:</Label>
                        <Input
                          placeholder="Student name..."
                          value={attendanceSearchFilter}
                          onChange={(e) => setAttendanceSearchFilter(e.target.value)}
                          className="w-[170px] h-9"
                        />
                      </div>
                    </div>

                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Student</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Run</TableHead>
                          <TableHead>Route</TableHead>
                          <TableHead>Driver</TableHead>
                          <TableHead>Time Recorded</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {attendanceData
                          .filter((record: any) => {
                            if (attendanceStatusFilter !== 'all' && record.status !== attendanceStatusFilter) return false;
                            if (attendanceRunFilter !== 'all' && rowRun(record) !== attendanceRunFilter) return false;
                            if (attendanceRouteFilter !== 'all' && record.routeId !== attendanceRouteFilter) return false;
                            if (attendanceDriverFilter !== 'all' && record.driverId !== attendanceDriverFilter) return false;
                            if (attendanceSearchFilter) {
                              const student = Array.isArray(students) ? students.find((s: any) => s.id === record.studentId) : null;
                              const name = student ? `${student.firstName} ${student.lastName}`.toLowerCase() : '';
                              if (!name.includes(attendanceSearchFilter.toLowerCase())) return false;
                            }
                            return true;
                          })
                          .map((record: any) => {
                          const student = Array.isArray(students) ? students.find((s: any) => s.id === record.studentId) : null;
                          // Get driver from attendance record's driverId field
                          const driver = Array.isArray(drivers) ? drivers.find((d: any) => d.id === record.driverId) : null;
                          
                          return (
                            <TableRow key={record.id}>
                              <TableCell>
                                <div className="flex items-center space-x-3">
                                  <div className="w-8 h-8 bg-purple-100 rounded-full flex items-center justify-center">
                                    <User className="w-4 h-4 text-purple-600" />
                                  </div>
                                  <div>
                                    <div className="font-medium">
                                      {student ? `${student.firstName} ${student.lastName}` : 'Unknown Student'}
                                    </div>
                                    <div className="text-sm text-gray-500">
                                      {student?.grade ? `Grade ${student.grade}` : 'No grade info'}
                                    </div>
                                  </div>
                                </div>
                              </TableCell>
                              <TableCell>
                                <Badge 
                                  variant={record.status === 'present' ? 'default' : 'secondary'}
                                  className={
                                    record.status === 'present' 
                                      ? 'bg-green-100 text-green-800 hover:bg-green-200' 
                                      : 'bg-blue-100 text-blue-800 hover:bg-blue-200'
                                  }
                                >
                                  {record.status === 'present' ? (
                                    <div className="flex items-center">
                                      <CheckCircle className="w-3 h-3 mr-1" />
                                      Present
                                    </div>
                                  ) : (
                                    <div className="flex items-center">
                                      <X className="w-3 h-3 mr-1" />
                                      Absent
                                    </div>
                                  )}
                                </Badge>
                              </TableCell>
                              <TableCell data-testid={`text-attendance-run-${record.id}`}>
                                <Badge variant="outline">{rowRun(record) === 'pm' ? 'PM' : 'AM'}</Badge>
                              </TableCell>
                              <TableCell>
                                <div className="flex items-center space-x-2">
                                  <RouteIcon className="w-4 h-4 text-green-600" />
                                  <span>{!record.routeId ? 'Unknown Route' : routeListsLoaded ? routeDisplayName(record.routeId) : 'Loading...'}</span>
                                </div>
                              </TableCell>
                              <TableCell>
                                {driver ? (
                                  <div className="flex items-center space-x-2">
                                    <User className="w-4 h-4 text-blue-600" />
                                    <div>
                                      <div className="font-medium">
                                        {driver.firstName} {driver.lastName}
                                      </div>
                                      <div className="text-xs text-gray-500">
                                        {driver.isOnDuty ? (
                                          <span className="text-green-600">On Duty</span>
                                        ) : (
                                          <span className="text-gray-500">Off Duty</span>
                                        )}
                                        {driver.dutyStartTime && driver.isOnDuty && (
                                          <span className="ml-1">
                                            since {new Date(driver.dutyStartTime).toLocaleTimeString([], { 
                                              hour: '2-digit', 
                                              minute: '2-digit' 
                                            })}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                ) : (
                                  <div className="flex items-center space-x-2">
                                    <User className="w-4 h-4 text-gray-400" />
                                    <span className="text-gray-500">No driver assigned</span>
                                  </div>
                                )}
                              </TableCell>
                              <TableCell>
                                <div className="text-sm">
                                  {new Date(record.attendanceDate).toLocaleTimeString([], { 
                                    hour: '2-digit', 
                                    minute: '2-digit' 
                                  })}
                                </div>
                                <div className="text-xs text-gray-500">
                                  {new Date(record.attendanceDate).toLocaleDateString()}
                                </div>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                ) : (
                  <Card>
                    <CardContent className="flex flex-col items-center justify-center py-12">
                      <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mb-4">
                        <Users className="w-8 h-8 text-gray-400" />
                      </div>
                      <h3 className="text-lg font-medium text-gray-900 mb-2">No Attendance Records</h3>
                      <p className="text-gray-500 text-center max-w-md">
                        No student attendance has been recorded today. Drivers can mark attendance from their Routes tab once they're on duty and have selected their route.
                      </p>
                    </CardContent>
                  </Card>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="reports">
            {/* Q393r2: Trip records | Journeys */}
            <div className="mb-4 inline-flex rounded-md border p-1 print:hidden" role="group" data-testid="switch-reports-view">
              <Button size="sm" variant={reportsView === "trips" ? "default" : "ghost"} onClick={() => setReportsView("trips")} data-testid="button-reports-trips">
                Trip records
              </Button>
              <Button size="sm" variant={reportsView === "journeys" ? "default" : "ghost"} onClick={() => setReportsView("journeys")} data-testid="button-reports-journeys">
                Journeys
              </Button>
            </div>
            {reportsView === "trips" ? <TripRecords /> : <JourneyReports />}
          </TabsContent>

          {/* Shift Reports Tab */}
          <TabsContent value="shift-reports">
            <ShiftReports />
          </TabsContent>

          {/* Notifications Tab */}
          <TabsContent value="notifications">
            <NotificationsTab routes={routes} buses={buses} />
          </TabsContent>

          {user?.role === "master_admin" && (
            <TabsContent value="master-admin">
              <MasterAdminPanel />
            </TabsContent>
          )}
        </Tabs>
      </div>

      {/* Edit Route Dialog */}
      <Dialog open={isEditRouteDialogOpen} onOpenChange={setIsEditRouteDialogOpen}>
        <DialogContent className="sm:max-w-[600px] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit Route</DialogTitle>
            <DialogDescription>
              Update the route information and bus assignment.
            </DialogDescription>
          </DialogHeader>
          <Form {...editRouteForm}>
            <form onSubmit={editRouteForm.handleSubmit((data) => {
              if (editingRoute) {
                editRouteMutation.mutate({ ...data, id: editingRoute.id });
              }
            })} className="space-y-6">
              <div className="grid grid-cols-2 gap-4">
                <FormField
                  control={editRouteForm.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Route Name *</FormLabel>
                      <FormControl>
                        <Input {...field} placeholder="e.g. Morning Route A" data-testid="edit-input-route-name" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={editRouteForm.control}
                  name="busNumber"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Assigned Bus</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value || 'unassigned'}>
                        <FormControl>
                          <SelectTrigger data-testid="edit-select-bus-number">
                            <SelectValue placeholder="Select a bus" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="unassigned">Unassigned</SelectItem>
                          {Array.isArray(buses) && buses.map((bus: any) => (
                            <SelectItem key={bus.id} value={bus.busNumber}>
                              Bus #{bus.busNumber} - {bus.make} {bus.model}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={editRouteForm.control}
                name="description"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Description</FormLabel>
                    <FormControl>
                      <Textarea 
                        {...field} 
                        placeholder="Optional route description..."
                        className="min-h-[100px]"
                        data-testid="edit-textarea-description" 
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Q368: the route's saved stops, read-only (edit / delete /
                  reorder is a later item). */}
              {editingRoute && (
                <div className="space-y-3" data-testid="section-saved-stops">
                  <div className="flex items-center gap-2">
                    <MapPin className="w-5 h-5 text-orange-600" />
                    <h4 className="text-lg font-medium">Saved stops</h4>
                  </div>
                  <Card>
                    <CardContent className="p-4">
                      {Array.isArray(routeStopsData) && routeStopsData.length > 0 ? (
                        <ol className="space-y-2">
                          {[...(routeStopsData as any[])]
                            .sort((a, b) => (Number(a?.order) || 0) - (Number(b?.order) || 0))
                            .map((stop: any, index: number) => (
                              <li key={stop.id} className="flex items-start gap-3 p-2 rounded-lg border bg-gray-50" data-testid={`saved-stop-${stop.id}`}>
                                <span className="flex items-center justify-center w-7 h-7 shrink-0 bg-orange-600 text-white rounded-full text-sm font-medium">
                                  {/* Q361b: numbered by list position, so a gap after a failed stop doesn't show */}
                                  {index + 1}
                                </span>
                                <div className="flex-1 min-w-0">
                                  <div className="font-medium">{stop.name}</div>
                                  <div className="text-sm text-gray-600">{stop.address}</div>
                                </div>
                                <span className="text-sm text-gray-600 shrink-0">{stop.scheduledTime || "—"}</span>
                              </li>
                            ))}
                        </ol>
                      ) : (
                        <p className="text-sm text-gray-500">No stops saved yet</p>
                      )}
                    </CardContent>
                  </Card>
                </div>
              )}

              {/* Current Schools Section */}
              {editingRoute && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <GraduationCap className="w-5 h-5 text-blue-600" />
                      <h4 className="text-lg font-medium">Schools Active on This Route</h4>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="text-green-600 border-green-200 hover:bg-green-50 hover:border-green-300"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        // Mark that we want to add school to current route
                        setAddSchoolToCurrentRoute(true);
                        // Open the Add New School dialog
                        setIsAddSchoolDialogOpen(true);
                      }}
                      data-testid="button-quick-add-school"
                    >
                      <Plus className="w-4 h-4 mr-1" />
                      Add School
                    </Button>
                  </div>
                  {/* Q389: school names and counts only, never student names; no button, no block */}
                  {editRouteOffCount > 0 && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="text-route-off-school-warning">
                      {editRouteOffCount} {editRouteOffCount === 1 ? "student on this route goes" : "students on this route go"} to a school that isn't on it:{" "}
                      {editRouteOffSchools.map((s) => `${s.name} (${s.count})`).join(", ")}. Add the school to the route, or change the students' route.
                    </div>
                  )}
                  <Card>
                    <CardContent className="p-4">
                      {routeSchools && Array.isArray(routeSchools) && routeSchools.length > 0 ? (
                        <div className="space-y-3">
                          {routeSchools.map((school: any, index: number) => (
                            <div key={school.id} className="flex items-center justify-between p-3 bg-blue-50 rounded-lg border border-blue-200">
                              <div className="flex items-center gap-3">
                                <div className="flex items-center justify-center w-8 h-8 bg-blue-600 text-white rounded-full text-sm font-medium">
                                  {index + 1}
                                </div>
                                <GraduationCap className="w-6 h-6 text-blue-600" />
                                <div>
                                  <div className="font-medium text-blue-900">{school.name}</div>
                                  <div className="text-sm text-blue-700">{school.address}</div>
                                </div>
                              </div>
                              <div className="flex items-center gap-1">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => moveSchoolUp(school.id, index)}
                                  disabled={index === 0}
                                  className="text-gray-500 hover:text-gray-700 hover:bg-gray-100"
                                  data-testid={`button-move-up-${school.id}`}
                                >
                                  <ChevronUp className="w-4 h-4" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => moveSchoolDown(school.id, index)}
                                  disabled={index === routeSchools.length - 1}
                                  className="text-gray-500 hover:text-gray-700 hover:bg-gray-100"
                                  data-testid={`button-move-down-${school.id}`}
                                >
                                  <ChevronDown className="w-4 h-4" />
                                </Button>
                              </div>
                            </div>
                          ))}
                          
                          {/* Add new school to route */}
                          <div id="add-school-section" className="border-t pt-3">
                            <div className="flex items-center gap-2 mb-2">
                              <Plus className="w-4 h-4 text-green-600" />
                              <span className="text-sm font-medium text-gray-700">Add School to Route</span>
                            </div>
                            <div className="flex gap-2">
                              <Select value={selectedSchoolForRoute} onValueChange={setSelectedSchoolForRoute}>
                                <SelectTrigger className="flex-1" data-testid="select-school-for-route">
                                  <SelectValue placeholder="Select a school to add" />
                                </SelectTrigger>
                                <SelectContent>
                                  {Array.isArray(schools) && schools
                                    .filter((school: any) => !routeSchools.find((rs: any) => rs.id === school.id))
                                    .map((school: any) => (
                                    <SelectItem key={school.id} value={school.id}>
                                      {school.name} - {school.address}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <Button
                                size="sm"
                                onClick={() => {
                                  if (selectedSchoolForRoute) {
                                    addSchoolToRouteMutation.mutate({
                                      routeId: editingRoute.id,
                                      schoolId: selectedSchoolForRoute
                                    });
                                  }
                                }}
                                disabled={!selectedSchoolForRoute || addSchoolToRouteMutation.isPending}
                                data-testid="button-add-school-to-route"
                              >
                                {addSchoolToRouteMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                              </Button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="text-center py-6 text-gray-500">
                          <GraduationCap className="w-12 h-12 mx-auto mb-3 text-gray-300" />
                          <p>No schools currently assigned to this route</p>
                          <div className="mt-4">
                            <div className="flex items-center gap-2 mb-2 justify-center">
                              <Plus className="w-4 h-4 text-green-600" />
                              <span className="text-sm font-medium text-gray-700">Add First School</span>
                            </div>
                            <div id="add-school-section" className="flex gap-2 max-w-md mx-auto">
                              <Select value={selectedSchoolForRoute} onValueChange={setSelectedSchoolForRoute}>
                                <SelectTrigger className="flex-1" data-testid="select-first-school-for-route">
                                  <SelectValue placeholder="Select a school" />
                                </SelectTrigger>
                                <SelectContent>
                                  {Array.isArray(schools) && schools.map((school: any) => (
                                    <SelectItem key={school.id} value={school.id}>
                                      {school.name} - {school.address}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <Button
                                size="sm"
                                onClick={() => {
                                  if (selectedSchoolForRoute) {
                                    addSchoolToRouteMutation.mutate({
                                      routeId: editingRoute.id,
                                      schoolId: selectedSchoolForRoute
                                    });
                                  }
                                }}
                                disabled={!selectedSchoolForRoute || addSchoolToRouteMutation.isPending}
                                data-testid="button-add-first-school-to-route"
                              >
                                {addSchoolToRouteMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                              </Button>
                            </div>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  {/* Route Stops Section */}
                  <div className="space-y-3 mt-6">
                    <div className="flex items-center gap-2">
                      <MapPin className="w-5 h-5 text-green-600" />
                      <h4 className="text-lg font-medium">Route Stops</h4>
                    </div>
                    <Card>
                      <CardContent className="p-4">
                        {routeSchools && Array.isArray(routeSchools) && routeSchools.length > 0 ? (
                          <div className="space-y-3">
                            <p className="text-sm text-gray-600 mb-4">
                              Each school serves as one stop on this route. Total: {routeSchools.length} stop{routeSchools.length !== 1 ? 's' : ''}
                            </p>
                            {routeSchools.map((school: any, index: number) => (
                              <div key={school.id} className="flex items-center gap-3 p-3 bg-blue-50 rounded-lg border border-blue-200">
                                <div className="flex items-center justify-center w-8 h-8 bg-blue-100 text-blue-800 rounded-full text-sm font-medium">
                                  {index + 1}
                                </div>
                                <div className="flex items-center gap-3 flex-1">
                                  <GraduationCap className="w-6 h-6 text-blue-600" />
                                  <div>
                                    <div className="font-medium text-blue-900">{school.name}</div>
                                    <div className="text-sm text-blue-700">{school.address}</div>
                                  </div>
                                </div>
                                <div className="flex items-center gap-2">
                                  <Badge variant="secondary" className="text-xs">
                                    Stop {index + 1}
                                  </Badge>
                                  <div className="flex flex-col gap-1">
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      className="h-6 w-6 p-0"
                                      onClick={() => moveSchoolUp(school.id, index)}
                                      disabled={index === 0}
                                      data-testid={`button-move-up-${school.id}`}
                                    >
                                      <ChevronUp className="w-3 h-3" />
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      className="h-6 w-6 p-0"
                                      onClick={() => moveSchoolDown(school.id, index)}
                                      disabled={index === routeSchools.length - 1}
                                      data-testid={`button-move-down-${school.id}`}
                                    >
                                      <ChevronDown className="w-3 h-3" />
                                    </Button>
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="text-center py-6 text-gray-500">
                            <MapPin className="w-12 h-12 mx-auto mb-3 text-gray-300" />
                            <p>No stops on this route</p>
                            <p className="text-sm text-gray-400">Add schools to create stops for this route</p>
                          </div>
                        )}
                      </CardContent>
                    </Card>
                    
                    {/* Duration Calculation Section */}
                    <div className="mt-4 p-4 bg-gray-50 rounded-lg border border-gray-200">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Clock className="w-5 h-5 text-gray-600" />
                          <div>
                            <h4 className="text-sm font-medium text-gray-700">Route Duration</h4>
                            <p className="text-xs text-gray-500">
                              {(editDuration ?? editingRoute.estimatedDuration) ?
                                `${editDuration !== null ? "Calculated" : "Current"}: ${formatDuration(editDuration ?? editingRoute.estimatedDuration)}` :
                                "Not calculated yet"}
                            </p>
                            {editDuration !== null && (
                              <p className="text-xs text-amber-700" data-testid="text-duration-not-saved">Not saved yet: tap Update Route to keep it</p>
                            )}
                          </div>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => calculateRouteDurationFromStops(editingRoute.id)}
                          disabled={isCalculatingDuration}
                          className="text-blue-600 border-blue-200 hover:bg-blue-50 hover:border-blue-300"
                          data-testid="button-calculate-duration"
                        >
                          {isCalculatingDuration ? (
                            <>
                              <Loader2 className="w-4 h-4 mr-1 animate-spin" />
                              Calculating...
                            </>
                          ) : (
                            <>
                              <Calculator className="w-4 h-4 mr-1" />
                              Calculate from Stops
                            </>
                          )}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div className="flex justify-end space-x-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setIsEditRouteDialogOpen(false)}
                  data-testid="button-cancel-edit-route"
                >
                  Cancel
                </Button>
                <Button 
                  type="submit" 
                  disabled={editRouteMutation.isPending}
                  data-testid="button-submit-edit-route"
                >
                  {editRouteMutation.isPending ? "Updating..." : "Update Route"}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Add School Dialog */}
      <Dialog open={isAddSchoolDialogOpen} onOpenChange={(open) => {
        setIsAddSchoolDialogOpen(open);
        if (!open) {
          setAddSchoolToCurrentRoute(false);
        }
      }}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>Add New School</DialogTitle>
            <DialogDescription>
              Add a school to associate with routes and students.
            </DialogDescription>
          </DialogHeader>
          <Form {...schoolForm}>
            <form onSubmit={schoolForm.handleSubmit((data) => {
              createSchoolMutation.mutate(data);
            })} className="space-y-6">
              <FormField
                control={schoolForm.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>School Name *</FormLabel>
                    <FormControl>
                      <Input 
                        {...field} 
                        placeholder="e.g. Springfield Elementary School" 
                        data-testid="input-school-name"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              
              <FormField
                control={schoolForm.control}
                name="address"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>School Address *</FormLabel>
                    <FormControl>
                      <Textarea 
                        {...field} 
                        placeholder="e.g. 123 School Street, Springfield, IL 62701"
                        className="min-h-[80px]"
                        data-testid="input-school-address"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="flex justify-end space-x-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setIsAddSchoolDialogOpen(false);
                    setAddSchoolToCurrentRoute(false);
                  }}
                  data-testid="button-cancel-school"
                >
                  Cancel
                </Button>
                <Button 
                  type="submit" 
                  disabled={createSchoolMutation.isPending}
                  data-testid="button-submit-school"
                >
                  {createSchoolMutation.isPending ? "Adding..." : "Add School"}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Edit School Dialog */}
      <Dialog open={isEditSchoolDialogOpen} onOpenChange={(open) => {
        setIsEditSchoolDialogOpen(open);
        if (!open) setEditingSchool(null);
      }}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>Edit School</DialogTitle>
            <DialogDescription>
              Update the school name or address.
            </DialogDescription>
          </DialogHeader>
          <Form {...schoolForm}>
            <form onSubmit={schoolForm.handleSubmit((data) => {
              if (editingSchool) {
                editSchoolMutation.mutate({ id: editingSchool.id, ...data });
              }
            })} className="space-y-6">
              <FormField
                control={schoolForm.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>School Name *</FormLabel>
                    <FormControl>
                      <Input {...field} placeholder="e.g. Springfield Elementary School" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={schoolForm.control}
                name="address"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>School Address *</FormLabel>
                    <FormControl>
                      <Textarea
                        {...field}
                        placeholder="e.g. 123 School Street, Springfield, IL 62701"
                        className="min-h-[80px]"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="flex justify-end space-x-2">
                <Button type="button" variant="outline" onClick={() => {
                  setIsEditSchoolDialogOpen(false);
                  setEditingSchool(null);
                }}>
                  Cancel
                </Button>
                <Button type="submit" disabled={editSchoolMutation.isPending}>
                  {editSchoolMutation.isPending ? "Saving..." : "Save Changes"}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Delete School Confirmation Dialog */}
      <AlertDialog open={isDeleteSchoolDialogOpen} onOpenChange={setIsDeleteSchoolDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete School</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete <strong>{schoolToDelete?.name}</strong>? This will remove it from all routes and unlink it from all students. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => {
              setIsDeleteSchoolDialogOpen(false);
              setSchoolToDelete(null);
            }}>
              Cancel
            </Button>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700"
              onClick={() => {
                if (schoolToDelete) {
                  deleteSchoolMutation.mutate(schoolToDelete.id);
                }
              }}
            >
              {deleteSchoolMutation.isPending ? "Deleting..." : "Delete School"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Add Student Dialog */}
      <Dialog open={isStudentDialogOpen} onOpenChange={setIsStudentDialogOpen}>
        <DialogContent className="sm:max-w-[600px]">
          <DialogHeader>
            <DialogTitle>Add New Student</DialogTitle>
            <DialogDescription>
              Add a student to the system with their basic information.
            </DialogDescription>
          </DialogHeader>
          <Form {...studentForm}>
            <form onSubmit={studentForm.handleSubmit((data) => {
              createStudentMutation.mutate(data);
            })} className="space-y-6">
              <div className="grid grid-cols-2 gap-4">
                <FormField
                  control={studentForm.control}
                  name="firstName"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>First Name *</FormLabel>
                      <FormControl>
                        <Input {...field} placeholder="e.g. John" data-testid="input-student-first-name" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={studentForm.control}
                  name="lastName"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Last Name *</FormLabel>
                      <FormControl>
                        <Input {...field} placeholder="e.g. Smith" data-testid="input-student-last-name" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={studentForm.control}
                name="grade"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Grade (Optional)</FormLabel>
                    <FormControl>
                      <Input {...field} placeholder="e.g. 5th Grade" data-testid="input-student-grade" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={studentForm.control}
                name="schoolId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>School (Optional)</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger data-testid="select-student-school">
                          <SelectValue placeholder="Select a school" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="none">No school assigned</SelectItem>
                        {Array.isArray(schools) && schools.map((school: any) => (
                          <SelectItem key={school.id} value={school.id}>
                            {school.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={studentForm.control}
                name="routeId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Route (Optional)</FormLabel>
                    <Select
                      onValueChange={(value) => {
                        field.onChange(value);
                        // Q360: a new route clears the chosen stop.
                        studentForm.setValue("stopId", "");
                      }}
                      value={field.value}
                    >
                      <FormControl>
                        <SelectTrigger data-testid="select-student-route">
                          <SelectValue placeholder="Select a route" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="none">No route assigned</SelectItem>
                        {Array.isArray(routes) && routes.map((route: any) => (
                          <SelectItem key={route.id} value={route.id}>
                            {route.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Q360: Stop picker, the chosen route's stops only */}
              <FormField
                control={studentForm.control}
                name="stopId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Stop (Optional)</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value} disabled={!addStudentRouteChosen}>
                      <FormControl>
                        <SelectTrigger data-testid="select-student-stop">
                          <SelectValue placeholder={addStudentRouteChosen ? "Select a stop" : "Choose a route first"} />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="none">No stop</SelectItem>
                        {addStudentRouteChosen && Array.isArray(addStudentRouteStops) && addStudentRouteStops.map((stop: any) => (
                          <SelectItem key={stop.id} value={stop.id}>
                            {stop.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="flex justify-end space-x-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setIsStudentDialogOpen(false)}
                  data-testid="button-cancel-student"
                >
                  Cancel
                </Button>
                <Button 
                  type="submit" 
                  disabled={createStudentMutation.isPending}
                  data-testid="button-submit-student"
                >
                  {createStudentMutation.isPending ? "Adding..." : "Add Student"}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Edit Student Dialog */}
      <Dialog open={isEditStudentDialogOpen} onOpenChange={setIsEditStudentDialogOpen}>
        <DialogContent className="sm:max-w-[600px]">
          <DialogHeader>
            <DialogTitle>Edit Student</DialogTitle>
            <DialogDescription>
              Update the student's information.
            </DialogDescription>
          </DialogHeader>
          <Form {...editStudentForm}>
            <form onSubmit={editStudentForm.handleSubmit((data) => {
              if (editingStudent) {
                editStudentMutation.mutate({
                  id: editingStudent.id,
                  ...data
                });
              }
            })} className="space-y-6">
              <div className="grid grid-cols-2 gap-4">
                <FormField
                  control={editStudentForm.control}
                  name="firstName"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>First Name *</FormLabel>
                      <FormControl>
                        <Input {...field} placeholder="e.g. John" data-testid="edit-input-student-first-name" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={editStudentForm.control}
                  name="lastName"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Last Name *</FormLabel>
                      <FormControl>
                        <Input {...field} placeholder="e.g. Smith" data-testid="edit-input-student-last-name" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={editStudentForm.control}
                name="grade"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Grade (Optional)</FormLabel>
                    <FormControl>
                      <Input {...field} placeholder="e.g. 5th Grade" data-testid="edit-input-student-grade" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={editStudentForm.control}
                name="schoolId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>School (Optional)</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger data-testid="edit-select-student-school">
                          <SelectValue placeholder="Select a school" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="none">No school assigned</SelectItem>
                        {Array.isArray(schools) && schools.map((school: any) => (
                          <SelectItem key={school.id} value={school.id}>
                            {school.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={editStudentForm.control}
                name="routeId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Route (Optional)</FormLabel>
                    <Select
                      onValueChange={(value) => {
                        field.onChange(value);
                        // Q360: a new route clears the chosen stop.
                        editStudentForm.setValue("stopId", "");
                      }}
                      value={field.value}
                    >
                      <FormControl>
                        <SelectTrigger data-testid="edit-select-student-route">
                          <SelectValue placeholder="Select a route" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="none">No route assigned</SelectItem>
                        {Array.isArray(routes) && routes.map((route: any) => (
                          <SelectItem key={route.id} value={route.id}>
                            {route.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Q360: Stop picker, the chosen route's stops only */}
              <FormField
                control={editStudentForm.control}
                name="stopId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Stop (Optional)</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value} disabled={!editStudentRouteChosen}>
                      <FormControl>
                        <SelectTrigger data-testid="edit-select-student-stop">
                          <SelectValue placeholder={editStudentRouteChosen ? "Select a stop" : "Choose a route first"} />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="none">No stop</SelectItem>
                        {editStudentRouteChosen && Array.isArray(editStudentRouteStops) && editStudentRouteStops.map((stop: any) => (
                          <SelectItem key={stop.id} value={stop.id}>
                            {stop.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Q180: Active switch (Edit only; new students start active) */}
              <FormField
                control={editStudentForm.control}
                name="isActive"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between gap-4 rounded-md border p-3">
                    <div className="space-y-1">
                      <FormLabel>Active</FormLabel>
                      <p className="text-sm text-muted-foreground">
                        Inactive students keep their attendance history.
                      </p>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                        data-testid="edit-switch-student-active"
                      />
                    </FormControl>
                  </FormItem>
                )}
              />

              <div className="flex justify-end space-x-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setIsEditStudentDialogOpen(false)}
                  data-testid="button-cancel-edit-student"
                >
                  Cancel
                </Button>
                <Button 
                  type="submit" 
                  disabled={editStudentMutation.isPending}
                  data-testid="button-submit-edit-student"
                >
                  {editStudentMutation.isPending ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin mr-2" />
                      Updating...
                    </>
                  ) : (
                    "Update Student"
                  )}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Delete Student Dialog */}
      {/* Q188: no closing while a delete or mark-inactive request is in flight */}
      <AlertDialog open={!!studentToDelete} onOpenChange={(open) => { if (!open && !deleteStudentMutation.isPending && !markStudentInactiveMutation.isPending) setStudentToDelete(null); }}>
        <AlertDialogContent data-testid="dialog-delete-student">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete student</AlertDialogTitle>
            <AlertDialogDescription>
              Delete <strong>{studentToDelete?.firstName} {studentToDelete?.lastName}</strong> permanently? This can't be undone. Students with attendance records can't be deleted; mark them inactive instead to keep their history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <Button
              variant="outline"
              disabled={deleteStudentMutation.isPending || markStudentInactiveMutation.isPending}
              onClick={() => setStudentToDelete(null)}
              data-testid="button-cancel-delete-student"
            >
              Cancel
            </Button>
            {studentToDelete && studentToDelete.isActive !== false && (
              <Button
                variant="secondary"
                disabled={deleteStudentMutation.isPending || markStudentInactiveMutation.isPending}
                onClick={() => markStudentInactiveMutation.mutate(studentToDelete)}
                data-testid="button-mark-inactive-instead"
              >
                {markStudentInactiveMutation.isPending ? "Saving..." : "Mark inactive instead"}
              </Button>
            )}
            <Button
              className="bg-red-600 hover:bg-red-700"
              disabled={deleteStudentMutation.isPending || markStudentInactiveMutation.isPending}
              onClick={() => {
                if (studentToDelete) {
                  deleteStudentMutation.mutate(studentToDelete.id);
                }
              }}
              data-testid="button-delete-student-permanently"
            >
              {deleteStudentMutation.isPending ? "Deleting..." : "Delete permanently"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Success Dialog */}
      <AlertDialog open={showSuccessDialog} onOpenChange={setShowSuccessDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <CheckCircle className="h-5 w-5 text-green-500" />
              Fleet Successfully Added!
            </AlertDialogTitle>
            <AlertDialogDescription className="text-base">
              {successMessage}
              <br /><br />
              Your fleet inventory has been updated with the new vehicle.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction 
              onClick={() => setShowSuccessDialog(false)}
              data-testid="button-success-ok"
              className="bg-green-600 hover:bg-green-700"
            >
              OK
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Student Success Dialog */}
      <AlertDialog open={showStudentSuccessDialog} onOpenChange={setShowStudentSuccessDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <CheckCircle className="h-5 w-5 text-green-500" />
              Student Operation Successful!
            </AlertDialogTitle>
            <AlertDialogDescription className="text-base">
              {studentSuccessMessage}
              <br /><br />
              The student roster has been updated.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction 
              onClick={() => setShowStudentSuccessDialog(false)}
              data-testid="button-student-success-ok"
              className="bg-green-600 hover:bg-green-700"
            >
              OK
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Route Assignment Dialog */}
      <Dialog open={isRouteAssignmentDialogOpen} onOpenChange={setIsRouteAssignmentDialogOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>Assign Route to Driver</DialogTitle>
            <DialogDescription>
              {selectedDriver && `Assign a route to ${selectedDriver.firstName} ${selectedDriver.lastName}`}
            </DialogDescription>
          </DialogHeader>
          <Form {...routeAssignmentForm}>
            <form onSubmit={routeAssignmentForm.handleSubmit((data) => assignRouteToDriverMutation.mutate(data))} className="space-y-4">
              {selectedDriver && (
                <div className="bg-blue-50 p-4 rounded-lg border border-blue-200">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-blue-100 rounded-full flex items-center justify-center">
                      <User className="w-5 h-5 text-blue-600" />
                    </div>
                    <div>
                      <div className="font-medium text-blue-900">
                        {selectedDriver.firstName} {selectedDriver.lastName}
                      </div>
                      <div className="text-sm text-blue-700">{selectedDriver.email}</div>
                      {selectedDriver.phone && (
                        <div className="text-sm text-blue-700">{selectedDriver.phone}</div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <FormField
                control={routeAssignmentForm.control}
                name="routeId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Select Route to Assign</FormLabel>
                    <Select onValueChange={(value) => {
                      field.onChange(value);
                      routeAssignmentForm.setValue('driverId', selectedDriver?.id || '');
                    }}>
                      <FormControl>
                        <SelectTrigger data-testid="select-route-assignment">
                          <SelectValue placeholder="Choose a route" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {Array.isArray(routes) && routes.length > 0 ? (
                          routes.map((route: any) => {
                            const currentDriver = Array.isArray(drivers) 
                              ? drivers.find((d: any) => d.id === route.driverId) 
                              : null;
                            
                            return (
                              <SelectItem key={route.id} value={route.id}>
                                <div className="flex flex-col">
                                  <div className="flex items-center gap-2">
                                    <RouteIcon className="w-4 h-4 text-green-600" />
                                    <span>{route.name}</span>
                                  </div>
                                  {currentDriver && (
                                    <span className="text-xs text-gray-500 mt-1">
                                      Currently assigned to {currentDriver.firstName} {currentDriver.lastName}
                                    </span>
                                  )}
                                  {route.description && (
                                    <span className="text-xs text-gray-500 mt-1">{route.description}</span>
                                  )}
                                </div>
                              </SelectItem>
                            );
                          })
                        ) : (
                          <SelectItem value="no-routes" disabled>
                            No routes available
                          </SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {routeAssignmentForm.watch('routeId') && (
                <div className="bg-green-50 p-3 rounded-lg border border-green-200">
                  <div className="flex items-center gap-2">
                    <CheckCircle className="w-4 h-4 text-green-600" />
                    <span className="text-sm text-green-800">
                      This route will be assigned to {selectedDriver?.firstName} {selectedDriver?.lastName}
                    </span>
                  </div>
                </div>
              )}

              <div className="flex justify-end space-x-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setIsRouteAssignmentDialogOpen(false);
                    setSelectedDriver(null);
                    routeAssignmentForm.reset();
                  }}
                  data-testid="button-cancel-route-assignment"
                >
                  Cancel
                </Button>
                <Button 
                  type="submit" 
                  disabled={assignRouteToDriverMutation.isPending || !routeAssignmentForm.watch('routeId')}
                  data-testid="button-submit-route-assignment"
                >
                  {assignRouteToDriverMutation.isPending ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin mr-2" />
                      Assigning...
                    </>
                  ) : (
                    <>
                      <RouteIcon className="w-4 h-4 mr-2" />
                      Assign Route
                    </>
                  )}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Bus Assignment Dialog */}
      <Dialog open={isBusAssignmentDialogOpen} onOpenChange={setIsBusAssignmentDialogOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>Assign Bus to Driver</DialogTitle>
            <DialogDescription>
              {selectedDriver && `Assign a bus to ${selectedDriver.firstName} ${selectedDriver.lastName}`}
            </DialogDescription>
          </DialogHeader>
          <Form {...busAssignmentForm}>
            <form onSubmit={busAssignmentForm.handleSubmit((data) => assignBusToDriverMutation.mutate(data))} className="space-y-4">
              {selectedDriver && (
                <div className="bg-blue-50 p-4 rounded-lg border border-blue-200">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-blue-100 rounded-full flex items-center justify-center">
                      <User className="w-5 h-5 text-blue-600" />
                    </div>
                    <div>
                      <div className="font-medium text-blue-900">
                        {selectedDriver.firstName} {selectedDriver.lastName}
                      </div>
                      <div className="text-sm text-blue-700">{selectedDriver.email}</div>
                      {selectedDriver.phone && (
                        <div className="text-sm text-blue-700">{selectedDriver.phone}</div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <FormField
                control={busAssignmentForm.control}
                name="busId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Select Bus to Assign</FormLabel>
                    <Select onValueChange={(value) => {
                      field.onChange(value);
                      busAssignmentForm.setValue('driverId', selectedDriver?.id || '');
                    }}>
                      <FormControl>
                        <SelectTrigger data-testid="select-bus-assignment">
                          <SelectValue placeholder="Choose a bus" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {Array.isArray(buses) && buses.length > 0 ? (
                          (() => {
                            const availableBuses = buses.filter((bus: any) => 
                              // Show buses that are available (not in maintenance, emergency, or inactive)
                              bus.status !== 'maintenance' && 
                              bus.status !== 'emergency' &&
                              bus.status !== 'inactive'
                              // Allow reassignment - show all available buses regardless of current assignment
                            );
                            
                            if (availableBuses.length === 0) {
                              return (
                                <SelectItem value="no-buses" disabled>
                                  No buses available for assignment
                                </SelectItem>
                              );
                            }
                            
                            return availableBuses.map((bus: any) => {
                              const currentDriver = Array.isArray(drivers) 
                                ? drivers.find((d: any) => d.id === bus.driverId) 
                                : null;
                              
                              return (
                                <SelectItem key={bus.id} value={bus.id}>
                                  <div className="flex flex-col">
                                    <div className="flex items-center gap-2">
                                      <Car className="w-4 h-4 text-blue-600" />
                                      <span>Bus #{bus.busNumber}</span>
                                      <Badge variant="secondary" className="ml-2">
                                        {bus.make} {bus.model}
                                      </Badge>
                                    </div>
                                    {currentDriver && (
                                      <span className="text-xs text-gray-500 mt-1">
                                        Currently assigned to {currentDriver.firstName} {currentDriver.lastName}
                                      </span>
                                    )}
                                    <div className="flex items-center gap-2 mt-1">
                                      <span className="text-xs text-gray-500">Capacity: {bus.capacity} passengers</span>
                                      <span className="text-xs text-gray-500">• Fuel: {bus.fuelLevel}</span>
                                    </div>
                                  </div>
                                </SelectItem>
                              );
                            });
                          })()
                        ) : (
                          <SelectItem value="no-buses" disabled>
                            Loading buses...
                          </SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {busAssignmentForm.watch('busId') && (
                <div className="bg-green-50 p-3 rounded-lg border border-green-200">
                  <div className="flex items-center gap-2">
                    <CheckCircle className="w-4 h-4 text-green-600" />
                    <span className="text-sm text-green-800">
                      This bus will be assigned to {selectedDriver?.firstName} {selectedDriver?.lastName}
                    </span>
                  </div>
                </div>
              )}

              <div className="flex justify-end space-x-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setIsBusAssignmentDialogOpen(false);
                    setSelectedDriver(null);
                    busAssignmentForm.reset();
                  }}
                  data-testid="button-cancel-bus-assignment"
                >
                  Cancel
                </Button>
                <Button 
                  type="submit" 
                  disabled={assignBusToDriverMutation.isPending || !busAssignmentForm.watch('busId')}
                  data-testid="button-submit-bus-assignment"
                >
                  {assignBusToDriverMutation.isPending ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin mr-2" />
                      Assigning...
                    </>
                  ) : (
                    <>
                      <Car className="w-4 h-4 mr-2" />
                      Assign Bus
                    </>
                  )}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
