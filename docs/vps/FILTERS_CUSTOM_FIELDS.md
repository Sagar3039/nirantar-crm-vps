# Contact filters, smart lists and custom fields (VPS)

The owner's brief: filtering and custom fields should work "just like GoHighLevel". This page compares what we had
with GHL, explains what was built on the VPS (PostgreSQL + Node API) and the React app, and lists what is left.

GHL sources: help.gohighlevel.com ("Advanced Filters in Smart Lists" 155000007530, "How to Create & Manage Smart
Lists" 48001062094, "Bulk Actions for Contacts" 48001167703, "How to use Custom Fields" 48001161579, "Custom Values"
48001161575), the "Advanced filters 2.0" changelog on ideas.gohighlevel.com, the marketplace API docs for custom
fields and custom values, and the owner's own GHL account (the drawer layout, the field sections and the custom field
drawer).

## 1. Audit: before this branch vs GHL

Legend: ✅ matched · ⚠️ partial · ❌ missing. "After" is this branch.

### Contact filters

| GHL | Before | After |
|---|---|---|
| A right-side **Filters** drawer with a "Search field" box and collapsible sections (Contact information, DND, Contact activity, then custom field folders) | ❌ An inline "Advanced Filter Rules" panel with one native `<select>` of every field, and quick filter selects | ✅ `FilterDrawer.jsx`: search, sections, custom fields grouped by their folder |
| A filter row: field (pencil to change), operator, value, trash | ⚠️ Rows existed, but no pencil and no type-aware values | ✅ |
| "+ Add nested filter" = AND inside a group; "+ Add Filter" = a new OR group | ⚠️ Groups existed, but each group and the list picked all/any by hand (the default was AND everywhere) | ✅ New filters use GHL's shape `{ match: "any", groups: [{ match: "all" }] }`. Older saved lists keep their stored all/any and still evaluate the same way |
| Footer: Clear all filters, Cancel, Apply (a draft until Apply) | ❌ Every change applied at once | ✅ |
| Text operators: is, is not, contains, does not contain, is any of, is none of, is empty, is not empty | ⚠️ No any of / none of / ends with | ✅ Plus starts with and ends with |
| Number operators: equal, not equal, between, >, >=, <, <=, empty | ⚠️ =, >, <, empty only | ✅ |
| Date operators: is / is not on a day, before, after, between, in the last N days, more than N days ago, in the next N days, today, yesterday, tomorrow, this week / month / quarter / year, empty | ⚠️ Before, after, within last N, more than N ago, empty | ✅ Also last week, last month and last year. The server counts days in the viewer's time zone |
| Tags: is any of, is none of (GHL); has all of (we had it already) | ✅ any / all / none / no tags | ✅ Also "has any tag" |
| Dropdown / radio / checkbox / multi-select custom fields filter like tags | ❌ Every custom field was filtered as plain text, number or date | ✅ `select` (is, is not, is any of, is none of) and `multi` (has any / all / none) types, with ticked option lists |
| DND fields: Enabled / Disabled (DND all, SMS, Email, Calls, WhatsApp) | ❌ | ✅ `boolean` type. We have no Inbound, FB, or GMB DND channels |
| Owner (assigned user) | ✅ | ✅ The server also matches older stored values (email or name) through `aliases` |
| Contact activity: Import, Last activity, Last activity type, Updated | ⚠️ Last activity only | ✅ |
| Created by, Last updated by, Source type, Website, Timezone, Date of birth | ⚠️ Some | ✅ |
| Applied filters shown as chips | ❌ | ✅ A chip row under the toolbar: click a chip to edit it, × to remove it |
| **Large accounts (VPS)**: filters answered by the server | ❌ `specToQuery` marked any smart-list condition "unsupported". Select-all, export, list counts and tag facets on a VPS sub-account still called the Firebase `contactsQuery` callable, so they did not see VPS data | ✅ Everything runs as SQL on the VPS (section 2) |
| Opportunity / attribution / client-portal sections, Email status, Age, social IDs, Workflow (active/finished), Last appointment | ❌ | ❌ Left for later (section 5) |

### Smart lists

