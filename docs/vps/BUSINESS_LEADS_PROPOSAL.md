# Business leads vs. a contact's employer: design proposal

Status: **proposal for discussion**. Nothing here is built. Written 2026-12-03 for the owner to brainstorm.

## 1. The problem in plain words

The CRM uses one word ("Business" / "Company") for two different things:

| | (a) **Employer of a person-lead** | (b) **Business lead** |
|---|---|---|
| Example | Ravi is a lead; he works at Intel | "Sharma Traders" is the lead; Mr Sharma (Owner) and Priya (Purchase head) are its people |
| What it is | A fact about a person | A record we sell to |
| Needs its own list page? | No. It needs **insight** only: "500 contacts work at Intel" | Yes. It needs its own ID, status, owner, pipeline, custom fields |
| People under it | Contacts who happen to work there | "Contact person – Designation", one of them the primary |

Today both end up in the same "Companies" list. Every employer typed on a contact shows up as a business, mixed with
the businesses we imported to sell to.

## 2. How it works today (VPS repo, `origin/main` 05e5416)

**Data model**
- `companies` table: name, website, phone, email, industry, address, custom fields. It has no status, owner, source,
  tags or pipeline. See `server/migrations/001_contacts_companies.sql:22-46`.
- `contacts.company_name` is free text, shown as "Business Name". `contacts.company_id` is an optional link to that
  table (FK at `:58-59` and `:91`). Search text includes `company_name` (`:88-90`).
- `job_title` is on the contact (`:60`). There is no per-company role, no "primary contact", and only one company per
  contact.
- Deals: `opportunities.contact_company` (text copy) and `company_id` (`server/migrations/301_opportunities.sql:64-66,88`).
- Outbox already emits `company.*` events (`server/migrations/002_outbox.sql:109-110`). Custom field objects include
  "Business", stored on `companies.custom_fields` (`src/lib/customFieldNames.js:23,56`).

**Server**
- `server/src/repo/companies.js`:
  - `contact_count` is a correlated count (`:12`).
  - A rename rewrites `company_name` on every linked contact (`:73-78`).
  - A delete unlinks the contacts, which keep the name as text (`:83-90`).
  - Link / unlink: `:94-111`.
- Routes: `server/src/app.js:486-530`.
- Contacts filter by `companyId` and sort by the company text (`server/src/repo/contacts.js:21,73,124`).

**Imports (two flows that never meet)**
- **Contacts CSV**: the "Business Name" column maps to `company` as text only (`src/lib/contactImportModel.js:37`). The
  server stores `company_name` and creates no company row and no link (`server/src/jobs/handlers.js:~140-248`).
- **Companies CSV** (`ImportCompaniesModal.jsx`, `src/lib/companyImport.js` → job `companies_import`,
  `server/src/jobs/handlers.js:250-320,354`): creates company rows only, with **no contact persons**. Duplicates are
  matched by lower-cased name.

**UI**
- Contacts → "Companies" tab (`src/pages/account/AccountContacts.jsx:1424,1585`) renders
  `src/components/contacts/tabs/CompaniesView.jsx`.
- `businessList` (`:146-210`) **merges real company rows with every distinct `contact.company` string**, so every
  employer becomes a "business". It also borrows the contact's *personal* phone / email / address as the
  "business" phone / email (`:183-205`).
- For large accounts it pulls every contact compactly into the browser to do this (`:67-83`). That is heavy at FranNest
  scale (79k contacts).
- "Link contact to company" writes `company` + `business_name` text and copies company details into empty contact
  fields (`CompaniesView.jsx:257-268`, `src/pages/account/ContactDetail.jsx:1441-1476`).
- Conversations → "Business Accounts" (`src/pages/account/Conversations.jsx:256`,
  `src/components/conversations/ConversationsBusinessView.jsx:79-110`) groups contacts **by the text only**.
  `src/components/conversations/companyContacts.js` finds a business's people by exact name match.
- The contacts list column, smart-list filter and workflow field all use the text "company":
  - `AccountContacts.jsx:167` labels it "Business";
  - `src/lib/smartListFilter.js:23` and `AddSmartListPanel.jsx:25` label it "Business Name";
  - `src/components/automation/workflowModel.js:58,125` label it "Company".
- Workflows have no company trigger. Agency views have no company or employer reporting. The only "company" in agency
  pages means the agency's own company settings.

**Where (a) and (b) are conflated**

1. The label "Business" is used for the employer text.
2. `CompaniesView` and `ConversationsBusinessView` turn employer text into business rows.
3. The two imports are separate: a business import has no people, and a contact import has no business.
4. A business has no status, owner or pipeline of its own, so a business cannot be worked as a lead.
5. Contact details leak between the person and the business, in both directions.

