// Q303: the business sign-up form's register mutation posts a password, so it
// drops the settled mutation from the cache at once (gcTime 0), like the
// sign-in mutations in use-auth.ts (Q285). The suite renders no pages, so
// this is a source pin.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const page = readFileSync(resolve(__dirname, '..', 'client/src/pages/business-signup.tsx'), 'utf8');

describe('Q303 business sign-up mutation cache', () => {
  it('the register mutation (the one posting the password) sets gcTime: 0 (red if it is removed)', () => {
    const start = page.indexOf('const registerMutation = useMutation({');
    expect(start).toBeGreaterThan(-1);
    const end = page.indexOf('mutationFn:', start);
    expect(end).toBeGreaterThan(start);
    expect(page.slice(start, end)).toMatch(/\bgcTime: 0,/);
    expect(page.slice(end, page.indexOf('onSuccess', end))).toContain('password: data.password');
  });

  it('it is the only mutation on the page (no other password-posting mutation without gcTime 0)', () => {
    expect(page.match(/useMutation\(/g)).toHaveLength(1);
  });
});
