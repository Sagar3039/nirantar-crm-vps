# How GoHighLevel's SaaS billing works (research, 2026-11-20)

Sourced from HighLevel's help center, pricing page and ideas/changelog boards. "(snippet)" = seen only in search-result text, less certain. HL = HighLevel.

## 1. Platform → agency

- **Plans:** Starter $97/mo (3 sub-accounts), Unlimited $297/mo, Founder/"Pro" $497/mo, Enterprise (custom). Unlimited contacts/users on all. Annual prices are mislabeled on the live page (DOM pairs Unlimited with $4,970/yr, Founder with $2,970/yr; third parties say the reverse). — https://www.gohighlevel.com/pricing, https://help.gohighlevel.com/support/solutions/articles/155000001156-highlevel-pricing-guide
- **Unlocks:** Unlimited — white-label desktop app, basic API, pass-through billing (rebilling without markup). $497 — SaaS mode, rebilling with markup, AI Employee rebilling, SaaS Analytics. Enterprise — higher API limits, white-label mobile, HIPAA, CSM.
- **Add-ons:** white-label mobile app $497/mo; HIPAA $297/mo (cannot be turned off); Premium Support $500/mo; WL Zap $50/mo; setup $1,000 one-time.
- **Trial:** 14 days, card required, billing starts automatically; usage fees apply during trial. 30-day trial only via affiliate links.
- **Failed payment:** access kept **21 days**, retries up to **30 days**, manual retry in Settings > Billing; don't resubmit while "Processing payment". — https://help.gohighlevel.com/support/solutions/articles/48001208376-billing-related-questions-for-agencies
- **Cancel:** reason + ≥30-word feedback; data deleted after 90 days; reactivation restores data. Pausing: docs contradict themselves ($27 pause plan vs "cannot be paused").
- **Plan changes:** prepaid; upgrades charged immediately with proration credit; downgrades show proration before confirm; downgrade doesn't cancel add-ons/numbers; yearly→monthly only via support.
- **Wallet vs subscription:** separate; wallet credits can't pay the subscription; ACH only for wallet recharges ≥ $1,000; no PayPal/checks. Refunds reviewed case by case (third party: "all fees non-refundable", wallet forfeited 30 days after cancellation).

## 2. SaaS mode (agency → clients)

- **V1 vs V2:** V1 — Stripe is the system of record, one agency Stripe account. V2 — an "Agency Sub-Account" is the system of record, multiple providers. Run side by side, no migration. — https://help.gohighlevel.com/support/solutions/articles/155000007968
- **Providers for SaaS:** Stripe, Authorize.Net, NMI, Square = yes; PayPal, Razorpay = no. Non-Stripe went live April 2025 after a 517-vote request. Stripe Connect type and any HL application fee are **not documented**.
- **Plan builder** (SaaS Configurator > Plans & pricing): Category (defines upgrade path; one currency per category, locked once sold), monthly/annual pricing, features & snapshot, add-ons, marketplace apps, trial & credits, usage billing. Trial max raised 30 → **365 days**; price floor removed ($1+). Monthly complimentary credits per plan, overridable per sub-account. Setup fees: V2 "coming soon"; V1 only per third parties. — https://help.gohighlevel.com/support/solutions/articles/155000008015-getting-started-with-the-saas-configurator
- **Selling:** V1 imports the Stripe price into a funnel order form; V2 product lives in the Agency Sub-Account; "Copy Sale Link". On payment: sub-account created/linked, snapshot applied, subscription active/trialing. Manual subscriptions with "Special Price".
- **Renewals/changes:** V1 — Stripe handles renewal + proration via a sync bridge (hand edits in Stripe may not sync). V2 — **no proration**, no self-reactivation; interval-change rules contradict between docs.
- **Client self-service:** per-client toggles allow upgrade/cancel ("Modify Subscription" in Settings > Company Billing) (snippet). Downgrade settings: agency-defined reasons, optional % retention discount (V1), takes effect next cycle without proration, "Keep My Plan" before effective date, downloadable activity log. — https://help.gohighlevel.com/support/solutions/articles/155000006450
- **Disabling SaaS** cancels the subscription and **deletes the wallet** (balance emailed to agency); refunds manual.
- **Non-payment:** "Suspend sub-account when SaaS subscription fails" toggle, **off by default**; triggers on canceled/past_due/incomplete/incomplete_expired; pay-to-reactivate screen; agency keeps access; **all workflows set to draft** and must be republished; **no grace period**. — https://help.gohighlevel.com/support/solutions/articles/48001230403
- **Tax:** Stripe Automatic Tax for V1 only (automatic/inclusive/exclusive, tax codes); active subscriptions keep old settings.
- **Client billing page** (Settings > Billing): wallet + complimentary credits, transactions, invoices (PDF; "External" badge), SaaS/reselling/app subscriptions, cards with primary card. Agency users can also pay with "Agency Card".

