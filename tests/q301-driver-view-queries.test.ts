// Q301: the driver screen asks for its own route's attendance and tasks with
// ?view=driver, and its check-in picker shows names and on-duty only. Source
// pins on driver-dashboard.tsx (the Q246/Q294 pattern; no DOM here), plus a
// real QueryClient check that the key shape the screen uses is still
// refreshed by the existing invalidateQueries({ queryKey: [path] }) calls and
// that the shared default fetcher builds the ?view=driver URL.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { QueryClient, type QueryFunctionContext } from '@tanstack/react-query';
import { getQueryFn } from '../client/src/lib/queryClient';

const SRC = readFileSync(resolve(__dirname, '..', 'client/src/pages/driver-dashboard.tsx'), 'utf8');

function queryBlock(marker: string): string {
  const start = SRC.indexOf(marker);
  expect(start, marker).toBeGreaterThan(-1);
  return SRC.slice(start, SRC.indexOf('});', start));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Q301 driver screen queries carry the driver-view marker', () => {
  it('the helper builds `${path}?view=driver` and keys [path, { view: "driver" }]', () => {
    expect(SRC).toContain('const DRIVER_VIEW_PARAM = "view=driver";');
    const helper = SRC.slice(SRC.indexOf('function driverViewQuery('), SRC.indexOf('// Schema for driver route broadcast'));
    expect(helper).toContain('queryKey: [path, { view: "driver" }] as const');
    expect(helper).toContain('queryKey: [`${path}?${DRIVER_VIEW_PARAM}`]');
    expect(helper).toContain('getQueryFn<unknown>({ on401: "returnNull" })');
  });

  it('the attendance query uses it (red if the marker is removed from the attendance request)', () => {
    const block = queryBlock('const { data: studentAttendanceData } = useQuery({');
    expect(block).toContain('...driverViewQuery("/api/student-attendance"),');
    expect(block).not.toContain('queryKey: ["/api/student-attendance"]');
  });

  it('the tasks query uses it (red if the marker is removed from the tasks request)', () => {
    const block = queryBlock('const { data: driverTasks } = useQuery({');
    expect(block).toContain('...driverViewQuery("/api/driver-tasks"),');
    expect(block).not.toContain('queryKey: ["/api/driver-tasks"]');
  });

  it('every refresh on the screen still targets the plain path prefix', () => {
    expect(SRC.match(/invalidateQueries\(\{ queryKey: \["\/api\/student-attendance"\] \}\)/g)?.length).toBeGreaterThan(0);
    expect(SRC.match(/invalidateQueries\(\{ queryKey: \["\/api\/driver-tasks"\] \}\)/g)?.length).toBeGreaterThan(0);
  });
});

describe('Q301 the key shape still refreshes and builds the right URL', () => {
  it('invalidateQueries({ queryKey: [path] }) marks [path, { view: "driver" }] stale (prefix match)', async () => {
    const client = new QueryClient();
    for (const path of ['/api/student-attendance', '/api/driver-tasks']) {
      const key = [path, { view: 'driver' }] as const;
      client.setQueryData(key, []);
      expect(client.getQueryState(key)?.isInvalidated).toBe(false);
      await client.invalidateQueries({ queryKey: [path] });
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    }
  });

  it('the default fetcher called with the screen\'s crafted key fetches `${path}?view=driver`', async () => {
    const fetchMock = vi.fn(async () => new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const ctx = { queryKey: ['/api/student-attendance?view=driver'], signal: new AbortController().signal, meta: undefined } as unknown as QueryFunctionContext;
    await getQueryFn<unknown>({ on401: 'returnNull' })(ctx);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe('/api/student-attendance?view=driver');
  });
});

describe('Q301 check-in picker shows names and on-duty only', () => {
  it('the picker renders no email, phone or licence (red if they come back)', () => {
    const start = SRC.indexOf('adminDrivers.map((driver: any) => (');
    expect(start).toBeGreaterThan(-1);
    const picker = SRC.slice(start, SRC.indexOf('</SelectItem>', start));
    expect(picker).toContain('{driver.firstName} {driver.lastName}');
    expect(picker).toContain('driver.isOnDuty');
    for (const field of ['driver.email', 'driver.phone', 'driver.licenseNumber', 'driver.licenseState']) {
      expect(picker).not.toContain(field);
    }
  });
});
