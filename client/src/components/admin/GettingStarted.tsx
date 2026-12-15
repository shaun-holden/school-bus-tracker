import { useQueries, useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CheckCircle, Circle } from "lucide-react";
import { toParentList } from "@/lib/parentList";

// Q365: a Getting Started checklist for a new school's admin. Counts and
// done / to-do only: no names or other data. Every done-rule reads lists the
// dashboard already loads, the per-route schools query the route table's
// stop count uses (same cache keys) and the Parents tab's list.

// --- Q365 pure rules: start (no imports used below; the test compiles this part) ---
export const DEFAULT_TIMEZONE = "America/New_York";

// Q366: "checked" for the time zone. The server has no field for it, so the
// browser remembers that this school's admin saved the zone once.
export function timezoneCheckedKey(companyId: string): string {
  return `sbt.timezoneChecked.${companyId}`;
}
export function readTimezoneChecked(companyId: string | undefined | null): boolean {
  if (!companyId || typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(timezoneCheckedKey(companyId)) === "1";
  } catch {
    return false;
  }
}
export function markTimezoneChecked(companyId: string | undefined | null): void {
  if (!companyId || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(timezoneCheckedKey(companyId), "1");
  } catch {
    // storage blocked: the step just stays "to do" until a non-default zone
  }
}

export type GettingStartedTab = "fleet" | "students" | "routes" | "drivers" | "notifications";

export interface GettingStartedStep {
  n: number;
  title: string;
  text: string;
  tab: GettingStartedTab;
  goLabel: string;
  optional?: boolean;
}

export const GETTING_STARTED_STEPS: readonly GettingStartedStep[] = [
  { n: 1, title: "Set your time zone", text: "Pick your school's time zone so times on reports and alerts are right. Save it once, even if it's already correct.", tab: "fleet", goLabel: "Fleet Management" },
  { n: 2, title: "Set your homebase / depot address", text: "Where your buses start and end the day. It's recorded when drivers start and end their journeys.", tab: "fleet", goLabel: "Fleet Management" },
  { n: 3, title: "Add your schools", text: "Add each school your buses serve, with its full address.", tab: "students", goLabel: "Students & Schools" },
  { n: 4, title: "Add a bus", text: "Add your buses before your routes: a route picks its bus.", tab: "fleet", goLabel: "Fleet Management" },
  { n: 5, title: "Create a route", text: "Give it its bus and its stops in order. Pick a school to fill a stop, and put the depot last.", tab: "routes", goLabel: "Routes" },
  { n: 6, title: "Check each route lists its schools", text: "Open each route and check \"Schools Active on This Route\" lists every school it serves.", tab: "routes", goLabel: "Routes" },
  { n: 7, title: "Invite your driver", text: "Invite them as Driver (not Administrator). The driver sets a password, signs in on the app, and allows Location and Notifications.", tab: "drivers", goLabel: "Drivers" },
  { n: 8, title: "Add students", text: "First name, last name or initial, school, route and stop.", tab: "students", goLabel: "Students & Schools" },
  { n: 9, title: "Give each driver a route and a bus", text: "Use the Route and Bus buttons on the driver's row.", tab: "drivers", goLabel: "Drivers" },
  { n: 10, title: "Send each family its own link code", text: "Send it privately, never in a group message. Codes are on each student's row.", tab: "students", goLabel: "Students & Schools" },
  { n: 11, title: "Optional: try a test run", text: "Send a test route alert, and try a short dry run with your own test parent account.", tab: "notifications", goLabel: "Notifications", optional: true },
];

/** Steps 1-8 must all be done before the dashboard opens on its usual tab. */
export const REQUIRED_STEP_COUNT = 8;
/** "N of 10 steps done": step 11 is optional and never counted. */
export const COUNTED_STEP_COUNT = 10;

export interface GettingStartedData {
  timezone?: string | null;
  timezoneChecked: boolean;
  homebaseAddress?: string | null;
  schoolCount: number;
  busCount: number;
  /** Active routes only. */
  activeRoutes: ReadonlyArray<{ id: string; driverId?: string | null }>;
  /** School count per route id; undefined while that route's list is loading. */
  routeSchoolCounts: Readonly<Record<string, number | undefined>>;
  /** Active drivers (driver or Driver + Admin). */
  driverIds: readonly string[];
  activeStudentCount: number;
  linkedParentCount: number;
}

export function stepDone(n: number, d: GettingStartedData): boolean {
  switch (n) {
    case 1:
      return !!d.timezone && (d.timezoneChecked || d.timezone !== DEFAULT_TIMEZONE);
    case 2:
      return !!d.homebaseAddress && d.homebaseAddress.trim() !== "";
    case 3:
      return d.schoolCount >= 1;
    case 4:
      return d.busCount >= 1;
    case 5:
      return d.activeRoutes.length >= 1;
    case 6:
      return d.activeRoutes.length >= 1 && d.activeRoutes.every((r) => (d.routeSchoolCounts[r.id] ?? 0) >= 1);
    case 7:
      return d.driverIds.length >= 1;
    case 8:
      return d.activeStudentCount >= 1;
    case 9: {
      const drivers = new Set(d.driverIds);
      return d.activeRoutes.some((r) => !!r.driverId && drivers.has(r.driverId));
    }
    case 10:
      return d.linkedParentCount >= 1;
    default:
      return false; // step 11 is optional: never "done", never counted
  }
}

