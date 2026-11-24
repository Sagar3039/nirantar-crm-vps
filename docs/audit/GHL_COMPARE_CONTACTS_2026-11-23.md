# GHL vs Nirantar: Contacts area (2026-11-23)

**GHL source.** Live GHL sub-account "FranNest LLC" (`8OQNKZHyukEGih8Drigd`, 159,847 contacts), inspected read-only.
- Dialogs were opened, read and then cancelled. Nothing was saved, sent, imported or deleted.
- Two rows were ticked only so the bulk dialogs could be opened, and were un-ticked afterwards.
- The import wizard was taken to step 4 with a synthetic 1-row CSV. "Start import" was **not** pressed.

**Nirantar source.** Working tree on `main` (has uncommitted changes), read-only.
- `AC` = `src/pages/account/AccountContacts.jsx`
- `CD` = `src/pages/account/ContactDetail.jsx`
- `CDP` = `src/components/contacts/ContactDetailsPanel.jsx`
- `IW` = `src/components/contacts/ImportWizard.jsx`
- `BAV` = `src/components/contacts/tabs/BulkActionsView.jsx`
- `CFM` = `src/components/settings/CustomFieldsManager.jsx`
- Line numbers are approximate (±10) because the tree is dirty.

**Status:**
- **MATCH**: present and equivalent.
- **PARTIAL**: present but different or weaker.
- **MISSING**: absent.

**Priority:**
- **P0**: broken, or core behaviour lies to the user.
- **P1**: visible gap.
- **P2**: polish.

---

## 1. Contacts list (`/contacts/smart_list/All`)

### 1.1 Header / toolbar
| GHL | Nirantar | Status | Where | Pri |
|---|---|---|---|---|
| Sub-nav tabs: Contacts, Smart Lists, Bulk Actions, Custom Fields, Tasks, Companies | AC:1310-1318 also has a Duplicates tab (extra) | MATCH | AC:1310 | – |
| Smart-list view bar: "All" tab + "Add" (create smart list) | Chips: All Contacts/Leads/Customers/Prospects/Churned, "+ New List", "Manage Lists" | PARTIAL (chips instead of view tabs; built-in status chips are not in GHL) | AC:1468-1522 | P2 |
| Icon button → **Add Contact** drawer: Contact image, **Customize form**, First name*, Last name, Email + "**+ Add email**", Phone (country select) + "**+ Add phone**", Contact type, **Time zone**, **DND all channels OR per-channel** (Email, Text messages, Calls & voicemail, Inbound calls and SMS), "Save and add another", Save | Add Contact drawer: First*, Last, Email, Phone, Business, Job Title, Contact Type, Source, Tags, custom fields (all rendered as text inputs) | PARTIAL. Missing: image, additional emails/phones, time zone, DND toggles, "Customize form", typed custom-field inputs | AC:2124-2354 (custom field inputs AC:2322-2333) | P1 |
| "Import" button → Import landing page (see §3) | "Import" opens the wizard directly | PARTIAL | AC:1352-1399 | P2 |
| "Filters" button → right-side drawer (§1.3) | "Filters" → inline row with Status / Source / Has Phone / Has Email | PARTIAL (see §1.3) | AC:1667-1748 | P1 |
| "Sort" popover: "Sort by [field]" + asc/desc + Clear | "Sort:" dropdown with 7 presets, plus click on a header | PARTIAL (see §1.4) | AC:1559-1594 | P2 |
| Count pill "159,847 Contacts" | "Showing a–b of N" in the footer | MATCH | AC:2055 | – |
| "7/42 columns" → Manage fields drawer | "Columns n/N" popover | PARTIAL (see §1.2) | AC:1600-1662 | P1 |
| Search box (`list-view-record-search`), server-side over all contacts | "Search contacts…", client-side over loaded rows | PARTIAL: all contacts are loaded into the browser; this will not scale to 100k+ | AC:587-602, AC:459 | P1 |

### 1.2 Columns ("Manage fields" drawer)
GHL drawer:
- "Search fields" box.
- **Fields in table**: drag handles to reorder; Contact name is locked.
- **Add fields**, as collapsible groups:
  - **Contact**: First name, Last name, Date of birth, Contact source, Contact type, DND, **Additional emails**, **Additional phones**, **Updated (EST)**, **Followers**, Owner, **Valid WhatsApp**.
  - **General info**: Street address, City, Country, State, Postal code, Website, Timezone, LinkedIn URL, **Primary Company**, **Full address**.
  - **Additional info**: every contact custom field, grouped by folder (Other Links, Previous Conversation, Note, Industry, Designation, Property Address).
  - **Contact activity**: **Workflows active**, **Workflows finished**, **Opportunities**, **Offers**, **Products**, **Last appointment – confirmed/open (EST)**, **Last note**.
