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

## 1. Conversations: inbox, thread and composer

### 1a. Inbox panel (left rail and views)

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

### 1b. List header, tabs, rows and bulk actions

| Area | GHL control | What GHL does | Ours | Sev |
|---|---|---|---|---|
| Header | "Filter conversations" drawer | Filter Type ▸ Is ▸ Value, AND / OR between rows, Clear, Cancel, Apply. **Types**: Assigned, Follower, Mention, Last Message Direction, Last Outbound Message Type, Last Message Channel, Tag, SLA (disabled until SLA is set). | **different**: our drawer has Filter type / Is / Value, "Add filter", Clear, Cancel, Apply. **Types**: Assigned, Tag, Mention, Last Message Channel, Last Message Direction, Contact Type, Source, DND, Last Message Date, Contact Created. Missing **Follower**, **Last Outbound Message Type** and SLA. No AND / OR choice is shown. | Med |
| Header | "Sort conversations" | Latest - All Messages, Oldest - All Messages, Latest - Manual Messages, Oldest - Manual Messages, Longest SLA Overdue, Next SLA Target (the SLA sorts are disabled until set). | **different**: Latest / Oldest / Unread. No "Manual Messages" sorts (newest or oldest message *sent by a person*, ignoring automations). | Med |
| Header | Channel | (inside the filter) | **extra**: an "All channels" select (SMS / WhatsApp / Email / Chat / Facebook / Instagram) | - |
| Header | - | - | **extra**: "Group by Question" | - |
| Tabs | "Unread" (count) / "All" / "Recent" / "Starred" | | **same** (Unread n / All / Recent / Starred) | - |
| Rows | "Select all", row checkbox, "Star Conversation" | | **same**. We also have "Mark All as Read". | - |
| Bulk | "Actions" menu (shows after ticking a row) | Mark as read, Mark as unread, Add star, Remove star, Delete conversations. | **same, plus more**: Mark as Read, Mark as Unread, Send SMS, Send Email, Add to Workflow, Add Tag, Assign Staff, Star Selected, Export CSV, Delete Threads. There is no "Remove star". | Low |

### 1c. Thread header and messages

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

### 1d. Composer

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

### 1e. Bugs seen while auditing

| # | Bug | Where | Sev |
|---|---|---|---|
| C-B1 | The Owner dropdown in the right panel lists "Sagar Karmakar" twice (Unassigned / Sagar Karmakar / Sanatan Jana / Sagar Karmakar). | Conversations › Details › Owner | Med |
| C-B2 | The merge-field picker previews some fields with the contact's value and others as a raw token ("{{contact.last_na…", "{{contact.email}}") when the value is empty. Empty values should show as empty, not as the token. | Composer › Insert merge field | Low |
| C-B3 | Our top bar shows "Agency View / All client accounts" while the page is a sub-account's conversations (`/account/nRfdf…/conversations`). | Header switcher | Med |

---

## 2. Conversations: the other tabs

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
