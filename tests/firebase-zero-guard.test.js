/**
 * Firebase-zero guard (docs/vps/FIREBASE_ZERO.md, docs/vps/AUTH_ADMIN.md): Firebase is used for Authentication only.
 *
 *   1. No file under src/ (or the public chat widget) imports the Cloud Functions or Cloud Storage SDK or names a
 *      cloudfunctions.net address, except src/lib/firebaseLeftovers.js (the FIREBASE_LEFTOVERS callables of ports that
 *      have not landed yet).
 *   2. No file under src/ uses Firestore (imports firebase/firestore, or `db` from @/lib/firebase) except
 *      src/lib/firebase.js and OTHERS: files of modules that still read / write Firestore, listed so nobody adds a new
 *      one. Remove a file from OTHERS when it is clean (the test says so).
 *   3. The tenancy / users / admin / sign-in files (OWNED) are completely clean, and no auth, tenancy or push callable
 *      is a Firebase leftover.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { FIREBASE_LEFTOVERS } from "../src/lib/callableRoutesModel.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** path (posix, from the repo root) -> why it may still use the Functions SDK. */
const ALLOWLIST = {
  "src/lib/firebaseLeftovers.js": "the one place left that calls Cloud Functions: the FIREBASE_LEFTOVERS callables (platform health / affiliate, media zip)",
};
/** Tenancy, users, admin, sign-in, push, onboarding, platform pages: never Firestore, never a Firebase callable. */
const OWNED = [
  "src/components/Layout.jsx",
  "src/components/PlatformLayout.jsx",
  "src/components/SubAccountSwitcher.jsx",
  "src/components/UserNotRegisteredError.jsx",
  "src/components/access/AccessRequestsPanel.jsx",
  "src/components/auth/ContactVerification.jsx",
  "src/components/billing/AgencyBilling.jsx",
  "src/components/billing/SubAccountStatusBanner.jsx",
  "src/components/notifications/NotificationBell.jsx",
  "src/components/notifications/NotificationPreferences.jsx",
  "src/components/notifications/notificationsApi.js",
  "src/components/notifications/useNotifications.js",
  "src/components/notifications/usePushDevice.js",
  "src/components/onboarding/OnboardingWizard.jsx",
  "src/components/platform/settings/usePlatformConfig.js",
  "src/components/pwa/PwaHost.jsx",
  "src/components/settings/AgencyCompanySettings.jsx",
  "src/components/settings/AgencyPhoneIntegration.jsx",
  "src/components/settings/agency/AnnouncementsSettings.jsx",
  "src/components/settings/agency/CustomLinkFrame.jsx",
  "src/components/settings/agency/CustomMenuLinksSettings.jsx",
  "src/components/settings/agency/MobileAppSettings.jsx",
  "src/components/settings/agency/useAgencyBranding.js",
  "src/components/settings/subaccount/shell.jsx",
  "src/components/snapshots/DeploySnapshotDialog.jsx",
  "src/components/subaccounts/ChangeMainContactDialog.jsx",
  "src/components/theme/ThemeToggle.jsx",
  "src/lib/AuthContext.jsx",
  "src/lib/accessRequests.js",
  "src/lib/accountEmails.js",
  "src/lib/auditLogApi.js",
  "src/lib/billingApiModel.js",
  "src/lib/customSchema.js",
  "src/lib/otpService.js",
  "src/lib/passwordReset.js",
  "src/lib/push/pushClient.js",
  "src/lib/snapshotsApi.js",
  "src/lib/subAccountCreate.js",
  "src/lib/subAccountOwner.js",
  "src/lib/tenancyApi.js",
  "src/lib/tenancyApiModel.js",
  "src/lib/tenancyWrites.js",
  "src/lib/vpsCallable.js",
  "src/pages/AcceptInvitation.jsx",
  "src/pages/Login.jsx",
  "src/pages/PlatformAgencies.jsx",
  "src/pages/Settings.jsx",
  "src/pages/SubAccounts.jsx",
  "src/pages/Team.jsx",
  "src/pages/account/AccountMobileApp.jsx",
  "src/pages/platform/PlatformDashboard.jsx",
  "src/pages/platform/PlatformSubAccounts.jsx",
  "src/pages/platform/PlatformUsers.jsx"
];
/** Files that still use Firestore (owned by other modules). */
const OTHERS = new Set([
  "src/components/Dialer.jsx",
  "src/components/DialerTabs.jsx",
  "src/components/QuickNotesWidget.jsx",
  "src/components/automation/RunsViews.jsx",
  "src/components/automation/actionFields/ActionExtras.jsx",
  "src/components/automation/actionFields/shared.jsx",
  "src/components/automation/list/workflowData.js",
  "src/components/automation/useWorkflowLookups.js",
  "src/components/contacts/tabs/CompaniesView.jsx",
  "src/components/conversations/AiSuggestions.jsx",
  "src/components/conversations/ContactChannels.jsx",
  "src/components/conversations/ConversationBubble.jsx",
  "src/components/conversations/ConversationContextPanel.jsx",
  "src/components/conversations/ConversationsAnalyticsView.jsx",
  "src/components/conversations/ManualActionsView.jsx",
  "src/components/conversations/ScheduledMessages.jsx",
  "src/components/conversations/SnippetsView.jsx",
  "src/components/conversations/TriggerLinksView.jsx",
  "src/components/conversations/companyContacts.js",
  "src/components/conversations/useInboxMessages.js",
  "src/components/documents/manage/documentsData.js",
  "src/components/marketing/AffiliateManagerView.jsx",
  "src/components/marketing/BrandBoardsView.jsx",
  "src/components/marketing/CampaignEditorDialog.jsx",
  "src/components/marketing/CampaignsManagementView.jsx",
  "src/components/marketing/EmailStatisticsView.jsx",
  "src/components/marketing/EmailTemplatesView.jsx",
  "src/components/marketing/MarketingProspectingView.jsx",
  "src/components/marketing/media/mediaApi.js",
  "src/components/marketing/media/useMediaLibrary.js",
  "src/components/marketing/memberships/membershipsApi.js",
  "src/components/marketing/social/socialApi.js",
  "src/components/search/GlobalSearchModal.jsx",
  "src/components/search/NavSearchBar.jsx",
  "src/components/settings/ImportDataSection.jsx",
  "src/components/settings/subaccount/ChatWidgetSettings.jsx",
  "src/components/settings/subaccount/UrlRedirects.jsx",
  "src/components/sites/FormBuilder.jsx",
  "src/components/sites/FormSubmissions.jsx",
  "src/components/sites/SiteEditor.jsx",
  "src/lib/accountDocs.js",
  "src/lib/accountStore.js",
  "src/lib/conversationReadStore.js",
  "src/lib/messageInfo.js",
  "src/lib/recordingService.js",
  "src/lib/scopedContacts.js",
  "src/lib/tenantScope.js",
  "src/lib/useConversationState.js",
  "src/lib/vpsRecords.js",
  "src/lib/workflowsStore.js",
  "src/pages/Dashboard.jsx",
  "src/pages/account/AccountAIAgents.jsx",
  "src/pages/account/AccountReputation.jsx",
  "src/pages/account/AccountSettings.jsx",
  "src/pages/account/AccountSites.jsx",
  "src/pages/account/AccountWorkflowBuilder.jsx",
  "src/pages/account/Conversations.jsx",
  "src/pages/account/Launchpad.jsx",
  "src/utils/csvHelper.js",
  "src/utils/versionHistory.js"
]);

