# Firestore data inventory (nirantarcrm)

Generated 2026-11-29 by `migration/firestore/inventory.mjs` (read-only REST: listCollectionIds, COUNT aggregation, runQuery) and rendered by `migration/firestore/render-inventory.mjs`. Machine-readable copy: [`migration/firestore/inventory.json`](../../migration/firestore/inventory.json).

This file holds **schema and counts only** — field names, types, presence and redacted shapes. No customer values. The exported data itself lives outside every git repository (see "Export" below).

Scope column: `sub-account` = a sub-account id field (`sub_account_id` / `account_id` / camelCase variants) on ≥ 50 % of docs; `agency` = only an agency id; `partial` = some docs carry one; `global` = none (platform-wide or keyed by document id, e.g. `Users/{uid}`, `BillingAccount/sub_{id}`). Owner = the `functions/src` module (else `src` area) with the most `collection("X")` references.

## Totals

- Top-level collections: **97**, documents: **1,574,745**
- Subcollection groups found: **1** (`ChatSession/{id}/messages` 3) — probed with listCollectionIds on the first 25 docs of every collection, plus code search
- Schema source: full export (every document) where available, else first 500 documents by id per collection
- Export: **1,573,715 documents**, **2146.5 MB** NDJSON, 98/98 collections complete, 1.2 h wall time, 5,342 requests, 6 retries, 0 errors (finished 2026-11-29 04:09 UTC)

## Biggest collections

| Collection | Docs | Export MB |
|---|---:|---:|
| AuditLog | 448,163 | 1358.0 |
| Activity | 408,967 | 206.0 |
| Contact | 405,809 | 437.7 |
| ReportRollup | 300,707 | 134.2 |
| UsageEvent | 2,795 | 3.5 |
| CampaignRecipient | 2,307 | 1.9 |
| RateLimits | 1,433 | 0.5 |
| BulkActionChunk | 1,217 | 0.5 |
| BulkActionBatch | 921 | 0.5 |
| Notification | 478 | 0.3 |

## Collections

| Collection | Docs | Scope | Scope fields (% of docs) | Owner module | Top code refs | Subcollections | Lifecycle list | Fields | Export MB | Export time |
|---|---:|---|---|---|---|---|---|---:|---:|---:|
| AccessRequest | 1 | sub-account | sub_account_id 100%, agency_id 100% | `functions/access` | functions/access (2); src/components/access (1) | — | TENANT_COLLECTIONS | 20 | 0.001 | 0 s |
| Activity | 408,967 | sub-account | sub_account_id 100%, agency_id 0.4%, user_id 0.2% | `functions/automation` | functions/automation (11); functions/conversations (10); functions/growth (7) | — | TENANT_COLLECTIONS | 114 | 206.0 | 22.0 min |
| Agency | 6 | global | — | `functions/auth` | functions/auth (9); functions/agencies (5); functions/agency (5) | — | — | 18 | 0.004 | 0 s |
| ApiKey | 1 | agency | agency_id 100% | `functions/billing` | — | — | AGENCY_COLLECTIONS | 8 | 0.000 | 2 s |
| Appointment | 34 | sub-account | sub_account_id 100%, agency_id 8.8% | `functions/calendarBooking` | functions/calendarBooking (12); functions/calendarSync (10); functions/automation (3) | — | TENANT_COLLECTIONS | 56 | 0.041 | 0 s |
| AuditLog | 448,163 | sub-account | sub_account_id 100%, agency_id 100% | `functions/agency` | functions/lib (4); functions/agency (2); functions/audit (2) | — | — | 22 | 1358.0 | 24.5 min |
| Automation | 14 | sub-account | sub_account_id 100%, agency_id 21.4% | `functions/automation` | functions/automation (12); src/pages/account (3); functions/bulkJobs (2) | — | TENANT_COLLECTIONS | 33 | 0.016 | 0 s |
| AutomationRun | 132 | sub-account | sub_account_id 100% | `functions/automation` | functions/automation (13); src/components/automation (4) | — | TENANT_COLLECTIONS | 37 | 0.2 | 1 s |
| AutomationVersion | 4 | sub-account | sub_account_id 100% | `src/components/automation` | src/components/automation (2) | — | TENANT_COLLECTIONS | 11 | 0.004 | 0 s |
| BillingAccount | 12 | agency | agency_id 100% | `functions/auth` | functions/migrations (3); functions/auth (2); functions/access (1) | — | — | 43 | 0.016 | 0 s |
| BillingAdjustment | 2 | agency | agency_id 100% | `functions/billing` | — | — | — | 14 | 0.001 | 2 s |
| BillingConfig | 2 | global | — | `functions/billing` | functions/billing (2) | — | — | 9 | 0.001 | 1 s |
| BillingEvent | 88 | agency | agency_id 100% | `functions/billing` | — | — | — | 5 | 0.034 | 0 s |
| BillingInvoice | 24 | agency | agency_id 100% | `functions/billing` | — | — | — | 41 | 0.025 | 0 s |
| BillingLock | 5 | global | — | `functions/billing` | — | — | — | 4 | 0.001 | 0 s |
| BillingNotice | 13 | agency | agency_id 100% | `functions/billing` | — | — | — | 12 | 0.008 | 0 s |
| BillingPaymentMethod | 6 | global | — | `functions/billing` | — | — | — | 11 | 0.003 | 0 s |
| BillingUsage | 26 | agency | agency_id 100% | `functions/billing` | — | — | — | 8 | 0.018 | 0 s |
| BookingCalendar | 6 | sub-account | sub_account_id 100%, agency_id 50% | `functions/calendarBooking` | functions/calendarBooking (4); src/components/settings (3); functions/calendar (1) | — | TENANT_COLLECTIONS | 40 | 0.006 | 0 s |
| BookingSlotLock | 3 | sub-account | sub_account_id 100% | `functions/calendarBooking` | functions/calendarBooking (1) | — | — | 4 | 0.001 | 1 s |
| BrandSettings | 1 | sub-account | sub_account_id 100% | `src/components/marketing` | — | — | TENANT_COLLECTIONS, AGENCY_COLLECTIONS, DOC_PER_SUB_ACCOUNT | 6 | 0.001 | 1 s |
| BulkAction | 67 | sub-account | sub_account_id 100%, agency_id 49.3% | `functions/bulkJobs` | functions/bulkJobs (13); functions/bulkMessaging (10); functions/contacts (7) | — | TENANT_COLLECTIONS | 54 | 0.1 | 0 s |
| BulkActionBatch | 921 | sub-account | sub_account_id 100% | `functions/bulkMessaging` | functions/bulkMessaging (1); functions/smsWebhooks (1); functions/tracking (1) | — | TENANT_COLLECTIONS | 16 | 0.5 | 2 s |
| BulkActionChunk | 1,217 | sub-account | sub_account_id 100% | `functions/contacts` | functions/contacts (5); functions/bulkJobs (2); functions/lib (2) | — | TENANT_COLLECTIONS | 13 | 0.5 | 2 s |
| CalendarConnections | 2 | sub-account | sub_account_id 100%, uid 100% | `functions/calendarBooking` | functions/calendarBooking (1) | — | TENANT_COLLECTIONS | 24 | 0.003 | 1 s |
| CalendarSchedule | 1 | sub-account | sub_account_id 100% | `functions/auth` | functions/auth (2); functions/calendarBooking (2); functions/calendar (1) | — | TENANT_COLLECTIONS | 9 | 0.001 | 0 s |
| CalendarSecrets | 1 | global | — | `functions/calendarBooking` | functions/calendarBooking (1) | — | — | 2 | 0.000 | 2 s |
| CallRecording | 6 | sub-account | sub_account_id 100% | `src/components/conversations` | src/components/conversations (1) | — | TENANT_COLLECTIONS | 19 | 0.005 | 0 s |
| CallRecordingMarker | 1 | global | — | `functions/lib` | — | — | — | 3 | 0.000 | 1 s |
| Campaign | 6 | sub-account | sub_account_id 100% | `functions/marketing` | functions/marketing (11); src/components/marketing (4); functions/automation (2) | — | TENANT_COLLECTIONS | 34 | 0.005 | 0 s |
| CampaignRecipient | 2,307 | sub-account | sub_account_id 100% | `functions/bulkMessaging` | functions/bulkMessaging (5); functions/automation (4); functions/growth (3) | — | TENANT_COLLECTIONS | 36 | 1.9 | 7 s |
| ChatSession | 2 | sub-account | sub_account_id 100%, agency_id 100% | `functions/conversations` | functions/conversations (5) | messages | TENANT_COLLECTIONS | 28 | 0.003 | 2 s |
| ChatWidget | 2 | sub-account | sub_account_id 100%, agency_id 100% | `functions/conversations` | functions/conversations (2); src/components/settings (2) | — | TENANT_COLLECTIONS | 19 | 0.002 | 1 s |
| Company | 2 | sub-account | sub_account_id 100% | `functions/contacts` | functions/contacts (4); src/components/contacts (2); src/components/conversations (2) | — | TENANT_COLLECTIONS | 15 | 0.001 | 1 s |
| Contact | 405,809 | sub-account | sub_account_id 100% | `functions/automation` | functions/automation (28); functions/conversations (23); functions/contacts (12) | — | TENANT_COLLECTIONS | 61 | 437.7 | 34.1 min |
| ConversationState | 267 | sub-account | sub_account_id 100% | `src/lib` | — | — | TENANT_COLLECTIONS | 6 | 0.1 | 0 s |
| Course | 2 | sub-account | sub_account_id 100%, agency_id 100% | `functions/growth` | — | — | TENANT_COLLECTIONS | 8 | 0.001 | 2 s |
| CourseModule | 2 | sub-account | sub_account_id 100%, agency_id 100% | `functions/growth` | functions/growth (1) | — | TENANT_COLLECTIONS | 6 | 0.001 | 1 s |
| CustomField | 329 | sub-account | sub_account_id 86.9% | `functions/automation` | functions/automation (2); functions/leadAds (2); src/components/pipeline (2) | — | TENANT_COLLECTIONS | 13 | 0.1 | 1 s |
| CustomSchemaLock | 1 | sub-account | sub_account_id 100% | `functions/customSchema` | — | — | TENANT_COLLECTIONS | 3 | 0.000 | 0 s |
| Deal | 5 | sub-account | sub_account_id 100%, agency_id 80% | `functions/automation` | functions/automation (9); functions/opportunities (9); src/lib (8) | — | TENANT_COLLECTIONS | 40 | 0.005 | 0 s |
| Document | 1 | sub-account | sub_account_id 100%, agency_id 100% | `functions/documents` | functions/documents (7); src/components/documents (2) | — | TENANT_COLLECTIONS | 38 | 0.006 | 2 s |
| DocumentEvent | 5 | sub-account | sub_account_id 100% | `functions/documents` | functions/documents (3); src/components/documents (2) | — | TENANT_COLLECTIONS | 10 | 0.002 | 0 s |
| DocumentTemplate | 9 | sub-account | sub_account_id 100%, agency_id 100% | `functions/documents` | src/components/documents (2); src/components/automation (1) | — | TENANT_COLLECTIONS | 10 | 0.034 | 0 s |
| EmailDailyStats | 1 | sub-account | sub_account_id 100% | `functions/growth` | — | — | TENANT_COLLECTIONS | 5 | 0.000 | 1 s |
| EmailSettings | 2 | sub-account | sub_account_id 100%, agency_id 50% | `functions/conversations` | functions/conversations (1) | — | TENANT_COLLECTIONS | 11 | 0.002 | 1 s |
| EmailTemplate | 4 | sub-account | sub_account_id 100%, agency_id 75% | `functions/marketing` | src/components/marketing (4); functions/marketing (1) | — | TENANT_COLLECTIONS | 10 | 0.002 | 0 s |
| Folder | 35 | sub-account | sub_account_id 85.7% | `functions/media` | src/pages/account (2) | — | TENANT_COLLECTIONS | 3 | 0.009 | 0 s |
| Form | 2 | sub-account | sub_account_id 100% | `functions/sites` | functions/sites (3); src/pages/account (3); src/components/sites (1) | — | TENANT_COLLECTIONS | 10 | 0.003 | 2 s |
| FormSubmission | 3 | sub-account | sub_account_id 100%, agency_id 100% | `functions/sites` | functions/sites (2); src/components/sites (1) | — | TENANT_COLLECTIONS | 18 | 0.004 | 2 s |
| Lesson | 3 | sub-account | sub_account_id 100%, agency_id 100% | `functions/growth` | functions/growth (1); src/components/marketing (1) | — | TENANT_COLLECTIONS | 13 | 0.002 | 1 s |
| LessonProgress | 1 | sub-account | sub_account_id 100%, agency_id 100% | `functions/growth` | functions/growth (5) | — | TENANT_COLLECTIONS | 6 | 0.000 | 1 s |
| MediaConnection | 3 | sub-account | sub_account_id 100%, agency_id 100%, uid 100% | `functions/media` | — | — | TENANT_COLLECTIONS | 13 | 0.008 | 1 s |
| MediaFile | 6 | sub-account | sub_account_id 100%, agency_id 100% | `functions/bulkMessaging` | src/components/marketing (3); functions/bulkMessaging (2); functions/agency (1) | — | TENANT_COLLECTIONS | 18 | 0.005 | 0 s |
| Member | 1 | sub-account | sub_account_id 100%, agency_id 100%, uid 100% | `functions/growth` | functions/growth (11); src/components/marketing (2); functions/auth (1) | — | TENANT_COLLECTIONS | 9 | 0.000 | 2 s |
| MemberAccess | 1 | sub-account | sub_account_id 100%, agency_id 100% | `functions/growth` | functions/growth (9); src/components/marketing (1) | — | TENANT_COLLECTIONS | 12 | 0.001 | 1 s |
| Notification | 478 | sub-account | sub_account_id 100%, agency_id 100%, user_id 100% | `functions/access` | functions/access (1); functions/automation (1); functions/lib (1) | — | TENANT_COLLECTIONS | 16 | 0.3 | 1 s |
| NotificationEmail | 4 | sub-account | sub_account_id 50%, agency_id 50%, user_id 75% | `functions/billing:lifecycle` | — | — | TENANT_COLLECTIONS | 17 | 0.002 | 0 s |
| OAuthConnections | 2 | partial | uid 100% | `functions/mailbox` | — | — | TENANT_COLLECTIONS | 13 | 0.005 | 1 s |
| OAuthStates | 16 | sub-account | sub_account_id 81.3%, agency_id 25%, uid 100% | `functions/calendarSync` | — | — | — | 10 | 0.010 | 0 s |
| Offer | 1 | sub-account | sub_account_id 100%, agency_id 100% | `functions/growth` | functions/growth (7) | — | TENANT_COLLECTIONS | 9 | 0.000 | 1 s |
| PayInvoice | 1 | sub-account | account_id 100% | `functions/automation` | functions/automation (3); functions/billing (1); functions/documents (1) | — | TENANT_COLLECTIONS | 35 | 0.001 | 2 s |
| PayLink | 2 | sub-account | account_id 100% | `functions/growth` | — | — | TENANT_COLLECTIONS | 18 | 0.001 | 1 s |
| Payment | 1 | sub-account | sub_account_id 100% | `functions/billing` | src/pages/account (1) | — | TENANT_COLLECTIONS | 9 | 0.000 | 1 s |
| PaySettings | 1 | sub-account | account_id 100% | `functions/billing` | functions/billing (3) | — | TENANT_COLLECTIONS, DOC_PER_SUB_ACCOUNT | 8 | 0.001 | 1 s |
| PayTransaction | 2 | sub-account | account_id 100% | `functions/billing` | functions/billing (1); functions/growth (1); functions/reporting (1) | — | TENANT_COLLECTIONS | 17 | 0.001 | 2 s |
| Pipeline | 28 | sub-account | sub_account_id 100%, agency_id 85.7% | `functions/opportunities` | functions/opportunities (6); src/components/pipeline (6); src/components/settings (3) | — | TENANT_COLLECTIONS | 12 | 0.027 | 0 s |
| PlatformSecret | 1 | global | — | `functions/agency` | — | — | — | 4 | 0.001 | 2 s |
| QuickNote | 1 | global | — | `src/components/QuickNotesWidget` | — | — | TENANT_COLLECTIONS | 4 | 0.000 | 1 s |
| RateLimits | 1,433 | sub-account | sub_account_id 99.8%, user_id 0.2% | `functions/otp` | functions/lib (4); functions/otp (2); functions/access (1) | — | — | 12 | 0.5 | 3 s |
| ReportRollup | 300,707 | sub-account | sub_account_id 100% | `functions/reporting` | — | — | TENANT_COLLECTIONS | 17 | 134.2 | 24.5 min |
| SaasPlan | 1 | agency | agency_id 100% | `functions/billing` | — | — | AGENCY_COLLECTIONS | 12 | 0.001 | 1 s |
| SendgridEvent | 3 | sub-account | sub_account_id 100% | `functions/growth` | functions/growth (1) | — | TENANT_COLLECTIONS | 6 | 0.001 | 2 s |
| SmartList | 8 | sub-account | sub_account_id 100% | `functions/contacts` | functions/contacts (2); src/pages/account (1) | — | TENANT_COLLECTIONS | 9 | 0.064 | 1 s |
| SmsInboundHealth | 2 | global | — | `functions/agency` | functions/agency (1) | — | — | 3 | 0.002 | 1 s |
| SmsInboundSeen | 422 | sub-account | sub_account_id 100% | `functions/smsWebhooks` | — | — | — | 3 | 0.1 | 1 s |
| SmsTemplate | 7 | sub-account | sub_account_id 100%, agency_id 85.7% | `functions/automation` | src/components/conversations (1) | — | TENANT_COLLECTIONS | 10 | 0.004 | 0 s |
| Snippet | 43 | sub-account | sub_account_id 100% | `functions/media` | src/components/conversations (6); src/pages/account (2); functions/migrations (1) | — | TENANT_COLLECTIONS | 10 | 0.026 | 0 s |
| SocialAccount | 1 | sub-account | sub_account_id 100%, agency_id 100% | `functions/social` | — | — | TENANT_COLLECTIONS | 18 | 0.001 | 2 s |
| SocialCredential | 1 | sub-account | sub_account_id 100%, agency_id 100% | `functions/social` | — | — | TENANT_COLLECTIONS | 14 | 0.002 | 1 s |
| SocialInvite | 1 | sub-account | sub_account_id 100%, agency_id 100% | `functions/social` | — | — | TENANT_COLLECTIONS | 13 | 0.001 | 1 s |
| SocialPost | 1 | sub-account | sub_account_id 100%, agency_id 100% | `functions/social` | — | — | TENANT_COLLECTIONS | 31 | 0.002 | 2 s |
| SubAccount | 10 | agency | agency_id 100% | `functions/auth` | functions/lib (11); functions/auth (10); functions/billing (9) | — | — | 38 | 0.013 | 0 s |
| SubAccountCreateLock | 1 | agency | agency_id 100% | `functions/billing` | — | — | — | 2 | 0.000 | 1 s |
| SubAccountInvitations | 8 | sub-account | sub_account_id 100%, agency_id 100% | `functions/auth` | functions/auth (7) | — | TENANT_COLLECTIONS | 18 | 0.018 | 0 s |
| SupportMessage | 6 | sub-account | sub_account_id 100% | `functions/support` | — | — | TENANT_COLLECTIONS | 11 | 0.003 | 0 s |
| SupportRequest | 2 | sub-account | sub_account_id 100%, agency_id 100% | `functions/support` | — | — | TENANT_COLLECTIONS | 25 | 0.003 | 1 s |
| SystemSettings | 2 | global | — | `functions/agency` | functions/agency (1) | — | — | 8 | 0.001 | 2 s |
| Tag | 12 | sub-account | sub_account_id 100%, agency_id 100% | `functions/wave` | src/components/contacts (1); src/components/pipeline (1); src/hooks (1) | — | TENANT_COLLECTIONS | 6 | 0.004 | 0 s |
| TenantLock | 4 | global | — | `functions/customSchema` | functions/customSchema (2); functions/recordings (2); functions/billing (1) | — | — | 2 | 0.001 | 0 s |
| TriggerLink | 1 | sub-account | sub_account_id 100% | `functions/tracking` | functions/tracking (1); src/components/conversations (1); src/components/marketing (1) | — | TENANT_COLLECTIONS | 8 | 0.000 | 1 s |
| TriggerLinkClick | 2 | sub-account | sub_account_id 100% | `functions/tracking` | functions/tracking (2) | — | TENANT_COLLECTIONS | 8 | 0.001 | 1 s |
| TwilioCredentials | 7 | sub-account | sub_account_id 100%, agency_id 100% | `functions/sms` | functions/sms (1) | — | TENANT_COLLECTIONS | 17 | 0.012 | 0 s |
| UsageEvent | 2,795 | sub-account | sub_account_id 100%, agency_id 100% | `functions/billing` | — | — | — | 37 | 3.5 | 7 s |
| Users | 12 | agency | agency_id 100% | `functions/auth` | functions/auth (46); functions/lib (12); functions/otp (11) | — | — | 30 | 0.030 | 0 s |
| VersionSnapshot | 43 | sub-account | sub_account_id 100% | `functions/bulkJobs` | functions/bulkJobs (1) | — | TENANT_COLLECTIONS | 7 | 2.1 | 2 s |
| WalletTransaction | 135 | sub-account | sub_account_id 91.1%, agency_id 100% | `functions/billing` | — | — | — | 17 | 0.079 | 0 s |

