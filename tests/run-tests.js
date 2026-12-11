/**
 * Test Runner Entrypoint
 * Executes the E2E CRM Pipeline test suite using Node's test runner API.
 */

import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testFile = path.join(__dirname, 'e2e-crm-pipeline.test.js');
const adversarialFile = path.join(__dirname, 'adversarial-tier5-hardening.test.js');
const challenger1File = path.join(__dirname, 'empirical-m4-challenger1.test.js');
const permissionsFile = path.join(__dirname, 'agency-view-and-subaccount-permissions.test.js');
const otpFile = path.join(__dirname, 'otp-authentication.test.js');
const marketingFile = path.join(__dirname, 'ghl-marketing-hub.test.js');
const workflowFile = path.join(__dirname, 'workflow-builder.test.js');
const bulkFile = path.join(__dirname, 'bulk-messaging.test.js');
const convBulkFile = path.join(__dirname, 'conversation-bulk.test.js');
const hooksFile = path.join(__dirname, 'hooks-order.test.js');
const readFile_ = path.join(__dirname, 'conversation-read.test.js');
const iconsFile = path.join(__dirname, 'step-icons.test.js');
const statsFile = path.join(__dirname, 'campaign-stats.test.js');
const pricingFile = path.join(__dirname, 'landing-pricing.test.js');
const landingLinksFile = path.join(__dirname, 'landing-links.test.js');
const rulesFile = path.join(__dirname, 'firestore-rules-static.test.js');
// Build-wave suites (crm, conversations, sites, growth)
const waveFiles = [
  // Stored snippet HTML never reaches the page unsanitized (security audit 2026-12-06).
  'snippet-html-safety.test.js',
  // Interface languages (src/i18n): registry, resolution, key/placeholder parity, server codes, formatters.
  'i18n-resources.test.js',
  // i18n CI gates: dictionaries parse, key / plural / placeholder parity, keys used exist, no new hard-coded strings in
  // translated files (baseline tests/i18n-untranslated.json), coverage report (docs/vps/I18N.md).
  'i18n-gates.test.js',
  // Public pages (booking links, signing, forms, sites) follow the visitor's browser language, not the CRM user's.
  'i18n-public-language.test.js',
  'ai-assist.test.js',
  'firebase-zero-guard.test.js',
  // Regression guards (docs/vps/RELEASE_GATE.md): every fixed bug keeps a test that fails if the fix is reverted, and
  // every tests/*.test.js file is either run here or listed as retired with a reason (runner-coverage.test.js).
  'regression-guards.test.js',
  'runner-coverage.test.js',
  // Suites that existed but were never run by `npm test` (found by runner-coverage.test.js, all green):
  'contact-location-additional.test.js', // Additional Emails / Phones lists, contact country / time zone rule
  'contacts-write.test.js',
  'csv-validation.test.js',
  'messaging-api-model.test.js',
  'fdd-waiting.test.js',
  'adversarial-m2.test.js',
  'empirical-m2-challenger1.test.js',
  'empirical-m4-challenger2.test.js',
  'marketing-stress-challenger.test.js',
  'callable-routes.test.js',
  'payments-callables.test.js',
  'invoice-doc.test.js',
  'account-emails.test.js',
  'contact-verification-parity.test.js',
  'audit-fixes.test.js',
  'crm-model.test.js',
  'merge-field-picker.test.js',
  'email-composer-model.test.js',
  'contact-list-parity.test.js',
  'contacts-parity-model.test.js',
  'contacts-backend.test.js',
  // Contact filters (GoHighLevel drawer) and custom field types: browser model in step with the server's SQL builder.
  'contact-filters.test.js',
  'contacts-list-parity.test.js',
  'contact-view.test.js',
  'tenancy-backend.test.js',
  'firebase-zero-guard.test.js',
  'sub-account-create.test.js',
  'timezone-region.test.js',
  'phone-default.test.js',
  'apps-backend.test.js',
  'apps-lists.test.js',
  'live-updates.test.js',
  'meta-backend.test.js',
  'backend-flags.test.js',
  'workflows-backend.test.js',
  'vps-records.test.js',
  'vps-storage.test.js',
  'firestore-account-switch.test.js',
  'tenancy-writes.test.js',
  'agency-scope.test.js',
  'support-backend.test.js',
  // Platform events (server/src/platformEvents): catalogue, System workflow rules, broadcasts, preferences, shell choices.
  'platform-events-rules.test.js',
  'conversations-backend.test.js',
  'phone-system.test.js',
  'opportunities-backend.test.js',
  'crm-basics-models.test.js',
  'calendars-backend.test.js',
  'sites-backend.test.js',
  'marketing-backend.test.js',
  'billing-backend.test.js',
  'app-origin-compose.test.js',
  'brand-address.test.js',
  'business-profile.test.js',
  'no-online-payments.test.js',
  'opportunity-import.test.js',
  'document-editor.test.js',
  'documents-manage.test.js',
  'document-render.test.js',
  'document-autosave.test.js',
  'document-storage.test.js',
  'chat-widget.test.js',
  'opportunity-form.test.js',
  'forecast-math.test.js',
  'notifications-search.test.js',
  'notifications-center.test.js',
  'notification-emails.test.js',
  'suggestions-model.test.js',
  'support-model.test.js',
  // Support desk (docs/vps/SUPPORT_DESK.md): case states, business-hours SLA clock + pauses, routing, entitlement, inbox.
  'support-desk-model.test.js',
  // Help center + assistant (docs/vps/HELP_CENTER.md): search ranking, deflection, visibility, citations, SEO tags.
  'help-center-model.test.js',
  'conversation-state.test.js',
  'conversation-number.test.js',
  'conversation-inbox-window.test.js',
  'conversations-channels.test.js',
  'conversation-media.test.js',
  // Inbox UX: opens on Unread, Filters drawer rules, contact header lines (owner requests 5-8)
  'conversation-inbox-ux.test.js',
  // GHL Conversations parity: internal comment @mentions, Mention filter (docs/vps/PARITY_CONVERSATIONS.md)
  'conversation-parity.test.js',
  'message-info.test.js',
  'sites-model.test.js',
  'growth-reporting.test.js',
  'report-server-parity.test.js',
  'growth-email-blocks.test.js',
  'growth-automation-builder.test.js',
  'access-requests.test.js',
  'version-history.test.js',
  'seo.test.js',
  'brand.test.js',
  // Tag boxes: suggestions while typing (starts-with first), one tag per name ignoring case / spaces, import merges.
  'tag-suggestions.test.js',
  'app-urls.test.js',
  'landing-calculator.test.js',
  'memberships-model.test.js',
  'recording-playback.test.js',
  'call-recordings.test.js',
  'member-portal.test.js',
  'data-rights.test.js',
  'security-hardening.test.js',
  'signed-in-hint.test.js',
  // Security floors for packages npm audit flagged (critical / high); fails if a vulnerable version comes back.
  'dependency-floor.test.js',
  // Sign-in and staff pages carry X-Frame-Options / frame-ancestors in the Caddyfile; embeddable visitor pages do not.
  'caddy-framing.test.js',
  'quill-fork.test.js',
  'server-error-text.test.js',
  'spellcheck-model.test.js',
  'lib-text.test.js',
  'caddy-hsts.test.js',
  'rls-trial-script.test.js',
  'zod-4.test.js',
  'router-v7.test.js',
  'ssh-hardening.test.js',
  'subaccount-admin-scope.test.js',
  'team-permissions.test.js',
  'error-reporting.test.js',
  'browser-compat.test.js',
  'razorpay-billing.test.js',
  'ui-audit-fixes.test.js',
  // Email in Conversations: the workspace's sender in the composer, notes under received email, no raw provider text.
  'workspace-email.test.js',
  'sms-dlt.test.js',
  'whatsapp-model.test.js',
  'lead-ads.test.js',
  'gst-model.test.js',
  'pwa.test.js',
  'bulk-actions.test.js',
  'bulk-stats.test.js',
  'call-reports.test.js',
  'bulk-error-codes.test.js',
  'recycle-bin.test.js',
  // From / caller ID pickers: only the numbers assigned in Phone System, never the shared Twilio account's list.
  'sender-numbers.test.js',
  'external-overlays.test.js',
  'field-sweep.test.js',
  'assignee-names.test.js',
  'company-list.test.js', 'contact-list-prefs.test.js',
  // Bulk SMS / email / WhatsApp dialogs: the Mode section (now / scheduled / drip) must plan what the server plans.
  'bulk-schedule-model.test.js',
  'date-time-picker-model.test.js',
  // Workflows list helpers (counters, folders, import / export) - existed but was never run by `npm test`.
  'workflow-list.test.js',
  'workflow-sweep.test.js',
  'pipelines-sweep.test.js',
  'calendars-sweep.test.js',
  'last-activity.test.js',
  // Sub-account switcher: the same section in the other sub-account (record ids dropped, fallback to its dashboard).
  'sub-account-switch-path.test.js',
  // Settings > Audit Logs: filter model, time formatting, before / after rows, record links, the browser write stamp.
  'audit-logs.test.js',
  // Media Storage rebuild (GoHighLevel layout): sorting, filters, folders / breadcrumbs, duplicate names, uploads.
  'media-library.test.js',
  // Social Planner: composer checks per network (parity with the server), IST schedules, CSV, calendar model
  'social-planner.test.js',
  // Contact CSV import + custom fields: Contact fields only, header matching, typed values in custom_fields[<id>],
  // update merges per field path, export -> import round trip, values left out listed in the Bulk Action.
  'contact-import-custom-fields.test.js',
  // No duplicate custom fields / custom values / folders: naming rules, browser and server copies in step, no direct creates.
  'custom-field-names.test.js',
  // Large sub-accounts (78,000 contacts): no screen reads a whole Contact / Activity collection (static scan of src), and
  // the counts, windows, tags and lookups the screens use instead.
  'no-unbounded-contact-reads.test.js',
  'account-stats.test.js',
  // Large contact imports: batched saves, duplicate check by the file's keys, re-running an interrupted import, CSV reader.
  'contact-import-large.test.js',
  'tags-from-data.test.js',
  // Contact imports run on the server: its copy of the import rules decides as the browser's did.
  'contact-import-server-parity.test.js',
  // Light / dark mode: which pages follow it, tokens of both themes, the toggle in every top bar, no dark-only colors.
  'theme.test.js',
  'shell-topbar-i18n.test.js',
  'dialog-keys.test.js',
  'dialogs-radix.test.js',
  'return-focus.test.js',
  'focus-visible.test.js',
  // Conversations contact panel (GHL): every custom folder, field-level saves, DND patches, rail views, per-user prefs.
  'conversation-contact-panel.test.js',
  'page-tabs.test.js',
  'page-skeletons.test.js',
  'design-round2.test.js',
  // Email (AWS SES): status in words, form checks, what is saved, DNS rows, IAM and trust policies, wording.
  'email-model.test.js',
  // New-client journey: email sign-up needs no phone (src/lib/phoneVerification.js).
  'signup-phone-optional.test.js',
  // Onboarding wizard: the picked pipeline is the one default; Back/Continue never makes a second sub-account.
  'onboarding-pipeline.test.js',
  // Platform Settings: menu and search, form checks in step with the server, Overview status words, Change History, wiring.
  'platform-settings.test.js',
  // New sub-account: Launchpad reads in parallel; the wizard's industry is saved as business_industry.
  'launchpad-industry.test.js',
  // Invitation form: labels tied to inputs, autocomplete hints, 8-character new passwords.
  'invite-form.test.js',
  // Platform > Agencies: suspending an agency is confirmed first.
  'platform-suspend-confirm.test.js',
  // Help site (docs-site/): every page builds, no broken links or anchors, sitemap / robots / SEO tags, search index.
  'docs-site.test.js',
  // Consent history on the contact (SMS / WhatsApp STOP / START): source words, Opted out / in, current-state line.
  'consent-history.test.js',
  // Conversations inbox parity: SLA rules match the server's, SLA sorts, Let's Start queue, trigger link tags, new filters.
  'inbox-sla.test.js',
].map((f) => path.join(__dirname, f));

console.log('================================================================');
console.log('🚀 Running GoHighLevel CRM, Pipeline & Marketing Hub Test Track');
console.log('================================================================\n');

const testStream = run({
  files: [testFile, adversarialFile, challenger1File, permissionsFile, otpFile, marketingFile, workflowFile, bulkFile, convBulkFile, hooksFile, readFile_, iconsFile, statsFile, pricingFile, landingLinksFile, rulesFile, ...waveFiles],
});

testStream
  .compose(new spec())
  .pipe(process.stdout);

testStream.on('test:fail', () => {
  process.exitCode = 1;
});
