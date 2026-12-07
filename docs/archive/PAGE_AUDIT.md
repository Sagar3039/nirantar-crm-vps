> **Archived report.** A point-in-time note from the Firebase era, kept for history. It does not describe the current VPS app.

# Page Audit

## Route inventory
Routes declared in `src/App.jsx`:

### Public
`/`, `/login`, `/signup`, `/no-access`.

### Platform (PlatformAdminGuard)
`/platform`, `/platform/dashboard`, `/platform/agencies`, `/platform/sub-accounts`, `/platform/users`, `/platform/settings`.

### Agency (AgencyGuard/Layout)
`/dashboard`, `/contacts`, `/pipelines`, `/campaigns`, `/automations`, `/reports`, `/sub-accounts`, `/sub-accounts/:accountId/config`, `/team`, `/prospecting`, `/snapshots`, `/reselling`, `/add-ons`, `/affiliate`, `/templates`, `/partners`, `/university`, `/ideas`, `/mobile-app`, `/desktop-app`, `/marketplace`, `/settings`.

### Sub-account (`SubAccountLayout`)
`/account/:accountId/launchpad`, `dashboard`, `conversations`, `calendars`, `contacts`, `opportunities`, `payments`, `ai-agents`, `marketing`, `automation`, `sites`, `reputation`, `reporting`, `settings-account`, `contacts/:contactId`, `phone-system`, `recordings`, `memberships`, `media-storage`, `app-marketplace`, `mobile-app`.

### Catch-all
`*` → `PageNotFound`.

## Status matrix

| Area | Data/action status | Verification |
|---|---|---|
| Public landing/auth | Real Firebase/Auth flows; Google redirect configuration remains environment-dependent | Static only |
| Platform pages | Real functions/Firestore in inspected pages | Static only |
| Agency dashboard/contacts | Real scoped child components; error/loading behavior varies | Static only |
| Agency campaigns | CRUD real; legacy Send Now fixed to `dispatchCampaign` | Build + source trace |
| Sub-account marketing | Real Firestore CRUD, campaign dispatch, templates, stats utilities | Build + root tests |
| Workflows | Real Firestore triggers/runner and template actions | Functions tests |
| Conversations/SMS/voice | Real callable/webhook paths | Functions tests; no external side effects |
| Settings/Twilio/mailbox | Real callable paths; OAuth provider configuration required | Static only |
| SubAccountConfig | Basic Details implemented; most tabs placeholder | Source verified |
| Affiliate Portal | Hardcoded referral URL/stats; copy button has no handler | Source verified |
| Add-ons | Hardcoded catalog; buttons have no backend | Source verified |
| App Marketplace | Hardcoded catalog; install/search actions incomplete | Source verified |
| Account Snapshots | Mock/static actions | Source verified |
| Desktop App | Static marketing/download page | Source verified |
| Agency Affiliate/Reselling/Partners/Ideas/etc. | Component-level review required before claiming production completeness | Not fully authenticated-tested |

## Access limitations
No authenticated staging account supplied. Browser could only verify public/login surfaces. No production records, messages, calls, payments, or OAuth side effects were triggered.