## 3. Wallets and rebilling

- **Money flow:** HL **always charges the Agency Wallet** for all usage. With rebilling on, the **agency's Stripe** charges the client's card to preload the **sub-account wallet**. HL never charges a sub-account directly. Subscriptions (e.g. WhatsApp $10) go to the card, not the wallet. New SaaS sub-accounts have rebilling with markup **on by default**. — https://help.gohighlevel.com/support/solutions/articles/155000002095
- **Auto-recharge:** amount + threshold (examples $50/$25, $200); **cannot be disabled**; "Smart Adjustment" bumps the amount a tier if triggered >3 times in 7 days (can be turned off).
- **Failed recharge:** client wallets up to **7 attempts, 1/day**; agency wallet up to **12 attempts (4/day × 3 days)**; capped because retries were getting Stripe accounts suspended; falls back to other saved cards; manual recharge resets the counter. — https://help.gohighlevel.com/support/solutions/articles/48001207115
- **At zero:** low-balance banner; at ≤ $0 with an uncharged card, all outgoing SMS/email stop, no grace. Low-balance email/SMS to client owners **not built** (open request).
- **Markup:** LC Phone pass-through fees (A2P, carrier, caller ID) get a fixed 5% then the agency multiplier (no stated max). WhatsApp 1x–10x, default 1.05x. Workflow Pro default 1.2x. Email verification: Unlimited 1.05x fixed, Pro 1.05x–10x. Marketplace usage apps: no limit.
- **Underlying costs:** LC Email $0.675/1,000; validation $2.50/1,000. Numbers $1.15/mo local, $2.15/mo toll-free. SMS $0.00747/segment + carrier fees. Voice $0.0166/min out, $0.01165/min in, full minutes rounded up. Recording $0.0025/min. A2P $22.50 or $64 one-time + up to $10.50/mo per campaign. AI Employee $20/$50/$97 per sub-account/mo; voice $0.045/min + TTS + tokens; extra usage **paused by default** when allowance runs out. Workflow Pro tiers $10/10k → $50/65k executions. — https://help.gohighlevel.com/support/solutions/articles/48001223556, https://help.gohighlevel.com/support/solutions/articles/155000006652

## 4. Sub-account Payments tab