## Subcollections

| Subcollection | Parent path(s) | Docs (collection group) | Scope | Owner module | Export MB |
|---|---|---:|---|---|---:|
| messages | `ChatSession/{id}` | 3 | sub-account (sub_account_id 100%) | `functions/conversations` | 0.001 |

## Notes

- Dates: most app timestamps are stored as ISO **strings** (`created_at`, `updated_at`), not Firestore timestamps; the type column shows which. Plan Postgres columns accordingly (`timestamptz` with a parse step).
- Map fields keyed by data (ids, emails, dates) are collapsed to `<key>`/`<id>`/`<email>` in the schema so no values leak.

## Export

- Tool: `node migration/firestore/export.mjs` (read-only, resumable per collection via `<name>.checkpoint.json`, ≤ 400 docs/s, retries 429/5xx with backoff).
- Exported vs COUNT snapshot (the app stayed live during the export, so collections kept changing): AuditLog 448,166 exported vs 448,163 counted; ReportRollup 299,671 exported vs 300,707 counted. It is a rolling copy, not a consistent snapshot; the final cutover needs a write freeze or a delta pass on `updateTime`.
- Location: `C:\nirantar-migration-data\firestore\2026-11-29T02-57-15` — **outside any git repo**; contains real customer data (PII). Do not commit, upload or share. `.gitignore` also blocks `*.ndjson`, checkpoints and `nirantar-migration-data/`.
- Format: one NDJSON file per top-level collection (`<Collection>.ndjson`) and per subcollection group (`_group.<sub>.ndjson`); one line per document `{"path","id","createTime","updateTime","data"}`; timestamps → ISO strings, references → `Coll/id` paths, geopoints → `{latitude,longitude}`, bytes → base64. `summary.json` has counts/bytes/time per file; `<key>.schema.json` the full field schema.

## Field schema per collection

Top-level fields and one nested level (full nested paths in `inventory.json`). `%` = share of documents that have the field.

<details><summary><b>AccessRequest</b> — 1 docs, 21 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `count` | integer | 100 |
| `created_at` | string | 100 |
| `granted` | boolean | 100 |
| `key` | string | 100 |
| `kind` | string | 100 |
| `label` | string | 100 |
| `note` | string | 100 |
| `path` | string | 100 |
| `recipients` | array | 100 |
| `recipients[]` | string | 100 |
| `requester_email` | string | 100 |
| `requester_name` | string | 100 |
| `requester_uid` | string | 100 |
| `resolved_at` | string | 100 |
| `resolved_by` | string | 100 |
| `resolved_by_name` | string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `sub_account_name` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>Activity</b> — 408,967 docs, 128 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `action` | string | 0 |
| `agency_id` | string | 0 |
| `appointment_id` | string | 0 |
| `assignee_id` | string | 0 |
| `assignee_name` | string | 0 |
| `associated_objects` | array | 0 |
| `associated_objects[]` | map | 0 |
| `associated_objects[].id` | string | 0 |
| `associated_objects[].name` | string | 0 |
| `associated_objects[].subtitle` | string | 0 |
| `associated_objects[].type` | string | 0 |
| `automated` | boolean | 0.6 |
| `automation_id` | string | 0 |
| `automation_name` | string | 0 |
| `automation_run_id` | string | 0 |
| `bulk_action_id` | string | 0.6 |
| `bulk_recipient_id` | string | 0.6 |
| `campaign_id` | string | 0 |
| `campaign_recipient_id` | string | 0 |
| `channel_thread_id` | string | 0 |
| `company_id` | null | 0 |
| `completed` | boolean | 0 |
| `completed_at` | null | 0 |
| `completedAt` | string | 0 |
| `contact_email` | string | 0 |
| `contact_id` | string, null | 100 |
| `contact_name` | string | 100 |
| `created_at` | string | 99.2 |
| `created_by` | string | 0 |
| `created_date` | string | 100 |
| `deal_id` | string | 0 |
| `delivered_at` | string | 0.3 |
| `description` | string | 100 |
| `direction` | string | 0.7 |
| `disposition` | string | 0 |
| `dnd_event` | string | 0 |
| `due_date` | string | 0 |
| `due_datetime` | string | 0 |
| `due_time` | string | 0 |
| `duration_seconds` | integer | 0 |
| `email` | string | 0 |
| `email_account` | string | 0 |
| `email_provider` | string | 0 |
| `error_code` | string | 0 |
| `errors` | integer | 0 |
| `event` | string | 0 |
| `failed_at` | string | 0 |
| `fileName` | string | 0 |
| `form_id` | string | 0 |
| `from_email` | string | 0 |
| `from_number` | string | 0.4 |
| `from_stage_id` | string | 0 |
| `has_description` | boolean | 0 |
| `has_recording` | boolean | 0 |
| `importedBy` | string | 0 |
| `importedByEmail` | string | 0 |
| `is_on_hold` | boolean | 0 |
| `is_pinned` | boolean | 0 |
| `is_recurring` | boolean | 0 |
| `last_opened_at` | string | 0 |
| `manual_unread_at` | null, integer | 0 |
| `notes` | string | 0 |
| `objects` | string | 0 |
| `open_count` | integer | 0 |
| `opened_at` | string | 0 |
| `opportunity_id` | null | 0 |
| `opt_keyword` | string | 0 |
| `owner_email` | string | 0.8 |
| `owner_name` | string | 0.6 |
| `owner_uid` | string | 0 |
| `page_url` | string | 0 |
| `pipeline_id` | string | 0 |
| `provider_message_id` | string | 0 |
| `provider_sid` | string | 0.7 |
| `read` | boolean | 0.1 |
| `read_at` | string | 0.1 |
| `recipient_id` | string | 0 |
| `recording_duration_seconds` | integer | 0 |
| `recording_notice` | boolean | 0 |
| `recording_sid` | string | 0 |
| `recording_url` | string | 0 |
| `records` | integer | 0 |
| `recovered` | boolean | 0.1 |
| `recovered_at` | string | 0.1 |
| `recurring_config` | map | 0 |
| `recurring_config.ends` | string | 0 |
| `recurring_config.ends_count` | integer | 0 |
| `recurring_config.ends_date` | string | 0 |
| `recurring_config.repeat_days` | array | 0 |
| `recurring_config.repeat_days[]` | string | 0 |
| `recurring_config.repeat_interval` | integer | 0 |
| `recurring_config.repeat_unit` | string | 0 |
| `role` | string | 0 |
| `sender_email` | string | 0.6 |
| `sender_id` | string | 0.6 |
| `sender_name` | string | 0.6 |
| `sender_photo` | string | 0 |
| `sent_at` | string | 0.1 |
| `sent_by_uid` | string | 0 |
| `shared_with` | array | 0 |
| `shared_with[]` | string | 0 |
| `skipped` | integer | 0 |
| `smartListCreated` | boolean | 0 |
| `smartListName` | string, null | 0 |
| `source` | string | 0 |
| `startedAt` | string | 0 |
| `status` | string | 0.8 |
| `sub_account_id` | string, null | 100 |
| `submission_id` | string | 0 |
| `system` | boolean | 99.2 |
| `tagsAdded` | array | 0 |
| `tagsAdded[]` | string | 0 |
| `template_id` | string, null | 0 |
| `title` | string | 100 |
| `to_number` | string | 0.1 |
| `to_stage_id` | string | 0 |
| `type` | string | 100 |
| `updated` | integer | 0 |
| `updated_at` | string | 0 |
| `updated_date` | string | 0.4 |
| … 8 more | | |

</details>

<details><summary><b>Agency</b> — 6 docs, 51 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `announcements` | array | 33.3 |
| `announcements[]` | map | 33.3 |
| `announcements[].active` | boolean | 33.3 |
| `announcements[].audience` | array, string | 33.3 |
| `announcements[].audience[]` | string | 33.3 |
| `announcements[].body` | string | 33.3 |
| `announcements[].created_at` | string | 33.3 |
| `announcements[].created_by` | string | 33.3 |
| `announcements[].id` | string | 33.3 |
| `announcements[].title` | string | 33.3 |
| `announcements[].tone` | string | 33.3 |
| `announcements[].updated_at` | string | 33.3 |
| `billing_locked` | boolean | 50 |
| `billing_locked_at` | string, null | 50 |
| `company_settings` | map | 16.7 |
| `company_settings.white_label` | map | 16.7 |
| `created_at` | string | 100 |
| `currency` | string | 50 |
| `custom_menu_links` | array | 16.7 |
| `labs` | map | 16.7 |
| `labs.agency_custom_links` | boolean | 16.7 |
| `labs.agency_header_dialer` | boolean | 16.7 |
| `labs.agency_quick_notes` | boolean | 16.7 |
| `name` | string | 100 |
| `owner_email` | string | 100 |
| `owner_phone` | string | 83.3 |
| `owner_uid` | string | 50 |
| `phone` | string | 50 |
| `referral_code` | string | 50 |
| `status` | string | 100 |
| `system_emails` | map | 16.7 |
| `system_emails.invite` | map | 16.7 |
| `timezone` | string | 50 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>ApiKey</b> — 1 docs, 9 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `created_at` | string | 100 |
| `key_hash` | string | 100 |
| `last4` | string | 100 |
| `name` | string | 100 |
| `permissions` | array | 100 |
| `permissions[]` | string | 100 |
| `prefix` | string | 100 |
| `revoked_at` | string | 100 |

</details>

