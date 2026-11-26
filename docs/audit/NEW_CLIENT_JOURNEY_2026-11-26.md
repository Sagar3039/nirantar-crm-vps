# New client journey: sign-up to sub-account and payment (2026-11-26)

Walked as a brand-new agency would: landing, pricing, sign-up, email check, first login, plan and payment,
onboarding, first sub-account, then the first-day basics. Two environments:

- **Live** (https://nirantarcrm.web.app): public pages read-only; one new test agency, signed up by the owner
  ("Journey Tester", the owner's Gmail `+journey1126` alias). Claude never typed a password, card number or code on
  live; the owner did the steps that need one.
- **Local**: the e2e emulator set (`firebase.e2e.json`, project `demo-nirantar-e2e`, ports moved for this run because
  other emulators held the defaults) and the Vite dev server built with `tests/e2e/vite.config.js`. Test logins use the
  e2e password from `tests/e2e/env.mjs`; payments use the mock provider and its published test cards.

Screenshots: `docs/audit/new-client-journey-2026-11-26/` (`live-*` and `local-*`). The owner's email address is
masked in them.

## Results

| # | Step | Where | Result | Evidence |
|---|---|---|---|---|
| 1 | Landing page renders, no console errors | Live | PASS | live-01-landing |
| 2 | Pricing page: 3 plans, add-ons, "Start a free trial" goes to /signup | Live | PASS (note A) | live-02-pricing |
| 3 | Sign-up form renders (Google, password, OTP) | Live | PASS (note B) | live-03-signup |
| 4 | Login form renders, "Forgot password?" present | Live | PASS | live-04-login |
| 5 | Sign up with email and password | Live | **FAIL, fixed (bug 1)**: sent to "Link your phone number" | live-05, live-07 |
| 5 | Sign up with email and password | Local, with fix | PASS: straight to plan pick | local-01, local-02 |
| 6 | Verification email arrives and its link verifies the address | Live | PASS (note C) | live-08, live-09 |
| 7 | Plan pick: monthly/yearly, 3 plans, "test mode" notice | Local | PASS | local-02 |
| 8 | Declined test card (4000 0000 0000 0002) | Local | PASS: "Your card was declined.", trial not started | local-03 |
| 9 | Test card 4242 starts the 14-day trial, $0 today | Local | PASS | local-04 |
| 10 | Onboarding wizard: agency name, first sub-account, calls, pipeline, done | Local | PASS, **pipeline pick ignored (bug 2, fixed)** | local-05..07 |

(Further steps are added below as they are walked.)

## Bugs found and fixed

Branch `new-client-journey`, one commit each, each with a test in `npm test`.

1. **Email sign-up forced a phone number** (`e07bcb5`). Every self-signed-up agency owner without a phone was
   redirected to /login to link one by SMS, so a client without a phone (or without a plan for SMS) could not get past
   sign-up. The step was also labelled "Google Account" for an email sign-up. Owner decision: email sign-up needs no
   phone. Only an agency owner whose login has neither an email nor a phone is asked for one
   (`src/lib/phoneVerification.js`). Test: `tests/signup-phone-optional.test.js`.
2. **Onboarding ignored the pipeline picked in step 4** (`c7e6394`). The wizard added a pipeline at step 2, before
   anything was picked (always "Standard B2B"), and marked it default next to the server's Cold Opportunities: two
   default pipelines. The picked preset is now added at step 4 as the only default
   (`src/components/onboarding/presetPipeline.js`). Back from step 3 then Continue no longer creates a second
   sub-account. Test: `tests/onboarding-pipeline.test.js`.

3. **Firebase's fallback emails were a dead end** (`a724c3b`). When our server cannot be reached the browser asks
   Firebase to send its own confirm-address or reset email; its link ended on Firebase's page ("You can now sign in
   with your new account") with no way back to the CRM. The links now carry a continue URL (the page the caller gave,
   else /login), so that page shows Continue; a return address Firebase refuses (a custom domain) still sends the
   email without it. Test: `tests/account-emails.test.js`.

## Test suites (branch `new-client-journey`)

| Suite | Result |
|---|---|
| `npm run lint` | pass |
| `npm test` | 1840 / 1840 |
| `npm --prefix functions test` | 1799 / 1799 |
| `npm run build` | pass |
| `npm run test:pages` (21 suites) | all pass; contacts-import failed 1 of 97 once on the overloaded machine ("a cancelled import stops early": the 20,000-row import finished before the cancel landed) and passed 97 / 97 on the rerun |
| `npm run test:rules` (`JAVA_TOOL_OPTIONS=-Djdk.net.unixdomain.tmpdir=C:/tmp`) | 155 / 155 |

## Notes (not fixed here)

- **A. Prices are in US dollars** on the pricing page and in the app ($97 / $297 / $497) while billing is moving to
  Razorpay in INR. Needs an owner decision on INR prices before Razorpay goes live.
- **B. /signup takes about 11 s to settle** on a cold visit (network idle), /login about 3 s.
- **C. The live verification email came from Firebase's own sender**, not the branded SES email, and its link ends on a
  Firebase page ("You can now sign in with your new account") with no button back to the CRM. The sign-up ran at
  03:45 UTC, minutes after the email deploy put `authEmail` live (03:39). The link had no continue URL, which only the
  browser's fallback leaves out, so the browser could not reach `authEmail` then (likely the older hosting build).
  Bug 3 makes that fallback lead back to the app.
- **D. "Email me a code" sign-in is off on live** (`authConfig` answers `email_code_enabled: false`) on purpose: AWS SES
  is still in sandbox and would only deliver codes to verified addresses. It turns on by itself once SES has
  production access.
## Live walk after the first deploy (hosting @ 46d6843), test agency "Journey Test Agency"

| Step | Result | Evidence |
|---|---|---|
| First login after email sign-up: no phone step, plan pick shown | PASS (plans load in ~15-20 s) | live-10 |
| Trial started with test card 4242 (owner's click) | PASS | live-11-trial-* |
| Onboarding: agency name, first sub-account, Real Estate pipeline picked | PASS; board opens on "Journey Dental (test) Sales Pipeline" (bug 2 fixed live) | live-20..24, live-46 |
| Sub-account pages: Launchpad, Contacts (add contact), Conversations, Calendars, Workflows, Opportunities, Sites, Marketing, Payments, Email Services, Phone, My Staff, Business Profile | PASS, all load; Launchpad took 13 s (bug 4) | live-4x-* |
| Second sub-account with owner email; owner login email | PASS, but the owner got the welcome email TWICE with two different set-password links (open finding F) | live-30..32 |
| Wallet top-up $25 (mock, card on file) | PASS, invoice INV-202611-JL5OHI paid, empty-wallet banner gone | live-52..54 |
| Plan change Starter trial -> Unlimited | PASS, invoice INV-202611-HMG8OA $297 paid | live-55, live-56 |
| Cancel (scheduled for period end) and Resume | PASS | live-60, live-61 |
| Locked account (platform suspend): agency view and sub-account | PASS: "Account suspended ... Contact support", Log Out only | live-62, live-63 |
| White label (app name, accent colour) | PASS: "Journey CRM" in tab title and sidebar | live-70, live-71 |
| Switching sub-accounts | PASS | live-72 |
| Email from the sub-account to a contact | PASS: arrives in Gmail, shows in Conversation (send takes >10 s) | live-81..83 |
| New booking calendar; visitor books a slot on the public page | PASS: confirmation email with reschedule/cancel link and .ics, appointment "Scheduled", visitor added as a contact; the page wrongly promised a Google Meet link (bug 9) | live-90..95 |
| Workflow from a recipe ("Fast 5-minute lead response") | PASS: opens in the builder as a draft with "3 things to fix before publishing" | live-96, live-97 |
| Form: create "Contact us", submit the public form as a visitor | PASS: thank-you message, contact "Meera Formfill" created | live-98..100 |
| Staff invite link: sign up and join (local emulators) | PASS after bug 7 | local-10, local-11 |

### More bugs fixed (branch `new-client-journey`, second deploy)

Commit ids before the last rebase onto main; titles are unchanged.

4. `5bed60a` Launchpad reads in parallel (13 s on a new sub-account). Test: `tests/launchpad-industry.test.js`.
5. `622b502` Onboarding industry saved as `business_industry`, not the legal form `business_type`; switcher showed "marketing_agency". Same test file.
6. `a281d5a` Phone System without Twilio: the agency owner gets "Open Phone Integration" instead of "ask your agency admin". Same test file.
7. `ed6d695` Invitation form: labels tied to inputs, autocomplete hints, 8-character new passwords. Test: `tests/invite-form.test.js`.
8. `808db62` Platform > Agencies: suspending an agency asks first (was one click). Test: `tests/platform-suspend-confirm.test.js`.
9. `b0ada4b` Booking page: a Google Meet / Teams link is only promised when a member of the calendar has that calendar connected (`getPublicBookingCalendar`, needs a functions deploy). Test: `functions/test/calendars-booking.test.js`.

### Open findings (not fixed)

- **F. Owner welcome email sent twice** (Journey Salon, 11:09:26 UTC, two set-password links). The `assignSubAccountOwner` callable and the `subAccountOnWrite` trigger both ran within seconds; the local replay (3 runs) sent once, so the cause is not proven. Needs the live function logs.
- **G. Every client's platform email comes from `no-reply@frannest.com`** (a customer's domain): needs the platform's own verified domain in SES.
- **H. New agency starts with a $0 wallet: "SMS, calls and email are paused"** on day one until a top-up.
- **J. `getTwilioVoiceToken` returns 400 on every page** of a sub-account without Twilio: the browser already treats it as "inbound calling not available" (no error shown); it only costs one call per page.
- **K. Billing pages take ~13 s to load** (cold starts); sub-account list tiles stayed at "Total 1" right after adding a second sub-account.
- **L. After a hosting deploy a stale app shell asked for missing JS chunks (404)**; pages still worked.

### Not covered

- SMS and calls: the test sub-account has no Twilio account (the owner connects one in Agency Settings > Phone Integration).
- Razorpay Checkout: live payments are not on (`BILLING_PROVIDER` unset), so every payment above went through the mock provider with published test cards.
- The new sub-account owner's first sign-in (setting the password from the emailed link) needs a password typed on live, which Claude does not do.

### Test data left on live

Agency "Journey Test Agency" (owner: the owner's Gmail `+journey1126` alias, Unlimited plan on the mock provider), sub-accounts "Journey Dental (test)" and "Journey Salon (test)", 3 contacts, 1 appointment, 1 calendar, 1 draft workflow, 1 form, mock invoices INV-202611-JL5OHI ($25) and INV-202611-HMG8OA ($297). Delete them from Platform > Agencies when no longer needed.

## Verified live after the second deploy (main b45bb11, deployed by the Chat session with its Platform Settings work)

| Fix | Live check | Result |
|---|---|---|
| 4 Launchpad reads in parallel | Page load to checklist: 13.4 s before, ~9.5-10 s after. The reads now start together at ~5.9 s (after the app shell at 3.6 s and the access check); callables finish by 7.5 s, the Firestore counts at ~9.3 s | PASS (remaining time: app start-up and count queries) |
| 5 Industry, not legal form | Switcher under "Journey Dental (test)": "Advertising & Marketing" (was "marketing_agency") | PASS |
| 6 Phone System owner hint | "Connect your Twilio account in Agency Settings, under Phone Integration..." + "Open Phone Integration" | PASS (live-111) |
| 8 Suspend asks first | Dialog "Suspend "Journey Test Agency"? Everyone in this agency and its 2 sub-accounts is locked out until you reactivate it. Nothing is deleted."; Cancel leaves it active | PASS |
| 9 Booking page promise | Consultation page now says "Online" instead of "Google Meet (link sent after booking)" | PASS (live-112) |
| 7 Invite form | Checked on local emulators (join as staff) and by `tests/invite-form.test.js`; not repeated live | - |
