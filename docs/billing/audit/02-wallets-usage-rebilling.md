# Audit 02 — Wallets, usage metering, rebilling

Phase 1 audit (read-only), 2026-11-20. File:line references are to the tree at that date.

**Bottom line:** the wallet machinery exists and the happy path works (integer micro-dollars, append-only ledger, agency always pays base like GHL, markup, auto-recharge, send gates). It is **not safe for live money**: whole-document saves after network calls erase concurrent wallet movements; concurrent auto-recharges charge the card N times; BYO Twilio/SendGrid usage is billed again from the wallet; with rebilling on, non-SaaS sub-account top-ups settle to the platform and the agency's markup is only a counter.

## A. Current architecture

All billing collections are deny-all for clients (`firestore.rules:1130-1151`).

- `BillingAccount/{agency_<id>|sub_<id>}` (`service.js:76-107`): `wallet{balance_micros, auto_recharge{enabled, threshold_cents=1000, amount_cents=2500, last_failed_at, last_error}, block_on_empty=true}`, `rebilling{enabled, markup_percent}`, `earnings_micros`, `credit_cents`, `customer_id`, `stripe_connect`, `status`. Wallet in micro-dollars; invoices in cents (`core.js:4-15`).
- `WalletTransaction` (auto id), written only by `walletTx` (`service.js:873-888`): `account_key, agency_id, type (topup|auto_recharge|usage|adjustment), description, category, ref, amount_micros, balance_after_micros, created_at` (+ `sub_account_id, units, base_micros, rebilled`). No status, provider cost, markup %, or client charge on the agency row. Immutable by convention.
- `BillingUsage/agency_<id>_<YYYYMM>` (`service.js:1072-1087`): `total_micros`, `base_micros`, `by_category`, `by_account{units, cost_micros, by_category}`.
- `BillingInvoice` (`type: wallet_topup`), `BillingEvent` (log), `BillingWebhookEvent`, `BillingDispute`, `SaasPlan.rebilling`.
- `AIUsage` (`aiAgents.js:259`, `automation/actions/ai.js:82`): token log only, never billed.

Functions: `billing` callable (us-east1; wallet actions `api.js:162-179`), `saas` (us-east1), `billingTick` (us-east1, daily 02:00 IST, `api.js:423`), `stripeWebhook` (us-central1, `api.js:456`), `billingLockMirror` (us-central1, `api.js:484`), `tenantLockOnAgency`/`tenantLockOnSubAccount` (`lockMarkers.js:58,66`), `sendSms`/`sendEmail`/`getTwilioVoiceToken` (us-west1), Twilio webhooks (us-central1).

Provider: Stripe PaymentIntent confirmed off-session synchronously (`stripeProvider.js:66-87`); top-up confirmed by that response, not a webhook. Mock provider is the default (`provider.js:85`).

UI: `AgencyBilling.jsx` (Wallet :571, Usage :572, rebilling :375-385, sandbox :469-501); `SubAccountBilling.jsx` (wallet tab only when agency rebills, :74); `panels.jsx` (`WalletPanel` :162, `UsagePanel` :327); `BillingBanner.jsx:52`; `Reselling.jsx:219`.

**Provider ownership:** Twilio and SendGrid run on the customer's own credentials (`credentialsStore.js:39-56`, `twilioMessaging.js:101-109`, `marketing.js:165`; `email.js:116` falls back to platform `SENDGRID_API_KEY`). No number purchasing. The only real platform cost is AI (platform Anthropic key) and fallback email.

```mermaid
flowchart TD
  A[sendSms / bulkActionScheduler / workflow] --> B[deliverSms twilioMessaging.js:85]
  B --> C{hooks.checkCanSend hooks.js:32 - 30s OK cache}
  C -->|miss| E[assertCanSend service.js:1009]
  E -->|low + auto-recharge| R[maybeAutoRecharge -> topUp -> Stripe PI; no lock, no idempotency key]
  E -->|blocked| X[HttpsError resource-exhausted]
  C -->|ok| T[Twilio send with CUSTOMER creds]
  T --> M[hooks.recordSms -> recordUsage service.js:1039, errors swallowed]
  M --> Q[dedupe query ref=usage:SID outside any transaction]
  Q --> W1[tx1 agency wallet -= base]
  W1 --> W2[tx2 sub wallet -= base x 1+markup if rebill]
  W2 --> U[tx3 BillingUsage rollup]
  U --> G[tx4 agency earnings += margin]
  G --> R
  T -.-> S[smsStatusCallback: status only, no price, no credit-back]
```

