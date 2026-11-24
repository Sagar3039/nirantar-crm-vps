# GHL vs Nirantar: Automation (Workflows) and Sub-account Settings, 2026-11-23

## How this was checked

- **GHL (live, read-only):** sub-account FranNest LLC, opened 2026-11-23.
  - Workflows list, Advanced filters, row menu, Overview and Global Workflow Settings.
  - Builder on an existing empty draft ("New Workflow : 1792732239155"): full trigger picker, full action picker, Settings, Enrollment history and Execution logs. Pickers were closed without choosing anything; nothing was saved or published.
  - Settings: sidebar, Business Profile, Users (edit-user screen, cancelled), Objects, Custom Fields, Labs, Phone System (all 3 tabs) and Email Services.
- **Labels:** every GHL trigger and action label below was read off the live picker, in on-screen order. Labels shown greyed out in GHL (not enabled for this account) are marked *(disabled)*.
- **Nirantar:** code read at HEAD `2eb836d` plus the working tree. Pointers are `file:line`.
  - Trigger catalogue: `src/components/automation/workflowModel.js` (abbreviated **WM**) and `src/components/automation/catalog/extraTriggers.js` (**XT**).
  - Actions: `ACTION_CATALOG` at WM:524.
- **Legend:**
  - Status: **MATCH** = same capability (label may differ); **PARTIAL** = exists but narrower; **MISSING** = nothing equivalent.
  - Priority: **P0** = blocks core use / broken; **P1** = high value for an Indian agency CRM; **P2** = nice to have or niche.

---

## A. Automation: Workflows list

| GHL feature (exact label) | Ours | Pointer | Priority |
|---|---|---|---|
| Tabs: "All workflows" / "Needs review (0)" / "Deleted" | MATCH (All / Needs Review / Deleted) | `src/pages/account/AccountAutomation.jsx:77`, `:508-510` | - |
| "+ New smart list" (saved list views) | MISSING | - | P2 |
| "Customize list" (choose columns) | MISSING. Columns are fixed: Name, Status, Trigger, Enrolled, Active, Completed, Goal, Failed, Last Updated, Created By, Folder | `AccountAutomation.jsx` (SortTh headers) | P2 |
| "Create folder", folder breadcrumb ("Home"), Move to folder | MATCH. Nested folders, drag-and-drop, delete plan | `AccountAutomation.jsx:91-93`, `src/components/automation/list/FolderDialogs.jsx` | - |
| "Build using AI" (describe the workflow; AI builds it) | MISSING | - | P1 |
| "Create workflow" (scratch / recipes) | MATCH. RecipePicker with 18 recipes | `src/components/automation/list/RecipePicker.jsx`, `src/components/automation/workflowTemplates.js:42-299` | - |
| Advanced filters: Workflow name, Status, Trigger type, **Action type**, **Updated by**, **Tags**, Created on | PARTIAL. Ours has search, status (incl. "Unpublished Changes"), trigger, created from/to. Missing: Action type, Updated by, workflow Tags | `AccountAutomation.jsx:85`, `:156-168`, `:532-541` | P2 |
| Search | MATCH | `AccountAutomation.jsx:78`, `:165` | - |
| Columns: Total enrolled, Active enrolled, Last updated, Created on, Stats (>) | MATCH, with more counters (Completed, Goal, Failed) | `src/components/automation/list/workflowListModel.js` | - |
| Row menu: Edit workflow, Rename workflow, Open in new tab, Draft workflow (unpublish), Move to folder, Duplicate workflow, Copy to sub-account, Delete workflow | MATCH, plus bulk publish / unpublish / export / import JSON | `AccountAutomation.jsx:299-345`, `:461`, `:562-572`, `src/components/automation/list/TransferDialogs.jsx` | - |
| Workflow tags (labels on a workflow) | MISSING | - | P2 |
| **Overview** tab: Total / Published workflows, Total enrollments, "Workflow enrollments - last 7 weeks" chart, "Error review summary", "Trigger analysis filter" (Attempted / Matched / Unmatched enrollments, 30 days) | PARTIAL. Stat cards, Top Workflows, Failures in last 7 days. No weekly chart and no trigger analysis (attempted vs matched) | `src/components/automation/list/WorkflowStats.jsx:47-93` | P2 |
| **Global Workflow Settings** page | MISSING (no page). See its rows below | - | - |
| ↳ "Default builder for new workflows": Standard builder / Advanced builder; "Who can switch between builders" | MISSING (one builder only) | - | P2 |
| ↳ "Notifications": workflow error e-mail to chosen users | MISSING. Errors show only in the Overview and the logs | - | P1 |
| ↳ "Auto save" toggle | PARTIAL. Autosave is always on (1 s) with no toggle | `src/pages/account/AccountWorkflowBuilder.jsx:37`, `:302` | P2 |
| ↳ "Pause workflow": date ranges (max 15 days, "Annually", up to 15) that pause selected workflows | MISSING | - | P1 |
| ↳ "Workflow AI": AI Builder toggle | MISSING | - | P2 |

## B. Automation: Builder