const SDK_IMPORT = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["']firebase\/(functions|storage)["']/;
const FUNCTIONS_HOST = /cloudfunctions\.net/;
const FIRESTORE_IMPORT = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["']firebase\/firestore["']/;
const DB_IMPORT = /import\s*\{[^}]*\bdb\b[^}]*\}\s*from\s*["']@\/lib\/firebase["']/;
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

function files(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(m?js|jsx|ts|tsx|html)$/.test(name)) out.push(p);
  }
  return out;
}
const rel = (f) => relative(ROOT, f).split(sep).join("/");
const usesFirestore = (text) => { const s = stripComments(text); return FIRESTORE_IMPORT.test(s) || DB_IMPORT.test(s); };

test("no src/ file uses Cloud Functions, Cloud Storage or a cloudfunctions.net address", () => {
  const bad = [];
  for (const f of [...files(join(ROOT, "src")), ...files(join(ROOT, "public", "widget"))]) {
    const r = rel(f);
    if (ALLOWLIST[r]) continue;
    const text = readFileSync(f, "utf8");
    const m = SDK_IMPORT.exec(text);
    if (m) bad.push(`${r}: imports firebase/${m[1]}`);
    if (FUNCTIONS_HOST.test(text)) bad.push(`${r}: names a cloudfunctions.net address`);
  }
  assert.deepEqual(bad, [], `Firebase is for sign-in only; serve these from the VPS API:\n${bad.join("\n")}`);
});

