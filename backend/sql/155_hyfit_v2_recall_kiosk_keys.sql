-- ============================================================================
-- 155: kiosk keys — the HYFIT Recall app is set up by scanning a code, with no
-- staff sign-in.
--
-- The admin Recall screen shows a setup QR carrying the server address, the
-- event and this event's kiosk key. A tablet scans it once and from then on
-- sends the key with every recall request (`x-hyfit-kiosk-key`). The key opens
-- exactly two things: looking an athlete up and submitting their recall, for
-- THIS event. Nothing else on the server accepts it.
--
-- ONE ACTIVE KEY PER EVENT. "Replace key" on the Recall screen revokes it and
-- issues a new one; every tablet set up with the old code stops working until
-- it scans the new one. A revoked key is kept (revoked_at) for the record.
--
-- Stored as written, not hashed, on purpose: the admin screen has to be able
-- to show the same setup QR again to set up another tablet mid-event, and the
-- key's whole power is entering recall colours for one event. Replacing it is
-- the remedy for a leaked code.
--
-- Same file in Novarace (prod) and hyfit-local-server. Safe to re-run.
-- Needs 154.
-- ============================================================================

CREATE TABLE IF NOT EXISTS hyfit_v2.recall_kiosk_keys (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES hyfit_v2.events (id) ON DELETE CASCADE,
  kiosk_key   text NOT NULL
                CONSTRAINT recall_kiosk_keys_kiosk_key_key UNIQUE
                CONSTRAINT recall_kiosk_keys_kiosk_key_check CHECK (length(kiosk_key) >= 24),
  created_by  uuid REFERENCES hyfit_v2.users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz,
  revoked_by  uuid REFERENCES hyfit_v2.users (id) ON DELETE SET NULL,
  last_used_at timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS recall_kiosk_keys_one_active_per_event
  ON hyfit_v2.recall_kiosk_keys (event_id)
  WHERE revoked_at IS NULL AND deleted_at IS NULL;
