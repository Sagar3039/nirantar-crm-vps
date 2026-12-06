# QA report: round 1 (2026-12-06)

QA agent. Live checks in sub-account **Testing** (`nRfdfjqM3WvMGV0DmONY`) on https://srv2214325.hstgr.cloud, signed
in as the platform admin, in the owner's Chrome. FranNest was not opened. No texts, emails or calls were sent.

## How the pages were walked

1. **Load sweep, all 95 pages of the feature guide (Part 6).** A script in the page hooked `fetch`, `console.error`,
   uncaught errors and unhandled rejections, then opened every page through the app's own router (5 s each) and recorded
   failed requests (HTTP >= 400, network errors), console errors and crash panels ("ran into a problem").
   Sub-account menu 18, sub-account settings 27, agency menu 9, agency settings 15, platform console 8, platform settings
   18 = 95.
2. **Tab sweep.** The same hooks, then every `role=tab` on 25 pages with tabs (Conversations, Calendars, Contacts,
   Opportunities, Payments, Documents, AI Agents, Marketing, Automation, Sites, Memberships, Reputation, Reporting,
   staff / calendars / billing / tags settings, Snapshots, Reselling, agency Company / Team / Billing, Support Desk,
   Users) was clicked, 2.5 s each.
3. **Main actions by hand** (records named `QA…` / `qa-walk`, all removed afterwards):

| Area | Action | Result |
|---|---|---|
| Contacts | Add contact (name, email, tag), edit last name, save | Pass |
| Contacts | Note, task, complete task, Activity tab, list search | Pass (see B8 for Activity) |
| Opportunities | Add opportunity for the contact, edit name / value, drag to the next stage | Pass |
| Payments | New product, delete product | Pass |
| Conversations | Insert payment link | **Fail** (B1) |
| Automation | Create workflow from scratch, add trigger, autosave, move to Deleted | Pass (see B9) |
| Settings > Custom Values | Add, delete | **Fail** on delete (B3) |
| Settings > Tags | Delete a tag | Pass |
| Agency > Reselling | Open | **Fail** (B2) |
| Agency > Email Services, Agency Launchpad | Open | **Fail** (B4) |

Not done live, on purpose: calendar booking (a booking emails the host and contact), bulk send, imports (they write
to many records). These flows have server tests (`server/test/calendars.test.js`, `bulk-messaging.test.js`,
`tests/integration/contacts-import.integration.mjs`).

## Bugs (ranked)

| # | Sev | Page | Steps | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| B1 | High | Conversations > Insert payment link; Memberships > Offers; App Marketplace | Open a conversation, click "Insert payment link" | Payment links and open invoices listed; "New link" creates one | "The server answered 404." `POST /api/v1/callables/payments` 404 (the VPS serves `paymentsHub` only). Offers cannot list links; Marketplace shows "Status unavailable" for payments | **Fixed**, `qa/payments-callable` |
| B2 | High | Agency > Reselling | Open /reselling | Reselling overview | Crash panel: `Cannot read properties of null (reading 'connected')` (the VPS sends `stripe_connect: null`) | **Fixed**, `qa/reselling-crash` |
| B3 | High | Settings > Custom Values (also Custom Fields, field folders) | Delete a custom value, confirm | Value removed | Toast "Failed to delete"; `DELETE /v1/accounts/:a/custom-values/:id` 400 in 0.6 ms. `tenancyApi` sent `content-type: application/json` with no body; Fastify refuses that (FST_ERR_CTP_EMPTY_JSON_BODY). Same for custom field and folder deletes | **Fixed**, `qa/delete-content-type` |
| B4 | High | Agency settings > Email Services; Agency Launchpad email step | Open /settings?tab=email-services | Agency sender settings (used by sub-accounts without their own) | `POST /callables/getEmailStatus {subAccountId:"agency_default"}` 400 "Open a sub-account to change its email settings." The server refuses agency-level settings, while the sender resolver already reads `agency_default:<agencyId>` rows. Agency email defaults cannot be seen or saved | Open: email lane, task `docs/team/tasks/backlog/20261206-agency-email-settings.md` |
| B5 | Medium | Payments > Transactions | Open Payments in Testing | "Collected" = succeeded payments in the list | List shows a ₹1,000.00 "Succeeded" payment (legacy `Payment` record), "Collected" says ₹0.00: stats count `pay_transactions` only | Open, task `20261206-payments-collected-legacy.md` |
| B6 | Medium | Opportunities board | Pipeline with no open deals | Stage columns shown, empty (GHL) | Board replaced by "No Matching Opportunities"; you cannot drop or add per stage until a deal exists | Open, task `20261206-opportunities-empty-board.md` |
| B7 | Low | Workflows list | Create a workflow as a user who is not on the sub-account's team (agency / platform admin) | Creator's name | "Created By: Former team member" for a workflow made a minute ago | Open, task `20261206-workflow-created-by.md` |
| B8 | Low | Contact > Activity | Create a contact with a tag | "Contact created" and "Tag added" in the timeline (GHL) | Only notes / tasks appear | Open, task `20261206-contact-activity-events.md` |
| B9 | Low (design) | Opportunity card | New deal | - | Smart tag "New Lead" (deal < 3 days old) reads like the stage "New Lead" even after the deal moves | Open, task `20261206-opportunity-smart-tag-name.md` (ui-ux-designer) |

