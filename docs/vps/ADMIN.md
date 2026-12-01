# Admin modules on the VPS: tenancy writes, audit log, bell, reporting

Code: `server/src/admin/*` (wired by `server/src/admin/register.js`), schema `server/migrations/801_admin.sql`, tests
`server/test/admin.test.js`, importer step `admin` (`migration/importer/lib/admin.mjs`), front end behind
`VITE_TENANCY_BACKEND=postgres` (`src/lib/tenancyApi*.js`). Login stays on Firebase Auth (DECISIONS.md #9).

## Schema (801_admin.sql)

| Table | Firestore | Notes |
| --- | --- | --- |
| `audit_entries` | AuditLog | Firebase document shape in columns (+ `event_id` of the outbox event it came from). B-tree indexes per tenant (+ module / action / actor / document) x `created_at DESC`; retention deletes `expires_at < now()` hourly in batches (AUDIT_RETENTION_DAYS, default 365 = the Firestore TTL). Not partitioned: 450k rows grow ~1k/day; partitioning pays off only at tens of millions. The older one-row-per-event `audit_log` (002) is unchanged. |
| `audit_exports` | AuditExport | CSV in the files store `audit-exports/<scope>/<id>.csv`, 7 days, 15-minute signed link |
| `sub_account_invitations` | SubAccountInvitations | token unique; `restrict_email`, `max_uses` (0 = unlimited), `kind` existing_login |
| `verification_codes` | LoginCode / sa_contact tokens | sha256 hashes only; 5 wrong codes lock 15 min; send limits (30 s cooldown, 4 per 10 min) |
| `custom_values` | CustomValue | duplicate names refused (case-insensitive) |
| `report_rollups`, `report_rollup_meta` | ReportRollup (+ `_meta`) | day / slot / undated docs; `data` = the figures |
| `staff_notifications` (+ `read_at`, `data`) | Notification | table of the workflows module; the bell's API is here |

Placeholder profiles: `users.id` starting with `pending_` = someone invited who has not signed in yet.

## Endpoints

Callables (`POST /v1/callables/<name>`, same data and answer as the Firebase callable): `ensureUserProfile`,
`listUsers`, `setUserStatus` (incl. `scoped_role`), `addTeamMember`, `listSubAccountStaff`, `inviteSubAccountStaff`,
`resendStaffInvite`, `updateSubAccountStaff`, `assignSubAccountStaff`, `removeSubAccountStaff`, `assignSubAccountOwner`,
`createSubAccountInvite`, `acceptSubAccountInvite`, `listSubAccountInvites`, `revokeSubAccountInvite`,
`createSubAccount` (plan limit under a per-agency advisory lock, default pipelines, billing event),
`subAccountLifecycle` (pause / resume / delete with 24 h undo / undo_delete: workflows to draft, `tenant_locks`
re-derived via `billing/locks.js`, legal-hold check, other agency owners get a bell entry; the billing sweep purges),
`subAccountContact` (options / start / verify / complete: 6-digit code to the CURRENT main e-mail via SES or phone via
the conversations SMS service; the new main e-mail becomes owner, the old owner stays as staff), `listAgencies`,
`createAgency`, `updateAgency` (suspension -> `billing/service.setPlatformSuspension` + locks), `deleteAgency`
(refused with sub-accounts; subscription cancelled, open invoices voided), `auditLogs` (list / actors / subaccounts /
export / exports / download), `reportSummary`, `customSchema` (all actions, `src/admin/customSchema.js`),
`requestAccess` / `resolveAccessRequest`, `exportAccountData`, `accountDeletion` (workspace actions), `snapshots`
(`src/admin/extras.js`, see "Tenancy extras" below). Public: `getSubAccountInvite`,
`getPlatformStatus`.

REST: `GET /v1/me` (now links a first verified sign-in: placeholder or owner e-mail), `PATCH /v1/me/profile` (not the
firestore.rules privileged fields), `PATCH /v1/accounts/:a/settings` (SubAccount update rule: server-owned fields
refused, staff only the Business Profile / pipelines / tags fields, viewers nothing, recording settings never),
`PATCH /v1/agencies/:id/settings`, `GET|PUT /v1/platform/settings` (maintenance mode, self-registration, legal links;
legacy keys dropped), `GET /v1/accounts/:a/dashboard`, `GET /v1/agencies/:id/dashboard?accounts=a,b` (agency Dashboard:
the PostgreSQL sub-accounts the caller may open, per sub-account + summed; others listed under `skipped`),
`GET|POST /v1/accounts/:a/custom-values`,
`PATCH|DELETE .../custom-values/:id`, `POST /v1/accounts/:a/tag-list`, `DELETE .../tag-list/:name`,
`GET /v1/notifications`, `GET /v1/notifications/unread`, `POST /v1/notifications/read|read-all|delete`,
`GET|PUT /v1/accounts/:a/brand-settings`, `GET /v1/access-requests?accountId=`, `GET /v1/accounts/:a/custom-schema`,
`PATCH|DELETE /v1/accounts/:a/custom-schema/fields/:id`, `PATCH|DELETE /v1/accounts/:a/custom-schema/folders/:id`.

Every write: the same checks as the Firebase callable / rule, one transaction, an audit entry (savepoint: a failed
audit write never undoes the change), and the 30 s tenancy cache cleared in this process (other API processes within
30 s, DECISIONS.md #5).

Worker: outbox handlers `audit_entries` (contact / deal / pipeline / appointment / booking_calendar / media_file /
invoice events -> the vendored `audit/records.js` builders, ids `ob_<event>_<n>`; "edited" entries deduped per record,
actor and 10 minutes like Firebase) and `report_rollups` (deltaForWrite on contact / message / appointment events);
hourly retention; stale roll-ups rebuilt every 10 minutes.

Same code as Firebase (vendored unchanged into `server/src/admin/vendor`, only require paths differ; re-copy when the
Firebase files change): `audit/{model,records,query,exports}.js` + `catalog.json`, `reporting/{math,rollup,report}.js`,
`lib/{dealModel,accountCurrency}.js`, `agency/platform.js`.

## What still needs Firebase Admin (not on the VPS)

The VPS has no Firebase Admin credential (DECISIONS.md #8 / #9), so these differ from Firebase:

1. **Creating logins.** Firebase `inviteSubAccountStaff` / `addTeamMember` / `provisionSubAccountOwnerInternal`
   create an Auth user and mail a set-password link. The VPS creates a placeholder profile and mails "create your login
   with this address"; the person signs up through Firebase Auth in the browser (Google, or a password account whose
   e-mail is then verified) and the first verified sign-in claims the placeholder. An unverified password account never
   claims anything.
2. **Proving an existing login** (`existingLoginProblem`, `getUserByEmail`, `getUserByPhoneNumber`): the VPS only
   knows profiles. Someone outside the agency is always sent a one-use invitation restricted to their address instead
   of being added directly; an owner from another agency becomes owner on their next verified sign-in.
3. **`listUsers.contact_verification`** (from the Auth records) is `null`.
4. **`resendStaffInvite`** works for placeholders only; a person who already has a login uses "Forgot password"
   (Firebase Auth's own e-mail).
5. **Disabling / deleting logins** (account deletion, purge of an agency's users), **custom claims**, revoking tokens:
   not done; suspending in the profile still blocks every API call (status checked per request).
6. **Phone OTP sign-in** (`createCustomToken`, DECISIONS.md #9) and `requestPasswordReset` stay on Firebase.
7. Firebase invite placeholders that came with the export (profiles with no Auth user behind them) are not claimable
   on the VPS (only `pending_` ids are); re-invite those people.

## Tenancy extras (995_tenancy_extras.sql, `src/admin/extras.js`, `customSchema.js`, `snapshotStore.js`)

| Firebase | VPS | Notes |
| --- | --- | --- |
| `customSchema` (customSchema/api.js + service.js) | `custom_field_defs` (whole CustomField doc in `data`, `name` = field_name), `custom_field_folders` (new), `custom_values` | service vendored unchanged (`vendor/customSchemaService.cjs`, `customFieldNames.cjs`, `customSchemaDefaults.cjs`); CustomSchemaLock = `pg_advisory_xact_lock(hashtext('custom_schema:<acc>'))`; the page's direct deletes / folder moves through REST with the firestore.rules checks. Front end: `src/lib/customSchema.js` (`listSchemaRecords`, `updateFieldRecord`, `deleteFieldRecord`, `deleteFolderRecord`, `listValueRecords`, `deleteValueRecord`), Custom Fields / Custom Values settings pages. |
| AccessRequest (access/requestAccess.js) | `access_requests` + bell rows | same keys, labels, recipients, 24 h duplicate rule, 20 / person / day; grant + claim in one transaction (`team.staff_updated` audit). AccessRequestsPanel polls `GET /v1/access-requests` every 30 s (no listener). |
| BrandSettings | `brand_settings` | read: sub-account access; write: Marketing edit + locks / maintenance; merge like `setDoc(..., { merge: true })`; no audit entry (as on Firebase). |
| exportAccountData (accountExport.js, dataRights/exportService.js) | `account_exports`, files store `exports/<acc>/<id>/` | same job / view / actions / limits (4 per day, 30 s per run, lease, 24 h, 15-min signed link, ready e-mail, audit started / downloaded); one `<table>.ndjson` per PostgreSQL table holding the workspace's rows (credentials, OAuth state, outbox, rate limits, codes excluded; vendored `dataRights/scrub.js` on every row; vendored `zip.js`), `_workspace`, `_team`, `_files` (stored_files list), README. File names are VPS table names, not Firestore collections. Hourly cleanup in the worker. |
| accountDeletion (dataRights/api.js, deletion.js) | `accounts.scheduleDeletion / undoDeletion` (shared with `subAccountLifecycle`) | workspace_status / request_workspace / undo_workspace: workspace admins get SELF_DELETION_GRACE_DAYS (7) and may undo only a workspace-scoped deletion; agency owners 24 h; legal hold refuses; audit `subaccount.deletion_requested` / `deletion_undone`. Not on the VPS: agency_status / request_agency / undo_agency (no agency purge on the VPS yet) and delete_login (Firebase Auth admin): `unimplemented`. Agency owners get the bell entry but not the e-mail copy. |
| snapshots (snapshots.js) | `app_account_snapshots` (document store) | vendored unchanged on a Firestore-shaped store whose component collections are the typed tables (pipelines, email_templates, booking_calendars, calendar_groups, forms, sites, automations, custom_field_defs, custom_values, custom_field_folders, account_tags, sub_accounts tags). SmsTemplate, Snippet, TriggerLink, SmartList and workflow folders have no VPS table: captured as empty, deploys report them in `not_on_vps` instead of writing them. Plan gate = `agencyAccess(...).features.snapshots`. |
| System Emails (agency/systemEmails.js) | Agency `system_emails` (agency settings PATCH) | vendored with `lib/safeEmailHtml.js`, `lib/emailSafety.js`; the invite / "you now have access" / team invite e-mails use the agency's enabled `invite` template (`credential: false`: the VPS never mails one-time password links). `password_reset` stays with Firebase Auth. Front end: `src/lib/agencyApi.js` loadAgencyDoc / saveAgencyFields go to the VPS with the tenancy flag. |

## Parity gaps (known)

- Errors carry `code` + `message` only (no `details.reason` such as `identity_in_use`, `email-not-verified`).
- Agency deletion / login deletion requests (above), the agency audit triggers for SystemSettings / platform secrets
  (platform settings writes are audited explicitly instead), the `auth.signed_in` entry only when ensureUserProfile runs.
- Custom fields are read by the other pages (contact page, pipeline modal, smart lists, form builder) from their own
  modules; only the Settings pages use the VPS records above.
- Audit entries from Automation / Campaign / Form / Document / CustomField / Tag writes come from outbox rows
  (992_audit_sources.sql: `crm_outbox_audit_row` skips writes that only touch counters / run bookkeeping, so sends and
  runs add no events; `app_documents` rows carry the document before / after) through the vendored builders, same
  actions and modules as Firebase. Tag-list changes from every path (Settings > Tags, a contact's new tag, tag jobs)
  are logged by the `account_tags` trigger (the explicit entries were removed). CustomField documents name themselves
  in `field_name`, which the Firebase builder does not read ("Untitled custom field", identical on Firebase). Custom
  field folders are not audited (Firebase's Folder collection has no audit trigger). Custom values keep their explicit
  entries.
- Bell: no live push (the page polls); notification e-mails / push to devices stay with their modules.
- Dashboard: `AccountDashboard.jsx` reads its totals (contacts, deals by status / value) from
  `GET /v1/accounts/:a/dashboard` with `VITE_TENANCY_BACKEND=postgres` and the sub-account's contacts on PostgreSQL
  (branch `meta`); its pipeline / campaign lists and activity feeds still follow their own modules' flags. The agency
  `Dashboard.jsx` adds `GET /v1/agencies/:id/dashboard` (its VPS sub-accounts) to the Firestore aggregation of the rest
  (branch `fix-agency-pages`, docs/vps/FIRESTORE_LEFTOVERS.md).
- Audit CSV export is built in the request (max 100,000 rows) instead of a background trigger.

## Importer and staging

`load.mjs --only admin`: AuditLog -> `audit_entries` (older entries get module / actor_key / document_id the way
`normalizeEntry` reads them; entries without `created_at` are rejected), Notification, SubAccountInvitations,
CustomValue (when exported). Report roll-ups are recomputed from the loaded contacts / activities / appointments and
compared with the exported ReportRollup day documents per sub-account (`report.reportsParity`).

Staging (`nirantar_staging`, 2026-11-29, export 2026-11-29T02-57-15, `to-vps.sh ... --only admin --migrate`):
AuditLog 448,166 / 448,166 loaded, Notification 478, SubAccountInvitations 8, CustomValue not in the export; roll-ups
rebuilt for 10 sub-accounts (FranNest 159,848 contacts in 19 s); verify OK. Parity: 5 of the 6 sub-accounts that have
Firebase roll-ups match exactly. FranNest differs (Firebase roll-ups: 158,267 contacts / 1 outbound SMS; PostgreSQL:
159,848 / 24): running the same vendored Firebase rollup code over the exported Contact / Activity documents gives the
PostgreSQL numbers, so the stored Firebase roll-ups had drifted (1,581 imported contacts and 23 SMS never counted by the
incremental trigger); a Firebase rebuild would show the same figures as the VPS.
