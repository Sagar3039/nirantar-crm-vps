# crm: integration proposals

Contacts + Opportunities build. Everything below is what the lead must wire; nothing here is applied yet.

## 1. Cloud Functions (already exported from `functions/src/wave/crm.js`, picked up by the wave loop)

| Callable | Args | Returns | Guard |
|---|---|---|---|
| `migrateOpportunities` | `{ accountId }` | `{ migrated, mirrorsRemoved, total }` | `requireAccountAccess` + `requirePermission(opportunities, edit)` |
| `mergeContacts` | `{ accountId, primaryId, duplicateIds: string[] (1-10), fieldChoices: { [field \| "custom_fields.<key>"]: contactId } }` | `{ primaryId, mergedCount, moved: { [collection]: n }, skipped, contact }` | `requireAccountAccess` + `requirePermission(contacts, delete)`; every contact must have `sub_account_id == accountId` |
| `crmListAssignees` | `{ accountId }` | `{ users: [{ id, name, email, role }] }` (active only) | `requireAccountAccess` (any member; unlike `listSubAccountStaff`, staff can call it for Owner/Follower pickers) |
| `crmListContactPayments` | `{ accountId, contactId }` | `{ invoices: [{ id, number, title, status, total_cents, due_date, created_at, paid_at, public_token }], transactions: [{ id, description, status, amount_cents, method, source, source_id, created_at }] }` | `requireAccountAccess` + `requireSubAccountAdmin` (billing is admin-only per spec) |

Pure logic lives in `functions/src/wave/crmModel.js` (not a wave module, so it is not deployed); tests in
`functions/test/crm-model.test.js`.

- `migrateOpportunities` copies each legacy `Opportunity` of the sub-account into `Deal` **with the same doc id**
  (name→title, stage_name→stage, pipeline_name→pipeline_id lookup, monetary_value→value, adds `agency_id`,
  `migrated_from: "Opportunity"`) and deletes the original. Opportunity docs that only mirror an existing Deal
  (same id) are just deleted. The board calls it once per visit when legacy docs exist.
- `mergeContacts` re-points `contact_id` (and `contact_name` where present) on Activity, Deal, Opportunity,
  Appointment, Task, Document, PayInvoice, PayTransaction - only docs whose `sub_account_id` or `account_id` equals
  the account; unions tags; merges fields/custom fields per `fieldChoices` (default: primary, else first non-empty);
  keeps other emails/phones in `additional_emails` / `additional_phones`; records `merged_contact_ids`; deletes the
  duplicates; writes a note Activity. Writes go through Firestore batches (400 ops).

## 2. Contracts this module relies on

- **`sendReviewRequest({ accountId, contactIds, channel: "sms" | "email" })`** (growth agent). Contacts → bulk
  "Request Reviews" calls it; until it is deployed the UI shows "Review requests are not available yet" (it
  detects the undeployed-function 404). Result fields read if present: `sent | queued | count`, `skipped`.
- **`startBulkMessage` with `channel: "whatsapp"`** (`functions/src/bulkMessaging.js`, owned by the lead):
  Contacts → bulk "Send WhatsApp" now sends `{ accountId, channel: "whatsapp", action_name, message, contactIds,
  delivery: { mode: "now" } }`. Today `createBulkAction` rejects anything but sms/email; the UI catches
  "channel must be ..." and says bulk WhatsApp is not enabled yet. To finish it: accept `whatsapp` in
  `createBulkAction` (validate like sms: `message` ≤ 1600, Twilio configured), classify on phone +
  `dnd_settings.whatsapp`, and send with `deliverSms(sub, { to: "whatsapp:" + phone, ... })` in
  `processBulkAction` (the Twilio helper already handles the `whatsapp:` prefix).
- `enrollContactsInWorkflow` (existing) is used by Contacts → bulk "Add to Workflow" (published workflows only).

## 3. Automation engine (lead / automation owner)

- `functions/src/automation/engine.js` `detectDealEvents`: skip the create event for migrated docs so moving
  old opportunities does not fire "Opportunity created" workflows:
  ```js
  if (!before) {
    if (after.migrated_from === "Opportunity") return [];
    return [{ ...base, type: TRIGGER_TYPES.OPPORTUNITY_CREATED, ... }];
  }
  ```
  (Editing a legacy card on the board writes the Deal with `migrated_from: "Opportunity"` too.)
- `functions/src/automation/runner.js` lines ~380 and ~394 still write an `Opportunity` mirror next to the Deal.
  `Deal` is now the only opportunity collection: delete those two `db.collection("Opportunity")...` lines.

## 4. Firestore rules

Existing blocks cover Deal, Pipeline (new optional field `lost_reasons: string[]`), Tag, Document, Task, SmartList
(new field `filters`), Activity. Changes:

