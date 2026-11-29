-- Workflows (automations) on PostgreSQL: the Firestore collections Automation, AutomationVersion, AutomationRun,
-- AutomationLock, AutomationSecret, AutomationState and the bell entries staffNotify.js writes (Notification).
-- The engine is src/workflows/ (pure decision logic vendored from functions/src/automation/engine.js, so triggers,
-- conditions and waits behave exactly like the Firebase version); events come from the outbox (002_outbox.sql), the
-- worker runs due steps (src/workflows/scheduler.js). Status and parity: docs/vps/ROADMAP_STATUS.md phase 5.

-- Workflow definitions. `doc` is the Firestore Automation document as the builder writes it (triggers, steps,
-- settings, draft, notes, conditions, ...), minus the fields kept in columns below. The engine runs the LIVE fields
-- (triggers / steps / settings); `doc.draft` holds unpublished edits of a published workflow, like Firestore.
CREATE TABLE automations (
  id               text PRIMARY KEY,
  sub_account_id   text NOT NULL,
  name             text NOT NULL DEFAULT '',
  status           text NOT NULL DEFAULT 'draft',        -- draft | active (= Published) | inactive
  folder_id        text,
  owner_uid        text,                                 -- whose mailbox / permissions the workflow uses (server-kept)
  trigger_types    text[] NOT NULL DEFAULT '{}',         -- denormalised from the live triggers (birthday sweep, matching)
  doc              jsonb NOT NULL DEFAULT '{}',
  -- counters (Automation.enrolled_total, ...), kept by the engine in the same transaction as the run change
  enrolled_total   integer NOT NULL DEFAULT 0,
  enrolled_active  integer NOT NULL DEFAULT 0,
  run_count        integer NOT NULL DEFAULT 0,
  completed_count  integer NOT NULL DEFAULT 0,
  failed_count     integer NOT NULL DEFAULT 0,
  stopped_count    integer NOT NULL DEFAULT 0,
  goal_count       integer NOT NULL DEFAULT 0,
  last_run_at      timestamptz,
  last_run_status  text,
  published_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       text,
  updated_by       text,
  deleted_at       timestamptz,
  version          integer NOT NULL DEFAULT 1
);
CREATE INDEX automations_account ON automations (sub_account_id, updated_at DESC, id) WHERE deleted_at IS NULL;
CREATE INDEX automations_live ON automations (sub_account_id) WHERE status = 'active' AND deleted_at IS NULL;
CREATE INDEX automations_live_types ON automations USING gin (trigger_types) WHERE status = 'active' AND deleted_at IS NULL;

