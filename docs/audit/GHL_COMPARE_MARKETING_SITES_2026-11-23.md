# GHL vs Nirantar: Marketing and Sites (2026-11-23)

Method: GHL sub-account FranNest LLC (`8OQNKZHyukEGih8Drigd`) inspected live, read-only (menus/dialogs opened and closed, nothing saved, created, sent or connected). Nirantar compared from source. Paths are relative to `src/`.

Legend: **MATCH** = same capability and labels close enough; **PARTIAL** = exists but thinner; **MISSING** = not built. Priority: **P0** core parity users notice immediately, **P1** important, **P2** nice to have.

Limits of what was observed live:
- FranNest has no social accounts connected, so GHL showed only the Social Planner landing page. Planner, Content, Statistics and Settings items below marked "(docs)" come from GHL's documented UI, not this session.
- No email campaigns or templates exist in FranNest. The email builder could not be opened without creating a draft, so builder blocks are marked "(docs)".
- No funnels or websites exist in FranNest, so the GHL page builder was not opened.

---

## 0. Navigation

| GHL | Nirantar | Status | Pri |
|---|---|---|---|
| Marketing tabs: Social Planner, Emails, Snippets, Countdown Timers, Trigger Links, Affiliate Manager, Brand Boards, Ad Manager, Prospecting | `components/marketing/marketingConstants.js:15` MARKETING_TABS. The same 9 tabs exist, but Emails comes first (GHL opens on Social Planner). | MATCH (order differs) | P2 |
| Sites tabs: Funnels, Websites, Stores, Webinars, Analytics, Blogs, WordPress, Client Portal, Forms, Surveys, Quizzes, Chat Widget, QR Codes | `pages/account/AccountSites.jsx:270-272`: only Funnels, Websites, "Forms & Surveys". Chat Widget is under Settings (`components/SubAccountLayout.jsx:172`, `components/settings/subaccount/ChatWidgetSettings.jsx`). | PARTIAL | P0 |

---

## 1. Social Planner

| Feature (GHL label) | Nirantar | Status | Pri |
|---|---|---|---|
| Landing: "Grow your audience by posting across platforms in minutes", "Connect your social accounts", Major networks (Facebook, Instagram, LinkedIn, TikTok, YouTube), "Also available" (Pinterest, Threads, Bluesky, GBP, Community) | `marketing/social/SocialLanding.jsx:177-195` has the same copy and the same split | MATCH | - |
| "Need your client to connect accounts for you?" + "Send social connect invite" | `social/PlannerTools.jsx:416-448` | MATCH | - |
| Feature cards: Bulk Scheduling with CSV, Evergreen Queue Post, Recurring Post, Generate Feed from RSS Post | `SocialLanding.jsx:145-148`; tools in `PlannerTools.jsx:100,216,330` | MATCH | - |
| Planner calendar views Month / Week / Day / List (docs) | `social/SocialCalendar.jsx:203`: Month, Week, List. No **Day** view. | PARTIAL | P2 |
| Post filters by account / status / type / created by (docs) | `SocialCalendar.jsx:185-187` filters by account and status only | PARTIAL | P2 |
| Composer: Post now / Schedule / Draft, per-network customise, first comment, media, link preview, emoji, AI caption, preview | `social/SocialComposer.jsx:34` (Post now, Schedule, Recurring, Evergreen queue), `:296` "Customize for a network", `:327-339` AI (Improve / Shorten / Add Hashtags), `:371` "First comment", `:536` preview and checks | MATCH | - |
| Composer "Save as draft" / "Add to Content library" (docs) | No explicit Draft option in the "When to post" list (`SocialComposer.jsx:34`) | PARTIAL | P1 |
| **Content** tab: reusable content library (docs) | none | MISSING | P2 |
| **Statistics** tab: per-account followers, impressions, engagement, post performance (docs) | none (grep finds no social analytics) | MISSING | P1 |
| **Settings**: Post approval (approvers, approval required), Hashtag groups, Default categories, Notifications, Global timezone (docs) | none. No approval workflow and no hashtag groups. | MISSING | P1 |
| CSV bulk: template download, validation, schedule | `PlannerTools.jsx:100-140` | MATCH | - |

