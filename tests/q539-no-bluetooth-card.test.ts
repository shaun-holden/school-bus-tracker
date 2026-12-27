import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

// Q539: the parent screen's "Bus Check-In" card promised that the driver's
// device would detect boarding, which no driver screen does. The card and its
// file are gone; the live map, each child's status card and the link-code box
// stay. Reads the client sources as text (no DOM, no database). Each title
// names what turns it red.
const CLIENT = path.resolve(__dirname, '../client/src');
const PAGE = fs.readFileSync(path.join(CLIENT, 'pages/parent-dashboard.tsx'), 'utf8');

const clientFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return clientFiles(p);
    return /\.(tsx?|jsx?)$/.test(e.name) ? [p] : [];
  });

describe('Q539 the parent screen has no Bluetooth check-in card', () => {
  it('the parent screen neither imports nor renders BluetoothCheckIn (red if the card is put back)', () => {
    expect(PAGE).not.toMatch(/BluetoothCheckIn/);
    expect(fs.existsSync(path.join(CLIENT, 'components/parent/BluetoothCheckIn.tsx'))).toBe(false);
  });

  it('no file in client/src holds the text "automatically detect" or names BluetoothCheckIn (red if the promise comes back anywhere)', () => {
    const files = clientFiles(CLIENT);
    expect(files.length).toBeGreaterThan(50); // the walk really reads the client
    const hits = files.filter((f) => /automatically detect|BluetoothCheckIn/i.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(CLIENT, f));
    expect(hits).toEqual([]);
  });

  it('the live card, each child\'s status card and the link-code box are still on the screen (red if one is taken off with the card)', () => {
    expect(PAGE).toMatch(/<LiveTrackingCard\s*\/>/);
    expect(PAGE).toMatch(/<StudentStatusCard key=\{student\.id\} student=\{student\} \/>/);
    expect(PAGE).toMatch(/<LinkCodeEntry\s*\/>/);
    expect(PAGE).toMatch(/import StudentStatusCard from "@\/components\/parent\/StudentStatusCard"/);
    expect(PAGE).toMatch(/import LiveTrackingCard from "@\/components\/parent\/LiveTrackingCard"/);
  });
});
