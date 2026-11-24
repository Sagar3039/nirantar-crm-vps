# GHL vs Nirantar: Conversations and Calendars, 23 Nov 2026

GHL was checked read-only on the live FranNest LLC sub-account (`8OQNKZHyukEGih8Drigd`): only menus, dropdowns and dialogs were opened, and each was cancelled or closed. Nothing was sent, saved, starred, marked or deleted. One test character was typed into the SMS composer to reveal the Send Options menu, then cleared. Labels in quotes are copied exactly from GHL.

Nirantar was checked by reading the code at commit `2eb836d` plus the uncommitted working tree. Paths are relative to the repo root.

- `Conv` = `src/pages/account/Conversations.jsx`
- `CT` = `src/components/conversations/ChatThread.jsx`
- `IL` = `src/components/conversations/InboxList.jsx`
- `CP` = `src/components/conversations/ConversationContextPanel.jsx`
- `AC` = `src/pages/account/AccountCalendars.jsx`
- `CST` = `src/components/settings/CalendarSettingsTab.jsx`
- `CED` = `src/components/settings/calendar/CalendarEditorDialog.jsx`
- `PB` = `src/pages/PublicBooking.jsx`
- `CB` = `functions/src/calendarBooking.js`

Status: **MATCH**, **PARTIAL** or **MISSING**. Priority: **P0** is core daily use or a bug, **P1** is an expected GHL feature, **P2** is nice to have.

---

## Bugs found during the audit (fix first)

| # | Bug | Evidence | Pri |
|---|---|---|---|
| B1 | **The thread probably does not scroll to the newest message.** `messagesContainerRef` and `prevContactIdRef` are declared but never used, and ChatThread has no `scrollIntoView` or `scrollTop` call. A long thread likely opens at its oldest message. Confirmed in the code, not tested in the running app. | CT:188-189, 766 | P0 |
| B2 | **The trash icon in the right panel is labelled "Delete Contact" but deletes the conversation.** It calls `deleteConversation`. | CP:692-697; Conv:1823 | P0 |
| B3 | **Guests are collected but never invited.** The booking page asks for guest emails and the server stores them, but no invite, email or detail view ever uses them. | PB:225, 368; CB:707, 768; `functions/src/calendar/providers.js:140,293` | P1 |
| B4 | **The "Blocked" view-by-type filter is always empty.** No code anywhere writes `type` or `status` = `"blocked"`, and there is no way to create blocked time. | AC:339-340, 693-694, 1102, 1339 | P0 |
| B5 | **Drag-to-reschedule and staff edits skip all checks.** There is no availability, double-booking or slot-lock check (unlike `claimSlotAndWrite`), and the contact is not notified. | AC:583-599, 530-533; CB:998 | P1 |
| B6 | **One search value drives two boxes.** The calendar panel's "Search calendars…" and the Appointment List search both write `filterSearch`. | AC:1116, 1312, 697-705 | P2 |
| B7 | **The Connections "My staff" picker does nothing.** `selectedStaffId` is never passed to `CalendarIntegrations`, and changing it also switches which member the Availability tab edits. | CST:1185-1200 | P1 |
| B8 | **The weekly-hours editor probably changes saved data in place.** It makes a shallow copy and then edits the nested objects, so pressing Cancel may still leave unsaved hours in the in-memory calendar list. Likely from reading the code; not tested. | `src/components/settings/calendar/WeeklyHoursEditor.jsx`:47-69; CED:109 | P2 |
| B9 | **Status buttons are editable on read-only Calendly / Cal.com imports.** Edit and Delete are hidden for them, but the status buttons are not, and the next sync overwrites the change. | AC:1871-1890 vs 1896-1905 | P2 |
| B10 | **Search placeholder promises message text but only matches contact fields.** The box says "Search name, message or phone…", but the filter checks only name, phone, email and company. | IL:158-165; Conv:1508 | P1 |

---

## CONVERSATIONS