## 2. Emails

### 2a. Statistics (observed live)

| GHL | Nirantar | Status | Pri |
|---|---|---|---|
| Sample-data banner "You're viewing sample data…" + "Clear sample data" | none. Shows "No campaigns sent yet" (`marketing/EmailStatisticsView.jsx:386`) | MISSING | P2 |
| Filters: "All campaigns", "Last 7 days" | `EmailStatisticsView.jsx:347` Campaign, `:361-372` Last 7 / 30 Days, This Month, Last 90 Days, All Time | MATCH | - |
| "Engagement summary" / "Performance analysis" toggle | `:436` "Trend", `:514` "Engagement Funnel" | MATCH (labels differ) | P2 |
| Cards: Email delivered, Bounced, Unsubscribed, Spam Complaints | `:158-188` | MATCH | - |
| "Open rate (for all campaigns)" metric switch | `:440-450` Metric: Open / Click / Bounce / Unsubscribe Rate | MATCH | - |
| "Top performing emails" table: Title, Execution date, Delivered, Open rate, Click rate, Type | `:538-590` | MATCH | - |
| "Create with AI" and "Create campaign" buttons on Statistics | navigation to campaigns only | PARTIAL | P2 |

### 2b. Campaigns (observed live)

| GHL | Nirantar | Status | Pri |
|---|---|---|---|
| "Campaigns (N)" / **"Folders (N)"** split | `marketing/CampaignsManagementView.jsx`: no folders | MISSING | P1 |
| "Create campaign" menu: **Blank, Email Marketing Templates, Your Templates, Create an email sequence** | `marketing/CampaignEditorDialog.jsx:192` "Start from a template" (own templates only). No system template library, no "email sequence". | PARTIAL | P0 |
| **"Create with AI"** | none | MISSING | P1 |
| Resend to unopened (empty state promises "resend to unopened contacts") | none (no resend or unopened in campaigns code) | MISSING | P1 |
| Channel Email/SMS, A/B subject, schedule, recipients by tag / specific / all | `CampaignEditorDialog.jsx:185-188, 223-232, 271-286` | MATCH (Nirantar goes further: SMS campaigns) | - |
| Recipients by smart list / segment | only "All contacts", "Contacts with a tag", "Specific contacts" (`:273-275`) | PARTIAL | P1 |
| Sender, send test, stats per campaign | `CampaignsManagementView.jsx:383-418`, `marketing/CampaignStatsDialog.jsx` | MATCH | - |

### 2c. Templates (observed live)

| GHL | Nirantar | Status | Pri |
|---|---|---|---|
| "Templates (N)" / "Folders (N)" | `marketing/EmailTemplatesView.jsx:287` "Template folders" (folder filter) | MATCH | - |
| New menu: "Create template from existing campaign", "Email marketing templates", "Blank template" | create blank only (`EmailTemplatesView.jsx:431-490`); no "from existing campaign" | PARTIAL | P1 |
| **Template library**: tabs All templates / My templates / Shared with me / System templates / Favorites; "Browse categories" (Automotive 32, Beauty & Fashion 31, Business Coaching & Consulting 57, Creative 37, Financial 54, …); Tags; "Brand board colors"; search with suggestions (Newsletter, Promotional, Welcome, Abandoned cart, Product launch); sort Default / Recently added; Choose / Preview; "Top trending this week" | none. The only seed is one example template (`EmailTemplatesView.jsx:26`). | MISSING | P0 |
| "Create with AI" | none | MISSING | P1 |

### 2d. Email builder blocks (docs)

GHL drag-and-drop elements: Text, Image, Button, Divider, Spacer, Social, Video, HTML/Code, Countdown Timer, Product, Coupon, RSS, Menu/Nav, Logo, Columns (1-4 and custom), Saved sections/rows, plus a body/global style panel and a mobile preview.

