// Q481 (DUP-5): the rows of the office's "Absences reported by parents" card,
// picked from GET /api/attendance (the school's attendance rows for one day).
// Pure, so it is tested directly.
//  - Only rows with isAbsent true (parent-reported absences).
//  - One line per child and day: the newest report (createdAt, then id).
//  - Names from the student and route lists the dashboard already loads;
//    a child or route not found shows "Unknown student" / "No route".

export type AttendanceRowDto = {
  id: string;
  studentId: string;
  routeId?: string | null;
  date?: string | null;
  isAbsent?: boolean | null;
  notes?: string | null;
  createdAt?: string | null;
};

export type ReportedAbsenceLine = {
  id: string;
  studentId: string;
  studentName: string;
  routeName: string;
  note: string;
};

export const UNKNOWN_STUDENT = "Unknown student";
export const NO_ROUTE = "No route";

type Named = { id: string; firstName?: string | null; lastName?: string | null; name?: string | null };

const dayOf = (row: AttendanceRowDto): string => (row.date ?? "").slice(0, 10);
const timeOf = (row: AttendanceRowDto): number => {
  const t = row.createdAt ? Date.parse(row.createdAt) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

export function pickReportedAbsences(
  rows: unknown,
  students: unknown,
  routes: unknown,
): ReportedAbsenceLine[] {
  const list = Array.isArray(rows) ? (rows as AttendanceRowDto[]) : [];
  const studentById = new Map<string, Named>();
  if (Array.isArray(students)) for (const s of students as Named[]) if (s && s.id) studentById.set(s.id, s);
  const routeById = new Map<string, Named>();
  if (Array.isArray(routes)) for (const r of routes as Named[]) if (r && r.id) routeById.set(r.id, r);

  // The newest absence row per child and day.
  const newest = new Map<string, AttendanceRowDto>();
  for (const row of list) {
    if (!row || row.isAbsent !== true || !row.studentId) continue;
    const key = `${row.studentId}|${dayOf(row)}`;
    const seen = newest.get(key);
    if (!seen || timeOf(row) > timeOf(seen) || (timeOf(row) === timeOf(seen) && row.id > seen.id)) {
      newest.set(key, row);
    }
  }

  const lines = Array.from(newest.values()).map((row) => {
    const s = studentById.get(row.studentId);
    const fullName = s ? `${s.firstName ?? ""} ${s.lastName ?? ""}`.trim() : "";
    const r = row.routeId ? routeById.get(row.routeId) : undefined;
    return {
      id: row.id,
      studentId: row.studentId,
      studentName: fullName || UNKNOWN_STUDENT,
      routeName: (r?.name ?? "").trim() || NO_ROUTE,
      note: row.notes ?? "",
    };
  });
  // A steady order: by child's name, then id.
  return lines.sort((a, b) => a.studentName.localeCompare(b.studentName) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
