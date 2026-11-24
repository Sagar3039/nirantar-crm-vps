# GHL vs Nirantar: Agency level + sub-account Dashboard / Reporting / Launchpad (2026-11-23)

Method: live read-only walk of GoHighLevel (agency "FranNest LLC", Starter $97 plan, 3/3 sub-accounts;
sub-account `8OQNKZHyukEGih8Drigd`) compared with Nirantar source on `main` (uncommitted bulk/snippet work ignored).
Nothing was saved, created or edited in GHL. The edit mode of the sub-account dashboard was NOT opened, because GHL says
"Every change saves automatically". Agency Dashboard KPIs and the SaaS Configurator are locked on this GHL plan
("Connect Stripe to get started" / "$497 plan"), so those rows use GHL's documented behaviour and are marked *(doc)*.

Legend: **MATCH** = equivalent exists. **PARTIAL** = exists but is missing labelled parts. **MISSING** = nothing equivalent.
Priority: **P0** = core agency workflow, clearly visible gap. **P1** = expected parity feature. **P2** = nice-to-have or GHL-commercial.

---

## 0. Agency sidebar (navigation)

GHL order: AI Suite (New), Ask AI, **Launchpad**, **Agency Dashboard**, **Prospecting**, **Sub-Accounts**, **Account Snapshots**,
**Reselling**, **Add-Ons**, **Affiliate Portal**, **Template Library**, Partners, University, SaaS Education, GHL Swag, **Ideas**,
Mobile App (New), Desktop App (New), **App Marketplace**, Settings (footer).

Nirantar `src/components/Layout.jsx:52-64`: Agency Dashboard, Sub-Accounts | Account Snapshots, Reselling, Add-Ons,
Affiliate Portal, Template Library, Ideas | Agency Settings (`:205`).

| Item | Status | Pri | Note |
|---|---|---|---|
| Launchpad (agency) | MISSING | P1 | No `/launchpad` route at agency level (App.jsx:232-250). See section 1. |
| Prospecting (agency) | MISSING | P2 | GHL agency page is only an "use it inside a sub-account" pointer; Nirantar has it in sub-account Marketing (`src/components/marketing/MarketingProspectingView.jsx`). |
| App Marketplace (agency) | MISSING | P2 | Sub-account-only in Nirantar (`/account/:id/app-marketplace`). |
| Mobile App customiser / Desktop App | MISSING | P2 | Nirantar has `src/components/settings/agency/MobileAppSettings.jsx` but no nav item. |
| Ask AI / AI Suite (agency) | MISSING | P2 | |
| Partners, University, SaaS Education, GHL Swag | N/A | — | GHL-commercial; skip. |
| Label "Settings" vs "Agency Settings" | PARTIAL | P2 | Label differs only. |

---

## 1. Agency Launchpad (`/agency_launchpad`)

GHL: heading "Setup Guide", "Hey {name}, here's your personalized setup list with everything you need to get started."
Three tabs with a % progress bar each ("Your Foundational setup Progress. 75%"):
- **Foundational setup**: "Setup phone services", "Add a brand logo", "Setup email services" (with "Watch the Tutorial" + "Setup Email services" CTA), "Create a subaccount".
- **Brand & billing**: "Set up white-label domain", "Set up API domain", "Connect Stripe account".
- **Lead generation**: "Use prospecting to generate new leads".
Each card: icon, title, description, % done, expand chevron, tutorial video, CTA.

Nirantar: no agency launchpad. Closest is the one-off `OnboardingWizard` modal opened from the agency Dashboard
(`src/pages/Dashboard.jsx:571-590`, `src/components/onboarding/OnboardingWizard.jsx`, industry picker only).

| Feature | Status | Pri |
|---|---|---|
| Agency Setup Guide page with 3 tabbed checklists + % progress | MISSING | P1 |
| Auto-detected completion (phone set, logo set, email service set, >=1 sub-account, white-label domain, API domain, Stripe/Razorpay connected) | MISSING | P1 |
| Tutorial video + deep-link CTA per step | MISSING | P2 |

---

## 2. Agency Dashboard (`/agency_dashboard`)

GHL: "Agency dashboard". Gated: "Connect Stripe to get started. Please connect your Stripe account to view business KPIs."
*(doc)* Once connected: business KPIs from the agency's Stripe (MRR, revenue, active subscriptions/customers, churn,
new vs cancelled, plan breakdown, date-range filter).