## B. Per-service metering

| Service | Metered | Entry | Idempotency key | Cost source | Markup | Wallet | Blocked when empty |
|---|---|---|---|---|---|---|---|
| SMS out | Yes | `twilioMessaging.js:188` → `hooks.js:85-88` | MessageSid (non-atomic) | rate card 7,900 µ$/segment, local segment count (`core.js:257`) | Yes | agency + sub | Yes (`twilioMessaging.js:99`, 30s cache) |
| MMS out | Yes (1/msg) | same | SID | 20,000 µ$ | Yes | Yes | Yes |
| SMS/MMS in | Yes | `smsWebhooks.js:220` | `in:SID` | rate card | Yes | Yes | n/a |
| WhatsApp | Yes (flat) | `hooks.js:86,90` | SID | placeholder 5,000 µ$ | Yes | Yes | outbound yes |
| Voice out | Yes | `voiceWebhooks.js:257` | CallSid | per-minute ceil | Yes | Yes | only at token issue (`twilioVoice.js:33`, ttl 3600) |
| Voice in | Yes | `voiceWebhooks.js:443` | CallSid | rate card | Yes | Yes | No |
| Voicemail | Yes | `voiceWebhooks.js:515-516` | `vm_CallSid`, `rec:RecSid` | rate card | Yes | Yes | No |
| Recording | Yes | `recordings.js:116` | `rec:RecordingSid` | 2,500 µ$/min | Yes | Yes | No |
| Transcription | No (rate card only, `core.js:118`) | — | — | — | — | — | — |
| Email (SendGrid) | Yes | `email.js:179` | x-message-id or none | 675 µ$ | Yes | Yes | Yes (`email.js:152`) |
| Email campaigns | Yes | `marketing.js:186` | x-message-id (may be null) | same | Yes | Yes | Yes (cached) |
| Gmail/Outlook | No (by design) | — | — | — | — | — | lock only |
| AI agent reply | Yes (flat) | `aiAgents.js:395` | `ai:activityId` | 20,000 µ$, tokens ignored | Yes | Yes | auto mode only |
| AI workflow step | Yes (flat) | `automation/actions/ai.js:87` | `wf:run:action:jumps` | flat | Yes | Yes | **No** |
| AI agent test | **No** | `aiAgentTest` | — | — | — | No | No, no rate limit |
| Premium webhook step | Yes | `automation/actions/webhooks.js:201` | `wf:…` | 10,000 µ$ | Yes | Yes | **No** |
| Phone numbers | No (BYO) | — | — | — | — | — | — |

Twilio-reported price is never used.

## C. Feature status

| Requirement | Status | Gap |
|---|---|---|
| Agency + sub wallets | Works | — |
| Immutable ledger | Partial | no status/provider ref/margin; UI truncates at 1,000 rows |
| Manual top-up | Partial | no idempotency key; 3-D Secure fails (`stripeProvider.js:80`); not webhook-reconciled |
| Auto-recharge | Broken under concurrency | no single-flight → double charges, lost credits |
| Low-balance alerts | Missing | banner only; UI hard-codes $5 (`panels.jsx:177`) |
| Refunds / adjustments | Broken | live refund signature wrong; top-up refund doesn't debit wallet |
| Currency | Partial | micros + rounding OK; USD hard-coded (`service.js:262,280`) |
| Idempotency | Partial | check-then-write across four separate transactions |
| Server-side balance gate | Partial | no reservation; voice, AI workflow, premium bypass |
| Central markup | Works | one % per agency/SaaS plan; no per-service/fixed; no per-agency rates |
| Profit reporting | Partial | `earnings_micros` never paid out; no platform cost-vs-revenue |
| Lock enforcement | Partial | ignores paused/pending-deletion sub-accounts |
| Firestore rules | Works | clients cannot touch balances; cross-agency blocked in `resolveTarget` (`api.js:45-62`) |

