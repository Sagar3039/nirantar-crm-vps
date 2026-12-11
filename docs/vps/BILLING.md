# Billing and payments on the VPS

Branch `billing`. Two parts, both on PostgreSQL, no payment gateway connected (DECISIONS.md #10):

- **Platform billing** (`server/src/billing/`, `server/migrations/601_billing.sql`): agencies / sub-accounts paying the
  platform. Port of `functions/src/billing/{core,whoPays,metering,lockMarkers,lifecycle,service}.js`.
- **Sub-account payments** (`server/src/payments/`, `server/migrations/602_payments.sql`): a sub-account charging its
  customers. Port of `functions/src/billing/payments.js` (+ `wave/payments.js` callables).

## Same rules as Firebase

The pure rules are vendored unchanged into `server/src/billing/vendor/*.cjs` (re-copy when Firebase changes):
`core.cjs` (plans, add-ons, rate card, `accessFor` / `subAccountAccess`, trial 14 d, grace 21 d, dunning 3/7/14/21/30,
retention 90 d, reminders 60/30/5, SMS segments GSM-7 / UCS-2, call minutes, markup), `whoPays.cjs` (own Twilio / SES is
metered at 0, platform services always billed, platform telephony only when switched on in `billing_config.usage_policy`),
`gst.cjs` (GSTIN, CGST+SGST / IGST, FY numbering), `taxPdf.cjs` + `pdf.cjs` (dependency-free PDF), `razorpay*.cjs` +
`providerTypes.cjs` (the Razorpay adapter).

## Plans and billing periods

Plans on sale (`core.sellablePlans()`, what the catalog, the plan picker, the trial screen and the public pricing page
show): **Package 1–4**. Every package has every module and feature (AI agents stay the Conversation AI add-on); they differ
in limits, and Packages 3–4 add priority support. Unlimited team users on all.

| Package | Sub-accounts | Contacts per sub-account | Monthly | Quarterly (per month) | Yearly (per month) |
| --- | --- | --- | --- | --- | --- |
| package_1 | 2 | 100,000 | $69 | $59 ($177 / 3 months) | $49 ($588 / year) |
| package_2 | 5 | 200,000 | $119 | $109 ($327) | $99 ($1,188) |
| package_3 | 20 | unlimited | $239 | $219 ($657) | $199 ($2,388) |
| package_4 | unlimited | unlimited | $499 | $449 ($1,347) | $399 ($4,788) |

- Billing intervals: `monthly`, `quarterly` (3 months, `core.addPeriod`), `yearly`. Add-ons are billed per period
  (`price_monthly × intervalMonths`). The trial defaults to `package_4` server-side; the trial screen preselects Package 2.
- Starter, Unlimited and Agency Pro are `retired: true`: agencies already on them keep their plan, renewals and features;
  nobody can start a trial on them or subscribe to them (`subscribe` allows a retired plan only for the agency already on it).
- INR price book (`billing_config` `prices.INR.plans.<id>`): `{ month, quarter, year }` period totals in paise. A plan
  or period missing from the book refuses the operation, so add `quarter` (and the package ids) before INR agencies
  can pick them.
- Contacts per sub-account (`limits.contacts`, `server/src/billing/contactLimit.js`): enforced when a person adds a
  contact, on `POST /v1/contacts` (403 `contact_limit_reached`) and on imports (rows past the limit fail with the reason).
  Contacts the system creates (inbound messages, forms, bookings, payments, webhooks) are never refused, so no lead is lost.
  The count is bounded (`LIMIT limit + 1`), never a full scan.

## Schema

| Table | Firestore | Notes |
| --- | --- | --- |
| `billing_accounts` | BillingAccount | doc jsonb (epoch-ms times as Firebase), `balance_micros` / `earnings_micros` columns changed only by `+ delta` with a ledger row |
| `billing_config` | BillingConfig | prices (per currency), usage_policy, trial_policy, tax_profile, sweep_state |
| `usage_events` | UsageEvent | `u_<sha256(ref)>`, created-if-absent in the debit transaction; posted / authorized / voided |
| `billing_usage` | BillingUsage | one row per agency / month / sub-account / category, kept in the posting transaction (`rolled` diff) |
| `wallet_transactions` | WalletTransaction | immutable ledger |
| `billing_invoices` | BillingInvoice | `INV-YYYYMM-0001` gap-free; GST `tax_number` `<prefix>/<FY>/<seq>` issued when paid |
| `billing_number_series` | TaxDocCounter | gap-free counters (taken inside the writing transaction) |
| `billing_events`, `billing_notices` | BillingEvent, BillingNotice | event log; e-mails queued once per notice id |
| `payment_webhook_events` | BillingWebhookEvent / PayWebhookEvent | one row per provider event id |
| `pay_settings`, `pay_number_series` | PaySettings (+ counters) | per-account numbering INV-1001 / GST series per FY |
| `pay_products`, `pay_invoices`, `pay_estimates`, `pay_links`, `pay_transactions`, `pay_subscriptions`, `pay_coupons`, `pay_credit_notes` | Pay* | doc jsonb with Firestore field names + filter columns; outbox triggers on invoices (`invoice`), transactions (`payment`), subscriptions (`subscription`) |

## API

Callable-compatible (the browser keeps its payloads; `src/lib/billingApi.js` routes them with `VITE_BILLING_BACKEND=postgres`):
`POST /v1/callables/billing`, `/v1/callables/access`, `/v1/callables/paymentsHub`, `/v1/callables/createPaymentLinkForContact`,
public `POST /v1/public/payments` (pay page: get, accept / decline, pdf, checkout / confirm when Razorpay is on).
Platform admin REST: `/v1/admin/billing/accounts[/:key]`, `.../:key/top-up | adjust | plan | invoices`,
`/v1/admin/billing/invoices/:id/pay | void | pdf`, `/v1/admin/billing/agencies/:id/suspend`, `/v1/admin/billing/config/:id`,
`/v1/admin/billing/notices`, `/v1/admin/billing/sweep`. Details in `server/src/billing/routes.js` / `server/src/payments/routes.js`.
Other modules meter usage through `server/src/billing/metering.js` (`recordUsage`, `authorizeUsage`, `voidUsage`,
`refundFailedMessage`, `assertCanSend`).

## Without a gateway (manual provider)

- Trial starts without a card. At trial / period end the worker issues the period invoice (due in 7 days) and the
  account goes `past_due` on the Firebase timeline (21 days full access, reminders on the dunning days, `unpaid` at 30).
  The platform admin records the bank transfer / UPI (`invoices/:id/pay`): the account becomes active for that period,
  the GST tax invoice number is issued, a receipt is e-mailed with the PDF, locks are lifted.
- Wallet top-ups are recorded by the platform admin (`accounts/:key/top-up`: a paid top-up invoice + ledger credit).
  Auto-recharge cannot be switched on. Online top-up / card actions answer "not connected yet".
- Sub-account payments: invoices, estimates, links, products, coupons, credit notes, offline payments (cash, cheque,
  bank transfer, UPI), refunds recorded by hand, recurring invoices, manual subscriptions invoiced each period, reminders,
  overdue workflow events. Invoice / estimate e-mails go through the SES email service with the PDF attached; PDFs are
  also stored in the files store (`accounts/<id>/payments/...`, `billing/invoices/...`) with signed links.

## Connecting Razorpay later (configuration only)

Set `PAYMENTS_RAZORPAY_ENABLED=true`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` in
`/etc/nirantar/api.env` (never in git), point the Razorpay webhook (payment.captured, order.paid, payment.failed,
refund.processed) at `https://<site>/api/v1/hooks/payments/razorpay`, and switch a sub-account's Payments provider to
`razorpay`. Webhook: signature on the raw body (400), stored once per `x-razorpay-event-id`, 409 while leased,
500 retry / poison after 8 attempts; `payment.captured` settles the invoice through the same `settleInvoice` as Firebase
(underpaid / currency mismatch / duplicate flagged). Platform billing charges through Razorpay are not wired yet (see gaps).

## Worker

`startBillingWorker` (worker.js): notices every 2 min, stale usage authorizations every 10 min, the daily billing +
payments sweep at `BILLING_SWEEP_HOUR_IST` (default 2) under an advisory lock, state in `billing_config.sweep_state`.
`BILLING_PURGE=on` makes the sweep delete data after retention (every table with `sub_account_id`, batched, outbox
suppressed; billing records kept). Off by default: due purges are listed (`agency.purge_due` events).

## Importer

Step `billing` of `migration/importer/load.mjs` (`lib/billing.mjs` -> `server/src/billing/importDocs.js`): BillingAccount,
BillingConfig, UsageEvent, BillingUsage, WalletTransaction, BillingInvoice, BillingEvent, BillingNotice, TaxDocCounter,
BillingWebhookEvent, PaySettings (counters -> series; Stripe tokens not copied; provider = manual), Pay*, PayWebhookEvent.
Outbox suppressed (no workflows), idempotent, `--sub-account` aware. Stripe-managed subscriptions are kept as
`stripe_legacy` (not renewed by the VPS).

## Parity gaps

- No live gateway: card / UPI saving, off-session renewal charges, auto-recharge, online top-ups, chargebacks; platform
  billing does not call Razorpay yet (the vendored adapter is ready; `service.chargeInvoice` equivalent to be wired).
- SaaS mode (SaaS plans, client sign-up, Stripe Connect), founding-member offer, account pause plan ($27), add-on purchase
  (`set_addon`), plan-change preview with proration quote UI, sandbox / time travel, GSTR-1 export, platform credit notes.
- Payment-link checkout (links are shown; paying online needs Razorpay), Stripe legacy data is read-only.
- Usage call sites: conversations / email / workflows do not call `recordUsage` / `assertCanSend` yet (hooks ready).
- Premium workflow actions (custom webhook step) are metered as `workflow_premium` (MESSAGING_GAPS.md section 7).
- Purge does not delete Firebase Auth logins (no Admin credentials) and is off by default.
- Sub-account create / pause / delete (lifecycle callable) stays on Firebase with the tenancy writes.
