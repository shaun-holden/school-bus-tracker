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

describe('Q148 Cache-Control no-store on every /api reply', () => {
  it('the /api 404 is no-store (red if the /api no-store middleware is removed or its value changes)', async () => {
    const res = await h.anon().get('/api/q148-does-not-exist');
    expect(res.status).toBe(404);
    expect(res.headers['cache-control']).toBe('no-store');
    // Q410: the HTTP/1.0 form too (red if the Pragma line is removed).
    expect(res.headers['pragma']).toBe('no-cache');
  });

  it('a signed-out 401 is no-store (red if the middleware is mounted after registerRoutes)', async () => {
    const res = await h.anon().get('/api/auth/user');
    expect(res.status).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('a signed-in 200 is no-store (red if the middleware is mounted after registerRoutes)', async () => {
    const adminA = await h.loginAs('adminA');
    const res = await adminA.get('/api/auth/user');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('an allowed-origin CORS preflight on /api is no-store (red if the middleware sits below the CORS layer)', async () => {
    const res = await h
      .anon()
      .options('/api/auth/login')
      .set('Origin', 'capacitor://localhost')
      .set('Access-Control-Request-Method', 'POST');
    expect(res.status).toBeLessThan(300);
    expect(res.headers['access-control-allow-origin']).toBe('capacitor://localhost');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('a non-/api path is not given no-store (red if the middleware is mounted on every path); /healthz keeps its own no-store', async () => {
    // The test app serves no client files, so an unmatched non-/api path falls
    // through to Express's default 404.
    const res = await h.anon().get('/q148-not-api');
    expect(res.status).toBe(404);
    expect(res.headers['cache-control']).toBeUndefined();
    expect(res.headers['pragma']).toBeUndefined();

    const health = await h.anon().get('/healthz');
    expect(health.status).toBe(200);
    expect(health.headers['cache-control']).toBe('no-store');
  });

  // Q410: the edge replies that answer before the API routes.
  it('the Stripe webhook 400 (no signature) is no-store (red if the /api no-store middleware moves below the Stripe webhook route)', async () => {
    const res = await h
      .anon()
      .post('/api/stripe/webhook')
      .set('Content-Type', 'application/json')
      .send('{}');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Missing stripe-signature' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['pragma']).toBe('no-cache');
  });

  it('the cross-site write 403 is no-store (red if the /api no-store middleware moves below the Origin guard)', async () => {
    const res = await h
      .anon()
      .post('/api/auth/login')
      .set('Origin', 'https://q410-evil.example')
      .send({ email: 'x@example.test', password: 'x' });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: 'Cross-site request blocked' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['pragma']).toBe('no-cache');
  });

  it('the malformed-JSON 400 is no-store (red if the error handler drops headers or the /api no-store middleware moves after the JSON body parser)', async () => {
    const res = await h
      .anon()
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{bad');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'Malformed JSON' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['pragma']).toBe('no-cache');
  });

  it('an upper-case /API/ path is no-store (red if the /api no-store middleware is made case-sensitive, e.g. a req.path.startsWith(\'/api\') check)', async () => {
    const res = await h.anon().get('/API/q410-does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Not found' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['pragma']).toBe('no-cache');
  });
});
