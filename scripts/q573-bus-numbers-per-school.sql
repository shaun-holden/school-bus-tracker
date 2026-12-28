-- Q573: bus numbers are unique per school, not across all schools.
-- Replaces the rule buses_bus_number_unique (one bus_number in the whole table) with
-- buses_company_id_bus_number_unique (one bus_number per company_id; buses without a school stay unique among
-- themselves: NULLS NOT DISTINCT). The same change as migrations/0002_bus_numbers_per_school.sql.
-- tests/integration/q5-migrations.test.ts runs PART 1, PART 2 and PART 3 on a throwaway database.
--
-- ORDER: the database first, then the code (new code on the old database still refuses a second school's number,
-- with 409 "Bus number already exists"). Old code on the new database works. Staging first; production in its own release after a backup.
-- Run each PART on its own in the Railway Query tab, in order. PART 2 is ONE statement: paste it whole,
-- from DO to the final END $$;. Never paste it into a Claude window's terminal.

-- PART 1 (read-only): expect old_rule true, new_rule false, same_number_pairs 0.
-- Anything else -> STOP and tell COACH. (No numbers or names are shown.)
SELECT
  EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.buses'::regclass AND conname = 'buses_bus_number_unique') AS old_rule,
  EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.buses'::regclass AND conname = 'buses_company_id_bus_number_unique') AS new_rule,
  (SELECT count(*) FROM buses a JOIN buses b
     ON a.bus_number = b.bus_number AND a.company_id IS NOT DISTINCT FROM b.company_id AND a.id < b.id) AS same_number_pairs;

-- PART 2 (the change): one statement, all or nothing. Any error -> nothing is changed; tell COACH.
DO $$
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.buses'::regclass AND conname = 'buses_bus_number_unique') THEN
    RAISE EXCEPTION 'Q573: the old rule buses_bus_number_unique is missing - nothing changed; stop and tell COACH';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.buses'::regclass AND conname = 'buses_company_id_bus_number_unique') THEN
    RAISE EXCEPTION 'Q573: the new rule buses_company_id_bus_number_unique is already there - nothing changed; stop and tell COACH';
  END IF;
  ALTER TABLE "buses" ADD CONSTRAINT "buses_company_id_bus_number_unique" UNIQUE NULLS NOT DISTINCT ("company_id", "bus_number");
  ALTER TABLE "buses" DROP CONSTRAINT "buses_bus_number_unique";
END $$;

-- PART 3 (read-only check): expect old_rule false, new_rule true, same_number_pairs 0.
-- Anything else -> STOP and tell COACH.
SELECT
  EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.buses'::regclass AND conname = 'buses_bus_number_unique') AS old_rule,
  EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.buses'::regclass AND conname = 'buses_company_id_bus_number_unique') AS new_rule,
  (SELECT count(*) FROM buses a JOIN buses b
     ON a.bus_number = b.bus_number AND a.company_id IS NOT DISTINCT FROM b.company_id AND a.id < b.id) AS same_number_pairs;

-- THE WAY BACK (comments only; not part of this release). It works only while no two schools share a bus number
-- (otherwise the ADD below fails and nothing changes). One statement:
-- DO $$
-- BEGIN
--   PERFORM set_config('lock_timeout', '5s', true);
--   ALTER TABLE "buses" ADD CONSTRAINT "buses_bus_number_unique" UNIQUE ("bus_number");
--   ALTER TABLE "buses" DROP CONSTRAINT "buses_company_id_bus_number_unique";
-- END $$;
