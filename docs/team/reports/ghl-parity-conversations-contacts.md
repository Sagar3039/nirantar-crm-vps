# GoHighLevel parity: Conversations and Contacts (live audit, 10 Dec 2026)

**GHL**: agency PAS Digital Technologies, sub-account "Best Franchise Options, LLC" (`W0S4OuzJIHGeU8DTwdC3`), in the owner's Chrome.
It was checked strictly read-only: menus, dropdowns and dialogs were opened, read, then cancelled or closed. Nothing was sent, saved, starred, marked read, deleted or imported.

One slip to know about: closing GHL's emoji picker with Escape put one emoji into the SMS draft. It was removed with GHL's own "Clear Composer" button, and nothing was sent.

**Ours**: sub-account "Testing" (`nRfdfjqM3WvMGV0DmONY`) on srv2214325.hstgr.cloud, at main `5a7e9a26`. Only menus and dialogs were opened. No records were created, so there is nothing to clean up.

**Scope.** The Conversations contact panel and its right-rail panels (Associations, Opportunities, Tasks, Notes, Appointments, Documents, Payments, Agent logs) are out of scope. Two other agents are building them.

**Columns:**
- **Ours**: **same**, **different** (with how) or **missing**.
- **Sev**:
  - **High**: a daily-use workflow.
  - **Med**: expected, but used less often.
  - **Low**: polish.

**Baseline.** This audit started from `docs/audit/GHL_COMPARE_*_2026-11-23.md`, re-checked live. Many earlier "MISSING" rows have been fixed since: the filter drawer, sort, CC/BCC, @mention, message filter chips, the payment link and the full emoji set.

---

## Conversations

### 1. Conversations: inbox, thread and composer

#### 1a. Inbox panel (left rail and views)

| Area | GHL control | What GHL does | Ours | Sev |
|---|---|---|---|---|
| Rail | "Expand Inbox Panel" / collapse | The icon rail expands into a labelled panel and collapses back to icons. | **different**: icon rail with tooltips only (All Messages, Assigned to Me, Unassigned, Awaiting Reply, Internal Notes). There is no labelled panel. | Low |
| Rail | "New conversation" | Opens a chooser: **Message Contacts** (Single Contact Conversation or Group Conversation, then a contact search showing name, email and phone) or **Message Teammates**. | **different**: "New Conversation" opens a contact picker (first 50 matches). No group conversation and no "Message Teammates". | Med |
| Rail | "Import" | Opens the Import data page: Import from HubSpot (Connect HubSpot) and an Import history table (Date / Source / Status filters; Source, Imported by, Status, Objects, Records, Errors, Started, Completed, Actions). | **missing** (we have "Export conversations to CSV" instead) | Low |
| Rail | "Search" box in the panel | Searches conversations. | **same**: "Search conversations" in the list header. | - |
| Rail | My inbox › "All" | | **same** ("All Messages") | - |
| Rail | My inbox › "Assigned to me" | | **same** | - |
| Rail | My inbox › "Followed by me" | Shows conversations whose contact the user follows. | **missing**. Followers are stored (right panel "Followers"), but no view or filter uses them. | Med |
| Rail | "Team inbox" | The default view: every conversation the team can see. | **different**: our "All Messages" covers it. We also have "Unassigned", "Awaiting Reply" and "Internal Notes", which GHL lacks. | - |
| Rail | "Internal chat" | Teammate-to-teammate chat with Unread / All tabs, "All Caught Up!" and "View All Internal chat Conversations". | **missing** | Med |
| Rail | Views › "Create view" | A side panel with the view name ("New View"), the same Filter Type / Is / Value rows with AND / OR, and Clear / Cancel / "Create view". Saved views are listed under Views. | **missing** (no saved inbox views) | Med |

#### 1b. List header, tabs, rows and bulk actions