### 1. Module tabs
| GHL | Status | Nirantar | Note | Pri |
|---|---|---|---|---|
| "Conversations" | MATCH | Conv:261, 1670 | Tab is labelled "Inbox" | - |
| "Manual Actions" / "Snippets" / "Trigger Links" | MATCH | Conv:263-265 | | - |
| "Analytics" (SLA performance / SLA overview) | PARTIAL | `ConversationsAnalyticsView.jsx`:30-39 | Shows volume cards and "Most Active Contacts". No SLA. | P2 |
| "Settings" → "SLA Settings" / "Set SLA" | MISSING | `ConversationSettingsView.jsx`:53-103 | Only "Sending Number" and "mark read on open". SLA exists nowhere in `src`. | P1 |

### 2. Left inbox panel
| GHL | Status | Nirantar | Note | Pri |
|---|---|---|---|---|
| Collapsible panel ("Expand Inbox Panel") | PARTIAL | Conv:1707 | Resizable, but no collapse button | P2 |
| "New conversation" | MATCH | Conv:1676; `NewConversationModal.jsx`:27 | Existing contacts only | - |
| "Import" | MISSING | `ConversationRail.jsx`:70-79 | Has "Export Conversations" instead | P2 |
| "Search" | PARTIAL | IL:158 | See B10 | P1 |
| "My inbox" → "All" / "Assigned to me" | MATCH | `ConversationRail.jsx`:25-26 | "All Messages" / "Assigned to Me" | - |
| "Followed by me" | MISSING | - | Followers are stored (CP:758-806) but nothing filters on them | P1 |
| "Team inbox" | MISSING | - | | P1 |
| "Internal chat" (team-member chat) | MISSING | - | | P2 |
| "Views" → "Create view" (saved views) | MISSING | - | | P1 |

### 3. List header, tabs and rows
| GHL | Status | Nirantar | Note | Pri |
|---|---|---|---|---|
| "Filter conversations" drawer: Filter Type / Is / Value, AND / OR, Clear / Cancel / Apply | MISSING | IL:179-191 | Only a channel `<select>` and the rail toggles | P0 |
| Filter: "Assigned" | PARTIAL | `ConversationRail.jsx`:26-27 | Only Me / Unassigned | P1 |
| Filter: "Follower", "Mention", "Tag" | MISSING | - | | P1 |
| Filter: "Last Message Direction" | PARTIAL | `ConversationRail.jsx`:28 | "Awaiting Reply" only | P1 |
| Filter: "Last Outbound Message Type" | MISSING | - | | P2 |
| Filter: "Last Message Channel" | PARTIAL | `src/lib/conversationChannels.js`:70 | Matches any message in the thread, not only the last | P1 |
| Filter: "SLA" | MISSING | - | | P2 |
| "Sort conversations": Latest / Oldest - All Messages, Latest / Oldest - Manual Messages, Longest SLA, Next SLA Target | MISSING | Conv:1520 | Fixed newest-first | P1 |
| Tabs "Unread" (count, e.g. 1.7K) / "All" / "Recent" / "Starred" | MATCH | IL:70-75, 204 | Order is Recent / All / Unread / Starred | - |
| "Select all" + row checkbox + "Star Conversation" | MATCH | IL:253-261, 332-342, 398-409 | | - |
| Avatar with channel badge, name, time, unread count, preview | PARTIAL | IL:346-380 | Channel badge sits next to the preview text, not on the avatar | P2 |
| "Load More" pagination | MISSING | Conv:809-855 | Every conversation loads at once from a live listener, which will not scale | P1 |

### 4. Thread
| GHL | Status | Nirantar | Note | Pri |
|---|---|---|---|---|
| "Filter messages": All / Conversations / Activities + search + SMS, Call, WhatsApp, Email, Internal Comment, Contacts, Appointments, Opportunities, Payments, Invoice, AI Action Logs, SLA, WhatsApp Permission | MISSING | CT:750-762 | Only "Hide Notes / Show Notes" | P1 |
| "Call: +19203821721" | PARTIAL | CT:658-661 | "Call", with no number shown | P2 |
| Star | MATCH | CT:681-694 | | - |
| "More Options" → "Mark as read/unread", "Delete Conversation" | PARTIAL | CT:643-679, 710-722 | Inline buttons rather than a menu (works) | P2 |
| Date separators "Nov 20" / "Today" | PARTIAL | CT:510-541 | Shows "Session 01: Nov 20, 2025". `formatDayLabel` (CT:78) is defined but unused. | P1 |
| "New" unread divider | MISSING | - | | P1 |
| System events in the thread ("DnD enabled by customer for SMS") | MISSING | `src/lib/messageInfoModel.js`:359 | Only visible in the Message Info drawer | P1 |
| "Message menu" → "Details" | MATCH | `MessageInfo.jsx`:75,151 | Nirantar has more (Copy, Reply, Resend…) | - |
| "Scroll to Bottom" | MISSING | CT:766 | See B1 | P0 |

