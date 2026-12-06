# Billing roadmap — Phase 1 report (audit, architecture, parity checklist, backlog)

Date: 2026-11-20. Scope: the GoHighLevel-parity billing roadmap (Platform Owner → Agency → Sub-account).

| Document | What it is |
|---|---|
| [audit/01-platform-agency-billing.md](audit/01-platform-agency-billing.md) | Platform → agency subscriptions, plans/entitlements, owner tooling |
| [audit/02-wallets-usage-rebilling.md](audit/02-wallets-usage-rebilling.md) | Wallets, metering, rebilling/markup, auto-recharge, restrictions |
| [audit/03-payments-commerce-stripe-tax.md](audit/03-payments-commerce-stripe-tax.md) | Agency SaaS billing, Payments module, Stripe, invoices, tax |
| [TARGET_ARCHITECTURE.md](TARGET_ARCHITECTURE.md) | Target design: ledger, metering, plans, state machines, providers, webhooks, invoices, migration, tests |
| [research/ghl-billing-model.md](research/ghl-billing-model.md) | How GoHighLevel actually does it (sourced) |
| [research/india-payments-tax-memo.md](research/india-payments-tax-memo.md) | Providers, RBI, GST, FEMA for an India launch (not legal advice) |

## 1. Executive summary

- **The foundation is real.** Plans, trials, dunning, pause/cancel, SaaS plans, agency and sub-account wallets, an append-only wallet ledger, markup, auto-recharge, send gates, a full Payments module (invoices, estimates, links, coupons, subscriptions, refunds) and Stripe Connect all exist, with ~950 backend tests that pass against fakes. Firestore rules already deny every client write to financial collections; no client-writable money field was found.
- **It is not safe for live money.** All three audits independently found the same core defects:
  1. Whole-document `saveAccount` after network calls silently undoes concurrent wallet debits and credits.
  2. No idempotency on charges; usage de-duplication runs outside the transaction → double charges are possible.
  3. Refunds are broken on Stripe (positional vs object arguments); the mock hides it.
  4. The platform-billing webhook handles Stripe events that never fire (billing uses PaymentIntents), and dispute lookup reads a field disputes don't have.
  5. Renewal job reads 500 accounts per status, unordered, 60 s timeout → accounts beyond 500 never renew.
  6. Billing **fails open to a mock provider**; production runs it today (no Stripe env on live functions), so subscriptions and wallet top-ups move no money, and real card numbers can reach the server.
  7. Twilio/SendGrid run on customers' own accounts, yet the wallet bills "LC Phone/LC Email" rates on top.
  8. With rebilling, non-SaaS sub-account top-ups settle to the platform, not the agency; agency "earnings" are a counter never paid out.
- **Owner tooling is thin:** no plan/price editor, no platform revenue analytics, no billing console (refund, comp, lift suspension), no platform announcements; deleting or suspending an agency doesn't stop its billing.
- **India changes the rail.** Stripe India is invite-only, has no UPI, and supports recurring Indian-card debits only via Stripe Subscriptions with e-mandates. Recommended: Razorpay (Technology Partner / Embedded Payments) so each agency has its own account and the platform never holds client money (keeps the platform outside RBI payment-aggregator licensing).

## 2. Current architecture (one picture)