- Footer: "Add custom field" link, Cancel, Apply. The selection is persisted per smart list.

| Item | Nirantar | Status | Where | Pri |
|---|---|---|---|---|
| Grouped picker (Contact / General info / Additional info / Contact activity) | Flat list with "Search columns…" | PARTIAL | AC:1600-1662 | P2 |
| Drag to reorder columns | none | MISSING | AC:1600-1662 | P2 |
| Custom fields as columns | none | MISSING | AC:200-259 (CONTACT_COLUMNS) | P1 |
| Updated, Followers, Additional emails/phones, Valid WhatsApp, Primary Company, Full address | not offered | MISSING | AC:200-253 | P2 |
| Contact-activity columns: Workflows active/finished, Opportunities, Last appointment, Last note, Offers, Products | none (Pipeline/Stage/Opp Value exist instead) | MISSING | AC:200-253 | P1 |
| Column choice persisted (per user/list) | plain `useState`, lost on reload | MISSING | AC:343 | P1 |
| "Add custom field" shortcut in drawer | none | MISSING | AC:1600-1662 | P2 |

### 1.3 Filters drawer
GHL "Filters" drawer:
- "Search field" box, then fields grouped as below. Each picked field gives an operator select, a value input, "**Add nested filter**", "Remove Filter", "**Add Filter**", "Clear all filters", Cancel/Apply. Filters are AND-chained, with nested groups.
- **Contact information**: Age, Business name, City, Contact source, Contact type, Country, Created, Created by, Date of birth, Email, Email status, Facebook ID, First name, Followers, Full name, Google ID, Instagram ID, Last email clicked date, Last email opened date, Last name, Last updated by, Owner, Phone, Postal zip code, Primary Company, Source type, State, Street address, Tag, TikTok lead ID, Timezone, Website, Whatsapp status, Wildcard name.
- **DND**: Calls & Voicemails DND, DND all, Email DND, FB messenger DND, GMB messenger DND, Inbound DND, SMS DND, WhatsApp DND.
- **Contact activity**: Import, Last activity, Last activity type, Last appointment, Updated, Workflow (active), Workflow (finished).
- **Opportunity information**: Opportunity pipeline, Opportunity stage, Opportunity status.
- **Client portal**: Groups, Offer, Product.
- **Attribution**: FB click ID, google click ID, medium, source, UTM ad group ID / ad ID / campaign / campaign ID / content / keyword / match type / medium / source / term; First attribution, Last attribution.
- **General Info**: LinkedIn URL.
- **Additional Info**: all custom fields.

Operators observed:

| Field | Operators |
|---|---|
| Tag | Is / Is not / Is not empty / Is empty / **Is any of** |
| Email | Is / Is not / **In any of / In none of** / Is empty / Is not empty / Contains / Does not contain |
| Created, Last activity | Is / Is not / Is empty / Is not empty, with a date-preset value select |
| Contact type, Workflow (active), Opportunity status | Is / Is not / Is not empty / Is empty |
| Age | Is / Is empty / Is not empty |
| DND all | Enabled / Disabled |

| Item | Nirantar | Status | Where | Pri |
|---|---|---|---|---|
| Field-based filter drawer on the list itself | Inline Status/Source/Has Phone/Has Email only. An operator engine exists, but only inside the smart-list editor (SmartListConditions + lib/smartListFilter.js:18-77) | PARTIAL. Reuse the SmartListConditions engine in a "Filters" drawer on the list | AC:1667-1748 | **P0** (core list filtering) |
| Tag filter | `filters.tag` state with no UI | MISSING (dead state) | AC:583 | P1 |
| DND filters (8 channels) | none | MISSING | lib/smartListFilter.js:18-39 | P1 |
| Workflow active/finished, Opportunity pipeline/stage/status filters | none | MISSING | lib/smartListFilter.js | P1 |
| Created by, Last updated by, Owner, Followers | Assigned To only | PARTIAL | lib/smartListFilter.js | P2 |
| Email status, Last email opened/clicked date, Whatsapp status | none | MISSING | lib/smartListFilter.js | P2 |
| Attribution / UTM filters | none | MISSING | lib/smartListFilter.js | P2 |
| "In any of / In none of" multi-value text operators | none | MISSING | lib/smartListFilter.js:42-77 | P2 |
| Nested filters | groups with any/all (SmartListConditions) | MATCH (smart-list editor only) | SmartListConditions.jsx | – |

### 1.4 Sort
- GHL: "Sort by" select over 28 fields: First name, Last name, Email, Phone, Date of birth, Contact source, Contact type, Contact name, DND, Created (EST), Updated (EST), Business name, Street address, City, Country, State, Postal code, Website, Timezone, LinkedIn URL, Primary Company, every custom field, Last activity (EST). Direction toggle and "Clear".
- Nirantar: 7 presets plus header click.

