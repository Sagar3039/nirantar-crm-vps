# Field sweep: list fields that are never written, 2026-11-22

## Why

The Contacts "Last Activity" column was always empty. The UI read `last_contacted`, the writers set `last_activity`, and smart lists read `last_activity_at`: three names for one field. This sweep looked for the same class of bug everywhere else. That means any list column, card, badge, stat, filter or sort that reads a field when one of these is true:
- no code path writes the field;
- it is written under a different name;
- it is written in a different format: Timestamp vs ISO string vs epoch ms, minor vs major units, an object vs a boolean, or UTC vs local day.

Display bugs found along the way were fixed too where the fix was small: a hard-coded `$` or `₹`, a UTC or New York time zone, made-up values.

The Contacts **Last Activity** column and `last_activity_at` were out of scope. A separate change handles them.

## Coverage

- **About 760 field reads checked.** Some fields are shared between areas.
  - Contacts, Companies, Tasks and Smart Lists: ~90
  - Opportunities, Forecast and Reporting: ~85
  - Campaigns, Workflows, Sites and Forms, Memberships, Reputation, AI Agents, Media, Trigger Links, Affiliates and Ads: ~150
  - Conversations, Calendars, Notifications, Audit Logs, Bulk Actions, Recordings and Team: ~150
  - Payments (invoices, estimates, transactions, subscriptions, products, coupons, links), Documents and platform billing: ~140
  - Sub-accounts, agency, platform, Launchpad and Dashboard: ~145
- **Broken or misleading: 79.** That is 65 field mismatches (wrong name, wrong format, or no writer) and 14 display bugs.
- **Fixed: 57 rows**, listed below. Row C4 hides 20 columns that no code path writes, so those columns are mitigated rather than populated.
- **Left and flagged: 22 rows**, listed under "Left as is".

Every date the app writes is an ISO string. `serverTimestamp()` is not used anywhere. So no "Invalid Date" problems from Firestore Timestamps were found. The date bugs below all come from UTC versus local calendar days.

## Fixed

**Columns:** **Reader** is the code that displays, sorts or filters the field. **Writers** is the code that stores it.

### Contacts, Companies and Tasks

