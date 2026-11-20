# Nirantar CRM billing: target architecture

Status: design proposal, 2026-11-20. Nothing here is built yet.
Scope: platform owner -> agency -> sub-account billing, wallets, usage metering, payment providers, webhooks, invoices and tax, security, reporting, migration and tests.
Out of scope: the product features of the sub-account Payments module (PayInvoice, PayLink, ...) except where it adopts shared pieces (numbering, tax, provider events).

Conventions in this document:

- `Collection/{docId}` is a Firestore document path. Field names are snake_case, matching the existing code.
- Code paths are relative to the repo root. Line numbers refer to the tree as read on 2026-11-20.
- "Level 1" is platform -> agency, "level 2" is agency -> sub-account (SaaS mode and rebilling), and "level 3" is sub-account -> its own customers (the Payments module).
- Every decision gives the choice and a one-line reason. Appendix C collects them.

---

## 0. Starting point

### 0.1 What exists today and what happens to it

| Area | Today | Disposition |
|---|---|---|
| Pure billing rules | `functions/src/billing/core.js`: plans, add-ons, rate card, statuses, `accessFor`, `subAccountAccess`, `prorate`, `smsSegments`, `callMinutes`, card test helpers | **Keep.** It becomes the seed and fallback for catalog data. Its pure functions are generalized (money moves to `money.js`, entitlements to `plans/entitlements.js`). |
| Billing service | `functions/src/billing/service.js` (~1,800 lines): accounts, cards, subscription engine, wallet, usage, limits, SaaS, API keys, webhook handler | **Wrap, then shrink.** The callables keep calling it. Each concern moves to a new module behind the same function names (section 12.3). |
| Provider adapter | `functions/src/billing/provider.js` (mock), `stripeProvider.js`, `stripe.js` (Connect gateway) | **Wrap.** These become `providers/mock.js` and `providers/stripe.js` behind one interface and a registry (section 7). |
| Callables | `functions/src/billing/api.js` (`billing`, `saas`, `payments`, `publicPayments`, `access`, `createSubAccount`, `subAccountLifecycle`, `billingTick`, `lifecycleTick`, `stripeWebhook`, `billingLockMirror`) | **Keep as the facade.** The action names stay, so the UI does not break. Internals are re-routed. |
| Send-path bridge | `functions/src/billing/hooks.js` (`checkCanSend`, `record*`, `checkModule`, `checkLimit`, `chargePremiumAction`) | **Keep the API surface** as a compatibility shim over the new metering module. New code calls `metering` directly. |
| Lock enforcement in rules | `billing/lockMarkers.js` (TenantLock markers) + `billingLockMirror` (`billing_locked` on Agency/SubAccount) | **Keep.** The input changes from "BillingAccount status" to `EntitlementSnapshot.state`. |
| Data lifecycle | `billing/lifecycle.js` (pause, purge, retention, reminders) | **Keep.** It is triggered by subscription state events instead of being called inline. |
| Level 3 Payments | `billing/payments.js` + `wave/payments.js` + `wave/payments/pdf.js` | **Keep.** It adopts `ProviderEvent` ingestion, the tax engine and FY-aware numbering. Level 3 stays outside the ledger (section 2.3). |
| UI | `src/components/billing/*` (AgencyBilling, panels: Wallet/Usage/Invoices/PaymentMethods), `src/pages/Reselling.jsx`, `src/pages/account/AccountPayments.jsx`, `src/pages/PublicPay.jsx`, `src/pages/PlatformAgencies.jsx`, `src/lib/EntitlementsContext.jsx`, `src/lib/planAccess.js`, `src/lib/billingApi.js` | **Keep and extend.** New pages: `src/pages/platform/PlatformBilling.jsx` (ops console) and an extended client billing portal in `SubAccountBilling.jsx`. |

### 0.2 Observations from the code that shape the design

This is not an audit; the audit is done separately. These are the facts the target design must handle.

1. **The wallet balance lives on the `BillingAccount` document.** The same document also holds subscription state. `walletTx` (service.js:873) updates it in a transaction, but `saveAccount` (service.js:51) blind-writes the whole document from a copy read earlier. For example, `topUp` calls `bill()` and then `saveAccount(acc)` at service.js:894-900. A usage debit that lands in between is silently undone.
   *Design:* the balance moves to its own `Wallet` document, written only together with a ledger entry.
2. **Usage idempotency is checked outside the transaction.** At service.js:1043-1046, a query on `WalletTransaction.ref` runs, and the debits happen afterwards. Two deliveries of the same Twilio SID can both pass the check.
   *Design:* deterministic document ids plus `create()` inside the capture transaction.
3. **`BillingUsage/{agency}_{YYYYMM}` is one document per agency per month,** with a `by_account` map that is read and rewritten in a transaction on every usage event (service.js:1071-1087). That makes it a hot document, and it grows toward the 1 MiB limit.
   *Design:* the settlement batch writes daily per-sub-account rollups.
4. **Money flows partly to the wrong party.** A sub-account wallet top-up only goes to the agency's connected account when `plan_kind === "saas"` (`saasDestination`, service.js:235). A rebilled non-SaaS sub-account therefore pays the *platform*, while the agency's markup is only a counter (`earnings_micros`).
   *Design:* the agency is the merchant of record for everything a sub-account pays.
5. **Invoice numbers are random** (`INV-YYYYMM-XXXXXX`, service.js:287) and the currency is hard-coded to `"usd"` everywhere. Level 3 already has a transactional counter (`payments.js` `nextNumber`, line 280), and section 9 generalizes it.
6. **The renewal scan is capped.** `tick()` scans `BillingAccount where status == X limit(500)` (service.js:825), so accounts beyond 500 per status are never renewed.
   *Design:* an indexed `next_action_at` field plus per-subscription tasks.
7. **There are two webhook paths with different semantics.** `stripeWebhook` (api.js:456, custom HMAC, `BillingWebhookEvent` with processing/processed states) handles Stripe-Billing invoice events. The level 1/2 engine does not use Stripe Billing; it charges PaymentIntents itself, so those branches never fire in live mode, and async PaymentIntent outcomes (processing, requires_action) are not handled. `paymentsStripeWebhook` (wave/payments.js) uses `PayWebhookEvent` create-or-skip and deletes the marker on failure.
   *Design:* one ingestion pipeline with normalized events.
8. **Send checks fail open and are cached.** `hooks.checkCanSend` caches an OK result per instance for 30 s and fails open on non-billing errors. Together with `bulkMessaging.js` sending `CONCURRENCY` messages in parallel, a campaign can overspend an empty wallet.
   *Design:* reservations (holds) taken before the send.
9. **Twilio, SendGrid and Anthropic credentials** are per agency, per sub-account, or a legacy platform default (`lib/credentialsStore.js`). Usage is still charged to the wallet as if the platform paid the provider.
   *Design:* every usage event carries `provider_account_mode` (platform-managed or BYO), and pricing depends on it.

---

## 1. Principles

**P1. Money is an integer plus a currency, never a float.** There are two scales, both integers:

- `*_minor`: ISO 4217 minor units (cents, paise). Used for prices, invoices, payments, refunds and top-ups.
- `*_micros`: millionths of the major unit (1 USD = 1,000,000 micros, so 1 cent = 10,000 micros). Used for wallet balances, rate cards and usage, because an SMS costs fractions of a cent. This keeps today's `balance_micros` and rate card scale.

Every amount travels with `currency` (lowercase ISO, `"usd"` or `"inr"`). Percentages are integer **basis points** (`markup_bps: 2500` = 25%, `tax_rate_bps: 1800` = 18%), never floats. Conversions happen only in `billing/money.js`:

- `minorToMicros` is exact.
- `microsToMinor` uses half-even rounding at the invoice-line level.
- Splits use largest-remainder allocation, so the parts always sum to the whole.
- `Number.isSafeInteger` is asserted at every boundary (2^53 micros is about 9 billion USD).

**P2. Clients never write financial data.** Every financial collection has `allow write: if false`. Only Cloud Functions (Admin SDK) write. Two derived collections are readable by clients (section 10.1). Everything else is read through callables.

**P3. The ledger is append-only.** `LedgerEntry` documents are created and never updated or deleted. A mistake is corrected with a reversing or adjusting entry that points at the original. Balances are caches of the ledger.

**P4. Every write that moves money has a deterministic idempotency key.**

- Document ids are derived from the business key: provider SID, invoice id plus attempt number, `originKey`.
- Writes use `create()`, so a replay fails fast instead of double-applying.
- Provider calls pass the same key as the provider-side idempotency key.

**P5. One source of truth per fact.**

| Fact | Owner (only writer) | Derived copies |
|---|---|---|
| What a tenant subscribes to and its payment state | `Subscription` (subscription engine) | `EntitlementSnapshot`, `Agency/SubAccount.billing_locked`, `TenantLock/*` |
| What a tenant may use | resolved from `Plan` + `Subscription` + `EntitlementOverride` + suspension flags | `EntitlementSnapshot` (cache, recomputed) |
| Money owed and held | `LedgerEntry` | `Wallet.balance_micros`, `UsageDaily`, `RevenueDaily`, `BillingAccount.credit_balance_minor` |
| What was consumed | `UsageEvent` | `UsageDaily`, `UsageMonthly`, `AIUsage` (telemetry only) |
| What a payment did | the provider (reconciled nightly) | `PaymentAttempt`, `Invoice.status` |
| How a tenant takes money | `PaymentConnection` | `PaySettings.stripe` and the `SubAccount.stripe_connect` mirror (display only) |
| Prices | `Plan.prices[]` and `RateCard` | price snapshots on `Subscription` and `UsageEvent` |

**P6. No network calls inside Firestore transactions.** State change and *intent* are written together, using an outbox (`BillingOutbox`) or a Cloud Task with a deterministic id. The side effect (provider charge, email) happens afterwards and is idempotent.

**P7. The core is pure and I/O is thin.** Money math, pricing, entitlement resolution, the state machine, tax and numbering format are pure functions with exhaustive unit tests. Firestore and provider code only loads inputs and persists outputs. This follows the existing `core.js` / `createBillingService({ db, provider, clock })` style.

**P8. Every money document carries its tenant keys.** That means `agency_id`, `sub_account_id` (nullable), `tenant_key` (`agency_<id>` or `sub_<id>`) and `book` where relevant. Queries are always scoped by a server-resolved tenant, never by a client-supplied id that has not passed `guard`.

**P9. Fail safe, with bounded exposure.**

- Outbound paid services fail **closed** on "restricted" and on "insufficient funds".
- Infrastructure errors fail open only within a bounded per-tenant budget (section 4.6), so a billing outage does not stop CRM work but cannot run up unlimited cost.
- Inbound usage is always recorded, even when it pushes a wallet negative.

