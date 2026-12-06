# Design audit, 2026-12-06

Scope: the 94 pages of Part 6 of the feature guide (sub-account menu and settings, agency menu and settings, platform
console and settings) plus the public help center. Live site, signed in as platform admin, sub-account "Testing".

How it was checked:

- **Every page, by script**, at 1440, 768 and 375 px (same-origin frames in the owner's Chrome): sideways overflow of
  the page, elements past the right edge, number of `h1`, buttons and links without an accessible name, inputs without
  a label, images without `alt`, text under 11 px, and WCAG contrast of every visible text node in dark and light.
- **By eye**: Dashboard, Contacts, Conversations, Opportunities, Calendars, Business Profile settings, Support Desk,
  Help Center, Broadcasts, Add-Ons, Reselling, in dark and light, plus Contacts, Conversations and Platform Users at
  375 px.
- **Code rules** (`web-design-guidelines` / `DESIGN-SYSTEM.md`): focus states, `outline-none` without a replacement,
  hand-built dialogs, `div onClick`, `transition-all`, `window.confirm`.

Severity: **high** = most users see it on most-used screens, or a page is unusable; **medium** = visible defect or
keyboard/screen-reader blocker on one screen; **low** = polish.

## Findings that apply to many pages

| # | Problem | Pages | Severity | Status |
| --- | --- | --- | --- | --- |
| G1 | Secondary text (`text-ink-4`: dates, "—" placeholders, counts, "Overdue/Due today", "4 articles") at 2.9-3.5:1 in dark, under WCAG AA. Used on 850+ places. | 25 of 94 pages had failing text; Contacts 36 nodes, Billing 20, Help Center 13 | high | **Fixed**: token raised to 4.6-5.3:1 on every ground in both themes; theme test now requires 4.5 |
| G2 | Every `PageTabs` strip shows a 1px vertical scrollbar thumb at its right end (the active underline sits 1px below the strip). | Contacts, Opportunities, Calendars, Payments, Marketing, Support Desk (both strips), … every page with tabs | high | **Fixed** in the kit; `.no-scrollbar` utility defined (it was used by 3 files but missing) |
| G3 | Hand-built dialogs and drawers: no Escape, Tab leaves the dialog, focus not returned. | Contact drawer, Add Contact drawer, smart-list panel, contact audit log, Contacts bulk dialogs, Conversations "Assign staff", appointment details, import log, email snippet, Ad Manager results, Affiliate how-to, sub-account switcher | medium | **Fixed**: `useDialogKeys` hook; test fails for any new hand-built dialog without it |
| G4 | A table's scroll box is not a containing block: an `sr-only` header span escaped it and made the page 800px wide at 375px (whole page scrolls sideways). 68 table wrappers share the pattern. | Platform > Users, Platform > Sub-Accounts (the only two that broke today) | high (mobile) | **Fixed** globally with one CSS rule |
| G5 | Filter selects with `outline-none` and no focus style: keyboard focus invisible. | Agency Sub-Accounts, Platform Sub-Accounts (2), Platform Users (2) | medium | **Fixed**; test scans every `<select>` |
| G6 | Phone number inputs (PhoneInput) unnamed when no label points at them. | Business Profile (2), Conversations contact panel | medium | **Fixed** (default name "Phone Number"; Conversations field tied to its label) |
| G7 | Hand-rolled "Rows per page" pagers instead of the kit `<Pagination>`; selects unlabeled. | Custom Fields, Custom Values, Tags | medium (a11y) / low (consistency) | Labels **fixed**; moving them to `<Pagination>` is not done |
| G8 | Page widths differ: Dashboard and Calendars sit in a narrow centred column, Contacts/Opportunities are full width. GHL uses full width for both. | Dashboard, Calendars | low | Not fixed (layout decision; see "Next") |
| G9 | Destructive buttons are a red tint, not solid red; GHL confirms with solid red. | All confirm dialogs | low | Not fixed (documented in DESIGN_SYSTEM.md as current rule) |

Nothing else failed the scripted checks: apart from the two G4 pages (which also overflowed at 768 px), no page scrolls sideways; every page except Reselling (crashed), Add-Ons and Affiliate has exactly one
`h1`, no images without `alt`, no unnamed icon buttons (the "unnamed" switches the script listed are named by a
wrapping `<label>` or `htmlFor`, checked by hand), and no text under 11 px outside Contacts table meta and the
Conversations list badges (and the Chat Widget preview).

## Page by page

`ok` = no problem found beyond the shared ones above (G1 contrast and G2 tab scrollbar were on most of them and are fixed).

### Sub-account menu

| Page | Problems | Sev. | Status |
| --- | --- | --- | --- |
| Launchpad | ok | – | – |
| Dashboard | G1 ("Overdue / Due today / Upcoming"); narrow column (G8); Funnel card subtitle wraps under the pipeline picker | low | G1 fixed |
| Conversations | G1 (counts, "Add Business", "Filter:"); field search and phone in the contact panel unnamed (G6); at 375 px the list search box shrinks to "Searc" beside two filters | medium | names fixed; 375 search width not fixed |
| Call Recordings | ok | – | – |
| Calendars | G2; G8; muted out-of-month dates 2.4:1 (acceptable as disabled) | high | G2 fixed |
| Contacts | G1 (36 nodes: every "—"); G2; at 375 px the saved-view chip row ("All Contacts, Leads…") collapsed to 2px and was unusable | high | fixed |
| Opportunities | G1, G2 | high | fixed |
| Payments | G2 | – | fixed |
| Documents & Contracts | ok | – | – |
| AI Agents | ok | – | – |
| Marketing | G2 | – | fixed |
| Automation | G1 (9) | – | fixed |
| Sites | ok | – | – |
| Memberships | ok | – | – |
| Media Storage | ok (the 3 "unlabelled" inputs are hidden file pickers behind labelled buttons) | – | – |
| Reputation | ok | – | – |
| Reporting | ok | – | – |
| App Marketplace | ok | – | – |

### Sub-account settings

| Page | Problems | Sev. | Status |
| --- | --- | --- | --- |
| Business Profile | two unnamed phone inputs (G6); Business Email field truncates the address beside "Change" | medium | G6 fixed |
| Profile & Password | ok | – | – |
| Billing | ok | – | – |
| My Staff | ok | – | – |
| Opportunities & Pipelines | ok | – | – |
| Calendars | G1 | – | fixed |
| Email Synchronization | ok; sidebar label "Email Synchroni…" truncated next to its badge | low | not fixed |
| Email Services | ok | – | – |
| Phone System | ok | – | – |
| SMS Provider | ok | – | – |
| WhatsApp | ok | – | – |
| Chat Widget | ok (white on the chosen brand colour in the preview is the customer's choice) | – | – |
| Compliance | ok | – | – |
| Custom Fields | unlabeled pager select (G7); link-blue "Created" header 3.7:1 | medium | label fixed |
| Custom Values | G7 | medium | label fixed |
| Import Data | log dialog without Escape (G3) | medium | fixed |
| Export & Delete Data | ok | – | – |
| Manage Scoring | ok | – | – |
| Domains & URL Redirects | ok | – | – |
| External Tracking | ok | – | – |
| Integrations | G1 | – | fixed |
| Conversation Providers | ok | – | – |
| Tags | G7 | medium | label fixed |
| Media Storage Usage | ok | – | – |
| Audit Logs | G1 | – | fixed |
| Version History | ok | – | – |
| Brand Boards | colour pickers named only by `title` (acceptable) | low | – |

### Agency menu and settings

| Page | Problems | Sev. | Status |
| --- | --- | --- | --- |
| Launchpad, Agency Dashboard, Account Snapshots, Template Library | ok (G1 on Launchpad, fixed) | – | – |
| Sub-Accounts | agency filter select hid focus (G5) | medium | fixed |
| Reselling | **page crashes** ("This page ran into a problem"): `Reselling.jsx:172` reads `ov.stripe_connect.connected` when `stripe_connect` is null | high | not mine (functional): handed to QA/billing |
| Add-Ons, Affiliate Portal | no `h1` when the script measured (heading arrives after data); look fine by eye | low | – |
| My Profile, Team, Stripe, Email Services, System Emails, API Keys, Custom Menu Links, Media Storage Usage, Data & Deletion, Labs | ok | – | – |
| Company, Billing, Phone Integration, Announcements, Audit Logs | G1 only | – | fixed |

### Platform console and settings

| Page | Problems | Sev. | Status |
| --- | --- | --- | --- |
| Overview, Agencies, Customer Support, Suggestions | ok | – | – |
| Sub-Accounts | page 328px too wide at 375 (G4); filter selects hid focus (G5) | high | fixed |
| Users & Roles | page 434px too wide at 375 (G4); filter selects hid focus (G5) | high | fixed |
| Support Desk (new) | G2 on both strips (Queue/KB/Reports/Settings and the saved views) | high | fixed |
| Platform Settings: all 18 sections (Overview … Change History), incl. new System Workflows, Broadcasts, Delivery Log | ok; consistent left nav, empty state on Broadcasts follows the kit | – | – |
| Help Center `/help-desk` (new) | G1 ("4 articles" counts) | – | fixed |

## Fixes

Branch `design/a11y-contrast` (from origin/main 5fd26de):

1. `a7f83ac` readable `ink-4`, `useDialogKeys` on 11 dialogs and drawers, PageTabs scrollbar, chip rows on phones, select focus,
   Conversations panel names, switcher Escape. Tests: `theme`, `dialog-keys`, `focus-visible`, `page-tabs`.
2. `fe22a51` PhoneInput name, labelled page-size selects. Tests: `focus-visible`.
3. `4921af8` table scroll boxes contain their absolute children (phones). Test: `page-tabs`.
4. This report and `docs/vps/DESIGN_SYSTEM.md`.

Before/after screenshots (kept outside git because the Platform Users ones show real people's e-mail addresses): shared
notes folder `design-audit-2026-12-06/` (1 contrast, 2 tab scrollbar, 3 Contacts at 375, 4 Platform Users at 375).

## Next (not done in this round)

1. Move the three hand-rolled "Rows per page" pagers (Custom Fields, Custom Values, Tags) to the kit `<Pagination>`.
2. Decide one width for Dashboard and Calendars (GHL: full width) and apply through `<Page width>`.
3. Conversations at 375 px: put channel/sort filters behind one "Filters" button so search keeps its width.
4. Replace the 11 hand-built dialogs with `<Dialog>`/`<Sheet>` over time (the hook is the stop-gap).
5. Business Profile: give the Business Email field the full row on narrow columns.