| # | Field | Reader | Writers | Problem | Fix |
|---|---|---|---|---|---|
| C1 | Contact `opportunity_value`, `opportunity_stage`, `pipeline` | `src/pages/account/AccountContacts.jsx:1256-1262`; smart-list sort `src/components/contacts/AddSmartListPanel.jsx:16` | none | These columns always showed "—", and the sort did nothing. | **Server-maintained.** `functions/src/automation/opportunityJobs.js:138` `syncDealToContact` runs as `automationOnDealWrite` bookkeeping (`functions/src/automation/triggers.js:135`).<br>It sets `opportunity_value` to the sum of open deal values (major units), and `opportunity_stage` / `pipeline` from the newest open deal.<br>It recomputes from the contact's deals, so it is idempotent. It only writes fields that changed, never writes across sub-accounts, and none of these fields fire contact workflows.<br>**Backfill:** `functions/scripts/contactOpportunityBackfill.js` |
| C2 | Contact `linkedin_url` | `AccountContacts.jsx:1266` | `linkedin`: contact form, drawer, CSV import | Always "—". | The reader falls back to `linkedin`. The sort uses the same rule (`src/lib/contactListModel.js` `contactSortValue`). |
| C3 | Contact `dnd` (DND column) | `AccountContacts.jsx:1263` | `dnd_settings.*` (drawer, bulk "Do Not Disturb"). The inbox wrote a legacy `dnd` object. | `contact.dnd ? "Yes" : "No"` showed "Yes" for `{all:false}` and "No" for contacts with DND only in `dnd_settings`. | `contactDndLabel` / `contactDndChannels` in `contactListModel.js` merges `dnd_settings` over `dnd` and shows "All channels", "Email, SMS" or "No". |
| C4 | 20 contact columns that no code path writes:<br>`follow_up_date, notes_count, tasks_count, last_outbound_call, last_inbound_call, last_sms_date, last_email_date, total_calls, total_sms, total_emails, twitter, facebook, middle_name, suffix, prefix, nickname, secondary_phone, secondary_email, fax, contact_method` | `AccountContacts.jsx` column list | none | Always "—". | **Hidden from the column picker** until a writer exists: `UNTRACKED_CONTACT_COLUMNS` in `contactListModel.js`, applied at `AccountContacts.jsx:249`. See L2. |
| C5 | Deal `probability` (bulk "Create Opportunities") | `pipelineOps.dealProbability`, forecast | `AccountContacts.jsx:1111` wrote a fixed `50` | The weighted forecast used 50% instead of the stage's probability. | Now writes `null`, which means "use the stage's probability". |
| C6 | Companies "Top Industry" | `src/components/contacts/tabs/CompaniesView.jsx:202` | n/a | Showed the alphabetically first industry, not the most common one. | `topIndustry()` in `contactListModel.js`. |
| C7 | Task assignee: `assignee_id`, `assigned_to`, `owner_email`, `assignee_name` | Tasks page `src/components/contacts/tasks/GHLTasksView.jsx:280`; Manual Actions `src/components/conversations/ManualActionsView.jsx:263` | Tasks page: `assignee_id` + `assignee_name`. Contact page: `assigned_to` only. Manual Actions: `owner_email` only. Workflow step: all four. | Tasks from the contact page showed "Unassigned" on the Tasks page. Tasks page tasks showed "Unassigned" in Manual Actions. Neither could be filtered by assignee. A reassignment on the Tasks page left the stale `assigned_to`, which task reminders read first. | **Readers:** both lists use `src/lib/taskFields.js`, which reads every spelling and resolves it through the team list.<br>**Writers:** `TaskDrawer.jsx:309` also writes `assigned_to` and `owner_email`; `ManualActionsView.jsx:69` also writes the uid fields. |
| C8 | Task `due_date` | `GHLTasksView.jsx` (due today / overdue / sort / display) | Date pickers write `YYYY-MM-DD`. Manual Actions and the workflow "in N hours" step write an ISO instant. | ISO-dated tasks never matched "Due today" and displayed as `2026-11-22T03:30:00.000Z`. | `viewTask` / `taskDueDay` / `taskDueTime` convert to the local day and time. |

### Opportunities and Reporting

| # | Field | Reader | Writers | Problem | Fix |
|---|---|---|---|---|---|
| O1 | Deal `currency` (server writers) | card, list, modal, CSV: `deal.currency \|\| account` | `functions/src/lib/dealModel.js:55` `currencyFor` fell back to `"USD"`. Used by the workflow "create opportunity" step, lead ads and the public API. | A new Indian sub-account showed "$" on deals made by workflows, lead ads or the API, and "₹" on deals made by hand. | New `functions/src/lib/accountCurrency.js`: saved currency, else the country's currency, else INR. It mirrors `src/lib/localeDefaults.js`, and a parity test checks they match. |
| O2 | Report `currency` | `src/components/marketing/reporting/ReportViews.jsx:126`; agency Dashboard and Reports | `functions/src/reporting/math.js:443` and `src/components/marketing/reporting/reportData.js:485` fell back to USD. | Reports and the agency Dashboard showed "$" while the sub-account dashboard showed "₹". Mixed-currency totals were shown as "$". | Same rule on server and client. When currencies are mixed, amounts are plain numbers. |
| O3 | "Payments Collected" amount | `ReportViews.jsx:252` | `PayTransaction.amount_cents` + `currency` | `fmtCents` hard-coded "$". | `fmtCents(minor, currency)` uses `src/lib/money.js`. |
| O4 | `PayTransaction.status = "partially_refunded"` and `refunded_cents` | `math.js:388`, `reportData.js:376`; `functions/src/reporting/report.js:192` selected only some fields | `functions/src/billing/payments.js:1313` | Partly refunded payments dropped out of both "collected" and "refunded". | Partly refunded payments are now counted as paid. Refunds count `refunded_cents`. `refunded_cents` is now selected. |
| O5 | Contact `status = "unqualified"` | `functions/src/reporting/rollup.js:31`, `report.js:19` | contact forms, `contactListModel` | Left out of "Contacts by Status". | Added to both lists, with a colour. `ROLLUP_VERSION` is now 2, so roll-ups rebuild themselves. |
| O6 | Deal `monetary_value`, `stage_name`, `pipeline_name` in global search | `src/components/search/GlobalSearchModal.jsx:627,648`; `src/components/search/NavSearchBar.jsx:706,727` | Deals write `value`, `stage`, `pipeline_id`. | Search results never showed the value or pipeline, and showed "open" as the stage. | `dealSearchParts` in `searchUtils.js`, plus pipeline names from a `Pipeline` query. |
| O7 | Opportunity value in the conversation side panel | `src/components/conversations/ConversationContextPanel.jsx:971` | Deal `value` + `currency` | Hard-coded "₹". A value of 0 printed a stray "0". Legacy opportunities showed nothing. | Uses the deal's own currency, a `> 0` guard, and the `monetary_value` / `stage_name` fallbacks. |
| O8 | Deal `close_date` in "Closing next" | `src/components/pipeline/ForecastTab.jsx:505` | `"YYYY-MM-DD"` | Parsed as UTC midnight, so it showed the day before for viewers west of UTC. | `calendarDate()` in `forecastMath.js`. |
| O9 | 30-day revenue chart | `src/pages/account/AccountDashboard.jsx:228` | `won_at` | Buckets of "now minus 4 days" taken 5 days apart left 1-day gaps, so about 5 days of wins were never charted. | Contiguous whole-day buckets. |