| GHL | Nirantar `marketing/emailBlocks.js:20-27`, `marketing/EmailBuilder.jsx` | Status | Pri |
|---|---|---|---|
| Heading, Text, Image, Button, Divider, Social, Footer, 2 columns | present | MATCH | - |
| Video, Custom HTML/Code, Spacer, Menu/Nav, Logo | none | MISSING | P1 |
| **Countdown timer block** (ties to Marketing > Countdown Timers) | none in the email builder. The site builder has one (`sites/blockLibrary.js:191`). | MISSING | P1 |
| Product, Coupon, RSS blocks | none | MISSING | P2 |
| 1/3/4-column layouts, saved rows, drag and drop | 2 columns only; blocks are added from a list (`EmailBuilder.jsx:195`) | PARTIAL | P1 |
| Global styles (body, fonts) and Brand board colours | Background, Text and Accent only (`EmailBuilder.jsx:204-206`) | PARTIAL | P2 |
| Desktop/mobile preview, send test | `EmailBuilder.jsx:241` preview; test send in list views | PARTIAL (no mobile toggle) | P2 |

## 3. Snippets (observed live)

| GHL | Nirantar `conversations/SnippetsView.jsx` | Status | Pri |
|---|---|---|---|
| Header "Snippets" + description; "New Folder", "New Snippet"; tabs "All Snippets" / "Folders"; Search | `:376, :383, :393, :502` | MATCH | - |
| Columns Name, Body, Folder, Type, Date Updated; Rows per page | `:625-678, :868` ("Updated" vs "Date Updated") | MATCH | - |
| Types Text / Email | `:652-654` | MATCH | - |

## 4. Countdown Timers (observed live)

| GHL | Nirantar `marketing/CountdownTimersView.jsx` | Status | Pri |
|---|---|---|---|
| List: Filters, "Search timer", columns Name, Type, End Date/Duration, Created on | stat cards (`:203-205`) and a card grid. No search, filters or table. | PARTIAL | P2 |
| New opens a full-page editor with "Select a template": **Minimalist, Simple Timer, Progress Timer, Timer Ring, Countdown Wheel, Deadline Dial, Round Grid Timer, Array View Timer, Square Box Timer** → "Continue with this template" | modal with Timer Name, Timer Type, Expiration, Redirect URL (`:349-408`). **No visual templates and no style editor** (fonts, colours, labels). | MISSING (design) | P1 |
| Types fixed date / evergreen (per visitor) | fixed and evergreen (`:28-44, :139`) | MATCH | - |
| Recurring timer type, timezone, after-expiry actions (hide / message / redirect) (docs) | redirect only (`:402`) | PARTIAL | P2 |
| Embed code / use in email | "View Embed Code" (`:320`). Not available as an email block. | PARTIAL | P1 |

## 5. Trigger Links (observed live)

| GHL | Nirantar `conversations/TriggerLinksView.jsx` | Status | Pri |
|---|---|---|---|
| Title + explainer, "Add Link", tabs "Link" / "Analyze", Search, columns Name, Link URL, Link Key, Date Added, Rows per page | `:113, :123` (Links / Analyze), `:172-178` Name, Destination, Merge Tag, Clicks, Unique, Date Added | MATCH (Nirantar adds click counts) | - |
| Pagination "Rows per page 20" | not seen in TriggerLinksView | PARTIAL | P2 |

## 6. Affiliate Manager (brief, observed live)

| GHL | Nirantar `marketing/AffiliateManagerView.jsx` | Status | Pri |
|---|---|---|---|
| Sub-nav **Dashboard, Campaign, Affiliate, Payout, Media, Settings** | one page: 4 stat cards (`:226-229`) and a partner table (`:267-274`) | PARTIAL | P2 |
| Affiliate campaigns (commission rules per product/offer, tiers) | single "Commission Rate" per affiliate (`:402`) | MISSING | P2 |
| Payouts (record and export payouts) | "Paying commissions out is done outside the CRM." (`:443`) | MISSING | P2 |
| Media (affiliate creatives), affiliate portal, Settings | none | MISSING | P2 |

## 7. Brand Boards (observed live)

