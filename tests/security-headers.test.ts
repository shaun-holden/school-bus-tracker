// Q249: the pure header list in server/securityHeaders.ts (no database).
// The HTTP-level checks (every response carries them, no x-powered-by, the
// preflight and the webhook) are in tests/integration/q249-security-headers.test.ts.
import { describe, it, expect } from 'vitest';
import { securityHeaders } from '../server/securityHeaders';

const BASE = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

describe('Q249 securityHeaders(nodeEnv)', () => {
  it("production: exactly the four base headers plus HSTS max-age=31536000 with no includeSubDomains (red if a value changes or HSTS gains includeSubDomains / preload)", () => {
    const h = securityHeaders('production');
    expect(h).toEqual({ ...BASE, 'Strict-Transport-Security': 'max-age=31536000' });
    expect(Object.keys(h).sort()).toEqual([...Object.keys(BASE), 'Strict-Transport-Security'].sort());
    expect(h['Strict-Transport-Security']).not.toMatch(/includeSubDomains|preload/i);
  });

  it.each(['development', 'test', undefined, 'Production', ''])(
    "%s: exactly the four base headers, no Strict-Transport-Security (red if the nodeEnv === 'production' check is dropped)",
    (env) => {
      const h = securityHeaders(env);
      expect(h).toEqual(BASE);
      expect(Object.keys(h).sort()).toEqual(Object.keys(BASE).sort());
    },
  );

  it('CSP is ONLY frame-ancestors (no script-src yet: it would break Vite dev)', () => {
    expect(securityHeaders('production')['Content-Security-Policy']).toBe("frame-ancestors 'none'");
  });

  it('returns a fresh object each call (a caller changing it cannot leak into the next)', () => {
    const a = securityHeaders('test');
    a['X-Frame-Options'] = 'SAMEORIGIN';
    expect(securityHeaders('test')['X-Frame-Options']).toBe('DENY');
  });
});
