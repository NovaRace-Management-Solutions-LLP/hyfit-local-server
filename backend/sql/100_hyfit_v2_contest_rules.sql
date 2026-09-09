-- ============================================================================
-- 100: contest rules — the completion criteria a judge reads at each station.
--
-- WHAT THIS IS. "20 reps", "2 + 2 kg", "12-inch box": what an athlete in a
-- given contest has to do at each of the six stations before the judge may tap
-- Complete. Until now this lived in the tablet's own source
-- (`hyfit_judge/lib/models/contest_rules.dart`) as eight const arrays, which
-- meant every correction to a rep count — the load for one age band, a slot
-- moved, a contest added — was an APK rebuild, a signing run and a re-install
-- on every tablet at the venue. It is event configuration, so it belongs here.
--
-- ---------------------------------------------------------------- THE SHAPE
--
-- Two tables, because a contest's criteria are not always one set:
--
--   contest_rules        one row per contest, per event. Identity and the
--                        things that do not vary with the athlete: the name
--                        shown on the tablet, the time slot, which day it runs.
--
--   contest_rule_bands   the criteria themselves, under an AGE RANGE. Most
--                        contests have exactly one band covering everybody
--                        (min_age and max_age NULL). NextGen has four — 8–9 and
--                        10–11 on the lighter loads, 12–13 and 14–15 on the
--                        heavier — and that is the whole reason the criteria
--                        cannot hang off the contest row directly.
--
-- The band is resolved against the athlete's age ON THE CONTEST DATE, which is
-- what the tablet already computes from the roster's date of birth. An athlete
-- whose age falls in no band gets `out_of_band_label` and NO criteria panel,
-- which is the existing behaviour for a 16-year-old entered in NextGen: showing
-- them somebody else's loads would be worse than showing them nothing.
--
-- ------------------------------------------------------- WHY `stations` IS JSON
--
-- Six rows per band in a third table would state the same fact with more
-- machinery and no new invariant: nothing joins to a station, nothing counts
-- them, and no uniqueness rule about them decides what an athlete is shown. The
-- unit that is read, written, exported, imported and cached on a tablet is the
-- whole six-station set, and storing it as one document is what makes an export
-- byte-comparable with an import.
--
-- Each element is:
--
--   { "station": 1,                        -- 1..6, the position on the course
--     "name":    "Dumbbell Step-Ups",      -- '' = use the event's station name
--     "reps":    20,                       -- null where the station has none
--     "repUnit": "reps",                   -- 'reps' | 'squats' | 'flips' | …
--     "detail":  ["2 + 2 kg", "12-inch box"] }
--
-- THE REP COUNT IS A NUMBER, not a phrase inside `detail`. That is the point of
-- the migration: the tablet's old form carried "20 reps" as free text in a list
-- of display chips, so the one value anybody ever needs to correct was the one
-- value nothing could read. `detail` holds what is left — the loads, the box
-- height, the carry distance — and the tablet prints
-- `[...detail, reps + ' ' + repUnit]` joined with ' · ', which reproduces every
-- string the hardcoded build showed, character for character.
--
-- ------------------------------------------------------------ THE RUN LEG
--
-- `run_distance` on the band is the leg BETWEEN stations — the six runs the
-- tablet titles "200 m Run 1" … "200 m Run 6". One value per band rather than
-- one per run, because the six legs of a HYFIT course are the same lap; a
-- course that ever needs them to differ gets a column here, not six.
--
-- It was `'200 m Run $number'`, hardcoded in `race_format.dart`, for EVERY
-- contest — including the 8–15 year olds, whose farmer's carry is 100 m. That
-- may always have been wrong and nobody could tell, because the string was in
-- the APK and the APK said the same thing to everybody. The seeded defaults
-- keep 200 m on every band, deliberately: this migration must not silently
-- change what a judge is shown. Correct the NextGen and Grand Masters bands in
-- the console if 200 m is not what those athletes run.
--
-- -------------------------------------------------------------------- SCOPE
--
-- Per EVENT, not global. Two editions of HYFIT do not have to agree about the
-- loads, and an organiser correcting this year's tyre weight must not silently
-- rewrite what last year's athletes were judged against. It is also what makes
-- the export/import pair useful: last year's rules are a file you import into
-- this year's event and then edit.
--
-- APPLY TO BOTH DATABASES — prod and every venue server. Nothing here is pushed
-- between them (see 088 for the same argument about certificate templates): the
-- tablets at a venue read the venue server, so the venue server is where their
-- criteria have to be, and an offline event whose console 500s on this screen
-- has no way to correct a rep count at all. Import the JSON on both, or export
-- from prod and import at the venue.
--
-- Additive and idempotent; safe to re-run. Requires 080 (events).
--
--   node scripts/run-sql.mjs sql/100_hyfit_v2_contest_rules.sql
--   psql -d hyfit_local -v ON_ERROR_STOP=1 -f backend/sql/100_hyfit_v2_contest_rules.sql
-- ============================================================================

