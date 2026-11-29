-- Platform billing (agencies and sub-accounts paying the platform): the VPS version of functions/src/billing/*
-- (BillingAccount, BillingConfig, UsageEvent, BillingUsage, WalletTransaction, BillingInvoice, TaxDocCounter,
-- BillingEvent, BillingNotice, BillingWebhookEvent). docs/vps/BILLING.md.
--
-- Documents keep their Firestore shape in `doc` (jsonb; times as epoch ms numbers exactly like the Firebase engine
-- writes them, so the vendored pure rules in server/src/billing/vendor/core.cjs work unchanged). Money that moves is in
-- real columns and only ever changes through `col = col + delta` inside a transaction that also writes its ledger row:
--   billing_accounts.balance_micros / earnings_micros   (BillingAccount.wallet.balance_micros / earnings_micros)
-- No foreign keys to tenancy (like 003_tenancy.sql): ids are compared as strings, the export has dangling ids.

-- BillingAccount/{agency_<id> | sub_<id>}
CREATE TABLE billing_accounts (
  id               text PRIMARY KEY,
  scope            text NOT NULL,                       -- agency | subaccount
  owner_id         text NOT NULL,                       -- agency id or sub-account id
  agency_id        text,
  status           text NOT NULL,                       -- core.VALID_STATUSES (+ "none" for a sub-account wallet)
  plan_kind        text,                                -- platform | saas
  plan_id          text,
  currency         text NOT NULL DEFAULT 'usd',
  balance_micros   bigint NOT NULL DEFAULT 0,           -- wallet balance (micro-units of `currency`)
  earnings_micros  bigint NOT NULL DEFAULT 0,           -- rebilling: what the agency kept above the base cost
  doc              jsonb NOT NULL DEFAULT '{}'::jsonb,  -- every other BillingAccount field (trial_end, periods, wallet settings, ...)
  version          integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX billing_accounts_agency ON billing_accounts (agency_id);
CREATE INDEX billing_accounts_status ON billing_accounts (status, id);

-- BillingConfig/{id}: prices (per currency), usage_policy (whoPays), trial_policy, tax_profile (platform GSTIN), ...
CREATE TABLE billing_config (
  id          text PRIMARY KEY,
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text
);

-- UsageEvent/{u_<sha256(ref)>}: one metered event, created only if absent in the same transaction as the debits.
CREATE TABLE usage_events (
  id                     text PRIMARY KEY,
  ref                    text NOT NULL,
  provider_ref           text,
  agency_id              text NOT NULL,
  sub_account_id         text NOT NULL,
  category               text NOT NULL,
  units                  numeric NOT NULL DEFAULT 0,
  direction              text NOT NULL,                -- outbound | inbound
  status                 text NOT NULL,                -- posted | authorized | voided
  billed                 boolean NOT NULL DEFAULT false,
  reason                 text,                         -- own_provider | no_rate | free | ...
  period                 text NOT NULL,                -- YYYYMM (UTC), the roll-up month
  charged_micros         bigint NOT NULL DEFAULT 0,
  price_to_agency_micros bigint NOT NULL DEFAULT 0,
  agency_debit_micros    bigint NOT NULL DEFAULT 0,
  sub_debit_micros       bigint NOT NULL DEFAULT 0,
  earnings_micros        bigint NOT NULL DEFAULT 0,
  uncollected_micros     bigint NOT NULL DEFAULT 0,
  attempt                integer NOT NULL DEFAULT 1,
  rolled                 jsonb,                        -- what this event already added to billing_usage
  doc                    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at             timestamptz NOT NULL DEFAULT now(),
  posted_at              timestamptz
);
CREATE INDEX usage_events_agency_period ON usage_events (agency_id, period);
CREATE INDEX usage_events_sub_period ON usage_events (sub_account_id, period);
CREATE INDEX usage_events_provider_ref ON usage_events (provider_ref) WHERE provider_ref IS NOT NULL;
CREATE INDEX usage_events_authorized ON usage_events (posted_at) WHERE status = 'authorized';

-- BillingUsage roll-ups (Firebase: 8 shard documents per agency and month): one row per agency, month, sub-account and
-- category, kept in the posting transaction from each event's difference (`rolled`), so a retry never counts twice.
CREATE TABLE billing_usage (
  agency_id       text NOT NULL,
  period          text NOT NULL,
  sub_account_id  text NOT NULL,                       -- '' for legacy roll-ups without a per-account split
  category        text NOT NULL,
  units           numeric NOT NULL DEFAULT 0,
  cost_micros     bigint NOT NULL DEFAULT 0,           -- what the paying wallet was charged (client price when rebilled)
  base_micros     bigint NOT NULL DEFAULT 0,           -- what the agency owes the platform
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agency_id, period, sub_account_id, category)
);

-- WalletTransaction: the immutable wallet ledger.
CREATE TABLE wallet_transactions (
  id                    text PRIMARY KEY,
  account_key           text NOT NULL,
  agency_id             text,
  sub_account_id        text,
  type                  text NOT NULL,                 -- usage | usage_refund | topup | adjustment | auto_recharge | ...
  category              text,
  ref                   text,
  description           text,
  amount_micros         bigint NOT NULL,
  balance_after_micros  bigint NOT NULL,
  event_id              text,
  doc                   jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wallet_transactions_account ON wallet_transactions (account_key, created_at DESC, id DESC);
CREATE INDEX wallet_transactions_ref ON wallet_transactions (ref) WHERE ref IS NOT NULL;

-- BillingInvoice: what the platform (or an agency, for SaaS clients) bills an account.
CREATE TABLE billing_invoices (
  id           text PRIMARY KEY,
  account_key  text NOT NULL,
  agency_id    text,
  number       text,                                   -- INV-YYYYMM-0001 (gap-free per month)
  tax_number   text,                                   -- GST tax invoice number, issued when paid: <prefix>/<FY>/<seq>
  seller_key   text,                                   -- platform | agency_<id> (whose series tax_number is in)
  status       text NOT NULL,                          -- open | paid | void | pending | requires_action
  type         text,                                   -- subscription | saas | wallet_topup | addon | manual
  currency     text NOT NULL DEFAULT 'usd',
  total_minor  bigint NOT NULL DEFAULT 0,
  due_at       timestamptz,
  doc          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  paid_at      timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX billing_invoices_account ON billing_invoices (account_key, created_at DESC);
CREATE INDEX billing_invoices_open ON billing_invoices (status, due_at) WHERE status IN ('open', 'pending', 'requires_action');
CREATE UNIQUE INDEX billing_invoices_number ON billing_invoices (number) WHERE number IS NOT NULL;
CREATE UNIQUE INDEX billing_invoices_tax_number ON billing_invoices (seller_key, tax_number) WHERE tax_number IS NOT NULL;

-- Gap-free document counters (TaxDocCounter and the monthly invoice series): one row per series, taken with
-- UPDATE ... RETURNING in the transaction that writes the document, so a rollback gives the number back.
CREATE TABLE billing_number_series (
  series      text PRIMARY KEY,                        -- e.g. inv:202611 | tax:platform:invoice:2026
  next        bigint NOT NULL DEFAULT 1,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- BillingEvent: the billing event log (status changes, payments, reminders, lifecycle).
CREATE TABLE billing_events (
  id           bigserial PRIMARY KEY,
  type         text NOT NULL,
  account_key  text,
  agency_id    text,
  data         jsonb NOT NULL DEFAULT '{}'::jsonb,
  import_id    text,                                   -- BillingEvent/{id} of the Firestore export (loader idempotency)
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX billing_events_import ON billing_events (import_id) WHERE import_id IS NOT NULL;
CREATE INDEX billing_events_agency ON billing_events (agency_id, created_at DESC);
CREATE INDEX billing_events_account ON billing_events (account_key, created_at DESC);

-- BillingNotice: billing emails (trial ending, payment due / failed, locked, deletion reminders, wallet low), one row
-- per notice key so a sweep that runs twice sends once. Sent by the worker through the SES email service.
CREATE TABLE billing_notices (
  id           text PRIMARY KEY,                        -- <kind>:<account>:<period / marker>
  account_key  text,
  agency_id    text,
  kind         text NOT NULL,
  to_email     text,
  subject      text,
  status       text NOT NULL DEFAULT 'pending',         -- pending | sent | failed | skipped
  attempts     integer NOT NULL DEFAULT 0,
  last_error   text,
  doc          jsonb NOT NULL DEFAULT '{}'::jsonb,      -- { text, html, data }
  created_at   timestamptz NOT NULL DEFAULT now(),
  sent_at      timestamptz
);
CREATE INDEX billing_notices_pending ON billing_notices (created_at) WHERE status = 'pending';
CREATE INDEX billing_notices_agency ON billing_notices (agency_id, created_at DESC);

-- Provider webhook receipts (BillingWebhookEvent / PayWebhookEvent): stored once per provider event id before
-- processing; a redelivery of a processed event answers 200 at once.
CREATE TABLE payment_webhook_events (
  id            text PRIMARY KEY,                       -- <provider>_<event id>
  provider      text NOT NULL,
  scope         text NOT NULL,                          -- platform | payments
  sub_account_id text,
  raw_type      text,
  status        text NOT NULL,                          -- processing | processed | failed | poison
  attempts      integer NOT NULL DEFAULT 0,
  lease_until   timestamptz,
  last_error    text,
  doc           jsonb NOT NULL DEFAULT '{}'::jsonb,     -- normalized ids only, never customer details
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz
);