### Marketing and Automation

| # | Field | Reader | Writers | Problem | Fix |
|---|---|---|---|---|---|
| M1 | `Campaign.ab_test.winner` | `functions/src/automation/runner.js:1079` (workflow "add to campaign") | `growth/abTest.pickWinner` writes `"A"` / `"B"` | Compared against `"b"`, so a B win still sent subject A while recording variant "B". | `abWinnerSend()` normalizes the case. |
| M2 | Email statistics sort (`openRate`, `opened`, `delivered`) | `src/components/marketing/marketingConstants.js` `sortTopPerformingEmails` | Campaign docs have `open_count`, `click_count`, `delivered_count`, `sent_count`. | The rate was always 0, so sorting did nothing. | `campaignRowMetrics()` handles both shapes. |
| M3 | `Campaign.sent_at` (agency Campaigns list) | `src/pages/Campaigns.jsx:13` | Dispatch writes `last_dispatched_at`. `sent_at` exists only on recipient docs. | The "Sent …" line never appeared. | Reads `last_dispatched_at \|\| sent_at`. |
| M4 | Campaign `type = "social"` | `Campaigns.jsx:18`; sub-account dashboard campaign count `AccountDashboard.jsx:144` | `SocialPlannerView` stores posts in Campaign | Social posts were listed and counted as email campaigns. | Filtered out. |
| M5 | Workflow "Completed" | `src/components/automation/list/workflowListModel.js:48` | `runner.js` keeps `completed_count`. `run_count` also counts failed and stopped runs. | Failed runs were counted as completed. | `completed_count ?? run_count`. |
| M6 | Workflow counters on snapshot copies | workflow list | `functions/src/snapshots.js:59` stripped only `run_count` and the `enrolled_*` counters | A workflow deployed from a snapshot showed the source's Completed, Goal and Failed numbers. | Strips `completed_count`, `failed_count`, `stopped_count`, `goal_count` and `last_run_status`, and resets them on import of older snapshots (`:699`). |
| M7 | Email statistics date (filter, trend, "Sent" column) | `src/components/marketing/EmailStatisticsView.jsx:105,223` | `last_dispatched_at` | Used the creation date, so a campaign created long ago but sent yesterday fell out of "Last 30 days". | `campaignSentAt()`. |
| M8 | Email statistics trend and "This month" | `EmailStatisticsView.jsx` | n/a | Trend points 2 or 7 days apart counted only their own day. "This month" was the last 31 days. | Each point covers its own window. "This month" is the calendar month. |
| M9 | Campaign average open and click rate | `src/components/marketing/CampaignsManagementView.jsx:246` | `delivered_count` stays 0 without SendGrid delivery events | Rates showed 0% or more than 100%. | Falls back to sent minus bounced. |
| M10 | `AIUsage.agent_id = null` (workflow AI steps) | `src/pages/account/AccountAIAgents.jsx:256,405` | `automation/actions/ai.js` | Shown as "Deleted agent". | Shown as "Workflow AI steps". |
| M11 | Trigger link click chart | `src/components/conversations/TriggerLinksView.jsx:278` | `clicked_at` (ISO) | Bars were keyed by the UTC day, clicks by the local day. In IST every click landed one bar late and today's clicks were dropped. | `localDayKey()` in `localeDefaults.js`. |
| M12 | Review `review_date` | `src/pages/account/AccountReputation.jsx:55` (and the new-review default at `:51`) | `"YYYY-MM-DD"` | UTC parse showed the previous day west of UTC. The default date was the UTC day. | `parseCalendarDay()` / `localDayKey()`. |
| M13 | Affiliate sales and commission | `src/components/marketing/AffiliateManagerView.jsx:228` + rows | Deal `value` (account currency) | Hard-coded "$", and no symbol at all on "Sales Generated". | Uses the account currency. |