Not a product bug, for the owner: in Testing the published workflow **Instant Buyer Follow-Up** (trigger: contact
created) fails at its first step, "Snippet or SMS template not found" (13 failed runs, incl. the QA contact). Pick a
template or unpublish it.

## Fixes

| Branch | Commit | What | Regression test (fails without the fix) | CI |
|---|---|---|---|---|
| `qa/payments-callable` | 19ef560, 01f2e3c | Marketplace, payment-link picker, Offers call `paymentsHub`; legacy `pay` / `publicPay` helpers removed; Marketplace shows Razorpay status | `tests/payments-callables.test.js`; `tests/integration/payments-vps.integration.mjs` (real API: product create / delete, Marketplace: 3 checks fail on main) | 19ef560: [47632684709](https://github.com/Sagar3039/nirantar-crm-vps/actions/runs/47632684709) green; 01f2e3c: see below |
| `qa/reselling-crash` | aa5afaa | `stripe_connect` null-safe | `tests/integration/razorpay-billing.integration.mjs` ("Reselling: stripe_connect null…"; the suite crashes, exit 1, on main) | [47633047702](https://github.com/Sagar3039/nirantar-crm-vps/actions/runs/47633047702) green |
| `qa/delete-content-type` | 417a566 | `tenancyApi` sends the JSON content-type only with a body | `tests/integration/custom-fields.integration.mjs` deletes a custom value and a field through the real API (2 FAIL on main); the page-test bridge now forwards the page's real content-type (it hid the bug) | [47634358120](https://github.com/Sagar3039/nirantar-crm-vps/actions/runs/47634358120) |

## CI health (last 20 runs on main)

- No flaky test. The failures in the window are all `.github/workflows/ci.yml` runs with **0 jobs** (2026-12-03 to
  12-05 09:02): the workflow file was invalid YAML (fixed, RELEASE_GATE.md). The 4 `cancelled` runs were superseded
  by a newer push (`cancel-in-progress`). Every run since `8269064` is green.
- Branch failures in the last 60 runs were deterministic: route lists not updated (`every non-public route answers
  401`), an i18n dictionary namespace, a TODO server test, and two setup gaps that are fixed now (Playwright Chromium
  not installed; `pg` missing in the server job).

## Test gaps

| Flow | Server test | Page test | Note |
|---|---|---|---|
| Payments page | `server/test/payments.test.js` | **added** `payments-vps.integration.mjs` | |
| Sign-in | `server/test/staging-auth.test.js`, auth tests | `password-reset.integration.mjs` only | no page test of Login itself (Firebase sign-in is mocked everywhere) |
| Import | yes | `contacts-import.integration.mjs` | ok |
| Bulk send | `bulk-messaging.test.js` | `bulk-*.integration.mjs` | ok |
| Workflows | `workflows.test.js` | **none** | list / builder page untested; next to add |
| Calendar booking | `calendars.test.js` (booking, races, reminders) | **none** for `/book/...` | next to add |
| Public form `/f/...` | `sites.test.js` | **none** | |
| Public pay page `/pay/...` | `payments.test.js` | **none** | |

The three bugs fixed here were all client <-> server contract breaks (a callable that does not exist, a null the page
did not expect, a header the server refuses). Page tests against fake APIs cannot see those; page tests on the real
API (`vps-server-bridge.mjs`) can. Recommended: grow those, starting with Workflows and public booking.

## For other agents

- **Email**: B4 (agency-level email settings refused by the server).
- **Design**: B9 smart-tag naming; workflow trigger search matches inside words ("tag" also lists "stage changed",
  "Instagram").
- **Performance**: pages take 5-25 s each to settle in the walk (Conversations, Opportunities, Reporting heaviest);
  not measured precisely here.
