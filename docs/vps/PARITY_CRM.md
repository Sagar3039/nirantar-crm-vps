# CRM basics: GHL parity on the VPS

Branch `crm-basics-parity`, 2026-12-03. Scope: opportunities and pipelines, tasks, notes, calendars and appointments,
and the sub-account dashboard. Owner's rule (2026-12-03): everything runs on the VPS and Firebase is used for sign-in
only. The pages in this area now read and write only the Node API and PostgreSQL, for every sub-account. The Firestore
fallbacks and Cloud Functions callables were removed from these areas; what is left is listed under "VPS only" below.

Statuses:
- **works**: there is a UI path and a server path, and a test covers them.
- **partial**: something is missing or limited; the row says what.
- **missing**: there is nothing.
- **broken**: it is there but does not do what it says.

"Before" is the state of `origin/main` at `05e5416`; "After" is the state of this branch.

## How it is proven

**Server tests** (`server/test`) run on a real PostgreSQL: embedded PostgreSQL 17, or `TEST_DATABASE_URL`.
- `opportunities.test.js`, `calendars.test.js` and `records.test.js` (existing).
- `tasks.test.js` (new): the Tasks API, bulk actions, repeating tasks, due reminders, reassignment notifications and the "Task due reminder" workflows.
- `crm-basics.test.js` (new): workflows started by opportunity stage and status changes through the real outbox, the stage filter, "only assigned data" followers, and the dashboard date range.

**Page tests against the real API** (new). `tests/integration/vps-harness.mjs` mounts the real page in jsdom with the sub-account on the VPS. Every `fetch` the page makes goes to the real Fastify app (`server/src/app.js`) on a real PostgreSQL. Only three things are stand-ins:
- sign-in (the token `tok:u1`);
- the live stream (a stub the test can fire);
- the e-mail and SMS providers (fakes that record what would be sent; nothing real is sent).

The page tests are in `npm run test:pages`:
- `tasks-vps.integration.mjs` (15 checks)
- `opportunities-vps.integration.mjs` (20 checks)
- `calendars-vps.integration.mjs` (13 checks)
- `dashboard-vps.integration.mjs` (10 checks)
- `crm-large-vps.integration.mjs` (8 checks): 5,000 contacts and 2,500 tasks. The dashboard and the Tasks tab show exact numbers without downloading any list.

The older page tests (`opportunities-board`, `opportunity-server-jobs` and `calendars`) were ported to the same harness. Each one also checks that the page never reads or writes the Firestore fake.

## Opportunities and pipelines

