-- Support desk, SLA breach reason codes (src/support/desk/service.js setBreachReason): why a milestone was missed, picked
-- by an agent from Support Desk > Settings breach_reasons; Reports count them.
ALTER TABLE support_sla_milestones ADD COLUMN IF NOT EXISTS breach_reason    text;
ALTER TABLE support_sla_milestones ADD COLUMN IF NOT EXISTS breach_note      text;
ALTER TABLE support_sla_milestones ADD COLUMN IF NOT EXISTS breach_reason_by text;
ALTER TABLE support_sla_milestones ADD COLUMN IF NOT EXISTS breach_reason_at timestamptz;
