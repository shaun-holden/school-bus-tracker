import { describe, it, expect } from 'vitest';
import { existsSync } from 'fs';
import { resolve } from 'path';

// Q380 (DEAD-10, DEAD-11): these client files had no importer and were deleted.
// Red if any of them comes back unnoticed.
const DELETED = [
  'client/src/components/admin/DriverTaskAssignment.tsx',
  'client/src/components/admin/LiveFleetStatus.tsx',
  'client/src/components/admin/QuickActions.tsx',
  'client/src/components/admin/RouteManagement.tsx',
  'client/src/components/admin/StudentManagement.tsx',
  'client/src/components/driver/AttendanceCard.tsx',
  'client/src/components/driver/CurrentRouteCard.tsx',
  'client/src/components/driver/DriverTasks.tsx',
  'client/src/components/driver/VehicleStatusCard.tsx',
  'client/src/pages/master-admin-dashboard.tsx',
  'client/src/components/ui/checkbox.tsx',
];

describe('Q380 orphan client files stay deleted', () => {
  it.each(DELETED)('%s does not exist (red if it is recreated)', (rel) => {
    expect(existsSync(resolve(__dirname, '..', rel))).toBe(false);
  });

  it('the live ParentQuickActions is kept', () => {
    expect(existsSync(resolve(__dirname, '..', 'client/src/components/parent/ParentQuickActions.tsx'))).toBe(true);
  });
});