Nirantar `src/pages/Dashboard.jsx`: CRM-style dashboard across sub-accounts — KPIs "Open Pipeline", "Revenue Won",
"Contacts", "Sub-Accounts" (`:596-618`), "Revenue" chart 7D/30D/6M (`:629-637`), "Deal Progress" (`:692`),
"Pipeline by Sub-account" table (`:747-761`), "Active Deals" (`:771`), "Recent Contacts" (`:810`), "Pipeline Review" (`:855`),
"Time Tracker" (`:868`), "Recent Activity" with All/Deals/Contacts/Calls & SMS/Tasks filter (`:544-548`, `:893`).
SaaS KPIs live elsewhere: Reselling Overview "Monthly Recurring Revenue", "Total Collected", "Active Clients", "Rebilling Earnings" (`src/pages/Reselling.jsx:225-228`).

| Feature | Status | Pri | Note |
|---|---|---|---|
| Business KPIs tied to agency payment account (MRR, revenue, subs, churn) on the dashboard | PARTIAL | P1 | Data exists in Reselling overview; not on Agency Dashboard. |
| Empty-state gate "Connect {provider} to get started" | MISSING | P2 | Owner chose Razorpay; gate should name Razorpay. |
| Cross-sub-account CRM widgets | EXTRA | — | Nirantar has more than GHL here; keep. |

---

## 3. Prospecting (agency, brief)

GHL agency page: "Prospecting Works Best Inside Your Sub-Accounts … Save leads directly to Contacts List, Trigger workflow
automations & pipelines, Auto Email/SMS Audit Reports to prospects" (iframe `prod.analyzemy.business`).
Nirantar: sub-account only (`MarketingProspectingView.jsx`). **PARTIAL, P2** — add an agency pointer page or skip.

---

## 4. Sub-Accounts list (`/accounts`)

GHL: heading "Sub-accounts", count "3 Sub-accounts", button "Create Sub-Account". Each row (card list):
avatar letter, **name link** (to `/accounts/detail/:id`), **agency-CRM prospect status pill** ("Closed (Won)"),
address, phone, **"Date Added"**, **"Last Login"**, WordPress badge ("WordPress not sold yet"), button **"Switch to Sub-Account"**.
Create at quota shows modal "You have exhausted your sub-accounts quota! Your current plan only allows up to 3 sub-accounts,
please upgrade to create more." with "Back" / "Upgrade".
Create flow (normal): modal "Select Snapshot Template" first (blank or vertical snapshot), then the account form.

Nirantar `src/pages/SubAccounts.jsx`: title "Sub-Accounts" (`:427`), Refresh, "Add Sub-Account" with limit tooltip (`:448`),
stat cards Total Accounts/Active/Trialing/Pro & Enterprise (`:459-467`), search "Search name, city, email or type…" (`:477`),
plan filter (`:495-513`), status tabs All/Active/Trial/Suspended (`:518-521`), Grid/Table toggle (`:527-530`),
table columns Name/Agency/Business Type/Contact/Location/Status/Plan (`:655-662`).
Row menu (`:384-412`): Open Account, Edit Details, Configure Account, Pause/Resume Account, Delete Account.
Create dialog `:709-740` + `src/components/subaccounts/SubAccountForm.jsx`; snapshot chooser "Load a snapshot" at bottom (`:722`);
credentials dialog "Owner Login Created" (`:744+`).

| Feature | Status | Pri | Note |
|---|---|---|---|
| List, search, status filter, create, delete, pause | MATCH | — | Nirantar has more filters than GHL. |
| "Date Added" column | MISSING | P1 | Not shown in grid or table. |
| "Last Login" column | MISSING | P1 | No last-login tracking on sub-accounts (only memberships have it). |
| "Switch to Sub-Account" primary button on each row | PARTIAL | P1 | Exists as menu item "Open Account" (`:392`); GHL shows it as a visible button. |
| Prospect/deal status pill from agency's own CRM | MISSING | P2 | |
| Quota modal "You have exhausted your sub-accounts quota!" + Upgrade | PARTIAL | P2 | Nirantar disables button with tooltip (`:448`). |
| Create flow starts with "Select Snapshot Template" (vertical gallery) | PARTIAL | P1 | Nirantar has a plain select at the end of the form. |
| "Remove as Agency Sub-Account" action | MISSING | P2 | Detach without delete. |
| "Snapshot actions" from row/detail (load snapshot into existing account) | PARTIAL | P2 | Possible from Snapshots > Deploy, not from the account. |

