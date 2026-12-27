// Q491 (DUP-15): the combined role checks the screens used to write out by
// hand. Pure, no imports, so plain unit tests can pin them. Single-role checks
// (`role === 'parent'`) stay written out where they are.

type RoleLike = string | null | undefined;

/** The school's office: an admin or a Driver + Admin. */
export function isOfficeRole(role: RoleLike): boolean {
  return role === 'admin' || role === 'driver_admin';
}

/** Someone who drives: a driver or a Driver + Admin. */
export function isStaffDriverRole(role: RoleLike): boolean {
  return role === 'driver' || role === 'driver_admin';
}

/** A master admin who is not acting as a school (not impersonating). */
export function isPlainMaster(
  user: { role?: RoleLike; _masterAdminImpersonating?: boolean | null } | null | undefined,
): boolean {
  return user?.role === 'master_admin' && !user?._masterAdminImpersonating;
}
