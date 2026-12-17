// Q395b: driver screen fixes, client half. Unit only (no DB, no DOM, no server import):
// source-text checks on the dashboard, RunView and the new ChildCheckCard.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { conflictCode } from "../client/src/lib/runStops";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const DRIVER = read("client/src/pages/driver-dashboard.tsx");
const RUN = read("client/src/components/driver/RunView.tsx");
const CARD = read("client/src/components/driver/ChildCheckCard.tsx");

function between(src: string, start: string, end: string): string {
  const a = src.indexOf(start);
  expect(a, `start marker: ${start}`).toBeGreaterThan(-1);
  const b = src.indexOf(end, a + start.length);
  expect(b, `end marker: ${end}`).toBeGreaterThan(-1);
  return src.slice(a, b);
}

const CHECK_IN = between(DRIVER, "const checkInMutation = useMutation({", "const toggleDutyMutation = useMutation({");
const CHECK_IN_FN = between(CHECK_IN, "mutationFn:", "onSuccess:");
const CHECK_IN_OK = between(CHECK_IN, "onSuccess:", "onError:");
const DUTY = between(DRIVER, "const toggleDutyMutation = useMutation({", "const toggleDutyStatus = () => {");
const DUTY_FN = between(DUTY, "mutationFn:", "onSuccess:");
const DUTY_OK = between(DUTY, "onSuccess:", "onError:");