## D. Bugs and risks

1. **CRITICAL — stale whole-document overwrite.** `saveAccount` overwrites the whole doc (`service.js:51-55`) after slow network calls in `topUp` (:891→:900), `renew` (:728→:783), `addPaymentMethod`/`applyDefault` (:149→:193), `processWebhookEvent` (:1734), and unlocked read-then-save in `setAutoRecharge`, `setWalletOptions`, `setRebilling`, `updateBillingDetails`, auto-recharge failure path (:949-951). Concurrent debits vanish from the balance (ledger keeps them); two concurrent top-ups → card charged twice, credited once.
2. **CRITICAL — concurrent auto-recharge.** No single-flight; triggered on every usage event (:1097) and send check (:990); bulk sends run 5 in parallel (`bulkMessaging.js:36,338`); `topUp` passes no idempotency key (`service.js:894` → `bill` :264).
3. **CRITICAL (business/legal) — BYO double charge.** Rate-card prices labelled "LC Phone / LC Email" (`core.js:109`) are billed for usage on the customer's own Twilio/SendGrid.
4. **CRITICAL — rebilling money flow.** Non-SaaS sub-account top-up settles to the platform (payout destination null unless SaaS, `service.js:235-239`); agency wallet still pays base (:1055); `earnings_micros` (:1089-1096) never paid out.
5. **HIGH — idempotency not atomic; partial posting.** Dedupe query (:1043) outside the four transactions; voicemail + recording callbacks for one RecordingSid can double-charge; failure after tx1 leaves client uncharged and retry returns "duplicate".
6. **HIGH — overdraft paths.** No floor in `walletTx` (:879); 30 s positive cache (`hooks.js:30-37`); calls checked only at token issue, no call time limit, inbound never checked; AI workflow/suggest and premium actions skip the check; `block_on_empty=false` allows unlimited negative balance and sub-account admins can set it on their own wallet (`api.js:164`, not agency-only :41-43).
7. **HIGH — fails open to mock.** Default mock (`provider.js:85`); misconfigured `BILLING_PROVIDER=stripe` silently falls back (:92-94); `api.js:89` exposes test cards (4242 tops up for free). **Production currently runs the mock** (no `BILLING_PROVIDER`/Stripe env vars on live functions, checked 2026-11-19).
8. **HIGH — billing webhook inert in live mode.** Handles only invoice/subscription events (`service.js:1726-1759`), but billing uses PaymentIntents; dispute branch reads `obj.customer` (:1762), which Dispute objects lack; refunds/disputes never reverse wallet credit.
9. **HIGH — live refunds broken.** `service.js:610` calls `provider.refund(chargeId, amount)`; `stripeProvider.js:89` expects `({chargeId, amount})` → Stripe gets `charge: ""`. Mock ignores args so `billing.test.js:503` passes.
10. **HIGH (scale) — hot documents.** 3-4 transactional writes per message on agency `BillingAccount` and `BillingUsage`; ~1 write/s/doc sustained; contention aborts swallowed (`hooks.js:75-82`) → unbilled sends; `billingLockMirror` fires on every wallet write.
11. MEDIUM — ledger `limit(1000)` without `orderBy` (:1330) drops newest rows.
12. MEDIUM — paused sub-accounts can send (`assertCanSend` ignores `lifecycle_status`).
13. MEDIUM — `payerFor` (:963-971) applies markup without re-checking plan features after downgrade.
14. MEDIUM — UI/server mismatch: `AgencyBilling.jsx:377` says agency wallet "used when rebilling is off" (server always charges it); `SubAccountBilling.jsx:74` ignores SaaS-plan override (:967).
15. MEDIUM — cost accuracy: fixed US rate card; GSM-7 extension chars miscounted (`core.js:261-263`); Twilio Price/NumSegments unused; failed SMS never credited; AI flat $0.02/reply on Opus with max_tokens 4000 (`aiAgents.js:29,35`).
16. MEDIUM — `aiAgentTest` unmetered, no rate limit (platform AI cost).
17. LOW — sub-account ledger exposes agency `base_micros` (`service.js:1066`); failed recharge retried every 10 min forever (:944); SaaS destination charges have no application fee (`stripeProvider.js:77`); top-ups consume proration `credit_cents` (:245).

