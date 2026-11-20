# Audit 03 — Agency SaaS billing, Payments/commerce, Stripe, invoices and tax

Phase 1 audit (read-only), 2026-11-20. In-memory tests run during the audit: `billing.test.js`, `payments-module.test.js`, `stripe-live.test.js` — 56 pass, 0 fail. A probe of `stripeProvider.refund` with a fake client confirmed C5.

**Overall:** logic is broad and well tested against fakes; live-money plumbing (idempotency, agency webhook, fee model, mock→live migration, reconciliation) is not ready.

## A. Architecture

| Collection | Source of truth for | Written by |
|---|---|---|
| `BillingAccount/{agency_x|sub_x}` | platform→agency and agency→SaaS-client subscription state, wallet, agency `stripe_connect` | service.js only, whole-doc `saveAccount` (:51) |
| `BillingInvoice` | every platform/SaaS charge attempt, top-ups, refunds | `bill()` service.js:241-298 |
| `BillingPaymentMethod` | card on file: `provider_id`, brand, last4, expiry, name (no PAN/CVC) | service.js:172 |
| `WalletTransaction` | wallet ledger | `walletTx` service.js:873-888 |
| `SaasPlan` / `SaasSubscription` | agency plan catalogue / copy of client subscription (status drifts) | service.js:1411-1638 |
| `PayInvoice`, `PayEstimate`, `PayLink`, `PayProduct`, `PayCoupon` | sub-account commerce docs, keyed by **`account_id`** | payments.js:393-491 |
| `PayTransaction` | every sub-account customer payment (test/stripe/manual) and refunds | `recordTx`/`markPaid` payments.js:543, 1021 |
| `PaySubscription` | copy of Stripe subscription (real record only in test mode) | payments.js:820, 1276-1340 |
| `PaySettings/{acct}` | tax rates, numbering counter, reminders, Stripe connection (no OAuth tokens) | payments.js:202-291, 1445 |
| `PayWebhookEvent` / `BillingWebhookEvent` | webhook dedupe | payments.js:1261; service.js:1710 |
| `Payment` (legacy) | read-only old manual payments, still merged into Transactions tab (AccountPayments.jsx:284) | none |

Two separate ledgers (platform/SaaS: `BillingInvoice` + `WalletTransaction`; commerce: `PayTransaction` + `PayInvoice`). No reconciliation job against Stripe. Known drift: `SaasSubscription.status` vs `BillingAccount.status`; wallet vs ledger; test-mode payments counted as revenue.

| Function | Type | Region |
|---|---|---|
| billing, saas, payments (legacy), paymentsHub, createPaymentLinkForContact, crmListContactPayments | callable | us-east1 |
| paymentsPublic, publicPayments (legacy), access | callable | us-west1 |
| billingTick (02:00 IST), paymentsDailyTick (08:00 IST), lifecycleTick | scheduled | us-east1 |
| paymentsStripeOAuthCallback, paymentsStripeWebhook (Connect), stripeWebhook (agency/platform) | onRequest | us-central1 |
| billingLockMirror, automationOnPayTransaction, automationOnPayInvoice, membershipsOnPayment | Firestore trigger | us-central1 |

UI: AccountPayments.jsx (8 tabs, :25), PublicPay.jsx (`/pay/:type/:token`), Reselling.jsx, SubAccountBilling.jsx, AgencyBilling.jsx, StripeConnectPanel.jsx, ContactDetail payments, Conversations PaymentLinkPicker.

Sub-account invoices are paid through the **sub-account's own** connected Stripe (`PaySettings.stripe`, payments.js:307-315) as direct charges; the agency's connection is used only for SaaS destination charges (service.js:235-266).

