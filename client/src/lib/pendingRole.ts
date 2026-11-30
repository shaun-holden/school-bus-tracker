// Q226: the role picked on the landing page before sign-in, kept in
// sessionStorage until App.tsx applies it. Every storage call is in try/catch
// (private mode and the iOS WKWebView can throw). No imports.
// Q231: the pick is applied only right after a new sign-up (the marker below).
// Q235: and only to that new account (the marker holds its id).
export const PENDING_ROLE_KEY = "pendingRole";

export function readPendingRole(): string | null {
  try {
    return sessionStorage.getItem(PENDING_ROLE_KEY);
  } catch {
    return null;
  }
}

export function setPendingRole(role: string): void {
  try {
    sessionStorage.setItem(PENDING_ROLE_KEY, role);
  } catch {
    // storage unavailable
  }
}

export function clearPendingRole(): void {
  try {
    sessionStorage.removeItem(PENDING_ROLE_KEY);
  } catch {
    // storage unavailable
  }
}

// Q231: a one-time "just signed up" marker, set only by a successful sign-up.
// App.tsx applies a landing-page pick only while it is set, so a pick never
// changes an existing account that signs in later.
// Q235: the marker holds the new user's id (an opaque id, not PII), so it
// applies only to the account that was just created.
export const JUST_SIGNED_UP_KEY = "justSignedUp";

export function markJustSignedUp(userId: string): void {
  try {
    sessionStorage.setItem(JUST_SIGNED_UP_KEY, userId);
  } catch {
    // storage unavailable
  }
}

// Q235: true only when the marker holds this user's id.
export function readJustSignedUp(userId: string): boolean {
  if (!userId) return false;
  try {
    return sessionStorage.getItem(JUST_SIGNED_UP_KEY) === userId;
  } catch {
    return false;
  }
}

export function clearJustSignedUp(): void {
  try {
    sessionStorage.removeItem(JUST_SIGNED_UP_KEY);
  } catch {
    // storage unavailable
  }
}

// Q231: the role to send for this signed-in user, or null. A pick is used only
// with the marker and only when it differs from the user's role; in every
// other case the pick and the marker are dropped here, so nothing is sent.
// Q235: the marker must hold this user's id, so a pick never reaches another account.
export function pendingRoleToApply(
  currentRole: string | null | undefined,
  userId: string,
): string | null {
  const pick = readPendingRole();
  if (pick && readJustSignedUp(userId) && pick !== currentRole) return pick;
  clearPendingRole();
  clearJustSignedUp();
  return null;
}
