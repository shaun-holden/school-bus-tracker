// Q261: the app's global error handler never echoes a 5xx error's message and
// logs only errorCode(err); route save (POST/PATCH /api/routes) answers a bad
// body with details = the ZodError's { path, message } only, never the value
// that was sent. 1 login (MAX_LOGINS_PER_FILE is 8).
import { describe, it, expect, beforeAll, afterEach, vi, type MockInstance } from 'vitest';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import supertest from 'supertest';
import { useIntegrationHarness, type Agent } from './harness';

const h = useIntegrationHarness();
const SECRET = 'secret detail a@b.example';
const DISTINCT = 'q261-distinct-received-value';
let adminA: Agent;
let errSpy: MockInstance | undefined;
let logged: string[] = [];

type Layer = { handle: RequestHandler | ErrorRequestHandler };
type RouterLike = { stack?: Layer[] } | undefined;

// The app's own error handler: the last 4-argument layer createApp registered.
// Express 4 keeps the router at app._router, Express 5 at app.router (Q263).
function appErrorHandler(): ErrorRequestHandler {
  const app = h.app as unknown as { _router?: RouterLike; router?: RouterLike };
  const stack = app._router?.stack ?? app.router?.stack;
  if (!stack) throw new Error('no router stack on the app (neither app._router nor app.router)');
  const handlers = stack.filter((l) => l.handle.length === 4);
  const last = handlers[handlers.length - 1];
  if (!last) throw new Error('no error handler on the app');
  return last.handle as ErrorRequestHandler;
}

// A small app whose routes throw, with the real error handler behind them.
function throwingApp(err: Error) {
  const mini = express();
  mini.get('/throw', () => {
    throw err;
  });
  mini.use(appErrorHandler());
  return supertest(mini);
}

function captureErrors() {
  logged = [];
  errSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    logged.push(args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? `${a.message} ${a.stack ?? ''}` : JSON.stringify(a) ?? String(a))).join(' '));
  });
}

beforeAll(async () => {
  adminA = await h.loginAs('adminA');
});

afterEach(() => {
  errSpy?.mockRestore();
  errSpy = undefined;
});

describe('Q261 app.ts global error handler', () => {
  it("1. a 500: `status >= 500 ? \"Internal Server Error\"` → body is the generic message, never the error's text; the log carries errorCode(err) = 'Error'", async () => {
    captureErrors();
    const res = await throwingApp(new Error(SECRET)).get('/throw');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Internal Server Error' });
    expect(JSON.stringify(res.body)).not.toContain('a@b.example');
    expect(errSpy).toHaveBeenCalledWith('Unhandled error:', 'Error');
    for (const l of logged) expect(l).not.toContain('a@b.example');
  });

  it('2. below 500 a fixed text (Q281): a thrown error with status 400 and no body-parser type → 400 "Bad request", never its message', async () => {
    captureErrors();
    const res = await throwingApp(Object.assign(new Error('q261 bad input'), { status: 400 })).get('/throw');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'Bad request' });
    expect(errSpy).toHaveBeenCalledWith('Unhandled error:', 'Error');
  });

  it('2b. the real app: a malformed JSON body → 400 from the body parser, through the same handler, logged by name only', async () => {
    captureErrors();
    const res = await h.anon().post('/api/messages').set('Content-Type', 'application/json').send(`{"q261": "${DISTINCT}"`);
    expect(res.status).toBe(400);
    expect(typeof res.body.message).toBe('string');
    expect(errSpy).toHaveBeenCalledWith('Unhandled error:', 'SyntaxError');
    for (const l of logged) expect(l).not.toContain(DISTINCT);
  });
});

describe('Q261 route save details', () => {
  type Issue = { path: unknown; message: unknown };
  const checkDetails = (body: { message?: unknown; details?: unknown }) => {
    expect(body.message).toBe('Invalid route data');
    expect(Array.isArray(body.details)).toBe(true);
    const details = body.details as Issue[];
    expect(details.length).toBeGreaterThan(0);
    for (const d of details) {
      expect(Object.keys(d).sort()).toEqual(['message', 'path']);
      expect(Array.isArray(d.path)).toBe(true);
      expect(typeof d.message).toBe('string');
    }
    expect(JSON.stringify(body)).not.toContain(DISTINCT);
  };

  it('3. POST /api/routes with a bad body: `validationError instanceof z.ZodError ? { details: issues.map({ path, message }) }` → 400, never the received value', async () => {
    const res = await adminA.post('/api/routes').send({ name: 'Q261 route', estimatedDuration: DISTINCT });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    checkDetails(res.body);
    expect((res.body.details as Issue[]).some((d) => JSON.stringify(d.path) === '["estimatedDuration"]')).toBe(true);
  });

  it('3b. PATCH /api/routes/:id with a bad body: the same details shape, never the received value', async () => {
    const res = await adminA.patch(`/api/routes/${h.ids.routeA}`).send({ estimatedDuration: DISTINCT });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    checkDetails(res.body);
  });
});
