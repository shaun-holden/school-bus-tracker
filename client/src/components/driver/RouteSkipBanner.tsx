import { useQuery } from "@tanstack/react-query";
import { CalendarX } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { driverSkipLine, type RouteSkipDto } from "@/lib/routeSkips";

// Q359: the driver's "Not running" banner. Information only: it reads the
// driver's no-bus days and shows them, and changes nothing else on the
// dashboard. One query, no polling. Renders nothing when the list is empty.
export function RouteSkipBanner() {
  const { data } = useQuery<RouteSkipDto[]>({
    queryKey: ["/api/driver/route-skips"],
    retry: false,
  });
  const items = Array.isArray(data) ? data : [];
  if (items.length === 0) return null;
  return (
    <Card className="mb-6 border-red-200 bg-red-50" data-testid="banner-driver-route-skips">
      <CardContent className="p-4 flex gap-3">
        <CalendarX className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
        <div className="space-y-1 text-sm text-red-900">
          {items.map((s) => (
            <p key={s.id} className="font-medium">{driverSkipLine(s)}</p>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
