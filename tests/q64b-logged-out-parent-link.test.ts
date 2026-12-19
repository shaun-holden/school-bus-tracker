// Q64b: a web push tap opens /parent or /parent/notifications (Q64). Q417: a
// signed-out visitor on those paths is sent to sign in and back
// (/auth?redirect=<that path>); a failed sign-in check (offline) shows a retry. Unit test, no DB: client/src/App.tsx is read
// as text (a .tsx can't be imported here), the way
// tests/account-deletion-client.test.ts does.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const app = readFileSync(resolve(__dirname, '..', 'client/src/App.tsx'), 'utf8');

const switchStart = app.indexOf('<Switch>');
const switchEnd = app.indexOf('</Switch>', switchStart);
const routes = app.slice(switchStart, switchEnd);
const supportAt = routes.indexOf('<Route path="/support" component={Support} />');
const authStart = routes.indexOf('{!isAuthenticated ? (');
const notFoundAt = routes.indexOf('<Route component={NotFound} />');

const PATHS = ['/parent', '/parent/notifications'] as const;
const redirectLine = (path: string): string =>
  `{auth === 'out' && <Route path="${path}"><Redirect to="/auth?redirect=${path}" replace /></Route>}`;
const offlineLine = (path: string): string =>
  `{auth === 'unknown' && <Route path="${path}" component={AuthUnreachable} />}`;
const count = (text: string, needle: string): number => text.split(needle).length - 1;

describe('Q64b logged-out redirects for the push link paths', () => {
  it('finds the Switch, /support, the isAuthenticated ternary and NotFound', () => {
    expect(switchStart).toBeGreaterThan(-1);
    expect(switchEnd).toBeGreaterThan(switchStart);
    expect(supportAt).toBeGreaterThan(-1);
    expect(authStart).toBeGreaterThan(supportAt);
    expect(notFoundAt).toBeGreaterThan(authStart);
  });

  for (const path of PATHS) {
    it(`${path} has exactly one route gated on auth === 'out' whose only child is <Redirect to="/auth?redirect=${path}" replace /> (red if the gate or the redirect is removed or changed)`, () => {
      expect(count(routes, redirectLine(path))).toBe(1);
      const gated = [...routes.matchAll(new RegExp(`\\{auth === 'out' && <Route path="${path.replace(/\//g, '\\/')}">([\\s\\S]*?)</Route>\\}`, 'g'))];
      expect(gated).toHaveLength(1);
      expect(gated[0][1]).toBe(`<Redirect to="/auth?redirect=${path}" replace />`);
    });

    it(`${path}: Q417 !isAuthenticated no longer gates it (red if a network error redirects); 'unknown' shows the retry screen`, () => {
      expect(routes).not.toContain(`{!isAuthenticated && <Route path="${path}"`);
      expect(count(routes, offlineLine(path))).toBe(1);
      expect(routes.indexOf(offlineLine(path))).toBeGreaterThan(supportAt);
      expect(routes.indexOf(offlineLine(path))).toBeLessThan(authStart);
      expect(app).toContain('const auth = authState(user, error);');
    });

    it(`${path}: the redirect sits after /support and before the {!isAuthenticated ? ( branch, outside the logged-in fragment`, () => {
      const at = routes.indexOf(redirectLine(path));
      expect(at).toBeGreaterThan(supportAt);
      expect(at).toBeLessThan(authStart);
    });

    it(`${path}: the logged-in parent and master-admin routes are unchanged, 4 routes for the path in all (Q417: + the retry route)`, () => {
      expect(count(routes, `path="${path}"`)).toBe(4);
      const component = path === '/parent' ? 'ParentDashboard' : 'ParentNotifications';
      expect(count(routes, `{user?.role === 'parent' && <Route path="${path}" component={${component}} />}`)).toBe(1);
      expect(count(routes, `{user?.role === 'master_admin' && <Route path="${path}" component={${component}} />}`)).toBe(1);
      expect(routes.indexOf(`{user?.role === 'parent' && <Route path="${path}"`)).toBeGreaterThan(authStart);
    });
  }

  it('NotFound is still the last route in the Switch (red if the redirects move after it)', () => {
    const lastRoute = routes.lastIndexOf('<Route');
    expect(lastRoute).toBe(notFoundAt);
    expect(routes.slice(notFoundAt + '<Route component={NotFound} />'.length).trim()).toBe('');
  });

  it('the redirect targets are exactly "/auth?redirect=/parent" and "/auth?redirect=/parent/notifications" (fixed literals, nothing from the URL)', () => {
    const block = routes.slice(supportAt, authStart);
    const targets = [...block.matchAll(/<Redirect to=(\S+)/g)].map(m => m[1]);
    expect(targets).toEqual(['"/auth?redirect=/parent"', '"/auth?redirect=/parent/notifications"']);
  });
});