### Conversations, Calendars and Notifications

| # | Field | Reader | Writers | Problem | Fix |
|---|---|---|---|---|---|
| V1 | Activity `direction` vs a title guess | `src/pages/account/Conversations.jsx:102,831` | Email, workflow and AI writers set `direction: "outbound"` with the subject as `title`. | A title containing "Received" or "Inbound" overrode an explicit direction. An outbound "Order Received" email counted as the customer's message and made the thread unread. | `activityIsInbound()` in `conversationReadModel.js`: a stored direction decides. |
| V2 | Activity `read` (Business view unread count) | `src/components/conversations/ConversationsBusinessView.jsx:102` | `read: true` is stamped only on customer messages in the recent window | Answered calls and older messages stayed unread for ever. | Uses the inbox's read model, with the same receipts. |
| V3 | "Unanswered" filter and analytics | `Conversations.jsx:1530`; `src/components/conversations/ConversationsAnalyticsView.jsx:11` | Answered inbound calls have `from: "contact"`. Notes have `from: "team"`. | Answered calls counted as awaiting a reply. Notes counted as received messages. | `messageRole()` / `from === "contact"`. |
| V4 | Appointment `status = "confirmed"` | `src/pages/account/AccountCalendars.jsx:139` | workflow step (`runner.js`) | Shown as "Scheduled". | Label added. |
| V5 | Appointment `source = "outlook"` | `AccountCalendars.jsx:40` | `calendarSync.js` | The Calendar column showed "—". | Label added (`src/components/calendar/appointmentDisplay.js`). |
| V6 | Appointment `assigned_to` (Owner) | `AccountCalendars.jsx:1384` | Contact page and deal Appointments tab wrote none. An edit wrote the editor. | The Owner column showed whoever was viewing. Editing silently assigned the appointment to the editor. | Shows the stored owner or "Unassigned". Edits keep the owner. `ContactDetail.jsx:1256` and `AppointmentsTab.jsx:86` now stamp the creator. |
| V7 | Appointment `all_day` | `AccountCalendars.jsx` month, week, day and list views | `calendar/providers.js` stores all-day events as UTC midnight | Showed 5:30 AM in IST, and the previous afternoon in the Americas. | `appointmentStart` / `appointmentTimeLabel` show "All day" on the right date. |
| V8 | Contact `facebook_page_name`, `instagram_account_username` | `src/lib/conversationChannels.js` `socialIdentity` (context panel) | none | Always read "Your connected page". | `functions/src/conversations/meta/webhook.js:171` `connectionLabel` writes them from the Meta connection, for new and existing contacts. |
| V9 | Notification times (bell and email) | `functions/src/automation/staffNotify.js:108` | ISO / date-only | UTC ("… 10:00 UTC"). Date-only due dates showed as midnight UTC. | Uses the sub-account's time zone (IST by default). Date-only values show as a date. |
| V10 | Calendar custom-schedule time zone default | `src/components/settings/calendar/CalendarEditorDialog.jsx:73` | n/a | Any browser zone outside the short list, including `Asia/Calcutta`, defaulted to America/New_York. | `defaultCalendarTimezone()`. |

### Payments, Documents and Billing