```mermaid
flowchart TB
  subgraph Platform
    PO[Platform owner UI<br/>PlatformAgencies, PlatformDashboard] --> AG[agencies.js<br/>create/update/delete Agency]
  end
  subgraph Agency
    AB[AgencyBilling / StartTrial] --> BILL[billing callable us-east1]
    RS[Reselling - SaaS plans] --> SAAS[saas callable us-east1]
  end
  subgraph SubAccount
    SAB[SubAccountBilling] --> BILL
    PAY[AccountPayments] --> HUB[paymentsHub us-east1]
    PUB[PublicPay /pay/:type/:token] --> PP[paymentsPublic us-west1]
  end
  BILL & SAAS --> SVC[billing/service.js<br/>own subscription engine]
  TICK[billingTick daily] --> SVC
  SENDERS[SMS / calls / email / AI / workflows] -->|checkCanSend + recordUsage| SVC
  SVC --> PROV{BILLING_PROVIDER<br/>default mock}
  PROV --> STRIPE1[Stripe PaymentIntents<br/>platform account]
  HUB & PP --> STRIPE2[Stripe Checkout<br/>sub-account's own Standard account]
  WH1[stripeWebhook us-central1] --> SVC
  WH2[paymentsStripeWebhook us-central1] --> HUB
  SVC --> BDB[(BillingAccount, BillingInvoice,<br/>WalletTransaction, BillingUsage,<br/>SaasPlan, SaasSubscription)]
  HUB --> PDB[(PayInvoice, PayTransaction,<br/>PayProduct, PaySubscription, PaySettings)]
  BDB -->|billingLockMirror| LOCK[(Agency.billing_locked → TenantLock → rules)]
```

Target design: [TARGET_ARCHITECTURE.md](TARGET_ARCHITECTURE.md) — own subscription engine stays the system of record; providers become interchangeable rails behind one adapter; a double-entry ledger (platform book + one book per agency) with a cached `Wallet` balance doc; reserve → capture → batch-settle metering with exactly-once guards; one `Plan` schema for platform and agency plans; webhook inbox → task → idempotent apply → nightly reconciliation; gap-free per-issuer FY invoice numbering with GST fields.

## 3. GoHighLevel parity checklist

Status: ✅ works · 🟡 partial · ❌ missing · 🔴 broken. Backlog IDs refer to §4.

### Platform → agency
| Capability | GHL | Nirantar today | | Backlog |
|---|---|---|---|---|
| Plans + monthly/annual | $97/$297/$497, annual ≈10× | same tiers in code constants, yearly 10× | 🟡 | B13, P7-2 |
| Trial | 14 days, card required | 14 days, card required; founding free year | ✅ | P7-6 |
| Upgrade/downgrade | prorated upgrade, downgrade shows proration | prorated; add-ons ignored on interval switch | 🟡 | P3-6 |
| Failed payment / grace / dunning | 21-day access, 30-day retries, emails | 21/30 days, in-app only, no email | 🟡 | B12 |
| Suspend / reactivate / cancel | yes; cancel with feedback; 90-day data | yes, but suspension doesn't stop billing | 🔴 | B9 |
| Invoices / receipts | yes | random numbers, no email receipt, no tax | 🟡 | B12, P6-3 |
| Live payments | Stripe | mock in production | 🔴 | B1, B17 |
| Owner console (plans, comps, refunds, analytics) | n/a (HL internal) | API only; counts dashboard | ❌ | P7-1..P7-4 |

### SaaS mode (agency → clients)
| Capability | GHL | Nirantar today | | Backlog |
|---|---|---|---|---|
| Plan builder (price, trial, features, credits) | yes, trials ≤365 d, credits | price, trial, setup fee, features | 🟡 | P3-5 |
| Plan limits enforced | yes | stored, not enforced | 🔴 | P3-4 |
| Checkout link auto-creates account + snapshot | yes | create client flow (account first, then charge) | 🟡 | B16, P3-7 |
| Agency's own merchant account | yes (V1 Stripe, V2 multi-provider) | destination charge from platform account, no fee | 🔴 | P3-1 |
| Renewal, failed payment, auto-suspend | toggle, no grace | renewal + dunning (mock), 500 cap | 🟡 | B3, B7 |
| Client self-service upgrade/downgrade/cancel | toggles, retention offers | cancel only | 🟡 | P3-3 |
| Client billing portal | wallet, txns, invoices, cards | cards, invoices, cancel; seller shows "Nirantar CRM" | 🟡 | P3-8 |