| Area | GHL control | What GHL does | Ours | Sev |
|---|---|---|---|---|
| Header | "Filter conversations" drawer | Filter Type ▸ Is ▸ Value, AND / OR between rows, Clear, Cancel, Apply. **Types**: Assigned, Follower, Mention, Last Message Direction, Last Outbound Message Type, Last Message Channel, Tag, SLA (disabled until SLA is set). | **different**: our drawer has Filter type / Is / Value, "Add filter", Clear, Cancel, Apply. **Types**: Assigned, Tag, Mention, Last Message Channel, Last Message Direction, Contact Type, Source, DND, Last Message Date, Contact Created. Missing **Follower**, **Last Outbound Message Type** and SLA. No AND / OR choice is shown. | Med |
| Header | "Sort conversations" | Latest - All Messages, Oldest - All Messages, Latest - Manual Messages, Oldest - Manual Messages, Longest SLA Overdue, Next SLA Target (the SLA sorts are disabled until set). | **different**: Latest / Oldest / Unread. No "Manual Messages" sorts (newest or oldest message *sent by a person*, ignoring automations). | Med |
| Header | Channel | (inside the filter) | **extra**: an "All channels" select (SMS / WhatsApp / Email / Chat / Facebook / Instagram) | - |
| Header | - | - | **extra**: "Group by Question" | - |
| Tabs | "Unread" (count) / "All" / "Recent" / "Starred" | | **same** (Unread n / All / Recent / Starred) | - |
| Rows | "Select all", row checkbox, "Star Conversation" | | **same**. We also have "Mark All as Read". | - |
| Bulk | "Actions" menu (shows after ticking a row) | Mark as read, Mark as unread, Add star, Remove star, Delete conversations. | **same, plus more**: Mark as Read, Mark as Unread, Send SMS, Send Email, Add to Workflow, Add Tag, Assign Staff, Star Selected, Export CSV, Delete Threads. There is no "Remove star". | Low |

#### 1c. Thread header and messages

| Area | GHL control | What GHL does | Ours | Sev |
|---|---|---|---|---|
| Thread tabs | "Conversations" / "Activity" | **Activity** shows a timeline of page visits, form submissions, appointments and calls. It has Duration (Any time), Activity (All) and Users (All) filters, a sort toggle, Refresh, and a "First attribution source" footer. | **missing**: there is no Activity tab in the thread (a message menu item "View in Activity" exists). | Med |
| Header | "Filter messages" dropdown | All / Conversations / Activities, a search box, then SMS, Call, WhatsApp, Email, Internal Comment, Contacts, Appointments, Opportunities, Payments, Invoice, AI Action Logs, SLA, WhatsApp Permission. | **different**: chips All / SMS / Email / WhatsApp / Notes / Calls. No Activities group (Contacts, Appointments, Opportunities, Payments, Invoice, AI logs) and no search. | Med |
| Header | "Call: +1…" | Rings the number from the browser dialer. | **same** ("Call") | - |
| Header | "Add to Favorites" (star) | | **same** | - |
| Header | "Mark as read" / unread toggle | | **same** ("Mark as read") | - |
| Header | "Delete Conversation" | | **same** | - |
| Header | - | - | **extra**: Open contact record, Add Business, Hide details panel | - |
| Message | "Message menu" (⋮) | Details | **same, plus more**: Message Info, Copy Text, Reply, View in Activity | - |
| Thread | Date separators ("Feb 13, 2025", "Mar 10, 2025") | | **different**: "Session 01: Dec 3, 2026". It still reads as sessions, not plain dates. | Low |

#### 1d. Composer

