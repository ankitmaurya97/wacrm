-- ============================================================
-- Migration 078: Phase 2 Real Estate Flow Nodes & Round-Robin
--
-- 1. Widens `flow_nodes.node_type` CHECK constraint to allow
--    `update_contact_field`, `create_deal`, `send_location`, and
--    `send_template`.
-- 2. Adds `profiles.last_assigned_at` so both Automations and
--    Flows can perform fair round-robin lead assignment across
--    eligible agents (owner / admin / agent), excluding viewers.
-- ============================================================

ALTER TABLE flow_nodes
  DROP CONSTRAINT IF EXISTS flow_nodes_node_type_check;

ALTER TABLE flow_nodes
  ADD CONSTRAINT flow_nodes_node_type_check
  CHECK (
    node_type IN (
      'start',
      'send_message',
      'send_buttons',
      'send_list',
      'send_media',
      'collect_input',
      'condition',
      'set_tag',
      'update_contact_field',
      'create_deal',
      'send_location',
      'send_template',
      'handoff',
      'end'
    )
  );

ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS last_assigned_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_profiles_account_round_robin
  ON profiles(account_id, last_assigned_at ASC NULLS FIRST, user_id ASC)
  WHERE account_role IN ('owner', 'admin', 'agent');
