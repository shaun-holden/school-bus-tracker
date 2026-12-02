import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from "@shared/schema";
import { pgError } from './dbErrors';

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

// Q83 (N-10): a hung database fails a connect after 10 s instead of stalling
// requests without limit.
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10_000 });
// An idle connection that drops (database restart, network blip) emits
// 'error' on the pool; with no listener Node would exit. Log the pg code only:
// never the message, the database address or the stack.
pool.on('error', (e) => console.error('DB pool error', pgError(e)?.code ?? 'unknown'));
export const db = drizzle({ client: pool, schema });
