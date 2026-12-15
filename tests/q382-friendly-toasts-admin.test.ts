import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// Q382: admin-dashboard toasts show friendlyErrorText(error, …) instead of the
// raw `500: {"message":…}`. Source scan (the unit project has no JSX transform).
const ADMIN = readFileSync(resolve(__dirname, '..', 'client/src/pages/admin-dashboard.tsx'), 'utf8');

// Left alone on purpose, allowed by exact text (never by a loose pattern):
// - the two "Duplicate Entry" toasts show a message the client itself throws;
// - the two student saves pass error?.message as studentErrorText's fallback so the
//   client-made school/route message (can pass 200 chars) still shows.
const DUPLICATE_ENTRY = 'title: "Duplicate Entry",\n          description: error.message,';
const STUDENT_SAVES = [
  'description: studentErrorText(error, error?.message || "Failed to create student. Please check all required fields."),',
  'description: studentErrorText(error, error?.message || "Failed to update student. Please check all required fields."),',
];

const count = (src: string, needle: string) => src.split(needle).length - 1;

function withoutAllowed(src: string): string {
  let out = src.split(DUPLICATE_ENTRY).join('');
  for (const s of STUDENT_SAVES) out = out.split(s).join('');
  return out;
}

describe('Q382 admin-dashboard has no raw error.message in toast descriptions', () => {
  it('imports friendlyErrorText', () => {
    expect(ADMIN).toContain('import { friendlyErrorText } from "@/lib/errorText";');
  });

  it('the allowed sites are still exactly the ones named (2 Duplicate Entry, 2 student saves)', () => {
    expect(count(ADMIN, DUPLICATE_ENTRY)).toBe(2);
    for (const s of STUDENT_SAVES) expect(count(ADMIN, s)).toBe(1);
  });

  it('no other description is built from a raw error.message / error?.message (red if one comes back)', () => {
    const rest = withoutAllowed(ADMIN);
    expect(rest).not.toMatch(/description:\s*(error|err|e)\??\.message\b/);
    expect(rest).not.toMatch(/description:[^\n]*\b(error|err|e)\??\.message \|\|/);
  });

  it('the add-bus toast text goes through friendlyErrorText and keeps the "already exists" check', () => {
    expect(ADMIN).toContain('errorMessage = "Bus number already exists in the fleet";');
    expect(ADMIN).toContain('errorMessage = friendlyErrorText(error, "Failed to add bus to fleet");');
    expect(ADMIN).not.toMatch(/errorMessage = error\??\.message;/);
  });

  it('the Duplicate Assignment toast shows the server message through friendlyErrorText', () => {
    expect(ADMIN).toContain('title: "Duplicate Assignment",\n          description: friendlyErrorText(error),');
    expect(ADMIN).toContain('if (error?.message?.includes("already assigned to Bus")) {');
  });

  it.each([
    'Failed to create task',
    'Failed to send notification',
    'Failed to send alert to drivers',
    'Failed to create route',
    'Failed to update route',
    'Failed to add driver',
    'Failed to update driver',
    'Failed to send invitation',
    'Failed to deactivate driver',
    'Failed to create school',
    'Failed to update school',
    'Failed to delete school',
    'Failed to update homebase',
    'Failed to update bus',
    'Bus is associated with active route and cannot be deleted',
    'Failed to add school to route',
    'Failed to assign route to driver',
    'Failed to assign bus to driver',
  ])('keeps the fallback "%s" word for word', (fallback) => {
    expect(ADMIN).toContain(`description: friendlyErrorText(error, "${fallback}")`);
  });
});
