# Platform Settings redesign, 26 November 2026

Branch `platform-settings-redesign`, from `main` at 11f7b96 (not the live site, which is from 25 November and has no
Email screen). Not pushed, not deployed. Checked on the local dev server against the Auth, Firestore and Functions
emulators (project `demo-nirantar`, test data only), in dark and light mode and at phone width. Screenshots are in
[`platform-settings-2026-11-26/`](platform-settings-2026-11-26/).

## 1. What was wrong

Reviewed `src/pages/platform/PlatformSettings.jsx` and everything it rendered against the Web Interface Guidelines
(the `web-design-guidelines` skill), `DESIGN-SYSTEM.md` and what the owner of a GoHighLevel-style SaaS needs.

| # | Finding | Where |
|---|---|---|
| 1 | One long page of nine stacked panels: no menu, no search, no deep links. Email sat fourth, below a form whose Save button was mid-page. | PlatformSettings.jsx |
| 2 | Two save models mixed: one "Save Settings" for sign-ups + support, then a differently named button per panel. No warning before leaving with unsaved changes; switching away lost them silently. | all panels |
| 3 | No status at a glance. SMS was only a link elsewhere; Razorpay, webhooks, AI, storage and recent failures were not on the page at all. | page |
| 4 | Secrets kept in React state: the Meta App Secret and every Social Planner app secret were controlled password fields (`value={secret}`), with dots as a placeholder and "leave blank to keep it". | MetaConnectAppSettings, SocialAppsSettings |
| 5 | Checks only after a round trip: the Meta form had none in the browser (server errors came back as toasts); GST's Save was disabled until something changed (the guideline keeps submit enabled). | Meta, GST |
| 6 | Load errors without a way out on Meta, WhatsApp and Lead Ads; "Loading…" text instead of placeholders. | integrations |
| 7 | The same copy row written three times; long webhook URLs were cut off (`truncate`) instead of wrapping. | Meta, WhatsApp, Social |
| 8 | Platform changes were already written to the audit log (`agency_id: "platform"`) but nothing showed them. Saves of the Meta app, Lead Ads, WhatsApp and GST were not logged at all; the platform_config entries had no field-level changes. | auditTriggers, callables |
| 9 | Missing settings: no legal links (Razorpay asks for a refund policy before live payments), the 14-day trial was hard-coded, and the founding-member offer (`BillingConfig/founding`) had no screen. | billing, platform |

## 2. What changed

### Layout

- **Menu with search** (left, sticky; on phones a search box plus a section picker). Five groups: Platform, Messaging,
  Apps, Billing, Security. Each section opens on its own at `?section=<id>` (old names such as `?tab=phone` still work).
  The search matches labels and keywords ("twilio", "gstin", "trial", "secret"); Enter opens the best match.
- **One section frame**: the kit `Section` with its status pill on the right, and one **save bar** at the bottom of every
  form: "You have unsaved changes." + Discard + Save. While there are changes it sticks to the bottom of the screen.
- **Unsaved changes**: the menu marks the section with an amber dot; switching section asks "Leave without saving?";
  leaving the page or closing the tab asks too (`useAbandonGuard`).
- **States**: grey placeholder rows while loading (no motion with reduced motion), an error with Try Again, empty
  states that say what to do.

### Sections

| Section | Stored in | Enforced by |
|---|---|---|
| Overview (new) | read only | `platformHealth` (new callable) + billing `catalog` |
| Sign-ups & Maintenance | `SystemSettings/platform_config` (unchanged fields) | `agency/platform.js` (sign-up, sign-in), firestore.rules (writes in maintenance) |
| New Agency Defaults (new) | `BillingConfig/trial_policy`, `BillingConfig/founding` | billing `startTrial`, `catalog`, founding claim transaction |
| Legal Links (new) | `platform_config.legal` | `normalizeLegal` (server), public `getPlatformStatus` |
| Customer Support | `platform_config.support_contact` (unchanged) | `support/model.js cleanContact` |
| Email (AWS SES) | unchanged (`platformEmail`) | unchanged |
| SMS & Calls (new view) | TwilioCredentials `agency_default` (unchanged) | read-only status (`getTwilioStatus`), set in Phone Integration |
| WhatsApp, Facebook & Instagram, Lead Ads, Social Planner Apps | unchanged (`PlatformSecret/*`) | unchanged callables |
| Payments (Razorpay) (new view) | functions env + Secret Manager (unchanged) | read-only status, webhook URL and events |
| GST Invoices | unchanged (`BillingConfig/tax_profile`) | unchanged; saves now logged |
| Change History (new) | `AuditLog` (`agency_id: "platform"`) | `auditLogs` callable (platform admins only) |