<details><summary><b>Appointment</b> — 34 docs, 73 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 8.8 |
| `all_day` | boolean | 64.7 |
| `answers` | map | 8.8 |
| `assigned_to` | string | 100 |
| `automation_skip` | boolean | 67.6 |
| `booking_calendar_id` | string | 11.8 |
| `busy` | boolean | 73.5 |
| `calendar_slug` | string | 11.8 |
| `calendar_title` | string | 11.8 |
| `conference_provider` | string | 8.8 |
| `consent` | null | 8.8 |
| `contact_email` | string | 76.5 |
| `contact_id` | null, string | 100 |
| `contact_name` | string | 100 |
| `contact_phone` | string | 8.8 |
| `created_at` | string | 100 |
| `created_by` | null, string | 8.8 |
| `description` | string | 100 |
| `duration_minutes` | integer | 8.8 |
| `end_time` | string | 100 |
| `external_calendar_id` | string | 79.4 |
| `external_connection_id` | string | 79.4 |
| `external_id` | string | 79.4 |
| `external_provider` | string | 79.4 |
| `external_updated` | string | 79.4 |
| `external_url` | string, null | 79.4 |
| `guests` | array | 8.8 |
| `last_synced_at` | string | 79.4 |
| `location` | string | 100 |
| `manage_base_url` | string | 8.8 |
| `manage_nonce` | string | 8.8 |
| `manage_token_hash` | string | 8.8 |
| `meeting_url` | string | 67.6 |
| `member_uids` | array | 8.8 |
| `member_uids[]` | string | 8.8 |
| `notifications` | map | 8.8 |
| `notifications.confirmation` | map | 8.8 |
| `owner_uid` | string | 91.2 |
| `reminder_log` | map | 2.9 |
| `reminder_log.1440` | map | 2.9 |
| `reminder_log.60` | map | 2.9 |
| `reminders_sent` | map | 8.8 |
| `reminders_sent.1440` | string | 2.9 |
| `reminders_sent.60` | string | 2.9 |
| `sms_consent` | null | 8.8 |
| `source` | string | 76.5 |
| `start_time` | string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `sync_display` | null | 67.6 |
| `sync_error` | null | 11.8 |
| `sync_hash` | string | 79.4 |
| `sync_to_google` | boolean | 23.5 |
| `timezone` | string | 8.8 |
| `title` | string | 100 |
| `type` | string | 100 |
| `updated_at` | string | 100 |
| `updated_by` | string | 2.9 |
| `updated_by_at` | string | 2.9 |
| `updated_by_name` | null | 2.9 |
| `updated_by_ref` | null | 2.9 |
| `updated_by_source` | string | 2.9 |

</details>

<details><summary><b>AuditLog</b> — 448,163 docs, 145 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `action` | string | 100 |
| `action_label` | string | 100 |
| `actor` | map | 100 |
| `actor_email` | string, null | 100 |
| `actor_key` | string | 100 |
| `actor_type` | string | 100 |
| `actor_uid` | string, null | 100 |
| `actor.email` | string, null | 100 |
| `actor.id` | string | 100 |
| `actor.impersonated` | boolean | 100 |
| `actor.label` | string | 100 |
| `actor.name` | string | 100 |
| `actor.ref` | string | 0 |
| `actor.role` | string, null | 100 |
| `actor.source` | string | 100 |
| `actor.type` | string | 100 |
| `agency_id` | string | 100 |
| `category` | string | 100 |
| `changes` | array | 100 |
| `changes[]` | map | 99.9 |
| `changes[].after` | string, array, boolean, integer, map | 99.9 |
| `changes[].after[]` | string, map | 98.6 |
| `changes[].before` | null, array, string, integer, boolean | 99.9 |
| `changes[].before[]` | string, map | 3.9 |
| `changes[].field` | string | 99.9 |
| `changes[].label` | string | 99.9 |
| `created_at` | string | 100 |
| `document_id` | string, null | 100 |
| `document_name` | string, null | 100 |
| `expires_at` | timestamp | 100 |
| `links` | null, map | 100 |
| `links.activity_id` | string | 0 |
| `links.bulk_action_id` | string | 0 |
| `links.contact_id` | string | 0 |
| `links.workflow_id` | string | 0 |
| `metadata` | map, null | 100 |
| `metadata.<key>` | string, array, integer, map, null, boolean | 90.5 |
| `metadata.<key>[]` | string | 3.9 |
| `module` | string | 100 |
| `request` | null, map | 100 |
| `request.ip` | string | 0 |
| `request.user_agent` | string | 0 |
| `sub_account_id` | string, null | 100 |
| `summary` | string | 100 |
| `target_id` | string, null | 100 |
| `target_type` | string, null | 100 |

</details>

<details><summary><b>Automation</b> — 14 docs, 111 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `actions` | array | 57.1 |
| `agency_id` | string | 21.4 |
| `completed_count` | integer | 21.4 |
| `condition_match` | string | 57.1 |
| `conditions` | array | 57.1 |
| `created_at` | string | 100 |
| `created_date` | string | 21.4 |
| `created_via` | string | 21.4 |
| `deleted_at` | string | 35.7 |
| `description` | string | 85.7 |
| `draft` | map | 7.1 |
| `draft.notes` | array | 7.1 |
| `draft.settings` | map | 7.1 |
| `draft.steps` | array | 7.1 |
| `draft.steps[]` | map | 7.1 |
| `draft.triggers` | array | 7.1 |
| `draft.triggers[]` | map | 7.1 |
| `draft.updated_at` | string | 7.1 |
| `draft.updated_by` | string | 7.1 |
| `enrolled_active` | integer | 92.9 |
| `enrolled_total` | integer | 92.9 |
| `failed_count` | integer | 14.3 |
| `folder_id` | null | 78.6 |
| `last_run_at` | string | 28.6 |
| `last_run_status` | string | 28.6 |
| `name` | string | 100 |
| `notes` | array | 42.9 |
| `owner_uid` | string | 100 |
| `published_at` | string | 35.7 |
| `recipe_id` | string | 14.3 |
| `run_count` | integer | 100 |
| `settings` | map | 100 |
| `settings.allow_reenrollment` | boolean | 100 |
| `settings.stop_on_response` | boolean | 100 |
| `settings.time_window` | map | 100 |
| `snapshot_id` | string | 21.4 |
| `status` | string | 100 |
| `steps` | array | 100 |
| `steps[]` | map | 71.4 |
| `steps[].config` | map | 71.4 |
| `steps[].id` | string | 71.4 |
| `steps[].kind` | string | 71.4 |
| `steps[].name` | string | 14.3 |
| `steps[].type` | string | 71.4 |
| `sub_account_id` | string | 100 |
| `trigger` | null | 57.1 |
| `trigger_types` | array | 100 |
| `trigger_types[]` | string | 78.6 |
| `triggers` | array | 100 |
| `triggers[]` | map | 78.6 |
| `triggers[].condition_match` | string | 78.6 |
| `triggers[].conditions` | array | 78.6 |
| `triggers[].conditions[]` | map | 7.1 |
| `triggers[].config` | map | 78.6 |
| `triggers[].id` | string | 78.6 |
| `triggers[].type` | string | 78.6 |
| `updated_at` | string | 100 |
| `updated_by` | string | 28.6 |

</details>

<details><summary><b>AutomationRun</b> — 132 docs, 51 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `automation_id` | string | 100 |
| `automation_name` | string | 100 |
| `claimed_at` | null | 97.7 |
| `contact_id` | string | 100 |
| `contact_name` | string | 100 |
| `created_at` | string | 100 |
| `current_node_id` | null | 98.5 |
| `expires_at` | timestamp | 97 |
| `finished_at` | string | 100 |
| `goal_wake` | null | 97 |
| `goal_watch` | boolean | 97 |
| `hops` | integer | 97 |
| `is_test` | boolean | 100 |
| `jump_count` | integer | 97.7 |
| `last_wait_result` | null | 97.7 |
| `lock_id` | string | 97 |
| `opportunity_id` | null | 97 |
| `queued` | boolean | 97 |
| `record_collection` | string | 97.7 |
| `record_id` | null, string | 97.7 |
| `resume_at` | null | 98.5 |
| `retry` | null | 97 |
| `retry_mode` | null | 97 |
| `source` | null | 97 |
| `status` | string | 100 |
| `steps` | array | 100 |
| `steps[]` | map | 100 |
| `steps[].at` | string | 98.5 |
| `steps[].attempts` | integer | 12.1 |
| `steps[].error` | string | 12.1 |
| `steps[].index` | integer | 100 |
| `steps[].kind` | string | 98.5 |
| `steps[].message` | string | 100 |
| `steps[].name` | string | 98.5 |
| `steps[].node_id` | string | 98.5 |
| `steps[].status` | string | 100 |
| `steps[].type` | string | 100 |
| `sub_account_id` | string | 100 |
| `trigger_id` | string | 97.7 |
| `trigger_payload` | map | 100 |
| `trigger_payload.body` | string | 5.3 |
| `trigger_payload.channel` | string | 5.3 |
| `trigger_payload.tag` | string | 0.8 |
| `trigger_type` | string | 100 |
| `wait_anchor` | null | 97 |
| `wait_anchor_appointment_id` | null | 97 |
| `wait_event` | null | 97 |
| `wait_for_link` | null | 97.7 |
| `wait_for_reply` | boolean | 97.7 |
| `wait_node_id` | null | 47.7 |
| `watch_events` | array | 97 |

</details>

<details><summary><b>AutomationVersion</b> — 4 docs, 48 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `automation_id` | string | 100 |
| `created_at` | string | 100 |
| `created_by` | string | 100 |
| `created_by_uid` | string | 75 |
| `label` | string | 100 |
| `name` | string | 100 |
| `notes` | array | 75 |
| `settings` | map | 100 |
| `settings.allow_reenrollment` | boolean | 100 |
| `settings.stop_on_response` | boolean | 100 |
| `settings.time_window` | map | 100 |
| `steps` | array | 100 |
| `steps[]` | map | 100 |
| `steps[].config` | map | 100 |
| `steps[].id` | string | 100 |
| `steps[].kind` | string | 100 |
| `steps[].type` | string | 100 |
| `sub_account_id` | string | 100 |
| `triggers` | array | 100 |
| `triggers[]` | map | 100 |
| `triggers[].condition_match` | string | 100 |
| `triggers[].conditions` | array | 100 |
| `triggers[].conditions[]` | map | 25 |
| `triggers[].config` | map | 100 |
| `triggers[].id` | string | 100 |
| `triggers[].type` | string | 100 |

</details>

<details><summary><b>BillingAccount</b> — 12 docs, 74 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `addons` | map | 100 |
| `agency_id` | string | 100 |
| `attempt_count` | integer | 100 |
| `billing_details` | map | 100 |
| `billing_details.address` | map | 100 |
| `billing_details.email` | string | 100 |
| `billing_details.name` | string | 100 |
| `billing_details.phone` | string | 100 |
| `billing_details.tax_id` | string | 100 |
| `cancel_at_period_end` | boolean | 100 |
| `cancel_reason` | string | 16.7 |
| `canceled_at` | null | 33.3 |
| `created_at` | string | 100 |
| `credit_cents` | integer | 100 |
| `currency` | string | 25 |
| `current_period_end` | integer, null | 100 |
| `current_period_start` | integer, null | 100 |
| `customer_id` | string | 100 |
| `customer_provider` | string | 25 |
| `default_payment_method_id` | null, string | 100 |
| `deletion_reminders_sent` | array | 33.3 |
| `earnings_micros` | integer | 100 |
| `founding_member` | boolean | 8.3 |
| `interval` | string | 100 |
| `last_failure` | null | 33.3 |
| `next_retry_at` | null | 100 |
| `owner_id` | string | 100 |
| `past_due_since` | null | 33.3 |
| `pause` | null | 33.3 |
| `plan_id` | string, null | 100 |
| `plan_kind` | string | 100 |
| `plan_version` | string | 50 |
| `platform_suspended` | boolean | 8.3 |
| `platform_suspended_at` | null | 8.3 |
| `platform_suspended_by` | null | 8.3 |
| `platform_suspension_reason` | null | 8.3 |
| `price_minor` | integer | 50 |
| `price_snapshot` | map | 50 |
| `price_snapshot.amount_minor` | integer | 50 |
| `price_snapshot.at` | string | 50 |
| `price_snapshot.currency` | string | 50 |
| `price_snapshot.interval` | string | 50 |
| `price_snapshot.plan_id` | string | 50 |
| `price_snapshot.plan_version` | string | 50 |
| `rebilling` | map | 100 |
| `rebilling.enabled` | boolean | 100 |
| `rebilling.markup_percent` | integer | 100 |
| `resumed_at` | string | 8.3 |
| `scope` | string | 100 |
| `status` | string | 100 |
| `stripe_connect` | map | 100 |
| `stripe_connect.account_id` | string | 25 |
| `stripe_connect.business_name` | string | 25 |
| `stripe_connect.charges_enabled` | boolean | 25 |
| `stripe_connect.connected` | boolean | 100 |
| `stripe_connect.connected_at` | string | 25 |
| `stripe_connect.livemode` | boolean | 25 |
| `stripe_connect.payouts_enabled` | boolean | 25 |
| `terminated_at` | null, integer | 50 |
| `trial_end` | null, integer | 100 |
| `trial_started_at` | string | 8.3 |
| `updated_at` | string | 75 |
| `wallet` | map | 100 |
| `wallet.auto_recharge` | map | 100 |
| `wallet.balance_micros` | integer | 100 |
| `wallet.block_on_empty` | boolean | 100 |

</details>

<details><summary><b>BillingAdjustment</b> — 2 docs, 14 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `account_key` | string | 100 |
| `admin_email` | string | 100 |
| `admin_uid` | string | 100 |
| `agency_id` | string | 100 |
| `amount_minor` | integer | 100 |
| `balance_after_micros` | integer | 100 |
| `balance_after_minor` | integer | 100 |
| `balance_before_minor` | integer | 100 |
| `created_at` | string | 100 |
| `currency` | string | 100 |
| `kind` | string | 100 |
| `reason` | string | 100 |
| `request_id` | string | 100 |
| `scope` | string | 100 |

</details>

<details><summary><b>BillingConfig</b> — 2 docs, 15 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `complete` | boolean | 100 |
| `counts` | map | 50 |
| `counts.expired_estimates` | integer | 50 |
| `counts.parked_expired` | integer | 50 |
| `counts.parked_replayed` | integer | 50 |
| `counts.recurring` | integer | 50 |
| `counts.reminders` | integer | 50 |
| `counts.renewals` | integer | 50 |
| `cursor` | null | 100 |
| `errors` | array | 50 |
| `last_changed` | integer | 50 |
| `last_checked` | integer | 50 |
| `last_run_at` | string | 100 |
| `ms` | integer | 50 |
| `provider_unavailable` | boolean | 50 |

</details>