### Wallets and rebilling
| Capability | GHL | Nirantar today | | Backlog |
|---|---|---|---|---|
| Agency wallet pays all usage | yes | yes | ✅ | — |
| Client wallet funded by agency's Stripe | yes | settles to platform for non-SaaS | 🔴 | P4-1 |
| Auto-recharge with retry caps | 7/day client, 12 agency, fallback cards | no single-flight, no cap, no idempotency | 🔴 | B5 |
| Hard stop at zero | yes | partial; several services bypass; overdraft via toggle | 🔴 | B10 |
| Low-balance alerts | banner (client email not built) | banner only | 🟡 | B12 |
| Markup per product | yes (1.05x–10x, defaults vary) | one % per agency/plan | 🟡 | P4-2 |
| Usage tied to provider cost | LC Phone/Email owned by HL | BYO accounts billed again | 🔴 | B11 |
| Rebilling dashboard (revenue/cost/profit) | 6 months, no fees | earnings counter; usage tab | 🟡 | P4-4 |

### Payments module
| Capability | GHL | Nirantar today | | Backlog |
|---|---|---|---|---|
| Products, invoices, estimates, links, coupons, subscriptions, refunds | yes | yes (fakes-tested) | ✅/🟡 | P5-* |
| Recurring invoices, partial payments, late fees, tips | yes | recurring yes; others no | 🟡 | P5-4 |
| Multiple gateways per channel | Stripe, PayPal, NMI, Square, Razorpay… | Stripe only | ❌ | P6-4 |
| Test mode separated | yes | leaks into production | 🔴 | B14 |
| Tax inclusive/exclusive per product | yes + automatic tax | one exclusive % per document | 🟡 | P6-2 |
| Credit notes, gap-free numbering | numbering prefix | no credit notes; races, deletable | 🔴 | P5-1 |
| Paid-for-less protection | n/a | invoice can be marked paid for less | 🔴 | B15 |

### India
| Capability | GHL | Nirantar today | | Backlog |
|---|---|---|---|---|
| Razorpay | one-time + fixed subscriptions; no SaaS/wallet | none | ❌ | P6-4 |
| RBI e-mandates | agency signups only | none | ❌ | P6-5 |
| GST invoices (GSTIN, SAC, place of supply) | agency tax ID only | free-text tax id, not printed | ❌ | P6-3 |
| INR end to end | per category currency | USD hard-coded; PDF prints ₹ as "?" | ❌ | P6-1 |

## 4. Prioritised backlog

**P0 = must land before any live money.** Sizes: S ≈ ≤1 day, M ≈ 2–5 days, L ≈ 1–3 weeks.

