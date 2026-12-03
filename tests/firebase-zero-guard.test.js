/**
 * Firebase zero (tenancy, users, admin): nothing in src/ may use Firestore, Firebase Storage or Cloud Functions except
 *   - src/lib/firebase.js (the SDK set-up; Firebase AUTHENTICATION stays, DECISIONS.md #9) and src/lib/callable.js
 *     (the callable router other modules still use),
 *   - OTHERS: files other modules still own (contacts, conversations, pipelines, calendars, sites, marketing, ...),
 *     listed so nobody adds a new one; remove a file from the list when it is clean,
 *   - MIXED: tenancy files that still call one non-tenancy callable (named), and nothing else on Firebase.
 * OWNED (tenancy, users, admin, sign-in, push, onboarding, platform pages) must be completely clean.
 * "Uses Firebase" = imports firebase/firestore | firebase/storage | firebase/functions (static or dynamic), imports
 * @/lib/callable, calls httpsCallable(...), or imports db / functions / getStorageInstance from @/lib/firebase.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INFRA = new Set(["src/lib/callable.js", "src/lib/firebase.js"]);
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
const MIXED = {"src/components/settings/SubAccountStaffManager.jsx": ["getTwilioNumbers"], "src/lib/agencyApi.js": ["*"], "src/lib/dataRightsApi.js": ["setRecordingLegalHold"]};
const OTHERS = new Set([
  "src/lib/conversationReadStore.js",
  "src/components/Dialer.jsx",
  "src/components/DialerTabs.jsx",
  "src/components/QuickNotesWidget.jsx",
  "src/components/automation/RunsViews.jsx",
  "src/components/automation/actionFields/ActionExtras.jsx",
  "src/components/automation/actionFields/shared.jsx",
  "src/components/automation/list/workflowData.js",
  "src/components/automation/panels.jsx",
  "src/components/automation/useWorkflowLookups.js",
  "src/components/calendar/bookingApi.js",
  "src/components/contacts/BulkEmailModal.jsx",
  "src/components/contacts/BulkTagModal.jsx",
  "src/components/contacts/tabs/BulkActionsView.jsx",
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
  "src/components/marketing/CampaignStatsDialog.jsx",
  "src/components/marketing/CampaignsManagementView.jsx",
  "src/components/marketing/EmailStatisticsView.jsx",
  "src/components/marketing/EmailTemplatesView.jsx",
  "src/components/marketing/MarketingProspectingView.jsx",
  "src/components/marketing/ai/AiSuggestionCard.jsx",
  "src/components/marketing/media/mediaApi.js",
  "src/components/marketing/media/useMediaLibrary.js",
  "src/components/marketing/memberships/membershipsApi.js",
  "src/components/marketing/reporting/reportApi.js",
  "src/components/marketing/social/socialApi.js",
  "src/components/pipeline/CustomizeCardDrawer.jsx",
  "src/components/pipeline/ForecastTab.jsx",
  "src/components/pipeline/ImportOpportunitiesModal.jsx",
  "src/components/pipeline/PipelineBoard.jsx",
  "src/components/pipeline/PipelineManagerModal.jsx",
  "src/components/pipeline/board/SavedViews.jsx",
  "src/components/pipeline/board/useBoardData.js",
  "src/components/pipeline/board/useCardSignals.js",
  "src/components/pipeline/card/useCardConfig.js",
  "src/components/pipeline/manage/importRunner.js",
  "src/components/pipeline/manage/pipelineAdmin.js",
  "src/components/pipeline/modal/ContactOpportunities.jsx",
  "src/components/pipeline/modal/records.js",
  "src/components/search/GlobalSearchModal.jsx",
  "src/components/search/NavSearchBar.jsx",
  "src/components/settings/CalendarSettingsTab.jsx",
  "src/components/settings/ImportDataSection.jsx",
  "src/components/settings/SubAccountPhoneSystem.jsx",
  "src/components/settings/calendar/CalendarEditorDialog.jsx",
  "src/components/settings/integrations/MetaConnect.jsx",
  "src/components/settings/integrations/leadAdsApi.js",
  "src/components/settings/subaccount/ChatWidgetSettings.jsx",
  "src/components/settings/subaccount/PipelinesSettings.jsx",
  "src/components/settings/subaccount/UrlRedirects.jsx",
  "src/components/settings/subaccount/api.js",
  "src/components/sites/FormBuilder.jsx",
  "src/components/sites/FormSubmissions.jsx",
  "src/components/sites/SiteEditor.jsx",
  "src/hooks/useAccountTags.js",
  "src/hooks/useConversationSender.js",
  "src/lib/accountDocs.js",
  "src/lib/accountStats.js",
  "src/lib/accountStore.js",
  "src/lib/billingApi.js",
  "src/lib/bulkActions.js",
  "src/lib/bulkMessagingApi.js",
  "src/lib/calendarSyncApi.js",
  "src/lib/calendarsStore.js",
  "src/lib/contactsData.js",
  "src/lib/contactsServer.js",
  "src/lib/contactsWrite.js",
  "src/lib/conversationMessaging.js",
  "src/lib/conversationsApi.js",
  "src/lib/crmApi.js",
  "src/lib/emailService.js",
  "src/lib/firestoreCrud.js",
  "src/lib/mailboxService.js",
  "src/lib/messageInfo.js",
  "src/lib/pipelineOps.js",
  "src/lib/portalFirebase.js",
  "src/lib/recordingService.js",
  "src/lib/recycleBinApi.js",
  "src/lib/scopedContacts.js",
  "src/lib/serverImport.js",
  "src/lib/smsProviderApi.js",
  "src/lib/storageUpload.js",
  "src/lib/tenantScope.js",
  "src/lib/twilioCredentialsService.js",
  "src/lib/useConversationState.js",
  "src/lib/vpsRecords.js",
  "src/lib/whatsappApi.js",
  "src/lib/workflowEnrollApi.js",
  "src/lib/workflowsApi.js",
  "src/lib/workflowsStore.js",
  "src/pages/Dashboard.jsx",
  "src/pages/account/AccountAIAgents.jsx",
  "src/pages/account/AccountCalendars.jsx",
  "src/pages/account/AccountContacts.jsx",
  "src/pages/account/AccountDashboard.jsx",
  "src/pages/account/AccountReputation.jsx",
  "src/pages/account/AccountSettings.jsx",
  "src/pages/account/AccountSites.jsx",
  "src/pages/account/AccountWorkflowBuilder.jsx",
  "src/pages/account/ContactDetail.jsx",
  "src/pages/account/Conversations.jsx",
  "src/pages/account/Launchpad.jsx",
  "src/utils/csvHelper.js",
  "src/utils/versionHistory.js"
]);

const RULES = [
  [/from\s+["']firebase\/(firestore|storage|functions)["']/, "imports firebase/$1"],
  [/import\(\s*["']firebase\/(firestore|storage|functions)["']\s*\)/, "loads firebase/$1"],
  [/from\s+["']@\/lib\/callable["']/, "imports @/lib/callable"],
  [/bhttpsCallable\s*\(/, "calls httpsCallable"],
  [/import\s*\{[^}]*\b(db|functions|functionsEast|getStorageInstance)\b[^}]*\}\s*from\s+["']@\/lib\/firebase["']/, "imports $1 from @/lib/firebase"],
];
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
function findings(file) {
  const src = stripComments(fs.readFileSync(path.join(ROOT, file), "utf8"));
  const out = [];
  for (const [re, label] of RULES) {
    const m = re.exec(src);
    if (m) out.push(label.replace("$1", m[1] || ""));
  }
  return out;
}
function walk(dir, acc = []) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) walk(rel, acc);
    else if (/\.(jsx?|mjs|tsx?)$/.test(e.name)) acc.push(rel);
  }
  return acc;
}

test("tenancy / users / admin files never use Firestore, Storage or Cloud Functions", () => {
  const bad = [];
  for (const f of OWNED) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} is listed but does not exist`);
    const x = findings(f);
    if (x.length) bad.push(`${f}: ${x.join(", ")}`);
  }
  assert.deepEqual(bad, [], bad.join("\n"));
});

test("mixed files call only their named non-tenancy callables on Firebase", () => {
  for (const [f, names] of Object.entries(MIXED)) {
    const src = stripComments(fs.readFileSync(path.join(ROOT, f), "utf8"));
    assert.ok(!/firebase\/(firestore|storage)/.test(src), `${f} uses Firestore / Storage`);
    if (names.includes("*")) continue;
    for (const m of src.matchAll(/httpsCallable\(\s*functions\s*,\s*["'](\w+)["']/g)) assert.ok(names.includes(m[1]), `${f} calls ${m[1]} on Firebase`);
  }
});

test("no NEW file under src/ uses Firestore, Storage or Cloud Functions", () => {
  const bad = [];
  for (const f of walk("src")) {
    if (INFRA.has(f) || OTHERS.has(f) || MIXED[f]) continue;
    const x = findings(f);
    if (x.length) bad.push(`${f}: ${x.join(", ")}`);
  }
  assert.deepEqual(bad, [], `Firebase (other than Authentication) is used here; move it to the VPS API:\n${bad.join("\n")}`);
});

test("the tenancy callables of the browser all exist on the VPS", () => {
  const server = fs.readFileSync(path.join(ROOT, "server/src/admin/register.js"), "utf8");
  const names = new Set();
  for (const f of OWNED) for (const m of fs.readFileSync(path.join(ROOT, f), "utf8").matchAll(/(?:vpsCallable|callVps)\(\s*["'](\w+)["']/g)) names.add(m[1]);
  const missing = [...names].filter((n) => !server.includes(n) && !["support", "ideas"].includes(n));
  assert.deepEqual(missing, []);
});