-- Version history (AutomationVersion): a snapshot on every publish and on "Save version". Never holds webhook secrets.
CREATE TABLE automation_versions (
  id               text PRIMARY KEY,
  sub_account_id   text NOT NULL,
  automation_id    text NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  label            text NOT NULL DEFAULT '',
  name             text NOT NULL DEFAULT '',
  triggers         jsonb NOT NULL DEFAULT '[]',
  steps            jsonb NOT NULL DEFAULT '[]',
  settings         jsonb NOT NULL DEFAULT '{}',
  notes            jsonb NOT NULL DEFAULT '[]',
  created_by       text,                                 -- email, as the builder shows it
  created_by_uid   text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX automation_versions_of ON automation_versions (automation_id, created_at DESC);

-- Inbound-webhook secrets (AutomationSecret): server only, never in `doc`.
CREATE TABLE automation_secrets (
  automation_id    text PRIMARY KEY REFERENCES automations (id) ON DELETE CASCADE,
  sub_account_id   text NOT NULL,
  secret           text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  rotated_at       timestamptz
);

-- Enrollments (AutomationRun), same field names as the Firestore documents (the API returns them as documents).
--   status: running | waiting | success | partial | failed | skipped | stopped
--   waiting + resume_at: a Wait, a retry, the time window, a queued start; the scheduler claims due runs with
--   FOR UPDATE SKIP LOCKED and a lease (lease_owner / lease_until), so two workers never run one enrollment.
CREATE TABLE automation_runs (
  id                       text PRIMARY KEY,             -- deterministic per (event, workflow): a redelivered event never enrolls twice
  sub_account_id           text NOT NULL,
  automation_id            text NOT NULL,
  automation_name          text NOT NULL DEFAULT '',
  trigger_type             text,
  trigger_id               text,
  trigger_payload          jsonb NOT NULL DEFAULT '{}',
  record_id                text,
  record_collection        text,
  contact_id               text,
  contact_name             text NOT NULL DEFAULT '',
  -- enrollment lock (AutomationLock): one active run per workflow + contact (+ appointment / opportunity for those
  -- triggers), see automation_runs_lock below. '' when the run is not record-scoped.
  lock_record              text NOT NULL DEFAULT '',
  status                   text NOT NULL,
  skip_reason              text,
  steps                    jsonb NOT NULL DEFAULT '[]',  -- the run log (last 200 entries), as the Enrollment history shows it
  step_seq                 integer NOT NULL DEFAULT 0,   -- action executions so far (idempotency keys of sends)
  current_node_id          text,
  wait_node_id             text,
  resume_at                timestamptz,
  queued                   boolean NOT NULL DEFAULT false,
  wait_for_reply           boolean NOT NULL DEFAULT false,
  wait_for_link            text,
  wait_event               jsonb,
  watch_events             text[] NOT NULL DEFAULT '{}',
  goal_watch               boolean NOT NULL DEFAULT false,
  goal_wake                jsonb,
  wait_anchor              jsonb,
  wait_anchor_appointment_id text,
  last_wait_result         text,
  jump_count               integer NOT NULL DEFAULT 0,
  hops                     integer NOT NULL DEFAULT 0,
  retry                    jsonb,
  retry_mode               text,
  opportunity_id           text,
  ai_output                text NOT NULL DEFAULT '',
  goal_reached_at          timestamptz,
  goal_node_id             text,
  source                   text,
  is_test                  boolean NOT NULL DEFAULT false,
  lease_owner              text,
  lease_until              timestamptz,
  claimed_at               timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  finished_at              timestamptz,
  expires_at               timestamptz                   -- finished runs are deleted 180 days later (housekeeping), like the Firestore TTL
);
CREATE UNIQUE INDEX automation_runs_lock ON automation_runs (automation_id, contact_id, lock_record)
  WHERE status IN ('running', 'waiting') AND NOT is_test AND contact_id IS NOT NULL;
CREATE INDEX automation_runs_due ON automation_runs (resume_at, id) WHERE status = 'waiting';
CREATE INDEX automation_runs_stale ON automation_runs (lease_until) WHERE status = 'running';
CREATE INDEX automation_runs_contact_waiting ON automation_runs (sub_account_id, contact_id) WHERE status = 'waiting';
CREATE INDEX automation_runs_contact ON automation_runs (automation_id, contact_id);
CREATE INDEX automation_runs_account ON automation_runs (sub_account_id, created_at DESC, id DESC);
CREATE INDEX automation_runs_workflow ON automation_runs (automation_id, created_at DESC, id DESC);
CREATE INDEX automation_runs_anchor ON automation_runs (wait_anchor_appointment_id) WHERE wait_anchor_appointment_id IS NOT NULL AND status = 'waiting';
CREATE INDEX automation_runs_expires ON automation_runs (expires_at) WHERE expires_at IS NOT NULL;

-- External sends of a step (SMS, email, WhatsApp, webhook, notification): one row per step execution, written BEFORE
-- the provider is called and closed after. key = <run id>:<node id>:<step_seq>. A worker that died between the two
-- leaves 'sending': the run is not sent again blindly (see scheduler.js recoverRun).
CREATE TABLE automation_step_sends (
  key              text PRIMARY KEY,
  run_id           text NOT NULL REFERENCES automation_runs (id) ON DELETE CASCADE,
  node_id          text NOT NULL,
  action_type      text,
  status           text NOT NULL DEFAULT 'sending',      -- sending | sent | failed
  result           jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX automation_step_sends_run ON automation_step_sends (run_id);

-- Per-step state (AutomationState): drip batches, round-robin cursors.
CREATE TABLE automation_state (
  automation_id    text NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  step_id          text NOT NULL,
  kind             text NOT NULL,
  data             jsonb NOT NULL DEFAULT '{}',
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (automation_id, step_id)
);

-- The top-bar bell (Notification): staff notifications (staffNotify.js) and workflow "internal notification" steps.
-- id is deterministic per (kind, record, person), so a redelivered event never doubles an entry.
CREATE TABLE staff_notifications (
  id               text PRIMARY KEY,
  user_id          text NOT NULL,
  sub_account_id   text,
  sub_account_name text NOT NULL DEFAULT '',
  agency_id        text,
  type             text NOT NULL,
  title            text NOT NULL DEFAULT '',
  body             text NOT NULL DEFAULT '',
  link             text,
  record_id        text,
  contact_id       text,
  automation_id    text,
  read             boolean NOT NULL DEFAULT false,
  email_status     text,                                 -- pending (the email module sends it) | null (no email)
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_notifications_user ON staff_notifications (user_id, created_at DESC);
CREATE INDEX staff_notifications_email ON staff_notifications (created_at) WHERE email_status = 'pending';

-- Generic workflow events from modules that have no table of their own yet (or report events, like emit.js):
--   SELECT crm_workflow_event('<sub>', 'membership_access_granted', '<contact id>', '{"offer_id":"..."}', NULL, 'grant_<id>');
-- The outbox row (topic workflow.event) is delivered to the workflow engine like any record change. p_key makes a
-- retried call one event (the enrollment id is derived from it).
CREATE OR REPLACE FUNCTION crm_workflow_event(p_sub text, p_type text, p_contact text, p_payload jsonb DEFAULT '{}',
                                              p_record jsonb DEFAULT NULL, p_key text DEFAULT NULL, p_contact_email text DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
  out_id bigint;
BEGIN
  INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, after, actor)
  VALUES (p_sub, 'workflow.event', 'workflow_event', coalesce(p_key, gen_random_uuid()::text),
          jsonb_build_object('type', p_type, 'contact_id', p_contact, 'contact_email', p_contact_email,
                             'payload', coalesce(p_payload, '{}'::jsonb), 'record', p_record, 'key', p_key),
          crm_actor())
  RETURNING id INTO out_id;
  RETURN out_id;
END $$;