### 5. Composer
| GHL | Status | Nirantar | Note | Pri |
|---|---|---|---|---|
| Collapsed one-line "Type a message", expands on focus | MISSING | CT:1025 | Always 3 rows open | P2 |
| Channel dropdown: "SMS" / "WhatsApp" / "Email" (+ FB / IG etc. when connected) | MATCH | CT:574-581, 869-893 | Radio buttons, not a dropdown | - |
| "Internal Comment" tab, yellow, "@ to tag users, Internal comment - visible only to your team." | PARTIAL | CT:95, 580, 1031 | "Internal Note"; no @mentions | P1 |
| @mention users (and the Mention filter) | MISSING | - | | P1 |
| Minimize / expand to fullscreen | PARTIAL | CT:896-913 | Maximize only makes the box taller | P2 |
| SMS "From:" number picker / "To:" | MATCH | CT:928-943, 978-988 | | - |
| Emoji picker | PARTIAL | CT:1045-1066 | 16 fixed emoji. A full `src/lib/emojiData.js` exists uncommitted but is not wired into the composer | P2 |
| "More Options" → "Attach File" › "Upload from System" / "Media Storage" | MATCH | CT:1068-1084 | Separate paperclip button | - |
| "More Options" → "Snippets" › | MATCH | CT:1089, 1250+ | "Insert Snippet" modal | - |
| "More Options" → "Custom Values" › | PARTIAL | CT:1124-1162 | 6 hard-coded fields. The new `MergeFieldPicker` / `mergeFieldCatalog` (uncommitted) is used in bulk and snippet modals but not in the composer | P1 |
| "Request Payment" | PARTIAL | CT:1164-1172; `PaymentLinkPicker.jsx` | Inserts a link into the text, not a payment request | P2 |
| Send split button: "Send" / "Send Later" | MATCH | CT:1201-1243; `ScheduledMessages.jsx` | "Send Now" / "Schedule Send…" | - |
| "Chars: 0 \| Segs: 0" | PARTIAL | CT:544-548 | Segment count is GSM-7 only, so Unicode/Hindi text is counted wrong | P2 |
| Email "From" chip, "From Name" | PARTIAL / MISSING | CT:944-972 | No From Name | P1 |
| Email "CC" / "BCC" | MISSING | - | | P1 |
| Email "Subject" | MATCH | CT:999-1009 | | - |
| Email rich text ("Aa" toolbar), inline image, "Insert Link" | MISSING | CT:1014 | Plain textarea | P1 |
| Email trash (discard draft) | PARTIAL | CT:1176 | "Clear message" does not clear the subject | P2 |

### 6. Right panel
| GHL | Status | Nirantar | Note | Pri |
|---|---|---|---|---|
| Icon rail: Contact, Activities, Associations, Opportunities, Tasks, Notes, Appointments, Documents, Payments, Agent logs | PARTIAL | CP:850-856 | Text tabs Contact / Business / Notes / DND. Missing Activities, Tasks, Appointments, Documents, Payments, AI logs | P1 (Tasks, Appointments, Activities), P2 (rest) |
| Opportunities with "Add" | PARTIAL | CP:959-980 | Read-only list, shown only when the contact has some | P1 |
| Contact card: name + "View contact details", "Owner", "Followers", "Tags (n)" add/remove | MATCH | CP:682-846 | | - |
| Tabs "All fields" / "DND" / "Actions" | PARTIAL | CP:850-856, 1416-1439 | DND matches; no All fields or Actions tab | P1 |
| "Search fields and folders" | MATCH | CP:894-903 | | - |
| Field folders "Contact" / "General Info" / "Additional Info" (custom fields) | PARTIAL | CP:905-957 | Fixed fields only; custom fields are not shown | P1 |
| Actions tab: "Opportunities" (Add), "Workflows", "Client portal" | MISSING | - | Adding to a workflow exists only as a bulk action | P1 |
| Footer "Created by: CSV import", "Created on", "Audit logs" | MISSING | CP:1443-1474 | | P2 |

