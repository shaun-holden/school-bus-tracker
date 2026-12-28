import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { resolve, join } from 'path';

// Q551: the parent's emergency button used to show "Emergency services have
// been notified" while sending nothing to anyone. It now opens a box that
// says to call 911, and it calls nobody by itself.

const ROOT = resolve(__dirname, '..');
const FILE = resolve(ROOT, 'client/src/components/parent/ParentQuickActions.tsx');
const src = readFileSync(FILE, 'utf8');

function allSource(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...allSource(p));
    else if (/\.(tsx?|jsx?)$/.test(name)) out.push(p);
  }
  return out;
}

// The emergency box: from its <AlertDialog> to the closing tag.
function emergencyBlock(): string {
  const start = src.indexOf('<AlertDialog>');
  const end = src.indexOf('</AlertDialog>');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end + '</AlertDialog>'.length);
}

describe('Q551 the emergency button tells the truth', () => {
  it('the old "services have been notified" claim is nowhere in client/src', () => {
    const hits = allSource(resolve(ROOT, 'client/src')).filter((p) =>
      /emergency services have been notified/i.test(readFileSync(p, 'utf8')),
    );
    expect(hits).toEqual([]);
    expect(src).not.toMatch(/Emergency Contact/);
  });

  it('the button reads "In an emergency" and is the trigger of the box', () => {
    const block = emergencyBlock();
    expect(block).toMatch(
      /<AlertDialogTrigger asChild>\s*<Button[\s\S]*?data-testid="button-emergency-contact"[\s\S]*?>\s*<i className="fas fa-phone-alt mr-2"><\/i>\s*In an emergency\s*<\/Button>\s*<\/AlertDialogTrigger>/,
    );
  });

  it('the box has the exact title, text and one Close button', () => {
    const block = emergencyBlock();
    expect(block).toContain('<AlertDialogTitle>Call 911 in an emergency</AlertDialogTitle>');
    const desc = block.match(/<AlertDialogDescription>\s*([\s\S]*?)\s*<\/AlertDialogDescription>/);
    expect(desc?.[1]).toBe(
      "This app doesn't contact emergency services or your school. If someone is in danger, call 911 now. For anything else, call your school or send your driver a message.",
    );
    expect(block).toMatch(/<AlertDialogCancel[^>]*>Close<\/AlertDialogCancel>/);
    expect(block.match(/<AlertDialog(Cancel|Action)\b/g)).toEqual(['<AlertDialogCancel']);
  });

  it('the box stays until closed: it is not a toast', () => {
    expect(src).not.toMatch(/handleEmergencyContact/);
    const toasts = src.match(/toast\(\{[\s\S]*?\}\);/g) ?? [];
    for (const t of toasts) expect(t).not.toMatch(/911|emergency/i);
  });

  it('it sends no request and has no call link', () => {
    const block = emergencyBlock();
    expect(block).not.toMatch(/onClick|apiRequest|fetch\(|mutate|tel:|href=/);
  });
});