### Phase 2 — Core billing stabilization (all P0)
| ID | Item | Source | Size |
|---|---|---|---|
| B1 | Fail closed: no silent mock in production; mock rejects real card numbers; clear "payments not live" state | 01-C1, 02-D7, 03-C8 | S |
| B2 | Field-level/transactional writes for every BillingAccount change; wallet balance moved to its own doc | 01-C5, 02-D1, 03-C10 | M |
| B3 | Deterministic idempotency keys on every charge; pending invoice written before charging; claim the renewal period in a transaction | 01-C4, 03-C1 | M |
| B4 | Atomic usage posting: `UsageEvent/{ref}` create-if-absent + all debits in one transaction; rollups off the hot path | 02-D5, D10 | M |
| B5 | Auto-recharge single-flight lock + idempotency key + retry cap + notification | 02-D2 | S-M |
| B6 | Fix refund call; reverse wallet credit on top-up refund; audited platform adjustment action | 01-C2, 02-D9, 03-C5 | S |
| B7 | Paginated, ordered billingTick and payments ticks with timeout and per-account lock | 01-C4, 03-C2 | M |
| B8 | Platform webhook rewrite: `payment_intent.*`, `charge.refunded`, `charge.dispute.*`; transactional dedupe; ordering; current API payload shapes | 01-C3, 02-D8, 03-C6, C11, C12 | M |
| B9 | Suspending/deleting an agency pauses/cancels billing; resume restarts the period at now; block subscribe while suspended | 01-C6, C7, C8 | S |
| B10 | Overdraft controls: reservation for outbound sends, voice webhook check + call time limit, AI/premium checks, spend-block agency-only, paused accounts blocked | 02-D6, D12 | M |
| B11 | Stop billing usage that runs on customer-owned Twilio/SendGrid (owner decision D3) | 02-D3 | S |
| B9 | ✅ done | Platform suspension pauses renewals and dunning and blocks subscribe / trial / add-ons / pay; lifting it shifts the period end by the suspended time (SaaS clients too). Deleting an agency cancels its subscription, voids unpaid invoices, stops auto-recharge and cancels saved methods at the provider. Disputes: one transaction, only the platform `resume` lifts them. |
| B12 | ✅ done | `billing/notices.js` + `noticeEmails.js`: receipts, failed payment, trial ending 7/3/1 days, deletion reminders, low balance (agency and client, with opt-out); idempotent `BillingNotice` records. |
| B13 | ✅ done | Price snapshot (`price_snapshot`, `price_minor`, `plan_version`) at subscribe / trial / reactivate / renew; backfilled on the first tick; tied to the currency (cleared on the move to INR). Only the audited `admin_reprice` moves a subscriber to today's price. |
| B14 | ✅ done | Payments test mode unreachable once live Stripe is possible and after a live disconnect; `mockConnect` refuses while live; legacy `connect` goes through it. Test-mode money left out of stats and reports; test payments do not start workflows in production; test subscriptions stop renewing. |
| B15 | ✅ done | Each payment is booked against what the invoice still owes, in one transaction: `partially_paid` / `overpaid` / `currency_mismatch` / `needs_refund` flags. Checkout, test card and "Mark as paid offline" charge only the balance. Editing or voiding an invoice expires its open Checkout Session. |
| B16 | ✅ done | `createSaasClient`: one `SaasSignup` per request id; sub-account, SaaS plan and subscription written in the transaction that records the first payment; a failed charge removes the billing account and card; async payments create the client on success. |
| B18 | ✅ done | `billing/reconcile.js` (`billingReconcile`, nightly): provider payments vs invoices and the wallet ledger; settles stuck invoices; report in `BillingReconciliation`. |
| P3-6 | ✅ done | Interval switch credits unused add-on time and charges the new period; net credit becomes account credit. Credit is reserved at invoice creation and given back on void (no double use). |
| P5-1 | ✅ done | Numbers reserved in the transaction that creates the invoice / estimate, used numbers skipped; sent invoices are voided, never deleted. Credit notes (`PayCreditNote`, own series CN-1001 or `CN/26-27/0001`): by hand (full / partial, lowers what is owed), on every refund, and when an issued GST invoice is voided; never more than the invoice, idempotent per refund. A GST invoice is numbered only when it is issued, so deleting a draft leaves no gap. Non-GST drafts keep the old numbering (number at creation). |
| P7-5 | 🟡 partial | Undo of a sub-account deletion re-checks the plan limit under the create lock. Left: server gates for `white_label`, `app_marketplace`, SaaS module toggles. |
| P7-6 | ✅ done | Founding seat + per-agency + per-owner-email claims in one transaction with the trial; add-ons billed monthly during the free year; plan change inside the free year is free. |
| B12 | Billing emails: receipt, failed payment, trial ending 7/3/1 days, deletion reminders, low balance (agency **and** client) | 01-C14, 02-C | M |
| B13 | Price snapshot per subscriber (`price_cents`, `plan_version`) | 01-C15 | S |
| B14 | Payments test mode off when live; remove legacy `connect` path | 03-C16 | S |
| B15 | `recordPaid` amount check; expire Checkout Session when an invoice is edited | 03-C9 | S |
| B16 | Atomic SaaS client creation (no account without payment, no duplicates) | 03-C14 | S |
| B17 | Mock → live migration (recreate provider customers, force card re-entry) | 03-C7 | M |
| B18 | Nightly reconciliation (provider payments vs BillingInvoice/PayTransaction vs ledger) | 01-B15, 03-D10 | M |
| B19 | Emulator concurrency tests (parallel debits, duplicate webhooks, out-of-order events) + provider contract tests | all | M |

#### Status after the Razorpay backend (2026-11-20)