| GHL feature | Ours | Pointer | Priority |
|---|---|---|---|
| Top tabs: Builder / Settings / Enrollment history / Execution logs | MATCH (same four) | `AccountWorkflowBuilder.jsx:42-45` | - |
| "Test workflow" | MATCH (Test Workflow) | `AccountWorkflowBuilder.jsx:824` | - |
| Draft / Publish toggle, "Saved" indicator, undo / redo | MATCH, plus "Publish changes" draft-over-live and a conflict banner | `AccountWorkflowBuilder.jsx:374-407`, `:568-620`, `:810-811` | - |
| "Standard builder" / Advanced builder switch | MISSING | - | P2 |
| AI prompt box on an empty canvas ("Lead nurturing", "Form automation", "Email campaigns", "More") | MISSING | - | P1 |
| Left rail: comments, errors, stats, notes, share, search, history, AI | PARTIAL. Ours: Issues, Search steps, Version history, Keyboard shortcuts. No canvas comments / notes, no AI assistant | `src/components/automation/BuilderExtras.jsx:21-24` | P2 |
| Zoom, fit, pan, minimap | MATCH | `src/components/automation/Minimap.jsx`, `src/components/automation/useCanvasViewport.js` | - |
| Multiple triggers per workflow | MATCH | WM:960 | - |
| **Settings tab: Contact** "Allow re-entry" | MATCH | `AccountWorkflowBuilder.jsx:1080` | - |
| ↳ "Allow multiple opportunities" (one execution per opportunity) | MISSING | - | P1 |
| ↳ "Stop on response" | MATCH | `AccountWorkflowBuilder.jsx:1089` (`stop_on_response`) | - |
| ↳ **Communication** "Timezone" (Account timezone / contact / fixed) | PARTIAL. Time zone exists only inside the Time Window; no "contact's timezone" option | `BuilderExtras.jsx:207-242` | P2 |
| ↳ "Time window: Specific time" | MATCH | `BuilderExtras.jsx:207` (TimeWindowSettings) | - |
| ↳ "Sender details": default From name, From email, From number for the whole workflow | MISSING at workflow level (set per step only) | `functions/src/automation/runner.js:428` (per-step `from_name`) | P1 |
| ↳ "Mark as read" (conversations this workflow touches) | MISSING | - | P2 |
| **Enrollment history**: date range, "All events", Search contact, refresh; columns Record, Enrollment reason, Date enrolled, Current action, Current status, Next execution on, Actions; 60-day retention | MATCH (status, source, date range, contact; retry, remove, manual add) | `src/components/automation/RunsViews.jsx:289-353` | - |
| **Execution logs**: date range, "All actions", "All statuses", Search contact, refresh, **Export** | PARTIAL. Has status filter and search. Missing: filter by action, date range, **Export (CSV)** | `RunsViews.jsx:587` | P2 |

## C. Triggers: every GHL trigger (live picker order) vs ours

Ours total: 54 trigger types (`engine.VALID_TRIGGERS`). GHL lists about 130.

