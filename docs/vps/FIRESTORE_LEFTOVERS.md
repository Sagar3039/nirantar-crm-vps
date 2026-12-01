# Firestore access from the web app, for sub-accounts on the VPS

Branch `live-fixes`, 2026-11-30. Scope: every Firestore read / write / listener / callable in `src/` that can run on an
account page (`/account/:id/...`) for a sub-account that `backend_config.pg_accounts` puts on the VPS (live now:
Testing `nRfdfjqM3WvMGV0DmONY`, `NVNIEORJZjFyezIDAwtF`, F2 Franchising `cbgLomtwgGL9bdrQLtyu`, FranNest
`QbJGv6Nt5zXrHbSt4phT`, Your Road To Franchise `jV8RzAL7B9AZfEBAoIOx`).

Status words: **fixed** (reads and writes the VPS API for VPS sub-accounts; Firestore code unchanged for the others),
**already** (was routed before this branch), **Firebase** (intentionally stays on Firebase, reason given), **open**
(still reads or writes Firestore for a VPS sub-account; reason and next step given).

## How the switch works now

* One answer per sub-account: `accountOnVps(accountId)` (`src/lib/vpsRecords.js`, from `backendFlagsModel.accountBackend`).
* `src/lib/firestoreCrud.js` (`_getDocs`, `_getDoc`, `_addDoc`, `_updateDoc`, `_deleteDoc`) and `src/lib/tenantScope.js`
  (`listScoped` on an account page) route by collection: the sub-account is the document's / filter's
  `sub_account_id`, else the page's. Collections the VPS serves (`src/lib/vpsRecordsModel.js`):
  * **account records** (`server/migrations/998_account_records.sql`, `server/src/records/routes.js`, full CRUD + batch +
    SSE): SmartList, SmsTemplate, Snippet, SnippetFolder, Folder (workflow folders), Task, CountdownTimer, AdCampaign,
    Affiliate, VersionSnapshot, ContactFile, BulkAction (browser-run trackers), Payment (legacy, read-only);
  * **module lists** (reads): Automation, AutomationRun, AutomationVersion, EmailTemplate, Campaign, Pipeline,
    OpportunityView, TriggerLink, CustomField, CustomValue, Form, Course, Lesson, CourseModule, Offer, Tag, ChatWidget,
    DocumentTemplate, Review, Appointment, ScheduledMessage, Company;
  * **browser activities** (`server/src/records/activities.js`): Activity of type task / note / appointment / document /
    opportunity (create, list, patch, delete; messages / calls stay server-only).
* Pages that query Firestore directly use `scopedList` / `scopedGet` (`src/lib/accountDocs.js`), `storeAdd` /
  `storeUpdate` / `storeDelete` / `storeWatch` (`src/lib/accountStore.js`), `vpsWatch` (live lists over the SSE stream),
  `src/lib/workflowsStore.js` (workflows), or the module clients (contactsApi, conversationsApi, opportunitiesApi,
  appointmentsStore, sitesApi, marketingApi, billingApi, appsApi).
* `tests/firestore-account-switch.test.js` fails when a file imports a Firestore write helper without the switch and
  is not on its reviewed list (the "Firebase" rows below), and when an account page defines its own CRUD helpers.

## Workflows (Automation): the first fix