<details><summary><b>BillingEvent</b> — 88 docs, 32 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `account_key` | string | 100 |
| `agency_id` | string | 100 |
| `created_at` | string | 100 |
| `data` | map | 100 |
| `data.account` | string | 3.4 |
| `data.adjustment_id` | string | 2.3 |
| `data.admin_uid` | string | 2.3 |
| `data.amount` | integer | 27.3 |
| `data.amount_micros` | integer | 2.3 |
| `data.amount_minor` | integer | 2.3 |
| `data.auto` | boolean | 2.3 |
| `data.by` | string | 2.3 |
| `data.cancel_at_period_end` | boolean | 11.4 |
| `data.currency` | string | 9.1 |
| `data.customer` | string | 13.6 |
| `data.failure` | null, string | 20.5 |
| `data.founding` | boolean | 1.1 |
| `data.interval` | string | 13.6 |
| `data.invoice` | string | 29.5 |
| `data.key_id` | string | 2.3 |
| `data.kind` | string | 2.3 |
| `data.last4` | string | 11.4 |
| `data.name` | string | 1.1 |
| `data.payment_method` | string | 9.1 |
| `data.plan` | string | 13.6 |
| `data.plan_version` | string | 4.5 |
| `data.reason` | string, null | 8 |
| `data.saas_clients_resumed` | integer | 2.3 |
| `data.source` | string | 13.6 |
| `data.sub_account` | string | 6.8 |
| `data.trial` | boolean | 1.1 |
| `type` | string | 100 |

</details>

<details><summary><b>BillingInvoice</b> — 24 docs, 84 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `account_key` | string | 100 |
| `agency_id` | string | 100 |
| `attempt_count` | integer | 100 |
| `attempt_key` | string | 25 |
| `attempt_mode` | string | 25 |
| `attempt_started_at` | string | 25 |
| `attempt_status` | string | 25 |
| `attempts` | array | 25 |
| `checkout` | null | 25 |
| `created_at` | string | 100 |
| `credit_created_minor` | integer | 25 |
| `credit_released` | boolean | 25 |
| `credit_reserved` | boolean | 25 |
| `credit_used_minor` | integer | 25 |
| `currency` | string | 100 |
| `description` | string | 100 |
| `failure_code` | null, string | 100 |
| `failure_message` | null, string | 100 |
| `gst` | null | 8.3 |
| `gst_prefixes` | null | 8.3 |
| `gst_seller_key` | null | 8.3 |
| `lines` | array | 100 |
| `lines[]` | map | 100 |
| `lines[].amount_cents` | integer | 100 |
| `lines[].description` | string | 100 |
| `number` | string | 100 |
| `on_failed` | string | 25 |
| `on_paid` | map | 25 |
| `on_paid.amount_micros` | integer | 8.3 |
| `on_paid.clear_lock` | boolean | 16.7 |
| `on_paid.event` | string | 16.7 |
| `on_paid.event_data` | map | 16.7 |
| `on_paid.expect` | map | 8.3 |
| `on_paid.kind` | string | 25 |
| `on_paid.on_late` | string | 8.3 |
| `on_paid.patch` | map | 16.7 |
| `on_paid.quoted_at` | integer | 8.3 |
| `on_paid.tx_description` | string | 8.3 |
| `on_paid.tx_type` | string | 8.3 |
| `on_paid.valid_until` | integer | 16.7 |
| `paid_at` | string, null | 100 |
| `payment_method` | map, null | 91.7 |
| `payment_method.bank` | null | 8.3 |
| `payment_method.brand` | string | 66.7 |
| `payment_method.label` | null | 8.3 |
| `payment_method.last4` | string | 66.7 |
| `payment_method.method` | string | 8.3 |
| `payment_method.vpa` | null | 8.3 |
| `period_end` | string | 100 |
| `period_start` | string | 100 |
| `provider` | string | 25 |
| `provider_charge_id` | string, null | 100 |
| `provider_order_id` | null | 25 |
| `reference` | string | 25 |
| `session` | string | 25 |
| `status` | string | 100 |
| `subtotal_cents` | integer | 100 |
| `tax_minor` | integer | 8.3 |
| `total_cents` | integer | 100 |
| `total_minor` | integer | 25 |
| `type` | string | 100 |
| `void_reason` | null | 25 |

</details>

<details><summary><b>BillingLock</b> — 5 docs, 4 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `id` | null | 100 |
| `op` | null | 100 |
| `released_at` | string | 100 |
| `until` | integer | 100 |

</details>

<details><summary><b>BillingNotice</b> — 13 docs, 17 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `account_key` | string | 100 |
| `agency_id` | string | 100 |
| `attempts` | integer | 100 |
| `bell_count` | integer | 100 |
| `created_at` | string | 100 |
| `email` | map | 100 |
| `email.failed` | integer | 100 |
| `email.opted_out` | integer | 100 |
| `email.sent` | integer | 100 |
| `email.skipped` | null | 100 |
| `email.via` | string | 100 |
| `finished_at` | string | 100 |
| `kind` | string | 100 |
| `last_attempt_at` | string | 100 |
| `lease_until` | integer | 100 |
| `ref` | string | 100 |
| `status` | string | 100 |

</details>

<details><summary><b>BillingPaymentMethod</b> — 6 docs, 11 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `account_key` | string | 100 |
| `behavior` | string | 100 |
| `brand` | string | 100 |
| `created_at` | string | 100 |
| `exp_month` | integer | 100 |
| `exp_year` | integer | 100 |
| `is_default` | boolean | 100 |
| `last4` | string | 100 |
| `name` | string | 100 |
| `provider` | string | 50 |
| `provider_id` | string | 100 |

</details>

<details><summary><b>BillingUsage</b> — 26 docs, 54 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `base_micros` | integer | 100 |
| `by_account` | map | 100 |
| `by_account.<id>` | map | 100 |
| `by_category` | map | 100 |
| `by_category.ai_agent` | map | 3.8 |
| `by_category.call_outbound` | map | 3.8 |
| `by_category.call_recording` | map | 3.8 |
| `by_category.email` | map | 61.5 |
| `by_category.sms_inbound` | map | 50 |
| `by_category.sms_outbound` | map | 65.4 |
| `by_category.workflow_premium` | map | 3.8 |
| `period` | string | 100 |
| `shard` | integer | 96.2 |
| `total_micros` | integer | 100 |
| `updated_at` | string | 96.2 |

</details>

<details><summary><b>BookingCalendar</b> — 6 docs, 82 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `active` | boolean | 100 |
| `agency_id` | string | 50 |
| `allow_cancel` | boolean | 33.3 |
| `allow_reschedule` | boolean | 33.3 |
| `appointment_type` | string | 100 |
| `availability_source` | string | 33.3 |
| `buffer_after` | integer | 33.3 |
| `buffer_before` | integer | 33.3 |
| `calendar_type` | string | 33.3 |
| `conference_provider` | string | 33.3 |
| `consent` | map | 33.3 |
| `consent.enabled` | boolean | 33.3 |
| `consent.required` | boolean | 33.3 |
| `consent.text` | string | 33.3 |
| `created_at` | string | 100 |
| `created_date` | string | 50 |
| `created_via` | string | 50 |
| `custom_schedule` | map | 33.3 |
| `custom_schedule.date_specific_hours` | array | 33.3 |
| `custom_schedule.timezone` | string | 33.3 |
| `custom_schedule.weekly_hours` | map | 33.3 |
| `description` | string | 100 |
| `duration_minutes` | integer | 100 |
| `form_fields` | array | 33.3 |
| `group` | string | 33.3 |
| `location` | string | 50 |
| `max_days_ahead` | integer | 33.3 |
| `max_per_day` | integer | 33.3 |
| `member_uids` | array | 33.3 |
| `member_uids[]` | string | 33.3 |
| `members` | array | 33.3 |
| `members[]` | map | 33.3 |
| `members[].email` | string | 33.3 |
| `members[].name` | string | 33.3 |
| `members[].priority` | integer | 33.3 |
| `members[].uid` | string | 33.3 |
| `min_notice_minutes` | integer | 33.3 |
| `mode` | string | 33.3 |
| `name` | string | 100 |
| `notify_assigned_user` | boolean | 33.3 |
| `owner_uid` | string | 33.3 |
| `reminders` | map | 33.3 |
| `reminders.email_enabled` | boolean | 33.3 |
| `reminders.offsets_minutes` | array | 33.3 |
| `reminders.offsets_minutes[]` | integer | 33.3 |
| `reminders.sms_enabled` | boolean | 33.3 |
| `round_robin_strategy` | string | 33.3 |
| `seats_per_slot` | integer | 33.3 |
| `slot_interval_minutes` | integer | 33.3 |
| `slug` | string | 100 |
| `snapshot_id` | string | 50 |
| `sub_account_id` | string | 100 |
| `timezone` | string | 33.3 |
| `title` | string | 100 |
| `type` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>BookingSlotLock</b> — 3 docs, 5 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `holders` | array | 100 |
| `holders[]` | string | 100 |
| `start_time` | string | 100 |
| `sub_account_id` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>BrandSettings</b> — 1 docs, 11 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `bodyFont` | string | 100 |
| `brandVoice` | string | 100 |
| `colors` | array | 100 |
| `colors[]` | map | 100 |
| `colors[].hex` | string | 100 |
| `colors[].id` | string | 100 |
| `colors[].name` | string | 100 |
| `colors[].usage` | string | 100 |
| `headlineFont` | string | 100 |
| `sub_account_id` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>BulkAction</b> — 67 docs, 176 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `action_name` | string | 50.7 |
| `agency_id` | string | 49.3 |
| `attachments` | array | 9 |
| `audit_ids` | array | 73.1 |
| `audit_ids[]` | string | 73.1 |
| `batch_progress` | map | 22.4 |
| `batch_progress.current` | integer | 22.4 |
| `batch_progress.finished_at` | string | 13.4 |
| `batch_progress.last_finished_at` | string | 13.4 |
| `batch_progress.open` | boolean | 22.4 |
| `batch_progress.size` | integer | 13.4 |
| `batch_progress.slot_at` | string | 13.4 |
| `batch_progress.stamped` | integer | 22.4 |
| `batch_progress.started_at` | string | 13.4 |
| `batch_progress.total` | integer | 22.4 |
| `cancel_requested_at` | string | 6 |
| `cancellable` | boolean | 73.1 |
| `channel` | string | 41.8 |
| `chunk_count` | integer | 25.4 |
| `completed_at` | string | 100 |
| `consent` | map | 22.4 |
| `consent.at` | string | 22.4 |
| `consent.by` | map | 22.4 |
| `consent.confirmed` | boolean | 22.4 |
| `consent.statement` | string | 22.4 |
| `content` | map | 38.8 |
| `content.body` | string | 11.9 |
| `content.format` | string | 9 |
| `content.from_name` | string | 11.9 |
| `content.from_number` | string | 26.9 |
| `content.mailbox_provider` | string | 1.5 |
| `content.message` | string | 26.9 |
| `content.preview_text` | string | 11.9 |
| `content.subject` | string | 11.9 |
| `content.template_id` | string | 20.9 |
| `count` | integer | 9 |
| `created_at` | string | 100 |
| `created_by` | map, string | 91 |
| `created_by_uid` | string | 88.1 |
| `created_by.email` | string | 73.1 |
| `created_by.name` | string | 73.1 |
| `created_by.uid` | string | 73.1 |
| `drip` | null, map | 38.8 |
| `drip_config` | null, map | 47.8 |
| `drip_config.batchQuantity` | integer | 22.4 |
| `drip_config.currentBatch` | integer | 6 |
| `drip_config.nextRunAt` | null | 1.5 |
| `drip_config.processedCount` | integer | 1.5 |
| `drip_config.repeatAfter` | integer | 22.4 |
| `drip_config.repeatUnit` | string | 22.4 |
| `drip_config.totalBatches` | integer | 1.5 |
| `drip.batchQuantity` | integer | 17.9 |
| `drip.repeatAfter` | integer | 17.9 |
| `drip.repeatUnit` | string | 17.9 |
| `duration_ms` | integer | 73.1 |
| `error_count` | integer | 73.1 |
| `errors` | array | 73.1 |
| `errors[]` | map | 37.3 |
| `errors[].contact_id` | string | 19.4 |
| `errors[].label` | string | 25.4 |
| `errors[].outcome` | string | 37.3 |
| `errors[].reason` | string | 37.3 |
| `errors[].row` | integer | 6 |
| `file_name` | string | 34.3 |
| `heartbeat_at` | string | 31.3 |
| `import` | map | 7.5 |
| `import.formats` | map | 3 |
| `import.part_chunks` | map | 7.5 |
| `import.part_rows` | map | 7.5 |
| `import.parts` | array | 7.5 |
| `import.parts[]` | integer | 7.5 |
| `import.rows_expected` | integer | 7.5 |
| `import.uploaded_rows` | integer | 7.5 |
| `interrupted` | boolean | 13.4 |
| `last_error` | string | 13.4 |
| `lease_until` | null | 64.2 |
| `message_body` | string | 9 |
| `mode` | string | 47.8 |
| `module` | string | 73.1 |
| `name` | string | 47.8 |
| `needs_audit` | boolean | 73.1 |
| `next_run_at` | null | 65.7 |
| `operation` | string | 3 |
| `params` | map | 73.1 |
| `params.allow_duplicates` | boolean | 7.5 |
| `params.channel` | string | 23.9 |
| `params.conversations` | integer | 1.5 |
| `params.currency` | string | 6 |
| `params.dial_codes` | array | 7.5 |
| `params.dial_codes[]` | string | 7.5 |
| `params.file_name` | string | 31.3 |
| `params.mode` | string | 55.2 |
| `params.objects` | array | 7.5 |
| `params.objects[]` | string | 7.5 |
| `params.op` | string | 25.4 |
| `params.operation` | string | 1.5 |
| `params.pipeline_id` | string | 4.5 |
| `params.pipeline_name` | string | 4.5 |
| `params.restricted_uid` | null | 6 |
| `params.schedule` | string | 22.4 |
| `params.smart_list` | string, null | 31.3 |
| `params.stage` | string | 4.5 |
| `params.stage_id` | string | 4.5 |
| `params.tags` | array | 32.8 |
| `params.tags[]` | string | 17.9 |
| `params.value` | integer | 3 |
| `params.workflow_id` | null | 31.3 |
| `runner` | string | 73.1 |
| `schedule` | map | 22.4 |
| `schedule.batch_size` | integer, null | 22.4 |
| `schedule.days` | array | 22.4 |
| `schedule.days[]` | integer | 22.4 |
| `schedule.interval` | map, null | 22.4 |
| `schedule.mode` | string | 22.4 |
| `schedule.start_at` | string, null | 22.4 |
| `schedule.tz` | string | 22.4 |
| `schedule.window` | null | 22.4 |
| `scheduled_at` | null, string | 47.8 |
| `schema_version` | integer | 73.1 |
| `send_on_days` | array | 38.8 |
| … 46 more | | |

</details>

<details><summary><b>BulkActionBatch</b> — 921 docs, 16 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `bulk_action_id` | string | 100 |
| `clicked` | integer | 100 |
| `delivered` | integer | 100 |
| `failed` | integer | 100 |
| `finished_at` | string | 100 |
| `n` | integer | 100 |
| `opened` | integer | 100 |
| `replied` | integer | 100 |
| `sent` | integer | 100 |
| `size` | integer | 100 |
| `skipped` | integer | 100 |
| `slot_at` | string | 100 |
| `started_at` | string | 100 |
| `sub_account_id` | string | 100 |
| `undelivered` | integer | 100 |
| `unsubscribed` | integer | 100 |

</details>

