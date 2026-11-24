# GHL vs Nirantar: Opportunities / Pipelines and Payments (2026-11-23)

Method: GoHighLevel sub-account "FranNest LLC" read live in the built-in browser (read only: menus, filter panels,
create pages opened and left without saving). All three GHL pipelines (Cold / Hot / Warm Opportunities, 4 stages each)
are empty and there are no invoices, products, etc., so screens that need an existing record (opportunity edit
window, invoice builder, estimate builder) were not opened; rows marked "(not verified live)" come from GHL's
known UI. Nirantar read from code at commit `2eb836d` (working tree). Line numbers are current.

Legend: MATCH = same capability, PARTIAL = exists but narrower, MISSING = not present.
Priority: P0 = blocks real use for Indian clients / core parity, P1 = visible gap users will ask for, P2 = nice to have.

Nirantar files:
- Board: `src/components/pipeline/PipelineBoard.jsx`, `board/*`, `OpportunityCard.jsx`, `CustomizeCardDrawer.jsx`
- Window: `src/components/pipeline/OpportunityModal.jsx`, `modal/*`
- Pipelines: `PipelinesTab.jsx`, `PipelineManagerModal.jsx`, `manage/*`
- Forecast: `ForecastTab.jsx`, `forecast/*`
- Payments: `src/pages/account/AccountPayments.jsx` (all tabs in one file), server `functions/src/billing/payments.js`,
  `functions/src/wave/payments.js`, public page `src/pages/PublicPay.jsx`
- Documents: `src/components/documents/**`

---

## 1. Opportunities board (GHL: Opportunities > Opportunities)

GHL top bar: pipeline picker (`All pipelines` + each pipeline + `New pipeline`), `N opportunities` pill,
`Import`, `Add opportunity`, view tabs (`Open opportunities` + `+ List` to add a view: `Board view` / `List view`),
`Advanced filters`, `Sort (1)`, search `Search opportunities`, `Manage fields`. Stage header: name, `N opportunities`, `$total`.

| Feature (GHL label) | Status | Nirantar | Pri |
|---|---|---|---|
| Pipeline picker, `New pipeline` from picker | MATCH | `PipelineBoard.jsx:1237` ("Manage all pipelines") | - |
| `All pipelines` option (list view only: "Switch to List view to view All pipelines") | MISSING | board is always one pipeline; `board/useBoardData.js` loads by `pipeline_id` | P1 |
| Board / List toggle | MATCH | `board/KanbanView.jsx`, `board/ListView.jsx` | - |
| View tabs (`Open opportunities`, `+ List` adds a saved view with Board/List type) | PARTIAL | saved views as a dropdown, not tabs; a view does not remember board vs list layout - `board/SavedViews.jsx:19` | P2 |
| Stage header count + value total | MATCH | `board/KanbanView.jsx` | - |
| Search opportunities | MATCH | `PipelineBoard.jsx` | - |
| Empty state "No opportunities yet" + `Add opportunity` / `Import` | MATCH | `EmptyOpportunitiesState.jsx` | - |
| Export CSV | MATCH (Nirantar extra in board menu) | `PipelineBoard.jsx:1327` | - |
| Drag between stages, lost-reason prompt, bottom Won/Lost/Abandoned drop dock | MATCH | `BottomStatusDropDock.jsx`, `LostReasonDialog.jsx` | - |

### 1a. Advanced filters (GHL drawer `Advanced filters`, `Search fields`, `Add filter`, `Add nested filter`, `Clear all`, `Cancel`, `Apply`)

GHL field list (exact): Opportunity Details: `Owner`, `Followers`, `Status`, `Pipeline`, `Stage`, `Source`,
`Primary contact's tags`, `Value`, `Last stage change date`, `Last status change date`, `Created on`, `Updated on`,
`Expected Close Date`, `Forecast Probability`, `Forecast Slippage Count`, `Forecast Slippage (Days)`,
`Opportunity won on`, `Opportunity lost on`, `Lost reason`. Associations: `Additional Contacts (Associated Contact)`,
`Primary Company (Associated Company)`, `Primary Contact (Associated Contact)`. Plus custom fields.
Operators per field: `Is`, `Is not`, `Is not empty`, `Is empty` (date fields), nested AND/OR groups.

