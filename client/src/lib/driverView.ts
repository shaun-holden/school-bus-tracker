// Q294: a "Driver + Admin" (driver_admin) can open the driver screen at
// /driver and switch between it and the admin dashboard. Pure, no imports, so
// a Node unit test can pin the rule that App.tsx routes on (the Q246 pattern).
// The server still decides every driver action (isDriverRole, tenant checks).

export interface DriverViewUser {
  role?: string | null;
  companyStatus?: string | null;
  companyIsActive?: boolean | null;
}

/**
 * True only for a driver_admin of an approved, active school (the same
 * "active" test as App.tsx's isCompanyActive). A pending school's
 * driver_admin stays on the pending gate. A plain driver keeps its own '/'
 * route and is not routed through this; master admins keep theirs.
 */
export function canOpenDriverView(user: DriverViewUser | null | undefined): boolean {
  if (!user || user.role !== 'driver_admin') return false;
  return user.companyStatus === 'approved' && user.companyIsActive !== false;
}

/** The Driver view / Admin view switch shows for a driver_admin only. */
export function showViewSwitch(user: DriverViewUser | null | undefined): boolean {
  return user?.role === 'driver_admin';
}
