import { useQuery } from "@tanstack/react-query";
import { CalendarX } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { bannerItems, parentSkipLine, type ParentRouteSkipDto } from "@/lib/routeSkips";

// Q359: the parent's "No pickup" banner. One query, no polling (the native
// push foreground refresh invalidates its key). Renders nothing when there is
// no current or upcoming no-bus day on a linked child's route.
export function RouteSkipBanner() {
  const { data } = useQuery<ParentRouteSkipDto[]>({
    queryKey: ["/api/parent/route-skips"],
    retry: false,
  });
  const items = Array.isArray(data) ? data : [];
  if (items.length === 0) return null;
  const { shown, more } = bannerItems(items);
  return (
    <Card className="mb-6 border-red-200 bg-red-50" data-testid="banner-parent-route-skips">
      <CardContent className="p-4 flex gap-3">
        <CalendarX className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
        <div className="space-y-1 text-sm text-red-900">
          {shown.map((s) => (
            <p key={s.id} className="font-medium">{parentSkipLine(s)}</p>
          ))}
          {more > 0 && <p className="text-red-700">+{more} more</p>}
        </div>
      </CardContent>
    </Card>
  );
}