BEGIN;

SET search_path TO hyfit_v2, public;

DO $$
BEGIN
  IF to_regclass('hyfit_v2.events') IS NULL THEN
    RAISE EXCEPTION 'hyfit_v2.events does not exist — run 080 first';
  END IF;
END $$;

-- ------------------------------------------------------------ contest_rules
CREATE TABLE IF NOT EXISTS hyfit_v2.contest_rules (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  event_id           uuid NOT NULL
                       REFERENCES hyfit_v2.events (id) ON DELETE CASCADE,

  -- The feed's ContestID, as text. Text and not an integer because that is
  -- what RaceResult sends and what the tablet compares against: coercing it
  -- here would make '01' and '1' two different contests on the wire and one
  -- in the database.
  contest_id         text NOT NULL
                       CONSTRAINT hyfit_v2_contest_rules_contest_check
                       CHECK (btrim(contest_id) <> ''),

  -- What the tablet calls this contest on the verify screen and the roster
  -- row. The feed's own `category` is the fallback when no rule row exists.
  name               text NOT NULL
                       CONSTRAINT hyfit_v2_contest_rules_name_check
                       CHECK (btrim(name) <> ''),

  -- As the organiser writes it: '7 AM–12 PM'. A label, not a range — nothing
  -- computes with it, the check-in window is its own configuration.
  time_slot          text NOT NULL DEFAULT '',

  -- Which DAY this contest runs, when the event spans more than one. NULL =
  -- the event's own event_date, which is all a single-day event needs. This is
  -- also the date the athlete's age is taken on, so it is the reason a band
  -- resolves the same way on the tablet and in the console.
  contest_date       date,

  -- Whether the tablet prints the athlete's own age beside the band label.
  -- False for Bloodline Doubles, where the pair is an adult and a child and
  -- 'Age 41 · Kids 8–15 years' reads as a data error.
  shows_athlete_age  boolean NOT NULL DEFAULT true,

  -- Shown instead of a band label when the athlete's age falls outside every
  -- band: 'Outside 8–15 years'. Empty means the contest has no age gate worth
  -- naming, and an unmatched athlete is simply shown no criteria.
  out_of_band_label  text NOT NULL DEFAULT '',

  -- List order in the console. Ties break on contest_id.
  sort_order         integer NOT NULL DEFAULT 0,

  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),

  -- One rule set per contest per event. Without it, which criteria a judge is
  -- shown at station 1 depends on row order — the same failure 088's coverage
  -- index prevents for certificates.
  CONSTRAINT hyfit_v2_contest_rules_event_contest UNIQUE (event_id, contest_id),

  -- The target of the band table's composite FK. Redundant against the PK on
  -- its own, and the only way to make a band's event provably its rule's event
  -- rather than merely usually so.
  CONSTRAINT hyfit_v2_contest_rules_id_event UNIQUE (id, event_id)
);

COMMENT ON TABLE hyfit_v2.contest_rules IS
  'Per-event, per-contest completion criteria for the judge tablets (migration 100): identity, slot and day here, the station criteria in hyfit_v2.contest_rule_bands. Replaces the eight const arrays that used to be compiled into the APK.';
COMMENT ON COLUMN hyfit_v2.contest_rules.contest_date IS
  'Which day this contest runs, and therefore the date an athlete''s age is taken on when resolving their band. NULL = the event''s own event_date.';
COMMENT ON COLUMN hyfit_v2.contest_rules.shows_athlete_age IS
  'Whether the tablet prints the athlete''s own age beside the band label. False for mixed-age team contests such as Bloodline Doubles.';
COMMENT ON COLUMN hyfit_v2.contest_rules.out_of_band_label IS
  'Shown when the athlete''s age matches no band. Empty = the contest has no age gate worth naming.';

