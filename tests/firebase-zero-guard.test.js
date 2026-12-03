/**
 * Firebase-zero guard (docs/vps/FIREBASE_ZERO.md, docs/vps/AUTH_ADMIN.md): Firebase is used for Authentication only.
 *
 *   1. Every file under src/ (and the public chat widget) may import firebase/app and firebase/auth. Any other Firebase
 *      SDK module (firebase/firestore, firebase/functions, firebase/storage, firebase/messaging, ..., static, dynamic or
 *      require), the Firebase CDN or a cloudfunctions.net address fails. Exceptions: src/lib/appCheck.js
 *      (firebase/app-check, App Check for Authentication) and FIRESTORE_PORT below.
 *   2. No callable reaches Cloud Functions: there is no Firebase leftovers list and no src/lib/firebaseLeftovers.js.
 *   3. src/lib/firebase.js sets up Authentication only (the app itself: src/lib/firebaseApp.js).
 *   4. Firestore (firebase/firestore, or `db` from @/lib/firebase) only in FIRESTORE_PORT: the files the Firestore port
 *      (agent z4) has not moved to the VPS API yet, through src/lib/firestoreLegacy.js. Frozen and shrink-only: a new file
 *      fails, and a listed file that no longer uses Firestore fails until it is taken off.
 *   5. The tenancy / users / admin / sign-in / push files (OWNED, agent z1) never use Firestore, and the callables they
 *      call exist on the VPS.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as routesModel from "../src/lib/callableRoutesModel.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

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

/** Not Firebase-zero yet: files that still use Firestore (owner: the Firestore port). Frozen, shrink-only. */
const FIRESTORE_PORT = new Set([
  "src/lib/firestoreLegacy.js", "src/components/Dialer.jsx", "src/components/DialerTabs.jsx",
  "src/components/QuickNotesWidget.jsx", "src/components/automation/RunsViews.jsx",
  "src/components/automation/actionFields/ActionExtras.jsx", "src/components/automation/actionFields/shared.jsx",
  "src/components/automation/list/workflowData.js", "src/components/automation/useWorkflowLookups.js",
  "src/components/contacts/tabs/CompaniesView.jsx", "src/components/conversations/AiSuggestions.jsx",
  "src/components/conversations/ContactChannels.jsx", "src/components/conversations/ConversationBubble.jsx",
  "src/components/conversations/ConversationContextPanel.jsx",
  "src/components/conversations/ConversationsAnalyticsView.jsx", "src/components/conversations/ManualActionsView.jsx",
  "src/components/conversations/ScheduledMessages.jsx", "src/components/conversations/SnippetsView.jsx",
  "src/components/conversations/TriggerLinksView.jsx", "src/components/conversations/companyContacts.js",
  "src/components/conversations/useInboxMessages.js", "src/components/documents/manage/documentsData.js",
  "src/components/marketing/AffiliateManagerView.jsx", "src/components/marketing/BrandBoardsView.jsx",
  "src/components/marketing/CampaignEditorDialog.jsx", "src/components/marketing/CampaignsManagementView.jsx",
  "src/components/marketing/EmailStatisticsView.jsx", "src/components/marketing/EmailTemplatesView.jsx",
  "src/components/marketing/MarketingProspectingView.jsx", "src/components/marketing/media/mediaApi.js",
  "src/components/marketing/media/useMediaLibrary.js", "src/components/marketing/memberships/membershipsApi.js",
  "src/components/marketing/social/socialApi.js", "src/components/search/GlobalSearchModal.jsx",
  "src/components/search/NavSearchBar.jsx", "src/components/settings/ImportDataSection.jsx",
  "src/components/settings/subaccount/ChatWidgetSettings.jsx", "src/components/settings/subaccount/UrlRedirects.jsx",
  "src/components/sites/FormBuilder.jsx", "src/components/sites/FormSubmissions.jsx",
  "src/components/sites/SiteEditor.jsx", "src/lib/accountDocs.js", "src/lib/accountStore.js",
  "src/lib/conversationReadStore.js", "src/lib/messageInfo.js", "src/lib/recordingService.js",
  "src/lib/scopedContacts.js", "src/lib/tenantScope.js", "src/lib/useConversationState.js", "src/lib/vpsRecords.js",
  "src/lib/workflowsStore.js", "src/pages/Dashboard.jsx", "src/pages/account/AccountAIAgents.jsx",
  "src/pages/account/AccountReputation.jsx", "src/pages/account/AccountSettings.jsx",
  "src/pages/account/AccountSites.jsx", "src/pages/account/AccountWorkflowBuilder.jsx",
  "src/pages/account/Conversations.jsx", "src/pages/account/Launchpad.jsx", "src/utils/csvHelper.js",
  "src/utils/versionHistory.js",
]);

/** path -> the Firebase modules (besides app / auth) it may import. */
const ALLOWLIST = {
  "src/lib/appCheck.js": ["app-check"],
  ...Object.fromEntries([...FIRESTORE_PORT].map((f) => [f, ["firestore"]])),
};