| GHL | Nirantar `marketing/BrandBoardsView.jsx` | Status | Pri |
|---|---|---|---|
| Tabs **Global settings, Design Kit, Brand Voice** | a single board: colours, typography, voice (`:184-274`) | PARTIAL | P1 |
| Design Kit: "Add Design Kit"; list Title / Updated on / Status (several kits, logos, colours) | one implicit board, no logos, no list | PARTIAL | P1 |
| Brand Voice: "Add Brand Voice"; list Title / Updated on / Status (several voices) | one textarea "Brand voice and copywriting tone" (`:274`) | PARTIAL | P2 |
| Global settings modal: **Custom fonts** ("Upload fonts", Google Fonts search) and **Custom colors** | 4 fixed font choices each (`:246-263`), no upload | MISSING | P2 |
| Brand colours shown inside builders (email template library shows "Brand board colors") | not wired into EmailBuilder or SiteEditor | MISSING | P2 |

## 8. Ad Manager (brief, observed live)

| GHL | Nirantar `marketing/AdManagerView.jsx` | Status | Pri |
|---|---|---|---|
| "Welcome To Ad Manager": launch and manage ads on Facebook, Google and LinkedIn; templates; campaign → ad group → ad → keyword reporting; pixels and conversion tracking; multiple ad accounts | manual tracker: you type campaign spend and results (`:323-378`, "Update results" `:291`). No platform connection, no launching ads. | PARTIAL (tracking only) | P2 |

## 9. Media Storage (observed live)

| GHL | Nirantar `marketing/media/*` | Status | Pri |
|---|---|---|---|
| Header buttons: "Connect Canva", "Connect Drive", AI (Content AI), "Create folder", "Upload" ▾, ⋮ | `MediaLibrary.jsx:527-574`: Upload ▾, AI image (`:553`), New folder (`:558`), More (`:565`); sources Google Drive / Canva (`MediaLibrary.jsx:45-48`) | MATCH | - |
| Upload menu: **Upload file, Upload folder, Upload URL** | `:532-534` Upload Files, Upload Folder, Import from URL | MATCH | - |
| ⋮ menu: **Trash**, **Storage (1.53 MB used)** | `:570-574` Select All, Download All in This Folder, Storage Usage, Refresh. **No Trash.** | PARTIAL | P1 |
| Source dropdown: All, My Media, **Backgrounds**, **Unsplash**, **Pixabay**, Canva | My Media, Stock Images (Pexels, `MediaSources.jsx:130`), Google Drive, Canva. No Backgrounds library and no combined "All". | PARTIAL | P2 |
| Search "Search the entire media library or explore stock images." | search exists | MATCH | - |
| Sort: Name A→Z / Z→A, Size Smallest / Largest, Modified Newest / Oldest | `mediaModel.js:58-65` (also Created) | MATCH | - |
| Type: All, Photos, Videos, Audio, Docs, Other | `mediaModel.js:46-52` (also GIFs) | MATCH | - |
| Grid / List view | `MediaLibrary.jsx:769-771` | MATCH | - |
| File menu: **Preview, Get Link, Replace, Move to folder, Rename, Edit in Canva, Move to trash**, plus download icon | `MediaLibrary.jsx:491-511`: Open, Preview and Details, Copy Link, Open in New Tab, Rename, Replace, Delete; Move in details (`MediaDialogs.jsx:197-203`) | PARTIAL: Delete is permanent (no "Move to trash"), no "Edit in Canva" | P1 |

## 10. Sites: Funnels and Websites

