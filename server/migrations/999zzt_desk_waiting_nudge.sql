-- Support desk, waiting on customer (src/support/desk/waiting.js): when this wait got its "pending closure" reminder.
-- A reminder older than waiting_since belongs to an earlier wait.
ALTER TABLE support_cases ADD COLUMN IF NOT EXISTS waiting_nudged_at timestamptz;
CREATE INDEX IF NOT EXISTS support_cases_waiting ON support_cases (waiting_since) WHERE status = 'waiting_on_customer';
