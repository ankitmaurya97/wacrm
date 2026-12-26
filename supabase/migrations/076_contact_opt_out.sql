-- ============================================================
-- Migration 076: Contact marketing opt-out tracking
--
-- Supports Meta WhatsApp Business Platform opt-out compliance:
-- tapping a "Stop Updates" / "Not Interested" button can set
-- `marketing_opted_out = true` via Automation/Flow, automatically
-- excluding the contact from future Marketing broadcasts and drips.
-- ============================================================

ALTER TABLE contacts
  ADD COLUMN IF NOT EXISTS marketing_opted_out BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS marketing_opted_out_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_contacts_account_marketing_opted_out
  ON contacts(account_id)
  WHERE marketing_opted_out = TRUE;
