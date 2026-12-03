/**
 * Firebase-zero guard (docs/vps/FIREBASE_ZERO.md): Firebase is used for Authentication only. Every file under src/
 * (and the public chat widget) may import firebase/app and firebase/auth; any other Firebase SDK module
 * (firebase/firestore, firebase/functions, firebase/storage, firebase/messaging, ...), a Cloud Functions callable or a
 * cloudfunctions.net address fails, except:
 *   - src/lib/firebaseLeftovers.js: the Functions SDK, ONLY for the auth admin callables of agent z1 (Z1_AUTH below);
 *   - src/lib/appCheck.js: firebase/app-check (App Check for Firebase Authentication, off without a site key);
 *   - FIRESTORE_PORT: the screens the Firestore port has not moved to the VPS API yet. A frozen list: it may only
 *     shrink (an entry that no longer imports Firestore fails until it is removed; a new file fails).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { FIREBASE_LEFTOVERS } from "../src/lib/callableRoutesModel.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The auth admin callables of agent z1 (tenancy, users and auth admin): the only ones that may still be Cloud Functions. */
const Z1_AUTH = ["authConfig", "authEmail", "passwordReset", "requestPasswordReset", "bootstrapFirstAdmin", "sendOtp", "verifyOtp", "linkPhoneNumber", "revokeMySessions"];