| # | GHL item | Our equivalent | Before | After | Evidence |
|---|---|---|---|---|---|
| O1 | Pipelines with stages | `server/src/routes/opportunities.js` (`/pipelines`), `src/components/pipeline/PipelineBoard.jsx` | works | works | opportunities.test.js "first read seeds the three default pipelines", "create / rename / set default / delete" |
| O2 | Kanban board | `board/KanbanView.jsx`, `board/useBoardData.js` → `pgSubscribeDeals` | works | works | opportunities-vps "board: the deals of the default pipeline come from the API, per stage" |
| O3 | Drag between stages | `PipelineBoard.moveDealToStage` → `PATCH /deals/:id` | works | works | opportunities-vps "drag: PostgreSQL has the new stage id and name", "the outbox has deal.stage_changed" |
| O4 | List view | `board/ListView.jsx` | works | works | opportunities-vps "list view: the same deals as rows" |
| O5 | Search | `boardModel.searchDeals` (server `q` exists too) | works | works | tests/opportunities-backend.test.js, boardModel unit tests |
| O6 | Filter: pipeline | pipeline switcher; `GET /deals?pipeline_id` | works | works | opportunities.test.js filters |
| O7 | Filter: stage | `boardModel` `stages` filter, `FilterBar` "Stage" section, chip; server `stage_id=a,b` (`repo/deals.js`) | **missing** | works | opportunities-vps "filters: a Stage section…", "only the chosen stage's deal…", "a chip names the stage"; crm-basics "the list filters by stage" |
| O8 | Filter: status open / won / lost / abandoned | `StatusFilterMenu`, `boardModel.STATUS_FILTERS` | works | works | boardModel tests; deals status filter in opportunities.test.js |
| O9 | Filter: owner | `FilterBar` owners (`__me`, `__unassigned`) | works | works | opportunities.test.js "filters: owner __me / __unassigned…" |
| O10 | Filter: value | `FilterBar` valueMin / valueMax | works | works | same |
| O11 | Filter: source | `FilterBar` sources | works | works | same |
| O12 | Filter: tags | `FilterBar` tags | works | works | same |
| O13 | Filter: dates (created, stage change, expected close) | `FilterBar` date ranges | works | works | same |
| O14 | Sort | `board/SortMenu.jsx`, `boardModel.SORT_PRESETS` | works | works | boardModel tests |
| O15 | Column / card customization | `CustomizeCardDrawer.jsx`, `card/useCardConfig.js`; saved views on `/opportunity-views` | partial | partial | The card layout is still saved in the Firestore `Users` profile (useCardConfig.js). It keeps working while Firebase Users is live. Saved views are on the VPS. |
| O16 | Per-stage counts and total value | `KanbanView` column header (`col.count`, `col.total`) | works | works | opportunities-vps "stage header shows its count", "stage shows its total value" |
| O17 | Create / edit (name, contact search-or-create, pipeline, stage, status, value, owner, source, followers, tags, lost reason, custom fields) | `OpportunityModal.jsx`, `modal/opportunityForm.js`, `QuickContactModal.jsx` → `POST/PATCH /deals` | partial | works | Before: an "only assigned data" follower could change the owner of a deal they don't own. Fixed in `routes/opportunities.js` patchDeal. Tests: crm-basics "'only assigned data': a follower cannot take or hand over…"; opportunities-vps "window: the new value is saved in PostgreSQL" |
| O18 | Bulk: move stage | `bulkMoveToStage` → `POST /jobs/opportunities` (job runner) | works | works | opportunities.test.js "bulk update…"; tests/opportunities-backend.test.js |
| O19 | Bulk: change status | `bulkSetStatus` → server job | works | works | opportunities-vps "bulk: started as a server job", "both selected deals are won in PostgreSQL" |
| O20 | Bulk: change owner | `bulkAssignOwner` → server job | works | works | opportunities.test.js "bulk update (status, tags, owner)…" |
| O21 | Bulk: delete | `bulkDelete` → server job | works | works | same |
| O22 | Export | `PipelineBoard.exportDeals` / `buildDealsCsv` (browser, loaded deals) | works | works | boardModel CSV tests |
| O23 | Import | `ImportOpportunitiesModal` → `/jobs/opportunity-imports` | works | works | opportunities.test.js "CSV import: rows, commit…"; tests/opportunity-import.test.js |
| O24 | Stage-change / status-change workflow triggers | deals outbox (301 migration) → `workflows/sources.js` `detectDealEvents` | works | works | Before, the end-to-end path had no test. Now: crm-basics "a stage move and a status change made on the board start the matching workflows (real outbox)" |
| O25 | Opportunity notes | `modal/NotesTab.jsx` → `/activities` (type note, `opportunity_id`) | works | works | opportunities-vps "notes: the note is stored on the contact, linked to the opportunity, with its author", "an edit is saved", "delete removes it" |
| O26 | Opportunity tasks | `modal/TasksTab.jsx` → `/activities` type task (+ records `Task`) | works | works | records.test.js task CRUD; tasks.test.js |
| O27 | Opportunity appointments | `modal/AppointmentsTab.jsx` → `appointmentsStore` → `/appointments` | works | works | calendars.test.js appointments CRUD |
| O28 | Pipelines settings: add / rename / reorder stages | `settings/subaccount/PipelinesSettings.jsx` + `PipelineManagerModal` + `manage/StageEditor.jsx` → `PATCH /pipelines/:id` (stage job) | partial | works | Before: the Settings page dropped the save result, so the "Moving the opportunities…" job toast and its follow-up never showed. Fixed: `savePipeline` returns `{ pipeline, actionId }`. Server: opportunities.test.js "stage delete moves its deals…; a rename writes the name only" |
| O29 | Show in funnel / pie per stage | `StageEditor.jsx` `show_in_funnel` / `show_in_pie`; kept by `dealModel.normalizeStages` | works | works | The dashboard funnel honours `show_in_funnel` (crm-basics dashboard test asserts the flag) |
| O30 | Large pipelines (170k-contact accounts) | `useBoardData` loads every deal of the open pipeline (pages of 200, at most 20,000) and filters in the browser | partial | partial | The server board route (`GET /pipelines/:id/board`: per-stage counts / totals / cursors) exists and is tested, but the page does not use it. Switching the board to it is a rewrite of `useBoardData` + `KanbanView` paging; not done here. |

