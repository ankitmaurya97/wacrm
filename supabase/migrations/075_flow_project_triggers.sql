-- ============================================================
-- Migration 075: Multi-project Flow triggers & Broadcast follow-up
--
-- Extends `flows.trigger_type` with `template_reply` (customer
-- replies to a specific outbound template or quick-reply payload)
-- and `ad_referral` (customer arrives from a Click-to-WhatsApp Ad).
-- Adds `flows.supersede_active_run` so explicit project entries can
-- cleanly replace an older stalled run, and `broadcasts.follow_up_flow_id`
-- so a broadcast campaign can auto-launch a Flow on reply.
-- ============================================================

ALTER TABLE flows
  DROP CONSTRAINT IF EXISTS flows_trigger_type_check;

ALTER TABLE flows
  ADD CONSTRAINT flows_trigger_type_check
  CHECK (
    trigger_type IN (
      'keyword',
      'first_inbound_message',
      'manual',
      'template_reply',
      'ad_referral'
    )
  );

ALTER TABLE flows
  ADD COLUMN IF NOT EXISTS supersede_active_run BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE broadcasts
  ADD COLUMN IF NOT EXISTS follow_up_flow_id UUID REFERENCES flows(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_broadcasts_follow_up_flow
  ON broadcasts(account_id, follow_up_flow_id)
  WHERE follow_up_flow_id IS NOT NULL;
