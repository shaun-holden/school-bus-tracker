/**
 * Q161: which route name(s) to show for a driver. A driver may hold more than
 * one usual route (routes.driverId, Q91); the shift route (users.assignedRouteId)
 * is set only while on duty. Pure, no imports.
 */

export type LabelRoute = { id: string; name: string; driverId?: string | null };
export type LabelDriver = { id: string; isOnDuty?: boolean | null; assignedRouteId?: string | null };
/** Q415: the label text, and whether the driver has any route (branch on this, never on the text). */
export type RouteLabel = { text: string; hasRoute: boolean };

/**
 * On duty with a shift route in the list → "On <name>". Otherwise every usual
 * route naming the driver, in list order, joined with ", ", or "No route".
 */
export function driverRouteLabel(driver: LabelDriver, routes: readonly LabelRoute[] | null | undefined): RouteLabel {
  const list = Array.isArray(routes) ? routes : [];
  if (driver.isOnDuty && driver.assignedRouteId) {
    const shift = list.find((r) => r.id === driver.assignedRouteId);
    if (shift) return { text: `On ${shift.name}`, hasRoute: true };
  }
  const usual = list.filter((r) => r.driverId === driver.id).map((r) => r.name);
  return usual.length > 0 ? { text: usual.join(", "), hasRoute: true } : { text: "No route", hasRoute: false };
}

/** The shift route first (if it is in the list), then the others in their order. */
export function shiftRouteFirst<T extends { id: string }>(routes: readonly T[], shiftRouteId: string | null | undefined): T[] {
  if (!shiftRouteId) return [...routes];
  return [...routes.filter((r) => r.id === shiftRouteId), ...routes.filter((r) => r.id !== shiftRouteId)];
}

/**
 * Q415: the driver's own routes: every usual route (driverId = the user) plus,
 * on duty, the shift route (assignedRouteId), which may be another driver's
 * usual route while covering. Each route once, in list order.
 */
export function myRoutes<T extends { id: string; driverId?: string | null }>(
  routes: readonly T[] | null | undefined,
  userId: string | null | undefined,
  isOnDuty: boolean | null | undefined,
  assignedRouteId: string | null | undefined,
): T[] {
  const list = Array.isArray(routes) ? routes : [];
  return list.filter((r) => (!!userId && r.driverId === userId) || (!!isOnDuty && !!assignedRouteId && r.id === assignedRouteId));
}
