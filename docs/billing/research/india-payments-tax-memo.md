# Decision memo: payments, wallets and tax for an India launch

Research only, 2026-11-20. **Not legal or tax advice.** Labels: [OFF] official/primary source read; [OFF-x] official, excerpt only; [SEC] secondary; [UNCLEAR] conflicting or unknown; (pre-2025) older source.

**Headline:** Stripe is a poor fit as the main India rail. Use **Razorpay** (Cashfree as backup):
- **Agency → client:** each agency gets its **own** Razorpay account via Razorpay's Technology Partner / Embedded Payments program (the Stripe Connect Standard equivalent).
- **Platform → agency:** the platform's own Razorpay account.
- **Wallets:** closed-system ledgers only, spendable only with the entity that collected the money.
- **Funds:** the platform never pools client money.

## 1. Providers

### Stripe India
- **Invite-only** for Indian businesses. [OFF] https://support.stripe.com/questions/india-faq
- RBI: PA-O only since 15.01.2024; cross-border (PA-CB) application withdrawn 12.07.2024. [OFF] https://rbi.org.in/Scripts/PublicationsView.aspx?id=12043, https://www.rbi.org.in/Scripts/bs_viewcontent.aspx?Id=4236
- **No UPI, Netbanking, BNPL or EMI.** Visa/Mastercard domestic + international; Amex international only. [OFF] https://support.stripe.com/questions/supported-payment-methods-currencies-and-businesses-for-stripe-accounts-in-india
- Recurring on Indian cards needs an e-mandate. Mandates work only via **Subscriptions** (not PaymentIntents/SetupIntents). 26 h wait before each off-session debit. UPI off-session > ₹15,000 unsupported. [OFF] https://docs.stripe.com/india-recurring-payments
- Connect India: no separate charges & transfers; on-behalf-of destination charges limited; cross-border direct charges only **without** application fee. [OFF] https://support.stripe.com/questions/stripe-india-support-for-marketplaces
- Video KYC (PAN + Aadhaar via DigiLocker, physically in India) mandatory since 1 Jan 2026. [OFF] https://support.stripe.com/questions/video-kyc-for-india-onboarding
- [UNCLEAR] whether domestic Connect Standard + direct charges + application fee works. Only Stripe sales can confirm.
- **Implication:** the current Stripe Connect Standard design probably can't launch in India without an invite, and would have no UPI.

### Razorpay
- RBI: PA-O, PA-P, PA-CB (inward/outward) since 19.12.2023. [OFF]
- **Subscriptions:** cards, UPI, eMandate; no-AFA debits up to ₹15,000; international cards settle in INR; add-ons deprecated; amount/quantity change on live card subscriptions only; debit initiated 24–36 h ahead (docs inconsistent) → not for variable/usage billing. [OFF] https://razorpay.com/docs/payments/subscriptions/faqs
- **Recurring Payments API (tokens):** cards, UPI AutoPay, eMandate, Paper NACH; authorise → tokenise → charge by API; UPI `as_presented` frequency, `max_amount` required → the right tool for usage billing and auto-recharge. [OFF] https://razorpay.com/docs/payments/recurring-payments/
- **Invoices/Payment Links:** "GST-compliant", but no documented GSTIN/SAC/place-of-supply fields; no tax on foreign-currency invoices → generate GST invoices yourself. [OFF] https://razorpay.com/docs/payments/invoices/
- **Route** (platform is merchant of record): new eligibility — FY domestic turnover > **₹40 lakh** or exports > ₹5 lakh, linked account must face the customer, written use-case; not available to a platform at launch. [OFF] https://razorpay.com/docs/payments/route/
- **Technology Partner / Embedded Payments** (closest to Stripe Connect): sub-merchant's own account accepts the payment; platform fee via split to platform's linked account; Razorpay deducts TDS on platform charges; needs `platforms_marketplaces` tag via sales. Onboarding/KYC APIs; Partner Auth (`X-Razorpay-Account`) covers Payment Gateway, Links, QR, Smart Collect, **Subscriptions**, **Recurring Payments** on the sub-merchant account. [OFF] https://razorpay.com/docs/partners/technology-partners/embedded-payments/, https://razorpay.com/docs/partners/platform/control-of-funds, https://razorpay.com/docs/partners/aggregators/partner-auth/
- [UNCLEAR] whether the platform-fee split falls under Route's ₹40 lakh rule.
- Webhooks `subscription.charged`, `payment.captured`; HMAC-SHA256 over raw body.

### Cashfree
- RBI: PA-O, PA-P, PA-CB since 19.12.2023. [OFF]
- Subscriptions: UPI AutoPay ₹15,000 no-AFA / ₹1 lakh with AFA; Indian cards ₹15,000 no-AFA; international cards and eNACH up to ₹1 crore; frequencies incl. **ad-hoc**; UPI AutoPay activation on request. [OFF] https://www.cashfree.com/docs/payments/subscription/payment-modes
- Easy Split: vendor KYC; GSTIN needed only above ₹20 lakh settlements per PAN in 12 months; 0.2% per split. Embedded Payments: each merchant own account and KYC, onboarding API, activation webhooks; platform-fee mechanism undocumented. [OFF]