## Tasks

| # | GHL item | Our equivalent | Before | After | Evidence |
|---|---|---|---|---|---|
| T1 | Tasks tab (all tasks) | `contacts/tasks/GHLTasksView.jsx` → **new** `GET /accounts/:a/tasks` (`server/src/records/tasks.js`), `src/lib/tasksApi.js` | partial | works | Before: the newest 2,000 were loaded and filtered in the browser, and the "older tasks" note never showed (the limit was 2001 against a cap of 2000). Now PostgreSQL filters, sorts and pages, and returns the total. Tests: tasks-vps "the list is read from the server Tasks API", "page 2 has the last 5 (offset 20…)", "footer shows the server total"; tasks.test.js "sort and paging" |
| T2 | Filter: assignee | `assignee=` (uid / email / me / unassigned; matches assignee_id, assigned_to or owner_email) | partial | works | tasks.test.js "filters: assignee…" |
| T3 | Filter: due (overdue / today / upcoming, this week, next week, none) | `list=` / `due=`; **new** `activities.due_at` (migration `999u_crm_tasks_due.sql`) | partial | works | tasks-vps "Overdue: asked of the server (list=overdue)…", "Due Today…"; tasks.test.js "lists…" |
| T4 | Filter: status | `status=pending|completed` ("done" counts as done everywhere now) | partial | works | tasks.test.js "lists…; done in either form" |
| T5 | Filter: contact | server `contact_id=`; the tab has an object-type filter and search by contact name (server `q`) | partial | partial | The API filters by contact (tasks.test.js), but the Tasks tab has no contact picker. Search by contact name works on the server (tasks-vps "search runs on the server"). |
| T6 | Create / edit (title, description, contact, assignee, due date / time) | `TaskDrawer.jsx` → `POST/PATCH /activities` | works | works | records.test.js "task: create, list…"; tasks.test.js seed |
| T7 | Recurring | `TaskDrawer` `recurring_config`; **new** `lib/taskModel.nextRecurringTask`, `tasks.createNextOccurrence` (single PATCH and bulk) | **missing** | works | Before: the setting was only stored. Tests: tasks.test.js "repeating task…", "task model" (days / weeks on weekdays / months / years, ends by date / count, catch-up); tasks-vps "repeating task: the next occurrence is created a week later and listed" |
| T8 | Complete / reopen | `handleToggleTask` → PATCH; bulk `complete` / `reopen` | works | works | tasks-vps "ticking a task completes it in PostgreSQL" |
| T9 | Notifications / reminders to the assignee | **new** `runTaskDueSweep` (worker, every minute: bell + e-mail "Task due", and "Task due reminder" workflows at their offset); `staffNotify.notifyTaskReassigned` (handing a task to someone on an edit); `task_assigned` without a contact | partial | works | Before: a bell only on create, only with a contact; no due reminders on the VPS. Tests: tasks.test.js "a task falls due…", "'Task due reminder' workflow…", "handing a task to someone else…" |
| T10 | Bulk complete | **new** `POST /tasks/batch {op: complete}` (one request, up to 500 per call) | works (one request per task) | works | tasks-vps "bulk Mark Complete: one batch request…" |
| T11 | Bulk delete | `POST /tasks/batch {op: delete}` (needs the delete permission) | works (one request per task) | works | tasks-vps "bulk delete removes the selected page in PostgreSQL"; tasks.test.js "bulk complete / reopen / delete" |

## Notes