Nirantar: fixed checklist popover "Filter opportunities" - `board/FilterBar.jsx:155-221` (Owner, Followers, Tags,
Source, Value range, Created range, Last stage change range, Stale, Custom fields) plus status chips `board/boardModel.js:12-16`.

| GHL filter | Status | Pri |
|---|---|---|
| Owner, Followers, Source, Value, Created on, Last stage change date, Status, custom fields | MATCH | - |
| Primary contact's tags | PARTIAL - Nirantar filters the opportunity's own tags, not the contact's | P2 |
| `Expected Close Date` | MISSING | P1 |
| `Lost reason` | MISSING (data exists: `OpportunityModal.jsx:752`) | P1 |
| `Opportunity won on` / `Opportunity lost on` | MISSING | P1 |
| `Updated on`, `Last status change date` | MISSING | P2 |
| `Forecast Probability`, `Forecast Slippage Count`, `Forecast Slippage (Days)` | MISSING (no slippage tracking at all, see 4) | P2 |
| `Pipeline`, `Stage` as filters (cross-pipeline) | MISSING (tied to All pipelines) | P2 |
| Associations (Additional contacts, Primary company) | MISSING (no associations model, see 2) | P2 |
| Operators `Is not` / `Is empty` / `Is not empty`; `Add nested filter` (AND/OR) | MISSING - only include-lists and ranges | P1 |

### 1b. Sort (GHL `Sort by Select field`, direction arrow, `Clear`)

GHL fields: `Opportunity name`, `Status`, `Value`, `Source`, `Created on`, `Updated on`, `Last stage change date`,
`Last status change date`, `Days since last stage change`, `Days since last status change`.
Nirantar presets `board/boardModel.js:262-268` (Newest/Oldest, Recently updated, Highest/Lowest value, Name A-Z, Longest in stage).

| Status | Missing pieces | Pri |
|---|---|---|
| PARTIAL | sort by `Status`, `Source`, `Last status change date`, `Days since last status change`; free field + direction picker instead of fixed presets | P2 |

### 1c. Manage fields / Customize card (GHL drawer `Customize card`)

GHL: `Card preview`, `Card layout` (`Default` / `Compact` / `Unlabeled`), `Fields (7 out of 8)`, `Quick actions`,
fields `Opportunity name`, `Smart tags` (New, `Create`), `Opportunity owner`, `Business name`, `Source`, `Value`,
`Lost reason`, `Add fields` groups `Other details` / `Primary contact details` / `Associations` / `Opportunity details`.

Nirantar: `CustomizeCardDrawer.jsx:328-336` (Layout Default/Compact/Unlabeled), `pipelineConstants.js:100+`
(same field ids incl. `smart_tags`), max 8 fields `card/cardConfig.js:3`. **MATCH**, except `Smart tags` shows plain
tags + Stale flag (`OpportunityCard.jsx:556`) because rule-based smart tags do not exist (see 3), and there is no
`Associations` field group. P2.

### 1d. List view

| Feature | Status | Nirantar | Pri |
|---|---|---|---|
| Table with sortable headers, row checkboxes | MATCH | `board/ListView.jsx:12-20` | - |
| Choose / reorder columns (`Manage fields` in list mode) | MISSING - columns fixed (Opportunity, Contact, Stage, Status, Value, Owner, Source, Created, Days in Stage) | P2 |
| All pipelines in one list | MISSING | P1 (same as 1) |

## 2. Add / edit opportunity window

GHL `Add new opportunity` ("Create new opportunity by filling in details and selecting a contact"), header link
`Manage fields`. Contact details: `Primary contact name *` (`Select contact`), `Primary email`, `Primary phone`.
Opportunity details: `Opportunity name *`, `Pipeline`, `Stage`, `Status`, `Value`, `Owner`, `Followers`,
`Business name`, `Source`, `Expected Close Date`, `Tags`. Buttons `Cancel` / `Create`.

