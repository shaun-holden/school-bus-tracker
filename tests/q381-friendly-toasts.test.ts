import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// Q381: toasts on the driver, messaging, password-setup and link-code screens
// show friendlyErrorText(error, …) instead of the raw `500: {"message":…}`.
// Source scan (the unit project has no JSX transform).
const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

const FILES = [
  'client/src/pages/driver-dashboard.tsx',
  'client/src/components/shared/MessagingPortal.tsx',
  'client/src/pages/driver-password-setup.tsx',
  'client/src/components/admin/LinkCodeManager.tsx',
];

const RAW_DESCRIPTION = /description:\s*(error|err|e)\??\.message\b/;

describe('Q381 no raw error.message in toast descriptions', () => {
  it.each(FILES)('%s imports friendlyErrorText and has no description built from a raw error.message (red if one comes back)', (rel) => {
    const src = read(rel);
    expect(src).toContain('import { friendlyErrorText } from "@/lib/errorText";');
    expect(src).not.toMatch(RAW_DESCRIPTION);
  });

  it('each site keeps its own fallback text word for word', () => {
    const driver = read(FILES[0]);
    for (const fallback of [
      'Failed to send notification',
      'Failed to check in. Please try again.',
      'Failed to mark stop',
      'Failed to log arrival at homebase',
    ]) {
      expect(driver).toContain(`description: friendlyErrorText(error, "${fallback}"),`);
    }
    expect(read(FILES[1])).toContain('description: friendlyErrorText(error, "Please try again later"),');
    expect(read(FILES[2])).toContain('description: friendlyErrorText(error, "Failed to set up password"),');
    expect(read(FILES[3]).match(/description: friendlyErrorText\(error\),/g)).toHaveLength(4);
  });

  it('the check-in onError still runs the logged-out and Q373 take-over branches before the toast', () => {
    const driver = read(FILES[0]);
    const start = driver.indexOf('onError: (error, variables) => {');
    const toastAt = driver.indexOf('friendlyErrorText(error, "Failed to check in. Please try again.")', start);
    expect(start).toBeGreaterThan(-1);
    const block = driver.slice(start, toastAt);
    expect(block).toContain('if (isUnauthorizedError(error)) {');
    expect(block).toContain('const takeover = routeTakeoverFromError(error);');
  });
});
