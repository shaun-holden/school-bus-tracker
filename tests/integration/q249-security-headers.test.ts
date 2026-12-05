// Q249: every response carries the security headers and no x-powered-by.
// Real HTTP through createApp(). The tests run with NODE_ENV=test, so no
// Strict-Transport-Security is expected here (the production list is pinned in
// tests/security-headers.test.ts).
import { describe, it, expect } from 'vitest';
import type supertest from 'supertest';
import { useIntegrationHarness } from './harness';

const h = useIntegrationHarness();

function expectSecurityHeaders(res: supertest.Response) {
  expect(res.headers['x-content-type-options']).toBe('nosniff');
  expect(res.headers['x-frame-options']).toBe('DENY');
  expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(res.headers['x-powered-by']).toBeUndefined();
}

describe('Q249 security headers', () => {
  it("an /api 404 carries the headers and no x-powered-by (red if app.disable('x-powered-by') or the securityHeaders app.use middleware is removed)", async () => {
    const res = await h.anon().get('/api/q249-does-not-exist');
    expect(res.status).toBe(404);
    expectSecurityHeaders(res);
    // NODE_ENV=test: HSTS is production-only.
    expect(res.headers['strict-transport-security']).toBeUndefined();
  });

  it('the iPhone app preflight still answers with its allowed origin AND carries the headers (red if the securityHeaders middleware moves below the CORS layer)', async () => {
    const res = await h
      .anon()
      .options('/api/auth/login')
      .set('Origin', 'capacitor://localhost')
      .set('Access-Control-Request-Method', 'POST');
    expect(res.status).toBeLessThan(300);
    expect(res.headers['access-control-allow-origin']).toBe('capacitor://localhost');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expectSecurityHeaders(res);
  });

  it('the Stripe webhook route with no signature still answers 400 and carries the headers (red if the securityHeaders middleware sits below the webhook route)', async () => {
    const res = await h
      .anon()
      .post('/api/stripe/webhook')
      .set('Content-Type', 'application/json')
      .send('{}');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Missing stripe-signature' });
    expectSecurityHeaders(res);
  });

  it('a normal JSON API answer (signed-out /api/auth/user) carries the headers too', async () => {
    const res = await h.anon().get('/api/auth/user');
    expect(res.status).toBe(401);
    expectSecurityHeaders(res);
  });
});
