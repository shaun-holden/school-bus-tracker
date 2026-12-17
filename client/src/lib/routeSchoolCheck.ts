// Q389: warn the office when a route has students whose school isn't on that
// route (decision T1: a warning, never a block). Pure, no imports, so a Node
// unit test can import it.
//
// "On the route" = the route's route_schools list (GET /api/routes/:id/schools,
// whose rows carry the school's `id`): the same rule as the Add/Edit Student
// check and "Schools Active on This Route".

export type CheckStudent = {
  id: string;
  routeId?: string | null;
  schoolId?: string | null;
  isActive?: boolean | null;
};

/**
 * The active students on this route whose school is set but isn't one of the
 * route's schools. While either list is still loading (or failed), none: never
 * a false warning.
 */
export function studentsOffRoute<S extends CheckStudent>(
  students: S[] | null | undefined,
  routeId: string,
  routeSchoolIds: string[] | null | undefined,
): S[] {
  if (!Array.isArray(students) || !Array.isArray(routeSchoolIds)) return [];
  const onRoute = new Set(routeSchoolIds);
  return students.filter(
    (s) => s.isActive !== false && s.routeId === routeId && !!s.schoolId && !onRoute.has(s.schoolId),
  );
}

/** The ids of a route's schools from the GET /api/routes/:id/schools reply; null while it isn't a list. */
export function routeSchoolIdsOf(reply: unknown): string[] | null {
  if (!Array.isArray(reply)) return null;
  return reply.map((s) => (s as { id?: unknown })?.id).filter((id): id is string => typeof id === "string");
}

export type OffRouteSchool = { schoolId: string; name: string; count: number };

/** Per school (name + how many students), largest first. School names only, never student names. */
export function offRouteSchools(
  offRoute: CheckStudent[],
  schools: { id: string; name?: string | null }[] | null | undefined,
): OffRouteSchool[] {
  const names = new Map((Array.isArray(schools) ? schools : []).map((s) => [s.id, s.name ?? ""]));
  const counts = new Map<string, number>();
  for (const s of offRoute) {
    if (s.schoolId) counts.set(s.schoolId, (counts.get(s.schoolId) ?? 0) + 1);
  }
  return Array.from(counts, ([schoolId, count]) => ({ schoolId, name: names.get(schoolId) || "Unknown school", count })).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  );
}