<details><summary><b>BulkActionChunk</b> — 1,217 docs, 34 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `attempts` | integer | 100 |
| `bulk_action_id` | string | 100 |
| `counts` | map | 2.1 |
| `counts.changed` | integer | 0.1 |
| `counts.created` | integer | 0.5 |
| `counts.deleted` | integer | 1.2 |
| `counts.duplicates` | integer | 0.3 |
| `counts.failed` | integer | 2.1 |
| `counts.no_match` | integer | 0.3 |
| `counts.processed` | integer | 2.1 |
| `counts.skipped` | integer | 2.1 |
| `counts.succeeded` | integer | 2.1 |
| `counts.updated` | integer | 0.3 |
| `counts.warnings` | integer | 0.3 |
| `created_at` | string | 100 |
| `done_at` | string | 2.1 |
| `ids` | array | 1.7 |
| `ids[]` | string | 1.5 |
| `made` | array | 0.3 |
| `made[]` | array | 0.3 |
| `part` | integer | 98.3 |
| `rows_count` | integer | 98.3 |
| `seq` | integer | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `sweep` | map | 0.2 |
| `sweep.after` | null | 0.2 |
| `sweep.conv` | integer | 0.2 |
| `sweep.q` | integer | 0.2 |
| `sweep.target` | map | 0.2 |

</details>

<details><summary><b>CalendarConnections</b> — 2 docs, 29 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `access_token_enc` | string | 50 |
| `access_token_expires_at` | integer | 50 |
| `all_day_blocks` | boolean | 50 |
| `api_key_enc` | string | 50 |
| `can_list_calendars` | boolean | 50 |
| `connected_at` | string | 100 |
| `display_name` | string | 100 |
| `email` | string | 100 |
| `last_error` | null, string | 100 |
| `last_sync_summary` | map | 100 |
| `last_sync_summary.cancelled` | integer | 100 |
| `last_sync_summary.created` | integer | 100 |
| `last_sync_summary.skipped` | integer | 100 |
| `last_sync_summary.updated` | integer | 100 |
| `last_synced_at` | string | 100 |
| `provider` | string | 100 |
| `push_enabled` | boolean | 50 |
| `read_calendar_ids` | array | 50 |
| `refresh_token_enc` | string | 50 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `sync_lock_until` | integer | 100 |
| `sync_mode` | string | 100 |
| `sync_tokens` | map | 50 |
| `sync_tokens.primary` | string | 50 |
| `uid` | string | 100 |
| `updated_at` | string | 100 |
| `user_uri` | null | 50 |
| `write_calendar_id` | null | 50 |

</details>

<details><summary><b>CalendarSchedule</b> — 1 docs, 45 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `active_calendars_count` | integer | 100 |
| `date_specific_hours` | array | 100 |
| `is_default` | boolean | 100 |
| `schedule_name` | string | 100 |
| `staff_id` | string | 100 |
| `sub_account_id` | string | 100 |
| `timezone` | string | 100 |
| `updated_at` | string | 100 |
| `weekly_hours` | map | 100 |
| `weekly_hours.Fri` | map | 100 |
| `weekly_hours.Mon` | map | 100 |
| `weekly_hours.Sat` | map | 100 |
| `weekly_hours.Sun` | map | 100 |
| `weekly_hours.Thu` | map | 100 |
| `weekly_hours.Tue` | map | 100 |
| `weekly_hours.Wed` | map | 100 |

</details>

<details><summary><b>CalendarSecrets</b> — 1 docs, 2 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `created_at` | string | 100 |
| `key` | string | 100 |

</details>

<details><summary><b>CallRecording</b> — 6 docs, 20 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `call_sid` | string | 100 |
| `channels` | integer | 100 |
| `contact_id` | string, null | 100 |
| `contact_name` | string | 100 |
| `created_date` | string | 100 |
| `direction` | string | 100 |
| `duration_seconds` | integer | 100 |
| `from_number` | string | 100 |
| `kind` | string | 100 |
| `phone_keys` | array | 100 |
| `phone_keys[]` | string | 100 |
| `recording_sid` | string | 100 |
| `source` | string, null | 100 |
| `started_by_email` | string | 50 |
| `started_by_uid` | string | 50 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `to_number` | string | 100 |
| `trigger` | string | 100 |
| `updated_date` | string | 100 |

</details>

<details><summary><b>CallRecordingMarker</b> — 1 docs, 3 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `next_account_id` | null | 100 |
| `positions` | map | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>Campaign</b> — 6 docs, 40 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `ab_test` | map | 50 |
| `ab_test.enabled` | boolean | 50 |
| `bounce_count` | integer | 50 |
| `caption` | string | 16.7 |
| `channels` | array | 16.7 |
| `channels[]` | string | 16.7 |
| `click_count` | integer | 100 |
| `content` | string | 83.3 |
| `content_blocks` | array | 50 |
| `created_at` | string | 100 |
| `created_date` | string | 83.3 |
| `delivered_count` | integer | 83.3 |
| `design` | null | 50 |
| `editor` | string | 50 |
| `failed_count` | integer | 66.7 |
| `from_email` | string | 83.3 |
| `from_name` | string | 83.3 |
| `last_dispatched_at` | string | 33.3 |
| `last_error` | null | 33.3 |
| `name` | string | 100 |
| `open_count` | integer | 83.3 |
| `owner_uid` | string | 66.7 |
| `preview_text` | string | 50 |
| `scheduled_at` | null, string | 100 |
| `sending_started_at` | string | 33.3 |
| `sent_count` | integer | 100 |
| `skipped_count` | integer | 33.3 |
| `spam_count` | integer | 50 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `subject` | string | 83.3 |
| `target` | map | 66.7 |
| `target.contactIds` | array | 50 |
| `target.contactIds[]` | string | 50 |
| `target.mode` | string | 66.7 |
| `target.tag` | string | 16.7 |
| `total_recipients` | integer | 66.7 |
| `type` | string | 100 |
| `unsubscribe_count` | integer | 66.7 |
| `updated_at` | string | 50 |

</details>

<details><summary><b>CampaignRecipient</b> — 2,307 docs, 36 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `batch` | integer | 96.1 |
| `bounced` | boolean | 100 |
| `bulk` | boolean | 99.9 |
| `campaign_id` | string | 100 |
| `channel` | string | 100 |
| `click_count` | integer | 100 |
| `clicked` | boolean | 100 |
| `contact_id` | string | 100 |
| `contact_name` | string | 99.9 |
| `created_at` | string | 100 |
| `delivered` | boolean | 100 |
| `delivered_at` | string | 0.1 |
| `delivery_error_code` | string | 6.7 |
| `delivery_status` | string | 55.8 |
| `email` | null, string | 100 |
| `email_account` | string | 0.1 |
| `error` | null, string | 100 |
| `interrupted` | boolean | 1 |
| `last_opened_at` | string | 0.2 |
| `links` | array | 3.8 |
| `open_count` | integer | 100 |
| `opened` | boolean | 100 |
| `opened_at` | string | 0.2 |
| `parent_collection` | string | 99.9 |
| `phone` | string, null | 99.9 |
| `provider` | string | 0.2 |
| `provider_message_id` | string | 98.5 |
| `sent_at` | string | 99.9 |
| `spam_reported` | boolean | 0.1 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `subject` | null, string | 1.1 |
| `unsub_token` | string | 99.9 |
| `unsubscribed` | boolean | 100 |
| `updated_at` | string | 99.8 |
| `variant` | null | 0.1 |

</details>

<details><summary><b>ChatSession</b> — 2 docs, 31 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `contact_id` | string | 100 |
| `created_at` | string | 100 |
| `identified_at` | string | 50 |
| `ip_hash` | string | 100 |
| `last_inbound_at` | string | 100 |
| `last_message_at` | string | 100 |
| `last_message_preview` | string | 100 |
| `last_outbound_at` | string | 50 |
| `last_seen_at` | string | 100 |
| `message_count` | integer | 100 |
| `origin_host` | string | 100 |
| `page_title` | string | 100 |
| `page_url` | string | 100 |
| `referrer` | string | 100 |
| `resume_hash` | string | 100 |
| `started_at` | string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `updated_at` | string | 100 |
| `user_agent` | string | 100 |
| `visitor` | map | 100 |
| `visitor_email` | string | 100 |
| `visitor_last_seen_at` | string | 100 |
| `visitor_name` | string | 100 |
| `visitor_phone` | string | 100 |
| `visitor_read_at` | string | 100 |
| `visitor.email` | string | 100 |
| `visitor.name` | string | 100 |
| `visitor.phone` | string | 100 |
| `widget_id` | string | 100 |

</details>

