// Q260: server/routes.ts never logs a whole error object. Reads the file as
// text (like tests/webhook-ordering.test.ts reads server/app.ts), finds every
// console.<level>( call, multi-line ones included, by matching its parens
// (strings and template literals skipped), and checks its last argument.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.resolve(__dirname, '../server/routes.ts'), 'utf8');

type Call = { line: number; level: string; last: string };

function consoleCalls(text: string): Call[] {
  const out: Call[] = [];
  const re = /console\.(error|warn|log|info|debug)\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    let i = m.index + m[0].length;
    let depth = 1;
    let start = i;
    let last = '';
    let prev = '';
    const stack: string[] = [];
    while (i < text.length && depth > 0) {
      const c = text[i];
      const top = stack[stack.length - 1];
      if (top === "'" || top === '"') {
        if (c === '\\') { i += 2; continue; }
        if (c === top) stack.pop();
      } else if (top === '`') {
        if (c === '\\') { i += 2; continue; }
        if (c === '`') stack.pop();
        else if (c === '$' && text[i + 1] === '{') { stack.push('${'); i += 2; continue; }
      } else if (c === "'" || c === '"' || c === '`') {
        stack.push(c);
      } else if (c === '{' && top === '${') {
        stack.push('{');
      } else if (c === '}' && (top === '${' || top === '{')) {
        stack.pop();
      } else if (c === '(' || c === '[' || c === '{') {
        depth++;
      } else if (c === ')' || c === ']' || c === '}') {
        depth--;
        if (depth === 0) break;
      } else if (c === ',' && depth === 1 && stack.length === 0) {
        prev = text.slice(start, i).trim();
        start = i + 1;
      }
      i++;
    }
    last = text.slice(start, i).trim();
    // A multi-line call may end with a trailing comma: then the real last
    // argument is the one before it.
    if (last === '' && prev !== '') last = prev;
    out.push({ line: text.slice(0, m.index).split('\n').length, level: m[1], last });
  }
  return out;
}

// A bare error-like identifier: error, err, e, or a name ending in Error / Err.
const WHOLE_ERROR = /^(error|err|e|[A-Za-z_$][\w$]*(Error|Err))$/;

describe('Q260 server/routes.ts error logs', () => {
  const calls = consoleCalls(source);

  it('no console.(error|warn|log|info)( call, single- or multi-line, has a bare error-like identifier (error, err, e, *Error, *Err) as its last argument: log errorCode(x) instead', () => {
    const offenders = calls.filter((c) => WHOLE_ERROR.test(c.last)).map((c) => `routes.ts:${c.line} console.${c.level}(…, ${c.last})`);
    expect(offenders).toEqual([]);
  });

  it('the parser sees every console call (220 today, so a removed log fails here too)', () => {
    // This number moves with real changes: update it when a log line is
    // deliberately added or removed in server/routes.ts.
    expect(calls).toHaveLength(220);
    expect(calls.length).toBe((source.match(/console\.(error|warn|log|info|debug)\(/g) ?? []).length);
  });
});
