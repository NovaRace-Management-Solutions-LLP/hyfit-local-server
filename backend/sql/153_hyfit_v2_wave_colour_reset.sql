-- ============================================================================
-- 153: reset one wave's cognitive colours (the Waves screen's Reset button).
--
-- 152 locked a wave's colours for good. An admin now needs to replace ONE
-- wave's colours on purpose (a sequence leaked, or was shown to the wrong
-- group). The lock stays for everything else: the only way past it is the
-- reset route, which sets `hyfit.wave_reset = 'on'` for its own transaction
-- (set_config(..., true)) before the UPDATE. A plain UPDATE, a stray script or
-- hyfit-db-sync still cannot change colours, and nothing can change a row's
-- event, wave key or delete it.
--
-- Races already run keep their scores: each submitted race stores the sequence
-- it was run with.
--
-- Adds a reset counter and who/when for the screen, and replaces 152's trigger
-- function. Safe to re-run. Needs 152. Same file in Novarace and
-- hyfit-local-server.
-- ============================================================================

ALTER TABLE hyfit_v2.wave_cognitive_sequences
  ADD COLUMN IF NOT EXISTS reset_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_reset_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_reset_by uuid
    REFERENCES hyfit_v2.users (id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION hyfit_v2.wave_cognitive_sequences_lock()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- The cascade from deleting the event itself is the one delete allowed.
    IF pg_trigger_depth() > 1
       OR NOT EXISTS (SELECT 1 FROM hyfit_v2.events WHERE id = OLD.event_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'cognitive colours for wave % are locked and cannot be deleted', OLD.wave_label
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.event_id   IS DISTINCT FROM OLD.event_id
     OR NEW.wave_key   IS DISTINCT FROM OLD.wave_key
     OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
    RAISE EXCEPTION 'cognitive colours for wave % are locked and cannot be changed', OLD.wave_label
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.sequence IS DISTINCT FROM OLD.sequence
     AND COALESCE(current_setting('hyfit.wave_reset', true), '') <> 'on' THEN
    RAISE EXCEPTION 'cognitive colours for wave % are locked and cannot be changed', OLD.wave_label
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END $$;