| GHL category | GHL trigger label | Ours | Pointer | Pri |
|---|---|---|---|---|
| Contact | Birthday reminder | MATCH | WM:295 | - |
| Contact | Contact changed | MATCH (+ "Contact field changed") | WM:273, WM:275 | - |
| Contact | Contact created | MATCH | WM:272 | - |
| Contact | Contact DND | MATCH | WM:288 | - |
| Contact | Contact tag | MATCH (split into Contact tag added / removed) | WM:285-286 | - |
| Contact | Custom date reminder | MATCH | XT:70 | - |
| Contact | Note added | MATCH | XT:83 | - |
| Contact | Note changed | MATCH | XT:88 | - |
| Contact | Task added | MATCH | WM:308 | - |
| Contact | Task reminder | MATCH ("Task due reminder") | XT:99 | - |
| Contact | Contact engagement score | MISSING (scoring rules exist, no trigger) | - | P1 |
| Contact | Task completed | MATCH | WM:312 | - |
| Events | Inbound webhook | MATCH | WM:445 | - |
| Events | Scheduler | MATCH ("Scheduler (recurring)") | XT:214 | - |
| Events | Call details | PARTIAL (Call missed, Call completed; no direction / duration / disposition filters) | WM:387, WM:391 | P2 |
| Events | Email events | PARTIAL (opened, clicked, bounced; no delivered / unsubscribed / complained / failed) | WM:436-438 | P2 |
| Events | Customer replied | MATCH | WM:377 | - |
| Events | Inbound email | PARTIAL (Customer replied with channel = email) | WM:377 | P2 |
| Events | Conversation AI trigger | MISSING | - | P2 |
| Events | Custom trigger *(disabled)* | MISSING | - | P2 |
| Events | Form submitted | MATCH | WM:403 | - |
| Events | Survey submitted | MATCH | XT:125 | - |
| Events | Trigger link clicked | MATCH | WM:432 | - |
| Events | Facebook lead form submitted | MATCH | XT:115 | - |
| Events | TikTok form submitted | MISSING | - | P2 |
| Events | Video tracking | MISSING | - | P2 |
| Events | Number validation | MISSING | - | P2 |
| Events | Messaging error - SMS | MISSING | - | P1 |
| Events | LinkedIn lead form submitted | MISSING (integration is "Coming soon") | - | P2 |
| Events | Funnel/website pageview | MISSING | - | P1 |
| Events | Quiz submitted | MISSING | - | P2 |
| Events | External tracking event | MISSING | - | P2 |
| Events | Prospect generated | MISSING | - | P2 |
| Events | Click to WhatsApp ads | MISSING | - | P1 |
| Events | User replied | MISSING | - | P2 |
| Events | AI studio form submitted | MISSING | - | P2 |
| Events | New review received | MATCH ("Review received") | XT:186 | - |
| Events | Video testimonial received | MISSING | - | P2 |
| Appointments | Appointment status | MATCH | WM:364 | - |
| Appointments | Customer booked appointment | MATCH ("Appointment booked") | WM:357 | - |
| Appointments | Service booking | MISSING (Service calendar type exists) | - | P2 |
| Appointments | Rental booking | MISSING | - | P2 |
| Opportunities | Opportunity status changed | MATCH | WM:330 | - |
| Opportunities | Opportunity created | MATCH | WM:320 | - |
| Opportunities | Opportunity changed | MATCH | WM:334 | - |
| Opportunities | Pipeline stage changed | MATCH | WM:322 | - |
| Opportunities | Stale opportunities | MATCH | WM:342 | - |
| Affiliate | Affiliate created | MISSING | - | P2 |
| Affiliate | New affiliate sales | MISSING | - | P2 |
| Affiliate | Affiliate enrolled in campaign | MISSING | - | P2 |
| Affiliate | Lead created | MISSING | - | P2 |
| Courses | Category started | MISSING | - | P2 |
| Courses | Category completed | MISSING | - | P2 |
| Courses | Lesson started | MISSING | - | P2 |
| Courses | Lesson completed | MATCH | XT:167 | - |
| Courses | New signup | MISSING | - | P2 |
| Courses | Offer access granted | MISSING | - | P2 |
| Courses | Offer access removed | MISSING | - | P2 |
| Courses | Product access granted | MATCH ("Membership access granted") | XT:162 | - |
| Courses | Product access removed | MATCH ("Membership access revoked") | XT:163 | - |
| Courses | Product started | MISSING | - | P2 |
| Courses | Product completed | MATCH ("Course completed") | XT:175 | - |
| Payments | Invoice | PARTIAL (Invoice paid / sent / overdue; no viewed / void / partially-paid status filter) | WM:423, XT:138, XT:141 | P2 |
| Payments | Payment received | MATCH | WM:415 | - |
| Payments | Order form submission | MISSING (no order forms) | - | P1 |
| Payments | Order submitted | MATCH | XT:147 | - |
| Payments | Documents & contracts | MATCH (sent / viewed / signed / completed / declined) | XT:201-205 | - |
| Payments | Estimates | MISSING | - | P2 |
| Payments | Subscription | PARTIAL (started, cancelled; no renewed / failed / past due) | XT:154-155 | P1 |
| Payments | Refund | MATCH ("Refund issued") | XT:150 | - |
| Payments | Coupon code redeemed | MISSING | - | P2 |
| Payments | Coupon code expired | MISSING | - | P2 |
| Payments | Coupon code applied | MISSING | - | P2 |
| Payments | Coupon redemption limit reached | MISSING | - | P2 |
| Ecommerce stores | Shopify abandoned cart (deprecating soon) | MISSING | - | P2 |
| Ecommerce stores | Shopify order placed | MISSING | - | P2 |
| Ecommerce stores | Shopify order fulfilled (deprecating soon) | MISSING | - | P2 |
| Ecommerce stores | Order fulfilled | MISSING | - | P2 |
| Ecommerce stores | Product review submitted | MISSING | - | P2 |
| Ecommerce stores | Abandoned checkout | MISSING | - | P1 |
| Ecommerce stores | Add products to cart | MISSING | - | P2 |
| Ecommerce stores | Product viewed | MISSING | - | P2 |
| IVR | Start IVR trigger | MISSING | - | P2 |
| Facebook/Instagram events | Facebook - Comment(s) on a post *(disabled)* | MISSING | - | P1 |
| Facebook/Instagram events | Instagram - Comment(s) on a post *(disabled)* | MISSING | - | P1 |
| Communities | Private channel access granted | MISSING | - | P2 |
| Communities | Private channel access revoked | MISSING | - | P2 |
| Communities | Group access granted | MISSING | - | P2 |
| Communities | Community group member leaderboard level changed | MISSING | - | P2 |
| Communities | Group access revoked | MISSING | - | P2 |
| Communities | Group post created | MISSING | - | P2 |
| Communities | Requested to join group | MISSING | - | P2 |
| Communities | Group joining request rejected | MISSING | - | P2 |
| Communities | Member registered for group event | MISSING | - | P2 |
| Communities | Group comment created | MISSING | - | P2 |
| Certificates | Certificates issued | MISSING | - | P2 |
| Certificates | Badges issued | MISSING | - | P2 |
| Google ads | Google lead form submitted | MISSING | - | P1 |
| Events management | Event registration *(disabled)* | MISSING | - | P2 |
| Events management | Event checked in *(disabled)* | MISSING | - | P2 |
| Social planner | Social planner posts *(disabled)* | MISSING | - | P2 |
| Associations | Association created (BETA) | MISSING | - | P2 |
| Communication | TikTok - comment(s) on a video | MISSING | - | P2 |
| Communication | Transcript generated | MISSING | - | P2 |
| Communication | Conversations SLA | MISSING | - | P1 |
| Client portal | User login (client portal / memberships) | MISSING | - | P2 |
| Client portal | Client portal file uploaded | MISSING | - | P2 |
| Client portal | User signup (client portal / memberships) | MISSING | - | P2 |
| Apps: Google sheets | New spreadsheet row / New spreadsheet / New worksheet (BETA, polling 5 min) | MISSING | - | P2 |
| Apps: Slack | New mention / User invited to channel / New direct message / New message posted to channel / New reaction added | MISSING | - | P2 |

