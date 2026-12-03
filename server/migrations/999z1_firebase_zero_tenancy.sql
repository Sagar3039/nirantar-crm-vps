-- Firebase zero, tenancy / users / admin (branch firebase-zero-tenancy, docs/vps/AUTH_ADMIN.md).
--
-- push_devices        PushDevice/{id}: browsers registered for web push (pushDevice on the VPS, src/admin/push.js).
--                     id = sha256(token)[0:40]; one row per browser; at most 10 per person (oldest dropped).
-- saas_plans          SaasPlan/{id}: an agency's resold plans (saas callable, src/admin/saas.js).
-- saas_subscriptions  SaasSubscription/{id}: a client sub-account on one of those plans.
-- saas_signups        SaasSignup/{id}: one per "add client" request (idempotency, reserves the sub-account id).
CREATE TABLE IF NOT EXISTS push_devices (
  id          text PRIMARY KEY,
  user_id     text NOT NULL,
  token       text NOT NULL,
  label       text NOT NULL DEFAULT 'Browser',
  platform    text NOT NULL DEFAULT 'other',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_devices_user ON push_devices (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS saas_plans (
  id          text PRIMARY KEY,
  agency_id   text NOT NULL,
  doc         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saas_plans_agency ON saas_plans (agency_id);

CREATE TABLE IF NOT EXISTS saas_subscriptions (
  id              text PRIMARY KEY,
  agency_id       text NOT NULL,
  sub_account_id  text NOT NULL,
  saas_plan_id    text,
  status          text NOT NULL DEFAULT 'active',
  doc             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saas_subscriptions_agency ON saas_subscriptions (agency_id);
CREATE INDEX IF NOT EXISTS saas_subscriptions_sub ON saas_subscriptions (sub_account_id);

CREATE TABLE IF NOT EXISTS saas_signups (
  id          text PRIMARY KEY,
  agency_id   text NOT NULL,
  doc         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- auth_sessions: per-person session cut-off (no Firebase admin credential on the VPS). ID tokens whose auth_time is
-- before valid_after are refused (src/auth/sessions.js): sign out everywhere, suspension, deleted login.
CREATE TABLE IF NOT EXISTS auth_sessions (
  uid          text PRIMARY KEY,
  valid_after  timestamptz NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
