// Q260 / Q261: server log lines never carry a whole error, an error's
// .message or .stack, a request body or a JSON dump (a database row, a body).
// Reads the server files as text (like tests/webhook-ordering.test.ts reads
// server/app.ts), finds every console.<level>( call, multi-line ones included,
// by matching its parens (strings and template literals skipped), and checks
// EVERY argument.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const FILES = ['routes.ts', 'app.ts', 'customAuth.ts', 'storage.ts'] as const;
type ServerFile = (typeof FILES)[number];

const sources: Record<ServerFile, string> = Object.fromEntries(
  FILES.map((f) => [f, fs.readFileSync(path.resolve(__dirname, '../server', f), 'utf8')]),
) as Record<ServerFile, string>;

type Call = { line: number; level: string; args: string[]; text: string };

function consoleCalls(text: string): Call[] {
  const out: Call[] = [];
  const re = /console\.(error|warn|log|info|debug)\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    let i = m.index + m[0].length;
    let depth = 1;
    let start = i;
    const args: string[] = [];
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
        args.push(text.slice(start, i).trim());
        start = i + 1;
      }
      i++;
    }
    args.push(text.slice(start, i).trim());
    // A multi-line call may end with a trailing comma: drop the empty last one.
    if (args.length > 1 && args[args.length - 1] === '') args.pop();
    out.push({
      line: text.slice(0, m.index).split('\n').length,
      level: m[1],
      args,
      text: text.slice(m.index, i + 1),
    });
  }
  return out;
}