**Ours but not in GHL's picker:** these exist as filters inside GHL's "Contact changed" / "Opportunity changed".
- Contact status changed (WM:279)
- Assigned user changed (XT:61)
- Opportunity assigned (WM:338)
- Opportunity deleted (WM:350)

## D. Actions: every GHL action (live picker order) vs ours

| GHL category | GHL action label | Ours | Pointer | Pri |
|---|---|---|---|---|
| Contact | Create contact | MISSING | - | P1 |
| Contact | Find contact | MISSING | - | P1 |
| Contact | Update contact field | MATCH | WM:543 | - |
| Contact | Add contact tag | MATCH | WM:541 | - |
| Contact | Remove contact tag | MATCH | WM:542 | - |
| Contact | Assign to user | MATCH | WM:546 | - |
| Contact | Remove assigned user | MATCH | WM:547 | - |
| Contact | Enable/disable DND | MATCH ("Update Do Not Disturb") | WM:548 | - |
| Contact | Add to notes | MATCH ("Add note") | WM:545 | - |
| Contact | Copy contact | MATCH ("Copy contact to sub-account") | WM:550 | - |
| Contact | Delete contact | MISSING | - | P1 |
| Contact | Remove contact followers | MISSING | - | P2 |
| Contact | Edit conversation | MISSING | - | P2 |
| Contact | Add task | MATCH ("Create task") | WM:544 | - |
| Contact | Modify contact engagement score | MISSING | - | P1 |
| Contact | Add contact followers | MISSING | - | P2 |
| Contact | Merge contact | MISSING | - | P2 |
| Contact | Email verification | MISSING | - | P2 |
| Custom objects | Create Associated Record for Contact | MISSING (no custom objects) | - | P2 |
| Custom objects | Update Associated Record for Contact | MISSING | - | P2 |
| Custom objects | Clear fields of Associated Record for Contact | MISSING | - | P2 |
| Communication | Send email | MATCH | WM:529 | - |
| Communication | Send SMS | MATCH | WM:528 | - |
| Communication | Call (connect agent to contact) | MISSING | - | P1 |
| Communication | Voicemail (ringless drop) | MISSING | - | P1 |
| Communication | Messenger | PARTIAL ("Send social / chat message", channel = facebook) | WM:532 | - |
| Communication | Instagram DM | PARTIAL (same step, channel = instagram) | WM:532 | - |
| Communication | Manual action to SMS | MISSING | - | P1 |
| Communication | Manual action to call | MISSING | - | P1 |
| Communication | GMB messaging *(disabled)* | MISSING | - | P2 |
| Communication | Send internal notification | MATCH | WM:533 | - |
| Communication | Send review request | MATCH | WM:534 | - |
| Communication | Conversation AI | MISSING (no hand-off to the AI agent) | - | P1 |
| Communication | Facebook interactive messenger *(disabled)* | MISSING | - | P2 |
| Communication | Instagram interactive messenger *(disabled)* | MISSING | - | P2 |
| Communication | Reply in comments *(disabled)* | MISSING | - | P2 |
| Communication | Appointment booking conversation AI bot | MISSING | - | P2 |
| Communication | Send live chat message | PARTIAL (WM:532, channel = live_chat) | WM:532 | - |
| Communication | Log external call | MISSING | - | P2 |
| Communication | WhatsApp | MATCH (Send WhatsApp + Send WhatsApp template) | WM:530-531 | - |
| Communication | Whatsapp: customer service window check | MISSING (the 24-hour window is not branchable) | - | P1 |
| Communication | Book appointment | MISSING | - | P1 |
| Communication | Update conversation AI bot and status | MISSING | - | P2 |
| Communication | Whatsapp: send flows | MISSING | - | P2 |
| Communication | WhatsApp media | PARTIAL (template header media only) | `src/components/automation/actionFields/WhatsAppTemplateFields.jsx` | P2 |
| Communication | WhatsApp interactive messages (buttons / lists) | MISSING | - | P1 |
| Communication | TikTok interactive messenger | MISSING | - | P2 |
| Communication | Send opt-in message (BETA, disabled) | MISSING | - | P2 |
| Communication | Add internal comments | MISSING | - | P2 |
| Communication | Send RCS | MISSING | - | P2 |
| Communication | RCS interactive message | MISSING | - | P2 |
| Communication | Live chat interactive messenger (BETA) | MISSING | - | P2 |
| Communication | Show WhatsApp typing indicator | MISSING | - | P2 |
| Slack | Send Message | MATCH ("Slack message") | WM:608 | - |
| Slack | Invite user to channel / Find channel by name / Find user by email / Update message / Create channel (BETA) | MISSING | - | P2 |
| Send data | Webhook | MATCH | WM:607 | - |
| Send data | Custom webhook | MATCH (methods, headers, body: `WEBHOOK_METHODS` WM:516) | WM:607 | - |
| Google Sheets | Create spreadsheet row | MATCH ("Add Google Sheets row") | WM:609 | - |
| Google Sheets | Create multiple spreadsheet row(s), Lookup spreadsheet row, Lookup multiple spreadsheet row(s), Update specific spreadsheet row, Update multiple spreadsheet row(s), Update spreadsheet row using lookup, Clear specific spreadsheet row, Clear spreadsheet row using lookup, Format spreadsheet row(s), Remove spreadsheet row(s) | MISSING | - | P2 |
| Internal | If / else | MATCH | WM:581 | - |
| Internal | Router | PARTIAL (If / Else with several branches) | WM:581 | P2 |
| Internal | Loop (BETA) | MISSING | - | P2 |
| Internal | Wait | MATCH (time, event, reply, date) | WM:580, `src/components/automation/actionFields/WaitFields.jsx` | - |
| Internal | Goal event | MATCH | WM:583 | - |
| Internal | Split | MATCH ("A/B split") | WM:582 | - |
| Internal | Update custom value | MATCH | WM:595 | - |
| Internal | Go to | MATCH | WM:584 | - |
| Internal | Date/time formatter | PARTIAL (Math & formatter: add days, format) | WM:203-204 | P2 |
| Internal | Number formatter | PARTIAL (round only) | WM:202 | P2 |
| Internal | Math operation | MATCH (add, subtract, multiply, divide) | WM:198-201 | - |
| Internal | Set event start date | MISSING | - | P1 |
| Internal | Add to workflow | MATCH | WM:587 | - |
| Internal | Remove from workflow | MATCH | WM:588 | - |
| Internal | Array formatter | MISSING | - | P2 |
| Internal | Drip | MATCH | WM:585 | - |
| Internal | Text formatter | MATCH (upper, lower, title, trim, first word, replace) | WM:205-210 | - |
| Internal | Custom code | MISSING | - | P2 |
| Workflow AI | AI Agent | MISSING | - | P2 |
| External AI models | GPT powered by OpenAI | PARTIAL ("AI: write text") | WM:594 | - |
| External AI models | AI image generation | MISSING | - | P2 |
| Eliza | Eliza AI appointment booking / Send to Eliza agent platform | MISSING | - | P2 |
| Appointments | Update appointment status | MATCH | WM:561 | - |
| Appointments | Generate one time booking link | MISSING | - | P1 |
| Appointments | Create appointment / booking note | MISSING | - | P2 |
| Opportunity | Create/update opportunity | MATCH | WM:556 | - |
| Opportunity | Remove opportunity | MATCH | WM:557 | - |
| Opportunity | Remove owner from opportunity | MISSING | - | P2 |
| Opportunity | Find opportunity | MISSING | - | P2 |
| Opportunity | Create opportunity / Update opportunity (separate steps) | MATCH (via Create / update) | WM:556 | - |
| Opportunity | Remove follower(s) from opportunity | MATCH | WM:560 | - |
| Opportunity | Add follower(s) to opportunity | MATCH | WM:559 | - |
| Opportunity | Add owner to opportunity | MATCH ("Assign opportunity owner") | WM:558 | - |
| Opportunity | Associate / Remove / Create / Update / Add associated record(s) of an opportunity (BETA, disabled) | MISSING | - | P2 |
| Payments | Stripe one time charge | MISSING (also no Razorpay charge on file) | - | P1 |
| Payments | Send estimate | MISSING | - | P2 |
| Payments | Send documents & contracts | MATCH | WM:574 | - |
| Payments | Send invoice | MATCH ("Send invoice / text-to-pay") | WM:567 | - |
| Payments | Send recurring invoice | MISSING | - | P2 |
| Payments | Update inventory | MISSING | - | P2 |
| Marketing | Add to Google Analytics | MISSING | - | P2 |
| Marketing | Add to Google Ads (offline conversion) | MISSING | - | P1 |
| Marketing | Facebook - Add to custom audience | MISSING | - | P1 |
| Marketing | Facebook - Remove from custom audience | MISSING | - | P1 |
| Marketing | Meta conversion API | MISSING | - | P1 |
| Marketing | Generate marketing audit report | MISSING | - | P2 |
| Affiliate | Add to affiliate manager / Update affiliate / Add to affiliate campaign / Remove from affiliate campaign / Add leads under an affiliate / Add manual sales for an affiliate | MISSING | - | P2 |
| Membership | Course grant offer / Course revoke offer | MISSING (no offers) | - | P2 |
| Membership | Grant course access / Revoke course access | MATCH ("Membership access") | WM:568 | - |
| IVR | Gather input on call, SAY OR PLAY MESSAGE, Connect to call, End call, Record voicemail (need Start IVR trigger) | MISSING | - | P2 |
| Certificates | Issue certificate / Issue badge | MISSING | - | P2 |
| Agent Studio | (not expanded) | MISSING | - | P2 |