<details><summary><b>ChatSession/{id}/messages</b> — 3 docs, 8 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agent_avatar_url` | string | 33.3 |
| `agent_name` | string | 33.3 |
| `created_at` | string | 100 |
| `direction` | string | 100 |
| `sender` | string | 100 |
| `sent_by_uid` | string | 33.3 |
| `sub_account_id` | string | 100 |
| `text` | string | 100 |

</details>

<details><summary><b>ChatWidget</b> — 2 docs, 53 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `agent_avatar_url` | string | 100 |
| `agent_name` | string | 100 |
| `allowed_domains` | array | 100 |
| `ask_mode` | string | 100 |
| `business_hours` | map | 100 |
| `business_hours.days` | map | 100 |
| `business_hours.enabled` | boolean | 100 |
| `business_hours.timezone` | string | 100 |
| `collect` | map | 100 |
| `collect.email` | string | 100 |
| `collect.name` | string | 100 |
| `collect.phone` | string | 100 |
| `color` | string | 100 |
| `created_at` | string | 100 |
| `enabled` | boolean | 100 |
| `name` | string | 100 |
| `offline_message` | string | 100 |
| `position` | string | 100 |
| `show_branding` | boolean | 100 |
| `show_on_sites` | boolean | 100 |
| `sub_account_id` | string | 100 |
| `title` | string | 100 |
| `updated_at` | string | 100 |
| `welcome_message` | string | 100 |

</details>

<details><summary><b>Company</b> — 2 docs, 15 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `address` | string | 100 |
| `business_email` | string | 100 |
| `business_name` | string | 100 |
| `business_phone` | string | 100 |
| `city` | string | 100 |
| `company` | string | 100 |
| `country` | string | 100 |
| `created_at` | string | 100 |
| `industry` | string | 100 |
| `name` | string | 100 |
| `postal_code` | string | 100 |
| `state` | string | 100 |
| `sub_account_id` | string | 100 |
| `updated_at` | string | 100 |
| `website` | string | 100 |

</details>

<details><summary><b>Contact</b> — 405,809 docs, 88 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `additional_emails` | array | 0 |
| `additional_emails[]` | string | 0 |
| `additional_phones` | array | 0 |
| `additional_phones[]` | string | 0 |
| `address` | string | 3.9 |
| `agency_id` | string | 0 |
| `assigned_to` | string | 0 |
| `business_description` | string | 0 |
| `business_email` | string | 0 |
| `business_name` | string | 0 |
| `business_phone` | string | 0 |
| `city` | string | 95.3 |
| `company` | string | 73.8 |
| `contact_type` | string | 0 |
| `conversation_number` | map | 0 |
| `conversation_number.at` | string | 0 |
| `conversation_number.number` | string | 0 |
| `conversation_number.source` | string | 0 |
| `country` | string | 8.2 |
| `created_bulk_action_id` | string | 0.1 |
| `created_by_id` | null, string | 99.9 |
| `created_by_name` | string | 99.9 |
| `created_date` | string | 100 |
| `created_source` | string | 99.9 |
| `custom_fields` | map | 99.8 |
| `custom_fields.<id>` | string | 99.8 |
| `custom_fields.<label>` | string | 0 |
| `custom_fields.kdxhViRBbnNVzngTPBvM` | string | 0 |
| `date_of_birth` | string | 1.1 |
| `dnd` | map | 0 |
| `dnd_settings` | map | 0 |
| `dnd_settings.all` | boolean | 0 |
| `dnd_settings.calls` | boolean | 0 |
| `dnd_settings.email` | boolean | 0 |
| `dnd_settings.facebook` | boolean | 0 |
| `dnd_settings.inbound` | boolean | 0 |
| `dnd_settings.instagram` | boolean | 0 |
| `dnd_settings.live_chat` | boolean | 0 |
| `dnd_settings.sms` | boolean | 0 |
| `dnd_settings.whatsapp` | boolean | 0 |
| `dnd.all` | boolean | 0 |
| `dnd.calls` | boolean | 0 |
| `dnd.email` | boolean | 0 |
| `dnd.facebook` | boolean | 0 |
| `dnd.instagram` | boolean | 0 |
| `dnd.live_chat` | boolean | 0 |
| `dnd.sms` | boolean | 0 |
| `dnd.whatsapp` | boolean | 0 |
| `email` | string | 94 |
| `first_name` | string | 100 |
| `followers` | array | 0 |
| `import_file` | string | 99.9 |
| `import_lists` | array | 80.6 |
| `import_lists[]` | string | 80.6 |
| `industry` | string | 0 |
| `job_title` | string | 0.9 |
| `last_activity` | string | 0 |
| `last_activity_at` | string | 0.6 |
| `last_activity_type` | string | 0.6 |
| `last_contacted` | string | 0 |
| `last_import_file` | string | 6 |
| `last_name` | string | 100 |
| `linkedin` | string | 95 |
| `opportunity_stage` | null, string | 0 |
| `opportunity_value` | integer | 0 |
| `phone` | string | 98.6 |
| `pipeline` | null, string | 0 |
| `postal_code` | string | 2.2 |
| `restored_at` | string | 0 |
| `restored_by` | string | 0 |
| `secondary_email` | string | 0 |
| `secondary_phone` | string | 0 |
| `sms_opted_out_at` | string | 0 |
| `source` | string | 100 |
| `state` | string | 94.1 |
| `status` | string | 99.9 |
| `sub_account_id` | string | 100 |
| `tags` | array | 99.9 |
| `tags[]` | string | 99.8 |
| `timezone` | string | 99.2 |
| `updated_at` | string | 99.9 |
| `updated_by` | string | 0.2 |
| `updated_by_at` | string | 0.2 |
| `updated_by_name` | string, null | 0.2 |
| `updated_by_ref` | string, null | 0.2 |
| `updated_by_source` | string | 0.2 |
| `updated_date` | string | 0.1 |
| `website` | string | 3.5 |

</details>

<details><summary><b>ConversationState</b> — 267 docs, 7 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `contact_id` | string | 100 |
| `last_read_at` | integer | 100 |
| `last_read_by` | string | 100 |
| `read_by` | map | 100 |
| `read_by.<id>` | integer | 100 |
| `sub_account_id` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>Course</b> — 2 docs, 8 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `cover_url` | string | 100 |
| `created_at` | string | 100 |
| `description` | string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `title` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>CourseModule</b> — 2 docs, 6 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `course_id` | string | 100 |
| `created_at` | string | 100 |
| `order` | integer | 100 |
| `sub_account_id` | string | 100 |
| `title` | string | 100 |

</details>

<details><summary><b>CustomField</b> — 329 docs, 13 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `created_date` | string | 73.9 |
| `field_name` | string | 100 |
| `field_type` | string | 100 |
| `folder` | string | 100 |
| `object_type` | string | 100 |
| `options` | array | 8.5 |
| `sub_account_id` | string | 86.9 |
| `unique_key` | string | 100 |
| `updated_by` | string | 31.9 |
| `updated_by_at` | string | 31.9 |
| `updated_by_name` | null | 31.9 |
| `updated_by_ref` | null | 31.9 |
| `updated_by_source` | string | 31.9 |

</details>

<details><summary><b>CustomSchemaLock</b> — 1 docs, 3 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `seq` | integer | 100 |
| `sub_account_id` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>Deal</b> — 5 docs, 40 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 80 |
| `close_date` | null | 60 |
| `contact_company` | string, null | 100 |
| `contact_deleted` | boolean | 20 |
| `contact_email` | string | 100 |
| `contact_id` | string | 100 |
| `contact_name` | string | 100 |
| `contact_phone` | string, null | 100 |
| `created_at` | string | 100 |
| `created_bulk_action_id` | string | 40 |
| `created_by` | string | 80 |
| `currency` | string | 100 |
| `custom_fields` | map | 40 |
| `follower_ids` | array | 40 |
| `follower_names` | array | 40 |
| `last_stage_change` | string | 80 |
| `last_status_change` | string | 80 |
| `lost_at` | null | 80 |
| `lost_note` | null | 80 |
| `lost_reason` | null | 80 |
| `notes` | string | 20 |
| `owner_id` | string, null | 40 |
| `owner_name` | string, null | 40 |
| `pipeline_id` | string | 100 |
| `probability` | null, integer | 100 |
| `source` | null | 40 |
| `stage` | string | 100 |
| `stage_id` | string | 80 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `tags` | array | 100 |
| `title` | string | 100 |
| `updated_at` | string | 100 |
| `updated_by` | string | 40 |
| `updated_by_at` | string | 40 |
| `updated_by_name` | string | 40 |
| `updated_by_ref` | string | 40 |
| `updated_by_source` | string | 40 |
| `value` | integer | 100 |
| `won_at` | null, string | 80 |

</details>

<details><summary><b>Document</b> — 1 docs, 105 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `blocks` | array | 100 |
| `blocks[]` | map | 100 |
| `blocks[].field` | map | 100 |
| `blocks[].html` | string | 100 |
| `blocks[].id` | string | 100 |
| `blocks[].level` | integer | 100 |
| `blocks[].text` | string | 100 |
| `blocks[].type` | string | 100 |
| `completed_at` | null | 100 |
| `contact_id` | string | 100 |
| `created_at` | string | 100 |
| `created_by` | string | 100 |
| `decline_reason` | null | 100 |
| `declined_at` | null | 100 |
| `expired_at` | null | 100 |
| `expires_at` | null | 100 |
| `field_values` | map | 100 |
| `field_values.fld_mwpvmnx5p1edw` | map | 100 |
| `field_values.fld_mwpvmnx5quyom` | map | 100 |
| `field_values.fld_mwpvmnx5wjcwz` | map | 100 |
| `final_hash` | null | 100 |
| `kind` | string | 100 |
| `last_delivery` | map | 100 |
| `last_delivery.at` | string | 100 |
| `last_delivery.failed` | array | 100 |
| `last_delivery.failed[]` | map | 100 |
| `last_reminder_at` | string | 100 |
| `message` | string | 100 |
| `name` | string | 100 |
| `opportunity_id` | null | 100 |
| `payment` | map | 100 |
| `payment_error` | null | 100 |
| `payment_pending` | boolean | 100 |
| `payment.collect` | string | 100 |
| `payment.currency` | string | 100 |
| `payment.enabled` | boolean | 100 |
| `payment.invoice_id` | null | 100 |
| `payment.invoice_number` | null | 100 |
| `payment.invoice_token` | null | 100 |
| `payment.items` | array | 100 |
| `recipients` | array | 100 |
| `recipients[]` | map | 100 |
| `recipients[].channel` | string | 100 |
| `recipients[].contact_id` | string, null | 100 |
| `recipients[].declined_at` | null | 100 |
| `recipients[].email` | string | 100 |
| `recipients[].id` | string | 100 |
| `recipients[].name` | string | 100 |
| `recipients[].order` | integer | 100 |
| `recipients[].phone` | string | 100 |
| `recipients[].prior_token_hashes` | array | 100 |
| `recipients[].prior_token_hashes[]` | string | 100 |
| `recipients[].role_id` | string | 100 |
| `recipients[].sent_at` | string | 100 |
| `recipients[].signed_at` | string, null | 100 |
| `recipients[].signed_ip` | string | 100 |
| `recipients[].status` | string | 100 |
| `recipients[].token_hash` | string | 100 |
| `recipients[].user_id` | string | 100 |
| `recipients[].viewed_at` | string, null | 100 |
| `reminder_count` | integer | 100 |
| `reminders` | map | 100 |
| `reminders.enabled` | boolean | 100 |
| `reminders.every_days` | integer | 100 |
| `reminders.max` | integer | 100 |
| `roles` | array | 100 |
| `roles[]` | map | 100 |
| `roles[].color` | string | 100 |
| `roles[].id` | string | 100 |
| `roles[].label` | string | 100 |
| `sent_at` | string | 100 |
| `sent_by` | string | 100 |
| `sent_by_name` | string | 100 |
| `signing_order` | string | 100 |
| `signing_origin` | string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `template_id` | string | 100 |
| `token_hashes` | array | 100 |
| `token_hashes[]` | string | 100 |
| `updated_at` | string | 100 |
| `viewed_at` | string | 100 |
| `void_reason` | null | 100 |
| `voided_at` | null | 100 |

</details>

<details><summary><b>DocumentEvent</b> — 5 docs, 12 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `actor_uid` | string | 60 |
| `at` | string | 100 |
| `detail` | map | 40 |
| `detail.recipients` | integer | 20 |
| `detail.via` | string | 20 |
| `document_id` | string | 100 |
| `ip` | string | 40 |
| `recipient_id` | string | 80 |
| `recipient_name` | string | 80 |
| `sub_account_id` | string | 100 |
| `type` | string | 100 |
| `user_agent` | string | 40 |

</details>

<details><summary><b>DocumentTemplate</b> — 9 docs, 49 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `blocks` | array | 100 |
| `blocks[]` | map | 100 |
| `blocks[].currency` | string | 33.3 |
| `blocks[].field` | map | 100 |
| `blocks[].header` | boolean | 66.7 |
| `blocks[].html` | string | 100 |
| `blocks[].id` | string | 100 |
| `blocks[].items` | array | 33.3 |
| `blocks[].items[]` | map | 33.3 |
| `blocks[].level` | integer | 100 |
| `blocks[].rows` | array | 66.7 |
| `blocks[].rows[]` | map | 66.7 |
| `blocks[].show_total` | boolean | 33.3 |
| `blocks[].tax_percent` | integer | 33.3 |
| `blocks[].text` | string | 100 |
| `blocks[].type` | string | 100 |
| `created_at` | string | 100 |
| `created_by` | string | 100 |
| `kind` | string | 100 |
| `name` | string | 100 |
| `roles` | array | 100 |
| `roles[]` | map | 100 |
| `roles[].color` | string | 100 |
| `roles[].id` | string | 100 |
| `roles[].label` | string | 100 |
| `settings` | map | 100 |
| `settings.reminders` | map | 100 |
| `settings.signing_order` | string | 100 |
| `settings.starter` | string | 100 |
| `sub_account_id` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>EmailDailyStats</b> — 1 docs, 5 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `day` | string | 100 |
| `expires_at` | timestamp | 100 |
| `sent` | integer | 100 |
| `sub_account_id` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>EmailSettings</b> — 2 docs, 23 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `account` | map | 50 |
| `account.checked_at` | string | 50 |
| `account.max_send_rate` | integer | 50 |
| `account.production_access` | boolean | 50 |
| `account.sending_enabled` | boolean | 50 |
| `agency_id` | string | 50 |
| `api_key` | string | 100 |
| `from_email` | string | 100 |
| `mode` | string | 50 |
| `provider` | string | 100 |
| `reply_to` | string | 50 |
| `sender_name` | string | 100 |
| `ses` | map | 100 |
| `ses.access_key_id` | string | 100 |
| `ses.auth_mode` | string | 100 |
| `ses.events_topic_arn` | string | 50 |
| `ses.events_topic_recorded_at` | string | 50 |
| `ses.last_event_at` | string | 50 |
| `ses.region` | string | 100 |
| `ses.role_arn` | string | 50 |
| `ses.secret_access_key` | string | 100 |
| `sub_account_id` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>EmailTemplate</b> — 4 docs, 10 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 75 |
| `body` | string | 100 |
| `created_at` | string | 100 |
| `created_date` | string | 75 |
| `created_via` | string | 75 |
| `name` | string | 100 |
| `snapshot_id` | string | 75 |
| `sub_account_id` | string | 100 |
| `subject` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>Folder</b> — 35 docs, 3 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `name` | string | 100 |
| `object_type` | string | 100 |
| `sub_account_id` | string | 85.7 |

</details>

<details><summary><b>Form</b> — 2 docs, 38 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `created_at` | string | 100 |
| `created_by` | string | 100 |
| `last_submission_at` | string | 100 |
| `name` | string | 100 |
| `settings` | map | 100 |
| `settings.capture_utm` | boolean | 100 |
| `settings.next_text` | string | 100 |
| `settings.notify_emails` | array | 100 |
| `settings.on_submit` | map | 100 |
| `settings.submit_text` | string | 100 |
| `settings.tags` | array | 100 |
| `settings.theme` | map | 100 |
| `status` | string | 100 |
| `steps` | array | 100 |
| `steps[]` | map | 100 |
| `steps[].fields` | array | 100 |
| `steps[].fields[]` | map | 100 |
| `steps[].id` | string | 100 |
| `steps[].show_if` | null | 100 |
| `steps[].title` | string | 100 |
| `sub_account_id` | string | 100 |
| `submission_count` | integer | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>FormSubmission</b> — 3 docs, 36 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `answers` | map | 100 |
| `answers_labelled` | array | 100 |
| `answers_labelled[]` | map | 100 |
| `answers_labelled[].field_id` | string | 100 |
| `answers_labelled[].label` | string | 100 |
| `answers_labelled[].value` | string | 100 |
| `answers.f196o3e0d0g` | string | 33.3 |
| `answers.f1q0m594g6d` | string | 33.3 |
| `answers.f23486c2t0l` | string | 33.3 |
| `answers.f251v4t2943` | string | 33.3 |
| `answers.f3o6z4g5x4s` | string | 66.7 |
| `answers.f4g0k570b3r` | string | 33.3 |
| `answers.f4l1f0r2j33` | string | 66.7 |
| `answers.f582u402c0w` | string | 66.7 |
| `contact_created` | boolean | 100 |
| `contact_fields` | map | 100 |
| `contact_fields.email` | string | 100 |
| `contact_fields.first_name` | string | 100 |
| `contact_fields.last_name` | string | 100 |
| `contact_fields.phone` | string | 66.7 |
| `contact_id` | string | 100 |
| `created_at` | string | 100 |
| `email` | string | 100 |
| `form_id` | string | 100 |
| `form_kind` | string | 100 |
| `form_name` | string | 100 |
| `ip_hash` | string | 100 |
| `page` | map | 100 |
| `page.title` | string | 100 |
| `page.url` | string | 100 |
| `phone` | string | 100 |
| `sub_account_id` | string | 100 |
| `tags_applied` | array | 100 |
| `user_agent` | string | 100 |
| `utm` | map | 100 |

</details>

<details><summary><b>Lesson</b> — 3 docs, 13 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `body` | string | 100 |
| `course_id` | string | 100 |
| `created_at` | string | 100 |
| `drip_days` | null, integer | 100 |
| `files` | array | 100 |
| `module_id` | string | 100 |
| `order` | integer | 100 |
| `sub_account_id` | string | 100 |
| `title` | string | 100 |
| `type` | string | 100 |
| `updated_at` | string | 33.3 |
| `video_url` | string | 100 |

</details>

<details><summary><b>LessonProgress</b> — 1 docs, 6 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `completed_at` | string | 100 |
| `course_id` | string | 100 |
| `lesson_id` | string | 100 |
| `member_id` | string | 100 |
| `sub_account_id` | string | 100 |

</details>

<details><summary><b>MediaConnection</b> — 3 docs, 13 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `access_token_enc` | string | 100 |
| `access_token_expires_at` | integer | 100 |
| `agency_id` | string | 100 |
| `connected_at` | string | 100 |
| `display_name` | string | 100 |
| `email` | string | 100 |
| `last_error` | null | 100 |
| `provider` | string | 100 |
| `refresh_token_enc` | string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `uid` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>MediaFile</b> — 6 docs, 18 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `canva_design_id` | string | 16.7 |
| `content_type` | string | 100 |
| `created_at` | string | 100 |
| `drive_file_id` | string | 16.7 |
| `folder` | string | 100 |
| `height` | integer | 100 |
| `name` | string | 100 |
| `size` | integer | 100 |
| `source` | string | 66.7 |
| `storage_path` | string | 100 |
| `sub_account_id` | string | 100 |
| `tags` | array | 66.7 |
| `updated_at` | string | 66.7 |
| `uploaded_by` | string | 100 |
| `uploaded_by_name` | string | 66.7 |
| `url` | string | 100 |
| `width` | integer | 100 |

</details>

<details><summary><b>Member</b> — 1 docs, 9 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `contact_id` | null | 100 |
| `created_at` | string | 100 |
| `email` | string | 100 |
| `name` | string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `uid` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>MemberAccess</b> — 1 docs, 16 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `course_ids` | array | 100 |
| `course_ids[]` | string | 100 |
| `created_at` | string | 100 |
| `granted_by` | string | 100 |
| `member_email` | string | 100 |
| `member_id` | string | 100 |
| `offer_id` | string | 100 |
| `offer_name` | string | 100 |
| `revoked_at` | null | 100 |
| `source` | string | 100 |
| `sub_account_id` | string | 100 |
| `welcome_email` | map | 100 |
| `welcome_email.at` | string | 100 |
| `welcome_email.error` | string | 100 |
| `welcome_email.status` | string | 100 |

</details>

<details><summary><b>Notification</b> — 478 docs, 16 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `access_request_id` | string | 0.4 |
| `agency_id` | string, null | 100 |
| `body` | string | 100 |
| `bulk_action_id` | string | 4.4 |
| `contact_id` | string, null | 100 |
| `created_at` | string | 100 |
| `link` | string | 100 |
| `read` | boolean | 100 |
| `read_at` | string | 4 |
| `record_id` | string, null | 100 |
| `status` | string | 4.4 |
| `sub_account_id` | string, null | 100 |
| `sub_account_name` | string | 100 |
| `title` | string | 100 |
| `type` | string | 100 |
| `user_id` | string | 100 |

</details>

<details><summary><b>NotificationEmail</b> — 4 docs, 17 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 50 |
| `attempts` | integer | 50 |
| `created_at` | string | 50 |
| `due_at` | null | 50 |
| `expires_at` | timestamp | 75 |
| `link` | string | 50 |
| `reason` | null, string | 50 |
| `rows` | array | 50 |
| `sent_at` | integer | 25 |
| `state` | string | 50 |
| `sub_account_id` | string | 50 |
| `switch` | string | 50 |
| `text` | string | 50 |
| `title` | string | 50 |
| `type` | string | 50 |
| `until` | integer | 25 |
| `user_id` | string | 75 |

</details>

<details><summary><b>OAuthConnections</b> — 2 docs, 13 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `access_token_enc` | string | 100 |
| `access_token_expires_at` | integer | 100 |
| `connected_at` | string | 100 |
| `display_name` | string | 100 |
| `email` | string | 100 |
| `is_default` | boolean | 100 |
| `last_error` | null | 100 |
| `provider` | string | 100 |
| `refresh_token_enc` | string | 100 |
| `scopes` | string | 100 |
| `status` | string | 100 |
| `uid` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>OAuthStates</b> — 16 docs, 10 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 25 |
| `code_verifier` | string | 100 |
| `created_at` | string | 100 |
| `expires_at` | integer | 100 |
| `kind` | string | 81.3 |
| `provider` | string | 100 |
| `redirect_uri` | string | 100 |
| `return_url` | string | 100 |
| `sub_account_id` | string | 81.3 |
| `uid` | string | 100 |

</details>

<details><summary><b>Offer</b> — 1 docs, 10 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `course_ids` | array | 100 |
| `course_ids[]` | string | 100 |
| `created_at` | string | 100 |
| `description` | string | 100 |
| `name` | string | 100 |
| `pay_link_id` | string | 100 |
| `price_type` | string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |

</details>

<details><summary><b>PayInvoice</b> — 1 docs, 47 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `account_id` | string | 100 |
| `contact_id` | string | 100 |
| `coupon_code` | null | 100 |
| `coupon_discount_cents` | integer | 100 |
| `coupon_id` | null | 100 |
| `created_at` | string | 100 |
| `currency` | string | 100 |
| `customer_email` | string | 100 |
| `customer_name` | string | 100 |
| `customer_phone` | string | 100 |
| `discount_cents` | integer | 100 |
| `discount_percent` | integer | 100 |
| `due_date` | string | 100 |
| `issue_date` | string | 100 |
| `items` | array | 100 |
| `items[]` | map | 100 |
| `items[].name` | string | 100 |
| `items[].product_id` | null | 100 |
| `items[].qty` | integer | 100 |
| `items[].unit_cents` | integer | 100 |
| `last_delivery` | map | 100 |
| `last_delivery.at` | string | 100 |
| `last_delivery.email` | map | 100 |
| `last_delivery.sms` | map | 100 |
| `last_sent_at` | string | 100 |
| `notes` | string | 100 |
| `number` | string | 100 |
| `paid_at` | string | 100 |
| `paid_via` | string | 100 |
| `pay_lock_until` | null | 100 |
| `public_token` | string | 100 |
| `reminders_sent` | array | 100 |
| `send_lock_until` | null | 100 |
| `sent_at` | string | 100 |
| `status` | string | 100 |
| `subtotal_cents` | integer | 100 |
| `tax_cents` | integer | 100 |
| `tax_name` | string | 100 |
| `tax_percent` | integer | 100 |
| `tax_rate_id` | string | 100 |
| `title` | string | 100 |
| `total_cents` | integer | 100 |
| `transaction_id` | string | 100 |

</details>

<details><summary><b>PayLink</b> — 2 docs, 23 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `account_id` | string | 100 |
| `allow_coupons` | boolean | 100 |
| `collect_phone` | boolean | 100 |
| `coupon_discount_cents` | integer | 100 |
| `created_at` | string | 100 |
| `currency` | string | 100 |
| `description` | string | 100 |
| `discount_cents` | integer | 100 |
| `is_active` | boolean | 100 |
| `items` | array | 100 |
| `items[]` | map | 100 |
| `items[].name` | string | 100 |
| `items[].product_id` | null | 100 |
| `items[].qty` | integer | 100 |
| `items[].unit_cents` | integer | 100 |
| `name` | string | 100 |
| `public_token` | string | 100 |
| `subtotal_cents` | integer | 100 |
| `tax_cents` | integer | 100 |
| `tax_name` | string | 100 |
| `tax_percent` | integer | 100 |
| `tax_rate_id` | null | 100 |
| `total_cents` | integer | 100 |

</details>

<details><summary><b>Payment</b> — 1 docs, 9 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `amount` | integer | 100 |
| `contact_email` | string | 100 |
| `contact_id` | string | 100 |
| `contact_name` | string | 100 |
| `created_date` | string | 100 |
| `description` | string | 100 |
| `method` | string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |

</details>

<details><summary><b>PaySettings</b> — 1 docs, 22 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `account_id` | string | 100 |
| `business` | map | 100 |
| `business.address` | string | 100 |
| `business.email` | string | 100 |
| `business.name` | string | 100 |
| `business.phone` | string | 100 |
| `created_at` | string | 100 |
| `default_tax_rate_id` | string | 100 |
| `next_invoice_number` | integer | 100 |
| `reminders` | map | 100 |
| `reminders.channels` | map | 100 |
| `reminders.enabled` | boolean | 100 |
| `reminders.offsets` | array | 100 |
| `reminders.offsets[]` | integer | 100 |
| `tax_rates` | array | 100 |
| `tax_rates[]` | map | 100 |
| `tax_rates[].id` | string | 100 |
| `tax_rates[].name` | string | 100 |
| `tax_rates[].percent` | integer | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>PayTransaction</b> — 2 docs, 17 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `account_id` | string | 100 |
| `amount_cents` | integer | 100 |
| `contact_id` | string | 50 |
| `coupon_id` | null | 50 |
| `created_at` | string | 100 |
| `customer_email` | string | 50 |
| `customer_name` | string | 100 |
| `customer_phone` | string | 50 |
| `description` | string | 100 |
| `method` | string | 100 |
| `mode` | string | 50 |
| `provider_charge_id` | string | 50 |
| `provider_payment_intent` | null | 50 |
| `refunded_at` | string | 50 |
| `source` | string | 100 |
| `source_id` | null, string | 100 |
| `status` | string | 100 |

</details>

<details><summary><b>Pipeline</b> — 28 docs, 21 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 85.7 |
| `created_at` | string | 67.9 |
| `created_date` | string | 32.1 |
| `created_via` | string | 57.1 |
| `is_default` | boolean | 78.6 |
| `lost_reasons` | array | 42.9 |
| `name` | string | 100 |
| `preset_id` | string | 3.6 |
| `snapshot_id` | string | 10.7 |
| `stages` | array | 100 |
| `stages[]` | map | 100 |
| `stages[].color` | string | 100 |
| `stages[].id` | string | 100 |
| `stages[].name` | string | 100 |
| `stages[].order` | integer | 89.3 |
| `stages[].probability` | integer | 53.6 |
| `stages[].rot_days` | integer, null | 53.6 |
| `stages[].show_in_funnel` | boolean | 53.6 |
| `stages[].show_in_pie` | boolean | 53.6 |
| `sub_account_id` | string | 100 |
| `updated_at` | string | 75 |

</details>

<details><summary><b>PlatformSecret</b> — 1 docs, 9 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `canva` | map | 100 |
| `canva.client_id` | string | 100 |
| `canva.client_secret_enc` | string | 100 |
| `canva.updated_at` | string | 100 |
| `drive` | map | 100 |
| `drive.picker_api_key` | string | 100 |
| `drive.updated_at` | string | 100 |
| `updated_at` | string | 100 |
| `updated_by` | string | 100 |

</details>

<details><summary><b>QuickNote</b> — 1 docs, 4 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `created_date` | string | 100 |
| `owner_email` | string | 100 |
| `owner_uid` | string | 100 |
| `text` | string | 100 |

</details>

<details><summary><b>RateLimits</b> — 1,433 docs, 13 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `bucket` | string | 97.2 |
| `count` | integer | 97.2 |
| `created_at` | string | 2.2 |
| `day` | string | 0.2 |
| `expires_at` | string | 3.3 |
| `history` | array | 2.8 |
| `history[]` | integer | 2.8 |
| `ip` | string | 1.6 |
| `last_sent` | integer | 0.8 |
| `phone` | string | 0.6 |
| `sub_account_id` | string | 93.6 |
| `updated_at` | string | 100 |
| `user_id` | string | 0.1 |

</details>

<details><summary><b>ReportRollup</b> — 300,707 docs, 77 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 0 |
| `appointments` | map | 0 |
| `appointments.k_%5B%<id>%22%2C%22%22%5D` | map | 0 |
| `appointments.k_%5B%22%22%2C%22%22%5D` | map | 0 |
| `building_until` | null | 0 |
| `built_at` | string | 0 |
| `calls` | map | 0 |
| `calls.inbound` | integer | 0 |
| `calls.missed` | integer | 0 |
| `calls.n` | integer | 0 |
| `contacts` | map | 0.4 |
| `contacts.first` | map | 0.4 |
| `contacts.last` | map | 0.4 |
| `contacts.n` | integer | 0.4 |
| `contacts.q` | map | 0.2 |
| `contacts.source` | map | 0.4 |
| `contacts.status` | map | 0.4 |
| `created_at` | string | 99.5 |
| `docs` | integer | 0 |
| `expires_at` | timestamp | 99.5 |
| `grain` | string | 100 |
| `key` | string | 100 |
| `kind` | string | 99.5 |
| `messages` | map | 0.1 |
| `messages.email` | map | 0 |
| `messages.sms` | map | 0.1 |
| `records` | map | 0 |
| `records.activities` | integer | 0 |
| `records.appointments` | integer | 0 |
| `records.contacts` | integer | 0 |
| `sub_account_id` | string | 100 |
| `updated_at` | string | 0.5 |
| `version` | integer | 0 |

</details>

<details><summary><b>SaasPlan</b> — 1 docs, 29 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `created_at` | string | 100 |
| `description` | string | 100 |
| `features` | map | 100 |
| `features.ai_agents` | boolean | 100 |
| `features.automation` | boolean | 100 |
| `features.calendars` | boolean | 100 |
| `features.contacts` | boolean | 100 |
| `features.conversations` | boolean | 100 |
| `features.marketing` | boolean | 100 |
| `features.media_storage` | boolean | 100 |
| `features.memberships` | boolean | 100 |
| `features.opportunities` | boolean | 100 |
| `features.payments` | boolean | 100 |
| `features.reporting` | boolean | 100 |
| `features.reputation` | boolean | 100 |
| `features.sites` | boolean | 100 |
| `is_active` | boolean | 100 |
| `limits` | map | 100 |
| `limits.contacts` | integer | 100 |
| `limits.users` | integer | 100 |
| `name` | string | 100 |
| `price_monthly_cents` | integer | 100 |
| `price_yearly_cents` | integer | 100 |
| `rebilling` | map | 100 |
| `rebilling.enabled` | boolean | 100 |
| `rebilling.markup_percent` | integer | 100 |
| `setup_fee_cents` | integer | 100 |
| `trial_days` | integer | 100 |

</details>

<details><summary><b>SendgridEvent</b> — 3 docs, 6 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `campaign_id` | string, null | 100 |
| `event` | string | 100 |
| `expires_at` | timestamp | 33.3 |
| `received_at` | string | 100 |
| `recipient_id` | string | 100 |
| `sub_account_id` | string | 100 |

</details>

<details><summary><b>SmartList</b> — 8 docs, 10 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `contact_ids` | array | 62.5 |
| `contact_ids[]` | string | 62.5 |
| `created_at` | string | 100 |
| `import_file` | string | 100 |
| `import_list` | string | 37.5 |
| `name` | string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `tag` | string | 62.5 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>SmsInboundHealth</b> — 2 docs, 10 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `checked_at` | string | 100 |
| `error` | null | 100 |
| `numbers` | map | 100 |
| `numbers.<number>` | map | 100 |
| `numbers.whatsapp:<number>` | map | 50 |

</details>

<details><summary><b>SmsInboundSeen</b> — 422 docs, 3 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `at` | string | 100 |
| `expires_at` | timestamp | 100 |
| `sub_account_id` | string | 100 |

</details>

<details><summary><b>SmsTemplate</b> — 7 docs, 10 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 85.7 |
| `body` | string | 100 |
| `created_at` | string | 100 |
| `created_date` | string | 85.7 |
| `created_via` | string | 85.7 |
| `migrated_to_snippet` | boolean | 71.4 |
| `name` | string | 100 |
| `snapshot_id` | string | 85.7 |
| `sub_account_id` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>Snippet</b> — 43 docs, 10 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `attachments` | array | 100 |
| `body` | string | 100 |
| `created_date` | string | 100 |
| `folder` | string | 100 |
| `migrated_from_sms_template` | boolean | 9.3 |
| `name` | string | 100 |
| `sub_account_id` | string | 100 |
| `subject` | string | 90.7 |
| `type` | string | 100 |
| `updated_date` | string | 100 |

</details>

<details><summary><b>SocialAccount</b> — 1 docs, 19 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `avatar_url` | string | 100 |
| `connected_at` | string | 100 |
| `connected_by` | string | 100 |
| `connected_by_name` | string | 100 |
| `connected_via` | string | 100 |
| `credential_id` | string | 100 |
| `external_id` | string | 100 |
| `kind` | string | 100 |
| `last_error` | null | 100 |
| `meta` | map | 100 |
| `meta.pds` | string | 100 |
| `name` | string | 100 |
| `network` | string | 100 |
| `profile_url` | string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `updated_at` | string | 100 |
| `username` | string | 100 |

</details>

<details><summary><b>SocialCredential</b> — 1 docs, 18 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `access_token_enc` | string | 100 |
| `agency_id` | string | 100 |
| `expires_ms` | integer | 100 |
| `extra` | map | 100 |
| `extra.did` | string | 100 |
| `extra.handle` | string | 100 |
| `extra.identifier` | string | 100 |
| `extra.pds` | string | 100 |
| `last_error` | null | 100 |
| `network` | string | 100 |
| `provider_user_id` | string | 100 |
| `refresh_expires_ms` | integer | 100 |
| `refresh_lock_until` | integer | 100 |
| `refresh_token_enc` | string | 100 |
| `secret_enc` | string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>SocialInvite</b> — 1 docs, 13 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `connections` | integer | 100 |
| `created_at` | string | 100 |
| `created_by` | string | 100 |
| `created_by_name` | string | 100 |
| `email` | null | 100 |
| `expires_at` | timestamp | 100 |
| `expires_ms` | integer | 100 |
| `last_used_at` | null | 100 |
| `note` | null | 100 |
| `revoked` | boolean | 100 |
| `sub_account_id` | string | 100 |
| `uses` | integer | 100 |

</details>

<details><summary><b>SocialPost</b> — 1 docs, 60 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `account_ids` | array | 100 |
| `account_ids[]` | string | 100 |
| `agency_id` | string | 100 |
| `category_id` | null | 100 |
| `completed_at` | string | 100 |
| `created_at` | string | 100 |
| `created_by` | string | 100 |
| `created_by_name` | string | 100 |
| `draft_note` | null | 100 |
| `due_ms` | null | 100 |
| `failed_count` | integer | 100 |
| `first_published_at` | string | 100 |
| `lease_owner` | null | 100 |
| `lease_until_ms` | integer | 100 |
| `link` | string | 100 |
| `media` | array | 100 |
| `media[]` | map | 100 |
| `media[].alt` | string | 100 |
| `media[].duration_s` | null | 100 |
| `media[].height` | integer | 100 |
| `media[].media_file_id` | string | 100 |
| `media[].mime` | string | 100 |
| `media[].name` | string | 100 |
| `media[].size` | integer | 100 |
| `media[].type` | string | 100 |
| `media[].url` | string | 100 |
| `media[].width` | integer | 100 |
| `networks` | array | 100 |
| `networks[]` | string | 100 |
| `overrides` | map | 100 |
| `published_count` | integer | 100 |
| `publishing_started_at` | string | 100 |
| `recurrence` | null | 100 |
| `recurrence_next_ms` | null | 100 |
| `scheduled_at` | string | 100 |
| `scheduled_ms` | integer | 100 |
| `source` | string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `targets` | map | 100 |
| `targets.<id>` | map | 100 |
| `text` | string | 100 |
| `timezone` | string | 100 |
| `updated_at` | string | 100 |
| `updated_by` | string | 100 |

</details>

<details><summary><b>SubAccount</b> — 10 docs, 58 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `address` | string | 80 |
| `agency_id` | string | 100 |
| `branded_domain` | string | 20 |
| `business_currency` | string | 20 |
| `business_niche` | string | 20 |
| `business_type` | string | 100 |
| `city` | string | 80 |
| `country` | string | 80 |
| `created_by` | string | 50 |
| `created_date` | string | 100 |
| `currency` | string | 30 |
| `email` | string | 100 |
| `first_name` | string | 70 |
| `friendly_business_name` | string | 20 |
| `labs_features` | map | 10 |
| `labs_features.new_conversation_ui` | boolean | 10 |
| `last_name` | string | 70 |
| `launchpad_steps` | map | 30 |
| `launchpad_steps.business_profile` | boolean | 30 |
| `legal_business_name` | string | 20 |
| `logo_url` | string | 20 |
| `name` | string | 100 |
| `outbound_language` | string | 10 |
| `owner_email` | string | 70 |
| `owner_uid` | string | 100 |
| `phone` | string | 100 |
| `phone_country_code` | string | 70 |
| `plan` | string | 100 |
| `platform_language` | string | 10 |
| `postal_code` | string | 80 |
| `settings` | map | 30 |
| `settings.auto_missed_call_text_back` | boolean | 30 |
| `settings.call_recording_mode` | string | 10 |
| `settings.call_recording_notice` | boolean | 30 |
| `settings.call_recording_notice_text` | string | 10 |
| `settings.call_recording_retention_days` | integer | 10 |
| `social_links` | map | 70 |
| `state` | string | 80 |
| `status` | string | 100 |
| `tag_categories` | array | 20 |
| `tags` | array | 30 |
| `tags_meta` | array | 30 |
| `tags_meta[]` | map | 30 |
| `tags_meta[].category_id` | null | 30 |
| `tags_meta[].category_name` | string | 20 |
| `tags_meta[].color` | string | 20 |
| `tags_meta[].contact_count` | integer | 20 |
| `tags_meta[].created_at` | string | 30 |
| `tags_meta[].description` | string | 20 |
| `tags_meta[].id` | string | 30 |
| `tags_meta[].name` | string | 30 |
| `tags_meta[].parent_id` | null | 20 |
| `tags_meta[].parent_name` | string | 20 |
| `tags_meta[].updated_at` | string | 20 |
| `tags[]` | string | 30 |
| `timezone` | string | 100 |
| `updated_at` | string | 60 |
| `website` | string | 80 |

</details>

<details><summary><b>SubAccountCreateLock</b> — 1 docs, 2 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>SubAccountInvitations</b> — 8 docs, 156 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `created_at` | string | 100 |
| `created_by_name` | string | 100 |
| `created_by_uid` | string | 100 |
| `expires_at` | string | 100 |
| `label` | string | 100 |
| `max_uses` | integer | 100 |
| `permissions` | map | 100 |
| `permissions.account_settings` | map | 100 |
| `permissions.account_tools` | map | 100 |
| `permissions.ai_agents` | map | 100 |
| `permissions.ai_studio` | map | 100 |
| `permissions.audit_logs` | map | 100 |
| `permissions.automation` | map | 100 |
| `permissions.blogs` | map | 100 |
| `permissions.calendars` | map | 100 |
| `permissions.certificates` | map | 100 |
| `permissions.communities` | map | 100 |
| `permissions.contacts` | map | 100 |
| `permissions.conversations` | map | 100 |
| `permissions.opportunities` | map | 100 |
| `permissions.payments` | map | 100 |
| `restrict_email` | null, string | 100 |
| `revoked_at` | string | 25 |
| `role` | string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `sub_account_name` | string | 100 |
| `token` | string | 100 |
| `updated_at` | string | 62.5 |
| `used_by` | array | 100 |
| `used_by[]` | map | 62.5 |
| `used_by[].email` | string | 62.5 |
| `used_by[].uid` | string | 62.5 |
| `used_by[].used_at` | string | 62.5 |
| `used_count` | integer | 100 |

</details>

<details><summary><b>SupportMessage</b> — 6 docs, 18 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `body` | string | 100 |
| `by` | string | 50 |
| `created_at` | string | 100 |
| `created_by` | null, string | 100 |
| `created_by_name` | null, string | 100 |
| `files` | array | 100 |
| `files[]` | map | 16.7 |
| `files[].height` | integer | 16.7 |
| `files[].id` | string | 16.7 |
| `files[].path` | string | 16.7 |
| `files[].size` | integer | 16.7 |
| `files[].type` | string | 16.7 |
| `files[].width` | integer | 16.7 |
| `internal` | boolean | 100 |
| `kind` | string | 100 |
| `request_id` | string | 100 |
| `status` | string | 50 |
| `sub_account_id` | string | 100 |

</details>

<details><summary><b>SupportRequest</b> — 2 docs, 29 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `agency_name` | string | 100 |
| `app_version` | string | 100 |
| `assignee` | string, null | 100 |
| `assignee_name` | string, null | 100 |
| `browser` | string | 100 |
| `created_at` | string | 100 |
| `created_by` | string | 100 |
| `dup_key` | string | 100 |
| `keywords` | array | 100 |
| `keywords[]` | string | 100 |
| `last_from` | string | 100 |
| `message_count` | integer | 100 |
| `page_path` | string | 100 |
| `priority` | string, null | 100 |
| `requester` | map | 100 |
| `requester.email` | string | 100 |
| `requester.name` | string | 100 |
| `requester.role` | string | 100 |
| `schema` | integer | 100 |
| `solved_at` | null, string | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `sub_account_name` | string | 100 |
| `subject` | string | 100 |
| `team_unread` | boolean | 100 |
| `topic` | string | 100 |
| `updated_at` | string | 100 |
| `user_unread` | boolean | 100 |

</details>

<details><summary><b>SystemSettings</b> — 2 docs, 8 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `allowSelfRegistration` | boolean | 50 |
| `maintenanceMessage` | string | 50 |
| `maintenanceMode` | boolean | 50 |
| `schema` | integer | 50 |
| `updated_at` | string | 50 |
| `updated_by` | string | 50 |
| `upgraded` | integer | 50 |
| `upgraded_at` | string | 50 |

</details>

<details><summary><b>Tag</b> — 12 docs, 6 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string | 100 |
| `created_at` | string | 100 |
| `created_via` | string | 100 |
| `name` | string | 100 |
| `snapshot_id` | string | 100 |
| `sub_account_id` | string | 100 |

</details>

<details><summary><b>TenantLock</b> — 4 docs, 2 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `reason` | string | 100 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>TriggerLink</b> — 1 docs, 8 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `click_count` | integer | 100 |
| `created_date` | string | 100 |
| `key` | string | 100 |
| `last_clicked_at` | string | 100 |
| `name` | string | 100 |
| `sub_account_id` | string | 100 |
| `target_url` | string | 100 |
| `unique_click_count` | integer | 100 |

</details>

<details><summary><b>TriggerLinkClick</b> — 2 docs, 8 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `clicked_at` | string | 100 |
| `contact_id` | null, string | 100 |
| `contact_name` | string | 100 |
| `link_id` | string | 100 |
| `link_key` | string | 100 |
| `link_name` | string | 100 |
| `sub_account_id` | string | 100 |
| `unique` | boolean | 100 |

</details>

<details><summary><b>TwilioCredentials</b> — 7 docs, 22 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `account_sid` | string | 100 |
| `agency_id` | string | 100 |
| `api_key_sid` | string | 100 |
| `api_secret` | string | 100 |
| `assigned_numbers` | array | 85.7 |
| `assigned_numbers[]` | string | 71.4 |
| `auth_token` | string | 100 |
| `default_country_code` | string | 14.3 |
| `default_number` | string | 100 |
| `phone_numbers` | array | 85.7 |
| `phone_numbers[]` | map | 85.7 |
| `phone_numbers[].friendly_name` | string | 85.7 |
| `phone_numbers[].phone_number` | string | 85.7 |
| `phone_numbers[].sid` | string | 85.7 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `sub_account_name` | string | 100 |
| `twiml_app_sid` | string | 100 |
| `updated_at` | string | 100 |
| `verify_service_sid` | string | 71.4 |
| `voice_app_checked` | integer | 71.4 |
| `whatsapp_number` | string | 14.3 |

</details>

<details><summary><b>UsageEvent</b> — 2,795 docs, 48 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_debit_micros` | integer | 100 |
| `agency_id` | string | 100 |
| `agency_key` | string | 100 |
| `attempt` | integer | 100 |
| `authorized_at` | string | 0.8 |
| `billed` | boolean | 100 |
| `captured_at` | string | 0.3 |
| `category` | string | 100 |
| `charged_micros` | integer | 100 |
| `client_charge_micros` | null | 100 |
| `created_at` | string | 100 |
| `currency` | string | 100 |
| `direction` | string | 100 |
| `earnings_micros` | integer | 100 |
| `input` | map | 100 |
| `input.account` | string | 100 |
| `input.accountId` | string | 100 |
| `input.category` | string | 100 |
| `input.direction` | null, string | 100 |
| `input.meta` | map | 100 |
| `input.providerRef` | string, null | 100 |
| `input.ref` | string | 100 |
| `input.units` | integer | 100 |
| `markup_percent` | null | 100 |
| `meta` | map | 100 |
| `mode` | string | 100 |
| `payer` | string | 100 |
| `period` | string | 100 |
| `posted_at` | string | 100 |
| `price_to_agency_micros` | integer | 100 |
| `provider_account` | string | 100 |
| `provider_ref` | string, null | 100 |
| `reason` | string, null | 100 |
| `ref` | string | 100 |
| `rolled` | map | 100 |
| `rolled.base` | integer | 100 |
| `rolled.cost` | integer | 100 |
| `rolled.units` | integer | 100 |
| `rollup_pending` | boolean | 100 |
| `status` | string | 100 |
| `sub_account_id` | string | 100 |
| `sub_debit_micros` | integer | 100 |
| `sub_key` | null | 100 |
| `uncollected_micros` | integer | 100 |
| `unit` | string | 100 |
| `units` | integer | 100 |
| `void_reason` | string | 6 |
| `voided_at` | string | 6 |