| Item | Status | Where | Pri |
|---|---|---|---|
| Sort by any field (including custom fields and Updated) | PARTIAL | AC:1320-1328, AC:1559-1594 | P2 |

### 1.5 Pagination / rows
| GHL | Nirantar | Status | Where | Pri |
|---|---|---|---|---|
| "Page 1 of 7993", page size 20/50/100, First/Prev/Next/Last, server-side | 10/20/50/100, client-side after loading every contact | PARTIAL: server-side paging is needed at scale | AC:196, AC:2055-2118, AC:459 | P1 |
| Phone cell: click-to-call plus copy; email cell: click plus copy (each value rendered twice in the DOM = link and copy) | Phone click-to-call only | PARTIAL | AC:1966-1977 | P2 |
| Contact-name link opens the detail page | same | MATCH | AC:1916 | – |
| Tags truncated ("salesq…") | first 2 tags + "+N" | MATCH | – | – |

### 1.6 Bulk actions (with rows selected)
- **Inline toolbar** (icon buttons): Export, Trigger automation, Send email, Add tags, Delete, **More**.
- **"More" menu, exact items**: Send SMS · Send email · Send WhatsApp · Request reviews · **Manage companies** · **Manage opportunities** · Trigger automation · Add tags · Remove tags · Export · Merge · **Verify email addresses** · Delete.
- Nirantar inline buttons: Send Email, Add Tags, Add to Workflow, Export, More, Delete.
- Nirantar More menu: Send SMS, Send Email, Send WhatsApp, Request Reviews, Set Company, Create Opportunities, Add to Workflow, Add Tags, Remove Tags, Export, Merge Contacts (AC:1795-1810).

| GHL dialog (exact fields) | Nirantar | Status | Where | Pri |
|---|---|---|---|---|
| **Add tags**: avatars, Action name*, Tags* (multi-select), note "Bulk actions are performed over a period of time…", Cancel / Add tags. No drip options | BulkTagModal: chips, new tag, existing tags, schedule options | MATCH (Nirantar adds scheduling) | BulkTagModal.jsx:168-299 | – |
| **Remove tags**: Action name*, "**Remove all tags**" toggle, Tags* **multi-select** | one tag at a time (radio) + schedule | PARTIAL: needs multi-select and "Remove all tags" | AC:2519-2561 | P1 |
| **Bulk SMS**: Action name* (0/256), From phone number, Pick an SMS template, SMS Message*, Attach files (max 5 MB each), Mode (Send all at once / at scheduled time / in drip mode), consent checkbox | BulkSmsModal: all of these plus merge fields, segments, DLT, preview | MATCH | BulkSmsModal.jsx:159-240 | – |
| **Send email**: step 1 "Confirm recipient list" (Final recipient list (N), Total selected, "Filtered out (invalid/unsubscribed): N"), "Confirm and proceed", then the email campaign builder | Single modal: from, subject, preview text, HTML body, schedule | PARTIAL: no recipient pre-check step showing invalid/unsubscribed counts; no builder | BulkEmailModal.jsx:124-215 | P1 |
| **Bulk WhatsApp**: Select WhatsApp phone number, **Select WhatsApp template*** (filters Status: All / Type: All), Action name*, **Select fallback to SMS from phone number**, Mode (3 options), live Preview pane | textarea or template, no fallback-to-SMS, no mode/drip, no preview | PARTIAL | whatsapp/BulkWhatsAppModal.jsx:81-110 | P1 |
| **Request reviews**: Action name*, Review request options* ("Select review request type"), Mode (all at once / scheduled / drip) | Send By SMS / Email radio, no action name or mode | PARTIAL | AC:2487-2517 | P2 |
| **Manage companies**: Action = "Add/Update primary company" or "**Remove primary company**"; Action name*; "Select primary company*" (pick an existing Company record); note "Other company associations are not changed" | "Set Company": free-text Business Name | PARTIAL: must pick a real Company record and support Remove | AC:2405-2428 | P1 |
| **Manage opportunities** ("Add/update opportunity"): Action name*, Select pipeline*, Select stage*, "**Add/update fields** + Add fields" (opportunity fields such as value, status, owner, source) | "Create Opportunities": Pipeline, Stage, Value. Runs in the browser | PARTIAL: no action name, no extra fields, no update-existing; should be a server job | AC:2430-2485, AC:1077-1123 | P1 |
| **Trigger automation** ("Add to automation"): Action name*, Workflow* ("Runs the selected workflow **or campaign**"), Mode (3 options) | Add to Workflow: workflow select + schedule | MATCH (no action name) | AC:2371-2403 | P2 |
| **Export** ("Bulk export"): "Export N contacts?", files kept 30 days, push notification when ready, tracked in Bulk Actions | client-side CSV download, immediate | PARTIAL: no server export job or history entry | AC:741-759 | P2 |
| **Merge**: "Field with different values" / "All fields" toggle, column per contact with "Master" pick and "Select all from this column", rows (First Name, Last Name, Email Address (Primary), Phone Number (Primary), Business Name, City, State, Created/Updated date, Additional Email Address, Conversation, custom fields). Copy: "Courses, Community Groups, and Products will combine…" | MergeContactsDialog: master pick + per-field pick, 2–11 contacts | MATCH (missing the "different values only" toggle) | MergeContactsDialog.jsx:91-176 | P2 |
| **Verify email addresses**: Action name*, note "only verify primary emails" | none | MISSING | AC:1795-1810 | P1 |
| **Delete**: "Delete N contacts?", lists the contacts, lists the associated data removed (Conversations, Notes, Opportunities, Tasks, Appointments, Manual actions, Community group owners, Documents), "stop any active campaigns and workflows", **Type 'DELETE' to confirm**, "**Deleted contacts can be restored within 2 months**" | "This cannot be undone." plus Delete. A server job takes version snapshots, but there is no restore UI | PARTIAL: add type-to-confirm, an impact list and a restore (trash) flow | BulkDeleteModal.jsx:22-42; AC:688-704 | **P0** (safety on large selections) |
| Change owner / DND bulk / bulk edit field | not in GHL's current menu either. Nirantar's server `set_field` supports them (lib/bulkActions.js:4,29) | n/a | – | – |