| GHL | Before | After |
|---|---|---|
| Save the current filters as a smart list | ✅ "Save as Smart List" | ✅ Also in the chip row |
| Lists are evaluated automatically (contacts can't be added by hand) | ⚠️ Lists made by an import keep their imported contacts as well. That is a deliberate extra and is kept | ✅ |
| Sharing: private to the creator, shared with chosen users, or global | ❌ Every list was visible to everyone | ✅ "Who can see this list": Everyone (also the default for older lists), Only me, or Me and chosen team members. Sub-account admins see every list so they can manage them |
| Column chooser, sort, page size 20 / 50 / 100 | ✅ (saved with the list) | ✅ The server can now also sort by phone, status, source and job title |
| Bulk actions on the filtered set (add/remove tag, delete, SMS, email, workflow, export, update field) | ⚠️ They worked on Firestore. On the VPS, select-all and export went to Firebase | ✅ Select-all, export and counts come from the VPS. The jobs endpoint also accepts `filters` with `conditions` or `list_id` directly |
| Clone, rename, mark default, export a list | ✅ Duplicate / rename / export existed | ✅ (unchanged) |

### Custom fields

| GHL | Before | After |
|---|---|---|
| Types: Single line, Multi line, Text box list, Number, Phone, Monetary, Dropdown (single), Dropdown (multiple), Radio select, Checkbox, Date picker, Date & time, File upload, Signature, User, Rich text, URL (and Email on forms) | ⚠️ 15 listed, but only Single line, Number, Date, Checkbox, Dropdown and Paragraph actually worked. The rest showed a text box. No Text box list, Date & time or User | ✅ All 18 work in settings, on the contact page, in the Add Contact drawer, in the company window and in the opportunity window (`CustomFieldControl.jsx`) |
| Options for dropdown, multi-select, radio and checkbox | ⚠️ Dropdown only | ✅ All four. Text box list has its box labels |
| Folders (sections on the record) | ✅ | ✅ Also used as sections in the filter drawer |
| Key / merge tag `{{contact.field_key}}` generated from the name | ✅ (the server keeps keys unique) | ✅ Shown in the editor and the live preview. GHL lets you edit the key; ours stays generated (section 5) |
| Description (200 characters), placeholder, "Set default value" | ❌ | ✅ |
| Required | ❌ (GHL sets it per form element) | ✅ "Required on forms": a form field mapped to the custom field starts out required and takes the field's placeholder and options |
| Live preview in the create drawer | ❌ | ✅ |
| Custom fields on Opportunity and Company | ⚠️ Opportunity yes. Company fields could be created but were shown nowhere | ✅ The Add / Edit Business window edits company custom fields, starting from their defaults |
| Custom values (`{{custom_values.key}}`) | ✅ Settings > Custom Values | ✅ Unchanged |
| Forms: answers saved in the field's shape | ⚠️ Every answer was joined into one text | ✅ Multi-select fields keep a list and number/monetary fields keep a number (`formModel.customAnswer`) |
| CSV import mapping | ✅ text, number, date, checkbox, dropdown, multi | ✅ Also text box list ("Label: text; Label 2: text") and file links |
| Filters per field type | ❌ | ✅ (see above) |

## 2. What was implemented, by file

Server (`server/`)

- `migrations/999u_contact_filters.sql` adds safe helper functions: `crm_try_num` and `crm_try_date` (never raise), and `crm_jsonb_text`, `crm_jsonb_texts` and `crm_jsonb_blank` (read a custom field value of any shape). It also adds three indexes: `contacts_custom_fields` (a GIN `jsonb_path_ops` index on `custom_fields`), `contacts_source`, and `contacts_import_lists` (GIN). Every statement is `CREATE OR REPLACE` / `IF NOT EXISTS`, and no stored data changes.
- `src/lib/contactFilterSql.js` is the filter engine (pure). It turns the condition-group spec into one parameterised SQL condition:
  - fixed tables `FIELDS` (standard field → SQL expression) and `OPERATORS` (per type);
  - `customFieldFilterType`, timezone-aware day ranges, and size limits;
  - unknown fields or operators raise an `InputError` (HTTP 400). They never reach SQL.
- `src/repo/contacts.js`:
  - `whereFor` takes `conditions`, `listConditions` and `list` (a saved smart list: its chosen contacts or import list OR its conditions).
  - `loadFilterContext` loads the custom field types once per request.
  - New `queryContacts` (ordered ids/rows with offset, for select-all and export) and `contactFacets` (tag and source counts).
  - New sorts: phone, status, source, job title.
- `src/repo/contactQuery.js` handles a list spec: the `conditions` JSON, a saved smart list by `list_id` (older flat lists converted), and `resolveFilters`.
- `src/app.js`:
  - `GET /contacts` and `/contacts/count` accept `conditions`, `list_conditions`, `list_id` and `tz`.
  - New `POST /contacts/list`, the same list with filters in the body.
  - New `POST /contacts/query`: the `contactsQuery` actions `ids`, `rows`, `full`, `page`, `counts`, `facets` and `warm`, answered in SQL.
  - Bulk tag and bulk job selections resolve `conditions` and `list_id` too.
- `src/admin/customSchema.js` (`save_field`) stores placeholder, description, default value, required, currency, accepted files and max files in the same transaction, through the vendored service's `stamp`. The vendored service itself is unchanged.
- `src/admin/vendor/customFieldTypes.js` is a copy of `src/lib/customFieldTypes.js`; a test checks that the two match.
- `src/repo/intake.js` and `src/lib/formModel.js`: form answers are stored in the custom field's shape.

App (`src/`)

- `lib/smartListFilter.js`:
  - GHL sections and fields, the new operators per type, and `customFieldFilterType`;
  - the browser evaluator for the new operators (used by small sub-accounts);
  - helpers for chips and the drawer (`describeCondition`, `cleanDrawerFilters` with owner aliases, `removeCondition`, `valueForOperator`, `catalogSections`);
  - smart list sharing (`canSeeSmartList`).
- `lib/contactsApiModel.js`: `specToQuery` sends the conditions, a saved list by id, and the time zone. The "unsupported smart-list conditions" path is gone.
- `lib/contactsApi.js`: the list is read with `POST /contacts/list`; new `pgContactsQuery`.
- `lib/contactsServer.js`: `contactsQuery` actions for a VPS sub-account go to the VPS (select all, export, list counts, tag facets, pages).
- `components/contacts/FilterDrawer.jsx`: the GHL drawer (field picker, rows, nested filter / Add Filter, Clear all / Cancel / Apply).
- `components/contacts/ConditionValueInput.jsx`: the value input for each type and operator (option checklists, from/to ranges, day counts, team member).
- `components/contacts/SmartListConditions.jsx` (the smart list panel): uses the same value inputs, fields by section, and reshapes the value when the operator changes.
- `pages/account/AccountContacts.jsx`:
  - the Filters button opens the drawer, and a chip row shows the applied filters;
  - the Add Contact drawer gets typed custom field inputs with their defaults;
  - company fields are passed to Companies;
  - smart lists are filtered by sharing.
- `components/contacts/AddSmartListPanel.jsx`: "Who can see this list".
- `lib/customFieldTypes.js`: GHL's type list, `controlKindOf`, `cleanFieldConfig`, `customValueText` and `defaultCustomValues`.
- `components/customFields/CustomFieldControl.jsx`: one input for every type. A signature pad saves a PNG data URL, and a file field keeps links.
- `components/settings/CustomFieldsManager.jsx`:
  - GHL types and options for every option type;
  - description (200), placeholder, default value, required, currency, and file settings;
  - a live preview panel.
- `components/contacts/ContactDetailsPanel.jsx` ("Additional Info" only; the header is not touched), `components/pipeline/modal/CustomFieldInputs.jsx` and `opportunityForm.js`, and `components/contacts/tabs/CompaniesView.jsx`: typed inputs.
- `components/sites/FormBuilder.jsx`: mapping a form field to a custom field brings over the field's required flag, placeholder and options.
- `lib/customFieldValues.js` (import): text box list and file values; type labels.
- `lib/mergeFieldCatalog.js`: labels for the new types.

### VPS only (Firebase = sign-in)

The owner's rule: every account runs on the VPS, and Firebase is used for Authentication only. In this area:

- **Contacts list.** `useLargeContacts` and `AccountContacts.loadData` always read from the VPS. The count comes from `GET /contacts/count` and pages from `POST /contacts/list`, with search, filters, smart lists and sorts done in SQL. The browser-side list for small sub-accounts and the Firestore pages are gone.
- **`contactsQuery`.** `src/lib/contactsServer.js` always calls `POST /contacts/query` (ids, rows, full, page, counts, facets, warm, and now **duplicates**, also done in SQL). The Firebase callable is no longer used.
- **Smart lists.** `src/lib/smartListsApi.js` (list / create / update / delete) uses the VPS records API, and the live list uses `vpsWatch`. `AccountContacts` and `SmartListsView` no longer touch Firestore for smart lists.
- **Custom fields and values.** `src/lib/customSchema.js` uses `POST /v1/callables/customSchema` and `/custom-schema`, and `/custom-values` on the VPS. The Firestore reads and writes and the Cloud Functions callable are removed. `AccountContacts` loads custom fields with `listSchemaRecords`.
- **Page tests.** These run against the real server and PostgreSQL (`tests/integration/vps-server-bridge.mjs`): `custom-fields`, `contact-filters` and `contacts-large`.

Firestore fallbacks still in files this branch touched. All are outside filters, smart lists and custom fields:

- `AccountContacts.jsx`:
  - contact creates and bulk jobs (`contactsWrite.js`: `createContact`, `startContactsJob`);
  - `findContactsByKeys` / `forgetContactCount` (`contactsData.js`);
  - `_getDocs("Automation")`, `_getDocs("Pipeline")` and `_getDoc("SubAccount")` through `firestoreCrud.js`.
  - `firestoreCrud.js` goes to the VPS when the backend flag lists the account, otherwise to Firestore.
- `CompaniesView.jsx`: company writes through `contactsWrite.js` (`writesToPostgres`).
- `functions/src/automation/smartListEval.js` and `functions/src/contacts/*`: the old Firebase code, which is no longer called from this area.

## 3. Performance approach (170,000 contacts per sub-account)

**Choice: keep custom field values in `contacts.custom_fields` (jsonb, keyed by field id) and index that column with
GIN `jsonb_path_ops`. We did not add a typed values table.**

Why:

- **Nothing to migrate or keep in step.** Every writer already writes `custom_fields`: the contact page, imports, merges, forms, lead ads, workflows, bulk "update field", and the Firestore exporter. A typed `contact_field_values` table would need a dual write in each of those paths and a backfill of about 170k × N rows per sub-account. Any path we missed would silently fall out of sync. The jsonb column can't drift.
- **Option fields are the common filter, and they use the index.**
  - "Tier is Gold", "Plan has any of Pro, Enterprise" and similar conditions become `custom_fields @? '$."<id>" ? (@ == "Gold" || ...)'`. Lax mode also matches a value inside a stored list.
  - `jsonb_path_ops` GIN answers that directly. A test checks the plan uses `contacts_custom_fields`.
  - A case-insensitive recheck (`crm_jsonb_texts`) then runs on the few rows the index returns. The index lookup tries the option spellings the UI sends (exact, lower, upper and title case), so stored values still match when their case differs.
- **Everything else stays inside one sub-account.**
  - Every query starts with `sub_account_id = $1 AND deleted_at IS NULL` (`contacts_list` and friends). Text "contains", number ranges and custom date ranges are row filters over that one sub-account's rows; they never scan other tenants.
  - A page is keyset-paged on `(sort value, id)` with `LIMIT n+1`, so page 1 stops as soon as it has its rows.
  - `count(*)` is the only full pass over the sub-account. On 170k rows with jsonb extraction that is a few hundred milliseconds. The page asks for the count once per filter, not once per page.
  - A typed table would turn those range filters into joins, and the join would be no faster for a multi-condition AND/OR mix.
- **Standard fields use the indexes they already had.**
  - Tags: `tag_keys && / @>` on `contacts_tags` (GIN).
  - Email "is": `email_key`. Phone "is": `phone_tail`.
  - Status: `contacts_status`, matched by exact spelling first.
  - Created / updated / last activity: these stay sargable because the day range becomes two `timestamptz` bounds in the viewer's time zone (`created_at >= $a AND created_at < $b`), not a function of the column.
  - Source and import lists: the new indexes.
- **Safety.**
  - Every value is a bind parameter, and so is every custom field id (`c.custom_fields -> $n`).
  - Field and operator names come from fixed tables. LIKE patterns are escaped, and jsonpath literals are JSON-quoted.
  - Limits: 20 groups, 60 conditions, 500 characters per value, 100 values per list, 36,500 days.
  - A value that is not a number or date never raises an error inside SQL (`crm_try_num` / `crm_try_date`), so one bad record can't break a list.
- **When to revisit.** If a sub-account regularly filters on a text custom field with "contains" and counts become slow, add a per-field expression index, for example `CREATE INDEX ... ((lower(custom_fields->>'<id>')) gin_trgm_ops) WHERE sub_account_id = '<id>'`. That is still the jsonb column, so no data moves.

The GIN index is built in the migration's transaction, which blocks contact writes while it builds. On the production
size (about 400k contacts in total) that should take tens of seconds. Run the migration in a quiet minute, or build
`contacts_custom_fields` first by hand with `CREATE INDEX CONCURRENTLY` (same name), after which the migration skips it.

## 4. Tests

- `server/test/contact-filters.test.js` (21 tests, including duplicates in SQL):
  - the SQL builder: injection, unknown fields and operators, incomplete conditions, every operator of every type;
  - on PostgreSQL: every operator against seeded contacts, AND/OR groups, saved smart lists, the list and query routes, bulk jobs on a filtered set;
  - large data: 20,000 contacts keyset-paged exactly once, select-all of a large filtered set, and the GIN index in the plan.
- `tests/contact-filters.test.js` (18 tests):
  - the browser and the server have the same operators, fields and type mapping, and the vendored `customFieldTypes.js` is identical;
  - the new operators in the browser, the drawer model (sections, search, chips) and smart list sharing;
  - custom field settings cleaning, and form answer shapes.
- `tests/contacts-backend.test.js`: `specToQuery` sends conditions, list ids and the time zone (rewritten).
- `tests/integration/contact-filters.integration.mjs` (32 checks): the drawer end to end, every type's input, and Settings > Custom Fields with the new types, settings and live preview, on the real VPS API.
- `tests/integration/contacts-large.integration.mjs` (24 checks, rewritten for the VPS): 8,000 contacts in PostgreSQL. It covers pages, views, a smart list by id, search, sort, the Filters drawer (standard OR custom field), chips, select all, bulk delete as a server job, duplicates and list counts. It also checks that nothing reaches Firebase.
- `tests/integration/custom-fields.integration.mjs` (38 checks, moved to the VPS): no duplicate names, on the real `customSchema` and `/custom-schema` routes.

## 5. Left for later

- **Filter fields we don't have data for yet:**
  - GHL's Opportunity (pipeline, stage, status), Attribution / UTM, Client portal, Workflow (active / finished), Last appointment, Email status, and the Facebook / Google / Instagram / TikTok ids.
  - Age is derivable from Date of Birth but is not added.
  - Each of these needs a join or a column first. Deals live in `deals`, workflow runs in the workflow tables, and attribution in `extra`.
- **Workflows and campaigns on the VPS:**
  - The VPS scheduler trigger does not implement the "smart list" audience yet (Firebase `sweeps.scheduleAudience` did).
  - When it does, use `resolveFilters` + `queryContacts(idsOnly)` with `list_id`.
  - Bulk SMS / email recipients already come from the filtered selection: select all → `contacts/query ids`.
- **Bulk jobs:** they are still capped at 100,000 ids per selection on the page, and the server's `filters` path has no cap. Wiring the page's "Select all N" to send `filters` instead of ids would remove the cap for 160k lists.
- **Merge tags** of text box list and file fields render empty. The vendored `templateRender.cjs` only prints scalars and lists, and it is shared with Firebase, so it is not edited here.
- **Custom fields:**
  - The key is not editable. GHL allows it; ours is always made from the name so the server can guarantee no duplicates.
  - Radio / checkbox options with images are not supported.
  - File upload on the contact page stores links; there is no upload button yet (Media Storage has the upload flow).
  - Date & time imports keep the date only.
- **Sorting by a custom field** (GHL's Sort menu) needs the cursor to carry a parameterised expression. Not done.
- **Sharing is enforced in the app, not by the API.** Any team member can still read every SmartList record through the records API. GHL shares lists the same way.