```mermaid
sequenceDiagram
  participant Staff as Staff (AccountPayments)
  participant Hub as paymentsHub us-east1
  participant FS as Firestore
  participant C as Customer /pay/invoice/:token
  participant Pub as paymentsPublic us-west1
  participant S as Stripe (sub-account Standard acct)
  participant WH as paymentsStripeWebhook us-central1
  participant T as PayTransaction triggers
  Staff->>Hub: save invoice (nextNumber txn) / send
  Hub->>FS: PayInvoice status=sent, public_token (96-bit)
  Hub-->>C: email/SMS link
  C->>Pub: get(token) -> server totals
  C->>Pub: checkout
  Pub->>S: checkout.sessions.create {stripeAccount}, no application_fee, no idempotency key
  Pub->>FS: PayInvoice.checkout_session_id (reused 23h)
  C->>S: pays on hosted Checkout
  par return page
    C->>Pub: confirm(session_id) -> applyCheckoutSession
  and webhook
    S->>WH: checkout.session.completed (signature verified)
    WH->>FS: PayWebhookEvent.create(evt.id) -> applyCheckoutSession
  end
  Note over FS: PayTransaction/stripe_{cs}.create() decides the winner; invoice marked paid (amount not compared)
  FS-->>T: payment_received workflows, owner notification, membership grant
```

## B. Feature status

| Requirement | Status | Evidence | Gap |
|---|---|---|---|
| SaaS plan price/trial/setup/features | Works | service.js:1413-1461; Reselling.jsx:25-59 | — |
| SaaS plan limits | Broken | stored :1434, never enforced (core.js:432) | not enforced, not in UI |
| Assign plan | Partial | new client :1473; existing sub-account backend only | no UI for existing |
| Charge client via agency Stripe | Partial | destination charge stripeProvider.js:251; mock unless BILLING_PROVIDER=stripe | fees/refunds/disputes on platform |
| Renewal / dunning / pause | Works (mock) / Partial (live) | service.js:727-793, :705 | 500-account cap; no idempotency |
| SaaS upgrade/downgrade | Missing | planChangeQuote only core.PLANS (:321) | — |
| Cancellation | Works | :1615, :1624 | — |
| Client portal | Partial | SubAccountBilling.jsx:17-103 | no plan change; seller shown as "Nirantar CRM" |
| Hides agency financials | Works | summarize() :1293 | exposes platform `customer_id` (minor) |
| Refund SaaS client | Broken | platform admin only (api.js:143-146); live broken (C5) | — |
| Products/prices | Partial | payments.js:397-406 | one price per product, USD only |
| Invoices | Works | payments.js:551-666 | sent invoices deletable |
| Estimates | Works | :669-745, :1241 | — |
| Payment links / checkout | Works (fakes) | :1138-1206 | no real-Stripe test |
| Coupons | Partial | :456-467, :897 | `max_uses` race; Stripe coupon created per checkout |
| Recurring → subscriptions | Works | :1177-1192, :1291-1340 | no end-customer portal |
| Transactions list | Partial | cap 1000 (:320) | stats/reports truncated |
| Refunds (Payments) | Partial | :759-787, :1342 | renewal payments may be unrefundable (C12) |
| Customer payment history | Works | crmModel.js:283-313 | admin only; unbounded reads |
| Sales reporting | Partial | stats() :909-924 | no range/CSV; test mode counted |
| Notifications | Partial | notifyEvents.js:64; engine.js:715 | no customer receipt |
| Credit notes | Missing | — | — |
| Disputes | Partial | :1360 (memberships only) | txn not flagged; close/won/lost ignored |
| Test vs live | Partial | :307-315, :971 | test mode reachable in production |
| Multi-currency | Missing | "usd" hard-coded in payments.js and service.js; `$` in pdf.js:13 | — |
| Tax | Partial | one exclusive % per doc (:82-89) | no per-line/inclusive/multi-component |
| Reconciliation | Missing | — | — |
| Platform application fee | Missing | none | — |
| Export/purge of Pay* | Broken | C13 | — |

India today: INR only in onboarding/profile pickers; GSTIN only as free-text `tax_id` on platform billing details, not printed; no HSN/SAC, place of supply, CGST/SGST/IGST, e-invoicing; PDF is ASCII-only (₹ prints "?", pdf.js:8); SetupIntent has no RBI e-mandate options (stripeProvider.js:228-230).

## C. Bugs and risks

