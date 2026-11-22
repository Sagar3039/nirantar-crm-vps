# Team / My Staff permission toggles: who enforces them (2026-11-22)

Two editors write staff permissions:

| Editor | Where it saves | Key style |
|---|---|---|
| Agency **Team** page (`src/pages/Team.jsx`, `setUserStatus` / `addTeamMember`) | `Users.permissions` (account-wide) | generic / legacy: `contacts.delete`, `contacts.export_import`, `calendars.book`, `conversations.send`, `calling.make_calls`, `marketing.edit` |
| Sub-account **My Staff** (`SubAccountStaffManager.jsx`, `inviteSubAccountStaff` / `updateSubAccountStaff`) | `Users.subaccount_access[acc].permissions` | granular boxes from `MODULE_PERMISSIONS_CONFIG` (`contacts.delete_contacts`, ...), plus generic keys `normalizeStaffPermissions` (functions/src/auth.js) derives from them (`view/create/edit/delete`, `import`, `export`, `bulk`, `publish`) |

The readers: client `isModuleEnabled` / `hasSubPermission` / `canPerform` (src/lib/permissions.js, sidebar + settings
locks in src/components/access/SubAccountLocks.js), server `guard.staffCan` / `assertStaffCan` / `requirePermission` /
`canSendMessages` (functions/src/lib/guard.js), and `firestore.rules` (`canWriteTenantDoc` -> `staffModulePermission`).
`storage.rules` reads no staff permission.

## How a check resolves now (one rule everywhere)

1. Platform admin, the sub-account's owner (`owner_uid`), the owner of the sub-account's own agency, and admins of the
   sub-account pass first (unchanged order; `isAdminOf` / `isAdminForDoc` / `isUnrestrictedRole`).
2. An entry disabled in the sub-account (`subaccount_access[acc].status == "suspended"`) never passes. (The server
   also removes the sub-account from `assigned_subaccounts`; the rules and `requirePermission` now check the status too.)
3. Viewers never pass a write.
4. Module map: the sub-account's own (My Staff) map when it stores that module, else the account-wide (Team) map.
   This is now the same per-module rule in guard (`moduleMapFor`), the rules (`staffModulePermission`) and the client
   (`getScopedUser`). Before: guard.staffCan and the client used the scoped object wholesale, the rules per key.
5. Module switched off (`false` or `enabled: false`) denies.
6. The key, else its aliases (first stored wins): `ACTION_ALIASES` (generic action -> boxes / Team keys; guard +
   `permAliases()` in firestore.rules) and `SUB_ALIASES` (box -> Team keys; guard + src/lib/permissions.js).
7. Never stored: allowed, except delete / dispatch (generic) and the destructive boxes `delete_contacts`,
   `delete_deals`, `delete_workflows`, `delete_messages`, `cancel_appointments`, which need an explicit grant (as the
   rules and `requirePermission` always required).

## My Staff (sub-account) toggles

| Toggle | Stored key | Client | Server | Rules | Gap before | Now |
|---|---|---|---|---|---|---|
| AI Agents (module) | `ai_agents.enabled` | page lock | - | - | server never read it | `aiAgentSave/Delete/RefreshKnowledge/Test` check it (`requireAgentManager`) |
| AI Agents > View & manage AI agents | `ai_agents.manage_agents` | - | - | - | nobody read it | enforced by the same callables |
| AI Agents > voice agents / goals (3 boxes) | `manage_voice`, `view_goals`, `manage_goals` | - | - | - | no such feature | **removed** |
| Audit Logs (2 boxes) | `audit_logs.*` | - | - | - | log is admin-only (`listAuditLogs`, AuditLog rule) | **removed** |
| Account Settings (profile, billing, staff) | `account_settings.*` | - | - | - | all admin-only (`requireSubAccountAdmin`, billing owner) | **removed** |
| AI Studio, Blogs, Certificates, Communities | `ai_studio.*`, `blogs.*`, `certificates.*`, `communities.*` | - | - | - | nothing reads them | **removed** |
| Account Tools (module) | `account_tools.enabled` | Settings tab locks | - | via derived generic keys (UrlRedirect) | rules ignored the switch itself | switch read by rules |
| Account Tools > custom fields | `account_tools.custom_fields` | tab lock (module only) | - | - (CustomField admin-only) | box read by nobody | rules: CustomField writes for staff with the box **explicitly** on; CustomValue writes need it not unticked; tab lock reads the box |
| Account Tools > URL redirects (was "domains and URL redirects") | `account_tools.domains` | tab lock (module only) | - | - | box read by nobody | rules: UrlRedirect writes need it; tab lock reads it. Relabelled: custom domains are admin / server only |
| Account Tools > chat widget (was "third-party integrations") | `account_tools.integrations` | - | - | ChatWidget | label overclaimed | relabelled "Configure the website chat widget" |
| Automation > view | `view_workflows` (+ derived `view`) | page lock | - | - | client-only | unchanged (navigation gate, see limits) |
| Automation > edit / delete / publish | `edit_workflows`, `delete_workflows`, `publish_workflows` (+ derived) | yes | staffCan (edit) | yes | none for normalized docs; granular-only docs ignored | aliases read granular-only docs too |
| Calendars > view | `view_appointments` (+ `view`) | page lock | requirePermission(calendars, view) | - | ok | aliases |
| Calendars > book / cancel / availability | `book_appointments`, `cancel_appointments`, `edit_availability` | canPerform | requirePermission(calendars, edit) | create/edit/delete | ok for normalized docs | aliases |
| Contacts > view | `view_contacts` | page lock | - | - | client-only | unchanged (navigation gate) |
| Contacts > edit / delete / import / bulk | `edit_contacts`, `delete_contacts`, `import_contacts`, `bulk_actions` | yes | requirePermission, staffCan(bulk_actions) | yes | ok for normalized docs | aliases + Team keys |
| Contacts > export | `export_contacts` | export button | - | - | CSV is built in the browser from readable data | client gate (documented limit) |
| Conversations > view | `view_conversations` | page lock | - | - | client-only | unchanged |
| Conversations > send SMS / email / calls | `send_sms`, `send_email`, `make_calls` | yes | canSendMessages, twilioVoice, voiceWebhooks | - | ok | Team keys `send`, `calling.make_calls` read too |
| Conversations > delete messages | `delete_messages` (+ `delete`) | canPerform | - | conversations delete | ok | aliases |
| Opportunities (4 boxes) | `view_deals`, `create_deals`, `edit_deals`, `delete_deals` | yes | requirePermission(edit) | yes | ok for normalized docs | aliases |
| Payments (3 boxes) | `view_payments`, `record_payments`, `refund_payments` | yes | assertPaymentsAction, reporting | Invoice / Payment rules | ok | unchanged |
| Access Call Recordings | `calling.recordings` | yes | recordings | CallRecording read | ok | unchanged (keeps its per-key fallback) |

