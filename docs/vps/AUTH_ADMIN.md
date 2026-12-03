# Firebase zero: tenancy, users, admin (branch firebase-zero-tenancy)

Firebase is used for **Authentication only** (sign-in and ID tokens). Tenancy (agencies, users / profiles, sub-accounts,
staff, invites, access requests, platform settings and announcements, SaaS plans and clients, snapshots, the bell, push
devices) lives in PostgreSQL and every read and write goes to the VPS API. No Firestore mirror, no Cloud Functions
callables or triggers, no Firebase Storage in these areas (tests/firebase-zero-guard.test.js keeps it that way).

## Firebase Auth admin on the VPS

`server/src/auth/firebaseAdmin.js` (firebase-admin, loaded lazily). Credentials, in the env of the API **and** the worker:

| Variable | Value |
| --- | --- |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | the service-account key as JSON, or base64 of it (preferred) |
| `GOOGLE_APPLICATION_CREDENTIALS` | alternative: path of the key file inside the container |
| `FIREBASE_PROJECT_ID` | optional, default the key's `project_id` (`nirantarcrm`) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID` | optional: texted sign-in / reset codes (Twilio Verify) |

IAM roles for that service account (project `nirantarcrm`):

* **Firebase Authentication Admin** (`roles/firebaseauth.admin`): create / disable / delete users, revoke tokens, links.
* **Service Account Token Creator** (`roles/iam.serviceAccountTokenCreator`) on itself: `createCustomToken` (code sign-in).
  With a key file the token is signed locally; the role is only needed without a private key.
* **Firebase Cloud Messaging API Admin** (`roles/firebasecloudmessaging.admin`): web push (optional).

Without the credential the VPS keeps working: new people get the placeholder "create your login with this address"
invitation, code sign-in / password reset by code answer `unavailable`, `delete_login` answers `unavailable`.

What runs where now:

| Was (Firebase) | Now (VPS) |
| --- | --- |
| owner trigger / welcome credentials e-mail | `createSubAccount`, `addTeamMember`, `inviteSubAccountStaff`, `assignSubAccountOwner`, `resendStaffInvite`, SaaS `create_client`: login created (`ensureUser`), profile under its uid, "Set your password" link (`generatePasswordResetLink`) e-mailed through SES |
| `setUserStatus` | + login disabled and refresh tokens revoked when suspended, enabled again when active |
| purge (`purgeAgency`) / `accountDeletion delete_login` | logins deleted (`deleteUser`) |
| `passwordReset`, `requestPasswordReset` | `server/src/admin/signIn.js`, mails from SES |
| `sendOtp`, `verifyOtp`, `linkPhoneNumber`, `authConfig`, `authEmail`, `revokeMySessions`, `bootstrapFirstAdmin` | `server/src/admin/signIn.js`, `team.js` |
| `pushDevice` + push of new bell entries | `server/src/admin/push.js` (push_devices; worker pushes every 15 s) |
| `saas` (plans, `create_client`, overview, settings) | `server/src/admin/saas.js` (no gateway: payment due is returned as `payment: "manual"`) |

## New endpoints

* Public: `POST /v1/callables/{authConfig, sendOtp, verifyOtp, passwordReset, requestPasswordReset}`
* Signed in: `POST /v1/callables/{bootstrapFirstAdmin, linkPhoneNumber, authEmail, revokeMySessions, pushDevice, saas}`,
  `GET /v1/me/push-devices/:id`, `GET /v1/tenancy/sub-accounts?agency_id=&ids=`, `GET /v1/tenancy/agencies?ids=`,
  `GET /v1/tenancy/users?agency_id=`
* Removed: `POST /v1/callables/adoptSubAccount`, the `mirrorId` of `createSubAccount`, the Firestore REST reads
  (`server/src/admin/firestoreMirror.js`), the snapshot pull from Firestore.

Migration `server/migrations/999z1_firebase_zero_tenancy.sql`: `push_devices`, `saas_plans`, `saas_subscriptions`, `saas_signups`.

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
