-- OKR 2: Inquiry completion workflow (additive, backward compatible).
--
-- Adds a first-class "Completed" lifecycle to the existing CRM without breaking
-- the team's existing statuses (New, Contacted, In conversation, Partner/Donor,
-- Closed) or any historical data. Existing rows are untouched; legacy statuses
-- keep working.
--
-- When staff mark an inquiry Completed they must supply a resolution note; the
-- completion time and the acting staff member are recorded. Completion metrics
-- (rate, average time to completion, weekly/monthly counts) are derived from
-- these columns together with the preserved status history.
--
-- Safe to run again: all statements are idempotent. Run as srca_owner inside
-- one transaction on the existing database.
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS completed_at         TIMESTAMPTZ;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS completed_by_user_id INT REFERENCES staff_users (user_id) ON DELETE SET NULL;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS completion_note      TEXT;

-- Add 'Completed' to the allowed statuser values without touching data.
ALTER TABLE contacts DROP CONSTRAINT IF EXISTS contacts_status_check;
ALTER TABLE contacts ADD CONSTRAINT contacts_status_check
  CHECK (status IN ('New', 'Contacted', 'In conversation', 'Partner/Donor', 'Closed', 'Completed'));

CREATE INDEX IF NOT EXISTS contacts_completed_at ON contacts (completed_at)
  WHERE completed_at IS NOT NULL;