| GHL (observed live) | Nirantar | Status | Pri |
|---|---|---|---|
| Funnels list: "Build with AI", "New funnel", search, columns Name / Last updated / Funnel steps, folders ("All your funnels and folders will live here") | `AccountSites.jsx:248-370` list with steps and views; **no folders, no Build with AI** | PARTIAL | P1 |
| "Create new website": **From blank / Build with AI / From templates ("Over 1000+ Templates")** | Name-only dialog (`AccountSites.jsx:394-410`); always starts blank | MISSING (templates, AI) | P0 |
| Page builder: free drag-and-drop sections → rows → columns → elements (headline, sub-headline, paragraph, bullet list, image, video, button, form, survey, calendar, order form/2-step order, countdown, progress bar, nav menu, custom HTML/JS, social icons, FAQ, pricing…) (docs) | fixed section blocks: Hero, Text, Image, Video, Feature Grid, Testimonials, Pricing, FAQ, Call to Action, Form, Calendar, Countdown, Footer (`sites/blockLibrary.js:36-203`). No nav/header menu, custom HTML, order form/checkout, columns/rows, survey embed. | PARTIAL | P0 |
| Page settings: SEO meta, favicon, custom code head/body, tracking pixels, domain, path (docs) | `sites/SiteEditor.jsx:500-509` (Name, slug, page title, meta description, share image, noindex) and domain/DNS (`:48-66`). No custom head/body code, no favicon, no pixels. | PARTIAL | P1 |
| Funnel stats, A/B split test of steps, Sales tab (docs) | views / opt-ins per page (`SiteEditor.jsx:517-521`). No split test, no sales. | PARTIAL | P1 |
| Stores, Webinars, Analytics, WordPress tabs | none | MISSING | P2 |

## 11. Forms (observed live)

| GHL | Nirantar | Status | Pri |
|---|---|---|---|
| Forms sub-tabs **All forms, Analytics, Submissions, Settings**, "Form features", "Create form"; list Name / Updated on / Updated by | single list under "Forms & Surveys" (`AccountSites.jsx:298-325`); submissions per form (`sites/FormSubmissions.jsx`, CSV export) | PARTIAL: no Analytics tab and no global Submissions view | P1 |
| Builder tabs **Edit, Settings, Integrate, Submissions, Notifications, Analytics**; "Recommendations"; "Preview"; desktop/mobile; undo/redo; version history | `sites/FormBuilder.jsx:337-340` Build, Settings, Share & Embed, Submissions; Preview (`:362`) | PARTIAL: no Analytics, no Notifications tab (staff email only `:479`), no mobile toggle | P1 |
| Quick Add **Personal Info**: Full Name, First Name, Last Name, Date of birth, Phone, Email | contact mapping `sites/formModel.js:25-38` | MATCH | - |
| **Address**: Address, City, State, Country, Postal Code, Organization, Website | `formModel.js:30-37` | MATCH | - |
| **Text**: Single Line, Multi Line, **Text Box List** | Short Text, Long Text (`formModel.js:8,11`) | PARTIAL | P2 |
| **Choice**: Single Dropdown, **Multi Dropdown**, Checkbox, Radio, **Picture Choice** | Dropdown, Single Choice, Checkboxes (`:14-16`) | PARTIAL | P1 |
| **Rating** | none | MISSING | P2 |
| **Customized**: Text (static), **Html**, **Bot protection** (captcha), **Source**, **T & C**, **Score** | Consent (`:17`), Hidden / UTM (`:18`) | PARTIAL: no captcha, HTML, score | P1 (captcha P0 for spam) |
| **Other**: Image, **File Upload**, **Monetary**, Number, **Date & time**, **Signature**, **URL** | Number, Date (`:12-13`) | MISSING (File Upload, Signature) | P0 |
| **Payments**: **Sell Products**, **Collect Payment** | none | MISSING | P1 |
| "Add Object Fields" (custom fields of contacts and other objects) | `FormBuilder.jsx:101-108` "Save answer to contact field": standard and custom fields | MATCH | - |
| Conditional logic | `FormBuilder.jsx:29-54, :116, :131` | MATCH | - |

## 12. Surveys and Quizzes (observed live)

| GHL | Nirantar | Status | Pri |
|---|---|---|---|
| Separate **Surveys** tab: All surveys, Analytics, Submissions, Settings; "Create survey"; "Try survey preview"; templates ("Merchandise Two-Step Order Form", "Plan Purchase", "Membership Dues", "Use template") | a survey is a multi-step form (`AccountSites.jsx:403-406` "Survey (two steps with a choice question)"; steps and conditions in FormBuilder `:127-131`) | PARTIAL | P1 |
| Survey features: one-question-at-a-time slides, image selectors, **Math & scoring**, disqualify / jump-to-slide logic, abandoned-survey workflows | steps and show conditions only; no scoring, no image choice, no abandoned trigger | PARTIAL | P1 |
| **Quizzes** (scored results pages) | none | MISSING | P2 |

