/**
 * Q417: what the /api/auth/user answer says about signing in.
 * - 'in': a user came back.
 * - 'out': the server said signed out (a 401/403 gives null).
 * - 'unknown': user undefined: no answer yet, or the call failed with an error
 *   (offline, server error). Never treated as signed out.
 * Pure.
 */
export type AuthState = 'in' | 'out' | 'unknown';

export function authState(user: unknown, _error: unknown): AuthState {
  if (user) return 'in';
  if (user === null) return 'out';
  return 'unknown';
}
