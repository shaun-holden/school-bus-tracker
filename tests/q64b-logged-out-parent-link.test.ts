// Q64b: a web push tap opens /parent or /parent/notifications (Q64). A
// logged-out visitor on those paths is sent to "/" (Landing with sign-in)
// instead of the not-found page. Unit test, no DB: client/src/App.tsx is read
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
  `{!isAuthenticated && <Route path="${path}"><Redirect to="/" replace /></Route>}`;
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
    it(`${path} has exactly one route gated on !isAuthenticated whose only child is <Redirect to="/" replace /> (red if the !isAuthenticated && gate or the redirect is removed or changed)`, () => {
      expect(count(routes, redirectLine(path))).toBe(1);
      // Every route for this path: the one gated redirect, the parent one and
      // the master-admin one.
      const gated = [...routes.matchAll(new RegExp(`\\{!isAuthenticated && <Route path="${path.replace(/\//g, '\\/')}">([\\s\\S]*?)</Route>\\}`, 'g'))];
      expect(gated).toHaveLength(1);
      expect(gated[0][1]).toBe('<Redirect to="/" replace />');
    });

    it(`${path}: the redirect sits after /support and before the {!isAuthenticated ? ( branch, outside the logged-in fragment`, () => {
      const at = routes.indexOf(redirectLine(path));
      expect(at).toBeGreaterThan(supportAt);
      expect(at).toBeLessThan(authStart);
    });

    it(`${path}: the logged-in parent and master-admin routes are unchanged, 3 routes for the path in all`, () => {
      expect(count(routes, `path="${path}"`)).toBe(3);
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

  it('every redirect target in the new routes is exactly "/" (no query string, no path from the URL)', () => {
    const block = routes.slice(supportAt, authStart);
    const targets = [...block.matchAll(/<Redirect to=(\S+)/g)].map(m => m[1]);
    expect(targets).toEqual(['"/"', '"/"']);
  });
});