1. **High — double charges.** `bill()` supports `meta.idempotencyKey` but no caller sets it (service.js:264); `renew`, `retryOpenInvoice`, `topUp` read-then-write without a lock.
2. **High — renewals skipped beyond 500 accounts.** `billingTick` `limit(500)` per status (service.js:825); payments ticks same at 2000/3000 (payments.js:609, 640, 844).
3. **High — SaaS fee model costs the platform.** No `application_fee_amount` (stripeProvider.js:251); refunds without `reverse_transfer`; disputes debit platform; destination charges with Standard accounts discouraged by Stripe (not verified live).
4. **High — SaaS money to the wrong account.** Agency disconnect → `saasDestination` null (:235-239) → renewals charged to platform balance; `disconnectStripe` only flips a flag (:1402-1407); agency `account.application.deauthorized` not handled.
5. **High — live refunds broken.** Positional args (service.js:610) vs object (stripeProvider.js:263) → `{"charge":""}`.
6. **High — agency `stripeWebhook` inert live.** Handles invoice/subscription events (:1724-1758) though billing uses PaymentIntents; dispute handler reads `obj.customer` (:1761); dedupe read-then-write not atomic (:1710-1721).
7. **High — mock→live switch breaks every account.** `customer_id` created once as `cus_mock_*` (:73-81); no migration.
8. **High (if prod in mock) — real card numbers accepted, no charge.** Mock accepts any Luhn-valid number (core.js:212); real PANs reach the `billing` callable (PCI scope); plans granted free. Live functions have no `BILLING_PROVIDER`/Stripe env (checked 2026-11-19), so production is in mock mode.
9. **Medium-High — invoice marked paid for less than total.** `recordPaid` doesn't compare amount (:1039-1057); Checkout Session reused after edits (:1147-1153, :479).
10. **Medium-High — lost wallet updates** from whole-doc saves (see audit 02).
11. **Medium — webhook ordering.** `invoice.paid` before `checkout.session.completed` → "unknown subscription", never retried (:1295-1296); `customer.subscription.updated` unordered (:1326-1340).
12. **Medium (likely) — renewals lack payment id.** Uses `obj.payment_intent` (:1315); SDK pins `2025-08-27.basil` where Invoice lacks it → no refunds/dispute matching for renewals.
13. **Medium-High (compliance) — export/purge skip Pay*.** Pay* keyed by `account_id` (:482); export (dataRights/exportService.js:200) and purge (lifecycle.js:368) filter `sub_account_id`.
14. **Medium — SaaS client created without payment.** SubAccount created first (:1488); failed charge leaves `plan_kind: "saas"`, status "none"; retry duplicates.
15. **Medium (tax) — numbering.** `nextNumber` races whole-doc PaySettings writes (:214-221, :1383); sent invoices deletable (:496); `BillingInvoice` numbers use `Math.random` (service.js:287).
16. **Medium — test mode in production.** Legacy `payments` `connect` skips `mockConnect` guard (api.js:388-394 vs payments.js:1465); `connection()` falls back to mock after disconnect (:312-313); public page accepts 4242; `stats()` counts test payments; workflows fire for them.
17. **Low-Medium — drift/caps.** `SaasSubscription.status` synced only on manual actions (:1579); legacy `payments` callable lacks the Stripe gateway (api.js:26); Marketplace reads wrong Stripe status (AccountAppMarketplace.jsx:112); 3-D Secure off-session = failed with no recovery (stripeProvider.js:253).
18. **Medium (white-label) — client invoice print** defaults seller to "Nirantar CRM", near-invisible text `#f7f8f8`, always prints "Prototype... not a tax invoice" (shared.jsx:284-303, panels.jsx:146).

Solid: rules deny all Pay*/Billing*/Saas* client writes (firestore.rules:1130-1151), legacy `Payment` read-only (:817); callables check tenancy (`requireAccountAccess` + `getOwned`, payments.js:324; guard.js:501-512); public amounts server-computed; Connect webhook signature via SDK (stripe.js:153); agency webhook custom HMAC 5-min tolerance (api.js:440); OAuth state one-time, 15-min (payments.js:1410, 1427-1433).

## D. Backlog (this slice)