-- -------------------------------------------------------- contest_rule_bands
CREATE TABLE IF NOT EXISTS hyfit_v2.contest_rule_bands (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  rule_id     uuid NOT NULL,
  -- Carried so the composite FK can prove the band belongs to the same event
  -- as its rule; held true by that FK, never set independently.
  event_id    uuid NOT NULL,

  -- What the tablet prints: '10–11 years', '16–84 years', 'Kids 8–15 years'.
  label       text NOT NULL DEFAULT '',

  -- Inclusive, evaluated against the athlete's age on the contest date. BOTH
  -- NULL means the band covers everybody, which is what a contest with a
  -- single set of criteria looks like — the common case, and the reason these
  -- are nullable rather than 0 and 120.
  min_age     smallint
                CONSTRAINT hyfit_v2_contest_bands_min_check
                CHECK (min_age BETWEEN 0 AND 120),
  max_age     smallint
                CONSTRAINT hyfit_v2_contest_bands_max_check
                CHECK (max_age BETWEEN 0 AND 120),

  -- The six stations. See the header for the element shape. Constrained to an
  -- array here; the per-element shape is validated in the service, where a bad
  -- import can be reported field by field instead of as one CHECK violation.
  stations    jsonb NOT NULL DEFAULT '[]'::jsonb
                CONSTRAINT hyfit_v2_contest_bands_stations_array
                CHECK (jsonb_typeof(stations) = 'array'),

  -- The run between stations, as a NUMBER for the same reason `reps` is one.
  -- NULL means this band's runs carry no distance, and the tablet titles them
  -- 'Run 1' rather than inventing one.
  run_distance       integer
                       CONSTRAINT hyfit_v2_contest_bands_run_distance_check
                       CHECK (run_distance IS NULL
                              OR run_distance BETWEEN 0 AND 100000),
  -- 'm', 'km', 'yd'. Ignored when run_distance is NULL.
  run_distance_unit  text NOT NULL DEFAULT 'm',

  sort_order  integer NOT NULL DEFAULT 0,

  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT hyfit_v2_contest_bands_age_order CHECK (
    min_age IS NULL OR max_age IS NULL OR min_age <= max_age),

  CONSTRAINT hyfit_v2_contest_bands_rule_fkey
    FOREIGN KEY (rule_id, event_id)
    REFERENCES hyfit_v2.contest_rules (id, event_id)
    ON DELETE CASCADE
);

-- ------------------------------------- bringing an existing table up to shape
-- The first version of this file had no run leg: the distance between stations
-- was still `'200 m Run $number'` in the tablet's source. CREATE TABLE IF NOT
-- EXISTS does nothing to a table that already exists, so where 100 has already
-- been applied the two columns are added here instead. Where it has not, these
-- are no-ops against the CREATE above.
ALTER TABLE hyfit_v2.contest_rule_bands
  ADD COLUMN IF NOT EXISTS run_distance integer;
ALTER TABLE hyfit_v2.contest_rule_bands
  ADD COLUMN IF NOT EXISTS run_distance_unit text NOT NULL DEFAULT 'm';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'hyfit_v2.contest_rule_bands'::regclass
       AND conname = 'hyfit_v2_contest_bands_run_distance_check'
  ) THEN
    ALTER TABLE hyfit_v2.contest_rule_bands
      ADD CONSTRAINT hyfit_v2_contest_bands_run_distance_check
      CHECK (run_distance IS NULL OR run_distance BETWEEN 0 AND 100000);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS hyfit_v2_contest_bands_rule
  ON hyfit_v2.contest_rule_bands (rule_id, sort_order);

COMMENT ON TABLE hyfit_v2.contest_rule_bands IS
  'The completion criteria themselves (migration 100), under the age range they apply to. One band with NULL ages = one set of criteria for the whole contest; NextGen carries four.';
COMMENT ON COLUMN hyfit_v2.contest_rule_bands.stations IS
  'Array of {station, name, reps, repUnit, detail[]}. The rep count is a NUMBER — that is the point of this table — and detail holds the loads and distances around it.';
COMMENT ON COLUMN hyfit_v2.contest_rule_bands.run_distance IS
  'The leg between stations, as a number — the tablet titles a run "200 m Run 3" from this. One per band: the six legs of a course are the same lap. NULL prints "Run 3" rather than inventing a distance.';
COMMENT ON COLUMN hyfit_v2.contest_rule_bands.min_age IS
  'Inclusive lower bound on the athlete''s age at the contest date. NULL with max_age NULL = covers everybody. Overlapping bands within one contest are refused by the service, not by a constraint: the exclusion constraint that would state it needs btree_gist, and this rule is only ever written through one code path.';

-- Keeps updated_at honest without every caller remembering to set it. Shared;
-- created here as a guarded CREATE OR REPLACE in case 088 has not been applied.
CREATE OR REPLACE FUNCTION hyfit_v2.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS hyfit_v2_contest_rules_touch ON hyfit_v2.contest_rules;
CREATE TRIGGER hyfit_v2_contest_rules_touch
  BEFORE UPDATE ON hyfit_v2.contest_rules
  FOR EACH ROW EXECUTE FUNCTION hyfit_v2.touch_updated_at();

DROP TRIGGER IF EXISTS hyfit_v2_contest_bands_touch ON hyfit_v2.contest_rule_bands;
CREATE TRIGGER hyfit_v2_contest_bands_touch
  BEFORE UPDATE ON hyfit_v2.contest_rule_bands
  FOR EACH ROW EXECUTE FUNCTION hyfit_v2.touch_updated_at();

COMMIT;
