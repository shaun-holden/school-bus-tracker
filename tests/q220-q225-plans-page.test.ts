// Q220: on the plans page, the signed-in "View application status" + Sign Out
// row sits at the top (under the heading, above the plan cards), not at the
// bottom. Q225: a 409 "already has a subscription" from checkout is an
// expected state, so it shows as a normal toast; every other checkout error
// stays red. The 409 is decided by the status code, never by the words.
// Source pins, like the Q214 tests.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SRC = readFileSync(
  resolve(__dirname, '..', 'client/src/pages/onboarding-plans.tsx'),
  'utf8',
);

// The checkout onError handler, comments stripped (so a comment naming the
// server's words never counts as code).
function onErrorCode(): string {
  const start = SRC.indexOf('onError: (error: Error) => {');
  expect(start).toBeGreaterThan(-1);
  const end = SRC.indexOf('\n  });', start);
  expect(end).toBeGreaterThan(start);
  return SRC.slice(start, end)
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, ''))
    .join('\n');
}

describe('Q220 application status row at the top of the plans page', () => {
  it('the link-application-status row comes before the plan-card list (red if moved back below the cards)', () => {
    const linkAt = SRC.indexOf('data-testid="link-application-status"');
    const titleAt = SRC.indexOf('data-testid="text-page-title"');
    const listAt = SRC.indexOf('{plans.length === 0 ? (');
    const cardsAt = SRC.indexOf('plans.map(');
    expect(linkAt).toBeGreaterThan(-1);
    expect(titleAt).toBeGreaterThan(-1);
    expect(listAt).toBeGreaterThan(-1);
    expect(cardsAt).toBeGreaterThan(-1);
    expect(linkAt).toBeGreaterThan(titleAt);
    expect(linkAt).toBeLessThan(listAt);
    expect(linkAt).toBeLessThan(cardsAt);
    // The Sign Out button sits in the same row, also above the cards.
    const btnAt = SRC.indexOf('data-testid="button-plans-logout"');
    expect(btnAt).toBeGreaterThan(linkAt);
    expect(btnAt).toBeLessThan(listAt);
  });

  it('the row appears exactly once, only when signed in, with the same link target', () => {
    expect(SRC.split('data-testid="link-application-status"').length).toBe(2);
    expect(SRC.split('data-testid="button-plans-logout"').length).toBe(2);
    const linkAt = SRC.indexOf('data-testid="link-application-status"');
    const guardAt = SRC.slice(0, linkAt).lastIndexOf('{isAuthenticated && (');
    expect(guardAt).toBeGreaterThan(SRC.indexOf('data-testid="text-page-title"'));
    // No other JSX opens between the guard and the row's wrapper div.
    expect(SRC.slice(guardAt, linkAt)).toMatch(/^\{isAuthenticated && \(\s*<div [^>]*>\s*<Link href="\/onboarding\/pending" [^>]*$/);
  });
});

describe('Q225 calm "already subscribed" note on checkout', () => {
  it('a 409 uses the default toast, no destructive variant (red if the 409 toast is destructive again)', () => {
    const code = onErrorCode();
    expect(code).toMatch(/if \(isAlreadySubscribed\) \{\s*toast\(\{ title \}\);\s*\} else \{/);
  });

  it('a non-409 error still uses the destructive toast (red if every checkout error is calm)', () => {
    const code = onErrorCode();
    expect(code).toMatch(/\} else \{\s*toast\(\{ title, variant: "destructive" \}\);\s*\}/);
  });

  it('the 409 decision reads the status code, not the message words (red if it matches the words)', () => {
    const code = onErrorCode();
    // Decided by the "409: " status prefix of the raw error text.
    expect(code).toContain('const raw = String(error?.message ?? "");');
    expect(code).toMatch(/const isAlreadySubscribed = \/\^409: \/\.test\(raw\);/);
    // The Q208 body parse is unchanged.
    expect(code).toContain('/^\\d{3}: ([\\s\\S]*)$/.exec(raw)');
    expect(code).toContain('JSON.parse(match[1])');
    // No string literal holding the server's words in the handler's code.
    expect(code).not.toMatch(/["'`/][^"'`\n]*already[^"'`\n]*["'`/]/i);
    expect(code).not.toMatch(/subscription/i);
  });
});
