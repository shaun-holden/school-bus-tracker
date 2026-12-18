/**
 * Q161: which route name(s) to show for a driver. A driver may hold more than
 * one usual route (routes.driverId, Q91); the shift route (users.assignedRouteId)
 * is set only while on duty. Pure, no imports.
 */

export type LabelRoute = { id: string; name: string; driverId?: string | null };
export type LabelDriver = { id: string; isOnDuty?: boolean | null; assignedRouteId?: string | null };

/**
 * On duty with a shift route in the list → "On <name>". Otherwise every usual
 * route naming the driver, in list order, joined with ", ", or "No route".
 */
export function driverRouteLabel(driver: LabelDriver, routes: readonly LabelRoute[] | null | undefined): string {
  const list = Array.isArray(routes) ? routes : [];
  if (driver.isOnDuty && driver.assignedRouteId) {
    const shift = list.find((r) => r.id === driver.assignedRouteId);
    if (shift) return `On ${shift.name}`;
  }
  const usual = list.filter((r) => r.driverId === driver.id).map((r) => r.name);
  return usual.length > 0 ? usual.join(", ") : "No route";
}

/** The shift route first (if it is in the list), then the others in their order. */
export function shiftRouteFirst<T extends { id: string }>(routes: readonly T[], shiftRouteId: string | null | undefined): T[] {
  if (!shiftRouteId) return [...routes];
  return [...routes.filter((r) => r.id === shiftRouteId), ...routes.filter((r) => r.id !== shiftRouteId)];
}