| # | Field | Reader | Writers | Problem | Fix |
|---|---|---|---|---|---|
| P1 | Contact Payments tab currency | `src/pages/account/ContactDetail.jsx:2449,2479` | `functions/src/wave/crmModel.js:306,310` dropped `currency` | Every amount showed as "$". | `currency` is returned and amounts are formatted in it. |
| P2 | Text-to-pay amounts and new-link amount | `src/components/conversations/PaymentLinkPicker.jsx` | Payments currency (`PaySettings`) | `fmtUsd`, "Amount (USD)" and `*100`. "Pay … ($49.00)" was texted for ₹49. | Uses the Payments currency (`payHub status`), `toMinor`, and the currency symbol. |
| P3 | Text-to-pay invoices (`partially_paid`, `amount_due_cents`) | `PaymentLinkPicker.jsx:42` | `payments.js` | Part-paid invoices could not be picked. The total was shown instead of the balance. | `payableInvoices` / `payItemAmount` in `src/lib/paymentDisplay.js`. |
| P4 | Legacy `Payment` `method` / `payment_method`, `paid` / `completed`, dates | `ContactDetail.jsx:2492`; `src/pages/account/AccountPayments.jsx:379` | legacy data | The two screens each read one spelling. | `paymentRecordView()`. |
| P5 | Date-only billing dates (due, expiry, credit note) | `src/components/billing/shared.jsx:27` `fmtDate` | `"YYYY-MM-DD"` | Showed the previous day west of UTC. | `parseCalendarDay()`. |
| P6 | Payments "today" (overdue flag, coupon expiry, default due date) | `AccountPayments.jsx:54` | n/a | The UTC day, which is yesterday in IST until 05:30. | `localDayKey(new Date())`. |
| P7 | Document `payment.status`, `payment.paid_at`, "paid" DocumentEvent | `src/components/documents/manage/DocumentDetailDrawer.jsx:50`; `manageModel.js` | none | After the signer paid, the drawer said "Waiting for payment" for ever. | **Server-maintained.** `functions/src/documents/paymentSync.js` runs on every PayInvoice write (`growthTriggers.js:96`), so card, webhook and manual payments are all covered. Idempotent, with a fixed event id.<br>**Backfill:** `functions/scripts/documentPaymentBackfill.js` |
| P8 | `PayInvoice.number` for document invoices (GST sellers) | invoices list, document drawer, GSTR-1 | `functions/src/documents/context.js` set `status: "sent"` directly | GST invoices were never numbered. | Marks the invoice sent through `invoiceAction("send", {email:false, sms:false})`, which issues the number (`context.js:59`). |
| P9 | `BillingInvoice.payment_method` | `src/components/billing/panels.jsx` → `describePaymentMethod` (needs `method` / `vpa` / `bank` / `label`) | `functions/src/billing/service.js:1102` wrote only `{brand, last4}` | UPI AutoPay showed "Payment method". eMandate looked like a card. | Writes `method`, `brand`, `last4`, `vpa`, `bank` and `label`. Existing invoices keep the old shape. |

### Agency and Platform

| # | Field | Reader | Writers | Problem | Fix |
|---|---|---|---|---|---|
| A1 | Activity `type` (Launchpad "Conversations" count and "Send a message" step) | `src/pages/account/Launchpad.jsx:287` | `whatsapp`, `live_chat`, `facebook`, `instagram`, `voicemail`, `sms`, `email`, `call` | The query asked for `voice` and `message`, which nothing writes. A WhatsApp-only account never completed the step. | `CONVERSATION_ACTIVITY_TYPES` in `conversationChannels.js`. |
| A2 | Launchpad "Tasks" | `Launchpad.jsx:289` | Completed tasks keep `type: "task"` | Counted completed tasks. | `status == "pending"`. |
| A3 | SubAccount `phone` (Launchpad business-profile step) | `Launchpad.jsx:333` | `phone` | Read `phone_number`, which is never written. | Reads `phone`. |
| A4 | Activity category in both dashboards | `AccountDashboard.jsx:335`; `src/pages/Dashboard.jsx:360` | as in A1 | WhatsApp, chat and social messages were listed under "Tasks". | Every messaging type is now under "Calls & SMS". |
| A5 | SubAccount `lifecycle_status` vs `status` | `src/pages/platform/PlatformSubAccounts.jsx:30` | Resume and undo write `lifecycle_status: "active"` | Suspended and trial accounts showed "Active" after a pause and resume. | `subAccountLifecycle()` in `src/lib/subAccountScope.js`. |
| A6 | Platform "Active" sub-accounts | `src/pages/platform/PlatformDashboard.jsx:56` | `lifecycle_status` "paused" / "pending_deletion" | Paused and scheduled-for-deletion accounts were counted as active. | `isActiveSubAccount()`. |
| A7 | Agency Dashboard "Pipeline Review" | `Dashboard.jsx:856` | none | A made-up "Today, 2:00 – 4:00 PM" slot. | Removed. |
| A8 | Audit log actor | `src/components/settings/agency/AuditLogTable.jsx:148` | `actor_uid` without an email | Showed a raw uid. | "Team member", with the uid in a tooltip. |