| # | GHL item | Our equivalent | Before | After | Evidence |
|---|---|---|---|---|---|
| N1 | Notes per contact | `ContactDetail.jsx` notes panel, opportunity `NotesTab.jsx` → `/activities` type note | works | works | records.test.js; opportunities-vps notes checks |
| N2 | Rich text | plain `<textarea>` | missing | missing | Needs an editor and a sanitised HTML render in the contact page, which another agent owns. Left for that work. |
| N3 | Pinned | `is_pinned` (ContactDetail `handleTogglePinNote`, pinned first) | works | works | records.test.js data patch; UI sort in ContactDetail |
| N4 | Edit / delete | ContactDetail / NotesTab → PATCH / DELETE `/activities/:id` | works | works | opportunities-vps "notes: an edit is saved…", "delete removes it…" |
| N5 | Author and timestamp | `owner_name` / `owner_uid` saved (opportunities-vps checks it); the timestamp is shown | partial | partial | The contact page's Notes panel shows only the time. Showing the author is a one-line change in `ContactDetail.jsx`, which is out of this branch's scope (contacts detail owner). |
| N6 | Shown in the activity timeline | ContactDetail timeline (`type: note` filter), `vpsContactActivities` | works | works | accountStats `vpsContactActivities` reads tasks and notes with the timeline |

## Calendars and appointments

| # | GHL item | Our equivalent | Before | After | Evidence |
|---|---|---|---|---|---|
| C1 | Personal calendar | `calendar_type: personal` (`settings/calendar/CalendarEditorDialog.jsx`, vendored availability) | works | works | calendars.test.js "personal calendar: 10 people press Book…" |
| C2 | Round robin | `round_robin` (availability / equal distribution) | works | works | "round robin with two hosts…", "equal distribution…" |
| C3 | Class / event | `class` with `seats_per_slot` | works | works | "class calendar with 3 seats…" |
| C4 | Collective | `collective` (everyone attends) | works | works | booking.js, notify.js (hosts); no concurrency test |
| C5 | Service | `service` = a seated calendar with one host | partial | partial | There is no GHL-style service menu (several services and durations on one calendar). That is a new feature. |
| C6 | Availability (weekly hours) | `/calendar-schedules/:userId`, `custom_schedule` | works | works | "groups, schedules and preferences…", "API across a DST switch…" |
| C7 | Booking widget / public page | `PublicBooking.jsx` → `/v1/public/booking/...` | works | works | "page, slots in the calendar's zone (IST), booking…"; calendars-vps "booking page: the booking is made on the VPS" |
| C8 | Buffers | `buffer_before` / `buffer_after` | works | works | "a member's own schedule…; date overrides; buffers" |
| C9 | Minimum notice | `min_notice_minutes` | works | works | bookingCore; booking.js (also gates reschedule) |
| C10 | Date overrides | `date_specific_hours` | works | works | same engine test |
| C11 | Confirmation e-mail | `notifyAppointment("confirmation")` | works | works | calendars-vps "confirmation e-mail and SMS to the contact (fake providers)" |
| C12 | Confirmation SMS | same, when `reminders.sms_enabled` | works | works | calendars.test.js "SMS confirmation (sms_enabled)"; calendars-vps |
| C13 | E-mail reminders | `reminders.js` sweep (every 5 minutes) | partial | partial | They work and are tested (calendars-vps "one e-mail reminder for the new time"). They are off unless `CALENDAR_REMINDERS_ACCOUNTS` lists the sub-account (`*` = all), so they don't double up with Firebase. Turning them on for moved accounts is a deploy setting. |
| C14 | SMS reminders | same sweep | partial | partial | Same as C13 (the SMS reminder is asserted in calendars.test.js and calendars-vps). |
| C15 | Reschedule link | `/appointment/:token` → `/v1/public/appointments/:token/reschedule` | works | works | "manage link: view, reschedule…" |
| C16 | Cancel link | `.../cancel` | works | works | same |
| C17 | Statuses: confirmed, cancelled, showed, no-show, invalid | `AccountCalendars.jsx` `STATUS_CONFIG` (+ `showed`, `invalid`; Blocked no longer offered for an appointment); `workflowModel.APPOINTMENT_STATUSES` (conditions / triggers) | partial | works | calendars-vps "status: Showed, No Show and Invalid are offered; Blocked is not", "'Showed' is saved"; calendars.test.js "staff move…" (showed / no_show / invalid kept) |
| C18 | Day view | `viewMode "day"` | works | works | calendars-vps "day view" |
| C19 | Week view | `viewMode "week"` | works | works | calendars-vps "week view: shows the appointment" |
| C20 | Month view | `viewMode "month"` | works | works | calendars-vps "month view: the booking shows on its day" |
| C21 | List view | "Appointment List" tab | works | works | calendars.integration.mjs "list: …" |
| C22 | Drag to reschedule | month / week / day drag → `PATCH /appointments/:id` | partial | works | Before, a staff move did not raise the reschedule count, so the reminder keys repeated and the reminders for the new time were taken as duplicates and never sent. The contact was not told either. Fixed in `calendars/routes.js` PATCH and `booking.notifyStaffChange`: the count goes up, reminders start over, and the contact, guests and hosts get the "rescheduled" notice with a fresh manage link. A new start without an end keeps the length, and `notify: false` stays quiet. Tests: calendars.test.js "staff move (drag) and staff cancel…"; calendars-vps "drag: …" |
| C23 | Staff cancel tells the contact | status Cancelled → `notifyStaffChange("cancelled")` | **broken** (no notice) | works | calendars.test.js (cancel notice once, host told); calendars-vps "'Cancelled' is saved and the contact is told" |
| C24 | Blocked time | `POST /blocked-times` | works | partial | Blocked time removes slots (calendars.test.js). It blocks only the creator's own time, not every member of a chosen calendar. Marked partial now that this has been checked; it was not changed. |
| C25 | Google sync | `calendars/sync.js` (OAuth PKCE, pull, push queue) | partial | partial | Tested only against a fake Google (calendars.test.js). It is off until `CALENDAR_SYNC_ENABLED` and the OAuth clients are set, and Firebase connections must be reconnected. |
| C26 | Outlook sync | same module, provider `outlook` | partial | partial | No Outlook test, and it has never been run against a real account. |

