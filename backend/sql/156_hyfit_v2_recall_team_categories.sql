-- ============================================================================
-- 156: team categories for the finish-line recall.
--
-- On the admin Recall screen every category of the event is Individual or Team
-- (pair). In a team category one partner's kiosk entry is the TEAM's: it is
-- scored once and written to RaceResult for both bibs, the way the judge app
-- writes one recall to both halves of a doubles race. The partner cannot then
-- enter a second time.
--
-- events.cognitive_recall_categories
--   Only Event Control's overrides, keyed by the normalised category name
--   (lower case, single spaces): { "male doubles": "team",
--   "open singles": "individual" }. A category not listed takes the automatic
--   rule — a doubles contest is a team — so an event needs no setup for the
--   usual case.
--
-- cognitive_recalls.pair_group / partner_bib
--   A team entry is one row per partner (so "one entry per athlete" and the
--   per-bib RaceResult write keep working unchanged), sharing pair_group.
--   entered_by_bib is the partner who actually tapped the colours. Clearing
--   either row clears both.
--
-- Same file in Novarace (prod) and hyfit-local-server. Safe to re-run.
-- Needs 154.
-- ============================================================================

ALTER TABLE hyfit_v2.events
  ADD COLUMN IF NOT EXISTS cognitive_recall_categories jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'hyfit_v2_events_cognitive_recall_categories_check'
  ) THEN
    ALTER TABLE hyfit_v2.events
      ADD CONSTRAINT hyfit_v2_events_cognitive_recall_categories_check
      CHECK (jsonb_typeof(cognitive_recall_categories) = 'object');
  END IF;
END $$;

ALTER TABLE hyfit_v2.cognitive_recalls
  ADD COLUMN IF NOT EXISTS pair_group     uuid,
  ADD COLUMN IF NOT EXISTS partner_bib    text,
  ADD COLUMN IF NOT EXISTS entered_by_bib text;

CREATE INDEX IF NOT EXISTS cognitive_recalls_pair_group
  ON hyfit_v2.cognitive_recalls (pair_group)
  WHERE pair_group IS NOT NULL;