</details>

<details><summary><b>Users</b> — 12 docs, 334 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `agency_id` | string, null | 100 |
| `assigned_subaccounts` | array | 100 |
| `assigned_subaccounts[]` | string | 91.7 |
| `availability` | map | 8.3 |
| `availability.buffer_mins` | string | 8.3 |
| `availability.days` | array | 8.3 |
| `availability.days[]` | string | 8.3 |
| `availability.end_time` | string | 8.3 |
| `availability.start_time` | string | 8.3 |
| `availability.timezone` | string | 8.3 |
| `avatar_url` | string | 8.3 |
| `call_settings` | map | 16.7 |
| `call_settings.forward_calls_to` | array | 16.7 |
| `call_settings.forward_calls_to[]` | string | 16.7 |
| `call_settings.inbound_number` | string | 16.7 |
| `call_settings.ivr_channel` | string | 8.3 |
| `call_settings.ring_all_channel` | string | 8.3 |
| `created_at` | string | 100 |
| `dismissed_announcements` | array | 8.3 |
| `dismissed_announcements[]` | string | 8.3 |
| `display_name` | string | 100 |
| `email` | string | 100 |
| `extension` | string | 16.7 |
| `first_name` | string | 66.7 |
| `full_name` | string | 8.3 |
| `invite_delivery` | string | 25 |
| `invite_sent_at` | null | 8.3 |
| `last_name` | string | 66.7 |
| `must_change_password` | boolean | 41.7 |
| `notifications` | map | 16.7 |
| `notifications.appointment_booked` | boolean | 16.7 |
| `notifications.email` | boolean | 16.7 |
| `notifications.in_app` | boolean | 16.7 |
| `notifications.new_deal` | boolean | 16.7 |
| `notifications.new_lead` | boolean | 16.7 |
| `notifications.sms` | boolean | 16.7 |
| `onboarding_completed` | boolean | 100 |
| `permissions` | map | 100 |
| `permissions.account_settings` | map | 33.3 |
| `permissions.account_tools` | map | 33.3 |
| `permissions.ai_agents` | map | 33.3 |
| `permissions.ai_studio` | map | 33.3 |
| `permissions.audit_logs` | map | 33.3 |
| `permissions.automation` | map | 33.3 |
| `permissions.blogs` | map | 33.3 |
| `permissions.calendars` | map | 41.7 |
| `permissions.calling` | map | 8.3 |
| `permissions.certificates` | map | 33.3 |
| `permissions.communities` | map | 33.3 |
| `permissions.contacts` | map | 41.7 |
| `permissions.conversations` | map | 41.7 |
| `permissions.marketing` | map | 8.3 |
| `permissions.opportunities` | map | 41.7 |
| `permissions.payments` | map | 33.3 |
| `phone` | null, string | 41.7 |
| `phone_number` | string, null | 91.7 |
| `phone_verified` | string | 8.3 |
| `photo_url` | string, null | 75 |
| `restrict_assigned_data` | boolean | 16.7 |
| `role` | string | 100 |
| `signature` | string | 16.7 |
| `status` | string | 100 |
| `subaccount_access` | map | 75 |
| `subaccount_access.<id>` | map | 75 |
| `ui_theme` | string | 25 |
| `updated_at` | string | 100 |