const SDK_IMPORT = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["']firebase\/([a-z-]+)(?:\/[a-z-]+)?["']/g;
const FUNCTIONS_HOST = /cloudfunctions\.net/;
const AUTH_ONLY = new Set(["app", "auth"]);
const FIRESTORE_IMPORT = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["']firebase\/firestore["']/;
const DB_IMPORT = /import\s*\{[^}]*\bdb\b[^}]*\}\s*from\s*["'](?:@\/lib\/firebase|(?:\.\.?\/)+(?:lib\/)?firebase(?:\.js)?)["']/;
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
const sources = () => [...files(join(ROOT, "src")), ...files(join(ROOT, "public", "widget"))].map((f) => ({ rel: rel(f), text: readFileSync(f, "utf8") }));
const firebaseModules = (text) => [...text.matchAll(SDK_IMPORT)].map((m) => m[1]);
const usesFirestore = (text) => { const s = stripComments(text); return FIRESTORE_IMPORT.test(s) || DB_IMPORT.test(s); };

test("Firebase is Authentication only: no other Firebase SDK, no Cloud Functions address, no Firebase CDN", () => {
  const bad = [];
  for (const { rel: r, text } of sources()) {
    const allowed = new Set(ALLOWLIST[r] || []);
    for (const m of firebaseModules(text)) if (!AUTH_ONLY.has(m) && !allowed.has(m)) bad.push(`${r}: imports firebase/${m}`);
    if (FUNCTIONS_HOST.test(text)) bad.push(`${r}: names a cloudfunctions.net address`);
    if (/gstatic\.com\/firebasejs/.test(text)) bad.push(`${r}: loads the Firebase SDK from the CDN`);
  }
  assert.deepEqual(bad, [], `Firebase is for sign-in only; serve these from the VPS API:\n${bad.join("\n")}`);
});

test("no callable reaches Cloud Functions: no leftovers list, no firebaseLeftovers.js, no functions / storage / messaging SDK", () => {
  assert.equal(existsSync(join(ROOT, "src/lib/firebaseLeftovers.js")), false);
  assert.equal("FIREBASE_LEFTOVERS" in routesModel, false);
  const users = (mod) => sources().filter(({ text }) => firebaseModules(text).includes(mod)).map((s) => s.rel);
  for (const mod of ["functions", "storage", "messaging"]) assert.deepEqual(users(mod), [], `firebase/${mod}`);
  for (const { rel: r, text } of sources()) assert.doesNotMatch(text, /callFirebaseLeftover|httpsCallable\s*\(\s*getFunctions/, r);
  for (const name of ["authConfig", "authEmail", "passwordReset", "requestPasswordReset", "bootstrapFirstAdmin", "sendOtp", "verifyOtp", "linkPhoneNumber",
    "revokeMySessions", "pushDevice", "platformHealth", "agencyAffiliate", "mediaZip"]) {
    assert.equal(routesModel.vpsCallableRoute(name, {}).path, `/v1/callables/${name}`, name);
  }
});

test("src/lib/firebase.js sets up Authentication only", () => {
  const fb = readFileSync(join(ROOT, "src/lib/firebase.js"), "utf8");
  assert.deepEqual(firebaseModules(fb), ["auth"]);
  assert.equal(/storageBucket|getStorage|getFunctions|getFirestore|getMessaging|initializeFirestore/.test(fb), false);
  assert.deepEqual(firebaseModules(readFileSync(join(ROOT, "src/lib/firebaseApp.js"), "utf8")), ["app"]);
});

test("no NEW file uses Firestore; FIRESTORE_PORT lists only files that still do (shrink-only)", () => {
  const bad = [];
  const stale = [];
  for (const f of files(join(ROOT, "src"))) {
    const r = rel(f);
    if (r === "src/lib/firebase.js") continue; // re-exports db from firestoreLegacy.js for the port files only
    const uses = usesFirestore(readFileSync(f, "utf8"));
    if (uses && !FIRESTORE_PORT.has(r)) bad.push(r);
    if (!uses && FIRESTORE_PORT.has(r)) stale.push(r);
  }
  for (const r of FIRESTORE_PORT) if (!existsSync(join(ROOT, r))) stale.push(`${r} (gone)`);
  assert.deepEqual(bad, [], `Firestore is used here; move it to the VPS API:\n${bad.join("\n")}`);
  assert.deepEqual(stale, [], `these no longer use Firestore: remove them from FIRESTORE_PORT\n${stale.join("\n")}`);
});

test("tenancy / users / admin files never use Firestore", () => {
  const bad = [];
  for (const f of OWNED) {
    assert.ok(existsSync(join(ROOT, f)), `${f} is listed but does not exist`);
    if (usesFirestore(readFileSync(join(ROOT, f), "utf8"))) bad.push(f);
  }
  assert.deepEqual(bad, [], bad.join("\n"));
});

test("the tenancy callables of the browser all exist on the VPS", () => {
  const server = ["server/src/admin/register.js", "server/src/push/index.js"].map((f) => readFileSync(join(ROOT, f), "utf8")).join("\n");
  const names = new Set();
  for (const f of OWNED) for (const m of readFileSync(join(ROOT, f), "utf8").matchAll(/(?:vpsCallable|callVps)\(\s*["'](\w+)["']/g)) names.add(m[1]);
  const missing = [...names].filter((n) => !server.includes(n) && !["support", "ideas"].includes(n));
  assert.deepEqual(missing, []);
});