## 13. Chat Widget (observed live)

| GHL | Nirantar `components/settings/subaccount/ChatWidgetSettings.jsx` | Status | Pri |
|---|---|---|---|
| Located under Sites, tabs **Library, Insights**, list Name / Updated on / Chat type | under Settings; list of widgets (`:283-328`); **no Insights** | PARTIAL | P1 |
| "Select the type of chat": **All-in-one chat, SMS / Email chat, Live chat, Facebook chat, Instagram chat, WhatsApp chat, Voice AI** | one type: SMS/email-style chat with visitor details "Before the chat" / "After the first message" (`:295-296`) | PARTIAL: no live chat, FB/IG/WhatsApp routing or Voice AI | P1 |
| Appearance, welcome message, agent name/photo, business hours, away message, allowed sites, embed code | `:339-472` | MATCH | - |

## 14. QR Codes (observed live)

| GHL | Nirantar | Status | Pri |
|---|---|---|---|
| "Create QR code"; QR types (websites, forms, SMS, calls, email, payments…); dynamic QR; design customisation; **Bulk QR codes** by CSV; scan **Analytics** (total and unique scans, by type, date filter) | none (grep for "qr" in sites/marketing finds nothing) | MISSING | P1 |

## 15. Blogs (brief, observed live)

| GHL | Nirantar | Status | Pri |
|---|---|---|---|
| "Blogs": "Create blog", stats Total blog posts / Published blog sites / Visitors per week; list Blog site / Status / Description / Last updated; "New blog site"; post editor, categories, authors, RSS (docs) | none | MISSING | P2 |

## 16. Client Portal (brief, observed live)

| GHL | Nirantar | Status | Pri |
|---|---|---|---|
| Client Portal: Dashboard, Settings, Branded app (also Memberships > Client portal) | Memberships area exists (`components/marketing/memberships/*`); no client portal (login hub for courses, communities, affiliate, invoices) | MISSING | P2 |

---

## Top gaps ranked

1. **P0** Website/funnel creation is blank-only: no "From templates (1000+)" and no "Build with AI" (`AccountSites.jsx:394-410`).
2. **P0** The page builder has fixed section blocks only: no rows/columns, nav menu, custom HTML, or order form/checkout (`sites/blockLibrary.js`).
3. **P0** Forms are missing File Upload, Signature and captcha ("Bot protection") (`sites/formModel.js:8-18`).
4. **P0** Email template library is missing: no system templates by category, tags, favourites or "Choose / Preview" (`EmailTemplatesView.jsx`).
5. **P0** Sites tabs are missing Surveys, Quizzes, Chat Widget, QR Codes, Blogs, Client Portal, Stores, Webinars, Analytics (`AccountSites.jsx:270-272`).
6. **P1** QR Codes module is absent: types, dynamic codes, CSV bulk, scan analytics.
7. **P1** The email builder lacks Video, HTML, Spacer, Menu, Logo and Countdown Timer blocks, and has no 1/3/4-column layouts (`emailBlocks.js:20-27`).
8. **P1** Social Planner has no Statistics, no post approval workflow and no hashtag groups.
9. **P1** Campaigns lack folders, "Create with AI", resend to unopened, smart-list recipients and "Create an email sequence".
10. **P1** Forms lack Payments (Sell Products / Collect Payment), Picture Choice, Multi Dropdown, an Analytics tab and a global Submissions view.
11. **P1** Countdown timers have no visual templates (9 GHL styles) or style editor, and no email block.
12. **P1** Chat widget has only one type (no Live chat, FB/IG/WhatsApp, Voice AI), no Insights, and sits under Settings instead of Sites.
13. **P1** Media Storage has no Trash: Delete is permanent where GHL offers "Move to trash".
14. **P1** Brand Boards allow one board only: no multiple Design Kits / Brand Voices, no logos, no font upload.
15. **P1** Surveys have no scoring/math, image selector, templates, or separate Surveys list with Analytics.
16. **P2** Affiliate Manager has no Campaign, Payout, Media or Settings sections. Ad Manager is manual tracking only. Blogs and Client Portal are missing.
