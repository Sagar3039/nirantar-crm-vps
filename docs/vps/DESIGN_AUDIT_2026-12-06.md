# Design audit, 2026-12-06

Scope: the **95 pages** of Part 6 of the feature guide, one row each below: sub-account menu (18), sub-account settings
(27), agency menu (8), Agency Settings (16, incl. the default My Profile view), platform console (8) and Platform
Settings (one row per section: the landing view plus all 18 sections). Live site, signed in as platform admin,
sub-account "Testing". **Coverage: 95/95 pages checked by script and by eye.**

How it was checked:

- **Every page, by script**, at 1440, 768 and 375 px (same-origin frames in the owner's Chrome): sideways overflow of
  the page, number of `h1`, buttons and links without an accessible name, inputs without a label, images without
  `alt`, text under 11 px, and WCAG contrast of every visible text node in dark and (at 1440) light. Raw numbers per
  page: `docs/vps/design-audit-2026-12-06.json` (counts and colour pairs only; no names, e-mails or page text). The
  live site does not have this branch yet, so the file is the **before** state.
- **By eye, every page**: desktop dark, desktop light and 375 px side by side ("Checked by eye" column: D = dark
  1440, L = light 1440, M = 375 px).
- **Code rules** (`web-design-guidelines` / `DESIGN-SYSTEM.md`): focus states, `outline-none` without a replacement,
  hand-built dialogs, `div onClick`, `transition-all`, `window.confirm`, autocomplete on secret fields.

Severity: **high** = most users see it on most-used screens, a page is unusable, or data can go wrong; **medium** =
visible defect or keyboard/screen-reader blocker on one screen; **low** = polish.

## Findings that apply to many pages

| # | Problem | Pages | Severity | Status |
| --- | --- | --- | --- | --- |
| G1 | Secondary text (`text-ink-4`: dates, "—" placeholders, counts, "Overdue/Due today", "4 articles") at 2.9-3.5:1 in dark, under WCAG AA. Used on 850+ places. | 26 of 95 pages had failing text in dark; Contacts 39 nodes, Billing 20 | high | **Fixed**: token raised to 4.6-5.3:1 on every ground in both themes; theme test requires 4.5 |
| G2 | Every `PageTabs` strip shows a 1px vertical scrollbar thumb at its right end. | every page with tabs | high | **Fixed** in the kit; `.no-scrollbar` utility defined (it was used by 3 files but missing) |
| G3 | Hand-built dialogs and drawers: no Escape, Tab leaves the dialog, focus not returned. | 11 dialogs + sub-account switcher | medium | **Fixed**: `useDialogKeys` hook; test fails for any new hand-built dialog without it |
| G4 | A table's scroll box is not a containing block: an `sr-only` header span escaped it and made the page 800px wide at 375px. | Platform > Users, Platform > Sub-Accounts | high (mobile) | **Fixed** globally with one CSS rule |
| G5 | Filter selects with `outline-none` and no focus style. | Agency Sub-Accounts, Platform Sub-Accounts, Platform Users | medium | **Fixed**; test scans every `<select>` |
| G6 | Phone number inputs unnamed when no label points at them. | Business Profile, Conversations contact panel | medium | **Fixed** |
| G7 | Hand-rolled "Rows per page" pagers, selects unlabeled. | Custom Fields, Custom Values, Tags | medium | **Fixed** (round 2): all three use the kit `<Pagination>` |
| G8 | Dashboard and Calendars in a narrow centred column; GHL uses full width. | Dashboard, Calendars | low | **Fixed** (round 2): `<Page width="full">` on sub-account and agency Dashboard and Calendars |
| G9 | Destructive buttons are a red tint, GHL confirms with solid red. | all confirm dialogs | low | **Fixed** (round 2): `destructive` variant is white on red-600; confirmAction and FormDialog use it |
| G10 | **Kit `Section` header at 375 px**: the actions (button, status pill, switch) kept their width and squeezed the title and description to one or two words per line. | Reporting, Phone System, Export & Delete Data (Recycle Bin), Domains, Agency System Emails, Platform Settings (Overview, WhatsApp, Sign-ups, Legal, Support, Email, SMS, Social, Media, Payments, GST, History…) | medium | **Fixed** in the kit: header wraps, title keeps at least 12rem |
| G11 | **Kit `Segmented` at 375 px**: labels broke inside a pill ("7 / days", "Foundational / Setup"). | Dashboard, Agency Launchpad, Agency Dashboard | low | **Fixed** in the kit: nowrap, scrolls sideways |
| G12 | **Secret fields take the saved login.** Chrome ignores `autocomplete="off"` on password inputs and filled the owner's own e-mail and password into the agency Twilio "Account SID" and "Auth token" boxes; pressing Save would have sent them as Twilio credentials. Same pattern on 6 more secret fields. | Agency Settings > Phone Integration (2 forms), SMS Provider auth key, Calendar integrations, Social connect, workflow webhook auth (2) | high | **Fixed**: `autoComplete="new-password"`; test fails for any password input with `autocomplete="off"` |

## Page by page

`ok` = nothing found beyond the shared rows above. Checked by eye: D = desktop dark, L = desktop light, M = 375 px.
"Script" = what the per-page script flagged on the live (before) build.

### Sub-account menu (18)

| # | Page | Problems | Sev. | Status | Checked by eye (D / L / M) |
| --- | --- | --- | --- | --- | --- |
| 1 | Launchpad | ok | – | – | D / L / M |
| 2 | Dashboard | G1; G8; G11 (range pills wrapped at 375) | low | G1, G11 fixed | D / L / M |
| 3 | Conversations | G1; G6; at 375 the list search shrinks to "Searc" beside two filters; "Save Details" clipped in the contact panel at 1440 | medium | G1, G6 fixed; 375 search not fixed | D / L / M |
| 4 | Call Recordings | ok | – | – | D / L / M |
| 5 | Calendars | G2; G8; month grid cramped at 375 (day names cut) | medium | G2 fixed | D / L / M |
| 6 | Contacts | G1 (39 nodes); G2; saved-view chips collapsed to 2px at 375 | high | fixed | D / L / M |
| 7 | Opportunities | G1, G2; "Unassigned" card badge was purple (design system: one accent) | medium | fixed | D / L / M |
| 8 | Payments | G2 | – | fixed | D / L / M |
| 9 | Documents & Contracts | button "New document" not Title Case | low | not fixed | D / L / M |
| 10 | AI Agents | ok | – | – | D / L / M |
| 11 | Marketing | G2 | – | fixed | D / L / M |
| 12 | Automation | G1 (9) | – | fixed | D / L / M |
| 13 | Sites | ok | – | – | D / L / M |
| 14 | Memberships | course title truncated at 375 | low | not fixed | D / L / M |
| 15 | Media Storage | ok (3 "unlabelled" inputs are hidden file pickers behind labelled buttons) | – | – | D / L / M |
| 16 | Reputation | ok | – | – | D / L / M |
| 17 | Reporting | G10 ("Growth by Month" squeezed at 375) | medium | fixed | D / L / M |
| 18 | App Marketplace | card buttons wrap to two lines at 375 | low | not fixed | D / L / M |

### Sub-account settings (27)

| # | Page | Problems | Sev. | Status | Checked by eye (D / L / M) |
| --- | --- | --- | --- | --- | --- |
| 19 | Business Profile | G6 (2); Location ID ran past the card edge at 375; Business Email truncated beside "Change" | medium | G6 + Location ID fixed | D / L / M |
| 20 | Profile & Password | ok | – | – | D / L / M |
| 21 | Billing | G1 (20 nodes) | – | fixed | D / L / M |
| 22 | My Staff | ok | – | – | D / L / M |
| 23 | Opportunities & Pipelines | pipeline names truncated at 375 | low | not fixed | D / L / M |
| 24 | Calendars | G1 | – | fixed | D / L / M |
| 25 | Email Synchronization | sidebar label "Email Synchroni…" truncated next to its badge | low | not fixed | D / L / M |
| 26 | Email Services | sender display name reads "Nirantar CRM.ws" (stored data, old brand) | low | owner: data | D / L / M |
| 27 | Phone System | G10 ("Assigned Numbers") | medium | fixed | D / L / M |
| 28 | SMS Provider | G12 (auth key) | high | fixed | D / L / M |
| 29 | WhatsApp | ok | – | – | D / L / M |
| 30 | Chat Widget | ok (white on the chosen brand colour in the preview is the customer's choice) | – | – | D / L / M |
| 31 | Compliance | ok | – | – | D / L / M |
| 32 | Custom Fields | G7; link-blue "Created" header 3.7:1 | medium | label fixed | D / L / M |
| 33 | Custom Values | G7 | medium | label fixed | D / L / M |
| 34 | Import Data | G3 (log dialog) | medium | fixed | D / L / M |
| 35 | Export & Delete Data | G10 (Recycle Bin header one word per line at 375) | medium | fixed | D / L / M |
| 36 | Manage Scoring | ok | – | – | D / L / M |
| 37 | Domains & URL Redirects | G10 ("URL Redirects") | low | fixed | D / L / M |
| 38 | External Tracking | ok | – | – | D / L / M |
| 39 | Integrations | G1 | – | fixed | D / L / M |
| 40 | Conversation Providers | ok | – | – | D / L / M |
| 41 | Tags | G7 | medium | label fixed | D / L / M |
| 42 | Media Storage Usage | ok | – | – | D / L / M |
| 43 | Audit Logs | G1 | – | fixed | D / L / M |
| 44 | Version History | ok | – | – | D / L / M |
| 45 | Brand Boards | colour pickers named only by `title` (acceptable) | low | – | D / L / M |

### Agency menu (8)

| # | Page | Problems | Sev. | Status | Checked by eye (D / L / M) |
| --- | --- | --- | --- | --- | --- |
| 46 | Launchpad | G1; G11 ("Foundational / Setup") | low | fixed | D / L / M |
| 47 | Agency Dashboard | G11 | low | fixed | D / L / M |
| 48 | Sub-Accounts | G5; "being permanently deleted" banner cramped beside "Undo Delete" at 375 | medium | G5 fixed | D / L / M |
| 49 | Account Snapshots | ok | – | – | D / L / M |
| 50 | Reselling | **page crashes** ("This page ran into a problem"): `Reselling.jsx:172` reads `ov.stripe_connect.connected` when `stripe_connect` is null | high | handed to QA | D / L / M (error screen) |
| 51 | Add-Ons | ok (first run caught it before its `h1` arrived; second run: one `h1`) | – | – | D / L / M |
| 52 | Affiliate Portal | ok (same as Add-Ons) | – | – | D / L / M |
| 53 | Template Library | ok | – | – | D / L / M |

### Agency Settings (16)

| # | Page | Problems | Sev. | Status | Checked by eye (D / L / M) |
| --- | --- | --- | --- | --- | --- |
| 54 | Agency Settings (default view, `/settings`) | ok (opens My Profile; phone menu becomes a select) | – | – | D / L / M |
| 55 | My Profile | ok | – | – | D / L / M |
| 56 | Company | G1 | – | fixed | D / L / M |
| 57 | Team | ok | – | – | D / L / M |
| 58 | Billing | G1 | – | fixed | D / L / M |
| 59 | Stripe | ok | – | – | D / L / M |
| 60 | Phone Integration | **G12**: Account SID showed the owner's login e-mail, Auth token the saved password (Chrome autofill) | high | fixed | D / L / M |
| 61 | Email Services | shows a red error "Open a sub-account to change its email settings." with Try Again on the agency page | medium | functional: to QA | D / L / M |
| 62 | System Emails | G10 ("Team Invite" beside its switch) | low | fixed | D / L / M |
| 63 | Announcements | G1 | – | fixed | D / L / M |
| 64 | API Keys | ok | – | – | D / L / M |
| 65 | Custom Menu Links | ok | – | – | D / L / M |
| 66 | Audit Logs | G1 | – | fixed | D / L / M |
| 67 | Media Storage Usage | ok | – | – | D / L / M |
| 68 | Data & Deletion | ok | – | – | D / L / M |
| 69 | Labs | ok | – | – | D / L / M |

### Platform console (8)

| # | Page | Problems | Sev. | Status | Checked by eye (D / L / M) |
| --- | --- | --- | --- | --- | --- |
| 70 | Overview | ok | – | – | D / L / M |
| 71 | Agencies | ok | – | – | D / L / M |
| 72 | Sub-Accounts | G4 (page 328px too wide at 375); G5 | high | fixed | D / L / M |
| 73 | Users & Roles | G4 (434px too wide at 375); G5 | high | fixed | D / L / M |
| 74 | Support Desk | G2 on both strips | high | fixed | D / L / M |
| 75 | Customer Support | ok | – | – | D / L / M |
| 76 | Suggestions | empty state reads "Nothing here: on the board" | low | not fixed (wording) | D / L / M |
| 77 | Platform Settings (landing view) | G10 (Overview header) | medium | fixed | D / L / M |

### Platform Settings sections (18)

| # | Section | Problems | Sev. | Status | Checked by eye (D / L / M) |
| --- | --- | --- | --- | --- | --- |
| 78 | Overview | G10 | medium | fixed | D / L / M |
| 79 | Sign-ups & Maintenance | G10 | low | fixed | D / L / M |
| 80 | New Agency Defaults | G10 | low | fixed | D / L / M |
| 81 | Legal Links | G10 | low | fixed | D / L / M |
| 82 | Customer Support | G10 | low | fixed | D / L / M |
| 83 | Email (AWS SES) | G10; the section shows "not authorized to perform ses:GetAccount" for the sending role | medium | G10 fixed; SES permission: owner | D / L / M |
| 84 | SMS & Calls | G10 | low | fixed | D / L / M |
| 85 | WhatsApp | G10 (title one word per line beside "Start a WhatsApp test") | medium | fixed | D / L / M |
| 86 | System Workflows | G10 | low | fixed | D / L / M |
| 87 | Broadcasts | G10; empty state follows the kit | low | fixed | D / L / M |
| 88 | Delivery Log | ok (table scrolls inside its box at 375) | – | – | D / L / M |
| 89 | Facebook & Instagram | G10 | low | fixed | D / L / M |
| 90 | Lead Ads | G10 | low | fixed | D / L / M |
| 91 | Social Planner Apps | G10 | low | fixed | D / L / M |
| 92 | Media Storage Apps | G10 | low | fixed | D / L / M |
| 93 | Payments (Razorpay) | G10 | low | fixed | D / L / M |
| 94 | GST Invoices | ok | – | – | D / L / M |
| 95 | Change History | G10 | low | fixed | D / L / M |

## Fixes

Branch `design/a11y-contrast` (from origin/main 5fd26de):

1. `a7f83ac` readable `ink-4`, `useDialogKeys` on 11 dialogs and drawers, PageTabs scrollbar, chip rows on phones,
   select focus, Conversations panel names, switcher Escape. Tests: `theme`, `dialog-keys`, `focus-visible`, `page-tabs`.
2. `fe22a51` PhoneInput name, labelled page-size selects. Tests: `focus-visible`.
3. `4921af8` table scroll boxes contain their absolute children (phones). Test: `page-tabs`.
4. `a14fcae` this report (first version) and `docs/vps/DESIGN_SYSTEM.md`.
5. Second round (this version): G10 Section header wraps, G11 Segmented nowrap, Business Profile Location ID wraps,
   G12 secret fields `new-password`, "Unassigned" badge neutral, per-page JSON. Tests: `page-tabs`, `focus-visible`.

Before/after screenshots are kept outside git (some show real people's e-mail addresses): shared notes folder
`design-audit-2026-12-06/`.

## Needs someone else

- **QA**: Reselling crash (row 50); agency Email Services error state (row 61).
- **Owner / infra**: SES role lacks `ses:GetAccount` (row 83); sender name "Nirantar CRM.ws" in sub-account Email
  Services data (row 26).

## Round 2 (branch `design/round2`)

| # | Item | Status | Checked by eye (D / L / M) |
| --- | --- | --- | --- |
| 1 | Custom Fields, Custom Values, Tags pagers become the kit `<Pagination>`; the kit pager keeps "Rows per page" and "Page X of Y" on one line at 375 px (found while checking) | done | D / L / M (component rendered locally) |
| 2 | Sub-account Dashboard, Calendars and agency Dashboard use `<Page width="full">` | done | D (class applied on the live page) |
| 3 | Conversations below 640 px: channel and sort behind one "Channel & sort" button (the existing filter icon is already called "Filters"), search keeps its width | done | D / L / M (InboxList rendered locally) |
| 4 | Business Profile: Business Email and Business Phone each a full row | done | D / L (class applied on the live page); M was already one column |
| 5 | Destructive buttons solid red (white on red-600, 4.8:1) in the kit, confirmAction and FormDialog; DESIGN_SYSTEM.md updated | done | D / L / M (rendered locally) |
| 6 | Hand-built dialogs to Radix `<Dialog>`/`<Sheet>`: 8 of 11 converted (contact audit log, import job details, Ad Manager results, Affiliate how-to, Conversations assign staff, appointment details, Contacts bulk dialogs, smart-list panel). Left on `useDialogKeys`: contact detail drawer (large, nested popovers), email snippet modal (editor must exist before the open effect fills it), add-contact drawer (its tag box closes on Escape; Radix would close the drawer) | done (8/11) | not opened in a browser yet; tests and build only |
| 7 | "Email Synchronization" sidebar label no longer cut (the "OAuth" pill removed) | done | D / L (live page) |

The branch is not live, so the scripted numbers in `design-audit-2026-12-06.json` are still the before state; its
`round2` block lists the touched pages and how each was checked. Re-run the page script after release.

## Next (not done)

1. After release: open the 8 converted dialogs once each in dark, light and 375 px; re-run the page script.
2. Calendars month grid at 375 px: week or list view by default on phones.
3. The last 3 hand-built dialogs (see round 2, item 6).
4. Truncation polish: Memberships course titles, pipeline names, App Marketplace buttons.