---

## 2. Bulk Actions tab (`/contacts/bulk/actions`)
- GHL: heading "Bulk actions – Track progress and results for bulk actions.", a "Filters" button.
  - Status select: All statuses / Processing / Complete / Paused / Cancelled / Queued.
  - Action select: All actions / Campaign / Delete / Contacts to company / Email / Email verification / Export / Import / Merge contacts / Opportunity / … (list is virtualized; SMS, Tags etc. follow).
- Table columns: **Action label | Operation | Status | User | Created (EST) | Completed (EST) | Statistics | Actions**. Paging: Page N, Previous/Next.

| GHL | Nirantar | Status | Where | Pri |
|---|---|---|---|---|
| Columns above | Action, Status, Progress bar, Run By, Started, Duration, menu | PARTIAL: separate "Operation" (type) and "Completed" columns are missing | BAV:200-206 | P2 |
| Status / Operation filters | Type + Status + Run by + From/To + search | MATCH (richer) | BAV:171-191 | – |
| **Statistics icon → stats modal**. "Bulk SMS stats": tiles All / Pending / Sent / Delivered / Error / Skipped (count + %), then a tab per bucket with a recipient table (Identifier, Phone, Date added), rows per page, **Download**. "Bulk import stats": All / Success / Error tiles, tabs All / Success / Error / **Warning**, table **Line \| Identifier \| Object \| Type (Created/Updated)**, paging, Download | Detail panel with stat tiles, drip per-batch table, error log (Row/Contact, Reason) + Download CSV, recipient CSV | PARTIAL: no per-row browsable table filtered by bucket (Success/Warning/Error); import results lack Line → Created/Updated per row | BAV:540-646 | P1 |
| Row actions on an Import: **View details / Show imported / Revert** | View Details, Download Problems, Pause/Resume/Edit Schedule/Cancel, Remove from Log | PARTIAL: missing **Show imported** (open contacts list filtered to that import) and **Revert** (undo the import) | BAV:272-286 | P1 |
| Action details drawer: Action ID, Type, Action label | detail panel with reference ID | MATCH | BAV:540 | – |

---

## 3. Import (`/contacts/import`)

### 3.0 Import landing (GHL only)
- "Import data – Choose an import method":
  - **Import records from CSV** ("Start CSV import").
  - **Import from HubSpot** (New, "Connect HubSpot").
  - "Importing from another tool? Tell us which one".
- **Import history** table: Source, Imported by, Status, Objects, Records found, Errors, Started, Completed, Actions. Status/Source filters, paging.

| Item | Nirantar | Status | Where | Pri |
|---|---|---|---|---|
| Landing page with method chooser + Import history table | wizard opens directly; history only in Bulk Actions | MISSING | ContactsImportPage.jsx:8-71 | P2 |
| HubSpot import | none | MISSING | – | P2 |

### 3.1 Wizard steps
Stepper in GHL: Start, Upload, Map, Verify.