## Agency Team page toggles (account-wide)

| Toggle | Stored key | Read before | Gap | Now |
|---|---|---|---|---|
| Make Outbound Calls | `calling.make_calls` | twilioVoice token (direct) | incoming ringing (`voiceWebhooks` staffCan) ignored it | alias of `conversations.make_calls`: dialer and ringing both. Renamed "Make & Receive Calls" |
| Receive Inbound Calls | `calling.receive_calls` | nobody | fake | **removed** (covered by the switch above) |
| Access Call Recordings | `calling.recordings` | client + rules | - | unchanged |
| View Conversations / Contacts / Pipelines / Marketing | `<module>.view` | client page lock (`isModuleEnabled` treats `view: false` as off) | client-only | unchanged (navigation gate) |
| Send SMS & WhatsApp | `conversations.send` | canSendMessages | - | also read as `send_sms` / `send_email` by staffCan |
| Delete Conversations | `conversations.delete` | rules | client showed the button | client reads it (`delete_messages` alias) |
| Create / Edit / Delete Contacts | `contacts.create/edit/delete` | rules, requirePermission | client ignored them | client reads them |
| Export / Bulk Actions | `contacts.export_import` | nobody | fake | read as `export_contacts` (client) and `bulk_actions` (client + bulk callables) |
| View Calendars | `calendars.view` | requirePermission | - | unchanged |
| Book Appointments | `calendars.book` | nobody | fake | alias of calendars create/edit (rules + requirePermission + client) |
| Cancel Appointments | `calendars.delete` | rules | - | unchanged |
| Create & Update Deals | `opportunities.edit` | rules (edit only) | create not covered | also opportunities create (rules + client) |
| Delete Deals | `opportunities.delete` | rules | - | unchanged |
| Edit & Trigger Campaigns (now "Edit & Send Campaigns"; category was "Automations & Marketing") | `marketing.edit` | requirePermission/rules edit | create and send ignored it; label claimed workflows | alias of marketing create (rules) and dispatch (requirePermission). Workflows are My Staff > Automation; label fixed |

The Team modal now says that a sub-account's own My Staff settings win (per module) there.

## Access that changes for existing users

Tightens:
- Staff whose Team-page `contacts.export_import` is off: bulk actions (server) and export / bulk buttons (client) now refused.
- Team `calendars.book` off: staff can no longer create / edit appointments and calendar settings (rules, calendarSync / booking callables).
- Team `opportunities.edit` off: can no longer create deals (rules).
- Team `marketing.edit` off: can no longer create campaigns, timers, affiliates, ad campaigns (rules `marketing` create).
- Team `calling.make_calls` off: browser no longer rings for inbound calls (it already could not dial).
- My Staff module switched off (`enabled: false`) on documents saved before the normalizer derived generic keys: writes in that module are refused by the rules and `requirePermission` (before only the client hid it).
- Staff with My Staff > Account Tools > custom fields unticked: custom values can no longer be written; URL redirects with "URL redirects" unticked.
- AI agents: staff with AI Agents off / "manage" unticked can no longer save, test or refresh agents.
- Client only: never-configured staff no longer see delete buttons (the rules already refused those deletes).
- A suspended sub-account entry that still had the sub-account in `assigned_subaccounts` (not produced by the server) no longer passes staff checks.

Loosens (the toggle now does what it says):
- Team `marketing.edit` on: may send campaigns (`requirePermission(marketing, dispatch)` needed an explicit `dispatch` key nobody wrote).
- My Staff > Account Tools > custom fields explicitly on: may create / edit / delete custom field definitions (admins only before).
- Documents with only granular boxes (`delete_contacts: true`, no `delete`): the rules now honour the box.

## Known limits

- "View" toggles are navigation gates: data stays readable through the rules (other pages, e.g. a conversation
  showing its contact, read across modules). Enforcing them in read rules would break those screens.
- "Export contacts" is client-side: the export is built in the browser from data the person can already read.
- Rules budget: `staffModulePermission` is one function and `permAliases` branches on the action first because rules
  stop at 1,000 evaluated expressions; the emulator suite passes, but keep new checks on the cheap side.