| Screen | Firestore before | Now (VPS sub-account) |
| --- | --- | --- |
| Workflows list (`AccountAutomation.jsx`) | Automation + Folder getDocs, addDoc / updateDoc / deleteDoc | `GET /workflows` (+ `?deleted=1`), records `Folder`; create `POST /workflows`; publish / unpublish / delete / restore / move through `updateWorkflowDoc` -> `/publish`, `/unpublish`, `DELETE`, `/restore`, `PATCH`; Delete Forever `POST /workflows/:id/purge`; folders create / rename / move / delete on records; folder delete moves or deletes its workflows first |
| Import / copy to sub-accounts (`workflowData.js`, `TransferDialogs.jsx`) | writeBatch of Automation; lookups by getDocs | `POST /workflows/batch` (all or none, ids kept so imported workflows point at each other); lookups via `scopedList` |
| Recent runs / failed counts (`useRecentRuns`) | AutomationRun query | `GET /workflow-runs?since=` |
| Builder load / autosave (`AccountWorkflowBuilder.jsx`) | getDoc + runTransaction with conflict check | `GET /workflows/:id`; `PATCH` with `expected_updated_at` (409 -> the same conflict banner), draft vs live payload as before |
| Publish / unpublish / publish changes | runTransaction status + version doc | `POST /publish` / `/unpublish` with the content (the server records the version, stops waiting contacts) |
| Webhook URL rotate / owner transfer (stamp refresh) | getDoc | `GET /workflows/:id` |
| Version history (`BuilderExtras.jsx`) | AutomationVersion getDocs / addDoc / deleteDoc | `GET/POST /workflows/:id/versions`, `DELETE .../versions/:vid` |
| Enrollment history, execution logs (`RunsViews.jsx`) | AutomationRun pages, getCountFromServer | `GET /workflow-runs` (cursor, `since` / `until`), `GET /workflow-runs/stats` |
| Step badges (`useStepCounts`) | AutomationRun recent + waiting | `GET /workflow-runs` (recent + `status=waiting`) |
| Test run, retry, stop, enroll, owner, webhook URL | callables | already (`workflowCallable`, `workflowEnrollApi`) |
| Builder lookups (`useWorkflowLookups`, `useScopedLookups`, `actionFields/shared.jsx`, `ActionExtras.jsx`) | getDocs per collection | `scopedList` (templates, snippets, pipelines, tags, custom fields, workflows, trigger links, forms, campaigns, calendars, smart lists, courses / lessons / modules, offers, custom values, document templates); a form's questions `scopedGet` |
| BulkWorkflowModal, BulkActionBar, contact page workflow list | Automation getDocs | `listLiveWorkflows` / `_getDocs` |

## Every remaining access path

### Contacts, tasks, smart lists, imports, bulk, tags, version history

| File | Collection / callable | Op | Status |
| --- | --- | --- | --- |
| pages/account/ContactDetail.jsx | Contact get / live | read | already |
| | CustomField, Task, Snippet, AutomationRun, Automation, Company | read | fixed |
| | Appointment | read / write | already (appointmentsStore) |
| | Document (contact files) | list / add / delete | fixed (records `ContactFile`; files upload to the VPS files route) |
| | Firebase Storage upload / delete | write | fixed (VPS upload; Storage never touched on the VPS) |
| | Payment (legacy) | read | fixed (records `Payment`) |
| | Activity note / task / document | add / update / delete | fixed (`/activities`) |
| | AutomationRun cancel | update | fixed (`stopWorkflowEnrollment`) |
| | timeline | read / live | fixed (`/contacts/:id/activities` + `/activities`, SSE) |
| | crmListContactPayments | callable | fixed (`GET /contacts/:id/payments`) |
| | SubAccount `_getDoc` | read | Firebase (tenancy) |
| | crmListAssignees | callable | Firebase (Users = tenancy) |
| pages/account/AccountContacts.jsx | SmartList | CRUD + live | fixed |
| | Automation, Pipeline, CustomField, latest activities | read | fixed |
| | SubAccount | read | Firebase (tenancy) |
| contacts/tabs/SmartListsView.jsx | SmartList | CRUD | fixed |
| contacts/tasks/GHLTasksView.jsx | Task, Activity tasks, Company | CRUD on account pages | fixed |
| | agency-wide task list (`listScoped` across sub-accounts) | read | open: agency cross-account page, not account-scoped |
| contacts/ContactsTab.jsx, CompaniesTab.jsx | SmartList, Contact, Company across sub-accounts | read / write | open: the agency `/contacts` page (cross-account); account pages use AccountContacts |
| settings/TasksNotesPanel.jsx | Activity add, tasks / notes lists | read / write | fixed |
| contacts/tabs/BulkActionsView.jsx | BulkAction delete, recipients | read / write | fixed (SMS / WhatsApp bulk recipients `/messaging/bulk/:id/recipients`) |
| | CampaignRecipient of an email bulk send | read | fixed (`GET /accounts/:a/email/bulk/:id/recipients`: rows with sent / opened / clicked / bounced, status filter, counts) |
| lib/bulkActions.js | BulkAction add / update / live, BulkActionBatch, bulkJobs | read / write | fixed |
| | `useMyRunningBulkActions` (by uid, every sub-account) | read | open: header indicator across sub-accounts |
| | SubAccount time zone | read | Firebase (tenancy) |
| contacts/ImportWizard.jsx, settings/ImportDataSection.jsx | Automation, Tag, CustomField, import history | read | fixed (history = `pgListJobs`) |
| utils/csvHelper.js (`src/utils/csvHelper.js`) | Contact writeBatch / setDoc / updateDoc (`batchImportContacts` default writer) | write | Firebase: no page calls it (imports run as VPS jobs); tests inject writers |
| contacts/BulkSmsModal.jsx | getTwilioNumbers; Snippet, SmsTemplate, TriggerLink, CustomValue | read | fixed |
| whatsapp/BulkWhatsAppModal.jsx, bulk/MergeFieldPicker.jsx | CustomValue, CustomField | read | fixed |
| contacts/BulkTagModal.jsx | SubAccount | read | Firebase (tenancy) |
| hooks/useAccountTags.js | Tag list | read | fixed (`GET /tags`); SubAccount `tags_meta` = tenancy |
| settings/TagsManager.jsx | VPS tag list | write | fixed (`/tag-list` mirrored) |
| | SubAccount `tags_meta`, categories | read / write | Firebase (tenancy) |
| lib/scopedContacts.js | single-account loads / search | read | fixed |
| | cross-account loads | read | open (agency pages) |
| lib/accountStats.js | timeline, loadOfType, account activities, countTagged, pending tasks | read | fixed |
| | countContactsWhere / countActivities / contactStatusCounts / newContactTotals | read | open: Firestore `where` counts used by agency pages; account dashboard uses `GET /dashboard` |
| lib/contactsData.js | contacts / activity readers | read | fixed (`/contacts/by-keys`, `/activity-feed`) |
| utils/versionHistory.js, settings/VersionHistory.jsx | VersionSnapshot add / list / delete | read / write | fixed (records) |
| | SubAccount, Users | read / write | Firebase (tenancy) |
| QuickNotesWidget.jsx (`src/components/QuickNotesWidget.jsx`), Dialer quick note | QuickNote | CRUD | Firebase: a person's own notes (owner_uid), not sub-account data |
| settings/CustomFieldsManager.jsx, lib/customSchema.js | CustomField / Folder / CustomValue, `customSchema` callable | CRUD | fixed (`/custom-schema`, `/custom-values`, callable on the VPS per sub-account) |