| GHL | Nirantar | Status | Where | Pri |
|---|---|---|---|---|
| **Step 1** "Select objects to import": Contacts / Opportunities / Companies (Companies disabled until eligible), "Previous imports – View bulk actions", Back / Cancel / Next | same 3 cards, View bulk actions | PARTIAL: **Opportunities and Companies cards are selectable but nothing is imported for them** (only contacts are built; `selectedObjects` is used only as a label) | IW:44-63, IW:107-140; lib/backgroundImport.js:86,308 | **P0** (silently does the wrong thing) |
| When only Opportunities is picked, Upload shows "Choose how to import opportunities – Create new and update existing opportunities" | no opportunity import | MISSING | IW | P1 |
| **Step 2** Upload: "Download a sample file or learn more", drag/drop, "CSV (max size 30 MB)", "Choose how to import contacts": Create contacts / Create and update contacts / Update contacts | same labels and 30 MB limit; adds date-order picker | MATCH ("learn more." is a dead span) | IW:270, IW:65-69, IW:345-351 | P2 |
| **Step 3** Map: "Mapping requirements" card with "Fields required to: Create contacts / Update contacts"; table columns Column in file / Sample values / Status (Mapped / Not mapped) / Object / Field / Update empty values ("Skip empty values"); footer "Don't import data in N unmapped columns" | same columns and labels; the footer checkbox gates Continue (IW:1028-1039, 1162) | MATCH | IW:459, IW:504-600, IW:1339-1347 | – |
| Field dropdown: searchable, one flat list. Standard fields first (Contact ID, Name, First Name, Last Name, Email, Phone, Date of Birth, **Contact Owner**, Contact Source, Contact Type, Business Name, Street Address, City, State, Postal Code, Country, **DND**, **Tags**, **Notes**, Website, Timezone, **Additional Emails**, **Additional Phones**), then custom fields. No visible group headers | FieldPicker: searchable, "Do not import" on top, grouped by "Standard fields" then custom-field folders | MATCH (Nirantar groups; GHL is flat) | components/import/FieldPicker.jsx; lib/contactImportModel.js:79-110 | – |
| Mappable Contact Owner, DND, Tags, Notes, Additional Emails/Phones | check STANDARD_CONTACT_IMPORT_FIELDS | VERIFY: confirm owner/DND/additional emails/phones are mappable | lib/contactImportModel.js | P2 |
| **Step 4** Verify: Preferences ("Create a Smartlist for new contacts created by the import", "Add imported contacts to a workflow" / "Please select workflow", "Add tags to imported contacts"), Review import (File card, Mapping), consent checkbox, **Start import** | same three preferences, review, consent | MATCH | IW:727-790, IW:1360 | – |

---

## 4. Contact detail (`/contacts/detail/:id`)
**Layout differs.**
- GHL has 3 columns:
  - **Left**: record details.
  - **Centre**: Conversations or Activity, with a "Customize" toggle.
  - **Right**: a panel switched by a vertical icon dock.
- Nirantar: centre tabs plus a right properties panel.

### 4.1 Left panel
- **Header**: "← Contact Details" (back to list), avatar, name, **Delete contact** icon.
- **Top fields**: Owner (dropdown, "Unassigned"), Followers (dropdown), Tags (N) with chips, × remove, and an add button.
- **Segmented tabs**: **All fields | DND | Actions**.
  - **All fields**: "Search fields and folders", then collapsible folders:
    - **Contact**: First name, Last name, Email (Primary) with "Email is Not verified… Verify here", "**Exclude from email verification**", **Email (Additional)**, Phone (country select), Date of birth, Contact source, Contact type.
    - **General Info**: Business name, Street address, City, Country, State, Postal code, Website, Time zone, LinkedIn URL.
    - **Additional Info**: custom fields, by folder.
  - **DND**: "DND All Channels" OR Email / Text Messages / Calls & voicemail / Inbound Calls and SMS (more channels appear when connected).
  - **Actions** (collapsible):
    - **Opportunities** (+ Add → "Create new Opportunity" / "Link additional Opportunity"; empty state "Create new / Link existing").
    - **Workflows** ("Active workflows", "Past workflows").
    - **Client portal** ("Course Access – Search and manage offers", "Community groups – Search and manage groups").
- **Footer**: "Created by: CSV import", "Created on: …", **Audit logs** button.

