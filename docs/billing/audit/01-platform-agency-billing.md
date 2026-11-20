# Audit 01 — Platform → agency billing, plans/entitlements, owner tooling

Phase 1 audit (read-only), 2026-11-20. Line numbers from the working tree that day.

**Bottom line:** the agency subscription engine is home-grown. Stripe only saves cards and charges them off-session; all subscription state lives in Firestore and is driven by a daily scheduled job. In mock mode the logic is coherent and well unit-tested. Before live money: refunds fail on Stripe, the webhook handles events that never fire, charges have no idempotency, and whole-document saves overwrite concurrent wallet changes. Platform-owner tooling is almost absent.

## A. Architecture

**Collections** (client access deny-all):
- `BillingAccount/{agency_<id>|sub_<id>}` — `plan_kind, plan_id, interval, addons{}, credit_cents`; `status` (incomplete, trialing, active, past_due, unpaid, canceled, paused, suspended, trial_expired), `trial_end`, `current_period_start/end`, `cancel_at_period_end`; dunning `attempt_count, next_retry_at, past_due_since, terminated_at`; `pause{}, previous_status, suspended_at, founding_member`; `customer_id, default_payment_method_id, wallet{…}, rebilling, earnings_micros`. Created lazily by `ensureAccount` (service.js:57-117), which also creates a provider customer (:74).
- `BillingInvoice` — `type` (subscription, proration, addon, wallet_topup, saas), `lines, total_cents, status, provider_charge_id, number` (random, :287).
- `BillingPaymentMethod` — `provider_id`, brand, last4, expiry, `behavior`, `is_default`.
- `BillingEvent` (log), `BillingWebhookEvent` (dedupe), `BillingDispute`, `BillingConfig/founding {seats, claimed, enabled}`, `SubAccountCreateLock`, `TenantLock`; `Agency.status` and `Agency.billing_locked` read by rules.

| Function | Type | Region |
|---|---|---|
| `billing`, `saas`, `createSubAccount`, `subAccountLifecycle`, `listAgencies`, `createAgency`, `updateAgency`, `deleteAgency` | callable | us-east1 |
| `billingTick` (02:00 IST), `lifecycleTick` (03:00) | scheduled | us-east1 |
| `access` | callable | us-west1 |
| `stripeWebhook` | HTTP | us-central1 |
| `billingLockMirror`, `tenantLockOnAgency`, `tenantLockOnSubAccount`, `agencyAuditBilling` | Firestore triggers | us-central1 |

Screens: `StartTrialScreen.jsx`, `AgencyBilling.jsx` + `panels.jsx` (plan, cards, invoices printed client-side :146, wallet, usage, rebilling, admin-only Sandbox :556), `PlatformAgencies.jsx`, `platform/PlatformDashboard.jsx`, `PlatformSettings.jsx`, `EntitlementsContext.jsx` + `planAccess.js`.

```mermaid
flowchart LR
  ST[StartTrialScreen] -->|billing start_trial| B
  AB[AgencyBilling] -->|subscribe/cancel/pause/resume/add_card/retry/top_up| B
  EC[EntitlementsContext] -->|access| ACC
  SAP[SubAccounts page] -->|createSubAccount| CSA
  PA[PlatformAgencies] -->|create/update/delete Agency| AGF[agencies.js]
  B[billing us-east1] --> SVC[billing/service.js]
  ACC[access us-west1] --> SVC
  CSA[createSubAccount] --> SVC
  TICK[billingTick daily] -->|renew/dunning| SVC
  WH[stripeWebhook us-central1] -->|processWebhookEvent| SVC
  SVC --> PROV{BILLING_PROVIDER}
  PROV -->|unset or misconfigured| MOCK[mock: always ok]
  PROV -->|stripe| STR[PaymentIntent off_session]
  SVC --> BA[(BillingAccount)] & BI[(BillingInvoice)] & BPM[(BillingPaymentMethod)] & BE[(BillingEvent)]
  BA -->|billingLockMirror| AGD[(Agency.billing_locked)]
  AGF -->|status only, never touches BillingAccount| AGD
  AGD -->|tenantLockOnAgency| TL[(TenantLock)] --> RULES[firestore.rules]
  BA -->|agencyAuditBilling| AUD[(AuditLog + bell)]
  LT[lifecycleTick] -->|reminders are BillingEvent rows only; purge after 90d| BA
```

Provider: `provider.js:84-99` defaults to `mock`; `stripe` without config logs and falls back to mock (:92-95). Mock (:31-82): outcomes from Stripe test-card numbers, any other Luhn-valid number is "ok" (raw PANs reach the server), per-instance in-memory idempotency, refund always ok. Stripe (`stripeProvider.js`): card attached by `pm_` id (134-152); SetupIntent without customer (api.js:110); `paymentIntents.create` off_session + confirm (167-188), destination charge for SaaS. No Stripe Subscriptions or Invoices.

## B. Feature status

