# Firebase zero: tenancy, users, admin (branch firebase-zero-tenancy)

Firebase is used for **Authentication only** (sign-in and ID tokens). Tenancy (agencies, users / profiles, sub-accounts,
staff, invites, access requests, platform settings and announcements, SaaS plans and clients, snapshots, the bell, push
devices) lives in PostgreSQL and every read and write goes to the VPS API. No Firestore mirror, no Cloud Functions
callables or triggers, no Firebase Storage in these areas (tests/firebase-zero-guard.test.js keeps it that way).

## Logins without a Firebase admin credential (production)

The VPS has **no** Firebase service-account key. It manages logins with the public Auth REST API and the web API key
(`server/src/auth/firebaseAuthRest.js`) plus its own state:

| Need | How (no credential) |
| --- | --- |
| New owner / staff / invite | **Invite-first** (chosen over `accounts:signUp` + random password: no login exists that nobody chose a password for, Google sign-in works the same way). The VPS records the person (placeholder profile with role and access) and e-mails a sign-up link to our app (SES). They create their own Firebase login (e-mail + password or Google) on our sign-up page; their first token with a **verified** e-mail links the placeholder to their uid (`/v1/me`, `ensureUserProfile`). Someone in another agency gets a one-use invitation link instead. |
| Password reset | `accounts:sendOobCode` `PASSWORD_RESET` with the web API key: Firebase e-mails its reset link (`requestPasswordReset`, and `passwordReset` start by e-mail). Codes by e-mail / text cannot set a password without a credential: they answer `reason: "use_link"`. |
| Disable / enable | `users.status = suspended`: every API call answers 403 "This account is disabled", and the open sessions are revoked (below). Enable = status active. No Firebase call. |
| Revoke sessions | `auth_sessions.valid_after` per uid (`server/src/auth/sessions.js`): ID tokens whose `auth_time` is before it get 401 (whole seconds, as firebase-admin). Used by "sign out everywhere" (`revokeMySessions`), suspension, `delete_login` and purge. Cached 30 s per person. |
| E-mail verified | the token's `email_verified` claim. To send the verification (or change-of-address) mail, the VPS calls `accounts:sendOobCode` `VERIFY_EMAIL` / `VERIFY_AND_CHANGE_EMAIL` with the person's **own** ID token from the request. |
| Delete on purge / `delete_login` | the VPS rows go and the sessions are revoked. **The Firebase Auth record stays**: it reaches no data (no profile; a later sign-in is treated like a brand-new sign-up). Purge reports them as `auth_logins_left`. |
| Web push (`pushDevice`) | browsers register on the VPS (`push_devices`); sending through FCM needs the optional key, without it nothing is pushed (the bell still shows everything). |
| Code sign-in (`verifyOtp`) | needs a custom token, so it is off without a credential: `authConfig` answers `sms_enabled: false`, `email_code_enabled: false`, `password_reset: "link"`. Texted codes still verify a phone number (`linkPhoneNumber`). |

Env (API and worker): `FIREBASE_WEB_API_KEY` (optional; default the web app's public key), `TWILIO_ACCOUNT_SID`,
`TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID` (optional, texted codes). No IAM role is needed.

### Optional: a service-account key

If `FIREBASE_SERVICE_ACCOUNT_JSON` (JSON or base64) or `GOOGLE_APPLICATION_CREDENTIALS` is ever set, firebase-admin
(`server/src/auth/firebaseAdmin.js`) is used on top: logins created at invitation with a "set your password" link sent
by SES, the login disabled / deleted with the profile, code sign-in (custom tokens), code-based password reset, web push
through FCM. Roles that key would need: Firebase Authentication Admin, Service Account Token Creator (custom tokens
without a private key), Firebase Cloud Messaging API Admin (push). Nothing requires it; tests cover both set-ups
(`server/test/firebase-zero-noadmin.test.js`, `server/test/firebase-zero-tenancy.test.js`).

## New endpoints

* Public: `POST /v1/callables/{authConfig, sendOtp, verifyOtp, passwordReset, requestPasswordReset}`
* Signed in: `POST /v1/callables/{bootstrapFirstAdmin, linkPhoneNumber, authEmail, revokeMySessions, pushDevice, saas}`,
  `GET /v1/me/push-devices/:id`, `GET /v1/tenancy/sub-accounts?agency_id=&ids=`, `GET /v1/tenancy/agencies?ids=`,
  `GET /v1/tenancy/users?agency_id=`
* Removed: `POST /v1/callables/adoptSubAccount`, the `mirrorId` of `createSubAccount`, the Firestore REST reads
  (`server/src/admin/firestoreMirror.js`), the snapshot pull from Firestore.

Migration `server/migrations/999z1_firebase_zero_tenancy.sql`: `push_devices`, `saas_plans`, `saas_subscriptions`, `saas_signups`, `auth_sessions`.

## Loading the data (owner, once, against production)

```sh
# 1. export every tenancy collection (outside git)
node migration/firestore/export.mjs --collections Users,Agency,SubAccount,TenantLock,SystemSettings,System,Notification,SubAccountInvitations,AuditLog,CustomValue,AccessRequest,AccountSnapshot,BrandSettings,SaasPlan,SaasSubscription,SaasSignup,PushDevice --out <dir outside git>
# 2. dry run (default): counts and rejects, nothing written
IMPORT_DATABASE_URL=<owner-role URL> node migration/importer/tenancy-firebase-zero.mjs <dir>
# 3. load
IMPORT_DATABASE_URL=<owner-role URL> node migration/importer/tenancy-firebase-zero.mjs <dir> --apply --allow-production --report <file outside git>
# 4. every sub-account served by PostgreSQL (the flag list becomes irrelevant)
psql "$DATABASE_URL" -c "UPDATE backend_config SET pg_accounts = '{*}' WHERE id = 'default'"
```

The script runs the loader steps `tenancy`, `admin` (no roll-up rebuild) and the new `tenancyextras`
(`migration/importer/lib/tenancyExtras.mjs`); idempotent, outbox suppressed, refuses an export without finished Users /
Agency / SubAccount. `pg_accounts` / `born_accounts` are still read for back-compat until the cleanup.
