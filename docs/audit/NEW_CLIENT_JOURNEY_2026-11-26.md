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