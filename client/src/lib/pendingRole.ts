// Q226: the role picked on the landing page before sign-in, kept in
// sessionStorage until App.tsx applies it. Every storage call is in try/catch
// (private mode and the iOS WKWebView can throw). No imports.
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