Duplicate/conflicting logic: two Stripe webhook handlers; two refund signatures (`stripe.js:135` vs `stripeProvider.js:89`); rebilling at agency and SaaS-plan level but UI reads only agency; low-balance threshold differs UI vs server.

## E. Backlog (this slice)

| # | Item | Size | Before live money |
|---|---|---|---|
| 1 | Wallet in its own doc / field-level updates; every billing mutation transactional | M | Yes |
| 2 | Atomic usage posting: `UsageEvent/{ref}` create-if-absent + both debits + earnings in one transaction; sharded rollups off the hot path | M | Yes |
| 3 | Auto-recharge single-flight lock + Stripe idempotency key + stop after N failures + notify | S-M | Yes |
| 4 | Provider-cost model decision; stop billing BYO usage or label as platform fee | S (L if platform Twilio) | Yes |
| 5 | Rebilling settlement through agency Stripe Connect (direct charge + application fee) or payout ledger | L | Yes if rebilling sold |
| 6 | Billing webhook: PaymentIntent/charge events, dispute lookup by charge, reverse credit on refund/dispute | M | Yes |
| 7 | Fix refund signature; debit wallet on top-up refund; audited platform adjustment callable | S | Yes |
| 8 | Fail closed when Stripe missing in production; mock must be explicit | S | Yes |
| 9 | Reserve-and-settle for SMS/email; voice outbound check + call time limit; AI/premium checks; spend-block agency-only | M | Yes |
| 10 | Emulator concurrency tests, Stripe contract tests, unstubbed SMS→wallet e2e | M | Yes |
| 11 | Low-balance email + in-app alerts | S | Should |
| 12 | Capture provider price; cost/charge/margin/markup per event; nightly reconciliation | M-L | Should |
| 13 | Ledger pagination + CSV | S | Should |
| 14 | Pause check; entitlement re-check in `payerFor`; meter/rate-limit `aiAgentTest`; hide `base_micros`; fix copy | S each | Should |
| 15 | Per-agency rates; per-service/fixed markup; per-country SMS | M | Later |

## F. Owner decisions (recommended defaults)

1. Provider ownership — default: bill only platform-paid services now (AI, platform email); platform-owned Twilio later.
2. Client top-up destination — default: agency's connected Stripe; platform debits agency wallet at base; platform never holds client funds.
3. Markup limits — default 0%, cap 100% (code allows 1000%), percentage only in v1.
4. Negative balance — hard $0 floor for messages; calls cut at zero with −$5 buffer; only agency can disable spend block.
5. Top-up limits — min $10, max $5,000; auto-recharge at $10 adding $25.
6. Unused balance at cancellation — top-ups refundable on request within 90-day retention; promo credit not.
7. Pricing basis — provider actual price + platform margin; rate card only for reservation estimates.
8. Failed messages — charge only when the provider charges.
9. AI pricing — per-token with margin, or flat with token cap and cheaper model.
10. Currency — one per agency at signup; USD v1 (code defaults look Indian: +91, Asia/Kolkata — INR needs RBI e-mandates for off-session auto-recharge).
11. Stripe fees on SaaS charges — application fee covering processing + platform take.

## G. Tests

Covered: `billing.test.js:225` (top-up, debit, dup ref, auto-recharge), :248 (rebilling/markup gating), :388 (locked agency blocks sends), :617 (send gates), :643 (SaaS markup), :503 (refund, mock). The fake DB runs transactions sequentially (`billing.test.js:44-48`) so no concurrency is exercised; channel tests stub billing hooks. Untested: parallel debits, concurrent auto-recharge, top-up vs usage race, partial posting, live refund shape, real Stripe webhook payloads, voice/AI-workflow overdraft, `block_on_empty` by sub-account admin, ledger >1,000 rows, GSM-7 extension/emoji segments, SaaS override vs UI.
