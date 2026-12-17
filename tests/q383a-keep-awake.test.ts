// Q383a: the driver's screen stays awake while on duty.
// - client/src/lib/keepAwake.ts: setKeepAwake(on) checks isSupported first,
//   then keepAwake / allowSleep; it never throws (one warning, no data).
// - driver-dashboard.tsx (source pins): an effect on [isOnDuty] keeps the
//   screen awake and its cleanup lets it sleep; an on-duty-only banner above
//   the tab contents (moved from the overview tab by Q393c).
// Unit project: no database, no server import; the plugin is mocked.
//
// Each title names the clause whose deletion (or change) turns it red.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const m = vi.hoisted(() => ({
  isSupported: vi.fn(async (): Promise<{ isSupported: boolean }> => ({ isSupported: true })),
  keepAwake: vi.fn(async (): Promise<void> => undefined),
  allowSleep: vi.fn(async (): Promise<void> => undefined),
}));

vi.mock('@capacitor-community/keep-awake', () => ({
  KeepAwake: { isSupported: m.isSupported, keepAwake: m.keepAwake, allowSleep: m.allowSleep },
}));

import { setKeepAwake } from '../client/src/lib/keepAwake';

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  m.isSupported.mockReset().mockResolvedValue({ isSupported: true });
  m.keepAwake.mockReset().mockResolvedValue(undefined);
  m.allowSleep.mockReset().mockResolvedValue(undefined);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Q383a setKeepAwake', () => {
  it('on → keepAwake once, never allowSleep (red if the on branch calls the wrong method)', async () => {
    await setKeepAwake(true);
    expect(m.keepAwake).toHaveBeenCalledTimes(1);
    expect(m.allowSleep).not.toHaveBeenCalled();
  });

  it('off → allowSleep once, never keepAwake (red if the off branch is removed)', async () => {
    await setKeepAwake(false);
    expect(m.allowSleep).toHaveBeenCalledTimes(1);
    expect(m.keepAwake).not.toHaveBeenCalled();
  });

  it('isSupported false → neither is called (red if the isSupported check is dropped)', async () => {
    m.isSupported.mockResolvedValue({ isSupported: false });
    await setKeepAwake(true);
    await setKeepAwake(false);
    expect(m.keepAwake).not.toHaveBeenCalled();
    expect(m.allowSleep).not.toHaveBeenCalled();
  });

  it('the plugin throws → setKeepAwake resolves, with one data-free warning (red if the try/catch is removed)', async () => {
    m.keepAwake.mockRejectedValue(new Error('plugin-q383a-failure'));
    await expect(setKeepAwake(true)).resolves.toBeUndefined();
    m.isSupported.mockRejectedValue(new Error('plugin-q383a-failure'));
    await expect(setKeepAwake(false)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    for (const call of warn.mock.calls) expect(call).toEqual(['Keep awake failed']);
  });
});

const src = readFileSync(resolve(__dirname, '..', 'client/src/pages/driver-dashboard.tsx'), 'utf8');

function between(start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing: ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  expect(j, `missing after ${start}: ${end}`).toBeGreaterThan(i);
  return src.slice(i, j);
}

describe('Q383a driver-dashboard source pins', () => {
  it('imports setKeepAwake from the wrapper', () => {
    expect(src).toContain('import { setKeepAwake } from "@/lib/keepAwake";');
  });

  it('an effect on [isOnDuty] calls setKeepAwake(true) when on duty and its cleanup calls setKeepAwake(false) (red if the cleanup is removed)', () => {
    const effect = between('// Q383a: the screen stays awake while on duty', '}, [isOnDuty]);');
    expect(effect).toMatch(/useEffect\(\(\) => \{\s*if \(!isOnDuty\) return;\s*void setKeepAwake\(true\);/);
    expect(effect).toMatch(/return \(\) => \{\s*void setKeepAwake\(false\);\s*\};\s*$/);
    expect(src.split('setKeepAwake(').length - 1).toBe(2);
  });

  // Q393c: the banner moved, unchanged, from the overview tab to just above the
  // tab contents (after </TabsList>, before the first TabsContent), so the Run
  // default tab shows it too.
  it('the banner sits above the tab contents, after PushPermissionCard, and gated on isOnDuty (red if it shows off duty too)', () => {
    const above = between('</TabsList>', '<TabsContent value=');
    const banner = 'Leave this screen open, then put the phone down.';
    expect(above).toContain(banner);
    expect(above).toContain("Don't touch it while driving. The screen stays on so families can see the bus. Locking the phone or switching apps stops the bus location.");
    // Q383b: the old title is gone (it read as a mixed message next to "Drive safely").
    expect(src).not.toContain('Keep this screen open while driving.');
    const order = ['<PushPermissionCard role="driver" />', banner].map((s) => above.indexOf(s));
    expect(order.every((x) => x >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // The nearest gate opened before the banner, above the tab contents.
    const bannerAt = above.indexOf(banner);
    const gateAt = above.lastIndexOf('{isOnDuty && (', bannerAt);
    expect(gateAt).toBeGreaterThan(above.indexOf('<PushPermissionCard role="driver" />'));
    const gate = above.slice(gateAt, bannerAt);
    expect(gate).toContain('data-testid="banner-keep-screen-open"');
    expect(gate).not.toContain(')}');
    expect(src.split(banner).length - 1).toBe(1);
  });
});