### 4a. Create Sub-Account fields
GHL detail/form fields: Account owner First Name*, Last Name*, Email*, Phone Number; General Information: Business Name*,
Street Address, City, Country*, Zip / Postal Code, State / Prov / Region, Website, Time Zone; **Social Links (11)**:
Facebook, Google+, LinkedIn, Foursquare, X, Yelp, Instagram, YouTube, Pinterest, RSS, Google Maps.
Nirantar `SubAccountForm.jsx`: business, type, website, owner email, address, country, timezone; social links 8
(Facebook, LinkedIn, Twitter, Instagram, Pinterest, YouTube, Google Maps, Yelp — `:10-17`).
**PARTIAL, P2**: missing Foursquare and RSS; label "Twitter" vs GHL "X".

---

## 5. Sub-Account detail (`/accounts/detail/:id`) vs Nirantar `/sub-accounts/:id/config`

GHL header: name, "Switch to Sub-Account", "Actions" ▾ (Snapshot actions, Delete, Pause Sub-Account, Remove as Agency Sub-Account).
Tabs: **Basic Details**, **Features and Limits**, **Reselling**, **Marketplace**, **Advanced Settings**, **Calendar Settings**.

Nirantar `src/pages/SubAccountConfig.jsx:15-21`: Basic Details, Pipelines, Calendar Settings, Compliance, Storage, plus Tasks/Notes panel.

| GHL tab / feature | Status | Pri | Note |
|---|---|---|---|
| Basic Details + Tasks ("Create Task") + Notes ("Create Note") | MATCH | — | `BasicDetailsTab` + `TasksNotesPanel`. |
| **Features and Limits → Usage Limit**: "User Limit — Maximum Users allowed in the sub-account", "Contact Limit — Maximum Contacts allowed" | MISSING | P0 | No per-sub-account user/contact caps. |
| **Features and Limits → Features**: "Search features", "(66/66 selected)", 15 categories each with "Enable All" (AI Agents 8, Automation 3, Calendar 1, CRM 7, Labs 1, Landing 2, Marketing 8, Media Storage 1, Memberships 5, Mobile App 1, Payments 4, Private Integrations 1, Reporting 8, Reputation Management 4, Sites 12) | MISSING | P0 | No agency-controlled module on/off per sub-account (sidebar items in `SubAccountLayout.jsx:131-149` are always shown, gated only by user permissions/plan). |
| **Limits → Email**: Current Limit 25000/day, "Limit Reached N times in last 30 days", "Today's Usage", "Update Limit" | MISSING | P1 | |
| **Advanced Email Settings**: "Enable Re-verification for 90 days", "Disable the Add Email Service button in the sub-account Email Service Settings" | MISSING | P2 | |
| **Reselling** tab: per add-on "Your Customers Pay / You Pay / Your Profit", "Deploy {add-on} directly", "Pay Now!" | MISSING | P1 | |
| **Marketplace** tab: per-app reselling price for this account | MISSING | P2 | |
| **Calendar Settings**: Meetings / Services / Rentals (New) toggles | PARTIAL | P2 | `CalendarSettingsTab` is a settings editor, not the agency enable-toggles for calendar products. |
| Pipelines / Compliance / Storage tabs | EXTRA | — | Not in GHL agency detail. |

---

## 6. Account Snapshots (`/snapshots`)

GHL: "Account snapshots — Create and manage your snapshots". Tabs: **My snapshots**, **Imported snapshots**,
**Shared snapshots**, **Snapshot templates** (vertical library "Snapshot templates are used to create new accounts", search
"Snapshot name", "Filter", grouped by industry e.g. Automotive, Beauty & Fashion, Business Coaching & Consulting…).
Help cards: "Create snapshot", "Refresh snapshot", "Load snapshot", "Share a snapshot", "Import a snapshot" (each "View documentation").
Empty states: "You haven't imported a snapshot yet", "You haven't shared a snapshot yet".

Nirantar `src/pages/AccountSnapshots.jsx`: tabs All / Industry Templates / Your Snapshots (`:265-267`); card actions View, Share, Deploy, Delete (`:317-340`);
"Create Snapshot" (Snapshot name, Description, Copy from, Include 10 groups — `:363-400`, groups in `src/lib/snapshotsApi.js:22-33`);
"Share Snapshot" link (`:434`), "Import Snapshot" (`:469`); Deploy dialog with "Skip it / Overwrite it" and multi-select targets
(`src/components/snapshots/DeploySnapshotDialog.jsx:126-170`).