## 3. How others do it (public docs)

- **GoHighLevel**:
  - A Company object lives under Contacts → Companies. A contact has one *primary* company, plus extra companies
    through association labels ("Employee", "Owner") ([Company object](https://help.gohighlevel.com/support/solutions/articles/48001223777),
    [association labels](https://help.gohighlevel.com/support/solutions/articles/155000003918)).
  - Companies can be auto-created from the contact's Business Name, or from the email domain
    ([import + auto-create](https://help.gohighlevel.com/support/solutions/articles/155000007236-import-contacts-and-automatically-create-associate-companies),
    [auto creation & enrichment](https://help.gohighlevel.com/support/solutions/articles/155000008769-automatic-company-creation-and-enrichment)).
  - It has company-based workflow triggers (Company Created / Changed) and "create associated contact" actions
    ([changelog](https://highlevel.canny.io/changelog/introducing-company-based-workflows)).
  - Messages go to the contacts, not to the company.
  - The top request is to make Companies a first-class B2B object with its own menu, lists and smart lists. It is
    "in progress" with 82 votes ([idea](https://ideas.gohighlevel.com/company-object/p/separate-the-company-object-from-the-contact-object-for-b2b)).
  - So GHL itself has our problem. Copying GHL as it is would not solve it.
- **HubSpot**:
  - Contacts and Companies are separate objects. A contact can have many companies, with one *primary*, and labels for
    roles. Contacts can be auto-associated by email domain ([associate records](https://knowledge.hubspot.com/records/associate-records)).
  - A separate **Lead** object is the sales-work item. It must hang off a primary contact *or company*
    ([leads API](https://developers.hubspot.com/docs/guides/api/crm/objects/leads)).
- **Salesforce**:
  - A **Lead** is a pre-qualified record that carries Company as text.
  - On conversion it becomes an **Account** (the business), a **Contact** (the person under it) and optionally an
    **Opportunity** ([convert leads](https://help.salesforce.com/HTViewHelpDoc?id=leads_convert.htm),
    [Trailhead](https://trailhead.salesforce.com/content/learn/modules/leads_opportunities_lightning_experience/create-and-convert-leads-lightning)).
  - "Company" on a lead is just text, like our (a). The Account is like our (b).

**Common pattern:**
- The business ("Account / Company") is its own record, with its own owner and lifecycle.
- People are contacts linked to it with a role, and one of them is primary.
- A person's free-text employer is *not* an account until somebody decides to make it one.

## 4. Options

```
            (a) employer insight                    (b) business lead
  contact ──employer_key/employer_id──► Employer      Business ◄──business_contacts──► contact
  (person)                               (no list)    (own list,      (designation,      (person)
                                                       pipeline)       is_primary)
```

### Option A: keep `companies` as the Business lead, and turn the employer into text with a canonical key (smallest)

- **Data**:
  - `companies` stays and becomes "Businesses" (b) only. Add `status`, `assigned_to`, `source`, `tags`,
    `primary_contact_id` and `last_activity_at`.
  - Contacts keep `company_id` and gain `contact_role` (designation at that business).
  - Employer (a) stays `contacts.company_name`, plus a generated `employer_key = crm_company_key(company_name)`. The
    function lower-cases the name and strips "pvt ltd / inc / corp / limited / ." and spaces. Add an index on it.
- **Employer insight**: `SELECT employer_key, min(company_name), count(*) … GROUP BY 1`. A new endpoint,
  `GET /accounts/:a/insights/employers`, returns the top N, and "contacts at X" is a contacts filter on `employer_key`.
- **Business lead**: its own ID (the existing one) and an owner. For status and pipeline, reuse opportunities with
  `company_id`.
- **"Contact person – Designation"**: `contact_role` on the contact, plus `primary_contact_id` on the business.
- **Import**: a "Business data" CSV creates a business and N contacts. Columns are `Contact person 1 name / phone /
  email / designation`, …, or one row per person with the business repeated.
- **UI**:
  - The Companies tab becomes "Businesses" and lists `companies` rows only.
  - The employer merge in `CompaniesView` / `ConversationsBusinessView` is removed.
  - The column on the contacts list is renamed "Company (works at)".
- **Pros**: about 1–1.5 weeks. Small migration.
- **Cons**:
  - A person can belong to only one business.
  - Aliases like "Intel" vs "Intel Corporation India" are only as good as the canonicalisation rule.
  - The name "companies" stays confusing in code.

### Option B: two separate entities, Employers and Businesses, with a link table (recommended)

**New and changed tables (migration `1001_business_leads.sql`):**

```sql
-- (a) Lightweight, auto-created, never listed as a business. Only for insights / filters.
CREATE TABLE employers (
  id text PRIMARY KEY, sub_account_id text NOT NULL,
  name text NOT NULL,                       -- best display spelling
  name_key text NOT NULL,                   -- crm_company_key(name)
  domain text,                              -- optional, from work e-mails (not gmail/yahoo/...)
  merged_into text,                         -- alias handling: "Intel Corp" -> Intel
  UNIQUE (sub_account_id, name_key)
);
ALTER TABLE contacts ADD COLUMN employer_id text;   -- set by trigger / import from company_name

-- (b) The business lead: the former `companies`, renamed, plus lead fields.
ALTER TABLE companies RENAME TO businesses;          -- keep ids; keep a `companies` view for old code during cut-over
ALTER TABLE businesses ADD COLUMN status text,        -- new | contacted | qualified | customer | lost (configurable)
  ADD COLUMN assigned_to text, ADD COLUMN source text, ADD COLUMN tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN dnd boolean NOT NULL DEFAULT false, ADD COLUMN last_activity_at timestamptz,
  ADD COLUMN import_lists text[] NOT NULL DEFAULT '{}', ADD COLUMN delete_action_id text;

-- People under a business: "Contact person – Designation".
CREATE TABLE business_contacts (
  sub_account_id text NOT NULL, business_id text NOT NULL, contact_id text NOT NULL,
  designation text,                          -- "Owner", "Purchase Head" (per business, not the person's job_title)
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, contact_id)
);
CREATE UNIQUE INDEX one_primary ON business_contacts (business_id) WHERE is_primary;
ALTER TABLE opportunities RENAME COLUMN company_id TO business_id;  -- a deal can be for a business
```

**Employer (a)**:
- Contacts keep the free text `company_name`, because that is what people type.
- A trigger resolves it to an `employer_id` through `name_key`, and creates the employer row when there is none.
- An agency or account admin can merge aliases on a small "Employers" settings page (`merged_into`).
- Insight: `count(*) … GROUP BY employer_id`, served by the server and never computed in the browser. It powers:
  - a "Top employers" card on the Contacts dashboard ("500 contacts work at Intel");
  - a filter chip on Contacts / Smart Lists: *Works at = Intel*;
  - an agency report summed across sub-accounts.

**Business lead (b)**:
- Its own ID, which is the "contact ID creation vertical": the business row is created first, then its people.
- Each business has a status, an owner (`assigned_to`), tags, custom fields (the existing "Business" custom-field
  object) and its own activity timeline (notes, tasks, calls).
- A pipeline card can be a **business deal** (`opportunities.business_id` + primary contact as `contact_id`).
- Contact persons are normal contacts, so they keep phone/e-mail, DND, conversations and workflows. They link through
  `business_contacts`, with a designation and exactly one primary.
- A contact can sit under several businesses, for example a consultant who serves two shops.

**Import UX: "Import → Business data"** (next to Contacts / Opportunities in `ImportWizard.jsx`)
- Two layouts are accepted:
  1. **One row per business**, with repeating groups: `Business Name, Phone, Website, Industry, City, …,
     Contact Person 1 Name, Contact Person 1 Designation, Contact Person 1 Phone, Contact Person 1 Email,
     Contact Person 2 …`. Person 1 becomes primary.
  2. **One row per person**, with business columns repeated. Rows are grouped by Business Name or Business ID. The first
     row, or a `Primary` column, sets the primary.
- For each row, the server job (`business_import`, a chunked job like `companies_import`):
  1. upserts the business (duplicates by name key or phone/website);
  2. upserts each person through the existing contact planner (duplicates by email/phone);
  3. writes `business_contacts`.
- The report counts businesses created/updated and contact persons created/linked.

**Navigation**
- New main menu item **"Businesses"** (or a top-level tab beside Contacts), with its own list, smart lists, bulk
  actions, import/export and Recycle Bin.
- **Contacts** list only people. Each contact shows:
  - the column "Company (works at)" for (a);
  - a "Businesses" chip list for (b), e.g. *Sharma Traders – Owner ★*.
- The business detail page has the header fields and status, a "Contact persons" table (Name – Designation, ★ primary,
  call / SMS / e-mail buttons), deals, a combined timeline and tasks.

**Messaging**
- A business has no inbox of its own. Messages always go to contact persons.
- Business-level actions are "Message primary contact" or "Message all contact persons". Bulk SMS/e-mail on a
  Businesses smart list resolves to the primary (default) or to all persons, with DND respected per person.
- Conversations → "Business Accounts" groups threads by `business_contacts`, not by text.
- The business timeline shows the persons' conversations.

**Workflows**
- New triggers: *Business created*, *Business status changed*, *Contact person added*.
- New actions: *Update business field*, *Set status*, *Assign owner*, *Send to primary contact / all contact persons*.
- Contact workflows can read `{{business.name}}`, `{{business.designation}}` and `{{contact.employer}}`.
- Smart lists for businesses use the same filter engine as contacts, on the business columns plus "has contact person
  with designation …".

**Reporting**:
- business funnel by status and owner;
- business deals in pipeline reports;
- "Top employers" insight per sub-account and agency-wide.

**Effort**: about 3–4 weeks.
- Schema + repo + routes + tests: 4–5 days.
- Import job: 3 days.
- Businesses list/detail UI: 5–6 days.
- Messaging/workflow hooks: 3–4 days.
- Employer insight and merge page: 2 days.
- Migration and cut-over: 2 days.

**Risks**:
- Renaming `companies` touches the outbox topics (`company.*`), `opportunities.company_id`, the Firestore-era front-end
  paths (`contactsWrite.js`), tasks (`company_id`) and the public API. A compatibility view and an alias for the topic
  names reduce this.
- Large accounts (79k contacts) need all counts to be server-side and indexed.

### Option C: a business is a contact with `record_type = 'business'`

- **Data**: `contacts.record_type text NOT NULL DEFAULT 'person'` and `contacts.parent_id` (the person's business),
  plus `designation` and `is_primary`. The employer is handled as in Option A (text + key).
- **Why consider it**: it is literally "business as the contact ID creation vertical". Pipelines, tags, custom fields,
  owner, workflows, smart lists, import and the recycle bin all work at once for businesses.
- **Cons**:
  - Every contact query, count, export, billing contact-count and duplicate check must exclude or include businesses
    correctly, and there are many of them.
  - A business "contact" with a phone would receive SMS and workflows meant for people.
  - Only one business per person.
  - It is far from how GHL, HubSpot and Salesforce work, so a future GHL-style import or API sync gets harder.
- **Effort**: about 2–3 weeks, with a long tail of bugs where "contacts" must now mean "people only".

## 5. Migrating existing data (Option B; A and C are similar)

1. **Measure first**, per sub-account:
   - number of `companies` rows;
   - how many contacts have `company_id`;
   - how many distinct `company_name` values there are.
2. **Employers**: build `employers` from the distinct `company_name` keys of all contacts and set `contacts.employer_id`.
   This runs as a batched job, 5k rows at a time, because of large accounts.
3. **Businesses**: every existing `companies` row becomes a business, with the same ID, `status = 'new'` and the owner
   left empty.
   - Contacts linked through `company_id` become `business_contacts`, with `designation` taken from `job_title`. The
     oldest linked contact becomes primary.
   - Rows that are really just employers can be bulk-archived from the new list. **Owner decision**: see open questions.
4. **Remove the text merge** from `CompaniesView.jsx` / `ConversationsBusinessView.jsx`. After this, employer strings no
   longer appear as businesses.
5. **Keep `contacts.company_id` for one release** as a read-only shadow, then drop it.

## 6. Recommendation

**Option B.**
- It is the only option that cleanly answers both halves of the request:
  - employers stay an *insight* ("500 contacts at Intel") and never clutter the business list;
  - businesses become real leads with their own ID, status, owner, pipeline and "Contact person – Designation" children.
- It matches the HubSpot and Salesforce model, and the direction GHL's own users are pushing for. That keeps GHL-style
  imports and integrations easy later.
- Ship it in two steps, so the owner sees value in week 1:
  1. **Step 1 (about 1 week)**:
     - remove the employer-to-business merge;
     - add the employer key and the "Top employers" insight;
     - rename the tab and columns.
  2. **Step 2 (about 2–3 weeks)**:
     - the `businesses` lead fields;
     - `business_contacts`;
     - the Business data import;
     - messaging and workflow hooks.

## 7. Open questions for the owner

1. Your old "Companies" list has some real businesses and some just "where the person works". Should we move all of them
   to the new Businesses list and let you delete the extra ones, or only keep the ones you imported as business data?
2. Can one person be a contact person in more than one business, for example a CA who handles 3 shops? Or always only one?
3. When we send SMS or e-mail to a business, should it go only to the primary contact person, or to all contact persons?
4. Does a business need its own status (New, Contacted, Interested, Customer, Lost), or is the pipeline stage enough?
5. In the business data file, is it one row per business with Contact Person 1, 2, 3 columns, or one row per person? Can
   you share one sample file?
6. Should "Intel", "Intel Corp" and "Intel India Pvt Ltd" count as the same company in the insight automatically, or do
   you want to merge them yourself?
7. Should "Businesses" be its own item in the left menu, or a tab next to Contacts like today?
8. Should the agency see the "contacts working at X" numbers across all sub-accounts together, or only inside each
   sub-account?
