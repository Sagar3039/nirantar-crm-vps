# Payments (sub-account) - integration proposals

Owner: payments build agent. Everything below is what the lead must wire; the code itself is already in place.

## 1. Firestore rules

New collections, all written only by Cloud Functions (Admin SDK). Add next to the existing `Pay*` blocks
(around `match /PaySubscription/{docId}`):

```
    match /PaySettings/{docId} { allow read, write: if false; }      // tax rates, reminders, numbering, Stripe connection (OAuth result)
    match /PayEstimate/{docId} { allow read, write: if false; }
    match /PayCoupon/{docId} { allow read, write: if false; }
    match /PayConnectState/{docId} { allow read, write: if false; }  // one-time Stripe OAuth state tokens (15 min)
    match /PayWebhookEvent/{docId} { allow read, write: if false; }  // Stripe event ids (idempotency)
```

`SubAccount`: the OAuth callback mirrors a display copy of the Stripe connection to `SubAccount.stripe_connect`.
The authoritative copy is `PaySettings/{accountId}.stripe` (client-locked), but please lock the mirror too by adding
`'stripe_connect'` to the server-owned key list in the `allow update` of `match /SubAccount/{subAccountId}`:

```
!request.resource.data.diff(resource.data).affectedKeys().hasAny(['owner_uid', 'saas_plan_id', ..., 'previous_lifecycle_status', 'stripe_connect'])
```

The Payments page also reads `Contact` (where `sub_account_id == accountId`, limit 1000) for the contact picker and
the legacy `Payment` collection - both are already allowed by existing rules.

## 2. Indexes

None required. All queries are single-field equality, plus one double-equality query
(`PayCoupon` where `account_id == X` and `code == Y`) that Firestore serves by index merging. If the console ever
asks for it: `PayCoupon (account_id ASC, code ASC)`.

## 3. Routes

No new routes. Estimates reuse the existing public route `/pay/:type/:token` (`type = invoice | link | estimate`),
which `isStaticPublicRoute` / `isPublicRoute` in `App.jsx` already skip. Payments deep-links with
`/account/:accountId/payments?tab=<transactions|invoices|estimates|products|links|subscriptions|coupons|settings>`;
the Stripe OAuth callback redirects to `...?tab=settings&stripe=connected|error`.

## 4. npm packages

Functions only (web already has `@stripe/stripe-js`, not needed because we redirect to Stripe Checkout):

```
functions/package.json  "dependencies": { "stripe": "18.5.0" }
```

Without the package the code keeps working in Test mode and every Stripe action returns a clear
"Stripe is not configured on the server (missing: stripe npm package ...)" error. The code handles both the
pre-2025 and the 2025 "basil" API shapes (`invoice.subscription` vs `invoice.parent.subscription_details`,
`subscription.current_period_end` vs `items.data[0].current_period_end`), so the SDK default API version is fine.

## 5. Secrets / env vars

Read from `process.env` in `functions/src/billing/stripe.js` and `functions/src/wave/payments.js`, so a missing
secret never breaks a deploy or crashes a function.

| Name | Used for | When missing |
|---|---|---|
| `STRIPE_SECRET_KEY` | platform key (sk_live/sk_test) for all Stripe calls | Payments runs in **Test mode** (mock provider, Stripe test cards only, labelled everywhere) |
| `STRIPE_CONNECT_CLIENT_ID` | `ca_...` for Connect (Standard) OAuth | "Connect with Stripe" is hidden; only Test mode can be turned on |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` of the **Connect** webhook endpoint below | `paymentsStripeWebhook` answers 503; the return page still confirms Checkout payments by retrieving the session |
| `STRIPE_CONNECT_REDIRECT_URI` (optional) | OAuth redirect | defaults to `https://us-central1-<project>.cloudfunctions.net/paymentsStripeOAuthCallback` |
| `APP_BASE_URL` (optional) | links in emails/SMS, OAuth return | `https://<project>.web.app` |
| `PAYMENTS_ALLOWED_ORIGINS` (optional, comma list) | extra web origins (custom domains) allowed for Checkout return / OAuth return | default list + project hosting domains |
| `BILLING_PROVIDER=stripe` (optional) | agency subscription billing uses `stripeProvider.js` | stays `mock`; if set but Stripe is not configured it logs an error and falls back to mock |

To use Secret Manager instead of `.env`: `firebase functions:secrets:set STRIPE_SECRET_KEY` (etc.), then add
`secrets: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_CONNECT_CLIENT_ID"]` to the options of the six
exports in `functions/src/wave/payments.js` (I left them out on purpose: binding a secret that does not exist yet
fails the deploy).