| Feature | Status | Pri | Note |
|---|---|---|---|
| Create / share link / import / deploy to many / conflict mode | MATCH | — | |
| Separate "Imported snapshots" and "Shared snapshots" tabs | PARTIAL | P2 | Nirantar shows badges on one list. |
| **Refresh snapshot** (re-capture from source account, keep same snapshot id) | MISSING | P1 | |
| Push snapshot updates to accounts that already loaded it (version / "Push update") | MISSING | P1 | |
| Snapshot templates grouped by industry with category filter | PARTIAL | P2 | Flat "Industry Templates" tab. |
| Asset coverage: GHL also includes funnels/websites, surveys, custom objects, media, reputation/review settings, social planner, memberships, campaigns | PARTIAL | P1 | Nirantar: workflows, templates, pipelines, calendars, custom fields/values, tags, trigger links, forms, smart lists, sites (10). Missing memberships/courses, media, documents, AI agents, custom objects. |

---

## 7. Reselling (`/reselling`)

GHL tabs: **Subscription**, **Usage**, **Marketplace**.
- Subscription: "Customize add-on offers for your clients…" per product (Ad Manager, AI Employee, Branded Client Portal Mobile App,
  Listings, Prospecting, SEO (By Search Atlas), WhatsApp, WordPress, Workflow Pro) with "Subscription Markup: Your Price / Your Customer's Price / Your Profit",
  tiered plan cards (e.g. AI Employee Unlimited / Growth, Listings Monthly/Smart Saver/Annual, Workflow Pro Starter/Growth/Scale),
  "Usage Based Markup 1x–10x", "Sub Account Management Enabled 3 · Disabled 0 · Manage", "Save Changes".
- Usage: "Specify the amount you wish to charge your customers above your base cost…"; per service **Domain Purchase, Email System,
  Email Verification, Phone System, Workflow - External AI Models, Workflow - Premium Features**, each "Usage Based Markup / Pay-as-you-go / Your Markup 1x–10x",
  "Base Rates (charged to agency)", per-sub-account Enabled/Disabled + "Manage". Plan gate: "$297 for static markup (1.05x), or $497 … custom markups".
- Marketplace: "Agency App Reselling For All Sub-accounts", app catalogue filters (Search Apps, App Status, Collections, Categories, App Contains, Business Niche, Pricing, Who can install the app?),
  "Bulk update Reselling Price", per app "Developer's Price / Your Reselling Price / Your Profit / Set Usage based Pricing".
- *(doc)* SaaS Configurator ($497): plans with price/trial/features, Stripe products, rebilling per plan, SaaS sign-up funnels.

Nirantar `src/pages/Reselling.jsx`: tabs Overview / Plans / Clients / Stripe (`:215-218`); Get Started checklist (`:185-188`);
plan editor with features + "Rebill usage to clients" switch (`:28`, `:74-75`); "Client Lifecycle" (`:317`); "SaaS Clients" (`:336`).
Global rebilling: `src/components/billing/AgencyBilling.jsx:457-500` ("Rebill all sub-accounts", one "Markup on base rates" %).

