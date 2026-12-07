> **Legacy (Firebase era).** Written for Cloud Functions. Current billing docs: [docs/vps/BILLING.md](../vps/BILLING.md) and [docs/billing/](../billing/README.md).

# Billing

By default everything money-related runs against a **mock payment provider** (test mode: Stripe test cards only, no real money).
Set `BILLING_PROVIDER=stripe` and the Stripe keys to take real payments - see "Going live" below.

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
Locked account => lock screen everywhere except Settings/Billing (see "Account lifecycle"), and sending is blocked server-side.
Platform admins are never restricted and can preview any plan: Billing → Test Sandbox → "Preview a plan".

Server-side enforcement: sub-account creation (`createSubAccount` callable; Firestore rules no longer allow direct creation), SaaS client
onboarding, sending when inactive, wallet-empty blocking, rebilling markup, premium workflow actions. Not enforced: contact count (unlimited anyway),
API-key creation (that tab is still a placeholder screen).

## Account lifecycle (GoHighLevel parity)

Rules live in `functions/src/billing/core.js` (constants + `accessFor`), `service.js` (transitions) and `lifecycle.js` (data side effects).

| Agency status | Who can use the app | Sending | Data |
|---|---|---|---|
| `incomplete` (signed up, no card) | owner sees only the Start-trial screen (pick plan + card, $0 today); sub-account users: "contact your agency" | blocked | kept |
| `trialing` (14 days, card on file) | everyone | allowed | kept; plan auto-billed at trial end, failure -> `past_due` |
| `active` | everyone | allowed | kept |
| `past_due` | everyone for **21 days** after the first failure (banner with countdown), then locked | allowed in grace, blocked after | retries on day 3, 7, 14, 21, 30 |
| `unpaid` (still failing on day 30) | locked; owner can pay from Settings -> Billing | blocked | **deleted 90 days later** |
| `canceled` / `trial_expired` | locked; owner reactivates by choosing a plan | blocked | **deleted 90 days later** |
| `paused` ($27/mo Pause plan) | nobody (agency + all sub-accounts); owner can reactivate | blocked | kept while paid; workflows moved to draft, SaaS client subscriptions cancelled |
| `suspended` (chargeback) or Agency `status: suspended` (platform admin) | nobody; only a platform admin can lift it | blocked | kept, never auto-deleted |

- Deletion reminders are logged (`BillingEvent agency.deletion_reminder`) at 60, 30 and 5 days left; the agency, its sub-accounts, users (and their Firebase Auth logins) and all tenant data are purged by the daily `lifecycleTick`. Invoices, wallet ledger and billing events are kept. Reactivating before then cancels the purge.
- Downgrades are refused until the agency is within the smaller plan's sub-account limit.
- Sub-accounts (Agency -> Sub-Accounts -> Pause / Delete): pausing locks its users out, moves its published workflows to draft and shows agency admins a banner. Delete is undoable for 24 hours, then the sub-account's data is purged. Workflows are never republished automatically.
- SaaS clients: with "Auto-pause" (on by default, Reselling -> Clients) a failed payment or cancellation locks the client and drafts its workflows; the client's account admin can add a card on the lock screen and access returns as soon as the payment succeeds. "Let clients cancel" adds a cancel button to the client's Settings -> Billing.
- Wallet: new accounts pause sending at $0 and, with auto-recharge on, below half the recharge threshold (an auto-recharge is tried first). The toggle stays because sub-accounts here use their own Twilio.
- Not built: phone numbers are not released after 14 days (they live in each agency's own Twilio account), reminder **emails** (events only), deleting Storage files on purge, and Firestore-rules-level lockout (locks are enforced in the UI and in every server-side send/create path).
- `stripeWebhook` now requires a Stripe-style `Stripe-Signature` header signed with `BILLING_WEBHOOK_SECRET`; without the secret it rejects every call.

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
The code for live Stripe is in place; it is switched on with configuration only.

What is built:
- `stripeProvider.js` (BILLING_PROVIDER=stripe): customers, off-session PaymentIntents, refunds, SetupIntents.
- Cards: every "add a card" dialog uses Stripe Elements (`StripeCardForm.jsx`) when the server is live. The browser
  confirms a SetupIntent (3-D Secure handled there) and the server only ever receives a `pm_` id; brand / last 4 /
  expiry are read back from Stripe. Raw card numbers are refused in live mode.
- SaaS mode: "Connect Stripe" runs Stripe Connect OAuth (shared callback `paymentsStripeOAuthCallback`, state marks
  agency connections); SaaS clients are charged with destination charges to the agency's connected account.
- Test cards and the Test Sandbox are hidden / refused in live mode.

To switch it on:
1. Secrets / env: `BILLING_PROVIDER=stripe`, `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_CONNECT_CLIENT_ID`,
   `STRIPE_WEBHOOK_SECRET` (sub-account payments) and `BILLING_WEBHOOK_SECRET` (agency billing webhook).
2. In the Stripe dashboard: enable Connect (Standard accounts, OAuth), add the redirect URI of
   `paymentsStripeOAuthCallback`, and point webhooks at `paymentsStripeWebhook` / `stripeWebhook`.
3. Run one real end-to-end check in Stripe test mode (sk_test_ keys): start a trial with 4242..., renew via the
   daily tick, connect an agency, sell a SaaS plan, refund.
4. Tax (GST / VAT), invoice numbering and RBI e-mandates for Indian recurring cards: confirm with your accountant.

## Known limits of the prototype
- Rate card values and the three plan prices are placeholders (`functions/src/billing/core.js`), editable in code only.
  The marketing pages quote them; `tests/landing-links.test.js` fails if they drift apart.
- An agency with no `BillingAccount` yet (including existing agencies that never opened billing) starts as `incomplete` and must add a card to start its trial. Seed `BillingAccount` docs (status `active`) for agencies you want to grandfather. Existing `trialing` accounts without a card still expire to `trial_expired`.
- Payment-link subscriptions are created but not auto-renewed in the mock.
- Inbound SMS and workflow premium actions are in the rate card but not yet metered at runtime.
- Usage dedupe/overdraft is best-effort; wallet ledger writes are transactional.