## After merging main (2026-11-22)

Parallel sweeps on main fixed some of the same rows; the merge keeps one implementation each:

- **O1 (deal currency):** main's `dealModel.currencyFor` (saved, country, time-zone country, INR) is the single rule. `functions/src/lib/accountCurrency.js` now just re-exports it for the reports, so there is one country table on the server.
- **M5 (workflow Completed):** main's `completedCount()` (completed_count, else run_count minus failed) replaces this branch's version.
- **V10 (calendar default zone):** main's fix (sub-account zone, else viewer, else IST) replaces this branch's.
- **V7 (all-day):** main's `whenLabel` provides the "All day" label in the calendar views; this branch's `appointmentStart` still buckets all-day events on their own date.
- **C1 / L1:** the Deal trigger's bookkeeping now runs both main's last-activity stamp and this branch's opportunity-columns sync. L1 (Last Activity) is fixed on main; the Contacts default columns use main's `last_activity_at`.
- **L9 (Team permission keys):** addressed by the Team permissions change on main.

## Left as is (flagged)

| # | Field / area | Reader | Problem | Why left / next step |
|---|---|---|---|---|
| L1 | Contact `last_contacted` / `last_activity` / `last_activity_at` | Contacts "Last Activity" column, smart lists | Three names for one field. | Handled by the parallel "Last Activity" change. |
| L2 | Activity-derived contact columns (`total_calls`, `last_sms_date`, `notes_count`, …) | Contacts table (now hidden, C4) | No writer. | Needs a server-maintained per-channel summary on Activity writes. That is the same trigger work as `last_activity_at`, so extend that trigger, then remove the keys from `UNTRACKED_CONTACT_COLUMNS`. |
| L3 | Document → invoice currency and GST | `documents/context.js` `createInvoice` | The invoice takes the PaySettings currency and re-taxes at the default GST rate, so its total can differ from the document's. | Needs a decision on currency and tax precedence. |
| L4 | Payments stat cards (`gross_cents`, `mrr_cents`, …) | `AccountPayments.jsx` | Totals add up every currency and label them in the settings currency. | Server change: group by currency. |
| L5 | AIUsage (limit 2000) and TriggerLinkClick (limit 1000) reads without `orderBy` | `AccountAIAgents.jsx`, `TriggerLinksView.jsx` | Above the limit, an arbitrary set of documents is read. | Needs composite indexes (`sub_account_id` + date) and a rules / index run. |
| L6 | SubAccount `status: "trial"` goes stale | `src/pages/SubAccounts.jsx` (Trialing), platform list | Only written once, at SaaS signup. | Needs a server stamp (for example `billing_status`) from `syncSaasSubscriptionStatus`. |
| L7 | SubAccount `plan` as "paid tier" | `SubAccounts.jsx` "Pro & Enterprise" stat | A hand-set dropdown, not the billing plan. | Relabel the stat or read BillingAccount. |
| L8 | Sub-accounts list capped at 150 before stats | `SubAccounts.jsx:181` | Stats are wrong above 150 accounts (platform admin). | Paging change. |
| L9 | Team page permission keys | `src/pages/Team.jsx` writes `permissions.contacts.delete`, …; gates read `delete_contacts`, … | Most toggles have no effect on the client and server gates. | Outside the display-bug class, and security-relevant. Needs its own change with rules tests. **Worth prioritising.** |
| L10 | Reselling prices and usage | `src/pages/Reselling.jsx` (`fmtUsd`, `fmtMicros`) | Hard-coded USD where SaaS plans may bill in INR. | Needs the SaaS plan's currency threaded through. |
| L11 | `won_at` / `lost_at` on migrated and imported deals | forecast, reports | Count as closed on the migration or import day. | Legacy and import only. Needs import columns and a migration date mapping. |
| L12 | Stage history Activity from non-board moves | Forecast time-in-stage | Bulk, workflow and API moves log nothing, or log without ids. | Logging change in several writers. |
| L13 | Deal `created_by_name` | `src/components/pipeline/modal/ActivityTab.jsx:46` | Never written, so the "By …" text is blank. | Low impact. Look up `created_by` in the team list. |
| L14 | Activity `type: "voicemail"` | inbox types | A rare fallback writer. The inbox does not show it (it now counts on the Launchpad). | Low impact. |
| L15 | Portal offer `price` fallback (minor vs major units) | `src/pages/portal/portalModel.js` | Unreachable: the server always sends `price_label`. | Low impact. |
| L16 | Ad Manager spend and budget "$" | `src/components/marketing/AdManagerView.jsx` | The ad platform's currency is not stored. | Needs an ad-account currency field. |
| L17 | Platform usage simulator | `AgencyBilling.jsx` `fmtMicros` | Defaults to USD. | Platform-admin only. |
| L18 | Launchpad `phone_number` / `twilio_phone_number` fallbacks | `Launchpad.jsx` | Dead fallbacks. Real numbers come from the callable. | Harmless. |
| L19 | Document `last_event_at` | `manageModel.js:117` | Never written; `updated_at` covers it. | Harmless. |
| L20 | Bulk-messaging default name | `functions/src/bulkMessaging.js` | Uses the server's UTC date. | Low impact. |
| L21 | Server-written deals saved with `currency: "USD"` before O1 | deals | Existing deals keep USD. They may be genuinely USD. | No automatic rewrite. Review per account if needed. |
| L22 | Accounts with no currency and no country | UI vs server | The UI falls back to the viewer's country; the server and reports fall back to INR. | Set Business Profile > currency. Low impact. |