### PayU
- RBI: PA-O, PA-P, PA-CB since 13.05.2025. Split settlements: child merchants can't transact themselves (platform-collects model). No own-account partner model found. [OFF/UNCLEAR]

**Own account per agency + optional platform fee:** Razorpay Embedded Payments (best), Cashfree Embedded (fee undocumented), Stripe Connect India (invite-only, restricted). Route / Easy Split / PayU split = platform collects (merchant of record).

## 2. RBI rules

### E-mandates
"Digital Payments – E-mandate Framework, 2026" (RBI/DPSS/2026-27/396, 21 Apr 2026) replaces earlier circulars. [OFF] https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13374
- Covers recurring card/PPI/UPI debits; registration and first debit need AFA; fixed or **variable** amounts within an overall cap (figure not stated, [UNCLEAR]); customer may set a max.
- **No-AFA limit ₹15,000 per debit** (₹1,00,000 for insurance, mutual funds, credit card bills).
- **Pre-debit notice ≥ 24 h** with merchant, amount, date, mandate ref, reason; customer can opt out; **only FASTag/NCMC auto-replenishment exempt**; post-debit alert required; no fee for the mandate facility.
- UPI AutoPay: same ₹15,000 / ₹1 lakh thresholds; above needs UPI PIN. [OFF-x] NPCI consolidated circular 2026.

### Auto-recharge is effectively a recurring mandate
Only FASTag/NCMC are exempt; Stripe treats any off-session merchant-initiated Indian debit as in scope. Consequences: every auto-top-up lands 24–36 h after trigger, stays ≤ ₹15,000 without authentication, and the customer can skip it. (Application to a CRM wallet is inference; confirm with provider.)

### Card storage
No card data stored outside issuers/networks since 1 Oct 2022; merchants may keep last 4 + issuer. Reiterated in the 2025 PA direction (Annex-1, 2.1). [OFF]

### Wallets and PPI licensing
- **Closed-system PPIs** — usable only for the issuer's own goods/services, no cash withdrawal, no third-party settlement — are **not RBI-regulated** (PPI MD para 2.1, updated 30 Sep 2026). [OFF] https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=12156
- Multi-merchant wallets need authorisation (small PPI ₹10,000/month load; full-KYC ₹2 lakh balance).
- A platform wallet clients could use to pay agencies = multi-merchant PPI → avoid. Platform credits for platform services, and agency credits held in the agency's account for that agency's services, fit closed-system (inference; lawyer to confirm). [UNCLEAR] refund of unused balance vs "cash withdrawal"; who is the issuer when the platform runs the ledger; expiry.

### Payment Aggregator licensing
PA Master Direction RBI/DPSS/2025-26/141 (15 Sep 2025, updated 11 Nov 2026). [OFF] https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=12896
- A PA aggregates customer payments to merchants and settles to them; gateways that never touch funds are outside.
- PAs can't run marketplaces; third-party payouts from escrow only if merchant turnover ≥ ₹40 lakh (₹5 lakh exporters) and payee deals with payer (mirrors Route).
- Licensed PA needs ₹15 crore net worth (₹25 crore by year 3), escrow, merchant KYC, FIU-IND. [SEC]
- **If the platform collected client money into its own account and paid agencies, that is PA activity.** Stay outside by having each agency be a merchant of a licensed PA (Razorpay/Cashfree Embedded, Stripe Connect Standard) so money never passes through the platform.

## 3. GST for SaaS

- **Rate 18%** (9+9 CGST/SGST or 18% IGST), unchanged by Sep 2025 rate changes. [SEC]
- **SAC** 998315 or 998314 — sources disagree; CA to choose. [UNCLEAR]
- **Registration** at ₹20 lakh aggregate services turnover (₹10 lakh in some NE states), incl. exports; voluntary registration likely sensible for LUT and input credit. [OFF] (pre-2025)
- **Tax invoice (Rule 46):** supplier name/address/GSTIN; serial **≤ 16 chars**, letters/digits/"-"/"/", consecutive, **unique per financial year**, multiple series allowed; recipient GSTIN (B2B); SAC, description, taxable value, rate, tax amounts; place of supply with state name for inter-state; reverse-charge flag; signature/DSC. Unregistered recipients: name/address/state if ≥ ₹50,000; **online services to B2C: recipient state always mandatory**, place of supply = recipient state. [OFF-x] https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule46_v1.00.html
- **Price display:** no GST rule requires inclusive pricing; consumer law (CCPA drip-pricing guidelines, E-Commerce Rules 2020) expects the total incl. taxes upfront. B2B application [UNCLEAR].
- **E-invoicing (IRN)** mandatory for B2B/exports above ₹5 crore turnover; ≥ ₹10 crore must report within 30 days. [OFF]
- **Exports to foreign agencies:** zero-rated if the five IGST s.2(6) conditions hold; file **LUT (RFD-11) every FY**. [SEC]
- **Reverse charge** on imported services (Twilio, AI APIs, Google Cloud). [SEC]
- **Credit notes (s.34):** declare by 30 Nov after FY end; since 1 Oct 2025 supplier reduces tax only if registered buyer reversed ITC; Finance Act 2026 discount changes, effective date [UNCLEAR].
- **Wallet top-ups:** vouchers are neither goods nor services (Circular 243/37/2024) vs prepaid credit for identified own services = **advance** (GST on receipt + receipt voucher, Rule 50). [UNCLEAR] — key CA question.
- **E-commerce operator:** GST TCS (s.52, 0.5%) applies only where the operator collects the consideration → not if agencies collect in their own accounts (inference). **Income-tax TDS** (old 194-O, now s.393(1) Table 8(v), Income-tax Act 2025, from 1 Apr 2026): 0.1%, no threshold, applies even to direct payments if the platform "facilitated" the sale — [UNCLEAR] for a white-label CRM; **biggest tax question for the CA**.

