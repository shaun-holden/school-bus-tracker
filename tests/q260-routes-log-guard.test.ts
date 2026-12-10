// Q260 / Q261 / Q263: server log lines never carry a whole error (bare, as a
// property value, spread, in a template, String() or .toString()), an error's
// .message, .stack or .detail, a request body or a JSON dump (a row, a body).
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
// Q263: .detail too (a Postgres detail can hold row values).
const MESSAGE_OR_STACK = new RegExp(`(?<![\\w$.])${NAME}\\s*\\??\\.\\s*(?:message|stack|detail)\\b`);
const REQ_BODY = /\breq\.body\b/;
const JSON_DUMP = /JSON\.stringify\(/;
// Q263: { key: NAME } (an object property whose value is a whole error).
const PROP_VALUE = new RegExp(`[{,]\\s*[\\w$]+\\s*:\\s*${NAME}\\s*[,}]`);
// Q263: \`\${NAME}\` or \`\${NAME.x}\` where x is not code or name.
// Q273: also `${NAME ?? ''}` / `${NAME || ''}`.
const TEMPLATE = new RegExp(`\\$\\{\\s*${NAME}\\s*(?:\\}|\\?\\?|\\|\\||\\??\\.\\s*(?!(?:code|name)\\b))`);
// Q263: String(NAME), NAME.toString(), { ...NAME }.
// Q273: also String(NAME ?? '') / String(NAME || '').
const STRING_OF = new RegExp(`(?<![\\w$.])String\\s*\\(\\s*${NAME}\\s*(?:\\)|\\?\\?|\\|\\|)`);
const TO_STRING = new RegExp(`(?<![\\w$.])${NAME}\\s*\\??\\.\\s*toString\\s*\\(`);
const SPREAD = new RegExp(`\\.\\.\\.\\s*${NAME}(?![\\w$])`);
// Q273-4: a school's or person's name, email or phone (log the id instead).
const NAME_FIELD = /(?<![\w$.])(?:school|student|driver|parent|user|company|child|caller)\s*\??\.\s*(?:name|firstName|lastName|email|phone|phoneNumber)\b/;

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
  if (MESSAGE_OR_STACK.test(arg)) return 'error .message/.stack/.detail';
  if (REQ_BODY.test(arg)) return 'req.body';
  if (JSON_DUMP.test(arg)) return 'JSON.stringify';
  if (PROP_VALUE.test(arg)) return '{ key: error } property';
  if (TEMPLATE.test(arg)) return 'error in a template';
  if (STRING_OF.test(arg)) return 'String(error)';
  if (TO_STRING.test(arg)) return 'error.toString()';
  if (SPREAD.test(arg)) return '{ ...error } spread';
  if (NAME_FIELD.test(arg)) return 'a name, email or phone (log the id)';
  return null;
}

// Whitespace-normalised call text, for exact allow-list matching.
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

// The ONLY calls allowed to break the rule, each by file plus its WHOLE call
// text (whitespace-normalised). Q263: exact, so an extra argument added to an
// allowed call (e.g. `, req.body`) is no longer allowed.
const ALLOW: Array<{ file: ServerFile; call: string; why: string }> = [
  // Q254 (DeShaun's decision): mail-sender failures log { name, message }.
  { file: 'customAuth.ts', call: 'console.error("Failed to send reset email", { name: err?.name, message: err?.message })', why: 'Q254' },
  { file: 'routes.ts', call: "console.error('Failed to send signup notification email', { name: err?.name, message: err?.message })", why: 'Q254' },
  // Q212: Stripe errors log { name, type, code, message }.
  { file: 'routes.ts', call: 'console.error("Error getting Stripe publishable key", { name: e?.name, type: e?.type, code: e?.code, message: e?.message })', why: 'Q212' },
  { file: 'routes.ts', call: 'console.error("Error fetching subscription plans", { name: e?.name, type: e?.type, code: e?.code, message: e?.message })', why: 'Q212' },
  // app.ts webhook signature failure and health check (left alone in Q261).
  { file: 'app.ts', call: "console.error('Webhook error:', error.message)", why: 'Q261 leave-alone (webhook signature)' },
  { file: 'app.ts', call: "console.error('Health check failed:', error?.message ?? String(error))", why: 'Q261 leave-alone (health check)' },
];

// Per-file console-call counts. These move with real changes: update them
// when a log line is deliberately added or removed.
const COUNTS: Record<ServerFile, number> = {
  'routes.ts': 218,
  'app.ts': 5,
  'customAuth.ts': 15,
  'storage.ts': 19,
};

