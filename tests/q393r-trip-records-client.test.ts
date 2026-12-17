// Q393r2: the office's trip records screen. Unit only (no DB, no DOM, no server import):
// source-text checks on TripRecords, the admin dashboard and the two text pages.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const TRIPS = read("client/src/components/admin/TripRecords.tsx");
const ADMIN = read("client/src/pages/admin-dashboard.tsx");
const DELETE = read("client/src/pages/delete-account.tsx");
const PRIVACY = read("client/src/pages/privacy.tsx");
const flat = (s: string) => s.replace(/\s+/g, " ");

function between(src: string, start: string, end: string): string {
  const a = src.indexOf(start);
  expect(a, `start marker: ${start}`).toBeGreaterThan(-1);
  const b = src.indexOf(end, a + start.length);
  expect(b, `end marker: ${end}`).toBeGreaterThan(-1);
  return src.slice(a, b);
}

describe("where it lives", () => {
  it("TripRecords is rendered inside the Reports tab, once, with the Trip records | Journeys switch", () => {
    const reports = between(ADMIN, '<TabsContent value="reports">', "</TabsContent>");
    expect(reports).toContain('{reportsView === "trips" ? <TripRecords /> : <JourneyReports />}');
    expect(reports).toContain("Trip records");
    expect(reports).toContain("Journeys");
    expect(ADMIN.split("<TripRecords />").length - 1).toBe(1);
    expect(ADMIN).toContain('import { TripRecords } from "@/components/admin/TripRecords";');
  });

  it("the dashboard chrome carries print:hidden (navigation, banner, header, notice, stats, tabs)", () => {
    expect(ADMIN).toMatch(/<div className="print:hidden">\s*<Navigation \/>\s*<\/div>/);
    expect(ADMIN).toContain('<div className="bg-orange-500 text-white px-4 py-2 flex items-center justify-between print:hidden">');
    expect(ADMIN).toContain('<div className="bg-primary text-white py-6 print:hidden">');
    expect(ADMIN).toMatch(/text-amber-900 print:hidden" role="status" data-testid="notice-subscription-ended"/);
    expect(ADMIN).toContain('<div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8 print:hidden">');
    expect(ADMIN).toMatch(/<TabsList className="[^"]*print:hidden">/);
    // The screen's own filters and buttons too.
    expect(TRIPS).toContain('<div className="flex flex-wrap items-end gap-4 print:hidden">');
    expect(TRIPS).toContain('<div className="flex flex-wrap gap-2 print:hidden">');
  });
});

describe("times in the school's zone", () => {
  it("times use the reply's timezone, and there is no hard-coded zone (red if one comes back)", () => {
    expect(TRIPS).not.toMatch(/America\/|Europe\/|Asia\//);
    expect(TRIPS).toContain('const timezone = data?.timezone || "UTC";');
    expect(TRIPS).toContain("const detailZone = detail?.timezone || timezone;");
    expect(TRIPS).toMatch(/toLocaleTimeString\("en-US", \{ hour: "numeric", minute: "2-digit", hour12: true, timeZone \}\)/);
    // Every shown time goes through formatTripTime with a zone from the reply.
    const calls = TRIPS.match(/formatTripTime\([^)]*\)/g) ?? [];
    expect(calls.length).toBeGreaterThan(5);
    for (const c of calls) {
      if (c.startsWith("formatTripTime(iso")) continue;
      expect(c, c).toMatch(/, (timezone|detailZone|zone)\)$/);
    }
    // The default date is today in that zone.
    expect(TRIPS).toContain("const today = todayInZone(data.timezone);");
  });

  it("a fixed time is built on the trip's day in the reply's zone", () => {
    expect(TRIPS).toContain("const occurredAt = zonedTimeToIso(detail.trip.localDate, fixTime, detailZone);");
  });
});

