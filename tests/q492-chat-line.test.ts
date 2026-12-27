// Q492: MessagingPortal shows one small grey line, "Showing the latest 200
// messages", above the first message only when 200 or more came back (the
// server's CHAT_MESSAGE_CAP). Reads the source; no DOM.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = readFileSync(resolve(__dirname, '../client/src/components/shared/MessagingPortal.tsx'), 'utf8');
const LINE = 'Showing the latest 200 messages';

/** The guard in front of the line, e.g. `messages.length >= CHAT_SHOWN_LIMIT`. */
function guard(): string {
  const i = src.indexOf(LINE);
  expect(i).toBeGreaterThan(-1);
  const before = src.slice(0, i);
  const open = before.lastIndexOf('{');
  const m = /^\{\s*(messages\.length\s*[<>=!]+\s*[A-Za-z_0-9]+)\s*&&\s*\(/.exec(before.slice(open));
  expect(m, 'the line sits behind one `messages.length … &&` guard').not.toBeNull();
  return m![1];
}

function shows(count: number): boolean {
  const limit = /const CHAT_SHOWN_LIMIT = (\d+);/.exec(src);
  expect(limit).not.toBeNull();
  const expr = guard().replace('CHAT_SHOWN_LIMIT', limit![1]).replace('messages.length', String(count));
  expect(expr).toMatch(/^\d+\s*[<>=!]+\s*\d+$/);
  return new Function(`return (${expr});`)() as boolean;
}

describe('Q492: the "latest 200" line in a chat', () => {
  it('the limit is 200, the same as the server cap', () => {
    expect(src).toMatch(/const CHAT_SHOWN_LIMIT = 200;/);
  });

  it('the line text appears once, small and grey', () => {
    expect(src.split(LINE)).toHaveLength(2);
    const i = src.indexOf(LINE);
    const tag = src.slice(src.lastIndexOf('<p', i), i);
    expect(tag).toMatch(/text-xs/);
    expect(tag).toMatch(/text-muted-foreground/);
  });

  it('shows only from 200 on', () => {
    expect(shows(0)).toBe(false);
    expect(shows(3)).toBe(false);
    expect(shows(199)).toBe(false);
    expect(shows(200)).toBe(true);
    expect(shows(201)).toBe(true);
  });

  it('sits above the first message (before messages.map)', () => {
    const i = src.indexOf(LINE);
    const map = src.indexOf('messages.map(');
    expect(map).toBeGreaterThan(i);
    expect(src.lastIndexOf('No messages yet', i)).toBeGreaterThan(-1);
  });
});