### New settings, with their server side

- **Overview / health.** `platformHealth` (us-west1, platform admins, rate limited) returns facts only, never a secret:
  whether email, SMS, Meta, WhatsApp, Social apps, GST are set up; the AWS sandbox state the email sender already caches;
  Twilio Verify present; failed Razorpay webhook events among the last 50; the last billing check (`BillingReconciliation`);
  SMS keys refused by Twilio (`SmsInboundHealth`); the AI key present; the payment key's mode (`rzp_test_` / `rzp_live_`).
  Each part is read on its own, so one failure shows "Couldn't check" and the rest still answer. The page lists what needs
  attention, worst first, each with **Fix** opening its section, then one card per service, then the latest changes.
- **New Agency Defaults.** Billing actions `trial_policy` / `trial_policy_save` (platform admins). Trial 1 to 60 days
  (default stays 14), founding places never below those already claimed (read and written in one transaction). The
  next `startTrial` and the `catalog` (what the sign-up screen shows) use it. Each save is logged with before / after.
  Plan limits are shown read-only.
- **Legal Links.** Terms, privacy and refund & cancellation policy: an `https://` link or a page of this site; empty uses
  the site's own `/terms` and `/privacy`. The server cleans them again (`normalizeLegal`) and hands them out in the public
  `getPlatformStatus`. Shown where agencies start a trial, on their billing page and on Customer Support (`LegalLinks`).
- **Change History.** Who changed which setting and when, with the fields before and after (the existing audit drawer);
  filter: settings changes, Social Planner apps, or everything the team did. To make it complete:
  - `agencyAuditPlatform` now writes field-level changes with plain labels; old plain-text Twilio keys show only as
    "Credentials: [hidden]".
  - New trigger `agencyAuditPlatformSecret` logs saves of the Meta app, Lead Ads and WhatsApp (`PlatformSecret/meta`,
    `/whatsapp`), naming the admin from the `updated_by` the callables already store; secret values are hidden.
  - GST saves (`tax_profile_save`) and New Agency Defaults saves are logged by the billing callable.
  - Platform Settings stamps `updated_by` on each save, used when a write carries no sign-in; firestore.rules only lets a
    platform admin stamp their own uid.

### Secrets

`SecretInput`: a saved secret shows "Saved" and **Replace**; there is no field to read it back. Replace opens an empty,
uncontrolled password field kept out of password managers; the value is read once on save and cleared, and the form only
knows "something is typed". Used for the Meta App Secret and every Social Planner app secret. The AWS keys of the Email
section were already write-only. Razorpay, Twilio and AI keys are not entered on this page at all.

### Found while checking it live

- `platformHealth` asked Firestore for the newest billing check by a descending document-id scan, which Firestore refuses
  without an index; it now reads the last four daily reports by id.
- The trial field's label pointed at a wrapper, not the input; switch rows read the whole help text as their name.
- After saving, the Replace field stayed open; it now closes.
- In the emulators, Firestore triggers get a placeholder user, so browser saves were logged as "Team member"; the trigger
  now prefers a known person and falls back to the stamped `updated_by`.

## 3. Screenshots

