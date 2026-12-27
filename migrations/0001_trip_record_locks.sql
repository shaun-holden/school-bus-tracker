-- Already on staging and production. Never run this file there.
-- Q5: the trip-record locks (Q393 decision K), which shared/schema.ts can't express.
-- The 5 inner statements of release-q400-trip-locks-after-reset.sql PART 2, copied
-- exactly, without the DO wrapper and its guard. Written by hand (--custom).
  CREATE OR REPLACE FUNCTION trip_record_refuse_change() RETURNS trigger LANGUAGE plpgsql AS $fn$
  BEGIN
    RAISE EXCEPTION 'trip records are add-only (Q393 decision K): % on % refused', TG_OP, TG_TABLE_NAME;
  END
  $fn$;
--> statement-breakpoint
  CREATE TRIGGER "trip_events_no_change" BEFORE UPDATE OR DELETE ON "trip_events" FOR EACH ROW EXECUTE FUNCTION trip_record_refuse_change();
--> statement-breakpoint
  CREATE TRIGGER "trip_events_no_truncate" BEFORE TRUNCATE ON "trip_events" FOR EACH STATEMENT EXECUTE FUNCTION trip_record_refuse_change();
--> statement-breakpoint
  CREATE TRIGGER "trips_no_delete" BEFORE DELETE ON "trips" FOR EACH ROW EXECUTE FUNCTION trip_record_refuse_change();
--> statement-breakpoint
  CREATE TRIGGER "trips_no_truncate" BEFORE TRUNCATE ON "trips" FOR EACH STATEMENT EXECUTE FUNCTION trip_record_refuse_change();