| Item | Nirantar | Status | Where | Pri |
|---|---|---|---|---|
| Owner, Followers, Tags at top | Owner select, Followers checklist, Tags add/remove | MATCH | CDP:113-260 | – |
| "Search fields and folders" | "Search fields…" | MATCH | CDP:272-276 | – |
| Folder sections Contact / General Info / Additional Info | Contact / Business and Address / Additional Info | MATCH (labels differ) | CDP:281-437 | P2 |
| Additional Info grouped by **custom-field folder** | flat list of custom fields | PARTIAL | CDP:408-437 | P2 |
| Custom-field editors for every type (see §7) | only textarea/checkbox/dropdown/number/date/text | PARTIAL | CDP:408-437 | P1 |
| **Email (Additional)** / additional phones | single email / phone | MISSING | CDP:281-334 | P1 |
| Email verification status + "Verify here" + "Exclude from email verification" | none | MISSING | CDP:281-334 | P2 |
| DND tab (all-channels OR per-channel) | "Do Not Disturb" section with 8 channels + "Pause all channels" | MATCH (Nirantar has more channels) | CDP:439-459 | – |
| **Actions → Opportunities** (list + Create new / Link existing) | only under the centre "Associations" tab | PARTIAL | CD:1988-2057 | P1 |
| **Actions → Workflows** (Active / Past workflows, add / remove) | none | MISSING | CDP (new section) / CD | **P1** |
| Actions → Client portal (Course access, Community groups) | none | MISSING | – | P2 |
| Created by / Created on | "Created by …" | MATCH | CDP:463-476 | – |
| **Audit logs** button | "View History" | MATCH | CDP:471-474 | – |
| Delete contact icon | Delete button | MATCH | CD:1545-1607 | – |
| Explicit save | Nirantar requires "Save Changes"; GHL fields save inline | PARTIAL (UX) | CDP:463 | P2 |

### 4.2 Centre: Conversations / Activity
- GHL Conversations card: thread with a header (call, folder, email icons), "Filter messages", "Archive Conversation", "Mark as unread", "Message menu" per message.
- Composer: channel switch ("Change message channel, current: SMS"), "Please select a from number", "Send Options" (schedule).
- Activity card: "Customize" view, filters **Duration / Activity / Users**, timeline. The new timeline combines Notes, appointments, opportunities and tags. Footer shows "First attribution source: CRM UI".

| Item | Nirantar | Status | Where | Pri |
|---|---|---|---|---|
| Conversation thread + composer (SMS/Email, from number) | ConversationPanel → ChatThread | MATCH | ConversationPanel.jsx | – |
| Archive conversation / Mark as unread from contact page | not on the contact page | PARTIAL | ConversationPanel.jsx | P2 |
| Activity timeline with filters **Duration / Activity type / Users** | "Show" type filter only | PARTIAL: add date-range and user filters | CD:1670-1688 | P2 |
| First / last attribution source shown | none | MISSING | CD activity tab | P2 |
| Conversation + Activity shown side by side (Customize) | separate tabs | PARTIAL | CD:1517-1526 | P2 |

### 4.3 Right dock
The dock ids are `sidebar-*-icon`.

| GHL panel (exact) | Nirantar | Status | Where | Pri |
|---|---|---|---|---|
| **Activities** | Activity tab | MATCH | CD:1517 | – |
| **Associations**: "Manage associations", "Companies (0) + Add" (links a real Company record) | "Associated Business" shows the `company` string; "+ Add or Link Business" just navigates to the Companies tab | PARTIAL: no real link picker | CD:2029-2048 | **P1** |
| **Opportunities**: Add → Create new / Link existing | ContactOpportunities list | PARTIAL (no "Link existing") | CD:1988-2057 | P2 |
| **Tasks**: search by title; Add form = Title*, Description (0/2000), Due date and time, **Setup recurring tasks**, **Assign to**, Associated objects (Contacts (1/10)), Create | Title + due date only, stored as an Activity doc | PARTIAL: reuse TaskDrawer (which already has description, assignee, recurrence, associations) | CD:1083-1100, CD:1770-1860; tasks/TaskDrawer.jsx | **P1** |
| **Notes**: search; Add form = Title (0/120), Description* (0/65000), **Color** (yellow/green/blue/gray/teal/fuchsia/orange/pink/purple/cyan), **Attachments (0/5)**, Associated objects | add/edit/delete/pin, text only | PARTIAL: no title, color, attachments, associations or search | CD:1137-1220, CD:1895-1934 | P2 |
| **Appointments**: "Search by Calendar Name", Upcoming / Past, Add Appointment (books into a calendar) | local Appointment doc with no calendar_id, no availability check | PARTIAL: must book through a real calendar | CD:1239-1268, CD:2061-2240 | **P1** |
| **Documents**: search, filter All / Internal / Sent / Received; Add = "Upload up to 10 documents", Section, DOC/PNG/JPG/GIF/PPT/PDF max 250 MB each | Upload file or link, title, category, notes; e-sign list | PARTIAL: no Sent/Received filter, no multi-upload | CD:2247-2267 | P2 |
| **Payments**: "Actions" menu (**Add Card on File, Charge Now, Create Subscription, Create Invoice, Manage Methods, Create Estimate**); sections Transactions / **Subscriptions** / Invoices / **Estimates** (Date, Amount, Status) | Invoices, Transactions, earlier records; read-only | PARTIAL: no Actions menu, Subscriptions or Estimates (target Razorpay) | CD:2431-2500 | P1 |
| **Agent Logs**: "0 items", Refresh, search | none | MISSING | – | P2 |

