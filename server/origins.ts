// CORS / Origin-guard allowlist. Kept in its own module with no imports so
// tests (and anything else) can read it without loading the server or the DB.

// The live origins: the web site and the native apps' WebViews.
export const ALLOWED_ORIGINS: readonly string[] = [
  'capacitor://localhost',
  'ionic://localhost',
  'https://www.schoolbustracker.org',
  'https://schoolbustracker.org',
];

// Q85 (SC-6): a page served from http://localhost may call the API only in
// development and tests. Nothing shipped uses it (Android runs on
// https://localhost, iOS on capacitor://localhost).
export const DEV_ONLY_ORIGINS: readonly string[] = ['http://localhost'];

/** The allowlist for this environment. Anything but exactly 'development' or 'test' (unset included) gets the live list only. */
export function allowedOrigins(nodeEnv: string | undefined): readonly string[] {
  if (nodeEnv === 'development' || nodeEnv === 'test') {
    return [...ALLOWED_ORIGINS, ...DEV_ONLY_ORIGINS];
  }
  return ALLOWED_ORIGINS;
}
