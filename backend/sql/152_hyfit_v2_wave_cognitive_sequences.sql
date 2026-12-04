-- ============================================================================
-- 152: one cognitive colour sequence per wave, fixed once generated.
--
-- Before this, every race got its own random sequence (on the server at claim
-- time for the judge APK, on the tablet for the web judge page). Now an admin
-- presses "Generate cognitive colours" on the event's Waves screen and every
-- wave in the start list that has no sequence yet gets one. Every athlete in a
-- wave is shown the same ten colours; different waves get different ones.
--
-- A WAVE'S COLOURS NEVER CHANGE. Athletes in a wave may already have raced
-- against them, so the table refuses any change to a sequence and any delete
-- (the trigger below), not just the screen. A new wave time in the start list
-- gets its own row the next time the button is pressed; existing rows are left
-- alone (INSERT ... ON CONFLICT DO NOTHING).
--
-- wave_key is the wave as the backend normalises it (hjudge-wave-key.util.ts):
-- '09:00' for "9:00 AM", "09:00", " 9.00 " alike, prefixed with the contest
-- date when the start list carries one ('2026-12-05|09:00'), so the same time
-- on two days is two waves.
--
-- The uuid id, updated_at and deleted_at columns are what hyfit-db-sync needs
-- to pick the table up. A sync that copies an identical row only touches
-- updated_at, which the trigger allows.
--
-- Same file, same name, in Novarace (prod) and hyfit-local-server (venue).
-- Safe to re-run. Needs hyfit_v2_schema.sql (hyfit_v2.events, hyfit_v2.users).
-- ============================================================================

CREATE TABLE IF NOT EXISTS hyfit_v2.wave_cognitive_sequences (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES hyfit_v2.events (id) ON DELETE CASCADE,
  wave_key    text NOT NULL
                CONSTRAINT wave_cognitive_sequences_wave_key_check
                CHECK (btrim(wave_key) <> ''),
  -- The wave as the start list spelled it, for display.
  wave_label  text NOT NULL,
  contest_date text,
  sequence    text[] NOT NULL
                CONSTRAINT wave_cognitive_sequences_sequence_check
                CHECK (
                  array_length(sequence, 1) = 10
                  AND sequence <@ ARRAY['R','G','B','Y']::text[]
                  AND ARRAY['R','G','B','Y']::text[] <@ sequence
                ),
  -- How many athletes were in the wave when its colours were generated.
  participant_count integer NOT NULL DEFAULT 0,
  created_by  uuid REFERENCES hyfit_v2.users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  CONSTRAINT wave_cognitive_sequences_one_per_wave UNIQUE (event_id, wave_key)
);

-- A table created from the earlier draft of this migration (posted for review
-- before this file) lacks these. CREATE TABLE IF NOT EXISTS skips an existing
-- table, so bring it up to this shape explicitly. No-ops on a fresh table.
ALTER TABLE hyfit_v2.wave_cognitive_sequences
  ADD COLUMN IF NOT EXISTS contest_date text,
  ADD COLUMN IF NOT EXISTS participant_count integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'hyfit_v2.wave_cognitive_sequences'::regclass
       AND contype = 'f'
       AND conkey = ARRAY[(SELECT attnum FROM pg_attribute
                            WHERE attrelid = 'hyfit_v2.wave_cognitive_sequences'::regclass
                              AND attname = 'created_by')]
  ) THEN
    ALTER TABLE hyfit_v2.wave_cognitive_sequences
      ADD CONSTRAINT wave_cognitive_sequences_created_by_fkey
      FOREIGN KEY (created_by) REFERENCES hyfit_v2.users (id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS wave_cognitive_sequences_event_idx
  ON hyfit_v2.wave_cognitive_sequences (event_id);

-- Once written, a wave's colours cannot be changed or removed.
--
-- The one delete allowed is the cascade from deleting the event itself: that
-- arrives from inside the foreign key's own trigger (pg_trigger_depth() > 1),
-- or after the event row is already gone.
CREATE OR REPLACE FUNCTION hyfit_v2.wave_cognitive_sequences_lock()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1
       OR NOT EXISTS (SELECT 1 FROM hyfit_v2.events WHERE id = OLD.event_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'cognitive colours for wave % are locked and cannot be deleted', OLD.wave_label
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.sequence   IS DISTINCT FROM OLD.sequence
     OR NEW.event_id   IS DISTINCT FROM OLD.event_id
     OR NEW.wave_key   IS DISTINCT FROM OLD.wave_key
     OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
    RAISE EXCEPTION 'cognitive colours for wave % are locked and cannot be changed', OLD.wave_label
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS wave_cognitive_sequences_lock
  ON hyfit_v2.wave_cognitive_sequences;
CREATE TRIGGER wave_cognitive_sequences_lock
  BEFORE UPDATE OR DELETE ON hyfit_v2.wave_cognitive_sequences
  FOR EACH ROW EXECUTE FUNCTION hyfit_v2.wave_cognitive_sequences_lock();