### 7. Manual Actions / Snippets / Trigger Links
| GHL | Status | Nirantar | Note | Pri |
|---|---|---|---|---|
| Manual Actions intro, Workflow / Assignee filters, table (Contacts / Workflow / Assigned To / Type / Status / Date Added), Previous / Next | MATCH | `ManualActionsView.jsx`:201-290 | | - |
| "Let's Start" (work the queue call by call) | MISSING | - | | P1 |
| Empty state "Good Work! You have no pending tasks" | PARTIAL | `ManualActionsView.jsx`:239 | "No pending manual actions" | P2 |
| Snippets: "New Folder", "New Snippet" → "Add Text Snippet" / "Add Email Snippet", "All Snippets" / "Folders", Search, table Name / Body / Folder / Type / Date Updated, row menu Move to Folder / Edit / Duplicate / Delete | MATCH | `SnippetsView.jsx`:384-849 | | - |
| Trigger Links: "Link" / "Analyze" tabs, "Add Link", Search | MATCH | `TriggerLinksView.jsx`:116-142 | | - |
| Trigger Links table Name / Link URL / Link Key / Date Added, "Rows per page" | PARTIAL | `TriggerLinksView.jsx`:172-224 | No rows-per-page selector | P2 |

---

## CALENDARS

### 8. Calendar view
| GHL | Status | Nirantar | Note | Pri |
|---|---|---|---|---|
| Tabs "Calendar view" / "Appointment list view" / "Calendar settings" | MATCH | AC:792-800 | | - |
| "Today", prev / next | MATCH | AC:808-818 | | - |
| Range label "Nov 22 – 28, 2026" | PARTIAL | AC:751-754 | Week view shows only "November 2026" | P2 |
| "Day view" / "Week view" / "Month view" | MATCH | AC:824-832 | GHL defaults to Week; Nirantar to Month (AC:179) | P2 |
| Grid corner timezone "GMT -05:00" | MISSING | AC:950 | | P2 |
| "All day" row | PARTIAL | AC:739 | No separate row | P2 |
| Current-time red line | MISSING | AC:946-1011 | | P2 |
| "Manage view": "View by type" All / Appointments / Blocked slots | PARTIAL | AC:1085-1148 | "Filter View"; Blocked is always empty (B4) | P1 |
| Manage view "Filters", "Clear all", "Search users, calendars, or groups", "Users" + "Calendars" checkbox lists | PARTIAL | AC:1085-1148 | Picks one calendar; no Users filter and no multi-select | P1 |
| Drag to reschedule | MATCH | AC:580-626 | See B5 | - |

### 9. "Book appointment" dialog
| GHL | Status | Nirantar | Note | Pri |
|---|---|---|---|---|
| Tabs "Appointment" / "Blocked off time" | MISSING (Blocked) | AC:1554-1778 | There is no way to block time. GHL fields: "User/Calendar", "Appointment title", timezone, "Start time", "End time", "Block time" | P0 |
| "Calendar" | MATCH | AC:1569-1582 | | - |
| "Appointment title" defaulting to `{{contact.name}}` | PARTIAL | AC:1585-1595; CB:683 | Hidden in booking mode; no merge tags | P2 |
| "Add description" | MATCH | AC:1736 | | - |
| "Team member" (Calendar Default) | MISSING | - | Can't choose a round-robin member by hand | P1 |
| "Showing slots in this timezone: (Account timezone)" timezone select | MISSING | AC:1598-1633 | Browser timezone only | P1 |
| "Default" / "Custom" time (slot or free time) | PARTIAL | AC:421, 1598-1657 | Custom time only without a calendar | P1 |
| "Meeting location": "Calendar default" / "Custom" | PARTIAL | AC:1723 | Internal events only | P2 |
| "Select Contact *" with search | PARTIAL | AC:1660-1681 | Plain select with no search, and it requires an email (AC:468) | P0 |
| "Associated objects", "Internal notes" / "Add internal note" | MISSING | - | | P2 |
| Footer "Status : Confirmed" | PARTIAL | AC:1703 | Calendar bookings are always `scheduled` | P1 |
| Status set Confirmed / Unconfirmed / Cancelled / Showed / No-show / Invalid | PARTIAL | AC:137-145 | Has Scheduled / Confirmed / Completed / Rescheduled / Cancelled / No Show | P1 |
| Recurring appointments ("Recurring meeting") | MISSING | - | | P1 |

