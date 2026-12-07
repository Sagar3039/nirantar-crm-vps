> **Legacy (Firebase era).** Plan for the marketing hub when it read Firestore. The data now comes from the VPS API and PostgreSQL.

# Project: GoHighLevel Marketing Hub Replication

## Architecture
- **Framework & Libraries**: React 18, Vite 6, Tailwind CSS, Lucide React, Radix UI primitives (`@radix-ui/react-tooltip`, `@radix-ui/react-tabs`, `@radix-ui/react-switch`), Recharts (`^2.15.4`).
- **Container Route**: `/account/:accountId/marketing` managed by `src/pages/account/AccountMarketing.jsx`.
- **Core Constants & Pure Logic Engine**: `src/components/marketing/marketingConstants.js` encapsulates tab definitions, query normalization, sample datasets, funnel calculations, KPI formulas, and time-series helpers. Decoupled from JSX to enable native Node.js execution in test suites.
- **Component Decomposition**:
  - `src/pages/account/AccountMarketing.jsx`: Main container hosting 9 GoHighLevel top tabs with `?tab=` query sync.
  - `src/components/marketing/EmailStatisticsView.jsx`: High-fidelity Statistics dashboard with sample banner, funnel, KPI cards, trend chart, and top emails table.
  - `src/components/marketing/CampaignsManagementView.jsx`: Sub-pill campaign manager with status badges, CRUD, and dispatch.
  - `src/components/marketing/TemplatesHubView.jsx`: Sub-pill hosting `EmailTemplatesView` and `SmsTemplatesView` preserving existing template operations.
  - Supporting tab views: `SocialPlannerView.jsx`, `CountdownTimersView.jsx`, `AffiliateManagerView.jsx`, `BrandBoardsView.jsx`, `AdManagerView.jsx`, `MarketingProspectingView.jsx`, and direct imports of `SnippetsView.jsx` and `TriggerLinksView.jsx`.
- **Data Flow & Persistence**:
  - Demo / Sample Mode: Defaults to `true`, toggled via "Clear sample data" / "Restore sample data", persisted in `localStorage`.
  - Live CRM Mode: Queries Firestore `Campaign`, `EmailTemplate`, `SmsTemplate`, and `Activity` filtered by `sub_account_id == accountId`.
- **Test Infrastructure**:
  - `tests/ghl-marketing-hub.test.js`: Native `node:test` suite verifying all 8 functional domains.
  - `tests/run-tests.js`: Master test runner including CRM pipeline, security, OTP, and marketing suites.
  - `functions/`: Cloud functions backend test suite.