Nirantar `OpportunityModal.jsx`: contact picker / quick-create (`:614-634`), `Opportunity Name` (`:665`), `Pipeline`
(`:676`), `Stage` (`:682`), `Status` (`:690`), `Win Probability (%)` (`:718`), `Expected Close Date` (`:740`),
`Lost Reason` + `Lost Note` (`:752-759`), `Owner` (`:772`), `Followers` (`:784`), `Business Name` (`:824`),
`Source` (`:827`), `Tags` (`:832`), `Custom Fields` (`:872`), duplicate-deal warning. Tabs `Details / Notes / Tasks /
Appointments / Activity` (`:54`). Saves only changed fields (sweep 2026-11-22).

| Feature | Status | Pri |
|---|---|---|
| All create fields above | MATCH (Nirantar also has probability override and lost note) | - |
| `Manage fields` in the window (choose which standard/custom fields show, mark required) | MISSING | P2 |
| Associations: additional contacts, primary company on an opportunity | MISSING (only `businessName` text) | P1 |
| Edit-window tabs Notes / Tasks / Appointments (GHL "Book/Update Appointment") / Activity | MATCH (GHL edit window not opened live: no records) | - |
| Payments / invoices on the opportunity (GHL links invoices & documents to the opportunity, not verified live) | MISSING - no invoice / estimate / document link in `modal/*` | P2 |

## 3. Pipelines (GHL: Opportunities > Pipelines)

