// Q236: the parent's link-code screen picks a fixed text for each POST
// /api/link-child reply (after Q233 the server sends one "Invalid or expired
// code" for every unusable code, and a 429 after 10 failed tries), and the
// examples show the new code format (TNT- + 8 characters). Unit tests of the
// real linkCodeErrorText on the exact text apiRequest throws ("<status>:
// <body>", built here the way client/src/lib/queryClient.ts builds it), plus
// source pins for the component and the support page.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  linkCodeErrorText,
  LINK_CODE_TOO_MANY_TRIES,
  LINK_CODE_ALREADY_LINKED,
  LINK_CODE_NO_PORTAL,
  LINK_CODE_INVALID,
  LINK_CODE_TRY_AGAIN,
  LINK_CODE_SIGN_IN_AGAIN,
} from '../client/src/lib/linkCodeErrors';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

// The same text apiRequest's throwIfResNotOk throws: `${res.status}: ${text}`.
const apiError = (status: number, message: string) => `${status}: ${JSON.stringify({ message })}`;

describe('Q236 linkCodeErrorText on the apiRequest message shape', () => {
  it('the apiRequest shape assumed here is the one queryClient.ts throws', () => {
    expect(read('client/src/lib/queryClient.ts')).toContain('throw new Error(`${res.status}: ${text}`);');
  });

  it('400 "Invalid or expired code" → the one invalid text (red if an "expired" branch comes back ahead of it)', () => {
    const text = linkCodeErrorText(apiError(400, 'Invalid or expired code'));
    expect(text).toBe(LINK_CODE_INVALID);
    expect(text).toBe("This code isn't valid or has expired. Check it for typos, or ask your school for a new one.");
    expect(text).not.toBe(LINK_CODE_TOO_MANY_TRIES);
    expect(text).not.toMatch(/^This code has expired/);
  });

  it('400 "Link code is required" → the invalid text', () => {
    expect(linkCodeErrorText(apiError(400, 'Link code is required'))).toBe(LINK_CODE_INVALID);
  });

  it('400 "You are already linked to this child" → the already-linked text (red if it falls to the invalid text)', () => {
    expect(linkCodeErrorText(apiError(400, 'You are already linked to this child'))).toBe(LINK_CODE_ALREADY_LINKED);
    expect(LINK_CODE_ALREADY_LINKED).toBe("You are already linked to this child's account.");
  });

  it('403 parent portal → the portal text', () => {
    expect(linkCodeErrorText(apiError(403, "Parent portal is not available on this company's plan."))).toBe(LINK_CODE_NO_PORTAL);
    expect(LINK_CODE_NO_PORTAL).toBe("Your school's plan doesn't include the parent portal. Please contact your school.");
  });

  it('429 too many tries → the wait text (red if the too-many-tries branch is dropped)', () => {
    expect(linkCodeErrorText(apiError(429, 'Too many tries, please try again in 15 minutes'))).toBe(LINK_CODE_TOO_MANY_TRIES);
    expect(LINK_CODE_TOO_MANY_TRIES).toBe('Too many tries. Please wait 15 minutes, then try again.');
  });

  it('a 429 with any body (or a plain-text one) is still the wait text', () => {
    expect(linkCodeErrorText('429: Too Many Requests')).toBe(LINK_CODE_TOO_MANY_TRIES);
    expect(linkCodeErrorText('429: ')).toBe(LINK_CODE_TOO_MANY_TRIES);
  });

  it('case does not matter', () => {
    expect(linkCodeErrorText('400: {"message":"YOU ARE ALREADY LINKED TO THIS CHILD"}')).toBe(LINK_CODE_ALREADY_LINKED);
    expect(linkCodeErrorText('403: {"message":"parent PORTAL is not available"}')).toBe(LINK_CODE_NO_PORTAL);
  });

  it('(Q239) an unknown message, an empty one, a network error and a 500 → the try-again text, not the invalid text', () => {
    expect(linkCodeErrorText('something odd')).toBe(LINK_CODE_TRY_AGAIN);
    expect(linkCodeErrorText('')).toBe(LINK_CODE_TRY_AGAIN);
    expect(linkCodeErrorText('Failed to fetch')).toBe(LINK_CODE_TRY_AGAIN);
    expect(linkCodeErrorText(apiError(500, 'Failed to link child'))).toBe(LINK_CODE_TRY_AGAIN);
  });

  it('only fixed texts come back, never the server words', () => {
    const all = [LINK_CODE_TOO_MANY_TRIES, LINK_CODE_ALREADY_LINKED, LINK_CODE_NO_PORTAL, LINK_CODE_INVALID, LINK_CODE_TRY_AGAIN, LINK_CODE_SIGN_IN_AGAIN];
    for (const m of ['400: {"message":"<b>x</b>"}', apiError(400, 'Invalid or expired code'), 'random']) {
      expect(all).toContain(linkCodeErrorText(m));
    }
  });
});

describe('Q236 source pins', () => {
  it('linkCodeErrors.ts has no imports', () => {
    expect(read('client/src/lib/linkCodeErrors.ts')).not.toMatch(/^\s*import\b/m);
  });

  it('LinkCodeEntry onError uses linkCodeErrorText; the old expired / used / not-found branches are gone', () => {
    const src = read('client/src/components/parent/LinkCodeEntry.tsx');
    expect(src).toContain('import { linkCodeErrorText } from "@/lib/linkCodeErrors";');
    const at = src.indexOf('onError: (error: any) => {');
    expect(at).toBeGreaterThan(-1);
    const onError = src.slice(at, src.indexOf('\n    },', at));
    expect(onError).toContain('description: linkCodeErrorText(String(error?.message ?? "")),');
    expect(onError).toContain('variant: "destructive"');
    expect(src).not.toMatch(/message\.includes\(/);
    expect(src).not.toContain('This code has expired');
  });

  const EXAMPLE = 'TNT-7K4QX9MB';

  it('the placeholder and support.tsx show the new example, and the old TNT-483921 is gone', () => {
    const entry = read('client/src/components/parent/LinkCodeEntry.tsx');
    expect(entry).toContain(`placeholder="e.g., ${EXAMPLE}"`);
    expect(entry).not.toContain('TNT-483921');
    const support = read('client/src/pages/support.tsx');
    expect(support).toContain(`(for example, ${EXAMPLE})`);
    expect(support).not.toContain('TNT-483921');
  });

  it('the example uses only the new code alphabet after TNT-, 8 characters, and fits maxLength', () => {
    expect(EXAMPLE).toMatch(/^TNT-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
    const entry = read('client/src/components/parent/LinkCodeEntry.tsx');
    const max = Number(/maxLength=\{(\d+)\}/.exec(entry)?.[1]);
    expect(EXAMPLE.length).toBeLessThanOrEqual(max);
  });
});
