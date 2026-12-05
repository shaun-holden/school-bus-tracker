// Q249 (red-team run 1, MINOR-1): the security headers every response carries.
// Kept in its own module with no imports (like server/origins.ts) so the list
// can be unit-tested without loading the server or the database.
//
// Content-Security-Policy is ONLY `frame-ancestors 'none'` for now: a full CSP
// (script-src etc.) would break Vite dev and needs the fonts / map tiles /
// Firebase source list, which is a later brief.
// HSTS is production-only (localhost is never pinned) and has no
// includeSubDomains / preload: other schoolbustracker.org subdomains are not
// known from the repo.

/** The response headers for this environment. HSTS only when nodeEnv is exactly 'production'. */
export function securityHeaders(nodeEnv: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "frame-ancestors 'none'",
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };
  if (nodeEnv === 'production') {
    headers['Strict-Transport-Security'] = 'max-age=31536000';
  }
  return headers;
}