/** Not Firebase-zero yet: Firestore reads / writes of screens the Firestore port still has to move (owner: that port). */
const FIRESTORE_PORT = [
  "src/lib/firestoreLegacy.js",
  "src/components/Dialer.jsx", "src/components/DialerTabs.jsx", "src/components/Layout.jsx", "src/components/PlatformLayout.jsx",
  "src/components/QuickNotesWidget.jsx", "src/components/SubAccountSwitcher.jsx", "src/components/access/AccessRequestsPanel.jsx",
  "src/components/auth/ContactVerification.jsx", "src/components/automation/RunsViews.jsx", "src/components/automation/actionFields/ActionExtras.jsx",
  "src/components/automation/actionFields/shared.jsx", "src/components/automation/list/workflowData.js", "src/components/automation/useWorkflowLookups.js",
  "src/components/billing/AgencyBilling.jsx", "src/components/contacts/tabs/CompaniesView.jsx", "src/components/conversations/AiSuggestions.jsx",
  "src/components/conversations/ContactChannels.jsx", "src/components/conversations/ConversationBubble.jsx",
  "src/components/conversations/ConversationContextPanel.jsx", "src/components/conversations/ConversationsAnalyticsView.jsx",
  "src/components/conversations/ManualActionsView.jsx", "src/components/conversations/ScheduledMessages.jsx", "src/components/conversations/SnippetsView.jsx",
  "src/components/conversations/TriggerLinksView.jsx", "src/components/conversations/companyContacts.js", "src/components/conversations/useInboxMessages.js",
  "src/components/documents/manage/documentsData.js", "src/components/marketing/AffiliateManagerView.jsx", "src/components/marketing/BrandBoardsView.jsx",
  "src/components/marketing/CampaignEditorDialog.jsx", "src/components/marketing/CampaignsManagementView.jsx", "src/components/marketing/EmailStatisticsView.jsx",
  "src/components/marketing/EmailTemplatesView.jsx", "src/components/marketing/MarketingProspectingView.jsx", "src/components/marketing/media/mediaApi.js",
  "src/components/marketing/media/useMediaLibrary.js", "src/components/marketing/memberships/membershipsApi.js", "src/components/marketing/social/socialApi.js",
  "src/components/notifications/NotificationBell.jsx", "src/components/notifications/NotificationPreferences.jsx",
  "src/components/notifications/notificationsApi.js", "src/components/notifications/useNotifications.js", "src/components/onboarding/OnboardingWizard.jsx",
  "src/components/platform/settings/usePlatformConfig.js", "src/components/pwa/PwaHost.jsx", "src/components/search/GlobalSearchModal.jsx",
  "src/components/search/NavSearchBar.jsx", "src/components/settings/AgencyCompanySettings.jsx", "src/components/settings/AgencyPhoneIntegration.jsx",
  "src/components/settings/ImportDataSection.jsx", "src/components/settings/SubAccountStaffManager.jsx", "src/components/settings/agency/AnnouncementsSettings.jsx",
  "src/components/settings/agency/CustomLinkFrame.jsx", "src/components/settings/agency/CustomMenuLinksSettings.jsx",
  "src/components/settings/agency/MobileAppSettings.jsx", "src/components/settings/agency/useAgencyBranding.js",
  "src/components/settings/subaccount/ChatWidgetSettings.jsx", "src/components/settings/subaccount/UrlRedirects.jsx", "src/components/settings/subaccount/shell.jsx",
  "src/components/sites/FormBuilder.jsx", "src/components/sites/FormSubmissions.jsx", "src/components/sites/SiteEditor.jsx",
  "src/components/snapshots/DeploySnapshotDialog.jsx", "src/components/theme/ThemeToggle.jsx", "src/lib/AuthContext.jsx", "src/lib/accountDocs.js",
  "src/lib/accountStore.js", "src/lib/agencyApi.js", "src/lib/conversationReadStore.js", "src/lib/messageInfo.js", "src/lib/otpService.js",
  "src/lib/recordingService.js", "src/lib/scopedContacts.js", "src/lib/subAccountCreate.js", "src/lib/tenancyWrites.js", "src/lib/tenantScope.js",
  "src/lib/useConversationState.js", "src/lib/vpsRecords.js", "src/lib/workflowsStore.js", "src/pages/Dashboard.jsx", "src/pages/PlatformAgencies.jsx",
  "src/pages/Settings.jsx", "src/pages/SubAccounts.jsx", "src/pages/Team.jsx", "src/pages/account/AccountAIAgents.jsx", "src/pages/account/AccountMobileApp.jsx",
  "src/pages/account/AccountReputation.jsx", "src/pages/account/AccountSettings.jsx", "src/pages/account/AccountSites.jsx",
  "src/pages/account/AccountWorkflowBuilder.jsx", "src/pages/account/Conversations.jsx", "src/pages/account/Launchpad.jsx",
  "src/pages/platform/PlatformDashboard.jsx", "src/pages/platform/PlatformSubAccounts.jsx", "src/pages/platform/PlatformUsers.jsx",
  "src/utils/csvHelper.js", "src/utils/versionHistory.js",
];

/** path -> the Firebase modules (besides app / auth) it may import, and why. */
const ALLOWLIST = {
  "src/lib/firebaseLeftovers.js": { modules: ["functions"], why: "the auth admin callables of agent z1 (Z1_AUTH) until their VPS port lands" },
  "src/lib/appCheck.js": { modules: ["app-check"], why: "App Check for Firebase Authentication (off unless VITE_APPCHECK_SITE_KEY)" },
  ...Object.fromEntries(FIRESTORE_PORT.map((f) => [f, { modules: ["firestore"], why: "Firestore port (not moved to the VPS API yet)" }])),
};

const SDK_IMPORT = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["']firebase\/([a-z-]+)(?:\/[a-z-]+)?["']/g;
const FUNCTIONS_HOST = /cloudfunctions\.net/;
const AUTH_ONLY = new Set(["app", "auth"]);

function files(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(m?js|jsx|ts|tsx|html)$/.test(name)) out.push(p);
  }
  return out;
}
const sources = () => [...files(join(ROOT, "src")), ...files(join(ROOT, "public", "widget"))].map((f) => ({ rel: relative(ROOT, f).split(sep).join("/"), text: readFileSync(f, "utf8") }));
const firebaseModules = (text) => [...text.matchAll(SDK_IMPORT)].map((m) => m[1]);

