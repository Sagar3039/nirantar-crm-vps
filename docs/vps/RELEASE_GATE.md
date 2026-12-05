# Release gate, regression guards and the production watchdog

Owner, 2026-12-05: "make sure the problem you fixed today or any day should not be able to arrive again."

Three layers:

1. **CI** (`.github/workflows/ci.yml`) runs on every push and pull request: lint, root unit / model tests, the jsdom
   page suites, the production build, and the server tests on a real PostgreSQL 17.
2. **Release gate**: nothing ships to the VPS unless CI passed for exactly that commit.
3. **Production watchdog**: a daily data check on the VPS for what tests cannot see (bad rows from a new import or
   send path), with one summary e-mail per day when something is off.

## 1. CI

| Job | What | Notes |
|---|---|---|
| `web` | `npm run lint`, `npm test`, `npm run test:pages`, `npm run build` | `functions/` deps are installed only because a few parity tests import the legacy code; nothing deploys it |
| `server` | `npm --prefix server test` | `postgres:17` service; `TEST_DATABASE_URL` makes `server/test/helpers/pg.js` create a fresh database per suite (locally it uses `embedded-postgres`) |

Why it was red on every push since 2026-11-20: the workflow file itself was invalid YAML (a step name with an
unquoted `: `), so GitHub failed every run without running a step. Step names are quoted now.

Dropped jobs (they tested Firebase pieces the product no longer uses; Firebase is Authentication only, see
[FIREBASE_ZERO.md](FIREBASE_ZERO.md)):

| Dropped | Why |
|---|---|
| `npm run test:rules` (Firestore + Storage rules in the emulators) | The web app reads and writes no Firestore / Storage (guarded by `tests/firebase-zero-guard.test.js`); the deployed rules are deny-all. It also needed Java and the emulators. `tests/firestore-rules-static.test.js` still runs in `npm test`. |
| `npm run test:functions` (Cloud Functions tests) | Cloud Functions are legacy and not deployed from this repo (`57dc1d7`); every callable is served by the VPS API and tested in `server/test`. |
| `e2e` (Playwright against the Auth / Firestore / Functions emulators) | It seeds Firestore and calls the Functions emulator: it exercises the old backend, not the VPS one. The page suites (`test:pages`) run the real screens against fake VPS APIs instead. |

Every test file must run: `tests/runner-coverage.test.js` fails when a `tests/*.test.js` is not in
`tests/run-tests.js` (or retired there with a reason) or a `tests/integration/*.integration.mjs` is not in
`test:pages`. It found 14 files that never ran, including `contact-location-additional.test.js` (the guard of the
2026-12-05 fix); the 9 that pass now run, 5 stale design snapshots are listed as retired.

## 2. Release gate

`deploy/vps/release.sh` (PC) and `.github/workflows/deploy-vps.yml` (GitHub) call `deploy/vps/ci-gate.sh <sha>`,
which reads the runs of the `CI` workflow for that exact commit from the GitHub API:

* a run concluded `success` → release goes ahead;
* failed / cancelled / never ran (not pushed) → **refused** (`REFUSED: GitHub CI did not pass for <sha>`);
* still running → refused from the PC (`CI_GATE_WAIT=<seconds>` waits); the GitHub workflow waits up to 30 minutes.

`--tag <tag>` (promote an image already built) is gated on the commit in the tag's `-<sha8>` suffix.
`--rollback` and `--status` ship nothing new and are not gated.

Emergency override (PC only): `release.sh --force-untested` prints a loud warning and writes
`<time> note tag=<tag> UNTESTED-release force-untested env=prod sha=<sha> by=<name> ci=not-passed` into
`/var/lib/nirantar/releases.log` on the VPS (`rollout.sh note`), which `release.sh --status` shows. The GitHub
workflow has no override.

Token for the GitHub API, first found: `GH_TOKEN`, `GITHUB_TOKEN`, `gh auth token`, the git credential helper for
github.com (what `git push` uses on the PC). Only workflow runs are read.

## 3. Regression table

Every bug fix of the last 30 days on the VPS stack and the test that fails if the fix is reverted.
"New" tests were added with this change; for those, the fix was reverted locally and the test was seen failing.

