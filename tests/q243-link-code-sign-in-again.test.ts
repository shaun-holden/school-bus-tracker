// Q243: on the parent's link-code screen a 401 means the session ended, so
// trying again can't work: it gets its own fixed "sign in again" text, ahead
// of the 5xx and the other-4xx rules. Unit tests of the real linkCodeErrorText
// on the exact text apiRequest throws ("<status>: <body>").
import { describe, it, expect } from 'vitest';
import {
  linkCodeErrorText,
  LINK_CODE_INVALID,
  LINK_CODE_TRY_AGAIN,
  LINK_CODE_SIGN_IN_AGAIN,
} from '../client/src/lib/linkCodeErrors';

// The same text apiRequest's throwIfResNotOk throws: `${res.status}: ${text}`.
const apiError = (status: number, message: string) => `${status}: ${JSON.stringify({ message })}`;

describe('Q243 a 401 on link-child → sign in again', () => {
  it('the exact text', () => {
    expect(LINK_CODE_SIGN_IN_AGAIN).toBe('Your session ended. Please sign in again.');
  });

  it('isAuthenticated\'s 401 {"message":"Unauthorized"} → sign in again (red if 401 shares the 5xx rule or sits after the 4xx rule)', () => {
    expect(linkCodeErrorText(apiError(401, 'Unauthorized'))).toBe('Your session ended. Please sign in again.');
  });

  it('the route\'s 401 "Unauthorized - no user ID" → sign in again', () => {
    expect(linkCodeErrorText(apiError(401, 'Unauthorized - no user ID'))).toBe(LINK_CODE_SIGN_IN_AGAIN);
  });

  it('a text that starts with 401 but is not the apiRequest shape → try again', () => {
    expect(linkCodeErrorText('401 something')).toBe(LINK_CODE_TRY_AGAIN);
    expect(linkCodeErrorText('401')).toBe(LINK_CODE_TRY_AGAIN);
  });
});

describe('Q243 the other rules are unchanged', () => {
  it('500 and 502 → still try again', () => {
    expect(linkCodeErrorText(apiError(500, 'Failed to link child'))).toBe(LINK_CODE_TRY_AGAIN);
    expect(linkCodeErrorText('502: Bad Gateway')).toBe(LINK_CODE_TRY_AGAIN);
  });

  it('400 and 403 → still the one invalid text', () => {
    expect(linkCodeErrorText(apiError(400, 'Invalid or expired code'))).toBe(LINK_CODE_INVALID);
    expect(linkCodeErrorText(apiError(403, 'Unauthorized - parent role required'))).toBe(LINK_CODE_INVALID);
    expect(linkCodeErrorText(apiError(403, "Master admins can't link children"))).toBe(LINK_CODE_INVALID);
  });
});