### 4.4 Header / menus
| GHL | Nirantar | Status | Where | Pri |
|---|---|---|---|---|
| No prev/next or 3-dot on the new detail page; actions live in the dock and conversation header | Prev/Next arrows, Star, Email/Text/Call | MATCH (Nirantar adds extras) | CD:1545-1607 | – |

---

## 5. Companies (`/businesses/list`)
- **Header**: "Companies", "N Companies", Import, Add Company. View tabs "All" and "List"; "Unsaved changes" view state.
- **Toolbar**: Filters drawer, Sort, Manage fields, search, Bulk Actions (`business-bulk-action-modal`).
- **Default columns**: Company Name, Phone, Email, Website, Address, State, City, Description, Postal Code, Country, Domain name, Created At, Updated At, Created By.
- **Page size**: 10/20/50/100.
- **Filter groups**: Company Info, Associations (Contact (Associated Contacts), Opportunity (Associated Opportunities)), Other details.
- **Add Company**: Company name*, phone, email, website, address, city, state, postal code, country, description, domain, plus Company custom fields. Buttons "Save and add another" / Save.

| Item | Nirantar (tabs/CompaniesView.jsx) | Status | Where | Pri |
|---|---|---|---|---|
| Columns | Company, Phone, Email, Website, Location, Contacts | PARTIAL: missing Description, Domain, Country, Postal, Created/Updated/Created By | CompaniesView.jsx:676-682 | P2 |
| Manage fields (column picker) | none | MISSING | CompaniesView.jsx | P2 |
| Filters drawer (incl. association filters) | Industry filter + search | PARTIAL | CompaniesView.jsx | P2 |
| Sort | none | MISSING | CompaniesView.jsx | P2 |
| Pagination | none (loads all) | MISSING | CompaniesView.jsx | P1 |
| Bulk select / bulk actions | none | MISSING | CompaniesView.jsx | P2 |
| Company custom fields (12 in GHL, Company Info folder) | Business object exists in CFM but not shown in the company form | PARTIAL | CompaniesView.jsx:1216-1312 | P1 |
| Contact–company link is a real association (primary company + many-to-many) | linked through the `company` string | PARTIAL | CompaniesView.jsx; CDP:336 | **P1** (blocks Manage companies bulk and the Associations panel) |
| "Save and add another" | none | MISSING | CompaniesView.jsx:1216 | P2 |
| Agency CompaniesTab writes Company docs without sub_account_id | – | BUG | components/contacts/CompaniesTab.jsx:43 | P0 (data scoping) |

---

## 6. Tasks (`/tasks`)
GHL:
- "N Tasks", Add Task. Views: All / Due today / Overdue / Upcoming, plus "List".
- Toolbar: Assignee: Any, Status: All, Due Date: Any, Filters, Sort (1), Manage fields.
- Columns: Status, Title, Description, **Associated Contacts**, Assignee, Due Date (EST), Actions. Page size 10/20/50/100.

| Item | Nirantar (tasks/GHLTasksView.jsx) | Status | Where | Pri |
|---|---|---|---|---|
| Views, filters, sort, columns, page sizes | all present | MATCH | GHLTasksView.jsx:616-621 | – |
| Custom views stored per user server-side | localStorage `ghl_task_custom_lists` | PARTIAL | GHLTasksView.jsx:97-148 | P2 |
| Contact-detail Tasks uses the same model (Task collection) | detail page writes Activity type=task | PARTIAL: two task stores | CD:1083-1100; GHLTasksView.jsx:228-251 | P1 |

---

## 7. Custom Fields (`/settings/fields`)
GHL:
- Object tabs with counts: All 44 / Contact 22 / Opportunity 10 / **Company 12**. Fields 44 / Folders 5.
- Buttons: Create folder, Create field.
- Filters: Field type / Created (EST) / **Source**. "6/7 columns", search.
- Columns: Field name, Field type, Folder name, Key (`{{ contact.x }}`), Created (EST), Actions.
- **Create custom field** (side panel with **Live preview**): Field type, Add to object* (Contact / Opportunity / Company), name*, folder*, description (0/200), **Set default value**, **Placeholder text**.
- **Field types offered**: Single line, Multi line, Text box list, Number, Phone, Monetary, Dropdown (single), Dropdown (multiple), Radio select, Checkbox, File upload, Date & time (New), Signature, User (New), Rich text (New), URL (New). The existing list also shows an "Email" type on system fields.

