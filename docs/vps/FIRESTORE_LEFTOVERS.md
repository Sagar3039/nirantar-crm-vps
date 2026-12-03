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
| | SubAccount `_getDoc` | read | fixed (VPS copy via `firestoreCrud._getDoc` -> `readSubAccount`) |
| | crmListAssignees | callable | Firebase (Users = tenancy) |
| pages/account/AccountContacts.jsx | SmartList | CRUD + live | fixed |
| | Automation, Pipeline, CustomField, latest activities | read | fixed |
| | SubAccount | read | Firebase (tenancy) |
| contacts/tabs/SmartListsView.jsx | SmartList | CRUD | fixed |
| contacts/tasks/GHLTasksView.jsx | Task, Activity tasks, Company | CRUD on account pages | fixed |
| | agency-wide task list (`listScoped` across sub-accounts) | read / write | fixed: task activities `loadScopedTasks` (Firestore half + `/activities?type=task` per VPS sub-account, merged newest first), records `Task` through `listScoped`; edits / deletes go to the task's own sub-account (`_updateDoc` / `_deleteDoc` `{ accountId }`), a new task to the sub-account of its contact / opportunity / company |
| contacts/ContactsTab.jsx, CompaniesTab.jsx | SmartList, Contact, Company across sub-accounts | read / write | fixed: contacts = Firestore half + each VPS sub-account's contacts API (bounded: a large one gives its newest page, never all), merged newest first; search / status / tag / sub-account filters ask both (`searchScopedContacts`, `newestScopedContacts`, cursor pages per VPS sub-account); SmartList / Company through `listScoped` (records, `pgListCompanies`); smart list edits / deletes go to the list's sub-account; contact writes already per sub-account (contactsWrite) |
| settings/TasksNotesPanel.jsx | Activity add, tasks / notes lists | read / write | fixed |
| contacts/tabs/BulkActionsView.jsx | BulkAction delete, recipients | read / write | fixed (SMS / WhatsApp bulk recipients `/messaging/bulk/:id/recipients`) |
| | CampaignRecipient of an email bulk send | read | fixed (`GET /accounts/:a/email/bulk/:id/recipients`: rows with sent / opened / clicked / bounced, status filter, counts) |
| lib/bulkActions.js | BulkAction add / update / live, BulkActionBatch, bulkJobs | read / write | fixed |
| | `useMyRunningBulkActions` (by uid, every sub-account) | read | fixed: Firestore query (stale copies of VPS sub-accounts dropped) + `GET /v1/me/running-bulk-actions` (own running server jobs and browser-run `BulkAction` records in every VPS sub-account the person can open; polled every 15 s) |
| | SubAccount time zone | read | fixed (`readSubAccount`) |
| contacts/ImportWizard.jsx, settings/ImportDataSection.jsx | Automation, Tag, CustomField, import history | read | fixed (history = `pgListJobs`) |
| utils/csvHelper.js (`src/utils/csvHelper.js`) | Contact writeBatch / setDoc / updateDoc (`batchImportContacts` default writer) | write | Firebase: no page calls it (imports run as VPS jobs); tests inject writers |
| contacts/BulkSmsModal.jsx | getTwilioNumbers; Snippet, SmsTemplate, TriggerLink, CustomValue | read | fixed |
| whatsapp/BulkWhatsAppModal.jsx, bulk/MergeFieldPicker.jsx | CustomValue, CustomField | read | fixed |
| contacts/BulkTagModal.jsx | SubAccount | read | Firebase (tenancy) |
| hooks/useAccountTags.js | Tag list | read | fixed (`GET /tags`); SubAccount `tags_meta` = tenancy |
| settings/TagsManager.jsx | VPS tag list | write | fixed (`/tag-list` mirrored) |
| | SubAccount `tags_meta`, categories | read / write | fixed (`readSubAccount` / `writeSubAccount`: VPS first, Firestore mirror) |
| lib/scopedContacts.js | single-account loads / search | read | fixed |
| | cross-account loads | read | fixed: Firestore queries leave VPS sub-accounts out (`tenantScope.scopeAccounts` / `scopeConditions`), their half comes from the VPS per sub-account (`src/lib/agencyVps.js`), merged (`src/lib/agencyScopeModel.js`) |
| lib/accountStats.js | timeline, loadOfType, account activities, countTagged, pending tasks | read | fixed |
| | countContactsWhere / countActivities / contactStatusCounts / newContactTotals | read | fixed: account pages of VPS sub-accounts use `GET /dashboard`; the agency Dashboard counts only Firestore sub-accounts with them (`countScoped` leaves VPS ones out) and adds `GET /v1/agencies/:id/dashboard` |
| lib/contactsData.js | contacts / activity readers | read | fixed (`/contacts/by-keys`, `/activity-feed`) |
| utils/versionHistory.js, settings/VersionHistory.jsx | VersionSnapshot add / list / delete | read / write | fixed (records) |
| | SubAccount, Users | read / write | fixed: settings snapshots read the VPS copy; restore = `writeSubAccount` |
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
| | getStorageUsage | callable | fixed (`GET /v1/accounts/:a/storage-usage`, agency `GET /v1/agencies/:id/storage-usage`: every stored file of the sub-account from `stored_files`, by type and area; agency view merges VPS and Firebase per sub-account, src/lib/storageUsageModel.js) |
| | SubAccount (`loadSubAccount` / `saveSubAccountFields`) | read / write | fixed (`readSubAccount` / `writeSubAccount`) |
| | getPlatformStatus | read | Firebase (platform-wide) |
| marketing/EmailStatisticsView.jsx | Campaign | read | fixed (`pgListCampaigns`) |
| marketing/AffiliateManagerView.jsx, AdManagerView.jsx, CountdownTimersView.jsx | Affiliate, AdCampaign, CountdownTimer | CRUD | fixed (records); referral counts `GET /contacts/referrals` |
| | public countdown timer embed | read | fixed (`GET /v1/public/countdown-timers/:id`, server/src/records/countdownTimer.js; the embed code of a VPS sub-account points there, `countdownTimerEmbedUrl`). Embeds copied before the move still point at the Cloud Function |
| marketing/CampaignsManagementView.jsx, CampaignEditorDialog.jsx, EmailTemplatesView.jsx | Campaign, EmailTemplate, TriggerLink, Automation | read / write | already / fixed |
| marketing/MarketingProspectingView.jsx | Contact by source | read | fixed |
| marketing/BrandBoardsView.jsx | BrandSettings | read / write | fixed |
| settings/integrations/LeadAdsFormDialog.jsx | CustomField, Pipeline | read | fixed |
| | `leadAds` settings callable | callable | fixed (`/v1/callables/leadAds` with the meta module flag: forms, saveForm into `lead_ads_forms` which ingestion reads, import, retry, status; `server/src/leadAds/api.js`) |
| search/NavSearchBar.jsx, GlobalSearchModal.jsx | Contact, Pipeline, legacy Opportunity, Appointment | read | fixed / already |
| | SubAccount, Users, listSubAccountStaff | read | Firebase (tenancy) |
| settings/SubAccountPhoneSystem.jsx | SubAccount call settings | read / write | already (VPS uses CallHandlingSection) |
| conversation attachments (composer, bulk SMS, snippets, notes) | Firebase Storage upload | write | fixed (`POST /v1/accounts/:a/uploads?area=conversations/<contact>`; the message keeps the stable `/api/v1/files/` link, Twilio / Meta get a 24 h signed link, `providerMediaUrl`; composer e-mail mails the bytes; this server's file links are accepted without FILE_ORIGINS) |
| logo, staff photos, site images (`storageUpload.uploadFile`, sites `ImageInput`) | Firebase Storage upload | write | fixed (same upload route, areas branding / staff / sites/<site>) |
| profile photo (`users/<uid>/avatar`), support / suggestion screenshots | Firebase Storage upload | write | Firebase (user profile and support stay with tenancy / support) |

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
| lib/googleCalendarService.js | SubAccount `google_calendar_*` flags | write | fixed (`writeSubAccount`; the VPS syncs through `calendar_connections`) |
| sites/SiteEditor, FormBuilder, FormSubmissions, AccountSites | Site, SitePage, SiteDomain, Form, FormSubmission | CRUD | already |
| pages/account/Launchpad.jsx | getTwilioNumbers; counts; task create | read / write | fixed (`GET /dashboard`, `/conversations`, `/activities`) |
| pages/account/AccountDashboard.jsx | dashboard reads | read | already; dead write helpers removed |
| pages/account/AccountPayments.jsx | legacy Payment | read | fixed (records `Payment`, read-only) |
| AccountReputation, AccountAIAgents, documentsData, mediaApi, membershipsApi, socialApi | apps / media / memberships / social | CRUD | already; documentsData contact names fixed |
| notifications bell / page (`NotificationBell.jsx`, `useNotifications.js`, `notificationsApi.js`) | Notification | read / write | fixed: VPS bell (`/v1/notifications`, workflows of VPS sub-accounts) merged with Firestore; read / delete / mark all go to both |
| notifications/NotificationPreferences.jsx | Users notification prefs | write | fixed (`writeOwnProfile`: `PATCH /v1/me/profile` first once the app runs on the VPS, then Firestore) |
| theme/ThemeToggle.jsx (`src/components/theme/ThemeToggle.jsx`) | Users theme | write | Firebase (own profile) |
| settings/subaccount/shell.jsx (`src/components/settings/subaccount/shell.jsx`) | Users dismissed announcements, Agency | read / write | Firebase (own profile / agency) |
| settings/BasicDetailsTab.jsx, FeaturesLimitsTab (`_updateDoc`), SubAccountPhoneSystem voice settings (`_updateDoc` dotted paths), Compliance / External tracking / Pipelines / Scoring (`saveSubAccountFields`), SubAccountLayout | SubAccount | read / write | fixed: see "SubAccount settings" below |
| snapshots/DeploySnapshotDialog.jsx | SubAccount by agency | read | Firebase (tenancy) |
| onboarding/OnboardingWizard.jsx (`src/components/onboarding/OnboardingWizard.jsx`) | Agency, Users, SubAccount, pipeline preset of the new sub-account | write | Firebase: first-run agency onboarding (tenancy); a brand-new sub-account starts on Firebase until it is cut over |
| pages/Settings.jsx | Agency API keys | read / write | fixed (`/v1/agencies/:id/api-keys`); own profile = `writeOwnProfile` (VPS first, Firestore master until tenancy moves) |
| pages/Dashboard.jsx (agency) | Contact / Deal / Activity / Pipeline across sub-accounts | read | fixed: headline totals = Firestore aggregation of the Firestore sub-accounts + `GET /v1/agencies/:id/dashboard?accounts=` (contacts, statuses, new 30 / prior 30 days, deals by status, pending tasks of the VPS sub-accounts the caller may open, summed in SQL); deals / pipelines through `listScoped` (VPS `pgFetchDeals`, `/pipelines`), recent contacts / activities merged from both |
| pages/SubAccounts.jsx, pages/platform/PlatformSubAccounts.jsx | SubAccount edit from the agency / platform | write | fixed: a VPS sub-account gets only the changed fields, VPS first (`writeSubAccount`); create stays the `createSubAccount` callable (new sub-accounts start on Firebase) |
| settings/AgencyCompanySettings.jsx, settings/agency/MobileAppSettings.jsx, lib/agencyApi.js `saveAgencyFields` | Agency | write | fixed (`writeAgency`: `PATCH /v1/agencies/:id/settings` first once the app runs on the VPS, then Firestore) |
| Layout.jsx, settings/AgencyPhoneIntegration.jsx (`src/components/settings/AgencyPhoneIntegration.jsx`) | Agency, SubAccount lists, orphan sub-account linking | read / write | Firebase (agency / platform pages; orphans are never VPS sub-accounts) |

### Platform-wide pages that follow the VPS once any sub-account runs there

`platformOnVps(env)` (`src/lib/backendFlagsModel.js`): the build has a VPS API and backend_config lists sub-accounts.

| Screen | Firebase before | Now |
| --- | --- | --- |
| Agency Settings > API Keys (`src/pages/Settings.jsx`) | `billing` callable api_keys_list / create / revoke (not on the VPS) | `GET/POST /v1/agencies/:id/api-keys`, `POST .../:keyId/revoke` (`src/lib/agencyApi.js`); the Base URL shown is `https://<app host>/api/v1` (`publicApiBaseUrl`, docs examples follow) |
| Trigger link URLs (`triggerLinkUrl`, TriggerLinksView) | `https://us-central1-...cloudfunctions.net/trackLink/<key>` | VPS sub-accounts: `https://<app host>/api/v1/hooks/links/<key>[?c=<contact>]` (absolute even with `VITE_CRM_API_URL=/api`) |
| Customer Support (`support` callable) | Firebase callable | `POST /v1/callables/support` (`server/src/support/index.js`, vendored service, tables `app_support_*`, migration 999) |
| Suggestions board (`ideas` callable) | Firebase callable | `POST /v1/callables/ideas` (vendored ideas / ideasTeam, tables `app_idea*`) |
| Notification bell | Firestore only | Firestore + `/v1/notifications` merged (see above) |

Support / suggestions e-mails (done, `server/src/support/mail.js`): every e-mail Firebase sends goes out from the VPS
through the SES send path, platform sender (`EMAIL_FROM`, no-reply@frannest.com), same template (`emailLayout`) and texts:

| E-mail | Firebase | VPS |
| --- | --- | --- |
| New request to the support address (`platform_config.support_contact.email`, Reply-To requester) + "We got your request" copy to the requester | `support/api.js` mailSupport | `supportMailer` (the service's `mailer`), sent at once |
| Answer / status change to the requester (`support_reply`, `support_status`), suggestion updates / answers to followers (`suggestion_update`, `suggestion_answer`) | `lib/notify.js` -> `NotificationEmail` -> minute job | the support notifier runs in queue mode (`createNotifier(..., { queueEmails: true })`): `NotificationEmail` documents in `app_notification_emails` (migration `999s_support_mail_deletion.sql`), sent by the worker every minute (`startSupportMailWorker`, vendored `createNotificationMailer`: same e-mail switches incl. "off by default" for suggestions, 10-minute digest, retries, access re-check); kept 14 days |

Bell entries stay in `staff_notifications`; for these types the bell row carries no `email_status` (no plain-text
duplicate from the dispatcher), a repeated id replaces the entry and makes it unread again (Firestore `set()`), and the
e-mail is queued even when the bell is switched off (as Firebase). Firebase sends no separate support e-mail to agency
owners either. Without SES nothing is sent and nothing fails.

Screenshots from before the cutover (done): support screenshots are read by their stored storage path from the VPS disk,
so they show once the storage mirror is copied (`migration/importer/files-to-vps.sh` copies the whole bucket incl.
`support/` and `suggestions/`; they were private on Firebase, so there is no token URL to fall back to). Suggestion
screenshots: the importer rewrote their Firebase token links to unsigned `/api/v1/files/suggestions/...` links, which
`/v1/files` serves to platform admins only; every `ideas` answer now re-signs such links (`signShots`, 10-year
signature like new uploads), so everyone sees them from the mirror. A file missing from the mirror shows as broken
(the importer report's `missingPaths` lists them).

Account deletion on the VPS (done, `server/src/billing/accountDeletion.js`, `purge.js`):

- Requests: workspace deletion (agency 24 h, `SUB_ACCOUNT_UNDO_HOURS`; workspace admin 7 days,
  `SELF_DELETION_GRACE_DAYS`) as before; agency deletion (`accountDeletion` agency_status / request_agency /
  undo_agency, 14 days, `AGENCY_DELETION_GRACE_DAYS`) now on the VPS too: `account_deletion_requests`, audit entries,
  bell + e-mail to the owners. `delete_login` stays Firebase (Auth).
- Purge: the daily billing sweep runs `deletionSweep` (scheduled worker job). Dry run unless `BILLING_PURGE=on`. It
  never purges before `purge_at`, and refuses rows whose recorded window is shorter than the rule (24 h / 7 days /
  14 days) or has no request time. Apply: `purge_started_at` stamped first (no undo after that, resumable), every
  table with `sub_account_id` (contacts, conversations, files rows, records, workflows, support requests / messages,
  queued e-mails, ...) is emptied, then the folders `accounts/<id>/`, `exports/<id>/`, `support/<id>/`; billing usage,
  wallet, invoices and the audit log are kept (as Firebase); audit entries `subaccount.purge_started` /
  `subaccount.purged` / `agency.purge_started` / `agency.purged`. Agency purge as Firebase: platform admins untouched,
  people with a role in another agency's sub-account kept and moved there, everyone else leaves support (requests
  deleted) and the board (posts / comments anonymous, votes and screenshots gone) and their profile goes (their
  Firebase Auth logins are listed in the audit metadata as `auth_logins_left`).
- Deletions done on Firebase while tenancy is served there: a sub-account still scheduled arrives with the tenancy
  reload and is purged by the sweep. One Firebase already purged (documents gone) is found by
  `node migration/importer/firebase-deletions.mjs <export dir with SubAccount, Agency, Users> [--apply]` (dry run by
  default; refuses a partial export): missing sub-accounts get a fresh 24 h window, missing agencies 14 days, missing
  logins leave support / the board and their VPS profile goes. Owner step, after each Firebase deletion until tenancy
  moves to the VPS.
- Not on Firebase either: a per-contact "data rights" erasure (contacts are deleted through the Recycle Bin).

## SubAccount settings, own profile, agency settings (branch fix-subaccount-settings)

One module, `src/lib/tenancyWrites.js` (rules in `src/lib/tenancyWritesModel.js`, tests `tests/tenancy-writes.test.js`,
`server/test/subaccount-settings.test.js`, `migration/importer/test/reconcile-tenancy.test.mjs`):

| Document | VPS sub-account / app on the VPS | Sub-account on Firebase |
| --- | --- | --- |
| SubAccount/{id} write (`writeSubAccount`, also `_updateDoc("SubAccount")`, `saveSubAccountFields`) | 1. `PATCH /v1/accounts/:a/settings` (master): Firestore `updateDoc` semantics (dotted map paths, `__remove` = deleteField, serverTimestamp = now), firestore.rules checks on the top-level fields that change (server-owned fields, staff field list, viewers, locks, maintenance, call-recording keys), audit entry, `sub_account.updated` outbox event -> SSE. A refusal stops the save, nothing written. 2. the same update on the Firestore document. A failed mirror shows "... saved. Note: the Firebase copy could not be updated" and is found by the reconcile script | `updateDoc` as before |
| SubAccount/{id} read (`readSubAccount`, `_getDoc("SubAccount")`, settings pages, shell, board currency, bulk time zone) | `GET /v1/accounts/:a`; the shell (`watchSubAccount`) re-reads on the SSE `sub_account` event, so a new name / logo / time zone shows at once | Firestore |
| Users/{uid} own fields (`writeOwnProfile`: profile page, notification preferences, sign-up / must-change-password patches) | `PATCH /v1/me/profile` first, then Firestore. Firestore stays the master of profiles until `VITE_TENANCY_BACKEND=postgres`: a VPS that cannot be reached / has no profile yet does not block the save (logged); a VPS refusal does | Firestore only |
| Agency/{id} (`writeAgency`: company settings, mobile app, `saveAgencyFields`) | `PATCH /v1/agencies/:id/settings` first (setDoc-merge sent as dotted leaves, so other sections stay), then Firestore; same failure rules as profiles | Firestore only |

Forms that hold a whole SubAccount row (agency Sub-Accounts page, platform Sub-Accounts) send a VPS sub-account only the
fields the form changed (`changedFields`), so the Firebase copy shown in the list never overwrites newer VPS values.
Unchanged server-owned fields in a whole-row write are not "changes" (timestamps compare by instant, e-mails ignore case).
Whole `settings` maps keep each side's own call-recording keys. The server's 30 s profile / access cache is cleared on
every write. Browser-only preferences (theme, card layout, dismissed announcements, inbox filters) stay Firestore-only.

Server: `server/src/admin/settingsPatch.js` (body semantics), `accounts.js` `saveSubAccountSettings` /
`saveAgencySettings`, `team.js` `updateOwnProfile`, migration `999b_sub_account_outbox.sql` (row trigger, ids and field
names only; the importer's `crm.suppress_outbox` load writes none).

**Reconciliation (the owner runs it; agents never run it against production):**

```
node migration/firestore/export.mjs --collections SubAccount,Users,Agency --out <dir outside git>
RECONCILE_DATABASE_URL=<owner-role URL> node migration/importer/reconcile-tenancy.mjs <dir> --allow-production [--json <file outside git>]
# lists, per live VPS sub-account (backend_config.pg_accounts) and its agency / people, every differing field and which
# copy is newer; exit 1 when something differs. Read-only transaction.
RECONCILE_DATABASE_URL=... node migration/importer/reconcile-tenancy.mjs <dir> --allow-production --apply
# copies the Firestore value onto the VPS only where the Firestore copy is newer (updated_at); --prefer firestore for all.
# Where the VPS is newer: re-save the setting in the app (the mirror runs) or fix the Firestore document by hand.
```

## New sub-accounts are born on the VPS (branch new-subaccounts-on-vps)

Before: new sub-accounts were made by the Firebase `createSubAccount` callable, lived on Firestore only and needed a
manual cutover (Guerrilla Franchising, 2026-12-03: bulk SMS failed because the Firebase jobs are paused). Now every
create path (agency Sub-Accounts page / create wizard, platform admin Sub-Accounts, onboarding wizard, snapshot loaded
at creation) goes through `src/lib/subAccountCreate.js`:

1. `POST /v1/callables/createSubAccount {check: true}`: validation, rate limit (20 / agency / minute), active plan and
   the plan's sub-account limit; nothing written.
2. Agency owners only: the Firebase `createSubAccount` callable makes the Firestore copy (firestore.rules let only
   platform admins create SubAccount documents from the browser). Its owner trigger still creates the owner's Firebase
   login and e-mails it, as before. If it fails, the create goes on without a copy (a warning).
3. `POST /v1/callables/createSubAccount {mirrorId}`: the VPS reads that copy with the caller's own ID token (Firestore
   REST, `server/src/admin/firestoreMirror.js`; no service account) and takes its id only when it is the caller's fresh
   copy (same agency, created by them in the last 30 minutes, id unknown on the VPS). One transaction: the
   `sub_accounts` row, the three default pipelines, lock markers, billing event `sub_account.created`, audit entries
   (`subaccount.created`, `team.owner_assigned`), the owner's access (agency person stamped, anyone else a placeholder
   claimed at their first verified sign-in; the VPS e-mails them only when there is no Firebase copy), and the id in
   `backend_config.pg_accounts` + `born_accounts`. The API's 5 s backend-config cache is dropped.
4. Platform admins: the VPS picks the id and the browser writes the Firestore copy.
5. The page reads `/v1/public/backend-config` again. Open pages elsewhere do not reload for a VPS-born id
   (`needsReload`, `bornAccounts`); a real cutover still reloads them.

Lists: the agency Sub-Accounts page and the switcher add VPS-born sub-accounts without a Firebase copy and show the VPS
name / status / lifecycle of every VPS sub-account (`withVpsBornSubAccounts`, `GET /v1/me`). Pause / resume / delete /
undo (`subAccountLifecycle`) and snapshot deploys into a VPS sub-account go to the VPS (`accountCallableTargets`); the
lifecycle is then repeated on Firebase, best effort, for the Firestore copy. A custom snapshot saved on Firebase is
copied to the VPS (read with the caller's token) the first time it is deployed into a VPS sub-account.

Switch: `backend_config.default_backend` ('postgres' default; 'firestore' = the old Firebase path, rollback only),
`default_backend_since` (set when migration 999t ran).

Safety net:
- browser: the agency Sub-Accounts page asks the VPS to adopt any sub-account created on Firebase after
  `default_backend_since` that is not in pg_accounts (`POST /v1/callables/adoptSubAccount`): the VPS checks with the
  caller's token that Firestore holds no Contact / Conversation for it, then creates the row (from the Firestore copy)
  and adds it to pg_accounts. One with data raises an alert instead (the cutover stays `deploy/vps/cutover.sh`).
- worker (every 10 minutes, `sweepOffVps`): a VPS-born id missing from pg_accounts is put back; every other
  `sub_accounts` row outside pg_accounts gets an alert in `sub_account_backend_alerts`. Alerts for sub-accounts created
  after the switch show on `GET /v1/admin/status` as a problem ("N sub-account(s) not on the VPS: ..."); older ones
  (left on Firebase on purpose) are counted as `offVpsLegacy` only.

Create screen (GoHighLevel's flow, `src/components/subaccounts/CreateSubAccountWizard.jsx`, rules in
`src/lib/createWizardModel.js`): "Create a sub-account" (start from the agency's own / imported snapshot, the library by
industry, or blank, with "What your client gets"), then "New sub-account" in 4 steps (Name and category with Google
business categories and tags (`labels`), Business details with the time zone that follows the country and drives the
default phone number, Business owner with "invite as sub-account admin", Review). Google Places search shows only when
the build has `VITE_GOOGLE_PLACES_API_KEY`. After Create: "<name> is ready" with Switch to Sub-Account and "Add a phone
number" (opens Settings > Phone with the number search defaulted from the time zone, `?tab=phone&buy=1`). The
Sub-Accounts list shows the count, address, phone, Date Added, Last Login, Switch to Sub-Account and a paused banner.

Phone defaults by location (`src/lib/timezoneRegion.js`): time zone -> country, dial code and preferred area codes (US /
CA by city or state, AU by state trunk digit). The Buy a number search starts there and falls back to the region's
other area codes, then to the whole country (`searchAttempts`); both stay editable. Contact phone inputs start in the
open sub-account's country (`src/lib/accountPhoneCountry.js`, set by SubAccountLayout). No number is bought
automatically at creation (buying costs money on the agency's Twilio account).

Not covered: the SaaS reselling sign-up (`saas` create_client on the Reselling page) still creates its sub-account on
Firebase (the whole SaaS module is not on the VPS); the browser safety net adopts such a sub-account when it is empty.

## Still open, in order of impact

1. ~~**Agency-wide pages**~~ fixed on branch `fix-agency-pages`: agency Dashboard, Contacts / Companies / smart lists,
   Tasks and the running-bulk-action indicator read Firestore only for Firestore sub-accounts and the VPS for the rest
   (`src/lib/agencyVps.js`, `src/lib/agencyScopeModel.js`, `GET /v1/agencies/:id/dashboard`,
   `GET /v1/me/running-bulk-actions`). Other agency pages that call `listScoped` get the same split for free.
2. **SubAccount settings edits**: fixed on branch `fix-subaccount-settings` (see "SubAccount settings" above). Left:
   SubAccount *reads* outside settings (documentsData, mediaApi, AccountReputation, BulkTagModal, Dialer list, search)
   still read the Firestore copy, which the mirror keeps equal; the agency sub-account list and switcher read Firestore.
   Before any further `--only tenancy` reload, run `migration/importer/reconcile-tenancy.mjs` first: a reload replaces
   the VPS rows with the Firestore export, so a failed mirror would undo a VPS-side edit.
3. Countdown timer embed, conversation attachments, storage usage, lead-ads form mapping, contact scoring, own
   SendGrid / SES keys and the email bulk recipients list now run on the VPS (see the sections above / below for the
   data to load). Left: embed codes copied before a sub-account moved still point at the Cloud Function.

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