| # | Item | Size | Before live money |
|---|---|---|---|
| 1 | Fix refund signature; `reverse_transfer` | S | Yes |
| 2 | Idempotency keys on every charge; claim renewal period in a transaction | M | Yes |
| 3 | Cursor-paginate billingTick and payments ticks | S | Yes |
| 4 | SaaS charge model (direct charges on agency account); block SaaS billing when agency disconnected/deauthorized | M-L | Yes |
| 5 | Rewrite agency webhook (payment_intent, charge.refunded, charge.dispute.*) | M | Yes |
| 6 | Mock→live migration; mock rejects real cards | M | Yes |
| 7 | Amount check in `recordPaid`; expire Checkout Session on edit | S | Yes |
| 8 | Field-scoped/transactional account writes | M | Yes |
| 9 | Webhook hardening: retry unresolved, order by `event.created`, Basil shapes | M | Yes |
| 10 | Daily reconciliation job vs Stripe balance transactions | M | Strongly |
| 11 | Pay* export/purge field; retention policy | S | Yes (compliance) |
| 12 | Atomic SaaS client creation | S | Yes |
| 13 | Tax-safe numbering, void + credit notes, sequential per-issuer BillingInvoice numbers, agency-branded SaaS invoices | M | Yes for tax invoices |
| 14 | Disable test mode when Stripe live; remove legacy `payments` `connect` | S | Yes |
| 15 | Per-account currency through totals, PDF, UI | M | Before INR |
| 16 | GST (GSTIN, HSN/SAC, place of supply, CGST/SGST/IGST, inclusive pricing, FY numbering, Unicode PDF) | L | Before India |
| 17 | 3-D Secure / e-mandate recovery link in dunning | M | Yes for India/EU cards |
| 18 | SaaS plan change with proration; enforce limits; existing-sub-account UI | M | No |
| 19 | End-customer portal, receipts, CSV/date reports excluding test mode | M | No |
| 20 | Real-Stripe test-mode integration tests; rules tests for PayInvoice/PayTransaction | M | Yes |

## E. Second provider (e.g. Razorpay)

Platform billing has a provider contract (provider.js:8-20) assuming save-card-then-charge-off-session; it leaks Stripe (`provider.name === "stripe"` :151, `pm_` regex, `transferTo`, Elements `client_secret` api.js:108-111, `stripe_connect`). The Payments module has no abstraction: a Stripe gateway of 11 methods (stripe.js:82-160) and ~104 Stripe mentions in payments.js.

Razorpay needs: sub-merchant onboarding (Partner OAuth or Route linked accounts), Orders/Payment Links as hosted checkout, Subscriptions with pre-created plans (product→plan sync), UPI Autopay and card e-mandates with pre-debit notice and AFA (async completion via webhooks), `X-Razorpay-Signature` verification, refund/dispute webhooks.

Minimum refactor: (1) `CommerceGateway` interface — connect start/complete/disconnect, `createHostedCheckout`, `retrieveCheckout`, `refund`, `cancelSubscription`, `verifyAndNormalize` → neutral events (`payment.succeeded`, `payment.refunded`, `dispute.opened`, `subscription.updated`, `account.revoked`); (2) move Stripe event parsing into the adapter, keep `applyEvent` neutral; (3) neutral stored fields (`PaySettings.gateway{provider, account_id, livemode}`, `PayTransaction.provider` + `provider_payment_id`, webhook ids `${provider}_${id}`, one route per provider); (4) async-capable platform `charge()` (pending + webhook) and per-account currency in minor units. Size L (~2-3 weeks with tests).

## F. Owner decisions (recommended defaults)

1. Launch market/currency: pick one rail; for India, INR with Razorpay for commerce, Stripe kept for USD. No live INR until per-account currency + GST ship.
2. Platform application fee: 0% on commerce at launch; SaaS via direct charges on the agency account with optional 0-2% fee; stop fee-less destination charges.
3. Merchant of record for SaaS: the agency.
4. Tax: exclusive by default, per line; India needs seller GSTIN, HSN/SAC, place of supply, FY numbering, void + credit note.
5. Financial-record retention after workspace deletion: keep Pay*/Billing* ~8 years (India CGST s.36: 72 months after annual-return due date); purge surrounding customer data.
6. Test mode in production: off whenever live keys exist.
7. SaaS refunds/chargebacks: the agency, via its own Stripe dashboard.
