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

// Q384: a Driver + Admin who is driving stays in Driver view across a reload or
// an app restart. The last view is kept on this device, tied to the user id, and
// only ever set to "admin" by the Admin view click (never by landing on '/').
export const LAST_VIEW_KEY = 'sbt:lastView';

export type LastView = 'driver' | 'admin';

export interface StoredView {
  userId: string;
  view: LastView;
}

export interface ResumeUser extends DriverViewUser {
  id?: string | number | null;
  isOnDuty?: boolean | null;
}

/** Parses the stored value; anything malformed counts as nothing stored. */
export function parseStoredView(raw: string | null | undefined): StoredView | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<StoredView> | null;
    if (!v || typeof v.userId !== 'string' || (v.view !== 'driver' && v.view !== 'admin')) return null;
    return { userId: v.userId, view: v.view };
  } catch {
    return null;
  }
}

/**
 * True only when a driver_admin who can open Driver view lands on '/', is on
 * duty, and this device last had THIS user in Driver view. Every other role
 * and every other case stays where it is.
 */
export function shouldResumeDriverView(
  user: ResumeUser | null | undefined,
  location: string,
  stored: StoredView | null,
): boolean {
  if (location !== '/') return false;
  if (!user || !canOpenDriverView(user)) return false;
  if (user.isOnDuty !== true) return false;
  if (!stored || stored.view !== 'driver') return false;
  return user.id != null && stored.userId === String(user.id);
}

// Storage wrappers: localStorage can be missing, full or purged (iOS); any
// failure falls back to today's behaviour.
export function readLastView(): StoredView | null {
  try {
    return parseStoredView(globalThis.localStorage?.getItem(LAST_VIEW_KEY));
  } catch {
    return null;
  }
}

export function writeLastView(userId: string | number, view: LastView): void {
  try {
    globalThis.localStorage?.setItem(LAST_VIEW_KEY, JSON.stringify({ userId: String(userId), view }));
  } catch {
    // ignore
  }
}

export function clearLastView(): void {
  try {
    globalThis.localStorage?.removeItem(LAST_VIEW_KEY);
  } catch {
    // ignore
  }
}