## 4. Multi-currency

- Stripe India: 135+ presentment currencies, **INR payouts only**, one purpose code per account. [OFF]
- Razorpay: international cards incl. Subscriptions, settled in INR; MoneySaver export accounts (USD/GBP/EUR → INR ~1 day, auto FIRA); EEFC option for cards. [OFF/SEC]
- **FEMA Export and Import Regulations 2026** (in force 1 Oct 2026): realise service payments within **9 months** of invoice (12 if INR); **Export Declaration Form within 30 days after invoice month** (provisos exist; check with bank). Blogs quoting 15 months are out of date. [OFF] https://www.rbi.org.in/Scripts/NotificationUser.aspx?Id=13277&Mode=0
- Purpose codes P0802 / P0807 / P0806 — disputed for SaaS; confirm with bank.
- RBI e-mandate rules apply only to domestic cards (Razorpay). [OFF]

## 5. Recommended launch setup

**Agency → client:** Razorpay Technology Partner (Embedded Payments); each agency opens its own account via embedded onboarding (PAN, GSTIN if registered, bank, video KYC); create Subscriptions, Payment Links and recurring tokens on the agency account via OAuth/Partner Auth; money settles to the agency, which is merchant of record and issues its own GST invoices; **no platform fee at launch** (earn from the agency subscription and wholesale usage). Backup: Cashfree Embedded. Keep Stripe Connect Standard only for non-Indian agencies (direct charges, no fee) if a usable Stripe platform account exists.

**Platform → agency:** platform's own Razorpay account (Cashfree second). Fixed plans via Subscriptions (UPI AutoPay, cards, eMandate). Annual plans > ₹15,000: eMandate (netbanking/NACH) or an on-session payment link yearly. Usage: prepaid platform credits + monthly usage invoice. USD agencies: international cards and/or MoneySaver; zero-GST invoice under LUT; track FIRA, EDF and 9-month realisation per invoice.

**Wallets — two closed ledgers:** (1) platform credits (agency prepays platform for platform services; INR; no transfer, cash-out or interest); (2) client credits funded only by payments into the agency's Razorpay account and usable only for that agency's services. Auto-recharge: variable-amount e-mandate with `max_amount` ≤ ₹15,000; threshold covering ≥ 2 days of usage; handle opt-outs/failures with manual fallback. Never store PAN/CVV.

**Invoices and tax:** GST registration from day one (confirm); 18% with CA-chosen SAC; B2B buyer GSTIN, B2C state name; one platform series per FY ≤ 16 chars (e.g. `NR/26-27/000001`); reverse-charge IGST on imported services; s.34 credit-note deadlines; e-invoicing ready before ₹5 crore. Agency invoices in the agency's name, GSTIN and series; support unregistered agencies (bill of supply, no GST). Show pre-tax price, GST and total upfront.

## Confirm before go-live

1. Lawyer: no flow (wallets, platform fee, refunds) makes the platform a Payment Aggregator.
2. Lawyer: both wallets are closed-system PPIs (refund on closure, expiry, issuer of client credits).
3. CA: platform as e-commerce operator for s.393 TDS and GST s.52 TCS.
4. CA: GST timing on wallet top-ups (advance vs voucher vs consumption).
5. CA: SAC; GST on reselling SMS/voice with markup; place of supply for agency clients.
6. CA: registration timing/state; LUT; export zero-rating for foreign agencies.
7. CA + bank: FEMA 2026 (EDF, 9-month realisation, purpose code, FIRA/e-BRC).
8. CA: credit-note procedure after Finance Acts 2025/2026.
9. Razorpay in writing: Technology Partner and `platforms_marketplaces` eligibility; Partner Auth for Subscriptions/recurring on sub-merchants; sub-merchant webhooks; variable card mandates; pre-debit lead time; commission and TDS; whether fee split falls under Route's ₹40 lakh rule.
10. Stripe: India invite status; domestic Connect Standard with application fee; Stripe only for foreign agencies.
11. Lawyer: consumer-law checkout rules (drip pricing, auto-renewal disclosure, cancellation/refund).
12. Lawyer: KYC and DPDP duties for agency KYC data in embedded onboarding.

Unresolved: RBI overall cap on variable mandates; e-FIRA format; official SAC ruling for SaaS; Finance Act 2026 credit-note commencement; what the 11 Nov 2026 PA amendment changed.
