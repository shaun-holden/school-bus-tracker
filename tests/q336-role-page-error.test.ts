// Q336: the role page shows the server's refusal in plain words, and the
// unguarded updateUserRole storage method is gone (Q330 uses
// updateUserRoleKeepingAdmin). Source-level pins.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join, resolve } from 'path';

const ROLE_PAGE = readFileSync(resolve(__dirname, '../client/src/pages/role-selection.tsx'), 'utf8');

function onErrorBlock(): string {
  const start = ROLE_PAGE.indexOf('onError:');
  expect(start).toBeGreaterThan(-1);
  return ROLE_PAGE.slice(start, ROLE_PAGE.indexOf('});', start));
}

function serverFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return serverFiles(p);
    return /\.ts$/.test(e.name) ? [p] : [];
  });
}

describe('Q336 role page refusal text', () => {
  it('onError uses friendlyErrorText with the plain fallback', () => {
    expect(ROLE_PAGE).toContain('import { friendlyErrorText } from "@/lib/errorText";');
    expect(onErrorBlock()).toContain(`friendlyErrorText(error, "Couldn't update the role. Please try again.")`);
  });

  it('onError no longer puts the raw error.message in the toast (red if `Failed to update role: ${error.message}` comes back)', () => {
    const block = onErrorBlock();
    expect(block).not.toContain('.message');
    expect(block).not.toContain('Failed to update role:');
  });
});

describe('Q336 no unguarded role writer in server/', () => {
  it('`updateUserRole(` appears nowhere in server/ (only updateUserRoleKeepingAdmin)', () => {
    const hits = serverFiles(resolve(__dirname, '../server'))
      .filter((f) => /\bupdateUserRole\s*\(/.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
});
