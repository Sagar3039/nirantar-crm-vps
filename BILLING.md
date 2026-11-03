# Billing (prototype, mock Stripe)

Everything money-related runs against a **mock payment provider**. No real money moves.
Going live = implement one file (`functions/src/billing/provider.js`) + a webhook handler.

## What exists

| Layer | Where in the app | Backend |
|---|---|---|
| Agency subscription (3 plans, monthly/yearly, trial, proration, cancel/resume, dunning) | Settings → Billing → Plan & Subscription | `billing` callable |
| Payment methods, billing history (printable invoices), billing details | Settings → Billing | `billing` |
| Wallet: top-up, auto-recharge, pause-when-empty, immutable ledger | Settings → Billing → Wallet; sub-account Settings → Billing | `billing` |
| Usage metering (SMS, WhatsApp, calls, email) + usage reports | Billing → Usage | hooks in `deliverSms`, `sendEmailInternal`, campaign email, voice webhooks |
| Add-ons (prorated) | Add-Ons page, Billing → Add-ons | `billing` |
| Rebilling (markup, sub-account wallets, agency earnings) | Billing → Rebilling | `billing` |
| SaaS Configurator (Stripe connect, plans, clients, MRR) | Reselling page | `saas` callable |
| Payments module (products, invoices, payment links, transactions, subscriptions, refunds, hosted pay page `/pay/:type/:token`) | Sub-account → Payments | `payments`, `publicPayments` |
| Status banner (trial ending / past due / inactive) | Agency layout | `billing` (summary) |
| Renewals + dunning | daily `billingTick` | `billing/service.js#tick` |
| Test sandbox (time travel, simulate usage, event log) | Billing → Test Sandbox | `billing` (sandbox) |

## GoHighLevel parity (checked against HighLevel's published pricing + LC Phone/Email help-center pages)

**Matches GHL**
| Area | GHL | Here |
|---|---|---|
| Plans / price | Starter $97, Unlimited $297, Agency Pro (SaaS Pro) $497; annual = ~2 months free | same (`PLANS`) |
| Starter | up to **3** sub-accounts; no API, no white-label, no snapshots, no SaaS | same |
| Users & contacts | **unlimited on every plan** | unlimited on every plan |
| Unlimited | unlimited sub-accounts, API, white-label, snapshots, memberships, **rebilling at cost** | same |
| Agency Pro | SaaS mode, **rebilling with markup**, AI, SaaS configurator | same; markup is rejected on Unlimited |
| Wallet | prepaid, auto-recharge below a threshold, Settings → Billing → "Wallet & Transactions" | same tab name and behaviour |
| Who pays usage | agency wallet always pays the base rate; with rebilling the client wallet is charged base × markup and the agency keeps the difference | same (`recordUsage`) |
| Sub-account wallet | only exists when the agency rebills | hidden unless rebilling is on |
| Rates (US) | SMS $0.0079/seg in+out, MMS out $0.02 / in $0.01, outbound call $0.018/min (incl. client minutes), inbound $0.0085, recording $0.0025/min, transcription $0.024/min, email $0.675/1,000, premium workflow action $0.01 | same (`RATE_CARD`) |
| Add-ons | optional paid extras (AI, premium workflow actions, white-label app...) | same; each unlocks its feature |
| SaaS mode | Stripe connect, your own plans, trials, setup fee, rebilling markup, client sign-up | same (no public order form yet) |
| Payments app | products, invoices, payment links, subscriptions, transactions, hosted pay page | same |

**Metered at runtime now:** outbound SMS/WhatsApp, **inbound SMS/WhatsApp**, campaign + workflow email, outbound/inbound call minutes,
**call recordings**, **premium workflow actions** (custom webhook; blocked without the Workflow Premium add-on).

**Known differences / not built (be aware)**
- Free trial length: HighLevel pages disagree (14 vs 30 days). Set `TRIAL_DAYS` in `core.js`; landing page says 14.
- Not built: phone-number rental ($1.15 local / $2.15 toll-free per month), A2P 10DLC campaign fees, call-transcription / AMD / voicemail-drop /
  conference metering (the app has no such features), Content AI / Reviews AI usage, recording storage fee, international rates,
  per-client wallet funding through the agency's own Stripe, coupons / promo codes, taxes, public SaaS order-form page, snapshots attached to SaaS plans.
- Tool tiers per plan inside a sub-account (e.g. what Starter includes) are inferred from GHL's plan descriptions, not a published matrix.
- Prices/rates come from third-party and help-center pages that sometimes disagree (e.g. SMS $0.0079 vs $0.00747, outbound call $0.014-$0.0202). Treat `RATE_CARD` as editable.

## Plan access (what each plan shows)

