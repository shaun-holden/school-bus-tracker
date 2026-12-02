// Q85 (SC-6), HTTP level: with NODE_ENV=production at createApp time, the
// cross-site write guard blocks Origin http://localhost and still lets the iOS
// app's capacitor://localhost through. The shared harness builds its app under
// NODE_ENV=test (where http://localhost stays allowed), so this file builds its
// own app with NODE_ENV stubbed and needs no seed or login. The guard answers
// before any route runs.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import supertest from 'supertest';
import type { Express } from 'express';
import { createApp } from '../../server/app';
import { pool } from '../../server/db';

let app: Express;

beforeAll(async () => {
  vi.stubEnv('NODE_ENV', 'production');
  try {
    ({ app } = await createApp({ requestLog: false }));
  } finally {
    vi.unstubAllEnvs();
  }
  expect(process.env.NODE_ENV).toBe('test');
});

afterAll(async () => {
  await pool.end();
});

describe('Q85 production app: allowedOrigins(NODE_ENV) leaves out http://localhost', () => {
  it('POST /api/auth/logout with Origin http://localhost → 403 Cross-site request blocked', async () => {
    const res = await supertest(app).post('/api/auth/logout').set('Origin', 'http://localhost');
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: 'Cross-site request blocked' });
  });

  it('POST /api/auth/logout with Origin capacitor://localhost → not 403', async () => {
    const res = await supertest(app).post('/api/auth/logout').set('Origin', 'capacitor://localhost');
    expect(res.status).not.toBe(403);
  });
});