describe("(a) check in as yourself", () => {
  it("the safety OK resets the form with driverId = the caller before opening the dialog (red if the reset is dropped)", () => {
    const ok = between(DRIVER, 'data-testid="button-safety-ok"', "</AlertDialogAction>");
    expect(ok).toMatch(/checkInForm\.reset\(\{ \.\.\.CHECK_IN_DEFAULTS, driverId: user\?\.id \?\? "" \}\);\s*setShowCheckInDialog\(true\);/);
    expect(DRIVER).toMatch(/const CHECK_IN_DEFAULTS: DriverCheckIn = \{\s*driverId: "",/);
  });

  it("the driver Select is controlled (value, never defaultValue)", () => {
    const sel = between(DRIVER, 'name="driverId"', 'data-testid="select-driver"');
    expect(sel).toContain("<Select onValueChange={field.onChange} value={field.value}>");
    expect(sel).not.toContain("defaultValue");
  });

  it('a Driver + Admin sees their own item as "<first name> (you)", others unchanged', () => {
    const picker = between(DRIVER, "adminDrivers.map((driver: any) => (", "</SelectItem>");
    expect(picker).toMatch(/\(user as any\)\?\.role === "driver_admin" && driver\.id === user\?\.id \?\s*\(\s*<>\{driver\.firstName\} \(you\)<\/>/);
    expect(picker).toContain("<>{driver.firstName} {driver.lastName}</>");
  });
});

describe("(b) duty state after check-in comes from the server", () => {
  it("setIsOnDuty runs only when the reply is the caller, from the reply (red if it is unconditional again)", () => {
    expect(CHECK_IN_OK).toContain("const checkedInSelf = !!result && result.id === user?.id;");
    expect(CHECK_IN_OK).toMatch(/if \(checkedInSelf\) \{\s*setIsOnDuty\(!!result\.isOnDuty\);\s*\}/);
    expect(CHECK_IN_OK.split("setIsOnDuty(").length - 1).toBe(1);
    expect(CHECK_IN_OK).not.toContain("setIsOnDuty(true)");
  });

  it('checking in someone else toasts "Checked in <first name>", first name only', () => {
    expect(CHECK_IN_OK).toMatch(/\} else \{[\s\S]*toast\(\{ title: `Checked in \$\{result\?\.firstName \|\| "the driver"\}` \}\);/);
    expect(CHECK_IN_OK).not.toMatch(/Checked in[^\n]*lastName/);
    // The "now on duty" toast is only for the caller.
    const self = between(CHECK_IN_OK, "if (checkedInSelf) {\n        toast(", "} else {");
    expect(self).toContain("You are now on duty");
  });

  it("activate-route is called only when the caller checked in themself (red if it runs for anyone)", () => {
    expect(CHECK_IN_FN).toMatch(/if \(data\.driverId === user\?\.id\) \{\s*try \{\s*await apiRequest\("\/api\/driver\/activate-route", "POST", \{\}\);/);
    expect(CHECK_IN_FN.split("/api/driver/activate-route").length - 1).toBe(1);
  });
});

describe("(c) End shift when the server says nothing changed", () => {
  it("unchanged skips the Shift Complete box (red if setShiftSummary runs on unchanged)", () => {
    expect(DUTY_FN).toMatch(/if \(!onDutyStatus && isOnDuty && !result\?\.unchanged\) \{\s*setShiftSummary\(/);
    expect(DUTY_FN.split("setShiftSummary(").length - 1).toBe(1);
  });

  it("Q393n2: unchanged never calls deactivate-route (red if it does again)", () => {
    expect(DUTY_FN).toMatch(/\} else if \(!result\?\.unchanged\) \{[\s\S]*?await apiRequest\("\/api\/driver\/deactivate-route", "POST", \{\}\);/);
    expect(DUTY_FN.split("/api/driver/deactivate-route").length - 1).toBe(1);
  });

  it("Q393n2: the no-route error has a Try again button that refetches the trip", () => {
    const runTab = between(DRIVER, '<TabsContent value="run">', "</TabsContent>");
    const noRoute = runTab.slice(runTab.indexOf(") : ("));
    expect(noRoute).toMatch(/onClick=\{\(\) => void retryDashTrip\(\)\} data-testid="button-run-trip-retry"/);
    expect(noRoute).toContain("Try again");
  });

  it("Q393n2: the check-in reply is typed (no any)", () => {
    expect(DRIVER).toContain("onSuccess: async (result: CheckInReply) => {");
    expect(DRIVER).toMatch(/type CheckInReply = \{\s*id: string;/);
  });

  it('unchanged toasts "already off/on duty" after the duty state and invalidations, never "Now Off Duty"', () => {
    const branch = between(DUTY_OK, "if (updatedUser?.unchanged) {", "}\n");
    expect(branch).toContain('"You were already on duty" : "You were already off duty"');
    expect(DUTY_OK.slice(DUTY_OK.indexOf("if (updatedUser?.unchanged)"))).toMatch(/^if \(updatedUser\?\.unchanged\) \{[\s\S]*?return;\s*\}/);
    const at = DUTY_OK.indexOf("if (updatedUser?.unchanged)");
    expect(DUTY_OK.indexOf("setIsOnDuty(updatedUser.isOnDuty);")).toBeLessThan(at);
    expect(DUTY_OK.indexOf('queryClient.invalidateQueries({ queryKey: ["/api/on-duty-drivers"] });')).toBeLessThan(at);
    expect(DUTY_OK.indexOf('"Now On Duty" : "Now Off Duty"')).toBeGreaterThan(at);
  });
});

describe("(d) the child-check card is always reachable", () => {
  it("ChildCheckCard keeps the test ids, the text and the gate", () => {
    expect(CARD).toContain('data-testid="card-run-child-check"');
    expect(CARD).toContain('id="run-child-check"');
    expect(CARD).toContain('data-testid="checkbox-children-checked"');
    expect(CARD).toContain('data-testid="button-run-arrive-homebase"');
    expect(CARD).toContain("I walked the bus and no child is on board");
    expect(CARD).toContain("childrenChecked.mutate(trip.id)");
    expect(CARD).toContain("/children-checked");
    expect(CARD).not.toContain("hasArrivedHomebase");
    // Only the card has the markup now.
    expect(RUN).not.toContain('data-testid="card-run-child-check"');
    expect(RUN).not.toContain("/children-checked");
  });

  it("RunView renders ChildCheckCard for its open trip", () => {
    expect(RUN).toMatch(/\{trip && \(\s*<ChildCheckCard\s+trip=\{trip\}\s+arriveHomebaseMutation=\{props\.arriveHomebaseMutation\}\s+focus=\{props\.childCheckFocus\}/);
  });

  it("the Run tab's no-route branch renders ChildCheckCard above the Start-your-shift text when a trip is open (red if removed)", () => {
    const runTab = between(DRIVER, '<TabsContent value="run">', "</TabsContent>");
    const noRoute = runTab.slice(runTab.indexOf(") : ("));
    expect(noRoute).toMatch(/\{isOnDuty && noRouteOpenTrip && \(\s*<ChildCheckCard\s+trip=\{noRouteOpenTrip\}\s+arriveHomebaseMutation=\{arriveHomebaseMutation\}\s+focus=\{childCheckFocus\}/);
    expect(noRoute.indexOf("<ChildCheckCard")).toBeLessThan(noRoute.indexOf("Start your shift with a route to use Run."));
    // The dashboard reads today's trip while on duty, and only an OPEN trip shows the card.
    expect(DRIVER).toMatch(/useQuery<\{ trip: Trip \| null \}>\(\{\s*queryKey: TRIP_KEY,\s*enabled: !!user && isOnDuty,/);
    expect(DRIVER).toContain('const noRouteOpenTrip = dashTripData?.trip && dashTripData.trip.status === "open" ? dashTripData.trip : null;');
  });

  it("Q395c: the no-route card shows only on duty (red if isOnDuty is dropped from its condition)", () => {
    const runTab = between(DRIVER, '<TabsContent value="run">', "</TabsContent>");
    const noRoute = runTab.slice(runTab.indexOf(") : ("));
    expect(noRoute).toMatch(/\{isOnDuty && noRouteOpenTrip && \(\s*<ChildCheckCard/);
    expect(noRoute).not.toMatch(/\{noRouteOpenTrip && \(/);
  });

  it("Q395c: going off duty removes the cached trip (red if the removal is dropped)", () => {
    expect(DUTY_OK).toMatch(/setIsOnDuty\(updatedUser\.isOnDuty\);[\s\S]*?if \(!updatedUser\.isOnDuty\) \{\s*queryClient\.removeQueries\(\{ queryKey: TRIP_KEY \}\);\s*\}/);
    // Before the "already off duty" early return, so that path removes it too.
    expect(DUTY_OK.indexOf("queryClient.removeQueries({ queryKey: TRIP_KEY });")).toBeLessThan(DUTY_OK.indexOf("if (updatedUser?.unchanged)"));
  });

  it("Q395c: the no-route branch shows an error line when the trip read fails", () => {
    const runTab = between(DRIVER, '<TabsContent value="run">', "</TabsContent>");
    const noRoute = runTab.slice(runTab.indexOf(") : ("));
    // Q393n2: the line is now "Couldn't load the trip." plus a Try again button that refetches.
    expect(DRIVER).toContain("const { data: dashTripData, isError: dashTripError, refetch: retryDashTrip } = useQuery<{ trip: Trip | null }>({");
    expect(noRoute).toMatch(/\{isOnDuty && dashTripError && \(/);
    expect(noRoute).toContain("Couldn't load the trip.");
    expect(noRoute).not.toContain("Pull to refresh");
  });

  it("showChildCheck refetches the trip so the card appears", () => {
    const fn = between(DRIVER, "const showChildCheck = () => {", "};");
    expect(fn).toContain("queryClient.invalidateQueries({ queryKey: TRIP_KEY });");
  });
});

describe("(e) skip while today's trip is on another route; trips/current errors", () => {
  it("RunView's skip onError shows the TRIP_OTHER_ROUTE message (red if the handling is dropped)", () => {
    const skip = between(RUN, "const skipStop = useMutation({", "const stopDeparture = useMutation({");
    expect(skip).toMatch(/if \(conflictCode\(err\) === "TRIP_OTHER_ROUTE"\) \{\s*toast\(\{ title: TRIP_OTHER_ROUTE_TEXT, variant: "destructive" \}\);\s*return;\s*\}/);
    expect(RUN).toContain('export const TRIP_OTHER_ROUTE_TEXT = "Your open trip is on another route. Do the bus check and Arrived at Homebase first.";');
    expect(conflictCode(new Error('409: {"code":"TRIP_OTHER_ROUTE","message":"x"}'))).toBe("TRIP_OTHER_ROUTE");
  });

  it('a failed trips/current read shows an error, never "Leave homebase" (no trip)', () => {
    expect(RUN).toContain("isError: tripError");
    expect(RUN).toContain('data-testid="text-trip-error"');
    expect(RUN).toMatch(/\{!trip && !tripError && \(\s*<Button/);
  });
});