| Item | Nirantar (CFM) | Status | Where | Pri |
|---|---|---|---|---|
| Field types | 6: Single line, Number, Date, Checkbox, Dropdown, Paragraph | PARTIAL. Missing 10: **Text box list, Phone, Monetary, Dropdown (multiple), Radio select, File upload, Signature, User, Rich text, URL** (and Email) | CFM:23-31 | **P1** |
| Objects Contact / Opportunity / Company | All / Contact / Opportunity / **Business** | MATCH (rename Business → Company) | CFM:22 | P2 |
| Folders view + Create folder | present; delete is blocked while the folder has fields | MATCH | CFM:94-99, CFM:436-440 | – |
| Move to folder | free-text prompt | PARTIAL: should be a folder picker | CFM:344 | P2 |
| Description, default value, placeholder, live preview in field form | none | MISSING | CFM field modal | P2 |
| "Source" filter (system / user / app) | none | MISSING | CFM:532 | P2 |
| Key column `{{contact.slug}}` | present | MATCH | CFM:39-42 | – |

---

## 8. Smart Lists
- GHL "Add smart list" panel sections: **Filters**, **Sort by**, **Fields (7 selected)**, Duplicate, Export, **Sharing & permissions**, Delete list, Cancel / Create.
- Sharing options: "Share with all users (Can edit)" / "Share with selected users (Can edit)" + Add User + Share.

| Item | Nirantar | Status | Where | Pri |
|---|---|---|---|---|
| Filters / Sort / Fields sections | AddSmartListPanel has Conditions / Sort order / Columns & Fields | PARTIAL: **saved sortField and visibleColumns are never applied when a list is opened** | AC:939-967 vs AC:338-343, AC:569-572 | **P0** (saved settings silently ignored) |
| Columns & Fields offers only 10 columns | GHL offers all 42 | PARTIAL | AddSmartListPanel.jsx:21-32 | P2 |
| Export list | the button never renders because `onExport` is not passed | BUG | AddSmartListPanel.jsx:338; AC smart-list panel mount | P1 |
| Duplicate / Delete | present | MATCH | AddSmartListPanel.jsx:336-369 | – |
| **Sharing & permissions** (all users / selected users, can edit) | none | MISSING | AddSmartListPanel.jsx, SmartListsView.jsx | P1 |
| Smart lists as top view tabs | chips | PARTIAL | AC:1468-1522 | P2 |

---

## Top gaps (ranked)
1. **P0** List "Filters" is just Status/Source/Has Phone/Has Email. GHL has a grouped field drawer (~90 fields, operators, nested). The engine already exists in SmartListConditions; expose it on the list.
2. **P0** Smart lists drop their saved sort and columns when opened (AC:939-967 vs AC:338-343).
3. **P0** Import step 1 lets you pick Opportunities/Companies, but only contacts are imported (IW:44-63, backgroundImport.js:86).
4. **P0** Bulk Delete has no "Type DELETE" confirm, no impact list and no restore window ("restored within 2 months" in GHL) (BulkDeleteModal.jsx:22-42).
5. **P0** Agency CompaniesTab writes Company docs without sub_account_id (CompaniesTab.jsx:43).
6. **P1** Companies are not real associations; contact–company is a string. This blocks "Manage companies" (select primary company / remove), the detail "Associations → Companies + Add", and company custom fields.
7. **P1** Contact detail has no **Workflows** section (Active / Past workflows, add / remove).
8. **P1** Contact detail Tasks are title + due only, in a separate store. GHL has description, due date-time, recurring, assignee and associations; reuse TaskDrawer.
9. **P1** Contact detail Appointments are not booked against a calendar (CD:1239-1268).
10. **P1** Custom field types: 6 vs GHL 16. Missing: Text box list, Phone, Monetary, Dropdown (multiple), Radio, File upload, Signature, User, Rich text, URL.
11. **P1** Column picker lacks custom fields, activity columns (Workflows active/finished, Opportunities, Last appointment, Last note) and persistence/reorder (AC:200-343).
12. **P1** Bulk menu missing **Verify email addresses**. Remove tags is single-tag (needs multi + "Remove all tags").
13. **P1** Bulk Actions stats: no per-bucket recipient/row table (Success/Warning/Error, Line/Identifier/Type). Imports lack **Show imported** and **Revert**.
14. **P1** Bulk WhatsApp lacks template filters, fallback-to-SMS number, Mode/drip and preview. Bulk email lacks the "Confirm recipient list" (invalid/unsubscribed filtered) step.
15. **P1** Contact list and companies load every record client-side. Search, sort and paging need to be server-side to handle GHL-scale (159k) accounts.

Also notable (P1/P2):
- Payments panel Actions (Charge Now, Card on File, Subscription, Estimate).
- Smart-list Sharing & permissions.
- Add Contact form: additional emails/phones, time zone, DND, typed custom fields.
- Notes: title, color, attachments.
- Agent Logs panel.
- Import landing page with history and HubSpot.