| Area | GHL control | What GHL does | Ours | Sev |
|---|---|---|---|---|
| Composer | Collapsed one-line "Type a message" | Grows into the full composer on focus. Minimize and expand (fullscreen) buttons. | **different**: always open. Has Minimize composer and Maximize height. | Low |
| Channel | Channel dropdown | SMS / WhatsApp / Email, plus Internal Comment as a separate tab. | **same** (SMS / WhatsApp / Email / Internal Note tabs) | - |
| SMS | From / To | A from-number picker ("Please select a from number" when none is set) and the To number. | **same** (the From number shows "Last used with this contact") | - |
| SMS | "Chars: n \| Segs: n" | | **same** ("0 chars · 0 segments") | - |
| Toolbar | "Insert Emoji" | Full picker: categories, search, skin tone. | **same** (full picker now) | - |
| Toolbar | "Attach File" | Menu: Upload from System / Media Storage. | **different**: one paperclip, "Attach file". Not checked whether Media Storage is offered. | Low |
| Toolbar | "Snippets" | A searchable snippet list inside the composer. | **same** ("Insert snippet") | - |
| Toolbar | "Trigger Links" | Lists trigger links to insert ("No trigger links available" when there are none). | **same** ("Insert a quick link") | - |
| Toolbar | "Custom Values" | Search plus categories: Contact, Company, User, Message, Account, Right now, Client Portal Contact (each with sub-fields). | **different**: "Insert merge field" shows 6 fields (First Name, Last Name, Full Name, Phone, Email, User Name), with no search, categories, custom fields, company / account / date values or custom values. | **High** |
| Toolbar | "Request Payment" | An invoice builder: product rows (Select Product, price, currency, + / delete), Add Discount, Add Tax, Amount Due, Invoice Due Date, Test / Live, Preview, "Copy link and mark as sent". | **different**: "Insert payment link" picks an Existing link or creates a New Link (a link only; no invoice, discount, tax or due date). | Med |
| Toolbar | "Clear Composer" | | **same** ("Clear message") | - |
| Toolbar | - | - | **extra**: AI assist, a spelling check, and AI Suggest Replies / Draft Reply / Analyse above the composer | - |
| Send | "Enter key behavior" | Menu: "Enter sends a message" / "Enter adds a new line" (tip: Shift+Enter always adds a line). | **missing** (no setting) | Low |
| Send | Send split button | Send / Send Later | **same** (Send Now / Schedule Send…) | - |
| Email | From | A From chip (the user's email) plus an editable **From Name**. | **different**: a fixed "Workspace email no-reply@inasuitcase.com". The From address and From Name cannot be chosen. | **High** |
| Email | To, CC, BCC | | **same** (To plus a "CC / BCC" button) | - |
| Email | Subject | | **same** (plus AI subject assist) | - |
| Email | "Formatting options" (Aa) | A rich-text toolbar: font, size, colour, highlight, bold, italic, underline, strike, bullet and number lists, align, paragraph style, line height, more. | **missing**: plain text body | **High** |
| Email | "Insert Link", "Add Image" | | **missing** | Med |
| Email | "Discard draft and close composer" (trash) | | **missing** (only Clear) | Low |
| Internal | "Internal Comment" | Yellow box: "@ to tag users, Internal comment - visible only to your team." Emoji and Clear only. | **same** (Internal Note, "Type @ to mention a teammate", "Add Note"). Our note mode still shows the attach, payment-link, merge and snippet buttons, which a note does not need. | Low |

#### 1e. Bugs seen while auditing

| # | Bug | Where | Sev |
|---|---|---|---|
| C-B1 | The Owner dropdown in the right panel lists "Sagar Karmakar" twice (Unassigned / Sagar Karmakar / Sanatan Jana / Sagar Karmakar). | Conversations › Details › Owner | Med |
| C-B2 | The merge-field picker previews some fields with the contact's value and others as a raw token ("{{contact.last_na…", "{{contact.email}}") when the value is empty. Empty values should show as empty, not as the token. | Composer › Insert merge field | Low |
| C-B3 | Our top bar shows "Agency View / All client accounts" while the page is a sub-account's conversations (`/account/nRfdf…/conversations`). | Header switcher | Med |

---

### 2. Conversations: the other tabs

| Area | GHL control | What GHL does | Ours | Sev |
|---|---|---|---|---|
| Tabs | Conversations / Manual Actions / Snippets / Trigger Links / Analytics / Settings | | **same, plus "Business"** (our tab is called "Inbox") | - |
| Manual Actions | Type select "Workflows", "Select Workflow", "Select Assignee" | Filters the queue. | **same** (All Workflows / All Assignees) | - |
| Manual Actions | Table: Contacts / Workflow / Assigned To / Type / Status / Date Added, row checkboxes, Previous / Next | | **same** (Showing x–y of n, Page n of n) | - |
| Manual Actions | "Let's Start" | Works through the queue one task at a time (call or SMS, then the next). | **missing**. We have "New Manual Action", which GHL lacks. | Med |
| Manual Actions | Empty state "Good Work! You have no pending tasks" | | **same** in meaning ("No pending manual actions") | - |
| Snippets | "New Folder", "New Snippet" ▸ Add Text Snippet / Add Email Snippet | | **same** ("Create Folder", "Create Snippet ▾") | - |
| Snippets | All Snippets / Folders tabs, Search, table Name / Body / Folder / Type (filter) / Date Updated, Rows per page | | **same** | - |
| Snippets | Row menu: Move to Folder / Edit Snippet / Duplicate Snippet / Delete Snippet | | **same, plus "Copy Content"** | - |
| Trigger Links | "New Folder" and the "Folders" tab | Folders for trigger links. | **missing** | Low |
| Trigger Links | "Add Link" dialog: Name\*, Link URL\* with a **custom-value tag button** (merge fields inside the URL), **Add to Folder** | | **different**: Name\* and Destination URL\* only. No custom values in the URL and no folder. | Med |
| Trigger Links | Link / Analyze tabs, Search, table Name / Link URL / Link Key / Folder / Date Updated (sortable), Rows per page | | **different**: Links / Analyze tabs and Search. Not compared with rows (the Testing account has no links). There is no rows-per-page select, only pages. | Low |
| Analytics | "SLA performance › SLA overview" | Response times and SLA met / breached ("Turn on SLA settings" when off). | **different**: volume cards (Messages Sent / Received, Active Conversations, Awaiting Your Reply, Last 7 Days, Total Contacts) and Most Active Contacts. No SLA or response-time view. | Med |
| Settings | "SLA Settings" toggle › "Set SLA" | **Options:** Common SLA or Channel Specific SLA; targets "SLA Due Soon" and "SLA Overdue" (number + Mins / Hours); whether workflow messages count as a reply (all / none / selected workflows); whether AI agent replies count; who can dismiss an SLA (All users / Admins only); Save. Also drives the SLA filter and sorts in the inbox. | **missing** (ours: Default Sending Number and "Mark conversations as read when I open them") | Med |

Note for the GHL owner: opening "Set SLA" switched GHL's SLA toggle on in the page. It was switched back off at once without pressing Save, and the page again shows "No SLA are set".

---

## Contacts (verified)

These sections settle the rows marked "Check" in the lead's Contacts file: sort by any field, unsaved changes, columns, bulk Manage opportunities, the Bulk Actions log, Tasks quick tabs, email verification status and Activity filters. The Add Contact form and the Companies CSV import were not checked.

### 3. Contacts: list, smart lists, toolbar and bulk actions

GHL: "Best Franchise Options" (4,475 contacts). Ours: "Testing" (62 contacts).

| Area | GHL control | What GHL does | Ours | Sev |
|---|---|---|---|---|
| Tabs | Smart Lists / Bulk Actions / Custom Fields / Tasks / Companies | | **same, plus** Duplicates and Recycle Bin as tabs (GHL has these in the ⋮ menu) | - |
| Header | "Add contact" icon, **"AI campaign"**, Import, ⋮ | | **different**: Add Contact and Import are the same. **"AI campaign" is missing** (in the header and as a bulk action). ⋮ menu: see the next row. | Med |
| Header ⋮ | Export / Restore / Manage smart lists / Manage duplicates / Smart lists settings / Contact settings | | **different**: ours has Export All Contacts / Upload CSV Directly / Manage Custom Fields / Refresh List. Restore, Duplicates and Manage Lists are reachable as tabs or links. **No "Contact settings"** (see the next row). | Low |
| Contact settings | Settings › Objects › Contact: rename the object (singular/plural); **"Prevent duplicate contacts"** with Match by / Then by; **"Auto-save contact fields"**; tabs Associations / **Customize fields for add Contact** / **Customize contact detail view** | | **missing** as one place. There is no auto-save toggle, no choice of duplicate match fields, and no customising of the add-contact form or the detail layout. | Med |
| Smart list tabs | Tabs for every list, with **"22 More ▾"** overflow and "+ Add" | | **same** (preset tabs Leads / Customers / Prospects / Churned plus saved lists, "+ New List") | - |
| Smart list tab menu | ⋮ on each tab: Rename / **Mark as default** / Clone / **Export** / **Share permissions** / Delete smart list | | **different**: tabs have no menu. Manage Lists rows offer open / edit / duplicate / delete. **No "Mark as default" and no per-list Export.** Sharing is the "Who can see this list" field in the form. | Med |
| Add smart list | Drawer: name, Filters, Sort by, Fields (columns), Duplicate / Export / Sharing / Delete | | **same, and richer**: name, live "Matching contacts" count, who can see it, "Tag everyone in this list", condition groups with all/any, sort order, columns | - |
| Filters | Drawer with search. **Contact information** (Age, Business name, City, Contact source/type, Country, Created, Created by, DOB, Email, **Email status**, **Facebook / Google / Instagram / TikTok IDs**, First/Full/Last name, **Followers**, **Last email clicked / opened date**, Last updated by, Owner, Phone, Postal code, **Primary Company**, Source type, State, Street, Tag, Timezone, Website, **WhatsApp status**, **Wildcard name**); **DND** (all 8 channels including FB / GMB / Inbound); **Contact activity** (Import, Last activity, Last activity type, **Last appointment**, Updated, **Workflow active / finished**); **Opportunity** (**pipeline, stage, status**); **Client portal**, **Groups / Offer / Product**; **Attribution** (**17 UTM / click-ID / first / last attribution fields**); custom fields | | **different**: contact info (24), DND (5), activity (4), custom-field groups, plus Job Title and Lead Score, with explicit all/any groups. **Missing:** Email status, social IDs, Followers, Last email clicked/opened, Primary Company, WhatsApp status, Wildcard name, FB / GMB / Inbound DND, **Last appointment**, **Workflow active/finished**, **Opportunity pipeline / stage / status**, Client portal / Groups / Offer / Product, **all Attribution / UTM fields** | **High** |
| Sort | "Sort by Select field" (any field) with ↑/↓ and Clear; sortable column headers | | **different**: 7 presets (Newest / Oldest, Name A–Z / Z–A, Business A–Z, Recent / Least recent activity). Cannot sort by any field or custom field. | Med |
| Columns | "Manage fields" drawer: drag to reorder, groups Contact / General info / Contact activity, "Add custom field", Apply (36 fields) | | **different**: checklist with search and "Reset to Default" (32 fields). No drag to reorder seen, and no "Add custom field" link. | Low |
| Saved view | "Unsaved changes ▾" (save the column, sort or filter change to the list) | | **missing**: changes to the All list are not saved as a view | Low |
| Search, count, pagination | Search contacts, "4,475 Contacts" chip, rows per page, Prev / page / Next | | **same** ("62 contacts", Rows per page, Page n of n) | - |
| Bulk bar | Selected: n, **Select all: N**, Export, Trigger automation, Send email, Add tags, Delete, Start AI campaign, More | | **same** (n selected, Select All 62, Clear, Send Email, Add Tags, Add to Workflow, Export, More, Delete). No "Start AI campaign". | - |
| Bulk More | Send SMS / Send email / Send WhatsApp / Request reviews / **Start AI campaign** / Manage companies / Manage opportunities / Trigger automation / Add tags / Remove tags / Export / Merge / Verify email addresses / Delete | | **same, plus** "Tag by Field Value". **Missing "Start AI campaign"**. Companies and opportunities: see the next two rows. | Med |
| Bulk › Manage opportunities | "Add/update opportunity": **Action name** (shown in the Bulk Actions report), Pipeline\*, Stage\*, **"+ Add fields"** (set any opportunity field), runs over time | | **different**: "Create Opportunities" with Pipeline, Stage and Value only. It **cannot update** existing deals, has no action name in the bulk log, and cannot set other fields. | Med |
| Bulk › Manage companies | Add or remove a company association | | **different**: "Set Company" only. Remove was not seen. | Low |
| Import | Page "Import data": **Import records from CSV** / **Import from HubSpot**, and an **Import history** table (Date / Source / Status filters, imported by, objects, records, errors, start / end) | | **different**: a 4-step wizard (Start › Upload › Map › Verify) for Contacts. Opportunities are imported from Opportunities; Companies are "Disabled until eligible". **No HubSpot import, and no import history on the page** (a link goes to Bulk Actions). | Low |

---

### 4. Contacts: Bulk Actions, Tasks, Companies, Restore and the contact detail page

The right-rail panels (Associations, Opportunities, Tasks, Notes, Appointments, Documents, Payments, Agent logs) are excluded: two agents are already building them.

| Area | GHL control | What GHL does | Ours | Sev |
|---|---|---|---|---|
| Bulk Actions | Date from/to, All statuses, All actions; table Action label / Operation / Status / User / Created / Completed / Statistics / Actions | | **same, and richer** (search, type, status, user, dates, progress bars, duration, "Live") | - |
| Tasks | All / Due today / Overdue / Upcoming / + List; Assignee / Status / Due Date / Filters / Sort; search; Manage fields; table; Add Task | | **same** (+ New List, Columns, ⋯) | - |
| Tasks › New task | Title\*, rich-text description (0/2000), due date and time, "Setup recurring tasks", Assign to, Associated objects, Save and add another | | **same** (Repeat Task, AI assist in the description) | - |
| Tasks | Assignee column | Shows the user's name | **bug C-B4**: shows a login / email-like id ("sagarkarmakar3.1…", "sagarkarmakar10…"), not the user's name | Med |
| Companies | Import, Add Company, **+ List (saved lists)**, **Filters**, **Sort**, Search, **Manage fields**, **row checkboxes (bulk)**, 11+ columns | | **different**: stat cards, Table/Cards, Import, Export, Add Company, search, row view/edit/delete. **Missing: Filters, Sort, saved lists, column chooser, bulk select** | Med |
| Restore | ⋮ › Restore: Name / Email / Phone / Deleted on, multi-select **Restore** | | **same** (Recycle Bin: 30 days, restore single, Empty Recycle Bin) | - |
| Restore | Deleted by | | **bug C-B5**: the "Deleted by" column shows a raw user id ("8yTI6eW2e1T0wZI353VM0tDDk763"), not a name | Med |
| Detail header | ← Contact Details, **1/4475 ‹ ›**, avatar, name, delete | | **same** (11/62 ‹ ›, star, delete, hide panel, Email / Text / Call, Lead badge) | - |
| Detail, left panel | Owner, Followers, Tags | | **same** | - |
| Detail, left panel tabs | **All fields / DND / Actions** | **All fields:** search fields and folders, with folders Contact, General info, etc. **DND:** DND All Channels, OR Email / Text Messages / Calls & voicemail / **Inbound Calls and SMS**. **Actions:** **Opportunities (+ Add)**, **Workflows**, **Client portal**. | **different**: one scrolling panel with search, Contact, Business and Address, Additional Info, Do Not Disturb, Consent history (extra), Save Changes. Workflows, Documents, Payments and Associations are tabs in the middle. **No "Client portal" section**, and **no per-contact "Inbound Calls and SMS" DND** was seen. | Low |
| Detail, email field | "Email is Not verified, you can **Verify here**", "Exclude from email verification" | | **different**: shows "Not verified". No verify-now link or exclude box was seen. | Low |
| Detail, save | Optional "Auto-save contact fields" (setting) | | **different**: an explicit "Save Changes" only | Low |
| Detail, centre | **Conversations / Activity** tabs, "Customize" | | **different**: tabs Activity / Conversation / Tasks / Notes / Appointments / Workflows / Documents / Payments / Associations | - |
| Detail, Activity | Filters **Duration** (any time…), **Activity** type, **Users**, sort ↓, Refresh; "First attribution source" footer; page visits, forms, appointments, calls | | **different**: "Show: All Events" filter and AI Summary (extra). **No duration or user filters, and no attribution footer.** | Med |
| Detail, Customize | "Customize contact detail view": up to 5 custom layouts per set of users, "Manage all users"; "Customize fields for add Contact" | | **missing** | Med |
| Detail, footer | Created by / Created on, **Audit logs** | | **same** | - |

---

## 5. Top 30 gaps, ranked

The ranking weighs daily use first, then how far ours is from GHL. "§" is the section above where the gap is described.

| # | Gap | § | Sev |
|---|---|---|---|
| 1 | Email composer has no rich-text formatting (bold, lists, links, font, colour); the body is plain text | 1d | High |
| 2 | Email "From" address and From Name cannot be chosen (fixed no-reply@inasuitcase.com) | 1d | High |
| 3 | Custom values / merge fields: only 6 fields; GHL has search and Contact / Company / User / Message / Account / Right now / Client portal categories, including custom fields | 1d | High |
| 4 | Contact list Filters: no Opportunity pipeline/stage/status, Workflow active/finished, Last appointment | 3 | High |
| 5 | Contact list Filters: no Attribution / UTM fields (17), Email status, Last email opened/clicked, Followers, Primary Company | 3 | High |
| 6 | Conversation Activity tab (page visits, forms, attribution) missing in the inbox thread; on the contact page it has no Duration / User filters or attribution footer | 1c, 4 | Med |
| 7 | SLA: Settings › Set SLA, inbox SLA filter and sorts, Analytics SLA overview, all missing | 1b, 2 | Med |
| 8 | Inbox saved Views ("Create view") | 1a | Med |
| 9 | Internal chat between teammates (Message Teammates) | 1a | Med |
| 10 | "Followed by me" inbox view, and Follower filter | 1a, 1b | Med |
| 11 | Contact Sort is limited to 7 presets; GHL sorts by any field ↑↓ | 3 | Med |
| 12 | Request Payment is not an invoice builder (items, discount, tax, due date, preview) | 1d | Med |
| 13 | Email composer: Insert Link and Add Image | 1d | Med |
| 14 | Thread message filter lacks the "Activities" types (appointments, opportunities, payments, invoices, AI logs…) | 1c | Med |
| 15 | Bulk "Manage opportunities" cannot update existing deals or set other fields, and has no action name | 3 | Med |
| 16 | "AI campaign" (header and bulk) missing | 3 | Med |
| 17 | Companies list: no Filters, Sort, saved lists, column chooser or bulk select | 4 | Med |
| 18 | Contact settings page: duplicate match fields, auto-save, customise add-contact form | 3 | Med |
| 19 | Customize contact detail view (custom layouts per user) | 4 | Med |
| 20 | Smart list tab menu: Mark as default and per-list Export | 3 | Med |
| 21 | Manual Actions "Let's Start" (work the queue one task at a time) | 2 | Med |
| 22 | Trigger Links: custom values inside the URL, and folders | 2 | Med |
| 23 | Inbox filter: Last Outbound Message Type and an AND/OR choice; sorts "Latest/Oldest – Manual Messages" | 1b | Med |
| 24 | Bugs C-B4 and C-B5: user ids or logins shown instead of names (Tasks assignee, Recycle Bin "Deleted by") | 4 | Med |
| 25 | Bug C-B1: Owner dropdown lists the same user twice | 1e | Med |
| 26 | Bug C-B3: top bar shows "Agency View / All client accounts" inside a sub-account | 1e | Med |
| 27 | New conversation: group message / teammate options | 1a | Med |
| 28 | Contact detail: Client portal section, "Verify here" for email, Inbound DND | 4 | Low |
| 29 | Import: HubSpot import and an import history on the page | 3 | Low |
| 30 | Columns: drag to reorder, "Add custom field", save the view ("Unsaved changes") | 3 | Low |

Where ours is ahead of GHL (keep these): more inbox bulk actions; Unassigned / Awaiting Reply views; AI assist (Suggest / Draft / Analyse, AI summary); the Smart List builder (live count, "tag everyone", all/any groups); Tag by Field Value; the Bulk Actions log; Consent history; the Recycle Bin with a 30-day countdown.

No test records were created in "Testing" during this audit. In GHL nothing was saved, sent, imported or deleted (see the header and §2 notes).
