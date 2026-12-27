-- Staging reset only: put back the trip-record locks (Q393 decision K) after the schema push (STAGING.md step 3b).
-- Why: the schema push makes the trips and trip_events tables, but NOT the function and 4 triggers that make trip
-- records add-only (they come from migrations/0001_trip_record_locks.sql). After a schema reset they are gone.
--
-- DATABASE: STAGING (Postgres-cKuC) ONLY, right after the schema push and BEFORE the seed. Never production
-- (production has its locks; nothing there is reset).
-- Run each PART on its own in the Railway Query tab, in order. PART 2 is ONE statement: paste it whole,
-- from DO to the final END $$;. Never paste it into a Claude window's terminal.
-- The 5 statements inside PART 2 are the 5 statements of migrations/0001_trip_record_locks.sql
-- (tests/integration/q5-migrations.test.ts case 7 checks that, and that this block puts all 5 back).

-- PART 1 (read-only): expect trips_exists true, trip_events_exists true, triggers 0.
-- Anything else -> STOP and tell COACH.
SELECT
  to_regclass('public.trips') IS NOT NULL AS trips_exists,
  to_regclass('public.trip_events') IS NOT NULL AS trip_events_exists,
  (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE c.relname IN ('trips','trip_events') AND NOT t.tgisinternal) AS triggers;

-- PART 2 (the change): one statement, all or nothing. Any error -> nothing is changed; tell COACH.
DO $$
BEGIN
  IF to_regclass('public.trips') IS NULL OR to_regclass('public.trip_events') IS NULL THEN
    RAISE EXCEPTION 'a trip table is missing - stop and tell COACH';
  END IF;
  CREATE OR REPLACE FUNCTION trip_record_refuse_change() RETURNS trigger LANGUAGE plpgsql AS $fn$
  BEGIN
    RAISE EXCEPTION 'trip records are add-only (Q393 decision K): % on % refused', TG_OP, TG_TABLE_NAME;
  END
  $fn$;
  CREATE TRIGGER "trip_events_no_change" BEFORE UPDATE OR DELETE ON "trip_events" FOR EACH ROW EXECUTE FUNCTION trip_record_refuse_change();
  CREATE TRIGGER "trip_events_no_truncate" BEFORE TRUNCATE ON "trip_events" FOR EACH STATEMENT EXECUTE FUNCTION trip_record_refuse_change();
  CREATE TRIGGER "trips_no_delete" BEFORE DELETE ON "trips" FOR EACH ROW EXECUTE FUNCTION trip_record_refuse_change();
  CREATE TRIGGER "trips_no_truncate" BEFORE TRUNCATE ON "trips" FOR EACH STATEMENT EXECUTE FUNCTION trip_record_refuse_change();
END $$;

-- PART 3 (read-only check): expect trips_columns 17, trip_events_columns 15, constraints 8, indexes 7,
-- triggers 4, triggers_on 4, rows 0. Anything else -> STOP and tell COACH.
SELECT
  (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'trips') AS trips_columns,
  (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'trip_events') AS trip_events_columns,
  (SELECT count(*) FROM information_schema.table_constraints WHERE table_schema = 'public' AND table_name IN ('trips','trip_events') AND constraint_type IN ('PRIMARY KEY','FOREIGN KEY')) AS constraints,
  (SELECT count(*) FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('trips','trip_events')) AS indexes,
  (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relname IN ('trips','trip_events') AND NOT t.tgisinternal) AS triggers,
  (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relname IN ('trips','trip_events') AND NOT t.tgisinternal AND t.tgenabled = 'O') AS triggers_on,
  (SELECT count(*) FROM trips) + (SELECT count(*) FROM trip_events) AS rows;