## Feature Inventory
| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | 9 Top-Level Navigation Tabs | Emails, Social Planner, Snippets, Countdown Timers, Trigger Links, Affiliate Manager, Brand Boards, Ad Manager, Prospecting | M1 | ORIGINAL_REQUEST §R1 |
| 2 | URL Query Parameter Sync | Synchronize active tab with `?tab=` and browser history navigation with legacy fallback support | M1 | ORIGINAL_REQUEST §R1 |
| 3 | Core Logic & Constants Module | Shared data structures, sample datasets, normalization, and pure calculation helpers in `marketingConstants.js` | M1 | Survey |
| 4 | Email Marketing Sub-Pills | Statistics, Campaigns, Templates sub-pill navigation under Emails with query sync | M2 | ORIGINAL_REQUEST §R2 |
| 5 | Sample Data Toggle Banner | Banner with "Clear sample data" / "Restore sample data" and "+ Create campaign" CTA | M2 | ORIGINAL_REQUEST §R3 |
| 6 | Filter Bar | Dynamic campaign selector dropdown and date range picker | M2 | ORIGINAL_REQUEST §R3 |
| 7 | Engagement Summary Funnel | 4-stage funnel (Delivered 100%, Opened 38%, Clicked 11%, Ordered 1%) with cumulative badges and channel legend | M2 | ORIGINAL_REQUEST §R3 |
| 8 | Performance Analysis KPI Cards | 4 cards (Email Delivered, Bounced, Unsubscribed, Spam Complaints) with info tooltips | M2 | ORIGINAL_REQUEST §R3 |
| 9 | Metric Trend Analysis Chart | Dropdown selector (Open/Click/Bounce/Unsubscribe), headline KPIs, and Recharts AreaChart | M2 | ORIGINAL_REQUEST §R3 |
| 10 | Top Performing Emails Table | Table with Title, Date, Delivered, Open Rate, Click Rate, Type, metric sort, and "Show statistics in numbers" toggle | M2 | ORIGINAL_REQUEST §R3 |
| 11 | Existing Template & Campaign Preservation | Seamless hosting of `EmailTemplatesView` and `SmsTemplatesView` with zero feature loss | M2, M3 | ORIGINAL_REQUEST §R2, §R4 |
| 12 | Production CRM Firestore Integration | Querying and mutating `Campaign`, `EmailTemplate`, `SmsTemplate`, and `Activity` with `sub_account_id` tenant isolation | M3 | ORIGINAL_REQUEST §R4 |
| 13 | Automated Test Suite (tests/ghl-marketing-hub.test.js) | Comprehensive 8-suite automated test coverage registered in `tests/run-tests.js` | M4 | ORIGINAL_REQUEST §Acceptance |
| 14 | Quality Guardrails Verification | Zero failures on `node tests/run-tests.js`, `functions/` `npm test`, and `npm run build` | M4 | ORIGINAL_REQUEST §Acceptance |

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| 1 | Marketing Hub Core Foundation & Navigation | `marketingConstants.js`, `AccountMarketing.jsx` 9 tabs, query sync, supporting views | none | PLANNED |
| 2 | Email Sub-Pills & High-Fidelity Statistics Dashboard | `EmailStatisticsView.jsx` (banner, funnel, KPIs, trend chart, table, sample toggle), `CampaignsManagementView`, `TemplatesHubView` | M1 | PLANNED |
| 3 | CRM Integration & Template/Sending Preservation | Firestore query integration (`Campaign`, `Activity`), multi-tenant isolation, template compatibility | M2 | PLANNED |
| 4 | Final Milestone: Test Suite, Guardrails & Adversarial Verification | `tests/ghl-marketing-hub.test.js`, `run-tests.js` integration, full test & build passing | M1, M2, M3 | PLANNED |

## Interface Contracts
### `marketingConstants.js` ↔ Frontend Components & Tests
- `normalizeMarketingTab(tabParam: string): string`
  - Maps legacy aliases (`email` -> `emails`, `sms` -> `snippets`, etc.) or returns valid tab ID. Defaults to `emails`.
- `normalizeEmailSubPill(subParam: string): string`
  - Validates `statistics`, `campaigns`, `templates`. Defaults to `statistics`.
- `calculateFunnelPercentages(metrics: object): object`
  - Computes cumulative conversion percentages relative to Delivered. Safe division guards against zero delivered.
- `calculateKpiMetrics(campaigns: array): object`
  - Calculates totals and percentage rates for Delivered, Bounced, Unsubscribed, Spam Complaints.
- `getMetricTrendSeries(metricKey: string, timeFilter: string): array`
  - Returns formatted time-series data for Recharts `AreaChart`.
- `sortTopPerformingEmails(emails: array, sortBy: string, direction: string): array`
  - Sorts campaign table rows by open rate, click rate, delivered count, or execution date.

### `AccountMarketing.jsx` ↔ Sub-Views
- Props passed to child views: `{ accountId: string, onNavigateToCampaigns: function }`.
- Multi-tenant isolation: All Firestore calls must filter with `where("sub_account_id", "==", accountId)`.

## Code Layout
- `src/components/marketing/marketingConstants.js` (Pure logic, constants, calculations, sample data)
- `src/pages/account/AccountMarketing.jsx` (Top-level marketing container & tab router)
- `src/components/marketing/EmailStatisticsView.jsx` (Statistics dashboard)
- `src/components/marketing/CampaignsManagementView.jsx` (Campaign management view)
- `src/components/marketing/TemplatesHubView.jsx` (Templates hub hosting email & SMS templates)
- `src/components/marketing/SocialPlannerView.jsx` (Social planner tab)
- `src/components/marketing/CountdownTimersView.jsx` (Countdown timers tab)
- `src/components/marketing/AffiliateManagerView.jsx` (Affiliate manager tab)
- `src/components/marketing/BrandBoardsView.jsx` (Brand boards tab)
- `src/components/marketing/AdManagerView.jsx` (Ad manager tab)
- `src/components/marketing/MarketingProspectingView.jsx` (Prospecting tab)
- `tests/ghl-marketing-hub.test.js` (E2E / integration test suite)
- `tests/run-tests.js` (Test runner entrypoint)
