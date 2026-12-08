import type { ZodIssue } from 'zod';

// Q263: what a client may see of a Zod validation failure. Zod's own issue
// messages can echo the received value (an enum or literal field says
// "Invalid enum value. Expected 'a' | 'b', received 'x'"), so a reply carries
// only the field path and a FIXED text chosen by the issue code. Never
// issue.message, never `received`, never any value.

export interface SafeIssue { path: (string | number)[]; message: string }

const FIXED: Record<string, string> = {
  invalid_type: 'Wrong type',
  too_small: 'Too short or too small',
  too_big: 'Too long or too large',
  invalid_enum_value: 'Not an allowed value',
  // Q273: Zod 4's name for the enum issue; same text, so an upgrade changes nothing.
  invalid_value: 'Not an allowed value',
  invalid_literal: 'Not an allowed value',
  invalid_string: 'Wrong format',
};

export const INVALID_VALUE = 'Invalid value';

/** Every fixed text safeIssues can return. */
export const SAFE_ISSUE_MESSAGES: readonly string[] = [...new Set([...Object.values(FIXED), INVALID_VALUE])];

export function safeIssues(issues: readonly ZodIssue[]): SafeIssue[] {
  return issues.map((i) => ({
    path: [...i.path],
    message: Object.prototype.hasOwnProperty.call(FIXED, i.code) ? FIXED[i.code] : INVALID_VALUE,
  }));
}