**Ours but not in GHL:**
- End workflow (WM:586)
- Send one-time code (WM:535)
- Add to campaign (WM:601)
- Remove opportunity (also in GHL)

---

## E. Sub-account Settings

**GHL settings sidebar (live):**
- MY BUSINESS: Business Profile, Billing, Users, Opportunities & Pipelines
- BUSINESS SERVICES: Calendars, Email Services, Phone System, WhatsApp
- OTHER SETTINGS: Objects, Custom Fields, Custom Values, Import Data, Manage Scoring, Domains & URL Redirects, External Tracking, Integrations, Private Integrations, Tags, Labs (New), Audit Logs, Brand Boards

**Ours** (`src/components/SubAccountLayout.jsx:152-195`):
- MY BUSINESS: Business Profile, Profile & Password, Billing, My Staff, Opportunities & Pipelines
- BUSINESS SERVICES: Calendars, Email Synchronization, Email Services, Phone System, SMS Provider, WhatsApp, Chat Widget, Compliance
- OTHER SETTINGS: Custom Fields, Custom Values, Import Data, Export & Delete Data, Manage Scoring, Domains & URL Redirects, External Tracking, Integrations, Conversation Providers, Tags, Media Storage Usage, Audit Logs, Version History, Brand Boards

Missing from our sidebar: **Objects**, **Private Integrations**, **Labs**.