export function doneCount(d: GettingStartedData): number {
  let count = 0;
  for (let n = 1; n <= COUNTED_STEP_COUNT; n++) if (stepDone(n, d)) count++;
  return count;
}

export function requiredStepsDone(d: GettingStartedData): boolean {
  for (let n = 1; n <= REQUIRED_STEP_COUNT; n++) if (!stepDone(n, d)) return false;
  return true;
}

// --- Q365 pure rules: end ---

const asArray = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/**
 * The checklist's data from what the dashboard already loads. Adds only the
 * per-route schools queries (the same keys the route table's stop count
 * uses, so cached; one per route, never per student) and the Parents list
 * (the Parents tab's key). `loaded` is true once every input the
 * default-tab decision needs (steps 1-8) has settled.
 * Q368 (M1): no refetch on window focus. The per-route schools queries run
 * until the default-tab decision is made (`decided`), then only while the
 * Getting Started tab is open (`tabOpen`); the parents query (step 10, not
 * required) runs only while the tab is open.
 */
export function useGettingStartedData(input: {
  enabled: boolean;
  tabOpen: boolean;
  decided: boolean;
  myCompany: unknown;
  schools: unknown;
  buses: unknown;
  routes: unknown;
  activeDrivers: unknown;
  students: unknown;
}): { data: GettingStartedData; loaded: boolean } {
  const company = (input.myCompany ?? null) as { id?: string; timezone?: string | null; homebaseAddress?: string | null } | null;
  const activeRoutes = asArray(input.routes)
    .filter((r: any) => r && r.isActive !== false)
    .map((r: any) => ({ id: String(r.id), driverId: r.driverId ?? null }));

  const routeSchoolQueries = useQueries({
    queries: activeRoutes.map((r) => ({
      queryKey: ["/api/routes", r.id, "schools"],
      enabled: input.enabled && (!input.decided || input.tabOpen),
      refetchOnWindowFocus: false,
      retry: false,
    })),
  });
  const parentsQuery = useQuery<unknown>({
    queryKey: ["/api/admin/parents"],
    enabled: input.enabled && input.tabOpen,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const routeSchoolCounts: Record<string, number | undefined> = {};
  activeRoutes.forEach((r, i) => {
    const q = routeSchoolQueries[i];
    routeSchoolCounts[r.id] = q && Array.isArray(q.data) ? q.data.length : q?.isFetched ? 0 : undefined;
  });

  const parents = toParentList(parentsQuery.data) ?? [];
  const data: GettingStartedData = {
    timezone: company?.timezone ?? null,
    timezoneChecked: readTimezoneChecked(company?.id),
    homebaseAddress: company?.homebaseAddress ?? null,
    schoolCount: asArray(input.schools).length,
    busCount: asArray(input.buses).length,
    activeRoutes,
    routeSchoolCounts,
    driverIds: asArray(input.activeDrivers).map((d: any) => String(d.id)),
    activeStudentCount: asArray(input.students).filter((s: any) => s && s.isActive !== false).length,
    linkedParentCount: parents.filter((p) => p.linkedChildren > 0).length,
  };

  const loaded = input.enabled
    && company !== null
    && [input.schools, input.buses, input.routes, input.activeDrivers, input.students].every(Array.isArray)
    && routeSchoolQueries.every((q) => q.isFetched);

  return { data, loaded };
}

export function GettingStarted({ data, onGo }: { data: GettingStartedData; onGo: (tab: GettingStartedTab) => void }) {
  const done = doneCount(data);
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Getting Started</CardTitle>
          <CardDescription>
            Set up your school in this order. Each step's Go button opens the tab where you do it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm font-medium" data-testid="getting-started-progress">
            {done} of {COUNTED_STEP_COUNT} steps done
          </p>
        </CardContent>
      </Card>
      {GETTING_STARTED_STEPS.map((step) => {
        const isDone = !step.optional && stepDone(step.n, data);
        return (
          <Card key={step.n} data-testid={`getting-started-step-${step.n}`}>
            <CardContent className="flex items-start gap-3 pt-6">
              {isDone ? (
                <CheckCircle className="w-5 h-5 mt-0.5 text-green-600 shrink-0" aria-label="Done" />
              ) : (
                <Circle className="w-5 h-5 mt-0.5 text-gray-400 shrink-0" aria-label="To do" />
              )}
              <div className="flex-1">
                <p className="font-medium">
                  {step.n}. {step.title}
                  {step.optional && <Badge variant="secondary" className="ml-2">Optional</Badge>}
                </p>
                <p className="text-sm text-muted-foreground mt-1">{step.text}</p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => onGo(step.tab)}
                aria-label={`Go to ${step.goLabel}`}
                data-testid={`getting-started-go-${step.n}`}
              >
                Go
              </Button>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