### 10. Appointment list view
| GHL | Status | Nirantar | Note | Pri |
|---|---|---|---|---|
| "Appointments", "+ New appointment", tabs "Upcoming" / "Cancelled" / "All" | MATCH | AC:1298-1406 | | - |
| "+ Smart list", "Customize list" | PARTIAL | AC:309-328, 1362-1388 | "Save Current View" | P2 |
| "Advanced filters": Calendar, User, Status, Date added, Appointment time, Source, Contact; "+ AND"; "Add filter"; "Clear filters" | MISSING | AC:1329-1341 | Type dropdown only | P1 |
| "Sort by" | PARTIAL | AC:1342-1354 | | P2 |
| "Search by title", "Manage columns" (#, Title, Contact, Status, Appointment time, Calendar, Appointment owner) | MATCH | AC:1307-1400 | No "#" column | - |
| Empty state "No upcoming appointments" + "See all appointments" | MATCH | AC:1410-1439 | | - |

### 11. Calendar settings: list
| GHL | Status | Nirantar | Note | Pri |
|---|---|---|---|---|
| Top tabs "Calendars" / "Preferences" / "Availability" / "Connections" | MATCH | CST:665-674 | | - |
| Sub-tabs "Service menu" / "Rooms" / "Equipment" | MISSING | - | | P2 |
| "All calendars (04)", "Groups", "+ New group" | MATCH | CST:682-706 | | - |
| Filters "Status: All", "Type: All", "Owned by: Anyone", search, "+ New calendar" | MATCH | CST:731-758 | | - |
| Types: Round robin, **Event**, Class booking, Collective booking, Service booking, Personal | PARTIAL | CED:24-30 | No "Event" type | P2 |
| Table: name + "Id: … copy", Group, Type, Status (Active / Inactive), Date updated, Actions | MATCH | CST:799-885 | | - |
| "Share calendar": "Scheduling link" / "One time link" / "Embed code" / "QR code" + "Permanent link" | PARTIAL | CST:1471-1516 | Embed and slug link only | P1 (one-time link), P2 (QR, permanent link) |

### 12. Calendar editor
GHL uses a full page ("Edit - <name>", "Back to calendars list", "Save changes") with a left nav: Basic details, Staff & location, Availability, Booking rules, and Advanced settings (Form & confirmation, Payments, Notifications & policies, Widget appearance, Booking channels). Nirantar uses a modal with the tabs Details / Team / Availability / Booking Form / Notifications (CED:294-316). PARTIAL, P2.

| GHL | Status | Nirantar | Note | Pri |
|---|---|---|---|---|
| "Calendar logo" | MISSING | - | | P2 |
| "Calendar name", "Custom URL", "Group" | MATCH | CED:320-342 | | - |
| "Description" rich text | PARTIAL | CED:330 | Plain textarea | P2 |
| "Meeting invite title", "Meeting color" | MISSING | - | | P2 |
| "Meeting distribution": "Optimize for availability" / "Optimize for equal distribution" | MATCH | CED:397-404 | | - |
| "Contact routing preference", location per staff member | MISSING | CED:371 | | P2 |
| "Recurring meeting" toggle | MISSING | - | | P1 |
| "Meeting interval", "Minimum scheduling notice", "Pre buffer time" / "Post buffer time", "Maximum bookings per day" | MATCH | CED:542-553 | | - |
| "Meeting duration" + "Add another duration" | PARTIAL | CED:343 | One duration only | P2 |
| "Date range" + "Count available days only" | PARTIAL | CED:552 | | P2 |
| "Maximum bookings per slot (per user)" | PARTIAL | CED:392 | Class / Service types only | P2 |
| "Look busy" | MISSING | - | | P2 |
| "Select form" | PARTIAL | CED:558-595 | Built-in question builder | - |
| "Widget order" (form first or date first) | MISSING | - | | P2 |
| "Sticky contacts: Pre-populate fields" | MISSING | - | | P2 |
| "Consent checkbox" | MATCH | CED:596; PB:370 | | - |
| "Guests: Add guests" (Collect guest details / Count only / Require) | PARTIAL | PB:367 | See B3 | P1 |
| "Confirmation page": "Thank you message" / "Redirect URL" | MISSING | PB:392-433 | Fixed confirmation screen | P1 |
| "Meta pixel ID" | MISSING | - | | P2 |
| "Auto-confirm new calendar meetings" | MISSING | CB:690 | | P1 |
| Notifications: "Appointment booked (Status: Unconfirmed)", "(Status: Confirmed)", "Cancellation", "Reschedule", "Reminder", "Follow-Up", each with Email / In-app / SMS / WhatsApp and editable templates | PARTIAL | CED:613-657 | On/off switches plus reminder offsets. No editable templates, WhatsApp, In-app or Follow-Up. | P1 |
| "Assign contacts to their respective calendar team members each time an appointment is booked" | MISSING | CB:654-670 | | P1 |
| "Allow rescheduling of meeting" / "Allow cancellation of meeting" + "link will expire N Minutes before" | PARTIAL | CED:619-620 | No cancel cut-off | P2 |
| "Allow Google / Outlook / iCloud calendar to send invitation / update emails", "Meeting invite notes" | MISSING | - | | P2 |
| Widget appearance: "Allow staff selection during booking", "Calendar cover image", "Neo" / "Classic", Primary / Background color, "Button text", Calendar title / description / details toggles, "Preview widget", "Insert custom code" | MISSING | - | Nothing here exists | P1 (colors, staff selection), P2 (rest) |
| Payments | MISSING | - | Razorpay, per the billing roadmap | P1 |
| Booking channels (Reserve with Google) | PARTIAL | CST:1259-1274 | Info card only | P2 |

### 13. Preferences / Availability / Connections
| GHL | Status | Nirantar | Note | Pri |
|---|---|---|---|---|
| "Week starts on" (in-app and widget), "Time format", "Save preferences" | MATCH | CST:906-937 | | - |
| Widget "Language" | MISSING | - | | P2 |
| "Services": Service menu / Rooms / Equipments toggles | MISSING | - | | P2 |
| Availability: per-staff "Schedules" picker, "Active on (N calendars)", "Timezone", weekly hours with several ranges per day, date overrides | MATCH | CST:997-1152; `WeeklyHoursEditor.jsx` | | - |
| Several named schedules per user ("+ Create schedule", duplicate, delete) | PARTIAL | CST:1012-1035 | One schedule per member | P2 |
| Connections: "My staff", "Activity log", sub-tabs "Calendars" / "Video conferencing" / "Google…", "Connected calendars" + "Add new" | PARTIAL | CST:1173-1200; `src/components/calendar/CalendarIntegrations.jsx`:135 | "My staff" picker does nothing (B7); no iCloud; Zoom disabled | P1 |

### 14. Public booking (PB)
| GHL | Status | Nirantar | Note | Pri |
|---|---|---|---|---|
| Slot picker, timezone select, form, consent | MATCH | `src/components/calendar/SlotPicker.jsx`:74-193; PB:332-381 | | - |
| Guests | PARTIAL | PB:367 | B3 | P1 |
| Thank-you message / redirect URL | MISSING | PB:392-433 | | P1 |
| Reschedule / cancel links | MATCH | PB:426; `src/pages/public/AppointmentManage.jsx`; CB:941-1052 | | - |
| Widget styling (colors, Neo / Classic, cover image) | MISSING | - | | P1 |

---

## Nirantar extras (not in GHL)
- **Conversations:** a Business Accounts tab; the rail filters Unassigned / Awaiting Reply / Internal Notes; a bulk bar (Send SMS / Email, Add to Workflow, Tag, Assign, Export, Delete); "Group by Question"; team-shared read state with Shift+I / Shift+U; a list of scheduled messages; AI reply suggestions; a delivery timeline in Message Info; India DLT help; Trigger Link click analytics.
- **Calendars:** a shared booking page per group; "Copy Hours to Team"; a warning when a schedule's timezone differs from the account's; per-member round-robin priority; booking questions mapped to custom fields; Add to Google / Outlook / .ics links.