| | |
|---|---|
| Overview, what needs attention (dark) | ![](platform-settings-2026-11-26/01-overview-attention-dark.jpg) |
| Overview, service cards and recent changes (dark) | ![](platform-settings-2026-11-26/02-overview-cards-dark.jpg) |
| Overview while loading | ![](platform-settings-2026-11-26/03-overview-loading-dark.jpg) |
| Unsaved change: menu dot, warning, sticky save bar | ![](platform-settings-2026-11-26/04-access-unsaved-dark.jpg) |
| Switching section with unsaved changes | ![](platform-settings-2026-11-26/05-leave-without-saving-dark.jpg) |
| New Agency Defaults, saved through the billing callable | ![](platform-settings-2026-11-26/06-new-agency-defaults-saved-dark.jpg) |
| Legal Links: the error under the field | ![](platform-settings-2026-11-26/07-legal-links-error-dark.jpg) |
| Legal Links saved | ![](platform-settings-2026-11-26/08-legal-links-saved-dark.jpg) |
| Meta app: saved secret, Replace | ![](platform-settings-2026-11-26/09-meta-secret-saved-dark.jpg) |
| Meta app: replacing the secret | ![](platform-settings-2026-11-26/10-meta-secret-replace-dark.png) |
| Search ("secret") | ![](platform-settings-2026-11-26/11-search-dark.jpg) |
| Payments (Razorpay): demo mode, failed webhook, webhook URL and events | ![](platform-settings-2026-11-26/12-payments-dark.jpg) |
| Change History | ![](platform-settings-2026-11-26/13-change-history-dark.jpg) |
| A change, field by field | ![](platform-settings-2026-11-26/14-change-detail-dark.jpg) |
| Overview (light) | ![](platform-settings-2026-11-26/15-overview-light.jpg) |
| Unsaved form (light) | ![](platform-settings-2026-11-26/16-new-agency-defaults-unsaved-light.jpg) |
| Phone width (light): search and section picker | ![](platform-settings-2026-11-26/17-overview-phone-light.jpg) |
| Phone width (dark): a form | ![](platform-settings-2026-11-26/18-legal-links-phone-dark.jpg) |

## 4. Stored data

No field was renamed or reshaped, so nothing needs migrating. `platform_config` keeps `allowSelfRegistration`,
`maintenanceMode`, `maintenanceMessage`, `support_contact` and gains `legal` and `updated_by`; every save still removes the
old plain-text fields (`twilioAccountSid`, `twilioAuthToken`, `defaultSmsSender`, `platformName`, `supportEmail`). Each
section now writes only its own fields (merged), so two sections never overwrite each other. `BillingConfig/trial_policy`
is new (absent = 14 days); `BillingConfig/founding` keeps its shape (`seats`, `claimed`, `enabled`).

## 5. Deploy (needs the owner's OK)

Functions whose code changed, and only those:

| Function | Region | Why |
|---|---|---|
| `platformHealth` | us-west1 | new |
| `agencyAuditPlatformSecret` | us-central1 | new trigger |
| `agencyAuditPlatform` | us-central1 | field-level changes, actor |
| `getPlatformStatus` | us-west1 | returns `legal` |
| `billing` | us-east1 | trial length, founding offer, GST and defaults logged |

Deploy `billing` with the same `BILLING_PROVIDER` env as before so its Razorpay secrets stay bound. Other functions that
load the touched modules (`auth.js`, `otp.js` read `getPlatformConfig`; billing jobs load `core.js` / `service.js`) do not
behave differently.

Hosting: yes. Firestore rules: yes (`SystemSettings`: `updated_by` can only be the writer). Indexes: none.

## 6. Tests

- New: `tests/platform-settings.test.js` (17: menu and search, browser and server checks agree, Overview words, Change
  History lines, wiring, secrets write-only), `tests/integration/platform-settings.integration.mjs` (40 checks: the real
  page in jsdom), `functions/test/platform-settings.test.js` (7: legal links, platformHealth never returns a secret, a
  failing part, Change History entries, trial policy end to end), a rules test for `updated_by`.
- Updated: support page test (`?section=support`), support-model and static rules wiring, agency-settings config shape.
- Results: `npm run lint` clean; `npm test` 1846/1846; `npm --prefix functions test` 1806/1806; rules (emulator) 156/156;
  `npm run test:pages` all 21 files green (Platform Settings 40/40, email 108/108, support 55/55); `npm run build` OK.
- Links that pointed at the top of Platform Settings now open their section: Customer Support's Contact Details
  (`?section=support`), the Email Services notices (`?section=email`), the dashboard's Platform Status card (`?section=access`).

## 7. Left out, on purpose

- Razorpay, Twilio and AI keys stay in Secret Manager / Phone Integration; this page shows their state only. Whether the
  Razorpay webhook secret is set can't be seen from outside the webhook function.
- The AI card reads `ANTHROPIC_API_KEY` from `platformHealth`'s own environment; if the key is set only on some functions'
  Cloud Run settings it reads "No key". Put it in `functions/.env.<project>` to make both agree.
- No platform-wide storage total (it would read every media file); per-agency usage stays under each agency.
- Platform name and logo in emails are not configurable here: the shared email layout is used by every email function,
  so changing it means redeploying all of them. Worth its own change.
