// Q280 unit: each parent view's keys equal its explicit list, so a column
// added to a table later (or a key added to a view) is not sent to parents by
// accident. The rows below fill EVERY column, staff ids included.
import { describe, it, expect } from 'vitest';
import type { Bus, StudentAttendance, StudentCheckIn } from '@shared/schema';
import {
  parentAttendanceView,
  parentBusView,
  parentCheckInView,
  PARENT_ATTENDANCE_KEYS,
  PARENT_BUS_KEYS,
  PARENT_CHECK_IN_KEYS,
} from '../server/parentCheckInView';

const now = new Date('2026-12-08T12:00:00Z');

const checkIn: StudentCheckIn = {
  id: 'ci-1', companyId: 'co-1', studentId: 'st-1', parentId: 'co-guardian', driverId: 'drv-1',
  routeId: 'rt-1', busId: 'bus-1', deviceId: 'dev-1', status: 'boarded',
  checkInDate: now, boardedAt: now, droppedOffAt: null, createdAt: now,
};

const attendance: StudentAttendance = {
  id: 'at-1', companyId: 'co-1', studentId: 'st-1', driverId: 'drv-1', routeId: 'rt-1',
  attendanceDate: now, status: 'present', droppedOffAt: null, notes: 'note', createdAt: now, updatedAt: now, run: 'pm',
};

const bus: Bus = {
  id: 'bus-1', companyId: 'co-1', busNumber: 'A-100', make: 'M', model: 'X', year: 2020, capacity: 40,
  licensePlate: 'PLATE', driverId: 'drv-1', currentRouteId: 'rt-1', status: 'idle',
  currentLatitude: '1.0', currentLongitude: '2.0', speed: '0', fuelLevel: 'full', mileage: 1,
  lastMaintenanceDate: now, nextMaintenanceDate: now, insuranceExpiry: now, registrationExpiry: now,
  lastUpdated: now, createdAt: now,
};

describe('Q280 parent views: keys are exactly the explicit lists', () => {
  it('parentCheckInView: the check-in list plus enabledByMe; never parentId, driverId, deviceId, companyId or createdAt (red if deviceId joins the list)', () => {
    const v = parentCheckInView(checkIn, 'someone-else');
    expect(Object.keys(v).sort()).toEqual([...PARENT_CHECK_IN_KEYS, 'enabledByMe'].sort());
    expect([...PARENT_CHECK_IN_KEYS].sort()).toEqual(['boardedAt', 'busId', 'checkInDate', 'droppedOffAt', 'id', 'routeId', 'status', 'studentId']);
    for (const k of ['parentId', 'driverId', 'deviceId', 'companyId', 'createdAt']) expect(v).not.toHaveProperty(k);
    expect(v.enabledByMe).toBe(false);
    expect(parentCheckInView(checkIn, 'co-guardian').enabledByMe).toBe(true);
  });

  it('parentAttendanceView: the attendance list only; never driverId, notes or timestamps', () => {
    const v = parentAttendanceView(attendance);
    expect(Object.keys(v).sort()).toEqual([...PARENT_ATTENDANCE_KEYS].sort());
    expect([...PARENT_ATTENDANCE_KEYS].sort()).toEqual(['attendanceDate', 'droppedOffAt', 'id', 'routeId', 'run', 'status', 'studentId']);
    for (const k of ['driverId', 'notes', 'companyId', 'createdAt', 'updatedAt']) expect(v).not.toHaveProperty(k);
  });

  it('parentBusView: id, busNumber, status only; never driverId or other staff fields', () => {
    const v = parentBusView(bus);
    expect(Object.keys(v).sort()).toEqual([...PARENT_BUS_KEYS].sort());
    expect([...PARENT_BUS_KEYS].sort()).toEqual(['busNumber', 'id', 'status']);
    expect(v).not.toHaveProperty('driverId');
  });
});