| Screen / feature (GHL label) | Ours | Pointer | Pri |
|---|---|---|---|
| **Business Profile.** General Information: Location ID, Business Logo, Friendly / Legal Business Name, Business Email / Phone, Branded Domain, Website, Niche, Currency | MATCH | `src/components/settings/BasicDetailsTab.jsx:518-737` | - |
| ↳ Business Physical Address + Time Zone | MATCH | `BasicDetailsTab.jsx:910-1010` | - |
| ↳ "Platform Language", "Outbound communication language for custom values" | MISSING (removed on purpose) | `BasicDetailsTab.jsx:119` | P2 |
| ↳ Business Information: Type, Industry, Registration ID Type / Number, "Not registered", Regions of Operations | MATCH | `BasicDetailsTab.jsx:778-864` | - |
| ↳ Authorized Representative | MATCH | `BasicDetailsTab.jsx:1045` | - |
| ↳ General: merge FB Messenger / lead-form contacts, Disable Contact Timezone, Bot Detection, Verify Email on first send, Unsubscribe link with custom text | MATCH | `BasicDetailsTab.jsx:1140` | - |
| ↳ Contact Deduplication Preferences: Allow Duplicate Contact, find by, second preference | MATCH | `BasicDetailsTab.jsx:1284-1333` | - |
| ↳ "Go To Missed Call Textback Settings" | **BROKEN LINK.** Our banner says it moved to Phone System, but no phone page has the setting. Only a workflow recipe exists (`workflowTemplates.js:178`) | `BasicDetailsTab.jsx:1336-1356` | **P0** |
| **My Profile** (personal info, password, signature, 2FA, calendar connections) | PARTIAL. "Profile & Password" is read-only plus change password and email sync. No self-service signature or avatar; 2FA is agency-only | `src/pages/account/AccountSettings.jsx:71-267`, `src/components/settings/agency/TwoFactorSettings.jsx` | P1 |
| **Billing** (brief) | MATCH (Wallet, Usage, Subscription, Payment Methods, Invoices, Billing Details) | `src/components/billing/SubAccountBilling.jsx:19-26` | - |
| **Users** list: User role filter, search, Add user, edit / delete / (disable) | MATCH (Staff and Invitation Links) | `src/components/settings/SubAccountStaffManager.jsx:945-946` | - |
| ↳ Edit user tabs: User info, Roles & permissions, Call & voicemail, User availability, Calendar configuration, Notification settings | MATCH (User Info, Roles & Permissions, Call & Voicemail, Availability, Calendar, Notifications) | `SubAccountStaffManager.jsx:145-150` | - |
| ↳ User info: Forgot Password, Advanced settings, per-user Calendar, Signature (rich editor, toggle "Add signature to outgoing emails") | PARTIAL (signature is plain; no per-user calendar pick) | `SubAccountStaffManager.jsx:1608` | P2 |
| ↳ Roles & permissions: role, "Restrict data visibility to only assigned data", Search permissions; ~41 modules: Account Billing, Account Settings, Account Tools, AI Agents, AI Studio, ASK AI, Audit Logs, Automation, Blogs, Calendars, Certificates, Communities, Contacts, Conversations, Creator Studio, Dashboard, Forms, Funnels, Gift Cards, Gokollab, Integrations, Launchpad, Loyalty, Marketing, Medias, Memberships, Opportunities, Orders, Payment Settings, Payments, Products, QR Codes, Reputations, Sub-Accounts, Subscriptions, Surveys, Taxes, Transactions, User Management, WhatsApp, WordPress | PARTIAL. 8 modules (AI Agents, Account Tools, Automation, Calendars, Contacts, Conversations, Opportunities, Payments); "only assigned opportunities" only; no permission search. Toggles were cut to the ones actually enforced (TEAM_PERMISSIONS_2026-11-22). Missing enforced modules: Marketing, Sites / Funnels / Forms, Reputation, Reporting / Dashboard, Memberships, Media | `src/lib/permissions.js:24`, `SubAccountStaffManager.jsx:1630-1794` | P1 |
| ↳ Call & voicemail (per-user voicemail, timeout) | PARTIAL (forwarding only; fixed 20 s) | `SubAccountStaffManager.jsx:1859-1918` | P2 |
| **Opportunities & Pipelines** | MATCH (pipelines CRUD, default pipeline, multiple opportunities, lost reasons) | `src/components/settings/subaccount/PipelinesSettings.jsx:197-297` | - |
| **Calendars** settings (Calendars, Preferences, Availability, Connections) | MATCH; Zoom disabled until OAuth keys are set | `src/components/settings/CalendarSettingsTab.jsx:669-672`, `:1249` | P2 |
| **Phone System** tabs: Phone numbers (Phone Numbers / **Number Pools**, Friendly Name, Forwarding Number, Call Timeout, **Add Number**) | PARTIAL (lists Twilio numbers, set default, disconnect; cannot buy; no pools, friendly name or per-number forwarding / timeout) | `src/components/settings/SubAccountPhoneSystem.jsx:177-267` | P1 |
| ↳ Voice: "Voicemail & Missed Call TextBack" (Incoming Call Timeout, Voicemail Audio upload, Missed Call Text Back), "Call Scripts", "Custom Dispositions", "VoIP deskphone (SIP)", "Other Settings" | MISSING (none of the five) | - | **P0** (missed-call text-back is a core GHL selling point and our UI points to it) |
| ↳ Additional Settings: Telephony Provider (agency-only) | MATCH-ish ("SMS Provider": Twilio / MSG91) | `src/components/settings/subaccount/SmsProviderSettings.jsx:14` | - |
| **Email Services** tabs: SMTP Service (default provider, Add Service, **Dedicated Domain**), Reply & Forward Settings, Email Analytics, Risk Assessment, Bounce Classification, Postmaster Tools | PARTIAL. SendGrid API key, sender and test only. Missing: SMTP / Mailgun providers, dedicated sending domain with DNS (SPF / DKIM / DMARC) wizard, reply & forward settings, analytics, bounce classification | `src/components/settings/EmailServicesSettings.jsx:149-248` | P1 |
| **WhatsApp** | MATCH+ (Twilio or Meta Cloud API, templates manager) | `src/components/settings/subaccount/WhatsAppChannelSettings.jsx:296-305`, `WhatsAppTemplatesManager.jsx:211` | - |
| **Conversation providers** | PARTIAL (read-only status) | `src/components/settings/subaccount/ConversationProviders.jsx:49-93` | P2 |
| **Objects**: Standard objects (Opportunities, Contacts, Companies), "+ Add custom object", fields and relations | MISSING | - | P2 |
| **Custom Fields**: object tabs All / Contact / Opportunity / Company; Fields / Folders; filters Field type / Created / Source; 6/7 columns; Key `{{contact.x}}`; types incl. Single line, Multi line, Text box list, Number, Phone, Monetary, Dropdown (single), Dropdown (multiple), Radio, Checkbox, Date & time, File upload, Signature, Email | PARTIAL. Folders, filters, columns and merge keys match. **Only 6 field types**: Single line, Number, Date, Checkbox, Dropdown, Paragraph | `src/components/settings/CustomFieldsManager.jsx:22-31`, `:488-493` | P1 |
| **Custom Values** (folders) | MATCH | `src/components/settings/CustomValuesManager.jsx:70-77` | - |
| **Import Data** | MATCH (CSV, HubSpot, history) | `src/components/settings/ImportDataSection.jsx:288-523` | - |
| **Manage Scoring** | PARTIAL (rule points from tag / field / source; no engagement events; no score-change trigger or action) | `src/components/settings/subaccount/ScoringRules.jsx:17-128` | P1 |
| **Domains & URL Redirects** | PARTIAL (redirects CRUD; domain connection lives in Sites, not here) | `src/components/settings/subaccount/UrlRedirects.jsx:155-249` | P2 |
| **External Tracking** | MATCH | `src/components/settings/subaccount/ExternalTracking.jsx:64-88` | - |
| **Integrations** | PARTIAL (Google / Outlook calendar and mail, WhatsApp, Stripe, FB / IG messaging and lead ads work; LinkedIn / TikTok / Google lead ads, Xero, QuickBooks "Coming soon") | `src/components/settings/IntegrationsView.jsx:21-67` | P1 (Google lead ads) |
| **Private Integrations** (sub-account API tokens with scopes) | MISSING at sub-account level (agency API keys only) | `src/pages/Settings.jsx:189` | P2 |
| **Tags** | MATCH+ (categories, nested, bulk) | `src/components/settings/TagsManager.jsx:1227-1314` | - |
| **Labs**: per-sub-account beta toggles with description, "Activate now - Live in N days", "Submit Feedback", search | MISSING at sub-account level (3 agency flags) | `src/components/settings/agency/labs.js:2-6` | P2 |
| **Audit Logs** | MATCH | `AccountSettings.jsx:419`, `src/components/audit/AuditLogsView` | - |
| **Brand Boards** | MATCH | `AccountSettings.jsx:421-426` | - |
| Media (GHL: top-level Media Storage) | MATCH (top-level page plus a usage tab in settings) | `src/pages/account/AccountMediaStorage.jsx`, `src/components/settings/subaccount/MediaStorageUsage.jsx:54-66` | - |
| Smart list settings | Not a GHL settings item; ours lives in Contacts | `src/components/contacts/SmartListsTab.jsx` | - |
| Company / brand | Business Profile + Brand Boards (agency company in `src/components/settings/AgencyCompanySettings.jsx`) | - | - |

