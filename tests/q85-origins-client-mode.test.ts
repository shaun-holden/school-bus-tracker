// Q85: http://localhost is an allowed origin in development and tests only
// (SC-6), and outside development the server refuses to start without the
// built client instead of falling back to the Vite dev server (SC-7).
// Unit: no server, no database.
import { describe, it, expect } from 'vitest';
import { ALLOWED_ORIGINS, DEV_ONLY_ORIGINS, allowedOrigins } from '../server/origins';
import { isCrossSiteWriteBlocked } from '../server/authGate';
import { clientMode } from '../server/clientMode';

const LIVE = [
  'capacitor://localhost',
  'ionic://localhost',
  'https://www.schoolbustracker.org',
  'https://schoolbustracker.org',
];

describe('Q85 origins', () => {
  it('ALLOWED_ORIGINS has the four live origins and NOT http://localhost', () => {
    expect([...ALLOWED_ORIGINS].sort()).toEqual([...LIVE].sort());
    expect(ALLOWED_ORIGINS).not.toContain('http://localhost');
    expect(DEV_ONLY_ORIGINS).toEqual(['http://localhost']);
  });

  it.each(['production', undefined, 'staging', '', 'Development'])(
    "allowedOrigins adds DEV_ONLY_ORIGINS only for exactly 'development' or 'test': %s → live list only",
    (env) => {
      const list = allowedOrigins(env);
      expect(list).not.toContain('http://localhost');
      expect([...list].sort()).toEqual([...LIVE].sort());
    },
  );

  it.each(['development', 'test'])("allowedOrigins(%s) includes http://localhost plus the live list", (env) => {
    const list = allowedOrigins(env);
    expect(list).toContain('http://localhost');
    for (const o of LIVE) expect(list).toContain(o);
  });

  it('the cross-site write guard with the production list blocks http://localhost and allows capacitor://localhost', () => {
    const self = 'https://www.schoolbustracker.org';
    expect(isCrossSiteWriteBlocked('POST', '/api/x', 'http://localhost', self, allowedOrigins('production'))).toBe(true);
    expect(isCrossSiteWriteBlocked('POST', '/api/x', 'capacitor://localhost', self, allowedOrigins('production'))).toBe(false);
  });
});

describe('Q85 clientMode', () => {
  it("'vite' only when nodeEnv === 'development' (built files or not)", () => {
    expect(clientMode('development', false)).toBe('vite');
    expect(clientMode('development', true)).toBe('vite');
  });

  it("'static' outside development when the built client exists", () => {
    expect(clientMode('production', true)).toBe('static');
  });

  it("'refuse' outside development when the built client is missing (never Vite)", () => {
    expect(clientMode('production', false)).toBe('refuse');
    expect(clientMode(undefined, false)).toBe('refuse');
    expect(clientMode('staging', false)).toBe('refuse');
  });
});
