// Q278 guard: no reply in server/ sends Zod's raw issues. Each `.json(...)`
// call is read whole (balanced parentheses, so multi-line calls count) and
// must not hold a key whose value is a bare `<x>.errors` or `<x>.issues`
// (`errors: error.errors`, `details: parsed.error.issues`, ...). Wrapping it
// as `safeIssues(<x>.issues)` is the allowed form.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SERVER = resolve(__dirname, '../server');
const RAW_ISSUES_KEY = /\b\w+\s*:\s*[\w$.?!]+\.(errors|issues)\b(?!\s*\()/;
// Q281: more raw forms inside a `res.…json(` / `res.…send(` reply.
// Error-like names, as in the Q260 log guard: error, err, e, ex, cause, *Error, *Err.
const ERR_NAME = String.raw`(?:error|err|e|ex|cause|[A-Za-z_$][\w$]*(?:Error|Err))`;
const SHORTHAND_ISSUES = /[{,]\s*(?:errors|issues)\s*[,}]/;
const SPREAD_ERROR = new RegExp(String.raw`\.\.\.\s*${ERR_NAME}(?![\w$])`);
const WHOLE_ERROR = new RegExp(String.raw`^\.(?:json|send)\(\s*${ERR_NAME}\s*\)$`);

/** Every `.json(...)` call, and every `res.….send(...)` reply, with its line number. */
function jsonCalls(src: string): Array<{ line: number; text: string }> {
  const out: Array<{ line: number; text: string }> = [];
  const re = /\.json\(|\bres(?:\s*\.\s*\w+\([^()]*\))*\s*\.\s*send\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')') depth--;
    }
    // The text from `.json(` / `.send(` through the closing paren.
    const head = m[0].endsWith('json(') ? '.json(' : '.send(';
    out.push({ line: src.slice(0, m.index).split('\n').length, text: head + src.slice(m.index + m[0].length, i) });
  }
  return out;
}

function rawIssueReplies(src: string): string[] {
  return jsonCalls(src)
    .filter((c) => [RAW_ISSUES_KEY, SHORTHAND_ISSUES, SPREAD_ERROR, WHOLE_ERROR].some((re) => re.test(c.text)))
    .map((c) => `${c.line}: ${c.text.replace(/\s+/g, ' ').slice(0, 160)}`);
}

describe('Q278 guard: no raw Zod issues in any server/ reply', () => {
  it('self-test: a raw `errors: error.errors` (one line or split) and a raw `details: parsed.error.issues` are caught; `details: safeIssues(error.issues)` is not', () => {
    expect(rawIssueReplies('return res.status(400).json({ message: "x", errors: error.errors });')).toHaveLength(1);
    expect(rawIssueReplies('res.status(400).json({\n  message: "x",\n  errors: parsed.error.errors,\n});')).toHaveLength(1);
    expect(rawIssueReplies('res.status(400).json({ message: "x", details: parsed.error.issues })')).toHaveLength(1);
    expect(rawIssueReplies('return res.status(400).json({ message: "x", details: safeIssues(error.issues) });')).toEqual([]);
    expect(rawIssueReplies('res.json({ ok: true }); const n = error.issues.length;')).toEqual([]);
  });

  it('Q281 self-test: a shorthand `{ errors }` / `{ issues }`, a spread `...error` / `...err`, `json(error)` / `json(err)` and `.send(` with any of those are caught; the safe forms are not', () => {
    // shorthand key
    expect(rawIssueReplies('res.status(400).json({ message: "x", errors });')).toHaveLength(1);
    expect(rawIssueReplies('res.status(400).json({ issues, message: "x" });')).toHaveLength(1);
    expect(rawIssueReplies('res.status(400).json({ message: "x", details });')).toEqual([]);
    // spread of an error object
    expect(rawIssueReplies('res.status(400).json({ ...error, message: "x" });')).toHaveLength(1);
    expect(rawIssueReplies('res.status(500).json({ message: "x", ...err });')).toHaveLength(1);
    expect(rawIssueReplies('res.json({ ...existing, ok: true });')).toEqual([]);
    // the whole error
    expect(rawIssueReplies('res.status(400).json(error);')).toHaveLength(1);
    expect(rawIssueReplies('return res.status(500).json(err)')).toHaveLength(1);
    expect(rawIssueReplies('res.json(driver);')).toEqual([]);
    // .send( with each form, single- and multi-line
    expect(rawIssueReplies('res.status(400).send({ message: "x", errors: error.errors });')).toHaveLength(1);
    expect(rawIssueReplies('res.status(400).send({ errors });')).toHaveLength(1);
    expect(rawIssueReplies('res.status(400)\n  .send({ ...err });')).toHaveLength(1);
    expect(rawIssueReplies('res.status(500).send(error);')).toHaveLength(1);
    expect(rawIssueReplies('res.status(400).send("Bad request");')).toEqual([]);
    expect(rawIssueReplies('res.status(200).send(html);')).toEqual([]);
    // a .send( that is not a reply is not read
    expect(rawIssueReplies('await mailer.send({ ...err });')).toEqual([]);
  });

  it('every server/ file: no `.json(...)` or `res.….send(...)` reply sends `<x>.errors` / `<x>.issues` raw, a `{ errors }` / `{ issues }` shorthand, a spread error or a whole error (red if a raw Zod reply comes back)', () => {
    const files = readdirSync(SERVER, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    expect(files).toContain('routes.ts');
    expect(files).toContain('customAuth.ts');
    const found: string[] = [];
    for (const f of files) {
      for (const hit of rawIssueReplies(readFileSync(join(SERVER, f), 'utf8'))) found.push(`server/${f}:${hit}`);
    }
    expect(found).toEqual([]);
  });
});
