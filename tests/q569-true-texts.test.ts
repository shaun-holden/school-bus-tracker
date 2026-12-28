import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { resolve, join } from 'path';

// Q569: three texts promised a message or an email the app never sends. The
// old sentences are gone from every client source file; the two new ones are
// in their own file. Whitespace is folded, so a sentence split across JSX
// lines still counts.

const ROOT = resolve(__dirname, '..');
const CLIENT = resolve(ROOT, 'client/src');
const fold = (s: string) => s.replace(/\s+/g, ' ');

function allSource(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...allSource(p));
    else if (/\.(tsx?|jsx?)$/.test(name)) out.push(p);
  }
  return out;
}

const everything = allSource(CLIENT).map((p) => ({ p, text: fold(readFileSync(p, 'utf8')) }));
const read = (rel: string) => fold(readFileSync(resolve(ROOT, rel), 'utf8'));

describe('Q569 the three old promises are gone from client/src', () => {
  const OLD = [
    'You will be notified when the bus returns to service',
    "you'll see their route and get notified when the bus is approaching.",
    'A confirmation email has been sent to your registered email address.',
  ];
  for (const sentence of OLD) {
    it(`nowhere: "${sentence}"`, () => {
      expect(everything.filter((f) => f.text.includes(sentence)).map((f) => f.p)).toEqual([]);
    });
  }
});

describe('Q569 the two new texts are in their file', () => {
  it('LiveTrackingCard: the maintenance line says to ask the school', () => {
    expect(read('client/src/components/parent/LiveTrackingCard.tsx')).toContain('Ask your school when the bus is back in service');
  });

  it('support: the parent answer promises a notice at the child\'s stop', () => {
    expect(read('client/src/pages/support.tsx')).toContain("you'll see their route and get a notice when the bus reaches your child's stop.");
  });
});