| Feature | Status | Pri | Note |
|---|---|---|---|
| SaaS plans, client subscriptions, MRR/ARR stats | MATCH | — | |
| **Per-service usage markup** (Phone, Email, Email Verification, Domain, AI, Premium workflow) | PARTIAL | P0 | Only one global % (`AgencyBilling.jsx:491-495`). |
| **Per-sub-account rebilling on/off** ("Sub account Management … Manage") | MISSING | P1 | |
| Markup shown as multiplier 1x–10x with "Base Rates (charged to agency)" table | PARTIAL | P2 | Nirantar uses %. |
| Add-on subscription reselling (Your Price / Customer's Price / Profit per add-on) | MISSING | P1 | |
| Marketplace app reselling + bulk price update | MISSING | P2 | |
| Payment provider | PARTIAL | P0 | Reselling still wires **Stripe Connect** (`Reselling.jsx:14,172,186,218,398`); owner chose **Razorpay** (2026-11-20). `src/components/billing/razorpay.jsx` exists but is not used here. |

---

## 8. Add-Ons (`/marketplace`)

GHL "Add-ons — Upgrades that scale your brand, your team, and the markets you can sell into." Sections: Custom branding
(White-label Zapier app $50/mo, Whitelabel mobile app $497/mo), Medical compliance (HIPAA compliance $297/mo), Setup & support
(Premium support $500/mo, Advanced account setup $1,000 one-time), "Talk to our team". Cards: price, bullet list, "Buy now", "Cancel anytime · no setup fees".

Nirantar `src/pages/AddOns.jsx` renders `AddonsList` from billing catalog with "Manage Billing". **MATCH (structure)**, P2: card layout
lacks grouped sections, bullets and "Talk to our team"; content depends on the catalog.

---

## 9. Affiliate Portal (`/affiliate_portal/dashboard`)

GHL: tabs Dashboard, Promoter Reports, Payment Details, Payment History, Invoice History, About; rank badge ("Rookie I",
"View Achievements"), "Your Lifetime Earnings $…", referral link + "Copy", onboarding tips, Messages (Global / Milestones).
Settings › Affiliates: 40% lifetime commission link and "Page Settings → Facebook Pixel ID".

Nirantar `src/pages/AffiliatePortal.jsx:54-90`: "Referred sign-ups", "Active referred agencies", "Your referral link", "Referred agencies".
Commission payouts not automated (`:9-12`).

| Feature | Status | Pri |
|---|---|---|
| Referral link + referred list | MATCH | — |
| Earnings / commission ledger, Payment Details, Payment History, Invoice History | MISSING | P2 |
| Promoter reports, milestones/achievements, FB Pixel on referral page | MISSING | P2 |

---

## 10. Template Library (`/template-library-admin`)

GHL: full-screen "Template library — Admin", "Create template", tabs **All templates / My templates / Shared with me / Marketplace**,
"Browse categories" (Automotive 60, Beauty & Fashion 56, Business, Coaching & Consulting 90, Creative 49, Financial 52, Show more),
facet filters Types, Tags, Status, Created by, Colors; "Recently added" with "Preview" + install counts; "Top trending this week".
Company setting "Template Library for Clients" shares funnel/website/social-planner/email templates with sub-account users.

Nirantar `src/pages/TemplateLibrary.jsx`: tabs All / Industry Templates / Your Snapshots, search, "Use Template" → deploy snapshot.

| Feature | Status | Pri | Note |
|---|---|---|---|
| Install a template into sub-accounts | MATCH | — | Snapshot-based. |
| Asset-level templates (single funnel / website / email / social post), "Create template", "Preview" | MISSING | P1 | Nirantar only has whole-snapshot templates. |
| Shared with me / Marketplace tabs, category counts, facet filters, trending | MISSING | P2 | |
| Share template library with sub-account users | MISSING | P2 | |

---

## 11. Agency Settings

GHL left nav (`/settings/*`): My Profile, Company, Users, Billing, Workflow settings (New), Phone Integration, Email Services,
System Emails, Announcements (New), Workflow - Premium Features, Workflow - External AI Models, Domain Purchase,
Private Integrations, Affiliates, Custom Menu Links, Stripe, API Keys, Compliance, Labs, Audit Logs, Media Storage Usage.

Nirantar `src/pages/Settings.jsx:39-62`: My Profile, Company, Team, Billing, Phone Integration, Email Services, System Emails,
Announcements, Custom Menu Links, Stripe, API Keys, Labs, Audit Logs, Media Storage Usage, Data & Deletion.

| Settings page | Status | Pri | Note |
|---|---|---|---|
| My Profile (image, name, email, phone, extension, **Platform Language**; tabs General / Security / Personal Details) | PARTIAL | P2 | Check language selector. 2FA exists (`TwoFactorSettings.jsx`). |
| Company → Basic Details (Relationship Number, Company Name/Email/Phone/Website, Business Category, Business Niche, "What do you primarily use HighLevel for?", Address, Timezone) | MATCH | — | `AgencyCompanySettings.jsx:306-499`. |
| Company → **Features** (AI Employee, Workflow Premium, External AI, Domain Purchase, "Template Library for Clients" toggles) | MISSING | P1 | |
| Company → White Label → Brand logo | MATCH | — | Light/dark logo, favicon, app name, accent colour (`:527-587`) — richer than GHL. |
| Company → White Label → **Domains: "White Label Domain"** (app on agency domain) | MISSING | P0 | Only a sub-account tracking-domain hint (`BasicDetailsTab.jsx:676`). |
| Company → White Label → **"API Domain"** (branded links for forms/calendars) | MISSING | P1 | |
| Company → White Label → **Policies** (Privacy Policy URL, Terms & Conditions URL) | MISSING | P1 | |
| Company → White Label → **Custom JS / Custom CSS** | MISSING | P1 | |
| Company → White Label → **Theme** (Light / Dark default) | MISSING | P2 | |
| Company → Advanced: Enhanced Account Security, **Session Timeout**, **Support Access** (time-boxed), NPS Survey, Product Guides, **Daily Updates**, Lab Features, **"Include sample data in new sub-accounts"** | MISSING | P1 | Session timeout + sample data most useful. |
| Company → **Single Sign-On (SSO)** | MISSING | P2 | |
| Users: filters **User type / User role / Sub-account**, search "name, email, phone, ids", columns Name, Email, Phone, User type ("Agency - admin", "Account - user"), Sub-account; "Add user" | PARTIAL | P1 | Nirantar Team (`src/pages/Team.jsx`) has roles Agency Owner (co-admin)/Sub-Account Admin/Staff/Viewer (`:284-305`). **No "Agency User" role** (limited agency staff) — AgencyGuard admits only owners/platform admins (Layout.jsx comment `:66-69`). |
| User edit: GHL "Team Management" drawer — User Info, Personal Logo, Password, Calendar, User Permissions (Dashboard stats, Appointments, Campaigns+Read Only, Bulk requests, Triggers, Funnels, Opportunities, Conversations, Contacts, Reviews, Online listings, Membership, Certificates, Settings, Only assigned data, Tags, Lead value, Marketing, Websites, Adwords Reporting, Facebook Ads Reporting, Call Reporting, Attribution Reporting, Social Planner, Workflows+Read Only, Blogging, Payments, Invoicing, Record Payment, Payment Refund, Cancel Subscription, Affiliate Manager), User Roles (Type, Role, Add To Account), Call & Voicemail Settings (Inbound Number…) | PARTIAL | P1 | Nirantar permission matrix is per module/action (`Team.jsx:50-112`). Missing reporting-specific perms (Adwords/Facebook Ads/Call/Attribution Reporting), Lead value, Payment Refund/Record Payment/Cancel Subscription, Read-only for Campaigns/Workflows. |
| Billing (Subscriptions, Payments, Wallet & Transactions, Notifications; plan card; add-ons; reselling sold counts per add-on) | MATCH | — | `AgencyBilling.jsx:623-631` (Plan, Payment Methods, Invoices, Wallet, Usage, Add-ons, Rebilling, Billing Details). |
| Workflow settings | MISSING | P2 | |
| Phone Integration | MATCH | — | `AgencyPhoneIntegration.jsx` (Twilio per sub-account). |
| Email Services | MATCH | — | `EmailServicesSettings.jsx` (SendGrid + test send). |
| System Emails: tabs User Management / Settings; Welcome Email, Reset Password Email, Verification Code Email templates with Preview / Change Template | PARTIAL | P2 | Nirantar: Team Invite, Password Reset, Notification (`SystemEmailsSettings.jsx:14-32`). Missing "Verification Code Email". |
| Announcements: "Add custom announcement", filters All/Critical/Warning/General, columns Announcements/Priority/Source/Frequency/Status/Actions | MATCH | — | `AnnouncementsSettings.jsx` (verify Frequency: Once/Daily/Always). |
| Workflow - Premium Features / External AI Models / Domain Purchase settings pages | MISSING | P2 | |
| Private Integrations ("API v2.0", "Create Private Integration") | PARTIAL | P2 | API Keys page exists; no scoped private-integration tokens. |
| Affiliates (40% link, Facebook Pixel ID) | PARTIAL | P2 | See §9. |
| Custom Menu Links | MATCH | — | `CustomMenuLinksSettings.jsx`. |
| Stripe ("Once connected, the Stripe account cannot be changed later") | PARTIAL | P0 | Should be Razorpay per owner decision. |
| Compliance (HIPAA package, GDPR) | MISSING | P2 | Sub-account Compliance exists; no agency page. |
| Labs, Audit Logs, Media Storage Usage | MATCH | — | |
| Data & Deletion | EXTRA | — | |

---

## 12. Sub-account Dashboard (`/v2/location/:id/dashboard`)

GHL: header "Dashboard" (New), **dashboard switcher** ("Dashboard summary" ▾, multiple dashboards), date range "Last 30 days",
**"Edit dashboard"** (widget gallery, drag/resize, autosave: "Find the right widget fast in the new gallery. Every change saves automatically."),
**"Quick filters"**, AI "Summarize dashboard". Default widgets: Opportunity status (Status change, All pipelines), Opportunity value,
Conversion rate, Won revenue, Funnel, Stages distribution, Cold Opportunities, **Tasks** (Pending, Due date (ASC), All users),
**Manual actions** (Workflow selection, User selection; Phone, SMS, Total pending, "Go to manual actions"), **Lead source report**,
**Google Analytics count** (Total visitors, page views, Direct/Paid/Social/Organic views) + **Google Analytics chart**,
**Google Business Profile** (Total views, Search, Maps, Conversations, Bookings, Website visits, Calls), **Meta Ads report**,
**Google Ads report**, **Sales efficiency** (All pipelines, All users).

Nirantar `src/pages/account/AccountDashboard.jsx`: "Dashboard" (`:459`), KPIs Pipeline Value, Revenue Won, Contacts, Open Deals, Win Rate (`:477-506`),
"Revenue" chart 7D/30D/6M/12M (`:421-424`, `:517`), "Contacts by Status" (`:564`), "Pipeline by Stage" with pipeline select (`:613-639`),
Open/Won/Lost/Win Rate (`:671-674`), "Recent Activity" All/Tasks/Calls & SMS/Deals (`:427-430`, `:686`).

| Feature | Status | Pri |
|---|---|---|
| Opportunity value / Won revenue / Conversion (win) rate / Funnel by stage | MATCH | — |
| **Edit dashboard: add/remove/resize widgets from a gallery** | MISSING | P0 |
| **Multiple named dashboards + switcher, sharing per user/role** | MISSING | P1 |
| Global filters (date range picker with custom dates, pipeline, user) — "Quick filters" | PARTIAL | P1 | Fixed presets only. |
| Tasks widget (pending, due-date sort, user filter) | PARTIAL | P1 | Only as an activity filter. |
| **Manual actions widget** (pending Phone/SMS manual workflow steps) | MISSING | P1 |
| Lead source report widget | MISSING | P1 | Exists in Reporting > Attribution, not dashboard. |
| Stages distribution / Cold opportunities / Sales efficiency | MISSING | P2 |
| Google Analytics, Google Business Profile, Meta Ads, Google Ads widgets | MISSING | P2 |
| "Summarize dashboard" (AI) | MISSING | P2 |

---

## 13. Sub-account Reporting (`/reporting/*`)

GHL sub-nav: **Custom reports**, **Google Ads report**, **Meta Ads (Facebook Ads) report**, **Attribution report**, **Call report**,
**Appointment report**, **Local Marketing Audit**.
- Custom reports: "Create your first report", "Build beautiful, multi-page reports" (drag & drop), "Share reports automatically" (delivery schedules), commentary/insights; link "Explore dashboards".
- Google Ads: KPIs Impressions, Clicks, Conversions, Client spends, Average CPC, Cost per conversion, Spend per conversion, Conversion rate; campaign table (CAMPAIGN, STATUS, CLICKS, COST, REVENUE, ROI %, CPC, CTR, SALES, CPS, LEADS, CPL, IMPRESSIONS, AVERAGE REVENUE); sample data until connected.
- Meta Ads: same pattern for Facebook/Instagram ads.
- Attribution: **First attribution / Last attribution** toggle; Revenue closed, Opportunities won, Total leads; chart Revenue/Leads/Opportunities by Day; "Session events" table (Event type, Source, Contact, Campaign, UTM medium, UTM content, UTM source, UTM term, Referrer, URL link, Created at) with Columns, Export, Filters.
- Call report: "All numbers", Filters, Incoming/Outgoing, "Call by status" (+avg/total duration), "First-time calls by status", "Top call sources" (Source, Total calls, Won deals, Avg duration); call log tabs All calls/Incoming/Outgoing with Columns (Date & time, Contact name, Number name, Source type, Call status, Disposition, Keyword, Duration, Recording (inline player), First time, Device type, Marketing campaign, Call flow, Landing page, Qualified lead), pagination 50/page.
- Appointment report: "All calendars", "Date added" basis; KPIs Booked, Confirmed, Cancelled, New, Showed, No-show, Invalid, Rescheduled; Channel; Source (Funnel); Outcomes; Top 5 most booked calendars; Top 5 appointment owners; Most popular days; Top 5 calendars with cancellations; Top 5 calendars with reschedules; table (Appointment id, Requested time, Calendar, Date added, Contact name, Email, Phone, Appointment owner, Created by, Mode, Source, Outcome, Rescheduled) with status filter and Columns.

Nirantar `src/pages/account/AccountReporting.jsx` + `src/components/marketing/reporting/ReportViews.jsx`: tabs Overview, Attribution, Appointments, Calls, Email & SMS, Opportunities & Sales (`:12-19`); range picker; CSV export per section.
Agency roll-up `src/pages/Reports.jsx` (per-sub-account table).

| Feature | Status | Pri | Note |
|---|---|---|---|
| Overview / growth / contacts by status / campaign performance | EXTRA/MATCH | — | |
| Attribution: first vs last touch, UTM campaigns | PARTIAL | P1 | Has First Touch / Last Touch / UTM Campaigns blocks (`ReportViews.jsx:147-150`). Missing Revenue closed / Opportunities won / Total leads KPIs, day chart, **Session events** table. |
| Call report | PARTIAL | P0 | Only "Call Summary" metric table (`:183-193`). Missing call log table with recording player, disposition, first-time, source, Incoming/Outgoing split, top call sources, per-number filter. |
| Appointment report | PARTIAL | P1 | Only "By Calendar" Booked/Showed/No-show/Cancelled/Upcoming (`:159-171`). Missing Confirmed/New/Invalid/Rescheduled KPIs, channel/source/outcomes, Top 5 owners, popular days, appointment list table. |
| **Custom reports** builder + scheduled email delivery | MISSING | P1 | |
| **Google Ads report** | MISSING | P1 | Ad data lives in Marketing `AdManagerView.jsx`, not reporting. |
| **Meta Ads (Facebook Ads) report** | MISSING | P1 | Same. |
| Agent / user performance report | PARTIAL | P2 | "Sales by Owner" (`:238-272`); no conversations/calls per user. |
| Local Marketing Audit | MISSING | P2 | |
| Email & SMS tab | EXTRA | — | GHL keeps this in Marketing. |

---

## 14. Sub-account Launchpad (`/v2/location/:id/launchpad`)

GHL: "Setup Guide", greeting, tabs with % progress:
- **Foundational setup**: "Generate new leads with a high-converting funnel" (Recommended, Watch the Tutorial, Launch a Funnel), "Create a new contact", "Book more appointments with automated scheduling", "Nurture leads with automated drip campaigns", "Accelerate deal closures with a streamlined sales pipeline" (50%).
- **Sales & conversations**: "Import and engage with all your contacts instantly", "Set up multi-channel communication & start engaging in minutes", "Streamline Facebook & Instagram conversations for faster response".
- **Website & monetization**: "Launch a professional website in less than a day", "Launch your first product and start selling", "Start collecting payments with Stripe".

Nirantar `src/pages/account/Launchpad.jsx`: "Launchpad" (`:606`), quick stats Conversations/Tasks/Contacts/Opportunities (`:663-666`),
"Setup Steps" (`:690`) filter All/To Do/Done (`:594-596`), 8 steps (`:99-190`): Complete your business profile, Assign a phone number,
Add your first contact, Create an opportunity, Send a message or place a call, Set up a follow-up workflow, Verify an email sender, Add a team member;
team invite panel (`:927-1004`).

| Feature | Status | Pri | Note |
|---|---|---|---|
| Checklist with completion detection | MATCH | — | |
| Grouped into 3 themed tabs with per-group % bar | PARTIAL | P2 | Single list with All/To Do/Done. |
| Steps missing: launch a funnel/form, book appointments (calendar), import contacts, connect Facebook & Instagram, launch website, first product, connect payments (Razorpay) | MISSING | P1 | |
| Partial-progress % per step (e.g. pipeline 50%) and tutorial video per step | MISSING | P2 | |

---

## Top gaps (ranked)

1. **P0** Sub-account **Features and Limits**: per-account module on/off (15 categories, "Enable All") — `SubAccountConfig.jsx:15-21`.
2. **P0** Per-account **User Limit / Contact Limit** caps — same file.
3. **P0** Agency **White Label Domain** (app on own domain) — `AgencyCompanySettings.jsx:527+`.
4. **P0** Reselling uses **Stripe Connect**, not Razorpay — `Reselling.jsx:14,172,186,218,398`.
5. **P0** **Per-service usage markup** for rebilling (Phone, Email, Verification, Domain, AI, Premium workflow) — only one global % in `AgencyBilling.jsx:491-495`.
6. **P0** Sub-account **Dashboard is fixed**: no "Edit dashboard" widget gallery — `AccountDashboard.jsx`.
7. **P0** **Call report** has no call log (recording, disposition, first-time, source, Incoming/Outgoing) — `ReportViews.jsx:183-193`.
8. **P1** **Agency Launchpad** missing (Foundational / Brand & billing / Lead generation with %) — no route.
9. **P1** **Google Ads report** and **Meta Ads report** missing from Reporting — `ReportViews.jsx:12-19`.
10. **P1** **Custom reports** builder with scheduled delivery missing.
11. **P1** Appointment report shallow (no Confirmed/New/Invalid/Rescheduled, owners, popular days, list) — `ReportViews.jsx:159-171`.
12. **P1** Snapshots: no **Refresh snapshot** or push updates to loaded accounts — `AccountSnapshots.jsx`.
13. **P1** Sub-Accounts list lacks **Date Added / Last Login** and a visible **Switch to Sub-Account** button; create flow does not open with **Select Snapshot Template** — `SubAccounts.jsx:384-412, 655-662, 709-740`.
14. **P1** White-label extras missing: **API Domain**, **Privacy/Terms URLs**, **Custom JS/CSS**, **Session Timeout**, **Include sample data in new sub-accounts**.
15. **P1** Team: no **Agency User** (limited agency staff) role; missing reporting permissions (Adwords, Facebook Ads, Call, Attribution Reporting) and payment sub-permissions — `Team.jsx:284-305`, `Layout.jsx:66-69`.