GHL list: `Pipelines` "Use pipelines to track opportunities and sales progress across stages.", `Create pipeline`,
`Search`, columns `#`, `Pipeline name`, `Total stages`, `Updated on`, `Actions`; row menu `Edit`, `Duplicate`,
`Copy to sub-accounts`, `Manage permissions`, `Copy link`, `Move to position`, `Delete`.
Edit page (`?tab=stages`): tabs `Stages` / `Smart tags`; toggle `Use opportunity-level probability` ("When enabled,
each opportunity uses its own probability. When disabled, probability is based on the stage."); `Set pipeline display
colors` (`Default (no color)` / `Colored dot` / `Background tint`); stage table `Stage name`, `Probability (%)`,
`Show in reports`, `Actions`, `Add stage`, `Search`.
Smart tags tab: `Add smart tag`, columns `Label name`, `Color`, `Description`, `Last modified`; `Select prebuilt tags`:
`High Value` (Deal value > $10,000.00), `New Lead` (Created Date <= 3 days ago), `Unassigned Deal` (Owner is empty),
`Hot Deal` (High-value deals added this week with value > $5,000.00) ...

Nirantar: `PipelinesTab.jsx` (table + row menu: open, set default, `Duplicate Pipeline` `:220`, edit, delete),
`PipelineManagerModal.jsx` + `manage/StageEditor.jsx` (name, colour `:89-108`, probability `:149-164`,
stale-after days `:165`, `Funnel chart` / `Pie chart` toggles `:181-198`, reorder), `manage/LostReasonsEditor.jsx`,
`manage/DeletePipelineDialog.jsx` (move deals).

| Feature | Status | Pri |
|---|---|---|
| Create / edit / duplicate / delete (with move) pipeline, stage CRUD + reorder + colour + probability | MATCH | - |
| Stage `Show in reports` | MATCH (as Funnel/Pie toggles) | - |
| Lost reasons list, stale-after days | Nirantar extra | - |
| **Smart tags** (rule-based card tags per pipeline + prebuilt set) | MISSING (`pipelineConstants.js:110` field exists, no rules engine) | P1 |
| `Use opportunity-level probability` pipeline toggle | PARTIAL - Nirantar always lets an opportunity override (`modal/opportunityForm.js:52`); no per-pipeline switch | P2 |
| `Set pipeline display colors` (no color / dot / tint) | PARTIAL - always dot | P2 |
| `Manage permissions` (which users/roles see a pipeline) | MISSING - only role permissions `opportunities:*` | P1 |
| `Copy to sub-accounts` (agency) | MISSING (snapshots only) | P2 |
| `Copy link`, `Move to position` | PARTIAL (pipeline order exists, no copy link) | P2 |

## 4. Forecast (GHL: Opportunities > Forecast)

GHL: `All pipelines` picker, `Summary` / `Forecast timeline` tabs, `Advanced filters`. Summary: `Max potential revenue`,
`Expected revenue` ("Based on opportunity or stage probability"), `Won revenue`, `Open opportunities`;
`At-risk opportunities` + `Adjust risk settings` ("Opportunities whose expected close date was pushed this period":
`High risk` slipped 2+ times or 14+ days, `Medium risk`, `Low risk`); `Fix your forecast data` (`Missing close date`,
`Missing opportunity value`, `Overdue opportunities`); `Group by` `Status` table. Forecast timeline: board with columns
`No close date`, then one per month (`October`, `November`, ...) with count, value and `+0% of $x`, `Today` / `Month`.

Nirantar `ForecastTab.jsx:241-248` stat cards (Open Pipeline Value, Weighted Forecast, Won Revenue, Lost Value, Win Rate,
Average Deal Size, Average Time to Close, New Opportunities), funnel, stage mix, conversion, time in stage, created vs
won, lost reasons, won by source, leaderboard, stale list, `Closing Next` (`:485`).

| Feature | Status | Pri |
|---|---|---|
| Max potential / expected (weighted) / won revenue | MATCH | - |
| All pipelines rollup | MISSING (one pipeline at a time, `:172`) | P2 |
| **Forecast timeline** (deals as columns by expected close month, drag to re-date) | MISSING | P1 |
| At-risk / slippage tracking (count and days a close date was pushed) + `Adjust risk settings` | MISSING (no `close_date` history stored) | P2 |
| `Fix your forecast data` (missing close date / value / overdue) | PARTIAL (Closing Next only) | P2 |
| `Group by` + Advanced filters on forecast | MISSING | P2 |

## 5. Bulk actions and import

GHL `Bulk Actions` tab: "Track progress and results for bulk actions.", filters `All statuses` / `All actions`
(`Edit`, `Import`, `Delete`), columns `Action label`, `Operation`, `Status`, `User`, `Created`, `Completed`, `Statistics`.

| Feature | Status | Nirantar | Pri |
|---|---|---|---|
| Bulk-actions log tab | MATCH | `BulkActionsTab.jsx` -> `contacts/tabs/BulkActionsView` | - |
| Board selection bar: status, stage, owner, tags add/remove, add to workflow, delete, export | MATCH | `board/BulkActionBar.jsx:62-277` | - |
| Import opportunities CSV (map, Create / Update / Skip, results) | MATCH (GHL import wizard not opened live) | `ImportOpportunitiesModal.jsx`, `manage/importRunner.js` | - |

---

## 6. Payments: navigation

GHL sidebar (exact): `Invoices & Estimates` (`All Invoices`, `Recurring Invoices`, `Templates`, `Estimates`,
`Accounting Sync`), `Documents & Contracts` (`All Documents & Contracts`, `Templates`), `Orders` (`Orders`,
`Abandoned Checkouts`), `Subscriptions`, `Payment Links`, `Transactions`, `Products` (`Products`, `Collections`,
`Inventory`, `Reviews`), `Coupons`, `Gift Cards`, `Settings`, `Integrations`.

Nirantar tabs `AccountPayments.jsx:29-32`: `Transactions`, `Invoices`, `Credit Notes`, `Estimates`, `Products`,
`Payment Links`, `Subscriptions`, `Coupons`, `Settings`; Documents are a separate page `AccountDocuments.jsx`.

## 7. Payment provider / Integrations (P0)

GHL `Payment Integrations` "Manage payment providers here": `Stripe`, `PayPal`, `Authorize.net`, `NMI`,
`Manual Payment Methods` ("Enable offline or custom options such as Cash on Delivery..."), `Square`, `Adyen`,
`Mercado Pago`, `Search For More`. Invoice pages show the banner "Connect at least one payment gateway to start
receiving payments" + `Integrate Payment Gateway`.

| Feature | Status | Nirantar | Pri |
|---|---|---|---|
| **Razorpay for sub-account (client) payments** | MISSING. Client payments are Stripe Connect only: `AccountPayments.jsx:19,1006` `SubAccountStripeConnect`, `functions/src/wave/payments.js:10-12` (Stripe OAuth / webhook), notices "Connect Stripe (or turn on Test mode)" `:543,:787`, header stat "Stripe" `:1167`. Razorpay exists only for platform/agency billing (`functions/src/billing/providers/razorpay.js`, `razorpayWebhook.js`). | **P0** |
| UPI / Indian checkout on hosted pay page | MISSING (`PublicPay.jsx` uses Stripe Checkout or test cards) | **P0** |
| Manual payment methods (cash / cheque / bank transfer) | PARTIAL - `Record Payment` on Transactions `:413,:435` (methods `payments.js:948`), but not offered to the customer at checkout ("Pay by bank transfer" option on pay page) | P1 |
| Multiple providers / provider picker | MISSING (single provider) | P2 |
| Copy says "outside Stripe" / Stripe refund text (`:435,:448,:1126`) - needs provider-neutral wording once Razorpay lands | PARTIAL | P1 |

## 8. Invoices (`All Invoices`, `Recurring Invoices`, `Templates`)

GHL list: summary cards `Invoice(s) in Draft`, `Invoice(s) in Due`, `Invoice(s) received`, `Invoice(s) Overdue`
(count + amount); `Start Date` / `End Date`; `Search`; `Filters` (`Invoice Status`, `Payment Mode`); columns
`Invoice Name`, `Invoice Number`, `Customer`, `Issue Date`, `Amount`, `Status`; `Settings`; `New` menu:
`New Invoice`, `New Recurring Invoice`, `Import Invoices using CSV`.
Recurring: own list ("Automatically send invoices to customers at scheduled frequency") columns `Recurring Invoice Name`,
`Customer`, `Last Issued On`, `Frequency`, `Amount`, `Status`.
Templates: "Create templates for invoices and estimates for automation and consistency", `New Template`, tabs
`Invoices` / `Estimates`, columns `Template Name`, `Amount`.

Nirantar `InvoicesTab` `AccountPayments.jsx:502-598`, editor `DocDialog` `:243-337`, send `SendDialog` `:339-369`.

| Feature | Status | Pri |
|---|---|---|
| Create / edit / send by email + SMS / `Mark Sent Only` / resend / void / delete draft / PDF / hosted pay page / reminders | MATCH | - |
| GST tax invoice (CGST+SGST / IGST, HSN/SAC, GSTIN, place of supply), credit notes, GSTR-1 export | Nirantar extra (`:188`, `:209`, `:474`, `:1062`) | - |
| Recurring invoice (`Repeat this invoice`, every N week/month/year, first date, end date / count) | MATCH (inside the invoice dialog; `payments.js:693-714`, stop/resume `:579`) | - |
| Separate `Recurring Invoices` list with `Last Issued On` / `Frequency` | PARTIAL - recurring schedules hidden from "all" filter, counted only (`:514-517`) | P2 |
| Summary cards Draft / Due / Received / Overdue (count + amount) | PARTIAL - page-level `Collected` / `Outstanding` / `Monthly Recurring` only (`:1164-1166`) | P2 |
| Date range filter (`Start Date` / `End Date`) | MISSING (status filter + search only `:546`) | P1 |
| Filter by `Payment Mode` | MISSING | P2 |
| **Invoice / estimate Templates** | MISSING | P1 |
| `Import Invoices using CSV` | MISSING | P2 |
| Invoice name/title column | MATCH (`title`) | - |
| Payment schedule / partial instalments, late fees, tips, attachments in builder (not verified live) | MISSING (partial payments are recorded, but no scheduled instalments / late fee) | P2 |
| `Accounting Sync` (`QuickBooks`, `Xero`, `Wave`: push invoices, sync status) | MISSING (GSTR-1 CSV only) | P2 (Tally/Zoho Books more relevant in India) |

## 9. Estimates

GHL: "Create and Manage all estimates generated for your business", `Settings`, `New Estimate`; cards `in sent`,
`in accepted`, `in declined`, `in invoiced`; status tabs `All`, `Draft`, `Sent`, `Accepted`, `Declined`, `Invoiced`;
date range; columns `Quote Name`, `Estimate Number`, `Customer`, `Issue Date`, `Value`, `Status`.

Nirantar `EstimatesTab` `:631-689`: New Estimate, send/resend `:672`, convert to `Invoice` `:673`, accept/decline online
(public page), expiry (`Valid until`).

| Feature | Status | Pri |
|---|---|---|
| Create / send / accept-decline online / convert to invoice / expiry | MATCH | - |
| Status tabs + summary cards | PARTIAL (search only, no status filter in tab) | P2 |
| Date range filter | MISSING | P2 |
| Estimate templates, estimate `Settings` | MISSING (shared numbering in Settings `:1096`) | P2 |

## 10. Documents & Contracts (brief)

GHL: `Documents & Contracts (Proposals, Estimates & Contracts)`, `Settings`, `New`, buckets `Draft`,
`Waiting for others`, `Completed`, `Payments`, `Archived`; columns `Title`, `Status`, `Customer`, `Date modified`,
`Value`. Templates page tabs `Templates`, `Public Documents`, `Content Library`.

Nirantar `src/components/documents/**`: list with buckets incl. "Waiting for others" (`manage/manageModel.js:60`),
editor with pricing / signature / fields blocks, templates (`manage/TemplatesTab.jsx`, `starterTemplates.js`),
send, PDF export, payment sync (`functions/src/documents/paymentSync.js`).

| Feature | Status | Pri |
|---|---|---|
| Draft / waiting / completed lists, editor, e-sign, templates, send, pricing table -> invoice | MATCH | - |
| `Archived` bucket, `Payments` bucket | PARTIAL (no archive) | P2 |
| `Public Documents` (self-serve link anyone can sign), `Content Library` (reusable blocks) | MISSING | P2 |

## 11. Orders / Abandoned checkouts / Gift cards

| GHL | Status | Pri |
|---|---|---|
| `Orders` ("Track all order submissions in a single place", `Import as CSV`, columns `Customer`, `Source`, `Items`, `Order Date`, `Amount`, `Status`) | MISSING (no order forms / store; payment links create transactions only) | P1 |
| `Abandoned checkouts` (`Configure notifications`, `Export`, `Recovery status`) | MISSING | P2 |
| `Gift Cards` | MISSING | P2 |

## 12. Subscriptions

GHL: "Keep track of customer subscriptions created via order forms", `Add Subscription`, date range, `Search`,
`Filters`, columns `Provider`, `Customer`, `Source`, `Created`, `Amount`, `Status`.
Nirantar `SubscriptionsTab` `:825-874`: list with status filter, `Cancel at Period End`, cancel now, `Resume` (`:864-865`).

| Feature | Status | Pri |
|---|---|---|
| List, cancel / cancel at period end / resume | MATCH | - |
| `Add Subscription` manually (start one for a contact without a payment link) | MISSING ("Sell a recurring product through a payment link to start one." `:849`) | P1 |
| Date range filter, `Provider` / `Source` columns | MISSING | P2 |

## 13. Payment Links

GHL list: `Create New Payment Link`, date range, columns `Name`, `Link Url`, `Status`, `Price`, `Created At`.
Editor (`/paymentlinks/edit/new`): `Product` (`Select a product`), Options `Require customers to add a phone number`,
`Collect customer addresses`, `Allow coupon codes`, `Enable redirection to custom URL`; Advanced `Call to action for
payment link button` (`Pay`), `Branding`, `Add Terms And Conditions`, `Automatic Deactivation`; `Payment Mode`
`Test` / `Live`; live preview.

Nirantar `LinksTab` `:759-823`: `Link name`, items, `Tax rate`, `Description`, `Accept coupon codes`,
`Ask for phone number`, `Copy Link` `:794`, active toggle; text-to-pay from Conversations (`PaymentLinkPicker`).

| Feature | Status | Pri |
|---|---|---|
| Create link with products/custom items, coupons, phone, copy link, active/inactive | MATCH | - |
| `Collect customer addresses` | MISSING (needed for GST place of supply on B2B) | P1 |
| `Enable redirection to custom URL` (thank-you page) | MISSING | P1 |
| `Call to action` text, `Add Terms And Conditions`, `Automatic Deactivation` (after N sales / date) | MISSING | P2 |
| Live preview in editor | MISSING | P2 |
| `Payment Link Customization` settings (theme, `Use Brand Board`, `Background Color`, `Button Color`) | MISSING | P2 |

## 14. Transactions

GHL: "Track customer payments at a single place", `Import as CSV`, date range, `Search`, `Filters`, columns
`Customer`, `Provider`, `Source`, `Transaction Date`, `Amount`, `Status`.
Nirantar `TransactionsTab` `:371-458`: status filter, search, `Record Payment` (cash/cheque/bank/other), `Refund`
(full/partial, admin), test-mode flag, review flags (under/over-paid, duplicate `:43`).

| Feature | Status | Pri |
|---|---|---|
| List, search, status filter, refund, manual payment | MATCH | - |
| Date range filter | MISSING | P1 |
| CSV export / import | MISSING | P1 (export) |
| `Provider` / `Source` columns, transaction detail drawer (receipt, fee) | PARTIAL | P2 |

## 15. Products

GHL list: `Import as CSV`, `Import from Stripe`, `Create Product`, `N Products`, `Search`, `Filters`, columns `Image`,
`Product name`, `Product Type`, `Updated`, `Actions`. Create page sections `Product Information`, `Pricing`, `Variants`,
`Search Engine Listing`: `Include in Online store`, `Title *`, `Description` (rich text), `Enable Product Label`,
`Product Collection`, `Product Tax Code`, `Include tax in prices` (`As per Global Settings` / `Yes` / `No`),
`Attach Tax rates`, `Product Media` (image/video), Prices: `Type` (`Onetime` / recurring), `Amount`,
`Compare-at price`, `Track Inventory`, `Add Margin`, `Add another price`; `Add a variant`; SEO title/description/handle.
Sub-pages `Collections`, `Inventory` (`SKU`, `Available Quantity`, `Continue Selling when Out of Stock`), `Reviews`.

Nirantar `ProductsTab` `:691-757`: `Name`, `Description`, `Billing` (One-time/Daily/Weekly/Monthly/Yearly),
`Bill every`, `Free trial (days)`, `HSN / SAC code`, `GST rate`, `Available to sell`.

| Feature | Status | Pri |
|---|---|---|
| One-time / recurring price, trial, tax code (HSN/SAC + GST rate) | MATCH | - |
| Multiple prices per product (`Add another price`) | MISSING (one price) | P1 |
| Product image / media | MISSING | P1 |
| `Include tax in prices` (inclusive pricing - common in India, MRP) | MISSING | P1 |
| Variants, `Compare-at price`, inventory / SKU, collections, reviews, SEO, online store | MISSING (no store) | P2 |
| `Import as CSV` | MISSING | P2 |

## 16. Coupons

GHL list: tabs `All`, `Active`, `Scheduled`, `Expired`, columns `Coupon name`, `Coupon code`, `Discount`,
`Start Date`, `Status`, `Redemption Count`. Create page: `Coupon name *`, `Coupon code *` + `Generate`,
`Coupon type *`, `Start date-time *`, `End date-time`; rules `Limit the total number of times this coupon can be
redeemed`, `Limit to selected products on which the coupon can be applied`, `Limit use to once per customer`;
`Recurring payment settings` `Forever` / `Limited number of months`.

Nirantar `CouponsTab` `:876-941`: `Code`, `Name`, `Type` (percent / fixed), `Expires on`, `Max uses`, `Active`.

| Feature | Status | Pri |
|---|---|---|
| Code, name, percent/fixed, expiry, max uses, active, redemption count | MATCH | - |
| Start date (scheduled coupons) + status tabs | MISSING | P2 |
| `Limit to selected products` | MISSING | P1 |
| `Limit use to once per customer` | MISSING | P1 |
| `Generate` code button | MISSING | P2 |
| Subscription duration `Forever` / `Limited number of months` | MISSING | P2 |

## 17. Payments Settings

GHL settings menu: `Receipts`, Taxes (`Tax display settings`, `Automatic taxes`, `Tax rates`, `Tax zones`),
Notifications (`Customer Notifications`, `Team Notifications`), Shipping & delivery (`Shipping`, `Pickup in store`,
`Shipping origin`), `Subscriptions`, `Miscellaneous Charges`, `Payment Link Customization`.

| GHL setting | Status | Nirantar | Pri |
|---|---|---|---|
| `Receipts`: "Enable automatic sales receipts for payments", `Title`, `Receipt prefix`, `Receipt start number`, `From Name`, `From Email`, `Subject`, `Email Template`, `Add Notes / Terms` | MISSING - no payment receipt email / numbered receipts (Settings has invoice/estimate/credit-note prefixes `:1096`) | P1 |
| `Tax rates` (`Name`, `Rate`, `Description`, `Tax Id Number`, `Tax Agency`) | MATCH-ish (`Tax Rates` `:1079` name + percent) + GST panel `:1017` | - |
| `Tax display settings`, `Tax zones`, `Automatic taxes` | MISSING (GST covers India) | P2 |
| `Customer Notifications` / `Team Notifications` (abandoned cart, order confirmation, order fulfillment emails) | MISSING; Nirantar has `Payment Reminders` `:1112` (Nirantar extra) | P2 |
| `Subscriptions`: retry schedule, final status, "Automatically create invoices for failed subscription payments" + send by `Email` / `SMS` | PARTIAL - `Failed Subscription Payments` `:1126` retry days + final action, test mode only; no auto-invoice on failure | P2 |
| `Miscellaneous Charges`: "Enable passing processing charges to customers" (convenience fee) | MISSING | P2 |
| Shipping / pickup / origin | MISSING (no physical goods) | P2 |
| `Business Details` | MATCH `:1008` | - |
| Team permissions for payments ("Control who can see your payments") | PARTIAL - admin-only settings `:943`; no per-user payments visibility | P2 |

---

## Top gaps (ordered)

1. P0 Razorpay (and UPI) for sub-account client payments - today Stripe Connect only (`AccountPayments.jsx:19,1006`, `functions/src/wave/payments.js:10-12`).
2. P0 Provider-neutral hosted pay page / copy (Stripe wording at `AccountPayments.jsx:435,448,543,787,1126,1167`).
3. P1 Advanced filter builder: operators (`Is not`, `Is empty`, nested AND/OR) and missing fields `Expected Close Date`, `Lost reason`, `won on` / `lost on` (`board/FilterBar.jsx:155-221`).
4. P1 `All pipelines` list view (cross-pipeline table).
5. P1 Forecast timeline (columns by expected close month).
6. P1 Pipeline Smart tags (rule-based, prebuilt High Value / New Lead / Unassigned Deal / Hot Deal).
7. P1 Pipeline `Manage permissions` (per-user/role pipeline visibility).
8. P1 Opportunity associations (additional contacts, primary company).
9. P1 Payment receipts (auto receipt email, numbering) - `Receipts` settings.
10. P1 Invoice & estimate Templates.
11. P1 Date-range filters + CSV export on Transactions / Invoices.
12. P1 Payment link: `Collect customer addresses`, `Enable redirection to custom URL`.
13. P1 Products: multiple prices, image, tax-inclusive pricing.
14. P1 Coupons: limit to products, once per customer.
15. P1 Manual `Add Subscription` and Orders list (order forms / store not built).