test("Firebase is Authentication only: no other Firebase SDK, no Cloud Functions address in src/", () => {
  const bad = [];
  for (const { rel, text } of sources()) {
    const allowed = new Set(ALLOWLIST[rel]?.modules || []);
    for (const m of firebaseModules(text)) if (!AUTH_ONLY.has(m) && !allowed.has(m)) bad.push(`${rel}: imports firebase/${m}`);
    if (FUNCTIONS_HOST.test(text)) bad.push(`${rel}: names a cloudfunctions.net address`);
    if (/gstatic\.com\/firebasejs/.test(text)) bad.push(`${rel}: loads the Firebase SDK from the CDN`);
  }
  assert.deepEqual(bad, [], `Firebase is for sign-in only; serve these from the VPS API:\n${bad.join("\n")}`);
});

test("firebase/functions, firebase/storage and firebase/messaging are gone (only z1's auth callables remain)", () => {
  const users = (mod) => sources().filter(({ text }) => firebaseModules(text).includes(mod)).map((s) => s.rel);
  assert.deepEqual(users("storage"), []);
  assert.deepEqual(users("messaging"), []);
  assert.deepEqual(users("functions"), ["src/lib/firebaseLeftovers.js"]);
  for (const [name, owner] of Object.entries(FIREBASE_LEFTOVERS)) {
    assert.equal(owner, "auth", `${name} is not an auth admin callable`);
    assert.ok(Z1_AUTH.includes(name), `${name} is not one of z1's callables`);
  }
  for (const { rel, text } of sources()) {
    if (rel === "src/lib/firebaseLeftovers.js") continue;
    assert.doesNotMatch(text, /callFirebaseLeftover\s*\(\s*["'`]/, `${rel} calls a Cloud Function by name`);
  }
});

test("src/lib/firebase.js sets up Authentication only", () => {
  const fb = readFileSync(join(ROOT, "src/lib/firebase.js"), "utf8");
  assert.deepEqual(firebaseModules(fb), ["auth"]);
  assert.equal(/storageBucket|getStorage|getFunctions|getFirestore|getMessaging|initializeFirestore/.test(fb), false);
  assert.deepEqual(firebaseModules(readFileSync(join(ROOT, "src/lib/firebaseApp.js"), "utf8")), ["app"]);
});

test("the allowlist names files that exist and still need it (the Firestore list only shrinks)", () => {
  for (const [rel, { modules }] of Object.entries(ALLOWLIST)) {
    const used = firebaseModules(readFileSync(join(ROOT, rel), "utf8"));
    for (const m of modules) assert.ok(used.includes(m), `${rel} no longer imports firebase/${m}: remove its allowlist entry`);
  }
  if (!Object.keys(FIREBASE_LEFTOVERS).length) assert.fail("FIREBASE_LEFTOVERS is empty: delete src/lib/firebaseLeftovers.js and its allowlist entry");
});

test("the callables of the Firebase-zero ports are never Firebase leftovers", () => {
  const ported = [
    "dispatchCampaign", "getCampaignStats", "sendCampaignTest", "sendTemplateTest", "sendTestEmail",
    "startMailboxOAuth", "disconnectMailbox", "listMailboxConnections", "setDefaultMailbox", "socialInvite", "publishSite", "unpublishSite",
    "getTwilioNumbers", "listTwilioStatuses", "platformEmail", "getStorageUsage", "recomputeContactScores",
    "bulkJobs", "contactsQuery", "controlBulkAction", "startBulkMessage", "sendBulkTestEmail",
    "crmListAssignees", "mergeContacts", "migrateOpportunities", "crmListContactPayments", "sendEmail", "sendTestEmail",
    "pushDevice", "platformHealth", "agencyAffiliate", "mediaZip",
  ];
  for (const name of ported) assert.equal(Object.hasOwn(FIREBASE_LEFTOVERS, name), false, name);
});