Code: `functions/src/billing/providers/` (interface, registry, Razorpay / Stripe / mock adapters), `service.js` (engine),
`api.js` (callable actions), `razorpayWebhook.js`. Tests: `functions/test/billing-razorpay.test.js`,
`billing-engine.test.js`, `billing-callable-razorpay.test.js`. Deploy steps: `docs/legacy-firebase/DEPLOY.md`, section "Razorpay".

| ID | Status | What landed / what is left |
|---|---|---|
| B1 | ✅ done | Registry fails closed: a set-but-broken `BILLING_PROVIDER` (razorpay / stripe / unknown) never falls back to the mock; money calls answer "Payments are unavailable" and renewals are skipped (no dunning). Unset in production keeps the mock (today's behaviour) with a loud log and `provider.live: false` in `summary` / `catalog`; `BILLING_STRICT=true` refuses it. Explicit `BILLING_PROVIDER=mock` in production accepts published test cards only. |
| B2 | ✅ done (fields) | Every BillingAccount write is a transactional field patch or a merge that keeps money fields (balance, credit, earnings, auto-recharge state) as stored; money fields change only inside transactions; lifecycle reminders use field updates. Left: moving the wallet balance to its own document (target architecture 3.6). |
| B3 | ✅ done | Pending invoice with a deterministic id before every charge; attempt key `<invoice>_a<n>` is the provider idempotency key / Razorpay order receipt; one `applyPaymentOutcome` for sync, checkout and webhook outcomes; per-account lease (`BillingLock`) for renewals, retries, plan changes, add-ons, pause, reactivation. |
| B4 | ✅ done | `billing/metering.js`: `UsageEvent/{u_<sha256(ref)>}` is created only if absent in the SAME transaction as the agency debit, the sub-account debit and the agency's earnings (duplicate / simultaneous callbacks post once). Roll-ups go to 8 shards per agency-month after the posting, idempotently (`rolled` on the event). Contention: 3 retries, then the event is queued (`status: "queued"`) and `billingUsageSweep` (every 10 min) posts it; if even that fails a prepaid send is refused. Tests: `billing-metering.test.js`. |
| B5 | ✅ done | Auto-recharge single-flight (claimed slot in a transaction), invoice id per claim, re-drive of an interrupted attempt with its own key, back-off 10 min / 1 h / 6 h / 24 h, switched off after 4 failures (BillingEvent `wallet.auto_recharge_failed` / `_disabled`; emails are B12). With Razorpay the recharge starts from `billingLockMirror` (send functions hold no secret); an uncertain provider error keeps the slot so the next run re-drives the SAME attempt key, and `billingUsageSweep` retries once a back-off is over. |
| B6 | ✅ done | Refund called with one object everywhere (Stripe adapter too, with an idempotency key); refunds recorded once per provider refund id, only on paid invoices, monotonic, in one transaction; an admin top-up refund holds the money from the wallet before calling the provider; dashboard refunds are floored at zero (`unrecovered_micros`). Left: an audited platform adjustment action. Platform `admin_adjust`: reason required, idempotent by request id, append-only `BillingAdjustment` with before/after balances and the admin uid, audited; "Adjust balance" dialog on Platform Agencies. |
| B10 | ✅ done | Prepaid (authorize-then-capture) charges for every outbound send the platform pays for: AI replies (auto **and** suggest mode), AI workflow steps, `aiAgentTest` (also rate-limited), premium actions, platform-key email, platform telephony. Hard $0 floor for outbound (`uncollected_micros`), inbound always recorded. Cached "OK" bounded by what the wallet could pay. Voice: checked per call in `voiceOutbound`, `timeLimit` from the balance when the platform pays for calls. Spend block: platform for agency wallets, agency for sub-account wallets. Paused / pending-deletion sub-accounts cannot send. |
| B11 | ✅ done | Owner decision D3 in one rule, `billing/whoPays.js`: usage on the customer's own Twilio / SendGrid is metered with charge 0 (`billed: false, reason: "own_provider"`); the wallet pays only for AI, premium actions and email on the platform's SendGrid key. Platform telephony can be switched on per service in `BillingConfig/usage_policy` (`platform_telephony`) for platform-managed credentials. |
| B7 | ✅ done | `billingTick` pages through all accounts ordered by id (no 500 cap), per-account lease, deterministic invoice per period, 540 s timeout, cursor saved after every page. `paymentsDailyTick` (level 3) also pages every step with no caps, shares a time budget and resumes from `BillingConfig/payments_tick_state`; recurring cycles and renewals are claimed in transactions with fixed ids. |
| B8 | 🟡 Razorpay done | `razorpayWebhook`: raw-body HMAC check, events stored once (`BillingWebhookEvent/razorpay_<id>`), normalized payment / refund / dispute / token events, order-id resolution, fetch-latest on failures, out-of-order safe. The legacy Stripe `stripeWebhook` is unchanged. |
| B17 | 🟡 partial | After the switch, mock-era USD accounts are not charged or dunned (renewals skipped, logged); a clean account moves to INR when it sets up a Razorpay method; accounts with a mock-era balance or credit are refused until migrated. Left: the owner's migration decision and script. |
| B19 | 🟡 partial | Concurrency / idempotency tests on `memoryDb` (real transaction retries): parallel top-ups, single-flight auto-recharge, usage debit during a renewal, overlapping ticks, crash between charge and write, duplicate / out-of-order webhooks. Left: the same on the Firestore emulator. |
| P3-2 | ✅ Razorpay | `requires_action` + Checkout for charges that need the customer (`invoice_pay_start` / `_complete`). |
| P6-4 | 🟡 level 1 | Provider interface + registry + Razorpay adapter on the platform account (cards, UPI AutoPay, eMandate tokens; Orders; Checkout; refunds; webhooks). Every call takes an optional `account` (`X-Razorpay-Account`). Left: agency onboarding (Embedded Payments / Partner Auth), SaaS charges on the agency's account (P3-1), level-3 Payments on Razorpay. |
| P6-5 | 🟡 mostly | INR 15,000 rule (card / UPI above the limit or the mandate max -> on-session), asynchronous outcomes, Razorpay-sent pre-debit notice (debit ~36 h later), mandate limits in `BillingConfig/razorpay`. Left: merchant-controlled pre-debit notices (`notification` on orders), renewal lead time so the debit lands on the renewal date. |
| P6-1 | 🟡 Payments done | Payments module: per-account currency (Settings; INR by default for an account in India), carried by every product, invoice, estimate, link, subscription, transaction, Stripe Checkout and test-mode charge; documents keep the currency they were made in (older USD data unchanged); PDFs print "Rs." with Indian grouping. Left: Unicode font in PDFs (₹ glyph). |
| P6-2 | ✅ GST | `billing/gst.js`: per-line rate (0/5/12/18/28/40) and HSN/SAC, CGST + SGST (same state) / IGST (other state) / zero-rated or IGST exports, half-up per line to the paisa, document discounts spread over lines. Left: tax-inclusive prices, cess, reverse charge supplies, SEZ. |
| P6-3 | ✅ done | Seller profiles: platform (`BillingConfig/tax_profile`, Platform Settings), agency (`billing_details.gst_seller`, Billing Details), sub-account (Payments -> Settings -> GST). Buyer GSTIN / state / country. Tax invoice / bill of supply / credit note PDFs, emails, receipts and the public pay page show GSTINs, place of supply, HSN/SAC, tax split and amount in words. FY series `<prefix>/<26-27>/<seq>` ≤ 16 characters: platform and agency series in `TaxDocCounter`, number reserved in the transaction that marks the invoice paid; Payments series in `PaySettings`, reserved when the invoice is issued. GSTR-1 CSV zip (B2B, B2CL, B2CS, CDNR, CDNUR, EXP, HSN B2B/B2C, documents issued). Left: e-invoicing (IRN / QR above ₹5 crore), GST on Payments subscription renewals (no tax invoice per renewal yet). |

#### GST invoicing: what the owner's CA should confirm

- **SAC 998315** (hosting and IT infrastructure provisioning, which covers application service provisioning) as the default for the platform's subscription and wallet top-ups; 998314 is custom software development and 998316 network management. Editable in Platform Settings.
- **18%** default rate everywhere; GST is **added** to platform and SaaS prices (they are pre-tax), so agencies pay price + GST.
- **Wallet top-ups** are invoiced with GST when paid (treated as an advance for platform services, a tax invoice in the same series), and refunds take only the pre-tax share out of the wallet. The alternative (receipt voucher now, tax invoice at consumption) is not built.
- **Agency as seller** of its clients' SaaS plans and wallets, although the platform's Razorpay account still collects the money (P3-1 not done).
- **Unknown buyer state** (B2C without an address): place of supply = supplier's state. A buyer with no country is treated as in India (no zero-rating without a known foreign address). Payment links are priced as same-state B2C sales.
- **Exports** are zero-rated under LUT unless "charge IGST on exports" is on; foreign-currency invoices are flagged in the GSTR-1 export for conversion; EXP rows carry the nominal rate with zero tax.
- **Account credit** pays part of a GST invoice (tax included); a plan change mixing unused-time credit and a new plan is taxed on its net value as one line.
- **Voiding** an issued Payments GST invoice issues a full credit note (instead of reporting it as cancelled); test-mode documents are left out of GSTR-1.
- B2CL threshold ₹1,00,000 (inter-state, unregistered); HSN summary split B2B / B2C.

### Phase 3 — Agency SaaS monetization
| ID | Item | Size |
|---|---|---|
| P3-1 | SaaS charges as direct charges on the agency's connected account (agency = merchant of record); block SaaS billing when disconnected/deauthorized | M-L |
| P3-2 | 3-D Secure / e-mandate recovery: pay link when off-session needs authentication | M |
| P3-3 | Client self-service upgrade/downgrade/cancel with proration rules and retention offer | M |
| P3-4 | Enforce SaaS plan limits on the server | M |
| P3-5 | Plan builder parity: trial up to 365 days, monthly credits, add-ons | M |
| P3-6 | Add-on proration on interval switch; credit-on-retry fix | S |
| P3-7 | Checkout link that creates the client account and applies the snapshot | M |
| P3-8 | White-label client invoices and portal (agency as seller) | S |

### Phase 4 — Usage rebilling and profit engine
| ID | Item | Size |
|---|---|---|
| P4-1 | Client top-ups settle to the agency's account; platform debits agency wallet at base | L |
| P4-2 | Rate cards per service: at cost / % markup / fixed / free; per-agency overrides | M |
| P4-3 | Capture provider's actual price (status callbacks / usage API); store cost, charge, markup, margin per event | M-L |
| P4-4 | Revenue / cost / profit reports per agency, client and service (full history, CSV) | M |
| P4-5 | Low-balance alerts to client owners; configurable grace period | S |

### Phase 5 — Payments and commerce
| ID | Item | Size |
|---|---|---|
| P5-1 | Gap-free numbering, void instead of delete, credit notes | M |
| P5-2 | Customer receipts; disputes flag the transaction and track outcome | S |
| P5-3 | Sales reports with date range and CSV, excluding test mode; paginate past 1,000 | S |
| P5-4 | Partial payments, late fees, multi-price products, coupon `max_uses` race fix | M |
| P5-5 | End-customer subscription portal | M |

### Phase 6 — Tax, currency, India
| ID | Item | Size |
|---|---|---|
| P6-1 | Per-account currency through totals, PDF (Unicode font) and UI | M |
| P6-2 | Tax engine: per-line, inclusive/exclusive, multi-component (CGST/SGST/IGST) | M |
| P6-3 | GST invoice fields: seller/buyer GSTIN, SAC/HSN, place of supply, FY series ≤16 chars, bill of supply for unregistered | M |
| P6-4 | Provider adapter interface; Razorpay adapter (Embedded Payments, Partner Auth, Subscriptions, recurring tokens, webhooks) | L |
| P6-5 | RBI e-mandates: pre-debit notice handling, ₹15,000 AFA limit, async charge outcomes | M |

### Phase 7 — Owner tooling, security, launch
| ID | Item | Size |
|---|---|---|
| P7-1 | Platform billing console: agencies × plan/status/renewal/failures; comp, extend trial, refund, credit, lift suspension | L |
| P7-2 | Plan catalogue in Firestore + editor (with price snapshot/grandfathering) | M |
| P7-3 | Platform MRR/churn/revenue dashboard | M |
| P7-4 | Platform announcements | S |
| P7-5 | Server gates for `white_label`, `app_marketplace`, SaaS module toggles; limit re-check on undo-delete | M |
| P7-6 | Founding offer: per-agency claim record, abuse caps, admin UI | S |
| P7-7 | Rules tests for every financial collection; load/contention tests; end-to-end acceptance of the 16 definition-of-done workflows | M |

## 5. Decisions only the owner can make

| # | Decision | Recommended default |
|---|---|---|
| D1 | Launch market and billing entity | Decide India vs international; one legal entity issues platform invoices, GST-registered from day one if India |
| D2 | Payment rail | **Decided 2026-11-20: Razorpay** (owner). Technology Partner / Embedded Payments for agency accounts; platform's own Razorpay account for agency subscriptions. Stripe code becomes legacy behind the provider adapter. |
| D3 | Phone/email ownership | Keep BYO Twilio/SendGrid for now and **stop billing that usage**; wallet only for platform-paid services (AI, platform email); platform-owned numbers later |
| D4 | Who is merchant of record for SaaS and client top-ups | The agency (direct charges on its own account); platform never holds client funds |
| D5 | Platform fee on agency revenue | 0% at launch |
| D6 | Markup limits | Default 0%, cap 10× (matches GHL), percentage + fixed |
| D7 | Negative balance | Hard $0 floor for outbound; inbound always recorded; only the agency/platform can extend credit |
| D8 | Auto-recharge | Min top-up 10 / max 5,000 (currency units); retry cap like GHL (7 client / 12 agency); notify both agency and client |
| D9 | Dunning | Full access 7 days (GHL: 21), retries 30 days, emails at each step |
| D10 | Proration | Upgrades now, downgrades at period end |
| D11 | Founding offer | One plan, one per verified owner/domain, add-ons billed, keeps the free year across plan changes |
| D12 | Unused wallet balance at cancellation | Refundable on request within retention window; promo credit not |
| D13 | Financial-record retention after workspace deletion | Keep billing/payments records 8 years (GST s.36); purge surrounding customer data |
| D14 | Tax questions | Confirm with a CA: SAC code, GST timing on wallet top-ups, e-commerce operator TDS/TCS exposure |

## 6. What happens next

**Provider decision (2026-11-20): Razorpay, not Stripe.** Consequences for the backlog:
- P6-4 (provider adapter + Razorpay adapter) moves into Phase 2 and becomes the rail every other item is built on.
- Stripe-specific items shrink to "keep it from breaking while it is legacy": B6 refund fix and B8 webhook fix land in the adapter's normalized form, B17 becomes "mock → Razorpay" migration.
- Currency becomes INR-first (P6-1), GST invoices (P6-3) and RBI e-mandate handling (P6-5) move ahead of Phase 5.
- Wallet auto-recharge follows e-mandate rules: ≤ ₹15,000 per debit without extra authentication, 24 h pre-debit notice, customer can skip → thresholds must cover ≥ 2 days of usage.
- Owner actions: open the platform Razorpay account, apply for the Technology Partner / Embedded Payments program (`platforms_marketplaces`), share **test-mode** keys so the adapter can be tested against Razorpay's test environment.

Phase 2 then starts with the four defects every audit flagged: B2 (whole-document writes), B4 (usage de-duplication race), B6 (refund call) and B7 (renewal cap), plus B1 (fail closed) so nothing pretends to take money. Each item lands with tests; financial concurrency tests run against the Firestore emulator (B19). Phases 3–6 depend on decisions D1, D3–D5.