- **Gateways:** Stripe (cards, wallets, BNPL, ACH on invoices, SEPA, iDEAL, Link, readers for POS), PayPal, Authorize.Net, NMI, Square, Razorpay, custom providers; support differs per channel; provider per channel; separate Live and Test mappings. — https://help.gohighlevel.com/support/solutions/articles/155000006075
- **Invoices:** editable number, flat/% discounts, payment schedules, tips, late fees, partial payments, attachments, record payment. Prefixes ≤ 10 chars (snippet). Recurring invoices: daily…custom, end date or N occurrences, send in advance, no reminders by default, auto-pay from saved card (snippet).
- **Estimates:** email/SMS, convert manually or on acceptance (snippet). **Text-to-pay** from Conversations (snippet). **Coupons:** % or fixed; once / N months / forever (snippet).
- **Subscriptions:** update, pause for a duration, resume, cancel (snippet). **Refunds:** full or multiple partials up to the original; paid invoice can't be voided until refunded.
- **Processing fee/surcharge** (% with label). **Taxes:** global inclusive/exclusive + per-product override; automatic tax by nexus (snippet).
- **India:** Razorpay supports one-time and fixed-duration subscriptions but **not SaaS mode or wallet recharges** (no off-session charging). SaaS clients in India need a billing address (RBI); auto-recharge fails on 3DS-only cards. HL registers RBI e-mandates for Indian **agency** signups. Agency GST tax ID supported (snippet). No GST e-invoicing/HSN/SAC documented (third-party only).

## 5. Usage visibility

- **Agency Wallet & Transactions:** spend overview, top spender, spikes, 6-month spend by activity, breakdown by sub-account/activity/source, transaction table with running balance, filters, Export Center (scheduled exports). — https://help.gohighlevel.com/support/solutions/articles/155000007776
- **Rebilling dashboard:** revenue, cost, profit by product; filters; **last 6 months only**; excludes Stripe fees/refunds/settlement timing; export has **no profit column**. — https://help.gohighlevel.com/support/solutions/articles/155000004173
- **Per-client reselling breakdown** (snippet). **SaaS Analytics** ($497 only): MRR components, ARPA, churn, normalized to USD, CSV by email.
- **Client view:** wallet, transactions, invoice PDFs; some charges appear 6–24 h late.

## 6. Integrity practices and pain points

- Documented: don't retry while processing; retry caps + fallback cards; refund only the remaining wallet balance (more creates a Stripe-vs-wallet mismatch); V1 sync bridge only covers supported changes.
- Pain points: 17 of 40 newest 1–2★ Trustpilot reviews are billing (surprise wallet charges, post-trial charges, refunds denied, hard cancellation); no grace period before suspension; recharge-failure emails go to agency not client; auto-recharge continued after account disabled (66 votes); Stripe bans/held funds; V2 gaps (no proration, retention, self-reactivation, setup fee, tax); markup configured in ≥5 places with different defaults.

## Unknown / unverified

Stripe Connect type and HL application fee; auto-recharge defaults/minimums; max markup for phone/email/AI; "99 plans" limit; V2 setup fees/tax; annual price mapping; agency-wallet-at-zero behaviour beyond "LC services halted"; SaaS V1 dunning; invoice number sequencing; GST/INR for agencies; changelog dates.

## Top 10 things a GHL agency looks for in a competitor's billing

1. Usage rebilling with per-product, per-client markup, on by default, money landing in the agency's own merchant account.
2. Plan builder: tiers, monthly/annual, trials up to 365 days, setup fees, feature toggles, snapshot at signup, monthly included credits.
3. Checkout link that auto-creates the client account, logins and template.
4. Provider choice beyond Stripe (NMI, Authorize.Net, Square; Razorpay with real off-session recurring for India).
5. Prepaid wallet with agency-controlled auto-recharge, hard stop at zero, low-balance alerts to both agency **and client**, configurable grace period.
6. Auto-suspension with grace period, pay-to-reactivate screen, no side effects like unpublishing workflows.
7. Client self-service: upgrade/downgrade/cancel with retention offers, cards, invoice PDFs, usage at the client's price.
8. Correct proration and monthly↔annual switching.
9. Dashboards: MRR/churn plus rebilling revenue, cost and **net profit after processor fees** per client/product, full-history export.
10. Tax and payments parity: automatic tax, inclusive/exclusive, GST/HSN for India, invoices, recurring invoices, estimates, text-to-pay, coupons, partials, late fees, test mode, refunds that reconcile with the wallet.