**Extras we have that GHL keeps elsewhere or lacks:**
- India DLT compliance (`src/components/settings/subaccount/DltRegistry.jsx`)
- SMS Provider: MSG91
- Chat Widget settings
- Export & Delete Data
- Version History

---

## F. Top gaps (priority order)

1. **P0: Missed Call Text-Back / Voicemail settings missing; our Business Profile banner points to a setting that does not exist.**
   - Banner: `BasicDetailsTab.jsx:1336-1356`.
   - Needed: Phone System > Voice with Incoming Call Timeout, Voicemail Audio and Missed Call Text Back.
2. **P0/P1: Phone System depth.**
   - Missing: Number Pools, buy / Add Number, per-number Friendly Name / Forwarding / Call Timeout.
   - Missing: Call Scripts, Custom Dispositions, SIP.
   - Code: `SubAccountPhoneSystem.jsx`.
3. **P1: Custom field types.**
   - Ours has 6 types. Missing: Multi-select, Radio, Phone, Monetary, Email, File upload, Signature, Text box list (`CustomFieldsManager.jsx:23-30`).
   - Forms and workflow conditions inherit the gap.
4. **P1: Ads and attribution actions.**
   - Meta conversion API.
   - Facebook custom audience add / remove.
   - Add to Google Ads.