test("the allowlist names files that exist and still need it", () => {
  for (const r of Object.keys(ALLOWLIST)) {
    const text = readFileSync(join(ROOT, r), "utf8");
    assert.ok(SDK_IMPORT.test(text) || FUNCTIONS_HOST.test(text), `${r} no longer needs its allowlist entry: remove it`);
  }
  if (!Object.keys(FIREBASE_LEFTOVERS).length) assert.fail("FIREBASE_LEFTOVERS is empty: delete src/lib/firebaseLeftovers.js and its allowlist entry");
});

test("the callables of the Firebase-zero ports are never Firebase leftovers", () => {
  const ported = [
    "dispatchCampaign", "getCampaignStats", "sendCampaignTest", "sendTemplateTest", "sendTestEmail",
    "startMailboxOAuth", "disconnectMailbox", "listMailboxConnections", "setDefaultMailbox", "socialInvite", "publishSite", "unpublishSite",
    "getTwilioNumbers", "listTwilioStatuses", "platformEmail", "getStorageUsage", "recomputeContactScores",
    "bulkJobs", "contactsQuery", "controlBulkAction", "startBulkMessage", "sendBulkTestEmail",
    "crmListAssignees", "mergeContacts", "migrateOpportunities", "crmListContactPayments", "sendEmail",
    // tenancy / sign-in / push (server/src/admin)
    "authConfig", "authEmail", "passwordReset", "requestPasswordReset", "bootstrapFirstAdmin", "sendOtp", "verifyOtp", "linkPhoneNumber",
    "revokeMySessions", "pushDevice", "saas", "snapshots", "createSubAccount", "ensureUserProfile", "listUsers", "setUserStatus",
  ];
  for (const name of ported) assert.equal(Object.hasOwn(FIREBASE_LEFTOVERS, name), false, name);
  const owners = new Set(Object.values(FIREBASE_LEFTOVERS));
  for (const o of owners) assert.ok(["platform", "media", "push"].includes(o), `unknown owner ${o}`);
});

test("Firebase Storage and Functions are gone from the web app's Firebase setup", () => {
  const fb = readFileSync(join(ROOT, "src/lib/firebase.js"), "utf8");
  assert.equal(/storageBucket|getStorageInstance|getFunctions/.test(fb), false);
});

test("tenancy / users / admin files never use Firestore", () => {
  const bad = [];
  for (const f of OWNED) {
    assert.ok(existsSync(join(ROOT, f)), `${f} is listed but does not exist`);
    if (usesFirestore(readFileSync(join(ROOT, f), "utf8"))) bad.push(f);
  }
  assert.deepEqual(bad, [], bad.join("\n"));
});

test("no NEW file under src/ uses Firestore; OTHERS lists only files that still do", () => {
  const bad = [];
  const stale = [];
  for (const f of files(join(ROOT, "src"))) {
    const r = rel(f);
    if (r === "src/lib/firebase.js") continue;
    const uses = usesFirestore(readFileSync(f, "utf8"));
    if (uses && !OTHERS.has(r)) bad.push(r);
    if (!uses && OTHERS.has(r)) stale.push(r);
  }
  assert.deepEqual(bad, [], `Firestore is used here; move it to the VPS API:\n${bad.join("\n")}`);
  assert.deepEqual(stale, [], `these no longer use Firestore: remove them from OTHERS\n${stale.join("\n")}`);
});

test("the tenancy callables of the browser all exist on the VPS", () => {
  const server = readFileSync(join(ROOT, "server/src/admin/register.js"), "utf8");
  const names = new Set();
  for (const f of OWNED) for (const m of readFileSync(join(ROOT, f), "utf8").matchAll(/(?:vpsCallable|callVps)\(\s*["'](\w+)["']/g)) names.add(m[1]);
  const missing = [...names].filter((n) => !server.includes(n) && !["support", "ideas"].includes(n));
  assert.deepEqual(missing, []);
});
