// Q312: scripts/seed-sample-company.ts takes the sample logins' password from
// SAMPLE_COMPANY_PASSWORD (at least 12 characters), never from the code, and
// never prints it. No DB: the pure reader is imported, and importing the
// module must not load the database or run the seed.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const loaded = vi.hoisted(() => ({ db: false }));
vi.mock('../server/db', () => {
  loaded.db = true;
  return { db: {}, pool: { end: async () => {} } };
});
vi.mock('dotenv/config', () => ({}));

const SCRIPT = 'scripts/seed-sample-company.ts';
const source = readFileSync(resolve(__dirname, '..', SCRIPT), 'utf8');
const VAR = 'SAMPLE_COMPANY_PASSWORD';

let mod: typeof import('../scripts/seed-sample-company');
let exitSpy: ReturnType<typeof vi.spyOn>;
const savedEnv = process.env[VAR];

beforeAll(async () => {
  // A valid value in the environment, so a seed started at import (the bug the
  // import test catches) would get past the password check and load the db.
  process.env[VAR] = 'q312-test-value-0123456789';
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  mod = await import('../scripts/seed-sample-company');
  await new Promise((r) => setTimeout(r, 50));
});

afterAll(() => {
  exitSpy.mockRestore();
  if (savedEnv === undefined) delete process.env[VAR];
  else process.env[VAR] = savedEnv;
});

describe('Q312 readSamplePassword', () => {
  it('missing → throws naming SAMPLE_COMPANY_PASSWORD (red if a literal default comes back)', () => {
    expect(() => mod.readSamplePassword({})).toThrow(VAR);
    expect(() => mod.readSamplePassword({ [VAR]: '' })).toThrow(VAR);
  });

  it('11 characters → throws, naming the variable and not the value (red if the length check is dropped)', () => {
    const short = 'abcdefghijk';
    expect(short).toHaveLength(11);
    let message = '';
    try {
      mod.readSamplePassword({ [VAR]: short });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain(VAR);
    expect(message).not.toContain(short);
  });

  it('12 or more characters → returned unchanged', () => {
    expect(mod.readSamplePassword({ [VAR]: 'abcdefghijkl' })).toBe('abcdefghijkl');
    expect(mod.readSamplePassword({ [VAR]: 'a much longer sample value' })).toBe('a much longer sample value');
    expect(mod.SAMPLE_PASSWORD_MIN_LENGTH).toBe(12);
  });
});

describe('Q312 the script source', () => {
  it('has no password literal: the old `const PASSWORD = "` line is gone, nothing password-named is assigned a string, and there is no default', () => {
    expect(source).not.toContain('const PASSWORD = "');
    expect(source).not.toMatch(/\b(?:const|let|var)\s+(?!\w*_ENV\b)\w*password\w*\s*(?::\s*\w+\s*)?=\s*["'`]/i);
    expect(source).not.toMatch(/\[\s*SAMPLE_PASSWORD_ENV\s*\]\s*(?:\?\?|\|\|)/);
  });

  it('never prints the password: no console line mentions the password value', () => {
    const consoleLines = source.split('\n').filter((l) => /console\.\w+\(/.test(l));
    expect(consoleLines.length).toBeGreaterThan(0);
    for (const l of consoleLines) expect(l, l).not.toMatch(/\bpassword\b(?!\s*from)/);
    expect(source).toContain('All sample logins use the password from ${SAMPLE_PASSWORD_ENV}.');
  });

  it('the Run: line shows the variable is required, with no value', () => {
    expect(source).toMatch(/\/\/ Run: SAMPLE_COMPANY_PASSWORD=<at least 12 characters> npx tsx scripts\/seed-sample-company\.ts/);
  });
});

describe('Q312 importing the module', () => {
  it('does not load the database or run the seed (red if the seed runs at module load)', () => {
    expect(loaded.db).toBe(false);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(typeof mod.main).toBe('function');
  });

  it('the seed starts only behind the run-as-script guard, and the db is loaded inside main', () => {
    expect(source).not.toMatch(/^import (?!type )[^\n]*from "\.\.\/server\/db";$/m); // only `import type`
    expect(source).toContain('import type { db as Db } from "../server/db";');
    expect(source).toContain('const { db, pool } = await import("../server/db");');
    expect(source).toMatch(/if \(process\.argv\[1\] && import\.meta\.url === pathToFileURL\(process\.argv\[1\]\)\.href\) \{\n\s+void main\(\);\n\}/);
  });
});
