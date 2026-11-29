-- Tenancy and identity in PostgreSQL (DESIGN.md phase 10, DECISIONS.md #8): the API reads profiles, agencies,
-- sub-accounts, billing locks and platform settings from here, never from Firestore. Loaded from the read-only
-- Firestore export (Users, Agency, SubAccount, TenantLock, SystemSettings); the Firebase uid stays the user id so
-- every reference in the export stays valid.
--
-- Columns hold what the permission checks, the switcher and the profile screens read; every other Firestore field
-- of a document is kept in `data` (jsonb) so nothing is lost and the API can hand the browser the document as it was.
-- A NULL column means the field was absent in Firestore (so a document round-trips unchanged).
-- The `id` / `agency_id` / `sub_account_id` references carry NO foreign keys on purpose: Firestore had no referential
-- integrity, the export holds dangling ids (deleted agencies, invitations to removed sub-accounts), and the permission
-- checks compare ids as strings exactly like guard.js does. Indexes instead.

CREATE EXTENSION IF NOT EXISTS citext;

-- Agency/{id}
CREATE TABLE agencies (
  id               text PRIMARY KEY,
  name             text,
  status           text,                       -- "active" | "suspended" | ...
  owner_uid        text,
  owner_email      citext,
  owner_phone      text,
  phone            text,
  currency         text,
  timezone         text,
  referral_code    text,
  billing_locked   boolean,
  billing_locked_at timestamptz,
  labs             jsonb,                                -- agency feature flags (labs.agency_*)
  data             jsonb NOT NULL DEFAULT '{}'::jsonb,   -- every other Firestore field (announcements, company_settings, ...)
  created_at       timestamptz,
  updated_at       timestamptz
);
CREATE INDEX agencies_owner_uid ON agencies (owner_uid);

-- SubAccount/{id}
CREATE TABLE sub_accounts (
  id                text PRIMARY KEY,
  agency_id         text,                       -- null = orphan (platform admins only)
  name              text,
  status            text,
  plan              text,
  owner_uid         text,                       -- server-stamped owner (guard.isSubAccountOwnerOf)
  owner_email       citext,                     -- SubAccount read rule: verified token email == owner_email
  email             citext,
  phone             text,
  timezone          text,
  currency          text,
  business_type     text,
  logo_url          text,
  city              text,
  country           text,
  lifecycle_status  text,                       -- null/"active" | "paused" | "pending_deletion" (billing/lifecycle.js)
  billing_locked    boolean,
  labs_features     jsonb,
  settings          jsonb,
  data              jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz,                -- Firestore created_date
  updated_at        timestamptz
);
CREATE INDEX sub_accounts_agency ON sub_accounts (agency_id);
CREATE INDEX sub_accounts_owner_uid ON sub_accounts (owner_uid);
CREATE INDEX sub_accounts_owner_email ON sub_accounts (owner_email);

-- Users/{uid}
CREATE TABLE users (
  id                     text PRIMARY KEY,      -- Firebase Auth uid
  email                  citext,                -- not unique: the export has profiles sharing an email (re-used logins)
  display_name           text,
  first_name             text,
  last_name              text,
  full_name              text,
  phone_number           text,
  photo_url              text,
  role                   text,                  -- platform_admin | agency_owner | sub_account_admin | staff | viewer | legacy aliases
  status                 text,                  -- "active" | "pending" | ...
  agency_id              text,                  -- home agency
  assigned_subaccounts   text[] NOT NULL DEFAULT '{}',
  permissions            jsonb,                 -- global module grants (Team page); null = none set
  restrict_assigned_data boolean,
  must_change_password   boolean,
  onboarding_completed   boolean,
  ui_theme               text,
  data                   jsonb NOT NULL DEFAULT '{}'::jsonb, -- availability, call_settings, notifications, signature, ...
  created_at             timestamptz,
  updated_at             timestamptz
);
CREATE INDEX users_agency ON users (agency_id);
CREATE INDEX users_email ON users (email);
CREATE INDEX users_assigned ON users USING gin (assigned_subaccounts);

-- Users/{uid}.subaccount_access.{subAccountId}: the person's role inside one sub-account (invitations, scoped roles,
-- "disabled in this sub-account"). Normalized so "who has access to sub-account X" is one index lookup.
CREATE TABLE user_subaccount_access (
  user_id         text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  sub_account_id  text NOT NULL,
  role            text,                         -- null = use the global role
  status          text,                         -- "suspended" = disabled in this sub-account
  permissions     jsonb,                        -- scoped module grants; null = use the global permissions
  assigned_at     timestamptz,
  extra           jsonb NOT NULL DEFAULT '{}'::jsonb, -- any other key of the Firestore entry
  PRIMARY KEY (user_id, sub_account_id)
);
CREATE INDEX user_subaccount_access_sub ON user_subaccount_access (sub_account_id);

-- TenantLock/{id}: the billing lock markers firestore.rules reads (billing/lockMarkers.js), ids kept as in Firebase:
--   {subAccountId}        the sub-account's own users are locked out (the agency owner still gets in)
--   {subAccountId}__all   everyone but platform admins is locked out
--   agency_{agencyId}     agency-level documents
CREATE TABLE tenant_locks (
  id          text PRIMARY KEY,
  reason      text,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- SystemSettings/{id}: platform-wide switches; the guards read platform_config.maintenanceMode.
CREATE TABLE platform_settings (
  id          text PRIMARY KEY,
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at  timestamptz,
  updated_by  text
);
