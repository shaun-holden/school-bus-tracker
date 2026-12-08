// Q281 + Q273 unit checks: the Zod 4 enum issue code in safeIssues, the ZodError check form in
// server/, and no z.record( schema (its keys would reach the safeIssues path).
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z, type ZodIssue } from 'zod';
import { safeIssues, SAFE_ISSUE_MESSAGES } from '../server/zodIssues';

const ROOT = resolve(__dirname, '..');
const serverFiles = readdirSync(join(ROOT, 'server'), { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts'))
  .map((f) => ({ name: `server/${f}`, text: readFileSync(join(ROOT, 'server', f), 'utf8') }));

describe('Q273-1 safeIssues: Zod 4 enum code', () => {
  it('invalid_value (Zod 4) and invalid_enum_value (Zod 3) both → "Not an allowed value" (red if the invalid_value mapping is removed)', () => {
    const v4 = { code: 'invalid_value', path: ['status'], message: "Invalid option: expected one of 'a'|'b'", values: ['a', 'b'] } as unknown as ZodIssue;
    const v3: ZodIssue = { code: 'invalid_enum_value', path: ['status'], message: 'x', options: ['a', 'b'], received: 'c' };
    expect(safeIssues([v4, v3])).toEqual([
      { path: ['status'], message: 'Not an allowed value' },
      { path: ['status'], message: 'Not an allowed value' },
    ]);
  });

  it('the fixed texts are unchanged', () => {
    expect([...SAFE_ISSUE_MESSAGES].sort()).toEqual(
      ['Invalid value', 'Not an allowed value', 'Too long or too large', 'Too short or too small', 'Wrong format', 'Wrong type'].sort(),
    );
  });
});

describe('Q281-1 ZodError check form in server/', () => {
  it('why: a name check passes an error that is not a ZodError, whose issues are undefined (safeIssues would throw)', () => {
    const fake = Object.assign(new Error('not zod'), { name: 'ZodError' });
    expect(fake.name === 'ZodError').toBe(true);
    expect(fake instanceof z.ZodError).toBe(false);
  });

  it('no server/ file detects Zod by its name (`.name === \'ZodError\'`): use `instanceof z.ZodError` (red if the student create/update check goes back to the name)', () => {
    const NAME_CHECK = /\.name\s*[!=]==?\s*['"`]ZodError['"`]|['"`]ZodError['"`]\s*[!=]==?\s*[\w$?.]+\.name\b/;
    const found = serverFiles.flatMap(({ name, text }) =>
      text.split('\n').flatMap((l, i) => (NAME_CHECK.test(l) ? [`${name}:${i + 1}: ${l.trim()}`] : [])),
    );
    expect(found).toEqual([]);
    expect(NAME_CHECK.test("if (error?.name === 'ZodError') {")).toBe(true);
    expect(NAME_CHECK.test('if (error instanceof z.ZodError) {')).toBe(false);
  });
});

describe('Q273-3 no z.record( schema', () => {
  it('no z.record( in shared/schema.ts or server/: a record schema puts user-typed keys in the issue path, so revisit safeIssues (it keeps the path) before adding one', () => {
    const files = [{ name: 'shared/schema.ts', text: readFileSync(join(ROOT, 'shared/schema.ts'), 'utf8') }, ...serverFiles];
    const found = files.flatMap(({ name, text }) =>
      text.split('\n').flatMap((l, i) => (/\bz\s*\.\s*record\s*\(/.test(l) ? [`${name}:${i + 1}`] : [])),
    );
    expect(found).toEqual([]);
  });
});