// Raw count cross-check: a looser match than the parser's (whitespace allowed
// around the dot and before the paren), so a call the parser can't see fails.
const RAW_CALL = /console\s*\.\s*(?:error|warn|log|info|debug)\s*\(/g;

const callsByFile = Object.fromEntries(FILES.map((f) => [f, consoleCalls(sources[f])])) as Record<ServerFile, Call[]>;
const isAllowed = (file: ServerFile, call: Call) => ALLOW.some((a) => a.file === file && norm(call.text) === norm(a.call));

describe('Q260 server/routes.ts error logs', () => {
  it('no console.(error|warn|log|info)( call, single- or multi-line, has a bare error-like identifier (error, err, e, *Error, *Err) as its last argument: log errorCode(x) instead', () => {
    const offenders = callsByFile['routes.ts']
      .filter((c) => BARE.test(c.args[c.args.length - 1]))
      .map((c) => `routes.ts:${c.line} console.${c.level}(…, ${c.args[c.args.length - 1]})`);
    expect(offenders).toEqual([]);
  });

  it('the parser sees every console call (218 today, so a removed log fails here too)', () => {
    expect(callsByFile['routes.ts']).toHaveLength(COUNTS['routes.ts']);
  });
});

describe('Q261 server logs (routes.ts, app.ts, customAuth.ts, storage.ts)', () => {
  it('no argument of any console call is a whole error (error, err, e, ex, cause, *Error, *Err), a { error } shorthand, an error .message/.stack, req.body, JSON.stringify(…) or a school or person name, email or phone (Q273: log the id), except the allow-listed Q254/Q212 lines', () => {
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

  it('every allow-list entry still matches exactly one console call by its whole text (a stale entry fails)', () => {
    const stale = ALLOW
      .filter((a) => callsByFile[a.file].filter((c) => norm(c.text) === norm(a.call)).length !== 1)
      .map((a) => `${a.file}: ${a.call} (${a.why})`);
    expect(stale).toEqual([]);
  });

  it('per-file console-call counts (a removed or added log line fails here)', () => {
    const counts = Object.fromEntries(FILES.map((f) => [f, callsByFile[f].length]));
    expect(counts).toEqual(COUNTS);
  });

  it('per-file raw cross-check: the parser sees every console.<level>( in the text', () => {
    const parsed = Object.fromEntries(FILES.map((f) => [f, callsByFile[f].length]));
    const raw = Object.fromEntries(FILES.map((f) => [f, (sources[f].match(RAW_CALL) ?? []).length]));
    expect(parsed).toEqual(raw);
  });

  it('the rule itself: each pattern is caught, and a code, id or plain text is not', () => {
    for (const bad of [
      'error', 'ex', 'cause', 'dbError', '{ error }', '{ code, err }', 'error.message', 'e?.stack', 'verifyError.message', 'req.body', 'JSON.stringify(row)', '`x ${err.message}`',
      // Q263 forms
      'dbError.detail', 'e?.detail', '{ err: error }', '{ error: err }', '{ code: 1, cause: e }', '`x ${err}`', '`x ${error.foo}`', '`x ${e?.message}`',
      'String(err)', 'String( dbError )', 'err.toString()', 'e?.toString()', '{ ...err }', '{ code: 1, ...error }',
      // Q273 forms
      "String(err ?? '')", "String(error || '')", "`x ${err ?? ''}`", "`x ${e || ''}`", 'err?.toString()', '`x ${err?.toString()}`',
      'school.name', 'student?.firstName', '`stop for ${school.name}`', '{ email: user.email }',
    ]) {
      expect(breaks(bad), bad).not.toBeNull();
    }
    for (const ok of [
      "'text'", "'req.body is not a Buffer'", '`body ${bus.id}`', 'errorCode(error)', 'bus.id', 'insertResult.length', '{ code: errorCode(error) }', 'pgError(error)?.code',
      'err.code', 'err.name', 'e?.code', '`x ${err.code}`', '`x ${e?.name}`', '{ code: err.code }', '{ name: err?.name }', 'String(bus.id)', 'bus.id.toString()', '{ ...existing }', "'String(err) in text'",
      // Q273 forms
      "String(err?.code ?? '')", "`x ${err?.code ?? ''}`", "String(bus.id ?? '')", 'err?.code?.toString()', 'school.id', "'school.name in text'", 'err.name', 'route.name',
    ]) {
      expect(breaks(ok), ok).toBeNull();
    }
  });
});
