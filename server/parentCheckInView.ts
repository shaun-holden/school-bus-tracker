import type { Bus, StudentAttendance, StudentCheckIn } from '@shared/schema';

// Q280: what a parent reply may carry of a check-in row, a driver-marked
// attendance row and the bus next to a child (the model is Q275's
// parentStudentView). A check-in row holds parentId (the parent who turned
// check-in on, maybe a co-guardian), driverId (the driver who confirmed
// boarding) and deviceId; an attendance row holds driverId. Parents get none
// of these: each view is built field by field from an explicit list, so a
// column added later is not sent to parents by accident. Staff and driver
// replies keep the full rows.

export const PARENT_CHECK_IN_KEYS = [
  'id',
  'studentId',
  'routeId',
  'busId',
  'status',
  'checkInDate',
  'boardedAt',
  'droppedOffAt',
] as const satisfies readonly (keyof StudentCheckIn)[];

export type ParentCheckInView = Pick<StudentCheckIn, (typeof PARENT_CHECK_IN_KEYS)[number]> & {
  /** True when the caller is the parent who turned check-in on. */
  enabledByMe: boolean;
};

export function parentCheckInView(row: StudentCheckIn, callerId: string): ParentCheckInView {
  return {
    id: row.id,
    studentId: row.studentId,
    routeId: row.routeId,
    busId: row.busId,
    status: row.status,
    checkInDate: row.checkInDate,
    boardedAt: row.boardedAt,
    droppedOffAt: row.droppedOffAt,
    enabledByMe: row.parentId === callerId,
  };
}

export const PARENT_ATTENDANCE_KEYS = [
  'id',
  'studentId',
  'routeId',
  'status',
  'attendanceDate',
  'droppedOffAt',
  // Q397: 'am' | 'pm' | null (null = am). Not personal data.
  'run',
] as const satisfies readonly (keyof StudentAttendance)[];

export type ParentAttendanceView = Pick<StudentAttendance, (typeof PARENT_ATTENDANCE_KEYS)[number]>;

export function parentAttendanceView(row: StudentAttendance): ParentAttendanceView {
  return {
    id: row.id,
    studentId: row.studentId,
    routeId: row.routeId,
    status: row.status,
    attendanceDate: row.attendanceDate,
    droppedOffAt: row.droppedOffAt,
    run: row.run,
  };
}

export const PARENT_BUS_KEYS = ['id', 'busNumber', 'status'] as const satisfies readonly (keyof Bus)[];

export type ParentBusView = Pick<Bus, (typeof PARENT_BUS_KEYS)[number]>;

export function parentBusView(bus: Bus): ParentBusView {
  return {
    id: bus.id,
    busNumber: bus.busNumber,
    status: bus.status,
  };
}
