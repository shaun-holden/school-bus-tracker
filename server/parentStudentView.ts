import type { Student } from '@shared/schema';

// Q275: what a parent reply may carry of a student row. students.parentId is
// the account the student was created under; since Q192 it grants nothing,
// and for a link-code parent it is ANOTHER user's id, so parents never get it
// (nor the row timestamps). Built from an explicit list of kept keys, so a
// column added to students later is not sent to parents by accident.
// Staff replies (admin, driver, master) keep the full row.

export const PARENT_STUDENT_KEYS = [
  'id',
  'companyId',
  'firstName',
  'lastName',
  'grade',
  'schoolId',
  'routeId',
  'stopId',
  'isActive',
] as const satisfies readonly (keyof Student)[];

export type ParentStudentView = Pick<Student, (typeof PARENT_STUDENT_KEYS)[number]>;

export function parentStudentView(student: Student): ParentStudentView {
  return {
    id: student.id,
    companyId: student.companyId,
    firstName: student.firstName,
    lastName: student.lastName,
    grade: student.grade,
    schoolId: student.schoolId,
    routeId: student.routeId,
    stopId: student.stopId,
    isActive: student.isActive,
  };
}