5. **P1: Lead-source triggers.**
   - Google lead form submitted.
   - Click to WhatsApp ads.
   - Funnel/website pageview.
   - FB / IG comment on post.
6. **P1: Contact CRUD actions.** Create contact, Find contact, Delete contact.
7. **P1: Calling and manual steps.**
   - Call, Voicemail drop.
   - Manual action to SMS, Manual action to call (needs a task queue for staff).
8. **P1: Conversation AI and appointments in workflows.**
   - Conversation AI hand-off, Book appointment, Generate one time booking link.
   - "Whatsapp: customer service window check" and WhatsApp interactive messages.
9. **P1: Workflow-level settings.**
   - "Allow multiple opportunities".
   - Default Sender details (From name / email / number).
   - Mark as read.
   - Contact time-zone option.
10. **P1: Global Workflow Settings page.**
    - Error e-mail notifications.
    - Pause workflows by date range.
11. **P1: AI builder.**
    - "Build using AI" on the list.
    - AI prompt on an empty canvas.
12. **P1: Staff permissions matrix breadth.**
    - 8 modules vs about 41.
    - Missing enforced modules: Marketing, Sites / Funnels / Forms, Reputation, Reporting / Dashboard, Memberships, Media; plus permission search.
13. **P1: Email Services.**
    - Dedicated sending domain with DNS wizard.
    - SMTP / Mailgun providers.
    - Reply & Forward settings.
    - Bounce / analytics tabs.
14. **P1: Engagement scoring loop.**
    - "Contact engagement score" trigger and "Modify contact engagement score" action.
    - Scoring rules have no event-based points.
15. **P1: Ecommerce / payments triggers and actions.**
    - Abandoned checkout, Order form submission, Subscription renew / fail, one-time charge (Razorpay).

**Next tier (P2):**
- Communities, Courses (category / lesson started, offers), Affiliate, Certificates, IVR, Google Sheets and Slack app depth, Custom objects.
- Sub-account Labs and Private Integrations.
- Execution log Export and action / date filters.
- List "Customize list" / smart lists / Action-type, Updated-by and Tags filters.
- Overview weekly chart and trigger analysis.
- Loop, Array formatter, Custom code, AI image generation.