### Conversations, messaging, snippets, trigger links, chat widget, dialer, marketing, email, search

| File | Collection / callable | Op | Status |
| --- | --- | --- | --- |
| conversations/SnippetsView.jsx | Snippet, SnippetFolder | live / add / update / delete / bulk | fixed (records) |
| | SmsTemplate -> Snippet migration | read / write | fixed (records) |
| | SubAccount | read | Firebase (tenancy) |
| conversations/TriggerLinksView.jsx | TriggerLink, TriggerLinkClick | read / write | already (`/trigger-links`) |
| conversations/ManualActionsView.jsx | Activity tasks | read / write | fixed |
| conversations/ChatThread.jsx, pages/account/Conversations.jsx | Snippet | live / add | fixed |
| conversations/ConversationBubble.jsx | CallRecording, Activity | read | fixed (`GET /messages/:id`) |
| conversations/ConversationContextPanel.jsx | notes | read / write | already |
| | legacy Opportunity | read | fixed (skipped: imported as deals) |
| conversations/ConversationsAnalyticsView.jsx | Activity counts | read | fixed (`GET /conversations/stats`) |
| conversations/companyContacts.js | Contact equality | read | fixed |
| useInboxMessages, ScheduledMessages, AiSuggestions, ContactChannels, useConversationState | messages, ScheduledMessage, AISuggestion, ChatSession, ConversationState | read / write | already |
| | Users `conversation_prefs` | read / write | Firebase (own profile, tenancy) |
| hooks/useConversationSender.js | Contact live | read | fixed (`watchContact`) |
| lib/messageInfo.js | CampaignRecipient, BulkAction, Campaign | read | fixed (`GET /message-extras`) |
| lib/emailService.js, lib/conversationMessaging.js | `sendEmail`, `sendTestEmail` | callable | fixed (`POST /messages/email`, `/email/test`; a Gmail / Outlook mailbox request goes through SES, marked `mailbox_skipped`) |
| | getEmailStatus, saveEmailSettings, createEmailIdentity, getEmailIdentityStatus | callable | already |
| | validateSendGridKey, validateSesCredentials | callable | fixed (`/v1/callables/*`; `saveEmailSettings` own_ses / own_sendgrid seals the keys with CREDENTIALS_KEY, never returned; sends go through the workspace's own account: `server/src/email/ownProviders.js`) |
| | platformEmail | callable | Firebase (platform-wide) |
| Dialer.jsx, DialerTabs.jsx | contact by phone, recent / missed calls, call log | read / write | fixed / already |
| | SubAccount list | read | Firebase (tenancy) |
| settings/subaccount/ChatWidgetSettings.jsx | ChatWidget | CRUD | fixed (list) / already (writes) |
| settings/subaccount/api.js | recomputeContactScores | callable | fixed (`POST /accounts/:a/contacts/scores/recompute`: background job, 1,000 contacts per chunk; the Contact score trigger is a worker outbox handler: `server/src/scoring`) |
| | getStorageUsage | callable | open: read-only, Firebase Storage numbers |
| | SubAccount, getPlatformStatus | read / write | Firebase (tenancy) |
| marketing/EmailStatisticsView.jsx | Campaign | read | fixed (`pgListCampaigns`) |
| marketing/AffiliateManagerView.jsx, AdManagerView.jsx, CountdownTimersView.jsx | Affiliate, AdCampaign, CountdownTimer | CRUD | fixed (records); referral counts `GET /contacts/referrals` |
| | public countdown timer embed | read | open: the embed Cloud Function reads Firestore, so timers created on the VPS do not render in the embed yet |
| marketing/CampaignsManagementView.jsx, CampaignEditorDialog.jsx, EmailTemplatesView.jsx | Campaign, EmailTemplate, TriggerLink, Automation | read / write | already / fixed |
| marketing/MarketingProspectingView.jsx | Contact by source | read | fixed |
| marketing/BrandBoardsView.jsx | BrandSettings | read / write | fixed |
| settings/integrations/LeadAdsFormDialog.jsx | CustomField, Pipeline | read | fixed |
| | `leadAds` settings callable | callable | fixed (`/v1/callables/leadAds` with the meta module flag: forms, saveForm into `lead_ads_forms` which ingestion reads, import, retry, status; `server/src/leadAds/api.js`) |
| search/NavSearchBar.jsx, GlobalSearchModal.jsx | Contact, Pipeline, legacy Opportunity, Appointment | read | fixed / already |
| | SubAccount, Users, listSubAccountStaff | read | Firebase (tenancy) |
| settings/SubAccountPhoneSystem.jsx | SubAccount call settings | read / write | already (VPS uses CallHandlingSection) |
| conversation attachments | Firebase Storage upload | write | open: attachments upload to Firebase Storage (not Firestore; storage area) |

### Opportunities, calendars, sites, settings, dashboards, notifications, apps

| File | Collection / callable | Op | Status |
| --- | --- | --- | --- |
| pipeline/modal/NotesTab.jsx, TasksTab.jsx | Activity note / task, Task | CRUD | fixed |
| pipeline/modal/AppointmentsTab.jsx | Appointment | read / write | already |
| pipeline/modal/records.js | legacy Opportunity; Contact first page / find; CustomField | read | fixed |
| pipeline/modal/ContactOpportunities.jsx | Deal delete | write | fixed |
| pipeline/modal/ActivityTab.jsx | deal activity | read | already |
| pipeline/OpportunityModal.jsx | Contact quick view | read | fixed |
| pipeline/ForecastTab.jsx | Pipeline, stage history | read | fixed (`POST /deals/stage-history`) |
| pipeline/CustomizeCardDrawer.jsx | Tag create | write | fixed (`/tag-list`) |
| pipeline/card/useCardConfig.js (`src/components/pipeline/card/useCardConfig.js`) | Users card layout | read / write | Firebase (the person's own settings, tenancy) |
| pipeline/board/SavedViews.jsx | OpportunityView | CRUD | fixed (re-read every 60 s, no live listener) |
| pipeline/board/useBoardData.js, BulkActionBar.jsx, ImportOpportunitiesModal.jsx | CustomField, Automation | read | fixed; Pipeline / Deal already |
| pipeline/manage/pipelineAdmin.js, settings/subaccount/PipelinesSettings.jsx | Pipeline | CRUD, default | fixed |
| PipelineBoard.jsx, lib/pipelineOps.js, useCardSignals.js | Deal, Pipeline, Activity | read / write | already |
| settings/subaccount/UrlRedirects.jsx | UrlRedirect | CRUD | fixed (`/url-redirects`) |
| settings/calendar/CalendarEditorDialog.jsx | CustomField | read | fixed |
| AccountCalendars, calendarsStore, CalendarSettingsTab | calendars, groups, prefs, appointments | CRUD | already |
| lib/googleCalendarService.js (`src/lib/googleCalendarService.js`) | SubAccount Google tokens | write | Firebase (tenancy record; the VPS syncs through `calendar_connections`) |
| sites/SiteEditor, FormBuilder, FormSubmissions, AccountSites | Site, SitePage, SiteDomain, Form, FormSubmission | CRUD | already |
| pages/account/Launchpad.jsx | getTwilioNumbers; counts; task create | read / write | fixed (`GET /dashboard`, `/conversations`, `/activities`) |
| pages/account/AccountDashboard.jsx | dashboard reads | read | already; dead write helpers removed |
| pages/account/AccountPayments.jsx | legacy Payment | read | fixed (records `Payment`, read-only) |
| AccountReputation, AccountAIAgents, documentsData, mediaApi, membershipsApi, socialApi | apps / media / memberships / social | CRUD | already; documentsData contact names fixed |
| notifications bell / page (`NotificationBell.jsx`, `useNotifications.js`, `notificationsApi.js`) | Notification | read / write | fixed: VPS bell (`/v1/notifications`, workflows of VPS sub-accounts) merged with Firestore; read / delete / mark all go to both |
| notifications/NotificationPreferences.jsx (`src/components/notifications/NotificationPreferences.jsx`) | Users notification prefs | write | Firebase (own profile, tenancy) |
| theme/ThemeToggle.jsx (`src/components/theme/ThemeToggle.jsx`) | Users theme | write | Firebase (own profile) |
| settings/subaccount/shell.jsx (`src/components/settings/subaccount/shell.jsx`) | Users dismissed announcements, Agency | read / write | Firebase (own profile / agency) |
| settings/BasicDetailsTab.jsx (`src/components/settings/BasicDetailsTab.jsx`), FeaturesLimitsTab, AccountSettings, AccountMobileApp, SubAccountLayout | SubAccount, Agency | read / write | Firebase (tenancy). Note: business profile / time zone edits reach the VPS `sub_accounts` copy only through the tenancy export + reload (ROADMAP_STATUS phase 10) |
| snapshots/DeploySnapshotDialog.jsx | SubAccount by agency | read | Firebase (tenancy) |
| onboarding/OnboardingWizard.jsx (`src/components/onboarding/OnboardingWizard.jsx`) | Agency, Users, SubAccount, pipeline preset of the new sub-account | write | Firebase: first-run agency onboarding (tenancy); a brand-new sub-account starts on Firebase until it is cut over |
| pages/Settings.jsx | Agency API keys | read / write | fixed (`/v1/agencies/:id/api-keys`); agency / profile settings stay Firebase (tenancy) |
| pages/Dashboard.jsx (agency) | Contact / Deal / Activity / Pipeline across sub-accounts | read | open: agency-wide counts read Firestore, so VPS sub-accounts show stale numbers there |
| Layout.jsx, pages/Settings.jsx (`src/pages/Settings.jsx`), pages/SubAccounts.jsx (`src/pages/SubAccounts.jsx`), pages/platform/PlatformSubAccounts.jsx (`src/pages/platform/PlatformSubAccounts.jsx`), settings/AgencyCompanySettings.jsx (`src/components/settings/AgencyCompanySettings.jsx`), settings/AgencyPhoneIntegration.jsx (`src/components/settings/AgencyPhoneIntegration.jsx`), settings/agency/MobileAppSettings.jsx (`src/components/settings/agency/MobileAppSettings.jsx`) | Agency, SubAccount, Users, platform settings | read / write | Firebase (agency / platform pages, tenancy) |

### Platform-wide pages that follow the VPS once any sub-account runs there

`platformOnVps(env)` (`src/lib/backendFlagsModel.js`): the build has a VPS API and backend_config lists sub-accounts.

| Screen | Firebase before | Now |
| --- | --- | --- |
| Agency Settings > API Keys (`src/pages/Settings.jsx`) | `billing` callable api_keys_list / create / revoke (not on the VPS) | `GET/POST /v1/agencies/:id/api-keys`, `POST .../:keyId/revoke` (`src/lib/agencyApi.js`); the Base URL shown is `https://<app host>/api/v1` (`publicApiBaseUrl`, docs examples follow) |
| Trigger link URLs (`triggerLinkUrl`, TriggerLinksView) | `https://us-central1-...cloudfunctions.net/trackLink/<key>` | VPS sub-accounts: `https://<app host>/api/v1/hooks/links/<key>[?c=<contact>]` (absolute even with `VITE_CRM_API_URL=/api`) |
| Customer Support (`support` callable) | Firebase callable | `POST /v1/callables/support` (`server/src/support/index.js`, vendored service, tables `app_support_*`, migration 999) |
| Suggestions board (`ideas` callable) | Firebase callable | `POST /v1/callables/ideas` (vendored ideas / ideasTeam, tables `app_idea*`) |
| Notification bell | Firestore only | Firestore + `/v1/notifications` merged (see above) |

Open there: support e-mails to the platform team / agency are not sent on the VPS (bell entries are); the account-deletion
clean-up of support / ideas data (`support/erasure.js`, `ideasErasure.js`) is not ported; screenshots from before the
cutover show only if the storage mirror copied `support/` and `suggestions/`.

## Still open, in order of impact

1. **Agency-wide pages** (agency Dashboard counts, agency Contacts / Tasks lists, running-bulk-action indicator):
   they query Firestore across sub-accounts, so VPS sub-accounts show stale data there. Next: per-sub-account VPS
   reads merged in the agency views (same pattern as the bell).
2. **SubAccount settings edits** (business profile, time zone, features) stay on Firebase (tenancy switch off). The
   VPS copy is refreshed only by the tenancy export + reload; until tenancy writes are switched on, run
   `migration/importer/to-vps-production.sh <export> --only tenancy` after such edits.
3. **Countdown timer embed**, **conversation attachments to Firebase Storage**, **storage usage** numbers. (Lead-ads
   form mapping, contact scoring, own SendGrid / SES keys and the email bulk recipients list moved to the VPS; see
   "Lead ads, own email keys" below for the data to load.)

## Production data for the new tables (owner step)

### Lead ads, own email keys, contact scores

Migration `996_email_own_provider.sql` ships with the release. Then, per live sub-account:

```
node migration/firestore/export.mjs --sub-account <id> --collections MetaConnection,LeadAdsForm,LeadAdsLead,CustomField,EmailSettings,EmailDomain --full EmailSettings --out <dir>
migration/importer/to-vps-production.sh <dir> --sub-account <id> --only intake,conversations
```

* `intake` loads LeadAdsForm (the form -> field mapping, tags, pipeline / stage) into `lead_ads_forms` (a form an admin
  already saved on the VPS after the document's `updated_at` is kept) and LeadAdsLead into `lead_ads_leads` (lead log
  and dedupe keys; nothing is queued, a lead still "processing" on Firebase loads as `error` for "Retry failed leads").
* `conversations` loads EmailSettings: a workspace's (or agency's `agency_default:<agencyId>`) own SendGrid key / AWS
  keys are sealed with the VPS's CREDENTIALS_KEY; mode "own" documents keep sending through their own account.
  (`--full EmailSettings` reads the agency records too; they have no sub-account id of their own.)
* Contact scores: the Contact `score` / `lead_score` fields come in with the contacts (`extra`); after the move press
  Settings > Manage Scoring > Recompute once (a background job) so every score matches the current rules.

The importer step `records` loads SmartList, SmsTemplate, Snippet, SnippetFolder, workflow Folder, Task,
CountdownTimer, AdCampaign, Affiliate, VersionSnapshot, ContactFile (contact files from Document), finished
BulkAction records and legacy Payment into `account_records` (idempotent, no outbox events). For each live sub-account:

```
node migration/firestore/export.mjs --sub-account <id> --collections SmartList,SmsTemplate,Snippet,SnippetFolder,Folder,Task,CountdownTimer,AdCampaign,Affiliate,VersionSnapshot,Document,BulkAction,Payment --out <dir>
migration/importer/to-vps-production.sh <dir> --sub-account <id> --only records
```

Support requests and the suggestions board (platform-wide, all at once):

```
node migration/firestore/export.mjs --collections SubAccount,SupportRequest,SupportMessage,Idea,IdeaVote,IdeaTag,IdeaComment,IdeaNote --out <dir>
migration/importer/to-vps-production.sh <dir> --only support
```

(the server migrations `998_account_records.sql` and `999_support_ideas.sql` must be applied first: they ship with the
release).
