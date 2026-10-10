# Access-control fixes (GoHighLevel model)

Model: Platform Admin > Agency (owner) > Sub-accounts ("locations") > users assigned to a sub-account.
Every sub-account belongs to exactly one agency. Agency owners see only their agency's sub-accounts;
sub-account admins / staff / viewers see only sub-accounts explicitly assigned to them.

## Root causes fixed
| Symptom | Cause | Fix |
|---|---|---|
| Owner locked out of own agency | `requireAccountAccess` used an undeclared `assigned` -> every callable threw | rewritten, unit-tested (`functions/test/guard-isolation.test.js`) |
| Owner dashboard/contacts/reports empty | pages read whole collections; Firestore rules reject such queries | `src/lib/tenantScope.js` queries per sub-account; used by all agency-tier pages + search |
| Owner "upgraded" only in the browser | AuthContext created Agency/roles client-side and swallowed the permission errors | removed; roles/agencies are granted only by `ensureUserProfile`; error screen if it fails |
| Owner moved into an empty new agency | owner with no `agency_id` got a fresh agency | (see repairTenantData below) + Agency doc self-heal |
| Seeing other agencies' sub-accounts | `/account/:id` gate trusted `agency_access`; auto-backfill assigned `SubAccount.limit(20)` of ANY agency; guard allowed orphans; `null == null` in rules; users could write their own role/assignments | gate checks the sub-account's real `agency_id`; backfills removed; strict rules |
| Platform Twilio/SendGrid record editable by any owner | `agency_default` was a single global record (also used for OTP login SMS) | owners get `agency_default:<agencyId>`; plain `agency_default` is platform-admin only; fallbacks are per-agency |
| Account takeover via `addTeamMember` | existing users' passwords were reset by any owner | refused unless the user already belongs to that agency |

## Deploy
1. `firebase deploy --only firestore:rules`
2. `cd functions && npm ci && firebase deploy --only functions`
3. `npm ci && npm run build && firebase deploy --only hosting`

## One-time data repair (platform admin, browser console while signed in)
Sub-accounts created before agency isolation may have no `agency_id`; they are hidden from owners until assigned.
```js
const call = (n, d) => firebase.functions().httpsCallable(n)(d)   // or httpsCallable(functions, n)
await call('repairTenantData', { dryRun: true })                   // report only
await call('repairTenantData', { agencyId: '<AGENCY_ID>', adoptDefaults: true })
```
`adoptDefaults` moves the legacy platform-level Twilio/Email default into that agency's own default.
It also strips assignments that point at another agency.

## Not verified here
Firestore rules could not be run against the emulator in this environment; test with
`firebase emulators:start` before deploying. Frontend build and function loading were verified.
