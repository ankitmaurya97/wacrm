-- ============================================================
-- Migration 079: Flow wait/ai_qa/move_deal_stage & Meta CSW tracking
--
-- 1. Widens `flow_nodes.node_type` CHECK constraint to add
--    `wait`, `move_deal_stage`, and `ai_qa`.
-- 2. Adds `flow_runs.resume_at` so `wait` nodes can park and be
--    resumed by `/api/flows/cron` (or interrupted early on reply).
-- 3. Adds `conversations.last_inbound_at` and
--    `conversations.free_entry_point_expires_at` to track Meta's
--    24-hour Customer Service Window and 72-hour CTWA Ad window.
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
      'move_deal_stage',
      'send_location',
      'send_template',
      'wait',
      'ai_qa',
      'handoff',
      'end'
    )
  );

ALTER TABLE flow_runs
  ADD COLUMN IF NOT EXISTS resume_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_flow_runs_due_wait
  ON flow_runs(resume_at ASC)
  WHERE status = 'active' AND resume_at IS NOT NULL;

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS last_inbound_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS free_entry_point_expires_at TIMESTAMPTZ;
