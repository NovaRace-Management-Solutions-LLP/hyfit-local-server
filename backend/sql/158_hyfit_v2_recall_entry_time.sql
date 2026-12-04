-- ============================================================================
-- 158: how long an athlete took to enter their recall colours at the kiosk.
--
-- cognitive_recalls.entry_ms
--   Milliseconds from "Yes, enter my colours" to "Submit my colours", measured
--   on the kiosk. Written to RaceResult as `cognitiverecallentrytime` (decimal
--   seconds), and kept here so "Resend" on the admin Recall screen sends it
--   too. Null for entries made before this migration.
--
-- Same file in Novarace (prod) and hyfit-local-server. Safe to re-run.
-- Needs 154.
-- ============================================================================

ALTER TABLE hyfit_v2.cognitive_recalls
  ADD COLUMN IF NOT EXISTS entry_ms integer;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'hyfit_v2_cognitive_recalls_entry_ms_check'
  ) THEN
    ALTER TABLE hyfit_v2.cognitive_recalls
      ADD CONSTRAINT hyfit_v2_cognitive_recalls_entry_ms_check
      CHECK (entry_ms IS NULL OR (entry_ms >= 0 AND entry_ms <= 3600000));
  END IF;
END $$;
