import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarX } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiRequest } from "@/lib/queryClient";
import { pickReportedAbsences } from "./reportedAbsenceRows";

// Q481 (DUP-5): the office sees the absences parents report. Reads the
// admin-only GET /api/attendance: with no date the server uses the school's
// today (its own time zone); the office can pick another day. Names come from
// the student and route lists the dashboard already loads (same keys, cached).
// No polling: the normal refetch is enough. Notes are shown as plain text.

export function ReportedAbsences() {
  const [day, setDay] = useState(""); // "" = the school's today

  const { data: students } = useQuery<any[]>({ queryKey: ["/api/students"] });
  const { data: routes } = useQuery<any[]>({ queryKey: ["/api/routes"] });

  const { data, isLoading, isError, refetch, isFetching } = useQuery<unknown>({
    queryKey: ["/api/attendance", { date: day || "today" }],
    queryFn: () => apiRequest(day ? `/api/attendance?date=${encodeURIComponent(day)}` : "/api/attendance", "GET"),
    retry: false,
  });

  const lines = pickReportedAbsences(data, students, routes);

  return (
    <Card className="mb-6" data-testid="card-reported-absences">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarX className="w-6 h-6" />
          Absences reported by parents
        </CardTitle>
        <CardDescription>Children a parent said won't ride on this day.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <div className="min-w-0">
            <Label htmlFor="reported-absences-day">Day</Label>
            <Input
              id="reported-absences-day"
              type="date"
              value={day}
              onChange={(e) => setDay(e.target.value)}
              className="w-[170px]"
              data-testid="input-reported-absences-day"
            />
          </div>
          {day && (
            <Button variant="outline" size="sm" onClick={() => setDay("")} data-testid="button-reported-absences-today">
              Today
            </Button>
          )}
        </div>

        {isLoading ? (
          <p className="text-sm text-gray-500" data-testid="text-reported-absences-loading">Loading absences...</p>
        ) : isError ? (
          <div className="flex flex-wrap items-center gap-2" data-testid="text-reported-absences-error">
            <p className="text-sm text-red-600">Couldn't load absences. Try again.</p>
            <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching} data-testid="button-reported-absences-retry">
              Try again
            </Button>
          </div>
        ) : lines.length === 0 ? (
          <p className="text-sm text-gray-500" data-testid="text-reported-absences-none">No absences reported for this day.</p>
        ) : (
          <ul className="space-y-2" data-testid="list-reported-absences">
            {lines.map((line) => (
              <li key={line.id} className="rounded-md border p-3 min-w-0" data-testid={`row-reported-absence-${line.studentId}`}>
                <p className="font-medium break-words">{line.studentName}</p>
                <p className="text-sm text-gray-600 break-words">{line.routeName}</p>
                {line.note && <p className="mt-1 text-sm text-gray-800 whitespace-pre-wrap break-words">{line.note}</p>}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