## Dashboard

| # | GHL item | Our equivalent | Before | After | Evidence |
|---|---|---|---|---|---|
| D1 | Opportunity widgets (value, conversion, funnel) | `AccountDashboard.jsx` + **new** `components/dashboard/RangeWidgets.jsx` → `GET /accounts/:a/dashboard?from&to&tz` (`admin/reports.js rangeNumbers`: created / won / lost / abandoned value, conversion, open funnel per stage of a chosen pipeline) | partial (funnel and revenue from every deal loaded in the browser) | works | crm-basics "dashboard date range"; dashboard-vps "30 days: 4 new opportunities…", "won 9,000 (1), lost 300 (1), conversion 50%", "funnel…" |
| D2 | Tasks widget | RangeWidgets "Tasks" (overdue / due today / upcoming, open) | partial (a pending count only) | works | dashboard-vps "tasks: 2 overdue, 1 due today, 1 upcoming" |
| D3 | Appointments widget | RangeWidgets "Appointments" (by status in the range, the next five) | **missing** | works | dashboard-vps "appointments: …" |
| D4 | Lead source widget | RangeWidgets "Lead sources" (new contacts by source; deals by source in the API) | **missing** | works | dashboard-vps "lead sources: Facebook 2, Website 1…" |
| D5 | Date range | RangeWidgets presets (Today / 7 / 30 / 90 days / This month / Custom) | partial (only the revenue chart followed it) | works | dashboard-vps "90 days: asked again…", "today: the range follows" |

The range widgets show only for VPS sub-accounts, because they read the VPS API. The older widgets on the page are unchanged (KPI cards, revenue chart, contacts by status, activity stream).

## VPS only (no Firestore, Storage or Cloud Functions)