```
    // Legacy collection: read for display, update/delete for "migrate on edit"; no new docs.
    match /Opportunity/{docId} {
      allow read: if canReadTenantDoc(resource.data);
      allow create: if false;
      allow update: if canUpdateTenantDoc(resource.data, request.resource.data, 'opportunities');
      allow delete: if canWriteTenantDoc(resource.data, 'opportunities', 'edit');
    }

    // Legacy manual payments: read-only (the Payments module owns money now).
    match /Payment/{docId} {
      allow read: if canReadTenantDoc(resource.data);
      allow create, update: if false;
      allow delete: if canFullyWriteTenantDoc(resource.data);
    }

    match /BulkAction/{docId} {
      allow read: if canReadTenantDoc(resource.data);
      // History rows for non-messaging bulk operations written by the browser (opportunity CSV import,
      // bulk add-tag). Never a job the bulk engine runs: no target list, already completed.
      allow create: if request.resource.data.get('status', '') == 'completed'
        && !('target_contacts' in request.resource.data)
        && (
          (request.resource.data.get('channel', '') == 'opportunity_import'
            && canWriteTenantDoc(request.resource.data, 'opportunities', 'create'))
          || (request.resource.data.get('channel', '') == 'tag'
            && canWriteTenantDoc(request.resource.data, 'contacts', 'edit'))
        );
      allow update: if false;
      allow delete: if canWriteTenantDoc(resource.data, 'contacts', 'delete')
        && resource.data.status in ['completed', 'failed', 'cancelled'];
    }
```

Note on `Opportunity` delete: "migrate on edit" deletes the legacy doc right after writing the Deal; with the
current rule (`'delete'`) staff without delete permission keep a stale duplicate until the server migration runs.
The proposal above keys it on `'edit'`. If you prefer to keep `'delete'`, nothing breaks (the board hides
Opportunity docs that have a Deal twin).

## 5. Storage rules (new file `storage.rules` + `firebase.json` → `"storage": { "rules": "storage.rules" }`)

Contact documents upload to `accounts/{accountId}/contacts/{contactId}/{timestamp}_{name}` (25 MB max, client
checks too). Uses cross-service `firestore.get` (the first deploy asks to grant the Storage service agent read
access to Firestore - accept it).

```
rules_version = '2';
service firebase.storage {
  match /b/{bucket}/o {
    function profile() {
      return firestore.get(/databases/(default)/documents/Users/$(request.auth.uid)).data;
    }
    function subAccount(accountId) {
      return firestore.get(/databases/(default)/documents/SubAccount/$(accountId)).data;
    }
    function canUse(accountId) {
      let p = profile();
      let s = subAccount(accountId);
      return request.auth != null
        && p.get('status', 'active') == 'active'
        && (
          p.get('role', '') in ['platform_admin', 'platformAdmin']
          || (p.get('role', '') in ['agency_owner', 'agency_admin', 'admin', 'owner']
              && s.get('agency_id', '') != '' && s.get('agency_id', '') == p.get('agency_id', ''))
          || s.get('owner_uid', '') == request.auth.uid
          || accountId in p.get('assigned_subaccounts', [])
          || accountId in p.get('subaccount_access', {})
        );
    }
    function isViewer(accountId) {
      let p = profile();
      return p.get('role', '') == 'viewer'
        || p.get('subaccount_access', {}).get(accountId, {}).get('role', '') == 'viewer';
    }

    match /accounts/{accountId}/contacts/{contactId}/{fileName} {
      allow read: if canUse(accountId);
      allow create: if canUse(accountId) && !isViewer(accountId)
        && request.resource.size < 25 * 1024 * 1024;
      allow update: if false;
      allow delete: if canUse(accountId) && !isViewer(accountId);
    }
  }
}
```

(If other agents add Storage paths, merge their `match` blocks into the same file.)

## 6. Indexes

None. New queries are equality-only (`Deal/Opportunity/Task/Document` by `contact_id` + `sub_account_id`,
`Tag` by `sub_account_id` + `name`, `PayInvoice/PayTransaction` by `account_id`), which Firestore serves by
merging single-field indexes.

## 7. Routes

None new. Agency `/pipelines` now asks for a sub-account (`?account=<id>`) and never writes tenant-less
pipelines; agency `/contacts` requires choosing a sub-account before Add / Import / new smart lists.
"Possible duplicates" is a tab inside sub-account Contacts.

## 8. Tests

- `functions/test/crm-model.test.js` runs with `npm --prefix functions test` (glob).
- `tests/crm-model.test.js` (smart-list conditions, duplicate detection, legacy deal display, lost reasons):
  `tests/run-tests.js` lists files explicitly - please add `path.join(__dirname, 'crm-model.test.js')` to its
  `files` array. It passes with `node --test tests/crm-model.test.js`.

## 9. Packages / secrets

None.
