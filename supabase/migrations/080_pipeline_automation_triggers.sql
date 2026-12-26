-- ============================================================
-- Migration 080: Pipeline deal_stage_changed trigger
--
-- Extends `flows.trigger_type` CHECK constraint to allow
-- `deal_stage_changed` so dragging a deal across stages (e.g.,
-- Site Visit Scheduled -> Site Visit Completed) can automatically
-- launch a follow-up Flow or Automation.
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
      'ad_referral',
      'deal_stage_changed'
    )
  );