describe("Fix a time (R-A)", () => {
  const RULE = between(TRIPS, "export function canFixTrip(", "\n}\n");

  it("only an admin or Driver + Admin (red if a master can fix)", () => {
    expect(RULE).toContain('if (user.role !== "admin" && user.role !== "driver_admin") return false;');
    expect(RULE).toContain("if (user._masterAdminImpersonating === true) return false;");
  });

  it("never on the caller's own trip (red if the own-trip check is dropped)", () => {
    expect(RULE).toContain("if (trip.driverId && trip.driverId === user.id) return false;");
  });

  it("the button and its column show only when the rule allows", () => {
    expect(TRIPS).toContain("const allowFix = canFixTrip(user as ReportUser, detail?.trip);");
    const fixButtons = TRIPS.match(/data-testid=\{`button-fix-time-/g) ?? [];
    expect(fixButtons.length).toBe(1);
    const cell = between(TRIPS, "{allowFix && (\n                            <TableCell", "</TableCell>");
    expect(cell).toContain("Fix a time");
  });

  it("the form needs a reason of 3 to 200 characters, and a new time or remove", () => {
    expect(TRIPS).toMatch(/export function validFixReason\(reason: string\): boolean \{\s*const r = reason\.trim\(\);\s*return r\.length >= 3 && r\.length <= 200;/);
    const submit = between(TRIPS, "const submitFix = () => {", "\n  };");
    expect(submit.indexOf("if (!validFixReason(fixReason))")).toBeLessThan(submit.indexOf("fixMutation.mutate("));
    expect(submit).toContain("remove: true");
    expect(TRIPS).toContain("disabled={fixMutation.isPending || !validFixReason(fixReason) || (!fixRemove && !fixTime)}");
    expect(TRIPS).toContain("apiRequest(`/api/admin/trips/${selectedId}/events`, \"POST\", body)");
  });

  it("on an error the server's message shows; on success the detail and the list refetch", () => {
    const fix = between(TRIPS, "const fixMutation = useMutation({", "\n  });");
    expect(fix).toContain('onError: (err) => setFixError(friendlyErrorText(err, "Couldn\'t fix the time. Please try again."))');
    expect(fix).toContain("queryClient.invalidateQueries({ predicate: (q) => isTripsKey(q.queryKey) });");
    expect(TRIPS).toContain('key[0].startsWith("/api/reports/trips")');
  });
});

describe("the detail timeline", () => {
  it("a correction sits indented under the row it replaces; the replaced row is struck through; void reads removed", () => {
    expect(TRIPS).toContain("rows.push({ event: e, depth, replaced: fixes.length > 0 });");
    expect(TRIPS).toContain("for (const f of fixes) walk(f, depth + 1);");
    expect(TRIPS).toContain('const strike = replaced ? "line-through text-gray-400" : "";');
    expect(TRIPS).toContain("paddingLeft: `${1 + depth * 1.5}rem`");
    expect(TRIPS).toContain('void: "removed",');
    expect(TRIPS).toContain('if (source === "late_driver") return "late";');
    expect(TRIPS).toContain('if (source === "admin_fix") return "office fix";');
  });
});

describe("print and CSV (R-C)", () => {
  it("Print and Download CSV are web only; the app shows the web-dashboard note (red if shown on native)", () => {
    expect(TRIPS).toContain("const isNative = Capacitor.isNativePlatform();");
    expect(TRIPS).toMatch(/export function canPrintOrDownload\(isNative: boolean\): boolean \{\s*return !isNative;\s*\}/);
    expect(TRIPS).toContain("const webTools = canPrintOrDownload(isNative);");
    const tools = between(TRIPS, "const tools = webTools ? (", "\n  );");
    const [web, app] = tools.split(") : (");
    expect(web).toContain("window.print()");
    expect(web).toContain("Download CSV");
    expect(app).toContain("Use the web dashboard to print or download.");
    expect(app).not.toContain("window.print");
    expect(TRIPS.split("window.print()").length - 1).toBe(1);
    expect(TRIPS.split("onClick={downloadCsv}").length - 1).toBe(1);
  });

  it("the CSV uses the raw fetch(apiUrl(...), credentials include) pattern and a blob download", () => {
    const dl = between(TRIPS, "const downloadCsv = async () => {", "\n  };");
    expect(dl).toContain("fetch(apiUrl(`/api/reports/trips.csv?date=${encodeURIComponent(date)}`), { credentials: \"include\" })");
    expect(dl).toContain("URL.createObjectURL(blob)");
    expect(dl).toContain("a.download = `trips-${date}.csv`;");
    expect(dl).toContain("URL.revokeObjectURL(url);");
  });
});

describe("text (R-B, decision J)", () => {
  it("delete-account: trip records keep the name as recorded (red if the old sentence comes back)", () => {
    const text = flat(DELETE);
    expect(text).toContain("Trip records keep your name as it was recorded, as a safety record; in other records your name is replaced with \"Deleted user\".");
    expect(text).not.toContain("In those records your name is replaced");
  });

  it("privacy: trip records are a permanent safety record; LAST_UPDATED moved", () => {
    const retention = flat(between(PRIVACY, '<Section title="Data retention">', "</Section>"));
    expect(retention).toContain("Trip records (times, stops and the driver's name as recorded) are kept as a permanent safety record, also after an account is deleted.");
    expect(PRIVACY).toContain('const LAST_UPDATED = "December 17, 2026";');
  });
});