### Stripe dashboard setup (live)
1. Connect -> Settings -> OAuth: enable OAuth for Standard accounts, add the redirect URI above.
2. Developers -> Webhooks -> Add endpoint **"Listen to events on Connected accounts"**:
   URL `https://us-central1-<project>.cloudfunctions.net/paymentsStripeWebhook`, events:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid`, `invoice.payment_failed`,
   `customer.subscription.updated`, `customer.subscription.deleted`, `charge.refunded`, `account.updated`,
   `account.application.deauthorized`. Its signing secret is `STRIPE_WEBHOOK_SECRET`.
   (The existing agency `stripeWebhook` + `BILLING_WEBHOOK_SECRET` is untouched and separate.)

## 6. New Cloud Functions (auto-exported by the wave loop)

| Export | Kind | Auth |
|---|---|---|
| `paymentsHub` | callable | signed-in, `requireAccountAccess`; viewers refused; staff need payments permission; settings / Stripe connect / coupons / refunds need account admin |
| `paymentsPublic` | callable | public; 16-64 hex token; rate-limited per token (60/min reads, 10/min writes) |
| `createPaymentLinkForContact` | callable | same as `paymentsHub`, 30/min |
| `paymentsStripeOAuthCallback` | HTTP GET | Stripe redirect; validates single-use 15-minute state |
| `paymentsStripeWebhook` | HTTP POST | Stripe signature (`STRIPE_WEBHOOK_SECRET`), idempotent by event id and by Checkout Session id; events from a connected account can only settle that account's own documents |
| `paymentsDailyTick` | schedule, daily 08:00 IST | recurring invoices, reminders, test-mode renewals + dunning, estimate expiry |

The old `payments` / `publicPayments` callables in `billing/api.js` still work (same service). Their `pay` action
now only accepts Stripe test cards and refuses accounts connected to real Stripe. Once nothing calls them, the lead
can drop them from `functions/index.js` (the web app now only uses `paymentsHub` / `paymentsPublic`).

## 7. Contracts

### Text-to-pay (for the conversations agent)

```js
import { createPaymentLinkForContact } from "@/lib/billingApi";
const r = await createPaymentLinkForContact({
  accountId,             // required, caller must have access
  contactId,             // required, must be a Contact of accountId
  amountCents,           // integer >= 50, required unless productId (overrides the product price if both)
  productId,             // optional PayProduct id of this account
  description,           // optional, used as the invoice title / line item name
  send,                  // optional { email?: bool, sms?: bool } - we deliver it ourselves; omit to just get the URL
});
// -> { ok: true, type: "invoice" | "link", id, url, amount_cents, token, number?, delivery? }
```

One-time amounts/products create a **sent invoice** for the contact (`source: "text_to_pay"`); recurring products
create a **payment link** so paying starts a subscription. Put `r.url` in your SMS. Also callable as
`paymentsHub` action `payment_link_for_contact` with the same fields.

### `paymentsHub({ accountId, action, ... })`
`status` -> `{ connection, stats, settings, stripe: { configured, connect_ready, webhook_ready, livemode }, is_admin }` ·
`list {type}` (product, invoice, estimate, link, coupon, transaction, subscription) · `save {type, id?, item}` ·
`delete {type, id}` · `invoice_action {id, op: send|resend|void|record_payment|stop_recurring|resume_recurring, payload: {channels:{email,sms}, method}}` ·
`estimate_action {id, op: send|mark_accepted|convert|void, payload}` · `manual_payment {item}` · `refund {id, amountCents?, reason?}` ·
`cancel_subscription {id, atPeriodEnd}` · `resume_subscription {id}` · `pdf {type: invoice|estimate, id}` -> `{filename, base64}` ·
`settings_save {settings}` · `stripe_connect_url` -> `{url}` · `connect_test` · `disconnect`.

### `paymentsPublic({ action, type, token, ... })`
`get {coupon_code?}` · `checkout {payer}` -> `{url}` (Stripe mode) · `confirm {session_id}` · `pay {card, payer}` (Test mode only) ·
`accept {name}` / `decline {reason}` (estimates) · `pdf`.

## 8. Notes for BILLING.md (lead-owned)
Suggested replacements: "Payment-link subscriptions are created but not auto-renewed" -> renewed daily by
`paymentsDailyTick` (test mode) or by Stripe (live); "coupons / promo codes, taxes" -> built for sub-account Payments.
Agency subscription billing with `BILLING_PROVIDER=stripe` still needs the agency `CardDialog` moved to Stripe Elements
(the Stripe provider refuses raw card fields and asks for a `payment_method_id`).