// Error-like names: error, err, e, ex, cause, or a name ending in Error / Err.
const NAME = String.raw`(?:error|err|e|ex|cause|[A-Za-z_$][\w$]*(?:Error|Err))`;
const BARE = new RegExp(`^${NAME}$`);
const SHORTHAND = new RegExp(`^\\{(?:[\\s\\S]*,)?\\s*${NAME}\\s*[,}]`);
const MESSAGE_OR_STACK = new RegExp(`(?<![\\w$.])${NAME}\\s*\\??\\.\\s*(?:message|stack)\\b`);
const REQ_BODY = /\breq\.body\b/;
const JSON_DUMP = /JSON\.stringify\(/;

// Blanks the text inside '…', "…" and the literal parts of `…` (a ${…}
// expression is kept), so a word inside plain log text never counts.
function codeOnly(arg: string): string {
  let out = '';
  const stack: string[] = [];
  for (let i = 0; i < arg.length; i++) {
    const c = arg[i];
    const top = stack[stack.length - 1];
    if (top === "'" || top === '"' || top === '`') {
      if (c === '\\') { out += '  '; i++; continue; }
      if (c === top) { stack.pop(); out += c; continue; }
      if (top === '`' && c === '$' && arg[i + 1] === '{') { stack.push('${'); out += '${'; i++; continue; }
      out += ' ';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') stack.push(c);
    else if (c === '{' && (top === '${' || top === '{')) stack.push('{');
    else if (c === '}' && (top === '${' || top === '{')) stack.pop();
    out += c;
  }
  return out;
}

function breaks(raw: string): string | null {
  const arg = codeOnly(raw).trim();
  if (BARE.test(arg)) return 'whole error';
  if (SHORTHAND.test(arg)) return '{ error } shorthand';
  if (MESSAGE_OR_STACK.test(arg)) return 'error .message/.stack';
  if (REQ_BODY.test(arg)) return 'req.body';
  if (JSON_DUMP.test(arg)) return 'JSON.stringify';
  return null;
}

// The ONLY lines allowed to break the rule, each by file plus a short text
// that must match exactly one console call in that file.
const ALLOW: Array<{ file: ServerFile; text: string; why: string }> = [
  // Q254 (DeShaun's decision): mail-sender failures log { name, message }.
  { file: 'customAuth.ts', text: '"Failed to send reset email", { name: err?.name, message: err?.message }', why: 'Q254' },
  { file: 'routes.ts', text: "'Failed to send signup notification email', { name: err?.name, message: err?.message }", why: 'Q254' },
  // Q212: Stripe errors log { name, type, code, message }.
  { file: 'routes.ts', text: '"Error getting Stripe publishable key", { name: e?.name, type: e?.type, code: e?.code, message: e?.message }', why: 'Q212' },
  { file: 'routes.ts', text: '"Error fetching subscription plans", { name: e?.name, type: e?.type, code: e?.code, message: e?.message }', why: 'Q212' },
  // app.ts webhook signature failure and health check (left alone in Q261).
  { file: 'app.ts', text: "'Webhook error:', error.message", why: 'Q261 leave-alone (webhook signature)' },
  { file: 'app.ts', text: "'Health check failed:', error?.message ?? String(error)", why: 'Q261 leave-alone (health check)' },
];

// Per-file console-call counts. These move with real changes: update them
// when a log line is deliberately added or removed.
const COUNTS: Record<ServerFile, number> = {
  'routes.ts': 215,
  'app.ts': 5,
  'customAuth.ts': 15,
  'storage.ts': 21,
};

const callsByFile = Object.fromEntries(FILES.map((f) => [f, consoleCalls(sources[f])])) as Record<ServerFile, Call[]>;
const isAllowed = (file: ServerFile, call: Call) => ALLOW.some((a) => a.file === file && call.text.includes(a.text));

describe('Q260 server/routes.ts error logs', () => {
  it('no console.(error|warn|log|info)( call, single- or multi-line, has a bare error-like identifier (error, err, e, *Error, *Err) as its last argument: log errorCode(x) instead', () => {
    const offenders = callsByFile['routes.ts']
      .filter((c) => BARE.test(c.args[c.args.length - 1]))
      .map((c) => `routes.ts:${c.line} console.${c.level}(…, ${c.args[c.args.length - 1]})`);
    expect(offenders).toEqual([]);
  });

  it('the parser sees every console call (215 today, so a removed log fails here too)', () => {
    expect(callsByFile['routes.ts']).toHaveLength(COUNTS['routes.ts']);
  });
});

describe('Q261 server logs (routes.ts, app.ts, customAuth.ts, storage.ts)', () => {
  it('no argument of any console call is a whole error (error, err, e, ex, cause, *Error, *Err), a { error } shorthand, an error .message/.stack, req.body or JSON.stringify(…), except the allow-listed Q254/Q212 lines', () => {
    const offenders: string[] = [];
    for (const f of FILES) {
      for (const c of callsByFile[f]) {
        if (isAllowed(f, c)) continue;
        for (const a of c.args) {
          const why = breaks(a);
          if (why) offenders.push(`${f}:${c.line} ${why}: ${a}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('every allow-list entry still matches exactly one console call (a stale entry fails)', () => {
    const stale = ALLOW
      .filter((a) => callsByFile[a.file].filter((c) => c.text.includes(a.text)).length !== 1)
      .map((a) => `${a.file}: ${a.text} (${a.why})`);
    expect(stale).toEqual([]);
  });

  it('per-file console-call counts (a removed or added log line fails here)', () => {
    const counts = Object.fromEntries(FILES.map((f) => [f, callsByFile[f].length]));
    expect(counts).toEqual(COUNTS);
  });

  it('the rule itself: each pattern is caught, and a code, id or plain text is not', () => {
    for (const bad of ['error', 'ex', 'cause', 'dbError', '{ error }', '{ code, err }', 'error.message', 'e?.stack', 'verifyError.message', 'req.body', 'JSON.stringify(row)', '`x ${err.message}`']) {
      expect(breaks(bad), bad).not.toBeNull();
    }
    for (const ok of ["'text'", "'req.body is not a Buffer'", '`body ${bus.id}`', 'errorCode(error)', 'bus.id', 'insertResult.length', '{ code: errorCode(error) }', 'pgError(error)?.code']) {
      expect(breaks(ok), ok).toBeNull();
    }
  });
});