## Backfills and rollout

1. **Contact opportunity columns.** Deploy functions first, then run:
   - `node functions/scripts/contactOpportunityBackfill.js` for a dry run;
   - add `--apply` (optionally `--account=<id>`) to write.

   It is safe to re-run: it recomputes and writes only differences.
2. **Document payments paid before this release.** `node functions/scripts/documentPaymentBackfill.js` does a dry run; add `--apply` to write.
3. **Report roll-ups.** `ROLLUP_VERSION` 1 → 2 makes every account rebuild on its next report open. To rebuild ahead of time, run `functions/scripts/reportRollupBackfill.js --apply`.
4. **No backfill needed** for:
   - Meta page names: filled on the contact's next message.
   - Appointment owners: older contact-page appointments now show "Unassigned".
   - `BillingInvoice.payment_method`: only new charges get the richer shape.

No Cloud Function, rule or index was added. The new server work rides on the existing `automationOnDealWrite` and `automationOnPayInvoice` triggers.

## Tests

- `tests/field-sweep.test.js` (registered in `tests/run-tests.js`): contact columns, task fields, search parts, report currency and payments, server/client currency parity, calendar days, campaign metrics, workflow counters, the inbound rule, appointment display, payment display, and sub-account lifecycle. It passes under `TZ=America/Los_Angeles`, `TZ=Asia/Kolkata` and `TZ=Pacific/Auckland`.
- `functions/test/field-sweep.test.js`:
  - Deal → Contact summary: summary maths, idempotency, tenant safety, contact moves.
  - Both backfill scripts: dry run, apply, and re-run.
  - Currency defaults, sales report refunds, the unqualified roll-up, notification time zones, snapshot counter stripping, Meta labels, the A/B winner, and document payment sync.
- Updated existing tests:
  - `functions/test/meta-channel.test.js`: Page and account names.
  - `functions/test/crm-model.test.js`: payments currency.
  - `functions/test/agency-api.test.js`: the INR default.
  - `functions/test/automation-triggers.test.js`: stub.
  - `tests/report-server-parity.test.js`: unqualified status.