| Fix | Commit | Guarding test | |
|---|---|---|---|
| SMS to numbers without a country code used +91 instead of the sub-account country (`getCredFor`) | 1ad4920 | `server/test/regression-guards.test.js` (real DB: own and agency credentials, +1 vs +91) ; `server/test/default-country.test.js` (pure rule) | **new** / existing |
| Inbound media (MMS pictures, video, voice notes, voicemail) stored and shown in Conversations | 049d98b | `server/test/inbound-media.test.js`, `tests/conversation-media.test.js`, `tests/integration/conversations-media.integration.mjs` | existing |
| Contact page conversation keeps message attachments | 5f27d49 | `tests/regression-guards.test.js` | **new** |
| Unread badge "1" for a single / manually-unread conversation | f2dfee7 | `tests/conversation-read.test.js` (`unreadBadge`) | existing |
| Duplicate rule: email match updates (old phone kept in additional_phones), phone-only match unchanged, else create | 429ebf1 | `server/test/duplicate-rule.test.js`, `tests/contact-import-server-parity.test.js` | existing |
| Conversations opens on Unread | 75e56cd | `tests/conversation-inbox-ux.test.js` (`initialInboxTab`), `tests/integration/conversations-ux.integration.mjs` | existing |
| Details panel: name, then company; no phone / e-mail in the header | 1ad4920 | `tests/regression-guards.test.js` (ConversationContextPanel identity card) | **new** |
| Thread / contact page headers: company · job title, never phone or e-mail | 75e56cd | `tests/conversation-inbox-ux.test.js` (`contactHeaderSubline`) + `tests/regression-guards.test.js` (both headers use it) | existing + **new** |
| Last activity counts communication only | 9571e5f | `server/test/lastActivity.test.js`, `tests/last-activity.test.js` | existing |
| Sub-account switcher keeps the current section | 9571e5f | `tests/sub-account-switch-path.test.js`, `tests/integration/sub-account-switch.integration.mjs` | existing |
| Switcher shows name and location only (no role badges) | d45d59c | `tests/ui-audit-fixes.test.js` ("sub-account switcher matches GHL") | existing |
| Contact country / time zone never from the viewer's locale; time zone = sub-account zone | e22aba6, cebba30 | `tests/ui-audit-fixes.test.js`, `server/test/contact-location.test.js`, `tests/contact-location-additional.test.js` (**now run** by `npm test`) | existing |
| "Additional Emails" / "Additional Phones" CSV headers map to the built-in lists | e22aba6 | `tests/contact-location-additional.test.js` (**now run**), `tests/integration/contacts-import.integration.mjs` | existing |
| Custom fields named Additional Emails / Phones cannot be created (browser and VPS server copy) | e22aba6 | `tests/regression-guards.test.js` | **new** |
| Brand: no "Nirantar" where users read it (incl. the media import User-Agent) | 2824e48, 1ad4920 | `tests/brand.test.js` (scans src, server/src, public, docs-site) | existing |
| No Firestore / Storage / Functions from the web app (Firebase-zero) | firebase-zero-* | `tests/firebase-zero-guard.test.js`, `server/test/firebase-zero*.test.js` | existing |
| Opening a conversation no longer marks it read; read leaves the Unread tab; Mark as read opens the next unread | 3af436b, b89ec5c, 8b8d51d | `tests/conversation-read.test.js`, `tests/conversation-state.test.js`, `tests/integration/conversations-read.integration.mjs` | existing |
| Conversation number follows the contact; texts store their From | 8b8d51d | `tests/conversation-number.test.js` | existing |
| Opportunity card crash (`isRotten` undefined); calendar `Users` icon / `loadData` undefined | 018ef4d, dad328f | `npm run lint` (`no-undef`; reverting the card fix gives 2 lint errors) | existing (now in CI) |
| Plan-gate messages give the real reason | cb9e568 | `server/test/moduleGateMessage.test.js` | existing |
| Sub-account create fixes | 2be37eb | `server/test/new-sub-accounts.test.js`, `tests/sub-account-create.test.js` | existing |
| Onboarding industry saved as business industry; Launchpad reads in parallel | 67d5399, bfbcb83 | `tests/launchpad-industry.test.js` | existing |
| E-mail sign-up does not force phone verification | 1b86b53 | `tests/signup-phone-optional.test.js` | existing |
| Media Storage usage on VPS sub-accounts | 05e5416 | `tests/integration/media-storage.integration.mjs` (usage dialog on the fake VPS store), `tests/vps-storage.test.js` | existing |
| Calendar tests picking overlapping days (flaky test, not a product bug) | b0bcee0 | — | n/a |

Found by the new guards and **not fixed here** (owned by the phone-default work, `server/src/conversations/repo.js`):
`getCredFor` reads the sub-account's phone country setting from `sub_accounts.doc`, but the column is `data`, so an
explicit "+44" setting is ignored and only the time zone counts. `server/test/regression-guards.test.js` has the
test marked `todo`; drop the `todo` when the fix lands.

## 4. Production watchdog

`server/src/ops/watchdog.js`, started by the worker (`startWatchdog`), first run 15 minutes after start, then every
24 hours. `WATCHDOG=off` disables it. Each check is per sub-account and uses an index plus a 24-48 h window
(`contacts_list`, `contacts_updated`, `activities_type`, `jobs_runnable`, `outbox_pending`), at most 5,000 rows per
sub-account and check; none reads a sub-account's whole contact list.

| Check | Finds | Mode |
|---|---|---|
| `blank_location` | contacts created in 48 h with a blank address country or time zone | fails |
| `timezone_not_sub_account` | contacts created in 48 h, not by a file import, whose time zone is not the sub-account's | log only |
| `country_state_conflict` | contacts changed in 48 h whose country contradicts their state ("India" + "Florida") | fails |
| `sms_plus91_non_india` | texts sent in 48 h to +91 numbers from a sub-account whose country is not India | fails |
| `sms_failure_spike` | last 24 h: at least 20 texts, 20%+ failed / undelivered, double and 10 points over the 7 days before | fails |
| `media_without_attachments` | MMS rows (sent `mms`, received "MMS Received ...") with no attachments | fails |
| `additional_custom_fields` | values written in 48 h into custom fields named Additional Emails / Phones | fails |
| `jobs_stuck` | jobs `in_progress` with no update for 1 h or started over 6 h ago | fails |
| `outbox_backlog` | due outbox events older than 15 min, or over 10,000 due | fails |
| `phones_without_plus` | contacts created in 48 h with a phone not starting with "+" | **off** until phone-default ships (`WATCHDOG_PHONE_PLUS=on`) |

Results: table `watchdog_runs` (migration `999zw_regression_watchdog.sql`, kept 90 days); `GET /v1/admin/watchdog`
(platform admins: newest run with sample ids, last 14 runs); `platformHealth.watchdog` (names and counts only) shown
as "Data watchdog" on Platform Settings > Overview. When any failing-mode check finds something, one summary e-mail
per UTC day goes to `ALERT_EMAIL` (the address `deploy/vps/health.sh` alerts use, `src/ops/alertRecipient.js`) via
SES. Tests: `server/test/watchdog.test.js` (seeded bad, good and out-of-window rows for every check).