One matrix drives everything: `PLANS` in `functions/src/billing/core.js`. The `access` Cloud Function turns the
agency's plan + add-ons (+ a SaaS client's own plan) into `modules`, `features`, `limits`; the UI hides what is not
included and shows an upgrade wall on direct URLs; the backend enforces limits and blocks sending independently.

| | Starter | Unlimited | Agency Pro |
|---|---|---|---|
| Sub-accounts | 3 | unlimited | unlimited |
| Users / contacts | unlimited | unlimited | unlimited |
| Core tools (conversations, calendars, contacts, opportunities, payments, phone, recordings, marketing, automation, sites, reputation, reporting, media) | yes | yes | yes |
| Memberships, App Marketplace | - | yes | yes |
| AI Agents | add-on | add-on | included |
| Account Snapshots | - | yes | yes |
| API keys + Private Integrations | - | yes | yes |
| White-label settings (Domain Purchase, Custom Menu, System Emails) | - | yes | yes |
| Rebilling at cost + Stripe settings tab | - | yes | yes |
| Rebilling with markup | - | - | yes |
| Reselling / SaaS Configurator | - | - | yes |

Add-ons: *Conversation AI* unlocks AI Agents + "Workflow - External AI Models"; *Workflow Premium Actions* unlocks the settings tab and
the webhook workflow action. SaaS clients only get the tools in their SaaS plan, never more than the agency's plan.
Inactive subscription => "Subscription inactive" wall everywhere except Settings/Billing, and sending is blocked server-side.
Platform admins are never restricted and can preview any plan: Billing → Test Sandbox → "Preview a plan".

Server-side enforcement: sub-account creation (`createSubAccount` callable; Firestore rules no longer allow direct creation), SaaS client
onboarding, sending when inactive, wallet-empty blocking, rebilling markup, premium workflow actions. Not enforced: contact count (unlimited anyway),
API-key creation (that tab is still a placeholder screen).

## Test cards
`4242 4242 4242 4242` succeeds · `4000 0000 0000 0002` declined · `4000 0000 0000 9995` insufficient funds at charge ·
`4000 0000 0000 0069` expired · `4000 0000 0000 0127` bad CVC · `4000 0000 0000 0341` saves, then every charge fails (use to test dunning).
Any future expiry, any CVC.

## Quick demo script
1. Settings → Billing: you are on a 14-day trial. Add card 4242… → Plan tab → subscribe to **Agency Pro**.
2. Settings → Stripe → Connect. Reselling → create plan → Add SaaS client (card 4242…).
3. Billing → Rebilling: enable, 50% markup. Test Sandbox → simulate 200 SMS for the client. Check Wallet / Usage.
4. Add card 4000 0000 0000 0341 as default → Test Sandbox → "Advance to next renewal" ×3 → past_due → unpaid.
5. Open a client sub-account → Payments → Settings → Connect → Products → Invoice → Send → open the copied link and pay.

## Going live with real Stripe (checklist)
1. `provider.js`: implement `createCustomer, attachCard, detachCard, charge, refund, createConnectAccount` with the `stripe` SDK; set `BILLING_PROVIDER=stripe`. Keys via `defineSecret`.
2. Replace `CardDialog` with Stripe Elements (`@stripe/react-stripe-js` is already a dependency); send a `payment_method` id instead of raw card fields. **Remove raw-card handling from `api.js`/`core.validateCard` - never accept card numbers on your server.**
3. Prefer Stripe-native Subscriptions/Invoices over `renew()`: add a `stripeWebhook` function (signature-verified, idempotent via event id) that updates `BillingAccount`; keep `tick` only as a reconciliation job.
4. Remove the Test Sandbox tab + `sandbox` action; keep `BillingEvent` as an audit log.
5. Real Stripe Connect OAuth for agency/sub-account connections; payouts/fees per your model.
6. RBI e-mandates (India recurring INR) / tax (GST) / invoice numbering: confirm with your accountant and Stripe India docs.
7. Move invoice numbers to a transactional counter; add Firestore composite indexes if you add `orderBy` queries.
8. Decide the Twilio model: usage metering here assumes you can bill usage (platform-owned Twilio). With bring-your-own-Twilio the carrier cost is on the customer's Twilio account.

## Known limits of the prototype
- Rate card values and the three plan prices are placeholders (`functions/src/billing/core.js`), editable in code only.
- Landing-page pricing (Starter $49 / Growth Pro $149 / Agency Unlimited $399) is NOT linked to this catalog.
- Existing agencies get a 14-day trial the first time billing is read; after that sending/UI is paused until they subscribe. Seed `BillingAccount` docs (status `active`) for agencies you want to grandfather.
- Payment-link subscriptions are created but not auto-renewed in the mock.
- Inbound SMS and workflow premium actions are in the rate card but not yet metered at runtime.
- Usage dedupe/overdraft is best-effort; wallet ledger writes are transactional.