| Requirement | Status | Evidence | Gap |
|---|---|---|---|
| Agency provisioning | Partial | agencies.js:39-58 | Agency doc only; `owner_email` never links a user; no plan/comp; lands "incomplete" |
| Agency list/detail | Partial | PlatformAgencies.jsx:34-63 | no plan, status, MRR, renewal; reads all SubAccount/Users client-side |
| Suspend/reactivate | Partial | agencies.js:60-83; lockMarkers.js:126,168 | locks access, billing keeps charging; chargeback suspension has no UI to lift (API :575) |
| Cancel/refund/chargeback (platform) | API only | api.js:134-150 | no UI; refund broken on Stripe |
| Delete agency | Broken | agencies.js:85-110 | BillingAccount stays active and renews |
| Trial configuration | Missing | core.js:17-20 | code constant; founding seats only via console |
| Plan/price management | Missing | core.js:52-105 | code constants; no per-subscriber price snapshot (core.js:244-248) |
| Provider config | Partial | provider.js:84-99 | env only; fails open to mock |
| Revenue/subscription analytics | Missing | PlatformDashboard.jsx:33-56 | counts only |
| Usage/cost monitoring | Partial | service.js:1117-1132 | per agency only |
| Platform announcements | Missing | — | agency→sub-account only |
| Billing audit trail | Works | wave/agency.js:296-303; auditTriggers.js:90-114 | — |
| Plan catalogue monthly/yearly | Works | core.js:52-92,132-141 | USD only; yearly = 10 months |
| Trial with card | Works (mock) | service.js:389-421 | Stripe SetupIntent lacks customer |
| Founding free year | Works (mock) | service.js:382-421 | see C18 |
| Trial expiry | Works | service.js:759-768 | no advance reminder |
| Subscribe | Works (mock) | service.js:423-459 | no status guard; no idempotency |
| Renewal | Partial | service.js:727-792, 822-835 | `limit(500)`, 60s default timeout, not idempotent |
| Upgrade/downgrade proration | Partial | service.js:321-359 | add-ons ignored on interval switch |
| Dunning/grace | Works (mock) | core.js:21-26; service.js:705-724 | no email; no 3DS recovery |
| Pause/reactivate | Works | service.js:513-569 | — |
| Cancellation | Works | service.js:461-480 | — |
| Invoices/receipts | Partial | service.js:272-294 | no email receipt, no tax, non-sequential numbers |
| Stripe webhook | Broken | service.js:1706-1786 | see C3 |
| Entitlement computation | Works, centralised | core.js:370-456 | — |
| UI gating | Works, fails open | EntitlementsContext.jsx:41-43,78 | ~45 call sites, central hook |
| Server sub-account limit | Works | service.js:1251-1284 | bypass via undo-delete |
| Users/contacts limits | N/A | core.js:59,72,85 | wired but all plans unlimited |
| Server feature gates | Partial | many call sites | `white_label`, `app_marketplace`, SaaS module toggles UI-only; `checkModule`/`checkLimit` fail open on non-billing errors (hooks.js:47-53) |
| Plan change → entitlements | Works | computed from `plan_id` | — |

## C. Bugs and risks

1. **HIGH — fails open on money.** Unset/misconfigured provider runs mock; renewals marked paid with no money; real PANs posted to Cloud Functions (PCI scope) (core.js:196-217).
2. **HIGH — Stripe refunds broken.** service.js:610 positional vs stripeProvider.js:190 object.
3. **HIGH — webhook mismatched.** Handles invoice/subscription events that never fire; dispute reads `obj.customer` (:1762); no `payment_intent.*`/`charge.refunded`; non-transactional dedupe (:1711-1722); ordering ignored.
4. **HIGH — no idempotency; fragile tick.** No caller sets `meta.idempotencyKey` (:264); retries without key (:802); `billingTick` 60s default, `limit(500)` unordered → accounts beyond 500 never renew; crash after charge before invoice → charged again next day; manual Retry vs tick → double charge.
5. **HIGH — lost wallet updates** via whole-doc `saveAccount` after network charges (renew 774-790, topUp 894-900, subscribe).
6. **HIGH — suspended/deleted agencies keep paying.** `updateAgency`/`deleteAgency` never touch BillingAccount; `renew` never checks Agency.
7. MED — chargeback suspension self-lifted by `subscribe` (:423); second dispute overwrites `previous_status` (:633).
8. MED — catch-up charges after resume (period restarts at old `current_period_end`, :770).
9. MED — add-ons only billed in mode "start" (:433-438); interval switch gives free/uncredited add-ons.
10. MED — credit used twice: failed `bill` keeps `credit_cents` (:270); `retryOpenInvoice` (:795-820) never deducts.
11. MED — wallet debt never collected; `block_on_empty=false` set by agencies and by the grandfathering migration; BYO Twilio billed again.
12. MED — Starter limit bypass via undo-delete (`lifecycle.js:326-342`; pending deletions not counted, service.js:1143).
13. MED — no 3-D Secure recovery (`requires_action` → failure forever, stripeProvider.js:181).
14. MED — no billing email: failures only in-app; trial-ending, receipts, deletion reminders are BillingEvent rows only → data purged after 90 days without an email.
15. MED — prices not snapshotted (core.js:244-248).
16. LOW — white-label not enforced server-side (`Agency.system_emails` writable by Starter; systemEmails.js:63,123).
17. LOW — subscribing from past_due/unpaid/canceled never voids old open invoice.
18. LOW — founding offer: seat claimed before account save, no per-agency claim record, multi-agency abuse, free add-ons in trial (:680), plan change forfeits free year.
19. LOW — random invoice numbers, no tax, USD only.
20. LOW — duplicate concepts: Agency vs BillingAccount "suspended"; `SubAccount.plan` (starter/pro/enterprise) vs real plan; `SubAccount.status "trial"`; `landingPlanPrices.js` duplicates PLANS (guarded by test).