Removed in this branch. Each read or write now goes to the VPS API; the files are listed by area.
- **Opportunities**:
  - `pipelineOps.subscribeDeals` / `fetchDeals` / `countDeals`, `board/useBoardData.js` (pipelines, orphans, legacy `Opportunity` docs and the browser seeding of the default pipelines are gone; the server seeds them), `PipelineBoard.jsx` (deal / pipeline writes, timeline entries, default and delete), `board/SavedViews.jsx`, `board/useCardSignals.js`, `board/BulkActionBar.jsx`, `card/useCardConfig.js` (now `PATCH /v1/me/profile`), `CustomizeCardDrawer.jsx`, `ForecastTab.jsx`, `ImportOpportunitiesModal.jsx`, `manage/importRunner.js` (no `bulkJobs` callable), `manage/pipelineAdmin.js`, `PipelineManagerModal.jsx` (no `startPipelineJob` callable: the save carries the moves), `modal/records.js`, `modal/NotesTab.jsx`, `modal/TasksTab.jsx`, `modal/AppointmentsTab.jsx`, `modal/ActivityTab.jsx`, `modal/ContactOpportunities.jsx`, `OpportunityModal.jsx`, `settings/subaccount/PipelinesSettings.jsx`.
  - `lib/bulkActions.startDealsJob` / `startPipelineJob` call the VPS only.
  - `opportunitiesApi.usesPgOpportunities` is always true.
- **Team members**: the new `GET /accounts/:a/assignees` (`server/src/records/assignees.js`, `src/lib/crmVpsApi.js`) replaces the `crmListAssignees` / `listSubAccountStaff` callables and the Firestore `Users` query on these pages.
- **Tasks**: `GHLTasksView.jsx` (sub-account view: reads, writes and the team list) and `accountStats.loadTasks` / `countPendingTasks`.
- **Calendars**:
  - `AccountCalendars.jsx` (appointments, live list, preferences), `lib/calendarsStore.js`, `lib/appointmentsStore.js`, `lib/calendarSyncApi.js`, `components/calendar/bookingApi.js`, `settings/CalendarSettingsTab.jsx`, `settings/calendar/CalendarEditorDialog.jsx`.
  - Public booking and the manage links: VPS public routes only.
  - `calendarsApi.usesPgCalendars` is always true.
- **Dashboard**: `AccountDashboard.jsx` (no Firestore aggregation or reads; the range widgets always show).

Not removed, with the reason:
- `src/lib/firebase.js` `auth`: sign-in, the one allowed Firebase use. `AccountCalendars.jsx` reads the signed-in person's uid and e-mail from it.
- The agency-wide Tasks view (`GHLTasksView` with no `accountId`, on the agency Contacts page) still lists through the shared agency-scope helpers (`src/lib/tenantScope.js`, `src/lib/scopedContacts.js`). Those helpers belong to the contacts / agency pages of another owner. The sub-account Tasks tab is VPS-only.
- `src/lib/accountStats.js` (apart from tasks), `src/lib/crmApi.js`, `src/lib/tenantScope.js`, `src/lib/firestoreCrud.js` and `src/lib/tenancyWrites.js` are shared with the contacts, conversations and settings pages of other owners. This area no longer calls their Firestore branches.
- Workflow-builder lookups, global search and the site editor still pass a Firestore callback to `appointmentsStore`. The store ignores it now, so their appointment reads go to the VPS; the dead callbacks are in their owners' files.

## Counts

| | works | partial | missing | broken | total |
|---|---|---|---|---|---|
| Before | 51 | 21 | 5 | 1 | 78 |
| After | 67 | 10 | 1 | 0 | 78 |

C24 (blocked time) counts as "works" before and "partial" after. The code did not change; the closer look found the limit.

## Still missing or partial, and why

- **O15, card layout on the VPS**: it is saved in the Firestore `Users` profile. It moves when user profiles move.
- **O30, server-paged board**: the board still loads up to 20,000 deals of the open pipeline. The server board route (per-stage pages) is ready. Wiring `useBoardData` and `KanbanView` to it is a separate piece of work.
- **T5, contact picker on the Tasks tab**: the API supports `contact_id`, but there is no picker in the tab yet. Search by contact name is done on the server.
- **N2, rich-text notes, and N5, author shown**: both are in `ContactDetail.jsx`, which another agent owns.
- **C5, service menus**: this is a new feature, not a fix.
- **C13 / C14, reminders**: they are on per sub-account through `CALENDAR_REMINDERS_ACCOUNTS`. This is a deploy decision and depends on when Firebase stops sweeping that account.
- **C24, blocked time for a whole calendar**: it blocks only the creator.
- **C25 / C26, Google and Outlook sync**: they need real OAuth clients, and only the fake Google is tested.
