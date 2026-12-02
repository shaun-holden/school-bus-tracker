import { describe, it, expect } from 'vitest';
import { ALLOWED_ORIGINS, allowedOrigins } from '../server/origins';

describe('CORS allowlist', () => {
  it('contains the five plan-aligned origins', () => {
    expect(ALLOWED_ORIGINS).toContain('capacitor://localhost');
    expect(ALLOWED_ORIGINS).toContain('ionic://localhost');
    expect(allowedOrigins('development')).toContain('http://localhost');
    expect(ALLOWED_ORIGINS).toContain('https://www.schoolbustracker.org');
    expect(ALLOWED_ORIGINS).toContain('https://schoolbustracker.org');
  });
});
