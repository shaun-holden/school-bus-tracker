// Q239: the parent's link-code screen tells a parent whose request never got
// an answer about the code (a 5xx, a timeout, no connection) to try again,
// instead of saying a good code "isn't valid". (Q243: a 401 now gets its own
// sign-in-again text.)
// Every 400/403 still gets the one invalid text, so the screen gives no hint
// about which codes exist. Unit tests of the real linkCodeErrorText on the
// exact texts apiRequest throws, plus a source pin for the new hint.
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
import { API_TIMEOUT_MESSAGE } from '../client/src/lib/queryClient';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

// The same text apiRequest's throwIfResNotOk throws: `${res.status}: ${text}`.
const apiError = (status: number, message: string) => `${status}: ${JSON.stringify({ message })}`;

describe('Q239 try-again text when the server did not answer about the code', () => {
  it('the fixed text', () => {
    expect(LINK_CODE_TRY_AGAIN).toBe("We couldn't link the code right now. Check your connection and try again.");
  });

  it('500 → try again (red if a 5xx falls to the invalid text)', () => {
    expect(linkCodeErrorText(apiError(500, 'Failed to link child'))).toBe(LINK_CODE_TRY_AGAIN);
  });

  it('502 with a plain-text body → try again', () => {
    expect(linkCodeErrorText('502: Bad Gateway')).toBe(LINK_CODE_TRY_AGAIN);
  });

  it('(Q243) 401 (session ended) → sign in again, not try again', () => {
    expect(linkCodeErrorText(apiError(401, 'Unauthorized - no user ID'))).toBe(LINK_CODE_SIGN_IN_AGAIN);
    expect(linkCodeErrorText('401: {"message":"Unauthorized"}')).toBe(LINK_CODE_SIGN_IN_AGAIN);
  });

  it("apiRequest's timeout text → try again", () => {
    expect(API_TIMEOUT_MESSAGE).toBe('Timed out. Check your connection, then refresh.');
    expect(linkCodeErrorText(API_TIMEOUT_MESSAGE)).toBe(LINK_CODE_TRY_AGAIN);
  });

  it('a network failure and an empty message → try again', () => {
    expect(linkCodeErrorText('Failed to fetch')).toBe(LINK_CODE_TRY_AGAIN);
    expect(linkCodeErrorText('Load failed')).toBe(LINK_CODE_TRY_AGAIN);
    expect(linkCodeErrorText('')).toBe(LINK_CODE_TRY_AGAIN);
  });
});

describe('Q239 every 400/403 about the code still gets the one invalid text', () => {
  it('400 "Invalid or expired code" → invalid (red if a 400 goes to try again)', () => {
    expect(linkCodeErrorText(apiError(400, 'Invalid or expired code'))).toBe(LINK_CODE_INVALID);
  });

  it('400 "Link code is required" → invalid', () => {
    expect(linkCodeErrorText(apiError(400, 'Link code is required'))).toBe(LINK_CODE_INVALID);
  });

  it('the master and parent-role 403s → invalid', () => {
    expect(linkCodeErrorText(apiError(403, "Master admins can't link children"))).toBe(LINK_CODE_INVALID);
    expect(linkCodeErrorText(apiError(403, 'Unauthorized - parent role required'))).toBe(LINK_CODE_INVALID);
  });
});

describe('Q239 the earlier rules are unchanged', () => {
  it('429 → too many tries', () => {
    expect(linkCodeErrorText(apiError(429, 'Too many tries, please try again in 15 minutes'))).toBe(LINK_CODE_TOO_MANY_TRIES);
  });

  it('already linked → already linked', () => {
    expect(linkCodeErrorText(apiError(400, 'You are already linked to this child'))).toBe(LINK_CODE_ALREADY_LINKED);
  });

  it('parent portal → portal', () => {
    expect(linkCodeErrorText(apiError(403, "Parent portal is not available on this company's plan."))).toBe(LINK_CODE_NO_PORTAL);
  });

  it('linkCodeErrors.ts still has no imports', () => {
    expect(read('client/src/lib/linkCodeErrors.ts')).not.toMatch(/^\s*import\b/m);
  });
});

describe('Q239 source pin: the hint shows the new format', () => {
  it('the hint says "TNT- followed by 8" and no longer "ABC-123456"', () => {
    const entry = read('client/src/components/parent/LinkCodeEntry.tsx');
    expect(entry).toContain('Codes look like TNT- followed by 8 letters and numbers.');
    expect(entry).not.toContain('ABC-123456');
  });
});