**P10. Our engine is the system of record for levels 1 and 2; the provider is the payment rail.**
*Reason:* it is already built that way (off-session PaymentIntents). It is portable to Razorpay, and it keeps invoices, numbering, GST, wallets and dunning in one place.
Level 3 stays provider-native (Stripe Billing on the sub-account's own account), because the platform is not a party to that money.

---

## 2. Domain model

### 2.1 Parties and books

- **Platform** (the owner of this deployment). It has one ledger **book**: `platform`.
- **Agency**. Each agency has its own book, `agency:<agencyId>`, because money its sub-accounts pay is the agency's money, not the platform's.
- **Sub-account**. It has no book. Its wallet is a liability in its agency's book. Level 3 money (its own customers) is not booked by the platform at all.
- **End customer**. A contact of a sub-account who pays level 3 documents through signed links.
- **Upstream providers**. Twilio, SendGrid and Anthropic, for platform-managed usage. In BYO mode the agency or sub-account pays them directly.

### 2.2 Who owes whom

```mermaid
flowchart LR
  EC["End customer<br/>(contact of a sub-account)"]
  SA["Sub-account<br/>(agency's client)"]
  AG["Agency"]
  PL["Platform owner"]
  UP["Upstream providers<br/>Twilio / SendGrid / Anthropic"]
  PP["Payment providers<br/>Stripe / Razorpay"]

  EC -- "L3: Payments module invoices, links, subscriptions<br/>money lands in the SUB-ACCOUNT's connected account<br/>(platform is not a party)" --> SA
  SA -- "L2: SaaS plan + sub-account wallet top-ups + rebilled usage<br/>money lands in the AGENCY's connected account<br/>(agency is merchant of record)" --> AG
  AG -- "L1: platform plan + add-ons + agency wallet top-ups + usage at platform price<br/>money lands in the PLATFORM's provider account" --> PL
  PL -- "actual cost of platform-managed numbers / keys" --> UP
  AG -. "BYO credentials: agency pays provider directly,<br/>platform charges only a platform fee (often 0)" .-> UP
  PL -. "optional application fee on L2 charges" .- AG
  PP -. "rails for L1, L2, L3; payouts and fees reconciled nightly" .- PL
```

Who owes what to whom:

| Debtor -> creditor | What | Settled by | Ledger |
|---|---|---|---|
| Agency -> platform | subscription, add-ons, pause plan, usage at **platform price** | L1 invoices (card or mandate) and agency wallet debits | platform book (and an expense mirror in the agency book) |
| Platform -> agency | unused wallet credit (prepaid), customer credit balance | consumed by usage or applied to invoices; refundable per policy | `liability:wallet:agency:<id>`, `liability:credit:agency:<id>` |
| Sub-account -> agency | SaaS plan, setup fee, usage at **agency price** (rebilling) | L2 invoices on the agency's connected account, sub-account wallet debits | agency book |
| Agency -> sub-account | unused sub-account wallet credit | consumed by usage, refundable by the agency | `liability:wallet:sub:<id>` in the agency book |
| Platform -> upstream provider | actual cost of platform-managed usage | provider bills; posted as estimate, then finalized | `liability:provider_payable:<provider>` |
| End customer -> sub-account | level 3 sales | the sub-account's own provider account | **not in the ledger** (mirrored in `PayTransaction` only) |

### 2.3 Key domain decisions

- **D1. The agency is merchant of record for level 2 and is charged with direct charges on its connected account.**
  The sub-account's customer and payment methods live on the agency's account, using the `stripeAccount` header with Stripe Connect Standard, or Razorpay OAuth for partner apps.
  *Reason:* refunds, disputes and payouts belong to the agency. This matches Standard Connect, and it fixes observation 4.
  Today's destination charges (`transfer_data` + `on_behalf_of`, stripeProvider.js:76-77) are migrated in phase 8.
- **D2. Sub-account wallets are agency liabilities that the platform operates.** Top-ups are charged on the agency's connected account. Rebilling (and therefore a sub-account wallet) requires an active agency `PaymentConnection`.
  *Reason:* the platform must never hold an agency's client money.
- **D3. Level 3 stays outside the ledger.** `PayTransaction` remains a mirror of the sub-account's provider account.
  *Reason:* the platform has no obligation there, and booking it would create false liabilities.
- **D4. One currency per agency.** An agency picks USD or INR at signup. Its platform invoices, agency wallet, sub-account wallets, rate cards and SaaS plans all use that currency.
  *Reason:* no FX in the hot path or in margin reports. Cross-currency rebilling is deferred (`fx_rate` snapshot fields are reserved on `UsageEvent`).
- **D5. Suspension is an overlay, not a subscription status.** `Agency.status = "suspended"` (platform) and `SubAccount.lifecycle_status = "paused"` (agency) feed entitlement resolution. They do not change `Subscription.status`.
  *Reason:* today `recordChargeback` overwrites `status` and keeps `previous_status`, which loses dunning state.

### 2.4 Entity-relationship diagram

```mermaid
erDiagram
  AGENCY ||--o{ SUB_ACCOUNT : owns
  SUB_ACCOUNT ||--o{ END_CUSTOMER : "sells to (L3)"

  PLAN ||--o{ PRICE : "has (embedded)"
  PLAN }o--|| ISSUER : "issued by platform or agency"
  SUBSCRIPTION }o--|| PLAN : "subscribes to"
  SUBSCRIPTION }o--|| BILLING_ACCOUNT : "customer profile"
  SUBSCRIPTION ||--o{ INVOICE : generates
  SUBSCRIPTION ||--|| SUBSCRIPTION_SLOT : "one live per issuer and tenant"
  ENTITLEMENT_OVERRIDE }o--|| BILLING_ACCOUNT : adjusts
  ENTITLEMENT_SNAPSHOT ||--|| BILLING_ACCOUNT : "derived for tenant"

  BILLING_ACCOUNT ||--o{ PAYMENT_METHOD : stores
  BILLING_ACCOUNT ||--o| PAYMENT_CONNECTION : "collects through (agency, sub L3)"
  PAYMENT_METHOD }o--|| PAYMENT_CONNECTION : "lives on account of"

  INVOICE ||--o{ PAYMENT_ATTEMPT : "paid by"
  INVOICE ||--o{ CREDIT_NOTE : "corrected by"
  INVOICE }o--|| INVOICE_SEQUENCE : "numbered from"
  PAYMENT_ATTEMPT }o--o{ PROVIDER_EVENT : "confirmed by"

  WALLET ||--o{ WALLET_HOLD : "chunk reservations"
  WALLET ||--o{ LEDGER_ENTRY : "balance is cache of"
  USAGE_EVENT }o--|| WALLET : "agency side"
  USAGE_EVENT }o--o| WALLET : "sub-account side (rebilling)"
  USAGE_EVENT }o--|| RATE_CARD : "priced by (snapshot)"
  USAGE_EVENT ||--o| USAGE_REF : "unique provider ref"
  LEDGER_ENTRY }o--o{ USAGE_EVENT : "settles batch of"
  LEDGER_ENTRY }o--o| INVOICE : "books"

  WALLET {
    string id PK "w_ag_AGENCYID or w_sub_SUBID"
    string book "platform or agency:ID"
    string currency
    int balance_micros
    int reserved_micros
    int overdraft_limit_micros
    string state "ok low empty negative frozen"
  }
  USAGE_EVENT {
    string id PK "u_ + sha256(service|originKey)"
    string agency_id
    string sub_account_id
    string service
    int quantity
    int provider_cost_micros
    int price_to_agency_micros
    int client_charge_micros
    string status
  }
  LEDGER_ENTRY {
    string id PK "deterministic per source"
    string book
    string kind
    string currency
    array postings "account, debit or credit micros"
    array wallet_ids
  }
  SUBSCRIPTION {
    string id PK
    string issuer_key "platform or agency_ID"
    string tenant_key "agency_ID or sub_ID"
    string status
    timestamp next_action_at
    int version
  }
  INVOICE {
    string id PK
    string issuer_key
    string number "PFX/FY/SEQ, assigned at finalize"
    string currency
    int total_minor
    string status
  }
```

### 2.5 Collection catalogue

Status key: **new**, **kept**, **extended** (kept with new fields), **replaced** (kept read-only until retired), **retired**.

| Collection | Doc id | Writer | Purpose | Status |
|---|---|---|---|---|
| `BillingAccount` | `agency_<id>` / `sub_<id>` | billing profile service | Customer profile: provider customer refs per connection, billing details, tax ids, currency, default PM, `credit_balance_minor` cache. Subscription, wallet, rebilling and connect fields are removed after cut-over. | extended, then slimmed |
| `BillingPaymentMethod` | auto | profile service | brand, last4, expiry, `provider`, `connection_id`, `provider_ref`, `mandate{}`. Never a PAN. | extended |
| `PaymentConnection` | `<tenant_key>__collect` | connect flows | how a tenant collects money: provider, connected account ref, status, currency, capabilities | new (replaces `BillingAccount.stripe_connect`, `PaySettings.stripe`) |
| `PaymentConnectionSecret` | same id | connect flows | OAuth tokens (Razorpay), encrypted with `lib/tokenCrypto.js` | new |
| `Plan` | platform: `starter` / `unlimited` / `agency_pro` / add-on ids; agency: existing `SaasPlan` ids | plans service | shared schema for platform plans, agency SaaS plans and add-ons | new (replaces `core.PLANS`/`ADDONS` at runtime and `SaasPlan`) |
| `Subscription` | auto | subscription engine | level 1 and 2 subscriptions and dunning state | new (replaces subscription fields on `BillingAccount` and `SaasSubscription`) |
| `SubscriptionSlot` | `<issuer_key>__<tenant_key>` | engine | uniqueness: one live subscription per tenant per issuer | new |
| `EntitlementSnapshot` | `<tenant_key>` | entitlement resolver | derived access: modules, features, limits, services, state | new |
| `EntitlementOverride` | `<tenant_key>` | platform / agency admin callables | comp access, per-tenant limit overrides | new |
| `TenantCounter` | `<agencyId>`, `sub_<id>` | create/delete paths | O(1) counts for limits (`sub_accounts`, `users`) | new (replaces `SubAccountCreateLock`) |
| `BillingPolicy` | `platform`, `agency_<id>` | admin callables | dunning, proration, SaaS lifecycle (`auto_pause`, `allow_self_cancel`), wallet defaults | new (absorbs `BillingAccount.saas_settings`, `PaySettings.subscriptions`) |
| `Wallet` | `w_ag_<agencyId>`, `w_sub_<subId>` | ledger module only | cached balance, reserved amount, policy, state | new (replaces `BillingAccount.wallet`) |
| `WalletHold` | `h_<sha(walletId,originKey)>` | metering | chunk reservations for bulk senders and delegated allowances | new |
| `LedgerEntry` | deterministic per source (section 3.3) | ledger module only | double-entry journal | new |
| `UsageEvent` | `u_<sha256(service + "|" + originKey)>` | metering | one billable occurrence | new |
| `UsageRef` | `<provider>_<providerRef>` | metering | unique constraint on provider reference | new |
| `UsageAllowance` | `<tenant_key>_<YYYYMM>_<service>` | settlement | included quantities consumed | new |
| `RateCard` | see section 4.4 | admin callables | platform cost, platform price, agency price per service | new (replaces `core.RATE_CARD` at runtime and `rebilling` fields) |
| `Invoice` | auto | invoice service | level 1 and 2 invoices (tax-ready) | new (replaces `BillingInvoice` for new documents) |
| `CreditNote`, `Receipt` | auto | invoice service | corrections and payment receipts (receipt vouchers) | new |
| `InvoiceSequence` | `<issuer_key>__<series>__<fy>` | invoice service | gapless counters | new |
| `TaxProfile` | `<issuer_key>` | admin callables | GSTIN, state code, regime, FY start, default SAC, inclusive default | new |
| `PaymentAttempt` | `pa_<invoiceId>_<n>`, `pa_topup_<walletId>_<key>` | engine | one provider charge attempt and its state | new |
| `ProviderEvent` | `<provider>_<eventId>` | webhook ingest | raw verified events, processing state, dead letters | new (replaces `BillingWebhookEvent`, `PayWebhookEvent`) |
| `BillingOutbox` | deterministic per effect | engine transactions | side effects to perform after commit | new |
| `BillingEvent` | auto | services | domain event log (timeline UI, notifications, automation triggers) | kept |
| `BillingDispute` | `<provider>_<disputeId>` | webhook handlers | disputes for level 1 and 2 | extended |
| `UsageDaily`, `UsageMonthly`, `RevenueDaily` | section 11 | settlement and rollup jobs | reporting aggregates | new (replace `BillingUsage`) |
| `ReconciliationRun`, `ReconciliationIssue` | date / auto | reconcile jobs | nightly results | new |
| `BillingExport` | auto | export callable | async CSV/JSON export jobs | new |
| `BillingConfig` | `founding`, `providers`, `flags`, `platform_issuer` | platform admin | global config and feature flags | extended |
| `WalletTransaction` | auto | none after cut-over | legacy wallet history | replaced (read-only) |
| `BillingUsage` | `agency_<id>_<YYYYMM>` | none after cut-over | legacy monthly usage | retired (backfilled into `UsageMonthly`) |
| `BillingInvoice` | auto | none after cut-over | legacy invoices (numbers unchanged) | replaced (read-only) |
| `SaasPlan`, `SaasSubscription` | auto | none after cut-over | legacy SaaS mode | retired (migrated with the same ids) |
| `AIUsage` | auto | AI modules | token telemetry, not billing | kept |
| `Payment` | auto | none | legacy manual payments, read-only | kept |
| `Pay*`, `PaySettings` | as today | level 3 | Payments module | kept (adopts numbering, tax, ProviderEvent) |
| `TenantLock`, `RateLimits`, `AuditLog` | as today | as today | as today | kept (AuditLog extended) |

---

## 3. The ledger

### 3.1 Choice

We use **double-entry**, with one book per money-owning party: `platform` and `agency:<id>`.

- Each `LedgerEntry` belongs to exactly one book, and its postings sum to zero per currency.
- A flow that crosses books (for example, a sub-account's SMS touches the platform's revenue and the agency's revenue) produces **paired entries** linked by `link_id`.

*Reason:* each book can be trial-balanced, exported and isolated on its own. An agency's books never include another agency's accounts.

The alternative we rejected is a single-entry wallet transaction log (today's `WalletTransaction`). It cannot express agency cost against client revenue against platform cost, and it cannot be proven to balance.

### 3.2 Chart of accounts

Account ids are strings: `<type>:<name>[:<qualifier>...]`, scoped by the entry's `book`.

**Platform book (`platform`)**

| Account | Type | Meaning |
|---|---|---|
| `asset:cash:<provider>` | asset | clearing balance at Stripe or Razorpay (gross receipts minus refunds minus fees minus payouts) |
| `asset:bank` | asset | money paid out to the platform bank (from payout reconciliation) |
| `asset:cash:manual` | asset | bank transfers recorded by hand |
| `asset:ar:agency:<agencyId>` | asset | invoiced, not yet paid |
| `liability:wallet:agency:<agencyId>` | liability | agency prepaid wallet (backs `Wallet/w_ag_<id>`) |
| `liability:credit:agency:<agencyId>` | liability | customer credit balance (applied to invoices) |
| `liability:tax:<regime>:<component>` | liability | e.g. `liability:tax:in_gst:igst` |
| `liability:provider_payable:<provider>` | liability | owed to Twilio, SendGrid, Anthropic |
| `revenue:subscription`, `revenue:addon`, `revenue:setup_fee` | revenue | |
| `revenue:usage:<service>` | revenue | usage at platform price |
| `revenue:application_fee` | revenue | optional fee on level 2 charges |
| `contra:refunds`, `contra:disputes`, `contra:discounts` | contra-revenue | |
| `expense:provider_cost:<service>` | expense | actual upstream cost |
| `expense:payment_fees:<provider>` | expense | processor fees |
| `expense:goodwill`, `expense:bad_debt` | expense | manual credits, write-offs |
| `equity:opening_balance` | equity | migration opening balances |

**Agency book (`agency:<agencyId>`)**

| Account | Type | Meaning |
|---|---|---|
| `asset:cash:connected:<provider>` | asset | agency's connected account clearing |
| `asset:cash:manual` | asset | client paid the agency offline |
| `asset:prepaid:platform_wallet` | asset | mirror of the platform's `liability:wallet:agency:<id>` |
| `asset:ar:sub:<subId>` | asset | SaaS invoices not yet paid |
| `asset:external_cash` | asset | the agency's own money used to pay the platform |
| `liability:wallet:sub:<subId>` | liability | sub-account prepaid wallet (backs `Wallet/w_sub_<id>`) |
| `liability:credit:sub:<subId>` | liability | client credit balance |
| `liability:tax:<regime>:<component>` | liability | when the agency charges tax |
| `revenue:saas`, `revenue:setup_fee` | revenue | |
| `revenue:rebilling:<service>` | revenue | client charge for usage |
| `contra:refunds`, `contra:disputes` | contra-revenue | |
| `expense:platform_usage:<service>` | expense | usage at platform price (agency cost) |
| `expense:platform_subscription` | expense | what the agency pays the platform |
| `expense:payment_fees:<provider>` | expense | when known |
| `equity:opening_balance` | equity | migration |

### 3.3 Documents

**`LedgerEntry/{entryId}`** is immutable. Its id is deterministic, so a replay aborts at `create()`:

| Source | Entry id |
|---|---|
| usage settlement batch | `le_us_<book>_<walletId>_<batchSeq>` (`batchSeq` is the wallet's monotonically increasing settle counter, read inside the same transaction) |
| top-up | `le_tu_<paymentAttemptId>` |
| invoice finalize | `le_inv_<invoiceId>` |
| invoice payment | `le_pay_<paymentAttemptId>` |
| refund | `le_rf_<provider>_<refundRef>` |
| dispute | `le_dp_<provider>_<disputeId>_<phase>` |
| cost finalize | `le_cf_<usageEventId>` |
| manual adjustment | `le_adj_<auditId>` |
| reversal | `le_rev_<originalEntryId>_<n>` |
| opening balance | `le_open_<walletId>` |

```js
{
  book: "platform" | "agency:<agencyId>",
  kind: "usage_settlement" | "topup" | "auto_recharge" | "manual_topup" | "invoice" | "invoice_payment"
      | "credit_note" | "refund" | "dispute" | "dispute_reversal" | "cost_finalize" | "adjustment"
      | "reversal" | "opening_balance" | "payout" | "fee",
  currency: "usd" | "inr",
  postings: [ { account: "liability:wallet:agency:A1", side: "debit", amount_micros: 79000 }, ... ], // sum(debit) == sum(credit)
  wallet_ids: ["w_ag_A1"],              // wallets whose cached balance this entry changes (array-contains index)
  wallet_deltas: { "w_ag_A1": -79000 }, // the exact delta applied to Wallet.balance_micros in the same transaction
  agency_id: "A1", sub_account_id: "S9" | null, tenant_key: "sub_S9",
  source: { type: "usage_batch" | "invoice" | "payment_attempt" | "provider_event" | "audit", id: "...", event_ids: [] },
  link_id: "lnk_...",                   // pairs entries across books
  reversal_of: null | "<entryId>",
  actor: null | { uid, role },          // manual entries only
  memo: "SMS (outbound) x 12 events",
  effective_at: Timestamp, created_at: serverTimestamp(), day: "20261120" // UTC day
}
```

Postings stay at **micros** for every kind, including invoice entries (minor x 10,000 for 2-decimal currencies). That way one book has one unit. `money.js` owns the exponent table (USD/INR 2, JPY 0).

**`Wallet/{walletId}`** is the cached balance. It is written **only** in a transaction that also creates the `LedgerEntry` (or a reservation change):

```js
{
  owner: { type: "agency" | "sub_account", agency_id, sub_account_id },
  book: "platform" | "agency:<agencyId>",   // which book holds the liability
  account: "liability:wallet:agency:A1",
  currency: "inr",
  balance_micros: 125000000,               // = - sum(postings on `account`)   (liability: credit-normal)
  reserved_micros: 3400000,                // = sum(open reservations)
  overdraft_limit_micros: 0,               // credit line granted by the issuer; >= 0
  policy: {
    block_on_empty: true,                  // false = allow down to -overdraft_limit_micros (never unlimited)
    floor_rule: "half_recharge_threshold", // GHL: with auto-recharge, keep above threshold / 2 (today's walletBlocked)
    low_balance_threshold_micros: 10000000,
    auto_recharge: { enabled, threshold_micros, amount_minor, payment_method_id, backoff_until, failures },
    own_funds: true,                       // sub-account wallet funded by the client (rebilling); false = allowance only
    spend_cap_per_hour_micros: null        // runaway-workflow brake
  },
  state: "ok" | "low" | "empty" | "negative" | "frozen",
  settle_seq: 41, last_settled_at: Timestamp, version: 9312, updated_at: Timestamp
}
```

The available amount is:

```
available = balance_micros - reserved_micros + overdraft_limit_micros - floor_micros
```

**`WalletHold/{holdId}`** is used only for chunk reservations (section 3.6, tier 2) and delegated allowances (tier 3):

```js
{ wallet_id, amount_micros, consumed_micros, status: "open" | "closed" | "expired", origin_key, service,
  owner: "bulk:<bulkActionId>:<chunk>" | "allowance:w_sub_S9", expires_at, created_at, closed_at }
```

### 3.4 Posting recipes

These are pure builders in `billing/ledger/postings.js`. "Dr" is debit, "Cr" is credit, and all amounts are micros.

| Kind | Book | Postings | Wallet delta |
|---|---|---|---|
| Agency wallet top-up (card, net of tax; section 9.5) | platform | Dr `asset:cash:<prov>` gross; Cr `liability:wallet:agency:A` net; Cr `liability:tax:*` tax | `w_ag_A` += net |
| | agency A | Dr `asset:prepaid:platform_wallet` net; Dr `expense:tax_paid` (or input-credit asset) tax; Cr `asset:external_cash` gross | none |
| Sub-account wallet top-up (on the agency's connected account) | agency A | Dr `asset:cash:connected:<prov>` gross; Cr `liability:wallet:sub:S` net; Cr `liability:tax:*` tax | `w_sub_S` += net |
| Usage settlement, agency side (batch) | platform | Dr `liability:wallet:agency:A` sum(price_to_agency); Cr `revenue:usage:<svc>` per service. Dr `expense:provider_cost:<svc>` sum(estimated provider cost); Cr `liability:provider_payable:<prov>` (platform-managed events only) | `w_ag_A` -= sum(price_to_agency) |
| | agency A | Dr `expense:platform_usage:<svc>`; Cr `asset:prepaid:platform_wallet` | none (same wallet, other perspective) |
| Usage settlement, sub-account side (batch) | agency A | Dr `liability:wallet:sub:S` sum(client_charge); Cr `revenue:rebilling:<svc>` | `w_sub_S` -= sum(client_charge) |
| Cost finalize (actual cost arrives) | platform | Dr/Cr `expense:provider_cost:<svc>` vs `liability:provider_payable:<prov>` by (actual - estimate) | none |
| Invoice finalized (level 1) | platform | Dr `asset:ar:agency:A` total; Cr `revenue:subscription`/`addon`/`setup_fee` net; Cr `liability:tax:*`; Dr `liability:credit:agency:A` credit applied | none |
| | agency A | Dr `expense:platform_subscription`; Cr `asset:external_cash` | none |
| Invoice paid | platform | Dr `asset:cash:<prov>`; Cr `asset:ar:agency:A` | none |
| SaaS invoice finalized / paid (level 2) | agency A | Dr `asset:ar:sub:S`; Cr `revenue:saas` + tax. Then Dr `asset:cash:connected:<prov>`; Cr `asset:ar:sub:S` | none |
| Application fee (optional) | platform | Dr `asset:cash:<prov>`; Cr `revenue:application_fee` | none |
| Usage refund (goodwill or failed delivery policy) | per side | reversal of that event's share: Dr `revenue:*`; Cr `liability:wallet:*` | wallet += amount |
| Payment refund (invoice) | issuer book | Dr `contra:refunds` (+ Dr `liability:tax:*` via credit note); Cr `asset:cash:<prov>` | none |
| Wallet top-up refund | issuer book | Dr `liability:wallet:*`; Cr `asset:cash:<prov>` (only up to `available`, taken via authorize) | wallet -= amount |
| Dispute opened / lost / won | issuer book | Dr `contra:disputes` + Dr `expense:payment_fees`; Cr `asset:cash:<prov>`. Reversed if won. | none (policy may freeze the wallet) |
| Manual adjustment | issuer book | Dr `expense:goodwill`; Cr `liability:wallet:*` (credit), or the reverse (debit) | per sign |
| Payout reconciled | platform / agency | Dr `asset:bank`; Cr `asset:cash:<prov>`. Fees: Dr `expense:payment_fees`; Cr `asset:cash:<prov>` | none |
| Opening balance (migration) | issuer book | Dr `equity:opening_balance`; Cr `liability:wallet:*` | wallet = legacy balance |

`postEntry(tx, entry)` in `ledger/ledger.js` does the following:

1. Validates that each currency balances.
2. Validates that every account belongs to the entry's book and that every tenant-qualified account matches `entry.agency_id`. This is the tenant-isolation guard (section 10.3).
3. Validates that `wallet_deltas` equals the net posting on each wallet's account.
4. `tx.create()`s the entry.
5. `tx.update()`s each wallet with the delta.

It is the only code that may change `Wallet.balance_micros`.

### 3.5 How balances are derived and cached

- **Wallet accounts** have a real-time cache (`Wallet.balance_micros`), because they gate spending. Each cache is updated in the same transaction as its entries.
- **Nominal accounts** (revenue, expense, provider payable, cash clearing) have **no** running balance document. Writing one would make the platform's `revenue:usage:sms` document the hottest document in the system.
  - Real-time reporting values come from `UsageDaily` and `RevenueDaily` (section 11).
  - Exact balances come from summing `LedgerEntry` postings (nightly job and exports).
- **Customer credit** (`liability:credit:*`) is low-volume. `BillingAccount.credit_balance_minor` is a cache updated with its entries.
- **Invariants** are checked nightly (section 3.12) and alert on drift. They are never silently "fixed".

### 3.6 Deduction under concurrency

**Firestore budget we design for.**

- A sustained write rate of about 1 per second per document.
- A transaction holds at most 500 writes. Newer Firestore relaxes the write count, but we still budget 500 and 10 MiB, and keep transactions under about 200 writes and under 1 second.
- Admin SDK transactions retry on contention. They lock the documents they read, including query results (`tx.get(query)`).
- No network calls inside a transaction.

**The model is authorize, then capture, then settle.**

1. **Authorize (synchronous, before the provider call).**
   A transaction reads the paying wallet or wallets (agency, plus the sub-account when rebilled). It checks that `available >= estimate` on each, increments `reserved_micros`, and `create()`s `UsageEvent/{id}` with `status: "authorized"` and `reserved: { agency_micros, sub_micros }`.
   If the event already exists, the call is idempotent and returns it.
   The reservation lives on the usage event itself, so the per-event path needs no extra hold document.
2. **Capture (synchronous, after the provider call).**
   A transaction updates the event to `status: "captured"` with the provider ref, final quantity and the pricing snapshot, and `create()`s `UsageRef/{provider}_{ref}`.
   Capture does **not** touch the wallet document.
   Inbound or webhook-born events skip authorize: they are created directly as `captured` with `reserved = 0`.
3. **Settle (asynchronous, batched per wallet).**
   `walletSettle(walletId)` is a Cloud Task, deduplicated with task id `settle-<walletId>-<floor(now/5s)>`. A `billingSweeper` runs every 5 minutes as a backstop.
   One transaction does all of the following:
   - reads the wallet;
   - queries up to `SETTLE_BATCH = 150` events with `settle.<side> == "pending"` for that wallet, ordered by `recorded_at`;
   - reads the distinct chunk holds those events reference;
   - creates one or two `LedgerEntry` documents (one per book touched, postings aggregated per service, `source.event_ids` listing the events);
   - sets `balance -= sum(charge)` and `reserved -= sum(reserved)`;
   - updates hold `consumed_micros`;
   - flips each event's side to `"done"`;
   - increments `UsageDaily` and `UsageAllowance`.

   The worst case is about 1 + 150 + 2 + holds + rollups, which is roughly 170 writes.

The event's side status changes in the same transaction as the balance and the ledger, so **settlement is exactly-once by construction**. Correctness does not depend on a single settler: two concurrent settlers conflict on the wallet document, Firestore serializes them, and the loser re-reads and finds the events already done. The task id dedup only saves work.

`UsageEvent.settle` carries the per-side status:

```js
settle: { agency_wallet: "w_ag_A1", agency: "pending" | "done" | "n/a",
          sub_wallet: "w_sub_S9" | null, sub: "pending" | "done" | "n/a" }
```

The settler queries `where("settle.agency_wallet","==",W).where("settle.agency","==","pending").orderBy("recorded_at")`, or the `sub` equivalent. Both need composite indexes (appendix B).

**Hot-document strategy, in three tiers.**

| Tier | When | Writes to the wallet document |
|---|---|---|
| 1. Per-event authorize | interactive sends, inbound, AI replies, workflow steps; one wallet doing well under 1 authorize per second | one per event (authorize) plus one per settlement batch |
| 2. Chunk holds | `bulkMessaging.processBulkAction`, marketing campaigns, large workflow fan-outs | `openHold(wallet, estimate x chunkSize)` once per chunk (default 200 recipients). The single worker that owns the chunk draws down in memory and stamps each event with `hold_id` and its share. It calls `closeHold(holdId, drawn)` at the end. A crashed worker's hold expires after 15 minutes, and the sweeper releases the unused part. |
| 3. Delegated allowance (v2) | an agency wallet sustaining more than about 1 authorize per second across its sub-accounts (the fan-in hot spot). Enabled per agency when `wallet_contention_retries` crosses a threshold | The agency wallet grants each active sub-account wallet an allowance hold (`WalletHold` with `owner: "allowance:w_sub_S"`, sized max($5, 10 minutes of that sub-account's recent spend)). Sub-account authorizes then touch **only** the sub-account wallet document, consuming `allowance_remaining_micros` there. The agency wallet is written once per allowance refill. |

We chose **not to use sharded counters** for balances.
*Reason:* "check, then debit with a floor" would have to read every shard in each transaction (N contention points instead of 1), and a dry shard needs rebalancing. Holds give the same throughput while keeping one authoritative balance.

The core of `authorize`, as a sketch (Admin SDK):

```js
// billing/metering/metering.js
async function authorize({ subAccountId, service, estimate, originKey, holdId = null }) {
  const ctx = await resolvePayer(subAccountId);          // agency, wallets, provider mode, entitlement snapshot (cached)
  assertServiceAllowed(ctx.snapshot, service);           // locked / not in plan -> BillingError
  const price = pricing.priceEvent({ ...ctx.cards, service, ...estimate });   // pure
  const eventRef = db.doc(`UsageEvent/${ids.usageEventId(service, originKey)}`);
  return db.runTransaction(async (tx) => {
    const existing = await tx.get(eventRef);
    if (existing.exists) return existing.data();         // idempotent replay
    const walletRefs = ctx.payingWallets.map((w) => db.doc(`Wallet/${w}`));
    const wallets = await tx.getAll(...walletRefs);
    const need = { [ctx.agencyWallet]: price.price_to_agency_micros, [ctx.subWallet]: price.client_charge_micros };
    if (!holdId) for (const w of wallets) ledger.assertCanReserve(w.data(), need[w.id]);  // throws resource-exhausted
    if (!holdId) wallets.forEach((w) => tx.update(w.ref, {
      reserved_micros: FieldValue.increment(need[w.id]), version: FieldValue.increment(1) }));
    const ev = usageEvents.authorized({ ctx, service, estimate, price, originKey, holdId });
    tx.create(eventRef, ev);
    return ev;
  });
}
```

### 3.7 Reserve, then settle, when the cost is known only later

Twilio puts the real `price` on the Message or Call resource some minutes after completion. Status callbacks do not carry it.

**Decision: wallets are charged at the rate card price, which is deterministic at send time. Upstream actual cost only affects the platform's cost and margin postings.**
*Reason:* predictable prices for agencies and clients, an exact gate at authorize time, and no wallet re-debits.

For services whose price is configured as `cost_plus` (for example international calls at Twilio cost + 20%), the event is priced from the estimate and finalized later:

1. **Authorize** reserves `estimate x (1 + reserve_buffer_bps)`, default buffer 20%.
   For calls, the estimate is `rate_per_min x min(available / rate_per_min, 240)` minutes, and the voice code sets TwiML `<Dial timeLimit>` to the minutes the wallet can afford. This replaces today's "no calls when empty" only check in `twilioVoice.js:33`.
2. **Capture** prices the event at the estimate and sets `cost_status: "estimated"`.
3. **`usageCostFinalize`** is a Cloud Task with id `cf-<eventId>`, scheduled 15 minutes after capture. It retries with backoff up to 24 hours.
   - It fetches `messages(sid)` or `calls(sid)` with the credentials that sent it (platform or BYO) and reads `price` and `price_unit`.
   - In one transaction it sets `provider_cost_micros`, `cost_status: "final"`, and creates `LedgerEntry le_cf_<eventId>` for (actual - estimate) on cost and payable.
   - For `cost_plus` services, it also creates a **wallet adjustment entry**: the difference in client charge and in price to agency, reusing the settlement posting recipes with `kind: "cost_finalize"`.
   - It increments the `UsageDaily` deltas.
4. If no price arrives within 24 hours, the event is finalized at the estimate with `cost_status: "estimated_final"`. Nightly usage reconciliation (section 8.6) reports the drift.

### 3.8 Refunds, adjustments and reversals

- **Never edit and never delete.** A correction is a new entry. A full reversal mirrors every posting (`le_rev_<id>_<n>`, `reversal_of`). A partial correction is an `adjustment` entry with a reason.
- **Usage refund** (policy: Twilio reports the message `failed` with price 0, or the agency issues goodwill to a client) uses `metering.refundUsage(eventId, { side, amount_micros?, reason })`. It reverses that event's share of the batch posting and credits the wallet. `UsageEvent.refunded_micros` accumulates, and refunds beyond the charge are refused.
- **Payment refunds** go through the provider first (outbox effect `refund`). The ledger entry is posted when the normalized `refund.succeeded` arrives, keyed by refund ref. The synchronous response and the webhook converge on the same id.
- **Manual wallet adjustments**:
  - The platform adjusts agency wallets; the agency owner adjusts its sub-account wallets.
  - Every adjustment needs a reason and is written to `AuditLog`.
  - A platform adjustment above `BillingConfig/flags.adjust_approval_threshold_micros` requires a second platform admin to approve it (`AdjustmentRequest` stored in `BillingOutbox` with `status: "awaiting_approval"`).
  - The sandbox `grant_credit` (api.js:227) becomes an adjustment against `expense:goodwill`, still test-mode only.
- **Wallet top-up refunds** are allowed only up to the current `available` amount. They are taken through `authorize` semantics first, so the money cannot be spent and refunded at the same time.

### 3.9 Negative-balance policy

- **Outbound or optional usage** requires a successful authorize. Without one, the send is refused with today's user-facing messages (service.js:1024/1029).
- **Inbound and after-the-fact usage** (inbound SMS and calls, recording minutes, cost_plus finalization, over-capture beyond a hold) is **always recorded**. It may take the balance below zero, down to and past `-overdraft_limit_micros`, because the service was already consumed.
- When a wallet goes negative, or its available amount drops below zero, these happen:
  1. `state` becomes `negative` or `empty`, and the `EntitlementSnapshot.services` map blocks outbound metered services.
  2. Auto-recharge is attempted, and the recharge first pays off the negative part.
  3. Low-balance notifications fire once per state entry.
- **Who absorbs the loss.** A sub-account that stays negative beyond `BillingPolicy.negative_grace_days` (default 7) triggers an agency notification. The agency absorbs it, because its own wallet already paid the platform. An agency wallet that stays negative feeds the agency's dunning (section 6.6).
- **No unlimited overdraft.** `block_on_empty: false` means "allow down to `-overdraft_limit_micros`", and only the issuer sets the limit: the platform for agencies, the agency for its sub-accounts.

### 3.10 Auto-recharge and low-balance alerts

- **Trigger.** Settlement or authorize sees `available < threshold`. It enqueues `walletAutoRecharge` with task id `ar-<walletId>-<floor(now/10min)>`.
- **Charge.**
  - `PaymentAttempt pa_topup_<walletId>_<n>` is created.
  - `provider.chargeOffSession` is called with idempotency key equal to the attempt id, on the right account: platform for agency wallets, the agency's connected account for sub-account wallets.
  - On `succeeded`, the `auto_recharge` ledger entry and the receipt are written.
  - On `processing` (UPI AutoPay, 3DS), the wallet stays gated until the webhook arrives.
- **Failure backoff.** Retries at 10 minutes, 1 hour, 6 hours and 24 hours, with a notification each time. After 4 failures auto-recharge is disabled and the owner is alerted. This replaces today's single 10-minute back-off (service.js:944).
- **Manual top-up.**
  - Card top-ups use a hosted checkout or saved PM, with the same attempt flow.
  - Bank transfers are recorded by the issuer admin with `recordManualTopUp({ walletId, amount_minor, reference })`. This writes a `manual_topup` entry and a receipt.

### 3.11 Reconciling with provider payouts

Nightly `billingReconcile` runs the payouts step:

1. **List payouts** for the platform account per provider:
   - Stripe: `payouts.list` plus `balanceTransactions.list({ payout })`.
   - Razorpay: the Settlements API and settlement recon.
   Agency connected accounts are listed only for agencies that turn on books sync.
2. **Match each balance transaction** to a `PaymentAttempt` or refund by provider ref.
   - Post `le_po_<payoutId>` (Dr `asset:bank`; Cr `asset:cash:<prov>`).
   - Post fees (Dr `expense:payment_fees`; Cr `asset:cash:<prov>`).
   - Create a `ReconciliationIssue` for any balance transaction with no matching attempt.
3. **Compare the clearing account.** The sum of `asset:cash:<prov>` postings must equal the provider's reported balance (available + pending). A mismatch beyond 0 creates an issue.

### 3.12 Ledger invariants (nightly, alert on failure)

1. For each book and currency, the sum of postings is 0 (trial balance). This is incremental: sum the entries of the day and compare the running totals stored in `ReconciliationRun`.
2. For each wallet, `balance_micros` equals the net of `wallet_deltas` over its entries. The check is full for wallets touched that day and sampled for others.
3. For each wallet, `reserved_micros` equals the sum of reservations of `authorized` and `captured`-but-unsettled events plus open hold remainders.
4. No `UsageEvent` stays `captured` with a pending side for more than 30 minutes. Otherwise re-enqueue and alert.
5. Each `Invoice` with status `paid` has `amount_paid_minor` equal to the sum of its succeeded attempts minus refunds.

---

## 4. Metering pipeline

### 4.1 API (`functions/src/billing/metering/metering.js`)

```js
// Pre-flight, cheap, cached (30 s, OK results only, like hooks.js today): no reservation.
preflight({ subAccountId, service }) -> { allowed, reason?, message? }

// Reserve before calling the provider. Idempotent on (service, originKey).
authorize({ subAccountId, service, estimate: { quantity, destination?, minutes? }, originKey, holdId? })
  -> { eventId, reserved: { agency_micros, sub_micros }, unit_price_micros, call_time_limit_s? }   // throws BillingError

// Record after the provider accepted it (or from a webhook for inbound). Idempotent on eventId and on UsageRef.
recordUsage({ subAccountId, service, quantity, originKey, provider: { name, ref, account_mode }, occurredAt,
              holdId?, costHint?: { provider_cost_micros }, meta? })
  -> { eventId, status: "captured" | "duplicate" }

release(eventId, { reason })            // provider call failed: authorized -> voided, reservation returned
openHold({ walletIds, amount, originKey, ttlMs }) / closeHold(holdId, { drawn })   // tier 2
finalizeCost(eventId, { provider_cost_micros, currency, quantity? })               // section 3.7
refundUsage(eventId, { side, amount_micros?, reason, actor })
```

`hooks.js` keeps its exports for existing callers:

- `checkCanSend` calls `preflight`.
- `record*` calls `recordUsage` with today's keys.
- `chargePremiumAction` calls `authorize` and then `recordUsage`.

Call sites move to `authorize`/`recordUsage` one service at a time (section 4.7).

### 4.2 `UsageEvent/{eventId}`

The id is `u_<hex(sha256(service + "|" + originKey)).slice(0, 40)>`. `originKey` is chosen as follows:

- **Provider-born events** (inbound, webhooks): `<provider>:<ref>`, for example `twilio:SM123`.
- **Outbound events**: the sender's stable logical key, for example:
  - `sms:<activityId>`
  - `bulk:<bulkActionId>:<recipientId>`
  - `wf:<runId>:<nodeId>:<jump>`
  - `cmp:<campaignId>:<recipientId>`
  - `ai:<anthropicResponseId>`

  The provider ref is attached at capture and made unique by `UsageRef`.

```js
{
  agency_id: "A1", sub_account_id: "S9", tenant_key: "sub_S9",
  service: "sms_outbound", sub_service: null,           // e.g. whatsapp "marketing" | "utility" (template category)
  direction: "outbound" | "inbound" | null,
  quantity: 2, unit: "segment", quantity_breakdown: { input_tokens: 0 }, // AI tokens etc.
  destination: { country: "IN" } | null,
  occurred_at: Timestamp, recorded_at: serverTimestamp(), day: "20261120",
  provider: { name: "twilio", ref: "SM...", account_mode: "platform_managed" | "agency_byo" | "sub_byo",
              credential_key: "agency_default:A1" },
  currency: "inr",
  provider_cost_micros: 1650000, cost_status: "estimated" | "final" | "estimated_final" | "not_applicable",
  price_to_agency_micros: 2500000,                       // agency's cost (platform price); 0 when BYO and no platform fee
  client_charge_micros: 3125000 | null,                  // null = not rebilled
  markup: { mode: "markup_pct", bps: 2500 } | { mode: "fixed", unit_price_micros } | { mode: "at_cost" } | null,
  included_quantity_applied: 0,
  agency_margin_micros: 625000 | null,                   // client_charge - price_to_agency
  platform_margin_micros: 850000,                        // price_to_agency - provider_cost
  pricing: { platform_card: "rc_platform_price_inr@v7", agency_card: "rc_agency_A1@v3", rule_ids: [...] },
  reserved: { agency_micros: 2500000, sub_micros: 3125000 }, hold_id: null,
  settle: { agency_wallet: "w_ag_A1", agency: "pending", sub_wallet: "w_sub_S9", sub: "pending" },
  status: "authorized" | "captured" | "settled" | "voided" | "expired",
  refunded_micros: { agency: 0, sub: 0 },
  origin: { type: "manual" | "workflow" | "campaign" | "bulk" | "ai_agent" | "inbound" | "system", id: "...", key: "<originKey>" },
  authorized_mode: "reserved" | "hold" | "fail_open" | "none",
  fx: null,                                              // reserved for cross-currency (D4)
  meta: { activity_id, automation_id, ai_usage_id },     // small, no message bodies
  legacy: false, shadow: false
}
```

### 4.3 Billable services

`metering/services.js` is the catalogue. It is pure data plus key builders.

| Service | Unit | Quantity source | Idempotency (originKey / UsageRef) | Cost known | Pre-flight / authorize at | Record at |
|---|---|---|---|---|---|---|
| `sms_outbound` | segment | `core.smsSegments(body)`; corrected by `NumSegments` on callback | `sms:<activityId or requestId>` / `twilio_<MessageSid>` | later (Message.price) | `twilioMessaging.js:99` (`deliverSms`) | `twilioMessaging.js:188`; backstop `smsWebhooks.js` `smsStatusCallback` |
| `mms_outbound` | message | media count > 0 | same | later | same | same |
| `whatsapp_outbound` | message (category in `sub_service`) | 1 | same | later | same | same |
| `sms_inbound`, `mms_inbound`, `whatsapp_inbound` | segment / message | inbound body | `twilio:<MessageSid>` (today's `in:<sid>` mapped on backfill) | later | none (cannot refuse) | `smsWebhooks.js:220` |
| `call_outbound` | minute (ceil per leg) | `DialCallDuration` | `call:<parent CallSid>` / `twilio_<child CallSid>` | later (Call.price) | `twilioVoice.js:33`, with `timeLimit` | `voiceWebhooks.js:257` |
| `call_inbound` | minute | `DialCallDuration` | `twilio:<CallSid>` | later | none | `voiceWebhooks.js:443`; voicemail `voiceWebhooks.js:515` (`vm_<CallSid>`) |
| `call_recording` | minute | `RecordingDuration` | `twilio:<RecordingSid>` | rate card | `recordings.js:273` (module check only) | `recordings.js:116`, `voiceWebhooks.js:516` |
| `call_transcription` | minute | transcript duration | `twilio:<TranscriptionSid>` or `ai:<responseId>` | rate card | before requesting a transcript | transcription callback |
| `email` | email (recipient) | `recipientList.length` | `email:<requestKey>` / `sendgrid_<x-message-id>` | rate card | `email.js:152`; `marketing.js:161-164` | `email.js:179`; `marketing.js:186` |
| `ai_agent`, `ai_workflow` | message (v1), tokens (v2: `quantity_breakdown`) | `response.usage` | `ai:<response.id>` | immediate (tokens x model price) | `growth/aiAgents.js:57,378`; `automation/actions/ai.js:55` | `aiAgents.js:395` (+ `AIUsage` at :259 stays telemetry); `automation/actions/ai.js:87` |
| `workflow_premium` | execution | 1 | `wf:<runId>:<nodeId>:<jump>` (today's `meterKey`) | rate card | `automation/actions/webhooks.js:201` (authorize + record, replacing `chargePremiumAction`) | same |
| `phone_number` | number-month | 1 per active number | `num:<PhoneNumberSid>:<YYYYMM>` | rate card / Twilio price | before purchase (future platform-managed numbers; `twilioNumbers.js` only lists BYO numbers today) | `numberRentalJob` (monthly) |

`provider.account_mode` is decided by where the credentials came from (`lib/credentialsStore.js`):

- `agency_default:<id>`, or a sub-account doc with its own SID, is BYO.
- A platform-managed subaccount (future LC-Phone-style provisioning) is `platform_managed`.

Pricing depends on the mode. BYO uses the platform's `byo_fee` rule, default 0, and no provider cost is posted in the platform book. Agency-to-client rebilling still applies.

### 4.4 Rate cards and resolution

```js
RateCard/{rateCardId}   // ids: "platform_cost_<cur>", "platform_price_<cur>", "platform_price_<cur>_plan_<planId>",
                        //      "platform_price_<cur>_agency_<agencyId>", "agency_<agencyId>",
                        //      "agency_<agencyId>_plan_<planId>", "agency_<agencyId>_sub_<subId>"
{
  kind: "platform_cost" | "platform_price" | "agency_price",
  owner: { type: "platform" } | { type: "agency", agency_id },
  applies_to: { plan_id?: "...", agency_id?: "...", sub_account_id?: "..." },
  currency: "usd" | "inr", version: 7, status: "active", effective_from: Timestamp,
  services: {
    sms_outbound: {
      mode: "fixed" | "markup_pct" | "at_cost" | "cost_plus" | "free" | "disabled",
      unit_price_micros: 7900,                           // fixed
      markup_bps: 2500,                                  // markup_pct / cost_plus
      by_destination: { "US": { unit_price_micros: 7900 }, "IN": { unit_price_micros: 2500 }, "*": { mode: "cost_plus", markup_bps: 2000 } },
      byo_fee_micros: 0,                                 // platform fee when the agency uses its own credentials
      included_quantity_per_period: 0,                   // plan allowances
      min_charge_micros: 0
    }
  }
}
```

**Resolution** (pure, `metering/pricing.js`). The first match wins **per service**:

1. **Platform price to the agency** (`price_to_agency`): `platform_price_<cur>_agency_<A>`, then `platform_price_<cur>_plan_<agencyPlan>`, then `platform_price_<cur>`, then `core.RATE_CARD` (USD only, fallback during migration).
2. **Agency price to the sub-account** (`client_charge`), only when the agency has the `rebilling` feature and an active `PaymentConnection`: `agency_<A>_sub_<S>`, then `agency_<A>_plan_<saasPlan>`, then `agency_<A>`. If none matches, the sub-account is not rebilled (`client_charge = null`, agency wallet only).
3. **Plan caps** are applied at resolution, not only at save time. Any mode other than `at_cost`/`free` needs `features.rebilling_markup`. If the agency downgrades, its markup rules silently resolve to `at_cost`. This keeps today's GHL rule from service.js:1369.

**Markup modes** (all integer math, half-even rounding to micros):

| Mode | Charge |
|---|---|
| `at_cost` | base |
| `markup_pct` | base x (10000 + bps) / 10000 |
| `fixed` | unit_price x quantity (independent of base) |
| `cost_plus` | provider actual cost x (10000 + bps) / 10000; platform level only; needs section 3.7 |
| `free` | 0 |
| `disabled` | authorize throws `permission-denied` ("not in plan") |

Here `base` is `price_to_agency` for the agency card and the upstream cost for the platform card.

**Snapshotting.** The rule ids and versions used are written to `UsageEvent.pricing`. Changing a rate card never rewrites history. Rate cards are cached in memory per instance for 60 seconds, keyed by `id@version`.

**Included quantities.** During settlement, the sub-account side consumes `UsageAllowance/{tenant}_{YYYYMM}_{service}` before charging. The settler is the single writer for that wallet, so there is no contention. `included_quantity_applied` is recorded on the event.

### 4.5 Real-time versus batched charging

- **Gating is real-time** through reservations: authorize and holds.
- **Balance debit is near-real-time**, typically within 5 seconds, through batched settlement. The UI shows `balance` and "pending" (= `reserved`).
- **No postpaid usage invoices in v1.** Wallets are prepaid. An issuer that wants postpaid sets an `overdraft_limit` (credit line), and a monthly **wallet statement** invoice (generated from `UsageDaily`) bills the negative balance. Both use the same pipeline.

### 4.6 What happens on failure at each step

| Step | Failure | Behaviour |
|---|---|---|
| preflight | tenant restricted, service not in plan, wallet state empty | throw `BillingError` and the send is refused (existing messages) |
| authorize | insufficient available | `resource-exhausted`; enqueue auto-recharge if enabled; send refused |
| authorize | Firestore or infrastructure error | Fail open within a per-instance, per-tenant budget (default 20 events or $2 per 10 minutes). The event is later captured with `authorized_mode: "fail_open"` (may go negative). Beyond the budget, fail closed. An alert fires. |
| provider call | rejected or timed out | `release(eventId)`: reservation returned, event `voided` |
| capture (`recordUsage`) | error after the provider accepted | Retry inline 3 times with jitter, then enqueue `usageRecordRetry` (Cloud Task, retries up to 24 hours). Backstops: the status callback (`smsStatusCallback`, voice and recording callbacks) calls `recordUsage` with the same provider ref, and nightly provider reconciliation (section 8.6). **Never fail the user's send at this point.** |
| capture | duplicate | `UsageRef` already exists: link and return `duplicate`; no second charge |
| authorized event never captured | crash between provider call and capture | `expires_at` (15 minutes; calls: time limit + 15 minutes). The sweeper voids it, and the reservation is returned. If the provider did send it, the backstops capture it under the provider ref. |
| settle | transaction aborted or function crash | Nothing partial is applied; the task retries. Events stay `captured`, so the balance stays conservative (reservations still held). |
| cost finalize | provider price unavailable | Retry up to 24 hours, then `estimated_final` |
| auto-recharge | card declined | backoff, notify, disable after 4 failures (section 3.10) |

### 4.7 Moving existing call sites onto the pipeline

| File:line (today) | Today | Target |
|---|---|---|
| `twilioMessaging.js:99` | `checkCanSend(accountId)` | `const a = await metering.authorize({ subAccountId, service, estimate: { quantity: smsSegments(body), destination }, originKey: opts.originKey or "sms:" + requestId, holdId: opts.holdId })` |
| `twilioMessaging.js:188` | `recordSms(...)` | `metering.recordUsage({ ..., provider: { name: "twilio", ref: result.sid, account_mode } })`; on a Twilio error before this point, `metering.release(a.eventId)` |
| `bulkMessaging.js:322-343` | parallel `deliverSms` per chunk | `openHold` per chunk, pass `holdId` and `originKey: "bulk:<id>:<recipient>"`, `closeHold` at chunk end |
| `smsWebhooks.js:220` | `recordInboundSms` | `recordUsage({ service: "sms_inbound", originKey: "twilio:" + sid })` |
| `smsWebhooks.js:254` (`smsStatusCallback`) | delivery status only | backstop `recordUsage` with the same provider ref (needs `sub_account_id` and `activity_id` from the Activity it already loads); enqueue `usageCostFinalize`; `failed`/`undelivered` with price 0 triggers `refundUsage` per policy |
| `twilioVoice.js:33` | `checkCanSend` | `authorize({ service: "call_outbound", estimate: { minutes } })`, then TwiML `<Dial timeLimit={a.call_time_limit_s}>` |
| `voiceWebhooks.js:257, 443, 515-516` | `recordCall`, `recordCallRecording` | `recordUsage` with `CallSid` / `RecordingSid`; finalize cost |
| `recordings.js:116` | `recordCallRecording` | `recordUsage({ service: "call_recording", originKey: "twilio:" + RecordingSid })` |
| `email.js:152, 179` | `checkCanSend`, then `recordEmail(count, x-message-id)` | `authorize({ service: "email", estimate: { quantity: recipients } , originKey })` then `recordUsage({ provider: { name: "sendgrid", ref: xMessageId } })` |
| `marketing.js:161-186` | per-recipient check and record | chunk hold per send batch, `recordUsage` per message |
| `growth/aiAgents.js:57-58, 378, 395` | `checkCanSend`, `recordAiMessage` | `authorize({ service: "ai_agent" })` before the model call, `recordUsage({ originKey: "ai:" + response.id, quantity_breakdown: usage })`. `AIUsage` stays telemetry, with `meta.ai_usage_id` linking them. |
| `automation/actions/ai.js:82-87` | `AIUsage.add` + `recordAiMessage` | same as above, `service: "ai_workflow"` |
| `automation/actions/webhooks.js:201` | `chargePremiumAction(sub, meterKey)` | `authorize({ service: "workflow_premium", originKey: meterKey })` before executing the step, `recordUsage` after it, `release` on step failure |
| `automation/runner.js:423` | `checkNotLocked` | `entitlements.assertNotRestricted(tenant)` (snapshot read; no wallet) |

### 4.8 Sequence: an outbound SMS

```mermaid
sequenceDiagram
  autonumber
  participant S as deliverSms (twilioMessaging.js)
  participant M as metering
  participant FS as Firestore (Wallet, UsageEvent, UsageRef)
  participant T as Twilio
  participant Q as Cloud Tasks
  participant ST as walletSettle
  S->>M: authorize(sub, sms_outbound, 2 segments, originKey)
  M->>FS: tx: read Wallet w_ag_A, w_sub_S; check available; reserved += est; create UsageEvent (authorized)
  M-->>S: eventId
  S->>T: messages.create(...)
  T-->>S: MessageSid
  S->>M: recordUsage(eventId, sid, segments)
  M->>FS: tx: event captured + pricing snapshot; create UsageRef/twilio_SID
  M->>Q: enqueue settle tasks for w_ag_A and w_sub_S (5 s dedup bucket) and cost finalize (+15 min)
  Q->>ST: walletSettle(w_ag_A)
  ST->>FS: tx: up to 150 pending events: LedgerEntry (platform book + agency mirror), balance minus, reserved minus, UsageDaily plus, settle.agency done
  Q->>ST: walletSettle(w_sub_S)
  ST->>FS: tx: LedgerEntry (agency book), w_sub_S balance minus, settle.sub done
```

---

## 5. Plans and entitlements

### 5.1 One plan schema for platform plans, agency SaaS plans and add-ons

```js
Plan/{planId}
{
  issuer: { type: "platform" } | { type: "agency", agency_id: "A1" },
  issuer_key: "platform" | "agency_A1",
  audience: "agency" | "sub_account",
  kind: "base" | "addon" | "pause",
  name, description, status: "active" | "archived", version: 3, sort: 10,
  prices: [ {                                   // a price is immutable once a subscription uses it; edits append a new price
    price_id: "pr_unl_m_usd_v2", currency: "usd", interval: "month" | "year", interval_count: 1,
    amount_minor: 29700, setup_fee_minor: 0, trial_days: 14, tax_behavior: "exclusive" | "inclusive",
    active: true, provider_refs: { stripe: null, razorpay: null }   // only for provider_schedule collection (section 7)
  } ],
  entitlements: {
    modules: { conversations: true, calendars: true, ai_agents: false, ... },   // core.MODULES keys
    features: { white_label: true, api_access: true, saas_mode: false, snapshots: true,
                rebilling: true, rebilling_markup: false, workflow_premium: false, conversation_ai: false, priority_support: false },
    limits: { sub_accounts: -1, users: -1, contacts: -1 }                         // -1 = unlimited
  },
  usage: { rate_card_id: "platform_price_usd_plan_unlimited" | null, included: { email: 0 } },
  saas: { allow_self_cancel: null, allow_self_plan_change: null },   // per-plan override of BillingPolicy (agency plans)
  legacy_ids: { core_plan_id: "unlimited" } | { saas_plan_id: "<same id>" },
  created_at, updated_at, updated_by
}
```

- Platform plans keep their ids (`starter`, `unlimited`, `agency_pro`), so existing `BillingAccount.plan_id` values resolve unchanged.
- Add-ons are `kind: "addon"` plans (`workflow_premium`, `conversation_ai`). They carry the `ADDON_UNLOCKS` data from `core.js:273` as entitlements.
- Agency SaaS plans keep their `SaasPlan` document ids. `SaasPlan.features` (SAAS_FEATURES toggles) are converted to modules with `core.SAAS_FEATURE_MODULES`.

### 5.2 Entitlement resolution

This is a pure function in `billing/plans/entitlements.js` that generalizes `core.accessFor` and `core.subAccountAccess`:

```
agency(A)      = basePlan(A.subscription) ∪ addons(A.subscription) ⊕ override(platform → A)
                 then gated by: Subscription state (section 6), Agency.status suspension, Wallet state per service
subAccount(S)  = agency(A) ∩ (saasPlan(S) if S is a SaaS client else ALL) ⊕ override(agency → S, clipped to agency(A)) ⊕ override(platform → S)
                 then gated by: agency restriction (always wins), S's own SaaS Subscription state + BillingPolicy.auto_pause,
                 SubAccount.lifecycle_status (paused / pending_deletion), sub-account Wallet state per service
```

- `∪` merges `true` values and takes the maximum of limits (-1 counts as the maximum).
- `∩` keeps only `true` values that are in both, and takes the minimum of limits.
- `⊕` means the override's explicit keys replace the computed ones.
- An agency override is clipped to the agency's own entitlements, so an agency can never grant more than it has.
- Platform overrides may exceed a plan (comp accounts).

`state`, `lock_reason`, `grace_days_left` and `deletion_at` keep today's semantics and strings (`setup_required`, `payment_failed`, `saas_payment_failed`, `agency_inactive`, ...). The lock screen copy and `AccountLockScreen.jsx` therefore keep working.

### 5.3 `EntitlementSnapshot/{tenantKey}` (derived cache)

```js
{
  tenant: { type: "agency" | "sub_account", agency_id, sub_account_id }, tenant_key,
  state: "ok" | "grace" | "canceling" | "setup_required" | "restricted", lock_reason: null | "...",
  plan: { id, name, issuer_key }, addons: ["conversation_ai"],
  modules: {...}, features: {...}, limits: { sub_accounts: 3, users: -1, contacts: -1 },
  usage: { sub_accounts: 2, users: 7 },                         // from TenantCounter
  services: { sms: "allowed" | "wallet_empty" | "restricted" | "not_in_plan", email: ..., calls: ..., ai: ..., workflow_premium: ... },
  wallet: { state: "ok" | "low" | "empty" | "negative", currency },   // coarse: changes only on state transitions
  trial_days_left, grace_days_left, deletion_at, valid_until: Timestamp | null,   // next time-based change (grace end, trial end)
  sources: { subscription_id, subscription_version, plan_version, override_version, agency_snapshot_version, wallet_state },
  computed_at: Timestamp, version: 57
}
```

- **Recompute triggers** (`plans/snapshot.js`). Firestore `onDocumentWritten` on `Subscription`, `EntitlementOverride`, `Agency` (status), `SubAccount` (`lifecycle_status`, `agency_id`), `Wallet` (only when `state` changes) and `TenantCounter`.
- **Fan-out.** A changed `Plan`, or a changed agency snapshot, enqueues `entitlementRefresh` tasks for its subscribers or sub-accounts in pages of 200.
- **Time-based changes.** `subscriptionScheduler` recomputes snapshots whose `valid_until <= now`. This replaces "time alone can lock an account" in `tick()` (service.js:830).
- **Derived mirrors.** `billingLockMirror` and `lockMarkers.js` are driven from `snapshot.state === "restricted"`, giving one input instead of three code paths.

### 5.4 Server enforcement helper and client hook

```js
// functions/src/billing/plans/enforce.js
await entitlements.assert({ tenantKey, module?: "memberships", feature?: "api_access",
                            service?: "sms", notRestricted?: true, label })   // throws BillingError (existing codes/messages)
await entitlements.withinLimit(agencyId, "sub_accounts", +1, async (tx) => { /* create inside the same tx */ })
```

- Reads the snapshot with a 30-second in-memory cache of OK results, as `hooks.js` does today.
- If the snapshot is missing or older than `valid_until`, it recomputes inline and writes it back.
- `hooks.checkModule`, `checkLimit` and `checkNotLocked` and `service.assertFeature` / `assertSubAccountModule` / `assertWithinLimit` become thin wrappers around it.

**Client hook.** `src/lib/EntitlementsContext.jsx` keeps its `useEntitlements()` API.

- It subscribes with `onSnapshot` to `EntitlementSnapshot/{tenantKey}`. Rules allow members of that tenant to read it (section 10.1).
- It falls back to the `access` callable, which remains for caller-specific fields: `can_manage_billing`, `agency_wide`.
- It keeps the existing fail-open UI behaviour. The server still enforces.

`src/lib/planAccess.js` (route to feature maps) is unchanged: it is metadata about screens, not entitlements.

### 5.5 Limits at creation time

`TenantCounter/{agencyId}` = `{ sub_accounts, users, updated_at }`. It is maintained in the same transaction as every create and delete path:

- `service.createSubAccount` (service.js:1251)
- `createSaasClient` (service.js:1473)
- user add, invite and accept in `auth.js:1356`, `2143`, `2641`
- sub-account purge in `lifecycle.js`

```js
await db.runTransaction(async (tx) => {
  const c = (await tx.get(counterRef)).data() || { sub_accounts: 0 };
  const limit = snapshot.limits.sub_accounts;
  if (limit !== -1 && c.sub_accounts + 1 > limit) throw limitError(...);
  tx.set(counterRef, { sub_accounts: c.sub_accounts + 1, updated_at }, { merge: true });
  tx.create(subRef, doc);
});
```

- This replaces today's "count up to 5,000 SubAccount documents inside the transaction" (service.js:1268-1277). The counter is O(1), and `SubAccountCreateLock` is retired.
- A nightly `recountTenants` job corrects drift, and alerts when it finds any.
- `pending_deletion` sub-accounts decrement the counter when they enter that state and increment it again on undo, matching `countAgency` semantics.
- The contacts limit (per sub-account, client-created through rules) is enforced eventually. A trigger maintains `TenantCounter/sub_<id>.contacts` and flips `snapshot.limits_exceeded.contacts`, which the UI and the import callables respect.

### 5.6 Service restrictions

| Condition | Effect |
|---|---|
| tenant `restricted` (unpaid, canceled, past grace, paused, suspended overlay, or the agency is restricted) | All metered services are blocked (`services.* = "restricted"`). CRM data is locked for the tenant's users through `TenantLock` and the rules (today's behaviour). |
| wallet `empty`/`negative` (available below the floor) | Outbound metered services are blocked (`wallet_empty`). Inbound services are still recorded. The CRM stays usable. |
| service rule `disabled`, or module not in plan | That service is `not_in_plan`. |
| `spend_cap_per_hour_micros` exceeded | That wallet's outbound services are blocked for the rest of the hour (runaway-workflow brake). |

Enforcement:

- The **authoritative** check for metered services is `authorize()`. It reads the wallet document inside its transaction, so a stale snapshot cannot over-spend.
- Non-metered features use `entitlements.assert`.
- Rules use only `TenantLock`, as today. This keeps them inside the expression budget noted in `lockMarkers.js`.

### 5.7 Moving today's hard-coded checks

| Today | Target |
|---|---|
| `core.PLANS` modules, features and limits (core.js:52-92) | seeded `Plan` docs; `core.PLANS` stays as the seed and as an offline fallback in tests |
| `core.ADDONS`, `ADDON_UNLOCKS` | `Plan` with `kind: "addon"` |
| `service.assertFeature(agencyId, "api_access")` (createApiKey) | `entitlements.assert({ feature: "api_access" })` |
| `saveSaasPlan` / `createSaasClient` check `features.saas_mode` + `stripe_connect.connected` | `entitlements.assert({ feature: "saas_mode" })` + `PaymentConnection.status === "active"` |
| `setRebilling` checks `rebilling` / `rebilling_markup` | rate card save validation + resolution-time clipping (section 4.4) |
| `meterPremiumAction` checks `features.workflow_premium` | `RateCard` rule `disabled` unless the add-on is entitled (`authorize` throws) |
| `assertSubAccountModule` (memberships, recordings, ai_agents) | `entitlements.assert({ tenantKey: sub, module })` |
| `assertWithinLimit` (sub_accounts, users) | `entitlements.withinLimit` + `TenantCounter` |
| `assertCanSend` (lock + wallets) | `preflight` + `authorize` |
| `accessFor` / `subAccountAccess` | `plans/entitlements.resolve` (same output shape) |

Parity gate: during phase 5, the old and new resolvers run side by side for every tenant every night. Any difference is a `ReconciliationIssue` of type `entitlement_diff`. We switch over only after 7 clean nights.

---

## 6. Subscriptions and dunning

### 6.1 `Subscription/{subscriptionId}`

```js
{
  issuer_key: "platform" | "agency_A1", issuer: { type, agency_id? },
  tenant_key: "agency_A1" | "sub_S9", agency_id: "A1", sub_account_id: "S9" | null,
  plan_id, price_id, plan_version,
  price_snapshot: { amount_minor, currency, interval, interval_count, trial_days, setup_fee_minor, tax_behavior },
  addons: [ { plan_id, price_id, amount_minor, added_at } ],
  collection: { mode: "engine_charge" | "provider_schedule", provider: "stripe" | "razorpay" | "mock",
                connection_id: "platform" | "agency_A1__collect", provider_subscription_ref: null },
  status: "incomplete" | "trialing" | "active" | "past_due" | "unpaid" | "paused" | "canceled" | "expired",
  cancel_at_period_end: false, cancel_reason, canceled_by, canceled_at, ended_at,
  billing_anchor: Timestamp, current_period_start, current_period_end, trial_end,
  pending_change: null | { plan_id, price_id, effective_at },        // scheduled downgrade
  dunning: { past_due_since, attempt_count, next_retry_at, grace_ends_at, window_ends_at, last_failure: { code, message } },
  pause: null | { since, resume_plan_id, resume_price_id },
  latest_invoice_id, default_payment_method_id,
  founding_member: false, terminated_at,                              // retention clock (lifecycle.js)
  next_action: "renew" | "retry" | "trial_end" | "apply_change" | "grace_end" | "window_end" | "pre_debit_notice" | "cancel" | null,
  next_action_at: Timestamp | null,                                   // single-field index; the scheduler's only query
  version: 12, created_at, updated_at
}
```

`SubscriptionSlot/{issuer_key}__{tenant_key}` = `{ subscription_id }`. It is created in the transaction that creates a live subscription, which enforces one live subscription per tenant per issuer. It is released when the subscription ends.

### 6.2 State machine (levels 1 and 2)

```mermaid
stateDiagram-v2
  [*] --> incomplete : agency signs up (no payment method)
  [*] --> trialing : SaaS client with trial / founding offer
  [*] --> active : paid checkout
  incomplete --> trialing : payment method added, trial started
  incomplete --> active : subscribe and first charge succeeded
  trialing --> active : trial_end, charge succeeded
  trialing --> past_due : trial_end, charge failed
  trialing --> expired : trial_end, no payment method
  trialing --> canceled : cancel now
  active --> active : renewal succeeded / upgrade
  active --> past_due : renewal failed
  active --> canceling : cancel at period end
  canceling --> active : cancel reverted
  canceling --> canceled : period end reached
  active --> canceled : cancel now (admin or customer)
  active --> paused : pause plan charged
  state past_due {
    [*] --> grace
    grace --> restricted : grace_ends_at reached
  }
  past_due --> active : payment succeeded (retry, new card, webhook, pay link)
  past_due --> unpaid : window_ends_at reached
  past_due --> canceled : final_action is cancel (SaaS policy)
  unpaid --> active : customer pays open invoice
  paused --> active : reactivate, charge succeeded
  paused --> past_due : pause renewal failed
  canceled --> active : reactivate within retention (new period)
  expired --> active : subscribe
  canceled --> [*] : retention elapsed, lifecycle purge
  unpaid --> [*] : retention elapsed, lifecycle purge
  note right of canceling
    stored as status active
    with cancel_at_period_end true
  end note
  note left of active
    Suspension (platform on Agency, agency on SubAccount)
    is an overlay flag, not a state (D5)
  end note
```

**Access by state.** These are today's semantics, now in `stateMachine.accessState()`:

| State | Access |
|---|---|
| `trialing`, `active`, `canceling` | ok |
| `past_due.grace` | ok, with a banner |
| `past_due.restricted`, `unpaid`, `canceled`, `expired`, `paused` | restricted |
| `incomplete` | setup_required |

The overlay restricts regardless of state.

### 6.3 Transition table

This is the pure function `subscriptions/stateMachine.next(sub, event, policy, now)`. It returns `{ patch, effects[] }`.

| Event | From | To | Effects (outbox) |
|---|---|---|---|
| `start_trial{pm?, founding?}` | incomplete | trialing | schedule `trial_end` (`next_action_at = trial_end`); trial-ending reminder at T-3 days |
| `subscribe{price}` | incomplete / expired / canceled | active (after payment) | create and finalize invoice, `charge_attempt` |
| `trial_end` | trialing | active / past_due / expired | renewal invoice + `charge_attempt`; or `expired` if there is no PM (platform plans) |
| `renew` | active | active / past_due | renewal invoice + `charge_attempt` (`period_start = old period_end`) |
| `invoice_paid` | past_due / unpaid / incomplete / paused | active (or paused) | clear dunning, reset retention clock, `emit customer.subscription.resumed` |
| `invoice_payment_failed{code}` | active / trialing / past_due | past_due (or unpaid when the window has elapsed) | set `past_due_since`, `grace_ends_at = since + grace_days`, `window_ends_at = since + window_days`, `next_retry_at` per `retry_days`; dunning email; SaaS auto-pause drafts workflows (`lifecycle.draftWorkflows`) |
| `retry_due` | past_due | past_due / active | `charge_attempt` on the open invoice (attempt n+1) |
| `grace_end` | past_due.grace | past_due.restricted | snapshot recompute, "account restricted" email |
| `window_end` | past_due | unpaid (platform) / canceled (SaaS `final_action: cancel`) | stamp `terminated_at`; lifecycle retention reminders |
| `change_plan{up}` | active | active | prorated invoice now (section 6.5); new period only on an interval change |
| `change_plan{down}` | active | active + `pending_change` | `apply_change` at period end (`next_action`) |
| `cancel{at_period_end}` | active / trialing | canceling / canceled | as today (`cancelSubscription`); trialing, past_due and paused cancel immediately |
| `cancel_reverted` | canceling | active | none |
| `pause` | active | paused | pause-plan invoice now; SaaS client subscriptions canceled (today's behaviour); workflows drafted |
| `reactivate{price?}` | paused / canceled (within retention) / unpaid | active | invoice for a new period + charge |
| `requires_action` | any charge | unchanged | email a hosted pay link (`PublicPay` for level 1 and 2 invoices); timeout as a failure after 24 hours |

`policy` comes from `BillingPolicy/platform` for level 1 and `BillingPolicy/agency_<id>` for level 2. Defaults are today's constants:

- `grace_days: 21` (`core.GRACE_DAYS`)
- `window_days: 30`
- `retry_days: [3,4,7,7,9]`
- `final_action: "unpaid"`
- SaaS: `auto_pause: true`, `allow_self_cancel: false`

### 6.4 Engine mechanics

- **One writer per subscription.** `subscriptions.transition(id, event)` runs a transaction:
  1. Read the subscription.
  2. Assert `version`.
  3. Compute `next(...)` (pure).
  4. Write the patch with `version + 1`.
  5. Create any invoice drafts (and finalize them, which assigns the number, section 9.2).
  6. Create `PaymentAttempt` documents and `BillingOutbox/{effectId}` documents.

  Nothing leaves the transaction except through the outbox.
- **Outbox processing.** An `onDocumentCreated("BillingOutbox/{id}")` trigger (retry enabled, us-central1) performs the effect: a provider charge with idempotency key = attempt id, an email, a lifecycle call, or a snapshot recompute. It then marks the outbox document `done`. Effects are idempotent by id, so trigger redelivery is safe.
- **Payment outcomes have one entry point.** `applyPaymentOutcome(attemptId, outcome)` is called by both the synchronous charge response and the webhook handler.
  - `PaymentAttempt.status` is monotonic: `created`, then `processing` / `requires_action`, then `succeeded` / `failed` / `canceled`. A terminal state never regresses.
  - On success it posts `le_pay_<attemptId>` and calls `transition(sub, "invoice_paid")`.
  - On failure it calls `transition(sub, "invoice_payment_failed")`.
- **Async methods.** UPI, netbanking and 3DS stay `processing` with a timeout `next_action` until the webhook arrives. This fixes observation 7.

### 6.5 Proration

| Option | Behaviour | Use |
|---|---|---|
| A. Immediate prorated charge | credit unused old + charge remaining new, invoiced now (today's `core.prorate`) | **upgrades** and add-on additions (today's behaviour, kept) |
| B. Pending proration items | accumulate +/- lines onto the next renewal invoice | not used in v1 (adds invoice-item state) |
| C. Change at period end | no money now; `pending_change` applied at renewal | **downgrades** (no refunds or credits to manage; GHL-like) |

Additional rules:

- **Interval change** (monthly to yearly) is A, with a new anchor. The unused credit is applied as a credit line on the new invoice. Any excess goes to `liability:credit:*` (customer credit), never as a cash refund.
- `prorate()` moves to `money.js` with integer seconds and half-even rounding. The credit and charge lines are each rounded once, so the net equals the sum of lines exactly.
- **Removing an add-on** takes effect at period end. Today it is immediate with no credit.
- **Downgrade fit check** (`assertFitsPlan`, service.js:351) runs when the downgrade is requested and again when it is applied. If the tenant no longer fits, `pending_change` stays and an email asks them to reduce usage.

### 6.6 Dunning and notifications

| When | What |
|---|---|
| Each `invoice_payment_failed` | Email: "payment failed, we will retry on X". In-app notification through `lib/notify.js`. Level 2 is white-labelled through `agency/systemEmails.js`. |
| T-3 days before `trial_end` | trial-ending email |
| T-7 days before an annual renewal | renewal notice |
| T-26 hours before charge, for `preDebitNotice: "merchant"` providers (section 7.2) | pre-debit notice email/SMS |
| `grace_end` | account restricted |
| `window_end` | unpaid / canceled; retention reminders handled by `lifecycle.js` (60/30/5 days) |
| Monthly | expiring-card job (today's `getCardExpirationAlert`) for default PMs expiring next month |

Agency wallet negative beyond `negative_grace_days` creates a synthetic open invoice for the negative amount ("wallet statement"). That invoice enters the same dunning flow.

### 6.7 Webhook-driven transitions

| Normalized event (section 7.3) | Transition |
|---|---|
| `payment.succeeded` / `payment.failed` / `payment.requires_action` | `applyPaymentOutcome(attempt by provider_payment_ref)` |
| `payment_method.updated` (automatic card updater) | refresh PM; if past_due, `retry_due` now |
| `mandate.revoked` | PM marked unusable; email the customer; next charge fails into dunning |
| `dispute.opened` on a level 1 payment | `BillingDispute` + ledger; platform policy may set the suspension overlay (today's `recordChargeback`) |
| `subscription.*` (`provider_schedule` mode only) | fetch the latest provider subscription, map it onto the state, `transition(...)` with a `source: "provider"` event |

### 6.8 Time-based jobs

| Job | Schedule | What it does |
|---|---|---|
| `subscriptionScheduler` (onSchedule, every 15 minutes, us-east1) | 15 minutes | Queries `Subscription where next_action_at <= now orderBy next_action_at limit 500` and pages through all of them. Enqueues `subscriptionAction` (onTaskDispatched) per subscription with task id `<subId>-<next_action>-<next_action_at>`. Replaces `billingTick` and its 500-per-status cap. |
| `subscriptionAction` (task) | on demand | `transition(sub, next_action)` |
| `billingSweeper` | 5 minutes | expire authorized usage events and holds; re-enqueue stale settlements; re-enqueue `ProviderEvent` stuck in `received`; recompute snapshots with `valid_until <= now` |
| `walletSettle`, `walletAutoRecharge`, `usageCostFinalize`, `usageRecordRetry`, `entitlementRefresh` | tasks | sections 3 and 4 |
| `numberRentalJob` | daily | monthly phone-number usage on each anniversary |
| `billingReconcile` | nightly 04:00 IST | section 8.6 |
| `billingRollup` | nightly 04:30 IST | monthly rollups, platform totals |
| `lifecycleTick`, `paymentsDailyTick` | as today | unchanged |

### 6.9 Level 2 specifics

- **Cascade.** An agency restriction makes every sub-account restricted through entitlement resolution, not by mutating sub-account subscriptions. SaaS clients' own subscriptions keep renewing unless the agency pauses or cancels (today: pause cancels SaaS subscriptions, which is kept as `BillingPolicy.saas.on_agency_pause: "cancel"`).
- **Charging.** Charges go to the agency's `PaymentConnection` (direct charge, D1). An optional `application_fee_minor` comes from `BillingConfig/flags.saas_application_fee_bps`.
- **Client billing portal.** `SubAccountBilling.jsx` gets these sections:
  - Plan: change it if `allow_self_plan_change`; cancel it if `allow_self_cancel`.
  - Invoices and receipts: PDF download.
  - Payment methods: a hosted setup on the agency's account.
  - Wallet: balance, pending, top-up, auto-recharge, history.
  - Usage: by service.

  Everything is served through the `billing` callable with `scope: "subaccount"`.

### 6.10 Level 3 is unchanged in principle

The Payments module keeps Stripe Billing on the sub-account's connected account (`collection.mode` is not used there). It adopts:

- `ProviderEvent` ingestion, with its handlers moved behind normalized events;
- `InvoiceSequence` with FY series (optional per sub-account);
- the tax engine (GST fields);
- currency-aware PDF.

---

## 7. Payment provider abstraction

### 7.1 Interface (`functions/src/billing/providers/types.js`, JSDoc)

```js
/**
 * @typedef {{ mode: "platform" | "connected", connectionId: string, accountRef?: string, livemode: boolean }} ProviderCtx
 * Every method is async, never receives raw card data, and takes `idempotencyKey` where it moves money.
 */
const PaymentProvider = {
  name: "stripe" | "razorpay" | "mock",
  capabilities: {
    currencies: ["usd", "inr"], methods: ["card", "upi", "netbanking", "ach_debit"],
    offSessionCharges: true, mandates: "none" | "required_for_recurring" | "optional",
    preDebitNotice: "none" | "provider" | "merchant",
    collectionModes: ["engine_charge", "provider_schedule"],
    connectModel: "stripe_standard_oauth" | "razorpay_partner_oauth" | null,
    partialRefunds: true, disputes: true, applicationFees: true, hostedCheckout: true, hostedSetup: true,
  },

  // customers and payment methods (hosted flows only)
  createCustomer(ctx, { tenantKey, email, name, address, taxIds }) -> { customerRef },
  createSetupSession(ctx, { customerRef, methods, mandate?: { maxAmountMinor, currency, frequency }, returnUrl, idempotencyKey })
      -> { url? , clientSecret?, sessionRef },
  retrievePaymentMethod(ctx, pmRef) -> { brand, last4, exp_month, exp_year, mandate?: { ref, status, max_amount_minor } },
  detachPaymentMethod(ctx, pmRef) -> { ok },

  // one-off money movement
  createCheckout(ctx, { mode: "payment" | "setup" | "subscription", lines, customerRef?, successUrl, cancelUrl, metadata, idempotencyKey })
      -> { url, sessionRef },
  chargeOffSession(ctx, { customerRef, pmRef, amountMinor, currency, description, metadata, idempotencyKey, applicationFeeMinor? })
      -> { status: "succeeded" | "processing" | "requires_action" | "failed", paymentRef, failure?: { code, message, retryable } },
  refund(ctx, { paymentRef, amountMinor?, reason, idempotencyKey }) -> { refundRef, status },
  notifyUpcomingCharge(ctx, { customerRef, pmRef, amountMinor, currency, chargeAt }) -> { ok },   // preDebitNotice "merchant"

  // provider-scheduled subscriptions (level 3 Stripe Billing; Razorpay where mandates require it)
  createSubscription(ctx, { customerRef, priceRefs, trialEnd?, idempotencyKey }) -> { subscriptionRef, status },
  changeSubscription(ctx, { subscriptionRef, priceRefs, prorate, idempotencyKey }) -> { status },
  cancelSubscription(ctx, { subscriptionRef, atPeriodEnd }) -> { status },
  retrieveSubscription(ctx, subscriptionRef) -> NormalizedSubscription,

  // connected accounts (agency level 2, sub-account level 3)
  onboardingLink({ tenantKey, state, redirectUri, email, businessName }) -> { url },
  completeOnboarding({ code, state }) -> { accountRef, livemode, chargesEnabled, payoutsEnabled, defaultCurrency, secrets? },
  retrieveConnectedAccount(accountRef) -> { chargesEnabled, payoutsEnabled, businessName, defaultCurrency },
  disconnect(accountRef) -> { ok },

  // webhooks and reconciliation
  verifyWebhook({ rawBody, headers, endpoint }) -> RawEvent,              // throws on a bad signature or stale timestamp
  normalizeEvent(rawEvent) -> NormalizedEvent[],
  listBalanceTransactions(ctx, { since, until, cursor }) -> { items, nextCursor },
  listPayouts(ctx, { since, until, cursor }) -> { items, nextCursor },
  listEvents(ctx, { since, cursor }) -> { items, nextCursor },            // replay of missed webhooks
};
```

### 7.2 Capabilities drive the engine

- **`collectionModes`**: Stripe uses `engine_charge` for levels 1 and 2. For Razorpay, the engine uses `engine_charge` with token or mandate recurring payments where the adapter supports it, and falls back to `provider_schedule` (Razorpay Subscriptions with a mirrored plan) otherwise. **The adapter build decides, after verifying Razorpay's current recurring and mandate rules.** The engine supports both: in `provider_schedule` mode, `renew` and `retry` actions are skipped and provider `subscription.*` events drive transitions.
- **`preDebitNotice: "merchant"`**: the engine schedules a `pre_debit_notice` action at least 26 hours before each `engine_charge` renewal.
- **`mandates`**: setup sessions request a mandate whose `maxAmountMinor` is at least the largest plausible charge (annual price + tax + 20%). A charge above the mandate or the authentication threshold returns `requires_action`, which is handled with a pay link (section 6.3).

### 7.3 Normalized events

```js
NormalizedEvent = {
  type, provider, event_id, account_ref | null, livemode, occurred_at,
  object_ref,                        // the provider object the event is about
  data: { payment_ref?, amount_minor?, currency?, status?, failure?, refund_ref?, dispute_ref?, customer_ref?,
          pm_ref?, mandate_ref?, subscription_ref?, invoice_ref?, metadata? },
  raw_type
}
```

| Type | Meaning |
|---|---|
| `payment.succeeded`, `payment.failed`, `payment.processing`, `payment.requires_action`, `payment.canceled` | charge outcome |
| `refund.succeeded`, `refund.failed` | refunds (keyed by refund ref; amounts accumulate by ref set, not by deltas) |
| `dispute.opened`, `dispute.updated`, `dispute.won`, `dispute.lost` | chargebacks |
| `checkout.completed`, `checkout.expired` | hosted checkout |
| `payment_method.attached`, `payment_method.updated`, `payment_method.detached` | PM lifecycle |
| `mandate.activated`, `mandate.revoked` | recurring authority |
| `subscription.updated`, `subscription.canceled`, `subscription.renewed`, `subscription.payment_failed` | `provider_schedule` mode and level 3 |
| `connected_account.updated`, `connected_account.deauthorized` | connections |
| `payout.paid`, `payout.failed` | reconciliation hints |

### 7.4 How Stripe maps today and in the target

| Stripe event | Normalized | Today handled in |
|---|---|---|
| `payment_intent.succeeded` / `payment_failed` / `processing` / `requires_action` / `canceled` | `payment.*` | not handled (synchronous result only) |
| `charge.refunded`, `refund.updated` | `refund.*` | `payments.js` `charge.refunded` (level 3) |
| `charge.dispute.created` / `updated` / `closed` | `dispute.*` | `service.js:1760` (level 1), `payments.js` (level 3, memberships) |
| `checkout.session.completed` / `async_payment_succeeded` / `expired` | `checkout.*` | `payments.js` `applyCheckoutSession` |
| `setup_intent.succeeded`, `payment_method.automatically_updated` / `detached` | `payment_method.*` | not handled (browser posts pm_ id) |
| `invoice.paid` / `payment_succeeded` / `payment_failed`, `customer.subscription.updated` / `deleted` | `subscription.*` | `payments.js` (level 3); `service.js:1726-1759` (level 1, effectively dead: the engine does not use Stripe Billing) |
| `account.updated`, `account.application.deauthorized` | `connected_account.*` | `payments.js` |
| `payout.paid` / `failed` | `payout.*` | not handled |

`providers/stripe.js` merges `stripeProvider.js` (platform-side customers, PMs, PaymentIntents) with the `stripe.js` gateway (Connect OAuth, Checkout, refunds, `constructEvent`). Every call takes a `ProviderCtx`, and `connected` mode sets the `stripeAccount` option.

For level 2 direct charges:

- The SetupIntent and Checkout run on the connected account.
- Existing SaaS clients' PMs on the platform customer are cloned to the connected account in phase 8 (Stripe supports cloning PaymentMethods to Standard connected accounts). If that fails, the customer is asked to re-enter the card.

### 7.5 What a Razorpay adapter needs

- **Auth.** Platform key id and secret (Secret Manager) for level 1. Agencies connect through **Razorpay partner OAuth**; access and refresh tokens are encrypted in `PaymentConnectionSecret`.
  We chose OAuth over Route linked accounts.
  *Reason:* with Route the platform would be merchant of record, which contradicts D1.
- **Amounts** are in paise (`amount_minor`, same unit). Currency is INR (international cards must be enabled on the account).
- **Checkout and setup.** Razorpay Checkout through Orders, with recurring options for token or mandate creation, covering cards (e-mandate), UPI AutoPay and eNACH as capabilities permit.
- **Charges.** Recurring payment on a confirmed token with an order per invoice, or Subscriptions in `provider_schedule` mode.
- **Webhooks.** `X-Razorpay-Signature` is an HMAC-SHA256 of the raw body with the endpoint secret; `x-razorpay-event-id` is used for dedup.
  Mapping:
  - `payment.captured` -> `payment.succeeded`
  - `payment.failed` -> `payment.failed`
  - `payment.authorized` -> `payment.processing` (auto-capture on)
  - `refund.processed` / `refund.failed`
  - `payment.dispute.*` -> `dispute.*`
  - `token.confirmed` / `token.rejected` (or mandate events) -> `mandate.*`
  - `subscription.*`, `order.paid`, `account.*` as applicable
- **Reconciliation.** Settlements API and settlement recon for fees and taxes per payment.
- **Pre-debit notices and authentication thresholds** for recurring payments are recorded in `capabilities` once verified. The engine handles both "provider sends" and "merchant must send".

### 7.6 Per-tenant provider selection

```js
PaymentConnection/{tenant_key}__collect
{ tenant_key: "agency_A1", purpose: "collect", provider: "stripe" | "razorpay" | "mock",
  account_ref: "acct_..." | "acc_...", status: "pending" | "active" | "restricted" | "disconnected",
  livemode: true, currency: "inr", charges_enabled, payouts_enabled, business_name,
  capabilities: { ... },                       // copied from the adapter when connected
  connected_at, connected_by, updated_at }
```

`providers/registry.js` exposes `providerFor({ payee, currency })`:

| Payee | Provider used |
|---|---|
| `platform` | `BillingConfig/providers.platform[currency]` (e.g. `{ usd: "stripe", inr: "razorpay" }`) with platform credentials |
| `agency_<id>` | that agency's active `PaymentConnection` (must support the plan or wallet currency) |
| `sub_<id>` | the sub-account's `PaymentConnection` (level 3; migrated from `PaySettings.stripe`) |

`mock` is refused by the registry when `deployEnv("BILLING_ALLOW_MOCK")` is not `"true"` or the project id is not `demo-*`. The test-card path (raw card numbers, `core.validateCard`) can therefore never run in production.

---

## 8. Webhook ingestion and reconciliation

### 8.1 Pipeline

```mermaid
flowchart LR
  P["Provider"] -->|POST raw body| I["billingWebhook (onRequest, us-central1)<br/>/stripe/platform, /stripe/connect,<br/>/razorpay/platform, /razorpay/partner"]
  I -->|adapter.verifyWebhook| V{"signature + timestamp ok?"}
  V -- no --> R400["400 (logged, counted)"]
  V -- yes --> C["create ProviderEvent/{provider}_{eventId}<br/>status: received (raw payload)"]
  C -- already exists --> D200["200 duplicate"]
  C --> E["enqueue task billingProcessEvent<br/>id = doc id"] --> OK["200"]
  E --> W["billingProcessEvent (onTaskDispatched)"]
  W --> L["tx claim: status processing, lease 2 min, attempts++"]
  L --> N["normalizeEvent -> handlers by type<br/>(idempotent by natural keys)"]
  N -- ok --> PR["status processed"]
  N -- error --> RT["status failed, error; task retries with backoff"]
  RT -- attempts >= 8 --> DL["status dead_letter + alert + ops console"]
  S["billingSweeper (5 min)"] -. "received older than 2 min, or processing with lease expired" .-> E
```

The existing `stripeWebhook` (api.js:456) and `paymentsStripeWebhook` (wave/payments.js) keep their URLs and become thin aliases of `ingest({ provider: "stripe", endpoint })`. Stripe dashboard configuration therefore does not change.

### 8.2 `ProviderEvent/{provider}_{eventId}`

```js
{ provider, endpoint, event_id, raw_type, livemode, account_ref,
  payload: {...} | null, payload_path: "gs://.../provider-events/<id>.json" | null,   // > 900 KB goes to Storage
  status: "received" | "processing" | "processed" | "ignored" | "failed" | "dead_letter",
  attempts: 0, lease_until, last_error, handler_results: { "payments": "ok", "subscriptions": "ignored" },
  received_at, processed_at, expire_at /* TTL: 400 days */ }
```

We acknowledge with 200 **after the event is durably stored**, not after it is processed.
*Reason:* the provider's retry is replaced by our own retry, which we can observe and replay. Today, `PayWebhookEvent` deletes its marker on failure to let Stripe retry.

### 8.3 Handlers and idempotency

Handlers are registered per normalized type in `webhooks/handlers/*.js`:

- `payments.js` (attempt outcomes)
- `refunds.js`
- `disputes.js`
- `connections.js`
- `paymentMethods.js`
- `level3.js` (the current `processStripeEvent` body)
- `providerSubscriptions.js`

Each handler is idempotent through the natural key of what it writes:

- attempt status is monotonic;
- refunds are a set keyed by refund ref;
- dispute documents are keyed by dispute id;
- ledger entries have deterministic ids.

**Tenant check.** Every handler resolves the tenant from *our* documents (attempt, PM, connection) and asserts that `event.account_ref` equals the tenant's `PaymentConnection.account_ref`. Today's check `settings.stripe?.account_id === acct` in `payments.js` becomes a shared helper.

### 8.4 Ordering

We never assume events arrive in order.

- **Accumulating objects** (payments, refunds, disputes) are applied as monotonic state merges. For example, a refund that arrives before its `payment.succeeded` is stored as pending on the attempt and applied once the payment exists. The sweeper retries handlers that returned `defer`.
- **Snapshot objects** (subscriptions, connected accounts, mandates) use **fetch-latest**: the handler ignores the payload's state, calls `retrieve*` and applies the current provider state together with `provider_state_at`. Older fetches never overwrite newer ones.
  *Reason:* this removes every out-of-order problem for objects whose latest state is all that matters.

### 8.5 Replay tooling

- **Replay one event.** Callable `billingOps` (platform admin only, audited), action `replay_event { id }`, resets `status` to `received` and re-enqueues.
- **Replay a window.** Action `replay_window { provider, endpoint, from, to }` calls `adapter.listEvents` (Stripe keeps events for 30 days; Razorpay as available) and ingests each one through the normal path. Dedup makes this safe.
- **Script.** `scripts/billing/replay-events.mjs` runs the same operations with Admin credentials for incident response.
- **Console.** The ops console (`src/pages/platform/PlatformBilling.jsx`) lists `dead_letter` and `failed` events with error, attempts and payload preview, plus Replay and Mark-ignored buttons (with a reason).

### 8.6 Nightly reconciliation (`billingReconcile`, 04:00 IST, us-central1, `timeoutSeconds: 540`, paged and resumable)

| Check | Source of truth | Result |
|---|---|---|
| Payments | provider balance transactions / payments over the last 48 hours (platform account; connected accounts with activity) vs `PaymentAttempt` / `LedgerEntry` | Missing local: ingest a synthetic event (`source: "reconcile"`). Mismatched amount or status: issue. |
| Refunds and disputes | provider lists vs local | as above |
| Payouts and fees | section 3.11 | payout entries posted; clearing balance compared |
| Provider-scheduled subscriptions (level 3, `provider_schedule`) | provider subscription status vs `PaySubscription` / `Subscription` | fetch-latest applied; issue if still divergent |
| Ledger invariants | section 3.12 | issues + alert |
| Usage vs upstream | Twilio Messages and Calls lists for platform-managed accounts (and BYO accounts with `reconcile_byo: true`, rate-limited) for the day vs `UsageRef` | Missing events: `recordUsage` with `source: "reconcile"`. Extra events: issue. Quantity drift: issue. |
| Entitlement parity (phase 5 only) | old vs new resolver | `entitlement_diff` issues |
| Tenant counters | recount | correct + issue |

Each run writes `ReconciliationRun/{YYYYMMDD}` with totals, issue counts and the last cursor per check, plus one `ReconciliationIssue` per finding (`type, severity, tenant, refs, details, status: open|resolved|ignored, resolved_by`). Issues alert through `observability.js` / Error Reporting when severity is `high`.

---

## 9. Invoices and tax

### 9.1 `Invoice/{invoiceId}` (levels 1 and 2)

```js
{
  issuer_key: "platform" | "agency_A1",
  issuer: { legal_name, trade_name, address, gstin, state_code, pan, tax_regime, lut_number? },   // snapshot of TaxProfile
  customer: { tenant_key, name, email, address, gstin?, state_code?, country, place_of_supply },  // snapshot of BillingAccount
  type: "tax_invoice" | "bill_of_supply" | "export_invoice" | "invoice",                          // invoice = no tax regime
  series: "INV", fy: "2627", seq: 123, number: "NIR/2627/000123",                                 // null while draft
  status: "draft" | "open" | "paid" | "void" | "uncollectible",
  currency: "inr", tax_inclusive: false,
  lines: [ { description, quantity, unit_amount_minor, amount_minor, discount_minor, taxable_minor,
             hsn_sac, period: { start, end },
             tax: { rate_bps: 1800, amount_minor, components: [ { type: "CGST", rate_bps: 900, amount_minor }, { type: "SGST", rate_bps: 900, amount_minor } ] },
             source: { type: "subscription" | "addon" | "proration" | "setup_fee" | "wallet_topup" | "wallet_statement", id } } ],
  subtotal_minor, discount_minor, tax_minor, total_minor, credit_applied_minor, amount_due_minor, amount_paid_minor, amount_refunded_minor,
  subscription_id?, payment_attempt_ids: [], credit_note_ids: [],
  due_at, created_at, finalized_at, paid_at, voided_at,
  pdf: { path, sha256, generated_at } | null,
  einvoice: null | { irn, ack_no, ack_date, signed_qr },          // reserved: IRP e-invoicing when the issuer crosses the threshold
  content_hash                                                    // sha256 of the frozen financial fields, checked by reconcile
}
```

The document is immutable after finalization except for `status`, `amount_paid_minor`, `amount_refunded_minor`, `paid_at`, `voided_at`, `pdf`, `einvoice` and the id arrays. Corrections are credit notes.

### 9.2 Numbering

The counter is `InvoiceSequence/{issuer_key}__{series}__{fy}` = `{ next, prefix, issuer_key, series, fy, updated_at }`. Numbers are assigned **only at finalization**, inside the finalizing transaction:

```js
const seqRef = db.doc(`InvoiceSequence/${inv.issuer_key}__${series}__${fy}`);
const s = await tx.get(seqRef);
const n = s.exists ? s.data().next : 1;
tx.set(seqRef, { next: n + 1, prefix, issuer_key: inv.issuer_key, series, fy, updated_at: now }, { merge: true });
tx.update(invRef, { status: "open", seq: n, number: `${prefix}/${fy}/${String(n).padStart(6, "0")}`, finalized_at: now, content_hash });
tx.create(db.doc(`LedgerEntry/le_inv_${invId}`), postings);
```

- **Gapless per issuer, per series, per FY.** Drafts have no number. Voided invoices keep their number and are never deleted. Numbers are never pre-allocated in blocks, because a crashed block would leave gaps that violate GST's consecutive-serial expectation.
- **Format** `PFX/FFYY/NNNNNN`. With a prefix of at most 4 characters it is at most 16 characters (the GST limit). `fy` follows `TaxProfile.fy_start_month`: 4 for India (FY 2026-27 is `2627`), 1 for calendar-year issuers (`2026`).
- **Series:** `INV` (invoices), `CN` (credit notes), `RCT` (receipts and receipt vouchers), `BOS` (bills of supply when the issuer is unregistered). Each has its own counter.
- **Contention.** One write per finalization per issuer. Renewal storms are paced by the scheduler's task queue concurrency. The level 3 per-sub-account counter in `PaySettings.next_invoice_number` (`payments.js:280`) can move to `InvoiceSequence/sub_<id>__INV__<fy>` when a sub-account enables FY series.

### 9.3 Credit notes and receipts

- **`CreditNote/{id}`** has the same shape as an invoice with negative semantics. It references `original_invoice: { id, number, date }` (required on a GST credit note) and has a reason (`refund`, `discount`, `correction`, `downgrade_credit`). It is issued for every refund of an invoiced amount and for proration credits.
  - Ledger: reverse revenue and tax.
  - Then either Dr `liability:credit:*` (credit to the account) or Cr `asset:cash` (cash refund via the outbox `refund` effect).
- **`Receipt/{id}`** acknowledges a payment. It is mandatory as a **receipt voucher** when an advance is taxed at receipt (section 9.5). It references the attempt and the invoice or wallet.

### 9.4 Tax engine hook

`billing/invoices/tax.js` is pure and is called for every invoice, credit note and top-up:

```js
computeTax({ issuer: TaxProfile, customer, lines, currency, inclusive }) -> { lines: [...with tax], tax_minor, type }
```

Regimes:

- **`IN_GST`**
  - If supplier `state_code` equals `place_of_supply`, the tax is CGST + SGST, split with largest-remainder allocation.
  - Otherwise it is IGST.
  - A customer outside India gets an `export_invoice`: zero-rated with LUT, or IGST per `TaxProfile.export_mode`.
  - B2B (GSTIN present) and B2C are distinguished for GSTR-1 exports.
  - Rates come from `TaxProfile.rates[hsn_sac]` (18% today, configured, not hard-coded).
  - Rounding: half-up per component per line.
  - Inclusive: `tax = round(amount x rate / (10000 + rate))`.
- **`IN_UNREGISTERED`**: a `bill_of_supply` with no tax lines.
- **`NONE`**: plain invoice (today's behaviour).
- **`MANUAL_RATE`**: one configured rate (US sales tax or VAT by hand).

Later adapters (Stripe Tax and others) plug in behind the same function.

**Wallet top-ups are taxed at top-up time.** A tax invoice (or receipt voucher plus invoice) is issued for the top-up, and the wallet is credited with the **net** amount. Usage consumption is not taxed again.
*Reason:* this avoids per-event tax and matches common prepaid-credit practice. **Confirm with the platform's CA before enabling INR** (appendix D).

**`TaxProfile/{issuer_key}`** fields:

```js
{ regime, legal_name, trade_name, gstin, pan, state_code, address, fy_start_month, default_hsn_sac,
  rates: { "<sac>": 1800 }, inclusive_default, export_mode, lut_number, einvoice_enabled,
  invoice_prefix, credit_note_prefix, receipt_prefix }
```

- The platform sets `TaxProfile/platform`. Each agency sets its own for level 2 (Settings, Billing, Tax).
- SAC/HSN codes per product are configured by the owner after confirming with their accountant. **No code is hard-coded here.**

### 9.5 PDF generation

- **Generator.** Generalize `functions/src/wave/payments/pdf.js` (dependency-free PDF 1.4 builder) into `billing/invoices/pdf.js`:
  - add a currency parameter (it hard-codes `$` today);
  - add GST blocks: GSTINs, place of supply, HSN/SAC column, tax component table, amount in words;
  - add credit note and receipt variants.
- **Rupee sign.** WinAnsi Helvetica has no rupee glyph, so v1 prints `INR` / `Rs.`. Embedding a TTF font is a later option.
- **When it runs.** Generation happens in an outbox effect after finalization. The file is stored at `billing/<issuer_key>/<series>/<fy>/<number>.pdf` (the `/` in the number becomes `-`) together with its sha256. It is served as a signed URL through the `billing` or `saas` callables, or the public pay page for signed links.
- **Determinism.** It is generated from frozen data, and regenerating it gives identical content.

### 9.6 Multi-currency

- Prices are explicit per currency in `Plan.prices[]` and `RateCard` per currency. There is no automatic FX.
- An agency's currency is fixed at signup (D4) and changing it is a platform-admin migration.
- Formatting uses `Intl.NumberFormat` with the currency exponent table in `money.js`.

### 9.7 Exports

The callable `billingExport` reuses the async job pattern of `accountExport.js` and the data-rights export. Its kinds are:

- `invoices` (GSTR-1-friendly columns: GSTIN, number, date, place of supply, taxable value, rate, IGST, CGST, SGST, total, type)
- `credit_notes`, `receipts`, `payments`
- `ledger` (per book; postings flattened)
- `usage_events` (per agency or sub-account, per month)
- `wallet_statement`
- `margin_report`

The output is CSV or JSON in Cloud Storage `exports/billing/<tenant_key>/<jobId>.<ext>`, with a signed URL valid for 1 hour. Scope is enforced by the same target resolution as `billing`/`saas`.

---

## 10. Security

### 10.1 Firestore rules stance

**Rule: no client writes to any financial collection, ever.** All money and billing collections in section 2.5 have `allow write: if false`. This keeps today's stance in `firestore.rules:1126-1151`.

Client **reads** are allowed only where live updates matter. They use only fields on the document plus the existing cheap helpers (`sameAgency`, `isSubAccountAdminForDoc`, `assignedToDoc`), with no `get()`:

| Collection | Client read | Rule sketch |
|---|---|---|
| `EntitlementSnapshot` | active members of the tenant: agency members for `agency_*`; assigned users of the sub-account for `sub_*`; platform admin | `isPlatformAdmin() or (resource.data.tenant.type == 'agency' and sameAgency(resource.data.tenant.agency_id)) or (resource.data.tenant.type == 'sub_account' and canReadTenantDoc({sub_account_id: ..., agency_id: ...}))` |
| `Wallet` | billing admins of the owner: agency owner (and agency admins with billing permission) for both kinds; sub-account admins for `w_sub_*` | `isPlatformAdmin() or (isAgencyOwner() and sameAgency(resource.data.owner.agency_id)) or (resource.data.owner.type == 'sub_account' and isSubAccountAdminForDoc(...) and assignedToDoc(...))` |
| everything else in section 2.5 (LedgerEntry, UsageEvent, Invoice, Subscription, PaymentConnection(+Secret), ProviderEvent, Outbox, RateCard, Plan, ...) | none; read through callables, which apply the authorization matrix | `allow read, write: if false;` |

Rules tests go in `tests/rules/firestore.rules.test.mjs`. For each new collection they must show: client create, update and delete denied; cross-agency read denied; cross-sub-account read denied; staff read of `Wallet` denied.

### 10.2 Authorization matrix

Roles are from `lib/guard.js`:

- **Platform owner** = `platform_admin`.
- **Agency owner** = `agency_owner`.
- **Agency admin** is a new agency team role, or today's `agency_admin` alias, which `isAgencyOwner` currently treats as owner. Billing actions require `permissions.agency_billing`, which defaults to off.
- **Sub-account admin** = `sub_account_admin` / `sub_account_owner`.
- **Staff** = `staff` / `viewer`.
- **Client end-user** = a sub-account's customer on signed public links (no Firebase account).

| Action | Platform owner | Agency owner | Agency admin | Sub-account admin | Staff | Client end-user |
|---|---|---|---|---|---|---|
| Edit platform plans, prices, platform rate cards, platform `BillingPolicy`, platform `TaxProfile` | yes | no | no | no | no | no |
| Create / suspend / unsuspend / delete an agency | yes | no | no | no | no | no |
| Adjust an agency wallet, credit-note or refund an agency invoice, set overdraft | yes (reason; above threshold, second approver) | no | no | no | no | no |
| Replay webhooks, resolve reconciliation issues, view dead letters | yes | no | no | no | no | no |
| Platform revenue / cost / margin reports, platform exports | yes | no | no | no | no | no |
| Agency subscription: subscribe, change, cancel, pause, resume | yes (support, audited) | yes | if granted | no | no | no |
| Agency payment methods, billing details, GSTIN, agency `TaxProfile` | view | yes | if granted | no | no | no |
| Agency wallet: top-up, auto-recharge, low-balance settings | yes | yes | if granted | no | no | no |
| View agency invoices, wallet history, usage | yes | yes | yes | no | no | no |
| Connect / disconnect the agency payment provider | yes | yes | no | no | no | no |
| SaaS plans, agency rate cards (rebilling, markup), agency `BillingPolicy` | view | yes | if granted | no | no | no |
| Create a sub-account (limit-checked) | yes (may bypass limit, audited) | yes | if granted | no | no | no |
| Assign, change or cancel a client's SaaS subscription | yes | yes | if granted | own, only if the policy allows self-service | no | no |
| Adjust a sub-account wallet; credit-note or refund a SaaS invoice | view | yes | if granted | no | no | no |
| Agency revenue / cost / profit report, agency exports | yes | yes | if granted | no | no | no |
| Sub-account: view own plan, invoices, wallet, usage | yes | yes | yes | yes | no | no |
| Sub-account: update card, top-up or auto-recharge own wallet | no | yes | if granted | yes | no | no |
| Level 3 Payments: settings and provider connection | yes | yes | no | yes | no | no |
| Level 3 Payments: invoices, record payments, refunds | yes | yes | no | yes | per Payments permissions (`guard.assertPaymentsAction`) | no |
| Pay an invoice or link, view a receipt (signed token) | no | no | no | no | no | own document only |
| Read `EntitlementSnapshot` | yes | own agency + its subs | own agency + its subs | own sub | own sub (read-only) | no |

The matrix is implemented in `billing/authz.js` as data: `can(profile, action, target) -> boolean`. Every callable action calls it after `resolveTarget` (api.js:45). Every row is a test case.

### 10.3 Tenant isolation mechanics

- **Server-resolved target only.** Callables derive `agencyId` and `subAccountId` from `guard` (as `resolveTarget` and `paymentsCaller` do today). A client-supplied id is only a selector that guard validates.
- **Payer resolution never trusts the caller.** `metering.resolvePayer(subAccountId)` reads `SubAccount.agency_id` on the server, so usage can never be attributed to another agency's wallet.
- **`postEntry` asserts book and tenant consistency.** Every tenant-qualified account (`...:agency:<id>`, `...:sub:<id>`) must belong to the entry's `agency_id`. The agency book id must match. A violation is a thrown error, not a log line.
- **Webhooks.** `event.account_ref` must equal the tenant's connection (section 8.3). Platform-endpoint events can only touch platform-customer objects.
- **Queries.** Every billing query filters on `agency_id`, `sub_account_id` or `tenant_key` first. A lint test greps billing modules for unscoped `.collection(...).where(` calls without a tenant filter (allow-list for platform jobs).
- **Exports and reports** pass through the same matrix. Platform-wide aggregates are visible only to the platform owner.

### 10.4 Audit log

We reuse `AuditLog` through `lib/audit.js` `writeAudit` (secret stripping and size caps are already implemented). Billing actions use the `billing.*` category:

```js
{ action: "billing.wallet.adjust" | "billing.subscription.change" | "billing.plan.update" | "billing.rate_card.update"
        | "billing.refund" | "billing.credit_note" | "billing.connection.connect" | "billing.overdraft.set"
        | "billing.webhook.replay" | "billing.reconcile.resolve" | "billing.override.set" | "billing.suspend",
  agency_id, sub_account_id, actor_uid, actor_role, actor_email,
  target_type, target_id, summary,
  metadata: { amount_micros?, amount_minor?, currency?, reason, before?, after?, ledger_entry_id?, approval_id?, request_id } }
```

The ledger is the financial record; `AuditLog` records who asked for it and why. Every manual money movement has both, linked by `ledger_entry_id` and `le_adj_<auditId>`.

### 10.5 Rate limits

These use `lib/rateLimit.enforceRateLimit` (per-minute Firestore counters):

| Bucket | Key | Limit per minute |
|---|---|---|
| `billing` (reads and most actions) | tenant key | 60 (today) |
| `billing_card` / `billing_card_setup` | tenant / uid | 8 / 10 (today) |
| `billing_topup` | wallet | 5 |
| `billing_plan_change` | tenant | 5 |
| `billing_export` | tenant | 3 |
| `billing_ops` | platform uid | 30 |
| `publicpay` / `publicpay_w` | token | 60 / 10 (today) |
| `billingWebhook` | none | Signature-gated; malformed requests are counted and alerted, never rate-limited (providers burst on retries). |

The wallet `spend_cap_per_hour_micros` (section 5.6) is a money rate limit on top of the per-channel send limits (`sms` and others) already in place.

### 10.6 Card data and secrets

- **No raw card data anywhere in production.** Cards are entered only in hosted fields or checkout (Stripe Elements / Checkout, Razorpay Checkout). The server receives only `pm_` / token refs. `core.validateCard` and test cards exist only behind the mock provider (section 7.6).
- `BillingPaymentMethod` stores brand, last4, expiry, mandate status and refs.
- **Secrets.**
  - Provider keys and webhook secrets are in Secret Manager / functions env, as today (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `BILLING_WEBHOOK_SECRET`, plus `RAZORPAY_KEY_ID/SECRET`, `RAZORPAY_WEBHOOK_SECRET`).
  - Per-tenant OAuth tokens are encrypted with `lib/tokenCrypto.js` (AES-256-GCM) in `PaymentConnectionSecret`.
- **Callables** keep App Check enforcement where the project enables it (`lib/appCheck.js`).

### 10.7 Retention

Billing records survive tenant purges. Today `lifecycle.js` keeps `BillingInvoice`, `BillingEvent` and `WalletTransaction`; that list is extended with `Invoice`, `CreditNote`, `Receipt`, `LedgerEntry`, `UsageEvent` (13 months, then archived), `PaymentAttempt` and `BillingDispute`.

- The retention period is the statutory one for the issuer (India GST record keeping is about 6 years after the annual return; **confirm with the CA**).
- After a purge, personal fields (names, emails) on retained records are minimized to what tax law needs.
- `dataRights/collections.js` classifies the new collections as "legal-basis retained".

---

## 11. Reporting

### 11.1 Aggregates

| Doc | Written by | Content |
|---|---|---|
| `UsageDaily/{agencyId}__{subAccountId or _agency}__{YYYYMMDD}` (UTC day) | settlement (per side) and `finalizeCost`, in the same transactions (exactly-once) | `by_service.<svc>: { events, quantity, provider_cost_micros, price_to_agency_micros, client_charge_micros, included_quantity, refunded_micros }`, `currency` |
| `UsageMonthly/{agencyId}__{subAccountId or _agency}__{YYYYMM}` | nightly `billingRollup` from `UsageDaily` (recomputed, so idempotent) | same shape; replaces `BillingUsage` (legacy backfilled) |
| `RevenueDaily/{book}__{YYYYMMDD}` | the invoice, payment, refund, dispute and top-up posting functions: low volume, transaction + increment, same transaction as the entry | `subscription_minor`, `addon_minor`, `setup_minor`, `usage_revenue_micros`, `topups_minor`, `refunds_minor`, `disputes_minor`, `fees_minor`, `tax_minor`, `by_currency` |
| `PlatformDaily/{YYYYMMDD}` | nightly from `RevenueDaily/platform` + `UsageDaily` sums | platform totals (one doc per day, single writer) |
| `MetricsSnapshot/{issuer_key}__{YYYYMMDD}` | nightly | MRR, ARR, active / trialing / past_due / churned counts, dunning recovery rate, wallet liabilities (sum of wallet balances per issuer) |

Days are UTC for stored rollups. Invoice and statement periods use the issuer's timezone and are computed from `UsageEvent` / `LedgerEntry` queries, not rollups.

### 11.2 Definitions

For every event:

- **Agency cost** = `price_to_agency_micros`.
- **Client revenue** = `client_charge_micros` (null when not rebilled).
- **Agency margin** = client revenue - agency cost.
- **Platform usage revenue** = `price_to_agency_micros`.
- **Platform cost** = `provider_cost_micros` (BYO: 0).
- **Platform margin** = platform usage revenue - platform cost.

Subscription MRR is computed from `Subscription.price_snapshot` (yearly / 12) for `active` and `past_due`, as `saasStats` does today (service.js:1564).

### 11.3 Reports

| Who | Report | Source |
|---|---|---|
| Platform | revenue by type and currency; usage revenue against provider cost and margin per service and per agency; MRR, ARR, churn; dunning queue and recovery; wallet liabilities; reconciliation status | `PlatformDaily`, `MetricsSnapshot`, `UsageMonthly`, `ReconciliationRun` |
| Agency | SaaS MRR and revenue; rebilling revenue against cost against profit per service and per sub-account; platform spend; sub-account wallet balances; failed payments | `RevenueDaily/agency:A`, `UsageDaily/Monthly` for A, `Subscription` (issuer A) |
| Sub-account | usage by service per day and month, wallet history, invoices and receipts | `UsageDaily` (own), `LedgerEntry` (`wallet_ids` contains own wallet), `Invoice` |

These are served by the callable `billingReports({ report, scope, from, to })` through the authorization matrix. The UI is `UsagePanel` / `WalletPanel` (panels.jsx), a new margin view in `AgencyBilling.jsx`, `Reselling.jsx` stats, and `PlatformBilling.jsx`.

**Scale path.** Once `UsageEvent` volume makes Firestore aggregation queries costly, stream `UsageEvent` and `LedgerEntry` to BigQuery (Firestore BigQuery export extension) and point the platform reports at BigQuery. The rollup documents remain the source for in-app dashboards.

---

## 12. Migration plan

### 12.1 Ground rules

- **Feature flags.** Every phase is gated by flags in `BillingConfig/flags`, for example:

  ```js
  { ledger_wallets: "off" | "shadow" | ["A1","A7"] | "all",
    metering_v2: { sms: "shadow", email: "off" },
    entitlements_v2, subscriptions_v2, invoices_v2, provider_events_v2, direct_charges_l2 }
  ```

  Flags are read with a 60-second cache.
- **Order of operations.** Shadow first, compare nightly, then flip per agency, then flip for everyone, then retire.
- **Migrations** live under `functions/src/migrations/billing/NNN-*.js`. They are idempotent, resumable with a cursor document, and runnable as callables (platform admin) or scripts.
- **Deploys** follow the batching rule (10 functions per batch with pauses, because of the Cloud Run CPU quota). New task and trigger functions go to us-central1 with low `maxInstances` and explicit queue `rateLimits`.
- **Hardening before phase 2.** These fixes land in the current code first, together with the audit findings:
  - `saveAccount` must stop blind-writing `wallet` (observation 1);
  - deterministic ids for usage `WalletTransaction` (observation 2);
  - `refundSubscription` calls `provider.refund(chargeId, amount)` positionally, while both providers take an object (service.js:610);
  - `tick()` pagination (observation 6).

### 12.2 Phases

| # | Phase | Ships alone? | What changes | Backfill / migration | Rollback |
|---|---|---|---|---|---|
| 0 | Foundations | yes | Pure modules plus tests: `money.js`, `ids.js`, `metering/pricing.js`, `metering/services.js`, `plans/entitlements.js`, `subscriptions/stateMachine.js`, `invoices/tax.js`, `invoices/numbering.js`, `authz.js`. `providers/registry.js` wraps the existing mock and Stripe. New collections in rules (deny-all + section 10.1 reads), indexes (appendix B), TTL policies. | none | remove the code (no data) |
| 1 | Provider event pipeline | yes | `billingWebhook` + `billingProcessEvent` + `ProviderEvent`. `stripeWebhook` and `paymentsStripeWebhook` become aliases. The level 3 handler moves behind normalized events. Handlers for `payment_intent.*` are added for future attempts. | none; `PayWebhookEvent` and `BillingWebhookEvent` are still written for 30 days (dual-write) | flag `provider_events_v2` off restores the old handlers |
| 2 | Ledger and wallets | per agency | `Wallet`, `LedgerEntry`, `postEntry`. Top-up, adjust and auto-recharge go through the ledger. Today's synchronous per-event usage debit (`recordUsage` -> `walletTx`) becomes a synchronous `postEntry` per event (a one-event `usage_settlement` entry with a deterministic id from the usage ref), so the ledger is authoritative before metering v2 exists. `BillingAccount.wallet.balance_micros` is kept as a mirror written by the settler for the old UI until phase 9. | `001-wallets.js`: per agency, in **one transaction**, create `Wallet` with `balance_micros` = legacy balance, create `LedgerEntry le_open_<walletId>` (Dr `equity:opening_balance`, Cr wallet), and add the agency to `flags.ledger_wallets`. Usage routing checks the flag inside the same transaction scope, so there is no window. `WalletTransaction` becomes read-only ("history before <date>"). | Remove the agency from the flag. The wallet mirror lets the old path continue from the mirrored balance. |
| 3 | Metering v2 | per service | `UsageEvent`, `UsageRef`, authorize, capture and batched settle, chunk holds in `bulkMessaging` and marketing, `usageCostFinalize`, `UsageDaily`. `hooks.js` becomes the shim. Services move in order: SMS/MMS/WhatsApp, email, calls/recordings, AI, premium actions. | **Shadow week per service:** compute and write `UsageEvent` with `shadow: true` while the phase 2 path debits; nightly diff of quantity and charge per tenant. Then flip. Backfill the last 13 months of usage `WalletTransaction` rows into `UsageEvent` (`legacy: true`, `status: settled`, no ledger effect, because the opening balance covers them) and `BillingUsage` into `UsageMonthly`. | per-service flag back to the phase 2 path |
| 4 | Rate cards and rebilling policy | yes | `RateCard` resolution. Agency rate-card editor in `Reselling.jsx` / Settings. Rebilling requires an active `PaymentConnection` (D2). Sub-account top-ups move to the agency's connected account. | Seed `platform_price_usd` from `core.RATE_CARD`; the owner enters `platform_price_inr`. `BillingAccount.rebilling {enabled, markup_percent}` becomes `agency_<A>` (`markup_bps = round(pct x 100)`). `SaasPlan.rebilling` becomes `agency_<A>_plan_<P>`. **Existing sub-account balances funded through the platform** (observation 4) become a "platform-funded legacy credit" (`liability:wallet:sub_legacy:<S>` in the platform book), consumed first; no new platform-funded top-ups. | flag back to `core.RATE_CARD` |
| 5 | Plans and entitlements | yes | `Plan`, `EntitlementOverride`, `EntitlementSnapshot`, `TenantCounter`. `access` serves snapshot data. hooks checks go through `entitlements.assert`. `EntitlementsContext` uses `onSnapshot`. | Seed `Plan` from `core.PLANS`/`ADDONS` (same ids) and from `SaasPlan` (same ids). Seed `TenantCounter` with counts. Compute all snapshots. 7 clean nights of parity (section 5.7). | flag `entitlements_v2` off; the old `accessFor` path is still present |
| 6 | Subscription engine | per issuer | `Subscription`, `SubscriptionSlot`, `PaymentAttempt`, `BillingOutbox`, `subscriptionScheduler`. `billingTick` becomes a no-op shim for one release, then is removed. `BillingPolicy` from `saas_settings` and constants. | `002-subscriptions.js`: per `BillingAccount` with a plan, create a `Subscription` mapping `plan_id`, `interval`, `status`, `trial_end`, `current_period_*`, `cancel_at_period_end`, `attempt_count`, `next_retry_at`, `past_due_since`, `last_failure`, `pause`, `terminated_at`, `founding_member` and `price_cents` (SaaS) into a price snapshot. `SaasSubscription` rows map to `issuer: agency`. `next_action_at` is computed. `status: "suspended"` becomes the overlay (`previous_status` restores `Subscription.status`). | flag off: the old tick resumes (both read the same open invoices; the migration keeps `BillingAccount` fields until phase 10) |
| 7 | Invoices and tax | per issuer | `Invoice`, `CreditNote`, `Receipt`, `InvoiceSequence`, `TaxProfile`, generalized PDF, GST for INR issuers. Top-ups issue tax documents. | No renumbering. `BillingInvoice` stays read-only, and the UI lists both (legacy rows labelled). FY sequences start at 1 for the current FY (or at `TaxProfile.sequence_start` if the owner already issued invoices elsewhere). | flag off: `bill()` writes `BillingInvoice` again |
| 8 | Level 2 direct charges + Razorpay | per agency | SaaS clients and sub-account top-ups are charged on the agency account (`stripeAccount`). Razorpay adapter and partner OAuth. INR agencies enabled. | Clone existing SaaS clients' PMs to the agency's connected account at the next renewal (Stripe PM cloning). If that fails, email a hosted update-card link. `BillingAccount.stripe_connect` and `PaySettings.stripe` become `PaymentConnection` (`003-connections.js`). | per-agency flag back to destination charges |
| 9 | Reconciliation, reporting, exports, ops console, client portal | yes | `billingReconcile`, `billingRollup`, `billingReports`, `billingExport`, `PlatformBilling.jsx`, `SubAccountBilling.jsx` portal; the UI switches to `Wallet` / `onSnapshot`. | none | n/a |
| 10 | Retire | after 2 clean months | Stop writing and remove `BillingUsage`, `WalletTransaction` writes, `BillingWebhookEvent`, `PayWebhookEvent`, `SaasPlan`, `SaasSubscription`, `SubAccountCreateLock`, the `BillingAccount` subscription/wallet/rebilling/connect fields, `earnings_micros`, `credit_cents` (now the ledger plus `credit_balance_minor`), `core.PLANS` as a runtime source (kept as seed), the mock in production paths. | archive legacy collections to Cloud Storage | n/a |

What ships independently: phases 0, 1, 4, 5, 7 (per issuer) and 9 can each ship on their own. Phase 3 needs phase 2. Phase 6 needs phases 2 and 7 for numbered invoices; it can run with the legacy `bill()` invoices if phase 7 is late, at the cost of keeping random numbers longer. Phase 8 needs phase 6.

### 12.3 Module disposition

| Module | Disposition | Notes |
|---|---|---|
| `functions/src/billing/core.js` | **keep** (pure) | catalog constants become seed and fallback; `withMarkup` (float) is replaced by `money.applyBps`; `prorate` moves to `money.js` with integer math; `accessFor` and `subAccountAccess` remain as the reference implementation for the parity test, then delegate to `plans/entitlements.js` |
| `functions/src/billing/service.js` | **wrap, then shrink** | keeps account and profile, payment-method and billing-details functions (moved to `billing/profile.js` with the same exports); subscription functions go to `subscriptions/engine.js`; wallet and usage to `ledger/` + `metering/`; SaaS to `saas/`; API keys to `lib/apiKeys.js` (not billing); `processWebhookEvent` is retired (phase 1) |
| `functions/src/billing/payments.js` | **keep** | level 3; webhook handling moves to `webhooks/handlers/level3.js`; numbering, tax and PDF from shared modules |
| `functions/src/billing/api.js` | **keep** (facade) | same callables and actions, routed to new modules; adds actions `wallet_history`, `holds`, `portal`, `tax_profile`, `rate_cards`; new callables `billingOps`, `billingReports`, `billingExport` |
| `functions/src/billing/hooks.js` | **keep as shim** | same exports, implemented on `metering` and `entitlements`; deprecated for new code |
| `functions/src/billing/provider.js` | **replace** | becomes `providers/registry.js` + `providers/mock.js` (the mock keeps test-card behaviour and gains async outcomes and webhook emission for E2E) |
| `functions/src/billing/stripeProvider.js`, `stripe.js` | **wrap / merge** | into `providers/stripe.js`; `stripeStatus` is kept for the UI status endpoint |
| `functions/src/billing/lifecycle.js` | **keep** | triggered by `BillingOutbox` effects (`draft_workflows`, `retention_start`); retained-collection list extended |
| `functions/src/billing/lockMarkers.js` + `billingLockMirror` | **keep** | input is `EntitlementSnapshot.state` |
| `functions/src/wave/payments.js` | **keep** | `paymentsStripeWebhook` is an ingest alias; OAuth callback writes `PaymentConnection` |
| `functions/src/wave/payments/pdf.js` | **generalize** | to `billing/invoices/pdf.js` (currency, GST blocks); `wave/payments` imports it from there |
| `src/lib/EntitlementsContext.jsx` | **keep API** | `onSnapshot` data source |
| `src/components/billing/*` | **keep and extend** | `WalletPanel` (pending, holds, statement), `UsagePanel` (from `UsageDaily`), `InvoicesPanel` (new and legacy), tax details form, rate-card editor |
| `src/pages/Reselling.jsx` | **extend** | `Plan` editor (shared schema), per-service rebilling rules, connection status |
| `src/pages/PlatformAgencies.jsx` | **extend** | billing columns (status, MRR, wallet) and links to `PlatformBilling.jsx` |

Target layout:

```
functions/src/billing/
  core.js  money.js  ids.js  authz.js  profile.js  api.js  hooks.js  payments.js  lifecycle.js  lockMarkers.js
  ledger/       accounts.js  postings.js  ledger.js  wallets.js  settle.js
  metering/     services.js  pricing.js  metering.js  holds.js  costFinalize.js
  plans/        entitlements.js  snapshot.js  enforce.js  counters.js  plans.js
  subscriptions/ stateMachine.js  engine.js  outbox.js  scheduler.js  dunning.js
  invoices/     numbering.js  tax.js  invoices.js  creditNotes.js  pdf.js  exports.js
  providers/    types.js  registry.js  mock.js  stripe.js  razorpay.js
  webhooks/     ingest.js  process.js  replay.js  handlers/{payments,refunds,disputes,paymentMethods,connections,level3,providerSubscriptions}.js
  reconcile/    run.js  payments.js  payouts.js  ledger.js  usage.js
  reporting/    rollups.js  reports.js
  saas/         saas.js
functions/src/migrations/billing/  001-wallets.js  002-subscriptions.js  003-connections.js  004-plans.js  005-usage-backfill.js
```

---

## 13. Testing strategy

### 13.1 Layers

| Layer | Tooling | Scope |
|---|---|---|
| Unit (pure) | `node --test functions/test/*.test.js` (as today) | Money: minor/micros conversion, half-even and half-up rounding, `applyBps`, largest-remainder allocation, safe-integer guards. Proration: month-end anchors, leap years, interval change, zero and negative periods. Pricing: every mode, destination fallback, plan-cap clipping, included quantities. Entitlements: the matrix of plan x add-on x override x SaaS x states, golden-tested against `core.accessFor` outputs. State machine: **every (state, event) pair** with expected patch and effects. Tax: intra-state and inter-state, export, inclusive and exclusive, rounding per component. Numbering: FY boundaries (31 Mar to 1 Apr IST), formats of 16 characters or fewer. Signature verification (Stripe, Razorpay, replay window). Normalizers against stored real-payload fixtures. Posting builders: every recipe balances. `authz.can` for every row in section 10.2. |
| Fast service tests | the existing in-memory Firestore (`functions/test/helpers/memoryDb.js`, `billing.test.js` style) + mock provider | service flows without contention semantics: top-up, renew, dunning schedule, SaaS client creation, refunds |
| Emulator integration | Firestore emulator (`firebase emulators:exec --only firestore,tasks`, like `test:rules`; on this Windows machine set `JAVA_TOOL_OPTIONS` as noted in the team's emulator note) + real Admin SDK transactions | concurrency and exactly-once behaviour (section 13.2) |
| Rules | `tests/rules/firestore.rules.test.mjs` | section 10.1 for every new collection |
| Provider-simulated E2E | functions emulator + `providers/mock.js` in "async" mode (signed webhooks to `billingWebhook`, delays, duplicates, reordering) + fake Twilio / SendGrid / Anthropic adapters that issue SIDs and later prices + Playwright harness (`tests/e2e`) for UI flows | the 16 definition-of-done workflows (section 13.3) |
| Live-provider smoke (nightly, not in PR CI) | Stripe test mode (+ test clocks for level 3), Razorpay test mode | adapter contract tests: every interface method against the real API; webhook signature with real endpoints |

### 13.2 Concurrency and exactly-once tests (emulator)

1. **Parallel deductions.** A wallet has a balance for exactly 50 SMS. Fire 100 concurrent `authorize`. Expect exactly 50 successes and 50 `resource-exhausted`. `reserved` equals 50 x price. After capture and settle: `balance = 0`, the ledger sum equals the wallet, and there is no negative balance.
2. **Fan-in.** 20 sub-accounts x 20 concurrent sends on one agency wallet. Every authorize either succeeds or is refused, and nothing is lost. Measure contention retries (this sets the tier 3 threshold).
3. **Duplicate usage.** The same Twilio SID is recorded 10 times concurrently from three paths (post-send, status callback, reconcile). Expect one `UsageEvent`, one `UsageRef`, one debit.
4. **Settlement races.** Two settlers run concurrently on the same wallet with 400 pending events. Every event is settled once, `settle_seq` is gapless, and ledger entry ids are unique.
5. **Crash mid-settlement.** Inject a throw after half of the writes are queued. Nothing is applied. The retry applies everything once.
6. **Hold lifecycle.** A chunk hold is opened, the worker is killed, and the sweeper releases the unused part. `reserved` returns to the sum of the remaining reservations.
7. **Duplicate webhook delivery.** The same signed event is POSTed 5 times concurrently. One `ProviderEvent` is processed once, and the others return 200 duplicate.
8. **Out-of-order events.** `refund.succeeded` before `payment.succeeded`; `subscription.updated(old)` after `(new)`; `payment.failed` after `payment.succeeded` for the same attempt. Final states are correct and nothing regresses.
9. **Invoice numbering.** 50 concurrent finalizations for one issuer give numbers 1..50 with no gaps or duplicates. FY rollover across a 31 Mar 23:59:59 IST boundary is correct.
10. **Limit at creation.** 10 concurrent `createSubAccount` with 2 slots left: exactly 2 succeed and `TenantCounter` is correct.
11. **Transaction budget.** The settle batch at maximum size stays under the write and size budget (assert the counted writes).
12. **Invariants.** After every scenario, run the nightly invariant checker (section 3.12) and expect zero issues.

### 13.3 Definition-of-done workflows (provider-simulated E2E)

Each scenario has a test in `tests/e2e/specs/billing/*.spec.js` (UI) and a matching backend test in `functions/test/billing-e2e/*.test.js` (emulator, no browser). Each ends with the invariant checker and `billingReconcile` returning zero issues.

| # | Workflow | Steps | Must assert |
|---|---|---|---|
| 1 | Platform creates agency | platform admin `createAgency` | `BillingAccount`, `Subscription(incomplete)`, `Wallet w_ag`, `EntitlementSnapshot(setup_required)`, `TenantCounter`; AuditLog `agency.created` |
| 2 | Agency trial or purchase | hosted setup (mock) adds PM, trial starts; test clock moves to trial end, renewal charge; alternate: direct subscribe | trialing, then active; numbered invoice `PFX/FY/000001`; `PaymentAttempt` succeeded; ledger AR then cash; snapshot ok |
| 3 | Agency creates SaaS plan | `saas.save_plan` without `saas_mode` (refused), upgrade, then with no connection (refused), connect, save | `Plan(issuer agency)` with prices and entitlements; refusals carry today's messages |
| 4 | Agency connects provider | OAuth (mock), `connected_account.updated` webhook | `PaymentConnection(active, charges_enabled)`; mirror on settings; AuditLog |
| 5 | Agency creates sub-account | `createSubAccount` at limit and over limit | counter enforced; `Wallet w_sub`; snapshot inherits agency |
| 6 | Client buys subscription | hosted checkout on the agency connection for the SaaS plan (with setup fee and trial) | `Subscription(issuer agency)`; setup-fee invoice numbered in the agency's series; snapshot narrowed to plan modules |
| 7 | Client pays through the agency account | renewal charge | charge executed with the agency `account_ref` (direct charge); agency book cash and AR entries; **no** platform-book entry except the optional application fee |
| 8 | Client uses billable services | SMS (fake Twilio), email (fake SendGrid), outbound and inbound call, recording, AI reply, premium webhook step | one `UsageEvent` per occurrence with all required fields; inbound recorded even with an empty wallet |
| 9 | Usage recorded accurately | replay callbacks, duplicate deliveries, reconcile against the fake provider log | events = provider log (count, quantity), with duplicates collapsed |
| 10 | Agency cost tracked | after settlement | platform book `revenue:usage` equals agency book `expense:platform_usage` equals the sum of `price_to_agency`; `UsageDaily` matches |
| 11 | Client charged per pricing and markup | rate cards: at_cost (SMS), markup 25% (email), fixed (calls); downgrade agency so markup is clipped to at_cost | `client_charge` per rule, exact integers; sub wallet delta equals the sum of charges |
| 12 | Agency sees revenue, cost, profit | `billingReports(agency_margin)` | per-service and per-sub-account revenue, cost and margin equal the event sums |
| 13 | Invoices and transactions match payments | run reconcile | `amount_paid` equals succeeded attempts; clearing account equals mock provider balance; zero issues |
| 14 | Failed payments trigger recovery | mock card starts failing; clock steps through retry days 3/7/14/21/30; card updated on day 10 (variant) | `past_due.grace`, then `restricted` on day 21, then `unpaid` on day 30; emails at each step; variant: new card leads to `retry_due` and active, with the lock cleared and TenantLock removed |
| 15 | Insufficient balance triggers restrictions | drain wallet; auto-recharge with a failing card | authorize refused with today's message; snapshot `services.sms = wallet_empty`; inbound still recorded (negative); top-up repays the negative part first, then sends resume |
| 16 | Financial isolation between agencies | agency B's admin calls `billing`/`saas`/`billingReports`/exports for A; webhook with A's `account_ref` aimed at B's attempt; usage for an A sub-account; client reads of `Wallet`/`EntitlementSnapshot` across agencies | all refused or ignored; `postEntry` rejects cross-tenant postings; rules tests deny; A's and B's books each trial-balance to 0 independently |

---

## Appendix A. Cloud Functions added or changed

| Function | Type | Region | Notes |
|---|---|---|---|
| `billing`, `saas`, `access`, `createSubAccount`, `subAccountLifecycle` | callable | as today (`functionRegions.json`) | facade; new actions |
| `billingOps` | callable | us-east1 | platform admin: replay, adjust, approve, overrides, reconcile issues |
| `billingReports`, `billingExport` | callable | us-west1 | matrix-checked |
| `billingWebhook` | onRequest | us-central1 | `/{provider}/{endpoint}`; `stripeWebhook` and `paymentsStripeWebhook` are aliases |
| `billingProcessEvent` | onTaskDispatched | us-central1 | `retryConfig: { maxAttempts: 8, minBackoffSeconds: 10, maxDoublings: 5 }`, `rateLimits: { maxConcurrentDispatches: 10 }` |
| `walletSettle`, `walletAutoRecharge`, `usageCostFinalize`, `usageRecordRetry`, `subscriptionAction`, `entitlementRefresh` | onTaskDispatched | us-central1 | `maxInstances: 2-5`; queue concurrency set to protect the CPU quota |
| `billingOutbox` | onDocumentCreated(`BillingOutbox/{id}`) | us-central1 | `retry: true` |
| `entitlementSnapshotTriggers` | onDocumentWritten (Subscription, EntitlementOverride, Agency, SubAccount, Wallet state, TenantCounter) | us-central1 | change-filtered like `billingLockMirror` |
| `subscriptionScheduler`, `billingSweeper`, `numberRentalJob`, `billingReconcile`, `billingRollup`, `recountTenants` | onSchedule | us-east1 / us-central1 | replace `billingTick` |

## Appendix B. Composite indexes

| Collection | Fields |
|---|---|
| `UsageEvent` | `settle.agency_wallet` ASC, `settle.agency` ASC, `recorded_at` ASC |
| `UsageEvent` | `settle.sub_wallet` ASC, `settle.sub` ASC, `recorded_at` ASC |
| `UsageEvent` | `status` ASC, `expires_at` ASC (sweeper) |
| `UsageEvent` | `agency_id` ASC, `recorded_at` DESC; `sub_account_id` ASC, `recorded_at` DESC; `provider.ref` ASC |
| `LedgerEntry` | `wallet_ids` CONTAINS, `created_at` DESC; `book` ASC, `created_at` ASC; `source.type` ASC, `source.id` ASC |
| `Subscription` | `next_action_at` ASC (single field); `issuer_key` ASC, `status` ASC; `tenant_key` ASC, `created_at` DESC |
| `Invoice` | `issuer_key` ASC, `created_at` DESC; `customer.tenant_key` ASC, `created_at` DESC; `status` ASC, `due_at` ASC |
| `PaymentAttempt` | `provider_payment_ref` ASC; `status` ASC, `timeout_at` ASC |
| `ProviderEvent` | `status` ASC, `received_at` ASC |
| `WalletHold` | `status` ASC, `expires_at` ASC |
| `ReconciliationIssue` | `status` ASC, `severity` ASC, `created_at` DESC |

TTL policies: `ProviderEvent.expire_at` (400 days), `WalletHold.expire_at` (30 days after close), `BillingOutbox.expire_at` (30 days after done), `RateLimits` (as today).

## Appendix C. Decisions log

| Decision | Choice | Reason |
|---|---|---|
| System of record for levels 1 and 2 | own engine, provider as rail | already built; Razorpay-portable; one place for GST, wallets and dunning |
| Level 3 | provider-native, outside the ledger | the platform is not a party to that money |
| Level 2 merchant of record | agency, through direct charges | refunds and disputes belong to the agency; fixes money landing on the platform |
| Ledger form | double-entry, one book per party, paired entries across books | provable balance, per-tenant isolation and exports |
| Real-time balances | wallets only; nominal accounts through rollups | avoids platform-wide hot documents |
| Concurrency | authorize/capture/settle with reservations; chunk holds; delegated allowances (v2) | one authoritative balance, bounded hot writes; sharded counters cannot check-and-debit |
| Usage ledger granularity | one entry per settlement batch per book, listing the event ids | about 150x fewer ledger writes on the hottest path, still fully traceable |
| Exactly-once usage | deterministic `UsageEvent` id + `UsageRef` unique provider ref + side status flipped with the balance | three independent guards, no query-then-write |
| Late-known cost | charge at rate card; finalize platform cost later; `cost_plus` reserves with buffer | predictable prices, exact gating |
| Negative balance | outbound gated, inbound always recorded, bounded overdraft only | inbound cannot be refused; exposure capped |
| Entitlements | pure resolver + derived snapshot readable by clients | one source, live UI, cheap server checks |
| Limits | `TenantCounter` in the create transaction | O(1), replaces 5,000-document counts |
| Suspension | overlay, not status | keeps dunning state |
| Proration | upgrades now (prorated), downgrades at period end | today's behaviour for upgrades; no credit bookkeeping for downgrades |
| Webhooks | store, then ack, then task, then normalized handlers; fetch-latest for snapshot objects | observable retries, replayable, order-independent |
| Invoice numbers | per issuer, series and FY, assigned at finalize in a transaction, never block-allocated | GST-compatible gapless serials |
| Tax on wallet top-ups | at top-up time, wallet credited net (pending CA confirmation) | no per-event tax |
| Currency | one per agency, explicit price lists, no FX | no FX in the hot path or in margins |
| Rollup days | UTC | one boundary for all; statements use issuer timezone from raw events |

## Appendix D. Open questions for the owner

1. **Legal issuer and GST registration.** Which legal entity issues platform invoices for USD agencies and for INR agencies? This determines `TaxProfile/platform` (one or two issuers).
2. **Tax on wallet top-ups.** Confirm with the CA that top-ups are taxed at receipt (receipt voucher or tax invoice). Also confirm the SAC codes for SaaS subscriptions and for messaging or telephony resale.
3. **Telephony model.** Will the platform provision numbers and pay Twilio (an LC-Phone equivalent)? Or do agencies keep BYO Twilio, in which case usage pricing is a platform fee (possibly 0) plus agency rebilling only?
4. **Application fee.** Should the platform take a percentage of level 2 SaaS revenue?
5. **Overdraft.** Should trusted agencies get credit lines (postpaid statements)? What is the default limit?
6. **India collection.** Razorpay, or Stripe India for INR? Is UPI AutoPay or eNACH required at launch?
7. **Downgrade timing.** Is "at period end" acceptable, or do you want immediate downgrades with account credit?
8. **Retention period** for billing records, and whether `UsageEvent` should be archived to BigQuery after 13 months.
