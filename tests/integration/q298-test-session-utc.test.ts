// Q298: integration-test DB sessions run in UTC (tests/integration/setup.ts
// sets PGOPTIONS before anything imports server/db.ts). Day columns hold UTC
// wall time, so a row inserted with the column's defaultNow() must land on the
// UTC clock, whatever the Mac's or the Postgres server's own time zone.
import { describe, it, expect } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { studentCheckIns } from '@shared/schema';
import { useIntegrationHarness } from './harness';

const h = useIntegrationHarness();

const SETUP_LINE = "process.env.PGOPTIONS = '-c TimeZone=UTC'";

describe('Q298 test DB session is UTC', () => {
  it(`SHOW TimeZone through the app's pool is UTC (red if setup.ts drops \`${SETUP_LINE}\`)`, async () => {
    const res = await h.pool.query<{ TimeZone: string }>('SHOW TimeZone');
    expect(res.rows[0].TimeZone).toBe('UTC');
  });

  it(`a check-in inserted with check_in_date's default holds UTC wall time and today's UTC date (red if setup.ts drops \`${SETUP_LINE}\` on a non-UTC server)`, async () => {
    const [row] = await h.db.insert(studentCheckIns)
      .values({ companyId: h.ids.companyA, studentId: h.ids.studentA, parentId: h.ids.parentA })
      .returning({ id: studentCheckIns.id });

    const [check] = await h.db
      .select({
        driftSeconds: sql<number>`abs(extract(epoch from ((now() at time zone 'UTC') - ${studentCheckIns.checkInDate})))::float8`,
        sameUtcDay: sql<boolean>`${studentCheckIns.checkInDate}::date = (now() at time zone 'UTC')::date`,
      })
      .from(studentCheckIns)
      .where(eq(studentCheckIns.id, row.id));

    expect(check.driftSeconds).toBeLessThan(60);
    expect(check.sameUtcDay).toBe(true);
  });
});
