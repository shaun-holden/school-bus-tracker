// Q306: one role list for "messages as the driver", exported from tenant.ts
// and used by isMessagingDriverRole and storage.ts's SQL role filters.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MESSAGING_DRIVER_ROLES, isMessagingDriverRole } from '../server/tenant';

describe('Q306 MESSAGING_DRIVER_ROLES', () => {
  it('is exactly driver and driver_admin', () => {
    expect([...MESSAGING_DRIVER_ROLES]).toEqual(['driver', 'driver_admin']);
  });

  it('isMessagingDriverRole is true for exactly the exported pair', () => {
    for (const role of MESSAGING_DRIVER_ROLES) expect(isMessagingDriverRole(role)).toBe(true);
    for (const role of ['admin', 'master_admin', 'parent', '', null, undefined]) {
      expect(isMessagingDriverRole(role)).toBe(false);
    }
  });

  it('storage.ts has no inline driver/driver_admin list left (it uses the export)', () => {
    const src = readFileSync(resolve(__dirname, '..', 'server/storage.ts'), 'utf8');
    expect(src).toContain('import { MESSAGING_DRIVER_ROLES } from "./tenant";');
    expect(src).not.toMatch(/\[\s*'driver',\s*'driver_admin'\s*\]/);
    expect(src).not.toMatch(/'parent',\s*'driver',\s*'driver_admin'/);
  });

  it('tenant.ts stays import-free', () => {
    const src = readFileSync(resolve(__dirname, '..', 'server/tenant.ts'), 'utf8');
    expect(src).not.toMatch(/^import /m);
  });
});