Rules: all Billing*, SaasPlan, SaasSubscription, WalletTransaction deny-all (firestore.rules:1130-1137, 1150-1151); BillingConfig/SubAccountCreateLock fall to catch-all deny (:1191); agency owner cannot write `status`/`billing_locked` (:258); SubAccount create platform-admin only (:296). No client-writable financial field found; deny-alls have no rules tests.

## D. Backlog (this slice)

| # | Item | Size | Before live money |
|---|---|---|---|
| 1 | Fail closed: refuse mock in production, alert on fallback | S | yes |
| 2 | Fix refund signature + test against stripeProvider | S | yes |
| 3 | Deterministic idempotency keys (`renew:{key}:{period_start}`, `retry:{inv}:{n}`); pending invoice before charge | M | yes |
| 4 | Field updates/transactions instead of whole-doc `saveAccount` | M | yes |
| 5 | Paginated ordered tick with per-account fan-out, `timeoutSeconds`, per-account lock | M | yes |
| 6 | Webhook for `payment_intent.*`, `charge.refunded`, `charge.dispute.*`; transactional dedupe | M | yes |
| 7 | Suspend/delete agency pauses/cancels billing; resume restarts period at now | S | yes |
| 8 | Block subscribe/startTrial while suspended; keep `previous_status` | S | yes |
| 9 | Add-on proration on interval switch; credit on retry | S | yes |
| 10 | 3-D Secure recovery (client_secret/pay link; SetupIntent with customer) | M | yes (EU/India) |
| 11 | Transactional email: receipt, failed payment, trial ending 7/3/1, deletion reminders | M | yes |
| 12 | Wallet debt policy | S | yes |
| 13 | Price snapshot (`price_cents`, `plan_version`) | S | yes |
| 14 | Tax + sequential numbers; server PDF/emailed invoice | M-L | yes for GST/VAT |
| 15 | Daily Stripe ↔ BillingInvoice reconciliation | M | yes |
| 16 | Platform billing console (agencies × plan/status/renewal/failures; comp, extend trial, cancel, refund, lift suspension, credit) | L | partly |
| 17 | Firestore plan catalogue + editor | M | no |
| 18 | Server gates for `white_label`, `app_marketplace`, SaaS module toggles | M | no |
| 19 | Re-check limit on undo-delete | S | no |
| 20 | Founding: claim record, abuse caps, admin UI | S | no |
| 21 | Platform MRR/churn dashboard; platform announcements | M | no |
| 22 | Emulator tests with real transactions, real Stripe payloads, tick at scale | M | yes |

## E. Owner decisions (recommended defaults)

1. Prices/limits (Starter $97 / 3 sub-accounts, Unlimited $297, Agency Pro $497; yearly 10×): keep; snapshot per subscriber; grandfather on change.
2. Trial: 14 days, card required.
3. Founding offer (100 seats, 365 days, any plan, no card): one plan (Unlimited), one per verified owner/domain, bill add-ons; keep the free year across plan changes.
4. Proration: prorated upgrades now; downgrades at period end.
5. Dunning: full-access grace 21 → 7 days; keep 30-day retry window; add emails.
6. Platform suspension: pause renewals; restart at now on reactivation; no catch-up.
7. Refunds: admin discretion only.
8. Retention: 90 days then purge, only once reminders are emailed.
9. Usage model: platform-provided telephony (wallet makes sense) vs BYO (drop/label per-message fees); no negative balances either way.
10. Currency/tax/market: decide billing entity and currency; enable tax; India needs RBI e-mandates (unsupported today).
11. Pause plan at $27/month: keep.

Tests: `billing.test.js` covers core maths, trials, subscribe/up/downgrade, dunning, cancel/resume, add-ons, wallet, rebilling, SaaS, tick, access, limits, mock refunds, chargeback, synthetic webhooks, lock mirror, founding offer; `lifecycle.test.js`, `stripe-live.test.js` (fake client), `callables-tightened.test.js:74`, `lock-markers.test.js`, rules TenantLock only. Not covered: Stripe refund path, real event shapes, HTTP webhook end-to-end, concurrency (fake `runTransaction` is sequential), lost updates, idempotency, tick at scale, subscribe while suspended, interval switch with add-ons, credit + retry, agencies.js vs billing, platform UI, e2e billing.
