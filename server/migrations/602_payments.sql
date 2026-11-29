-- Sub-account payments (a sub-account charging its own customers): the VPS version of functions/src/billing/payments.js
-- (PayProduct, PayInvoice, PayEstimate, PayLink, PayTransaction, PaySubscription, PayCoupon, PayCreditNote, PaySettings).
--
-- Each row keeps the Firestore document in `doc` (same field names: account_id, items, total_cents, gst, ...); the
-- columns are copies the API filters and the outbox reads (written from `doc` on every save). Invoices, transactions
-- and subscriptions write outbox rows (entity types invoice / payment / subscription), which the workflow engine turns
-- into invoice_sent / invoice_paid / payment_received / payment_refunded / subscription_created / _cancelled
-- (server/src/workflows/sources.js); invoice_overdue comes from the daily sweep through crm_workflow_event().

CREATE TABLE pay_settings (
  sub_account_id  text PRIMARY KEY,
  doc             jsonb NOT NULL DEFAULT '{}'::jsonb,   -- PaySettings fields (tax rates, prefixes, reminders, gst, provider, ...)
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Per-account numbering (next_invoice_number / gst_seq_invoice_<fy> of PaySettings): one row per series.
CREATE TABLE pay_number_series (
  sub_account_id  text NOT NULL,
  series          text NOT NULL,                        -- invoice | estimate | credit_note | gst:invoice:2026 | gst:credit_note:2026
  next            bigint NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sub_account_id, series)
);

CREATE TABLE pay_products (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  status          text,                                 -- active | inactive
  doc             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pay_products_account ON pay_products (sub_account_id, created_at DESC);

CREATE TABLE pay_invoices (
  id                 text PRIMARY KEY,
  sub_account_id     text NOT NULL,
  status             text NOT NULL,                     -- draft | sent | partially_paid | paid | void | recurring | refunded | partially_refunded
  number             text,
  public_token       text,
  contact_id         text,
  due_date           text,                              -- YYYY-MM-DD (the sub-account's calendar date)
  recurring_next_at  timestamptz,                       -- a recurring schedule's next run (status recurring, active)
  total_cents        bigint NOT NULL DEFAULT 0,
  doc                jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pay_invoices_account ON pay_invoices (sub_account_id, created_at DESC);
CREATE UNIQUE INDEX pay_invoices_token ON pay_invoices (public_token) WHERE public_token IS NOT NULL;
CREATE UNIQUE INDEX pay_invoices_number ON pay_invoices (sub_account_id, number) WHERE number IS NOT NULL AND number <> 'RECURRING';
CREATE INDEX pay_invoices_open ON pay_invoices (status, due_date) WHERE status IN ('sent', 'partially_paid');
CREATE INDEX pay_invoices_recurring ON pay_invoices (recurring_next_at) WHERE recurring_next_at IS NOT NULL;
CREATE INDEX pay_invoices_contact ON pay_invoices (sub_account_id, contact_id) WHERE contact_id IS NOT NULL;

CREATE TABLE pay_estimates (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  status          text NOT NULL,                        -- draft | sent | accepted | declined | expired | invoiced | void
  number          text,
  public_token    text,
  contact_id      text,
  doc             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pay_estimates_account ON pay_estimates (sub_account_id, created_at DESC);
CREATE UNIQUE INDEX pay_estimates_token ON pay_estimates (public_token) WHERE public_token IS NOT NULL;
CREATE UNIQUE INDEX pay_estimates_number ON pay_estimates (sub_account_id, number) WHERE number IS NOT NULL;
CREATE INDEX pay_estimates_sent ON pay_estimates (status) WHERE status = 'sent';

CREATE TABLE pay_links (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  status          text,                                 -- active | inactive
  public_token    text,
  doc             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pay_links_account ON pay_links (sub_account_id, created_at DESC);
CREATE UNIQUE INDEX pay_links_token ON pay_links (public_token) WHERE public_token IS NOT NULL;

CREATE TABLE pay_transactions (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  status          text NOT NULL,                        -- succeeded | pending | failed | refunded | partially_refunded
  contact_id      text,
  amount_cents    bigint NOT NULL DEFAULT 0,
  doc             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pay_transactions_account ON pay_transactions (sub_account_id, created_at DESC);

CREATE TABLE pay_subscriptions (
  id               text PRIMARY KEY,
  sub_account_id   text NOT NULL,
  status           text NOT NULL,                       -- trialing | active | past_due | canceled | unpaid
  contact_id       text,
  next_billing_at  timestamptz,
  doc              jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pay_subscriptions_account ON pay_subscriptions (sub_account_id, created_at DESC);
CREATE INDEX pay_subscriptions_due ON pay_subscriptions (next_billing_at) WHERE status IN ('active', 'trialing', 'past_due');

CREATE TABLE pay_coupons (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  code            text NOT NULL,
  doc             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX pay_coupons_code ON pay_coupons (sub_account_id, code);

CREATE TABLE pay_credit_notes (
  id              text PRIMARY KEY,
  sub_account_id  text NOT NULL,
  invoice_id      text,
  number          text,
  doc             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pay_credit_notes_account ON pay_credit_notes (sub_account_id, created_at DESC);
CREATE UNIQUE INDEX pay_credit_notes_number ON pay_credit_notes (sub_account_id, number) WHERE number IS NOT NULL;

-- Workflow / live-update events for the records the engine has triggers for.
CREATE TRIGGER pay_invoices_outbox AFTER INSERT OR UPDATE OR DELETE ON pay_invoices
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('invoice');
CREATE TRIGGER pay_transactions_outbox AFTER INSERT OR UPDATE OR DELETE ON pay_transactions
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('payment');
CREATE TRIGGER pay_subscriptions_outbox AFTER INSERT OR UPDATE OR DELETE ON pay_subscriptions
  FOR EACH ROW EXECUTE FUNCTION crm_outbox_row('subscription');