</details>

<details><summary><b>VersionSnapshot</b> — 43 docs, 45 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `bulk_action_id` | string | 30.2 |
| `created_by_name` | string | 100 |
| `created_date` | string | 37.2 |
| `payload` | map | 100 |
| `payload.address` | string | 4.7 |
| `payload.business_type` | string | 4.7 |
| `payload.city` | string | 4.7 |
| `payload.contacts` | array | 74.4 |
| `payload.contacts[]` | map | 74.4 |
| `payload.country` | string | 4.7 |
| `payload.email` | string | 4.7 |
| `payload.first_name` | string | 4.7 |
| `payload.id` | string | 4.7 |
| `payload.labs_features` | map | 4.7 |
| `payload.last_name` | string | 4.7 |
| `payload.name` | string | 4.7 |
| `payload.owner_email` | string | 4.7 |
| `payload.phone` | string | 4.7 |
| `payload.phone_country_code` | string | 4.7 |
| `payload.plan` | string | 4.7 |
| `payload.postal_code` | string | 4.7 |
| `payload.social_links` | map | 4.7 |
| `payload.state` | string | 4.7 |
| `payload.status` | string | 4.7 |
| `payload.tags` | array | 16.3 |
| `payload.tags[]` | string | 16.3 |
| `payload.timezone` | string | 4.7 |
| `payload.website` | string | 4.7 |
| `scope` | string | 100 |
| `sub_account_id` | string | 100 |
| `summary` | string | 100 |

</details>

<details><summary><b>WalletTransaction</b> — 135 docs, 17 field paths (all docs)</summary>

| Field | Types | % |
|---|---|---:|
| `account_key` | string | 100 |
| `adjustment_id` | string | 1.5 |
| `admin_uid` | string | 1.5 |
| `agency_id` | string | 100 |
| `amount_micros` | integer | 100 |
| `balance_after_micros` | integer | 100 |
| `base_micros` | integer | 80 |
| `category` | string, null | 100 |
| `created_at` | string | 100 |
| `description` | string | 100 |
| `event_id` | string | 27.4 |
| `rebilled` | boolean | 80 |
| `ref` | string, null | 100 |
| `simulated` | boolean | 5.2 |
| `sub_account_id` | string | 91.1 |
| `type` | string | 100 |
| `units` | integer | 91.1 |

</details>

