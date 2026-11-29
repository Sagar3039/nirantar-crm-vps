# Auth users and Storage files: Firebase -> VPS

Snapshot taken 2026-11-29 from Firebase project `nirantarcrm`, strictly read-only (list/export/download only).

Sensitive exports are **never in git**. They live on the owner's PC only:

| What | Where |
|---|---|
| Auth users (incl. scrypt password hashes + salts) | `C:\nirantar-migration-data\auth\20261129-082130\users.json` |
| Project password-hash parameters (signer key etc.) | `C:\nirantar-migration-data\auth\20261129-082130\hash-config.json` |
| Counts-only auth summary | `C:\nirantar-migration-data\auth\20261129-082130\summary.json` |
| Storage mirror + manifest (incl. download tokens) | `C:\nirantar-migration-data\storage\20261129-083000\` (`objects\`, `_sync\`) |

`.gitignore` blocks `nirantar-migration-data/`, `users.json`, `hash-config.json` and `_sync/` just in case
somebody copies them into the repo. Treat `hash-config.json` like a root password: anyone holding it plus
`users.json` can brute-force every password offline. Move it to the VPS secret store (not the repo, not `.env`
committed anywhere) and delete local copies once the new auth server runs.

Tools (all in this repo):

| Script | Purpose |
|---|---|
| `migration/auth/export.mjs [--out dir]` | `firebase-tools auth:export` + Identity Toolkit `signIn.hashConfig` + counts-only summary. Re-run at cutover. |
| `migration/auth/verify-scrypt.mjs` | Firebase modified-scrypt check (`verifyFirebaseScrypt(password, user, hashConfig)`). |
| `migration/auth/verify-scrypt.test.mjs` | `node --test migration/auth/` - synthetic users + the public firebase/scrypt vector. |
| `migration/storage/sync.mjs` | Resumable, 8-way parallel, checksum-verified bucket mirror; optional push to S3-compatible storage. |

Both read Google APIs with the owner's firebase-tools login (`migration/storage/lib/gauth.cjs`, same as
`C:/tmp/infra/lib.js`); on the VPS pass `GOOGLE_OAUTH_ACCESS_TOKEN` instead.

## 1. Auth today

| | |
|---|---|
| Users | **15** (created 2026-09 .. 2026-11) |
| With email | 13; **6 verified** (46 % of those with an email) |
| Email + password (have a scrypt hash) | 6 (one of them also has a phone number) |
| Google sign-in (`google.com` linked) | 4 |
| Phone number on the account, no password | 3 |
| No sign-in method of their own | 2 (created by Admin SDK; reach the app via custom tokens) |
| MFA | project MFA `DISABLED`, 0 enrolled factors |
| Disabled accounts | 0 |
| Custom claims in use | `member_of` (1 user: member-portal customer). Live chat also mints short-lived custom tokens with `chat_session` / `chat_account` for visitor sessions (`functions/src/conversations/liveChat.js`); those are not persisted users. |
| Project sign-in config | email/password on, Google IdP on, **Firebase phone auth off**, anonymous off |
| Hash algorithm | `SCRYPT` (Firebase modified scrypt); signer key, salt separator, rounds and mem cost captured |

How the app signs people in (`src/lib/AuthContext.jsx`, `functions/src/otp.js`):

- `signInWithEmailAndPassword` / `createUserWithEmailAndPassword` - Firebase-native.
- `signInWithPopup(GoogleAuthProvider)` - Firebase-native; Google Calendar also links via popup to get an OAuth token.
- **Phone OTP and email codes are already our own**: `functions/src/otp.js` sends codes through Twilio (Verify or
  plain SMS), checks them, then `createCustomToken(uid, claims)` -> client `signInWithCustomToken`. Password reset
  (`src/lib/passwordReset.js`) works the same way. Nothing depends on Firebase phone auth.
- Member portal (`src/pages/portal/MemberPortal.jsx`) uses Firebase email-link sign-in on a second app instance,
  plus the `member_of` claim.

## 2. Auth plan

### Phase A - keep Firebase Auth while data moves (no user impact)

The VPS API verifies Firebase ID tokens (Google public keys, `aud = nirantarcrm`, `iss =
https://securetoken.google.com/nirantarcrm`) and maps `uid` -> Postgres `users.id` (keep the Firebase uid as the
primary key / `firebase_uid` column so every foreign key from the Firestore export stays valid). Custom tokens
for OTP / live chat keep being minted by the existing function until phase B. This makes the auth move
independent of the data move.

### Phase B - own auth on the VPS

Tables (sketch):

```
users(id text pk /*= firebase uid*/, email citext unique, email_verified bool, phone text, display_name,
      photo_url, disabled bool, claims jsonb, created_at, last_login_at)
user_passwords(user_id pk, algo text check (algo in ('firebase_scrypt','argon2id')), hash bytea, salt bytea, updated_at)
user_identities(user_id, provider text /*google*/, provider_uid text, unique(provider, provider_uid))
sessions(id, user_id, refresh_hash, created_at, expires_at, ip, ua)   -- httpOnly cookie, short-lived JWT access
```

- **Import**: from `users.json` - `passwordHash`+`salt` into `user_passwords` with `algo = 'firebase_scrypt'`,
  `providerUserInfo[google.com].rawId` into `user_identities`, `customAttributes` into `claims`.
- **Login with an old password**: `verifyFirebaseScrypt(password, row, hashConfig)`; on success re-hash with
  **argon2id** (e.g. `@node-rs/argon2`, m=64 MiB, t=3, p=1), set `algo='argon2id'`, drop the Firebase hash. After
  ~90 days, users still on `firebase_scrypt` get a forced reset email, and `hash-config.json` is destroyed.
  Scrypt params: N = 2^memCost (16 MiB with r=8) - fine on the VPS, but rate-limit login per IP/email.
- **Google sign-in**: our own OAuth 2.0 client (Google Cloud console, type Web, redirect
  `https://<app>/auth/google/callback`), authorization-code + PKCE on the server. Match on Google `sub` first
  (= Firebase `rawId`, so the 4 Google users link automatically), then on verified email. Calendar scopes become an
  incremental-consent request on the same client.
- **Phone OTP**: port `functions/src/otp.js` as is - it already uses Twilio; add MSG91 as a second provider for
  India DLT routes (cheaper, template-registered). Keep the existing rate limits (`enforceSendLimits`).
- **Email link (member portal)**: signed one-time token (HMAC, 15 min, single use) mailed via SES.
- **Cutover**: (1) fresh `export.mjs` right before switching; (2) VPS accepts both Firebase ID tokens and its own
  sessions for a transition window; (3) the frontend swaps `firebase/auth` calls for `/auth/*` endpoints;
  (4) users created in Firebase after the export are picked up by a second delta export (compare `createdAt` /
  `passwordUpdatedAt`).

Only 15 users, so a forced password reset for everyone is also an acceptable fallback if anything goes wrong.

## 3. Storage today

Buckets in the project: `nirantarcrm.firebasestorage.app` (US-EAST1, the only app bucket). The other five
(`gcf-v2-sources-*`, `gcf-v2-uploads-*`) hold Cloud Functions build sources and are **not migrated**.

| Prefix | Objects | Bytes |
|---|---:|---:|
| `accounts/` (4 sub-accounts) | 9 | 5,408,513 |
| - `accounts/*/media/` | 6 | 5,000,539 |
| - `accounts/*/branding/` | 3 | 407,974 |
| `exports/` | 1 | 4,280,714 |
| `support/` | 1 | 114,834 |
| **Total** | **11** | **9,804,061 (9.35 MiB)** |

Content types: image/jpeg 4, image/webp 4, image/png 2, application/zip 1. 9 of 11 objects carry a
`firebaseStorageDownloadTokens` value (the token-URL objects; the manifest keeps them for URL mapping).

**Downloaded: everything** - 11 objects / 9.35 MiB to `C:\nirantar-migration-data\storage\20261129-083000\objects\`,
all md5 + crc32c verified; a re-run skips all 11, an interrupted download resumes via HTTP Range (tested).

Paths the code writes (see `storage.rules`): `accounts/{id}/{branding,staff,media/<folder>,conversations/**,
contacts/{cid}/*,documents,sites/**,config}`, `users/{uid}/*`, `exports/{accountId}/...` (data-rights and
media zips), `audit-exports/**`, `suggestions/{ideaId}/*`, `support/**`.

## 4. Where Firestore stores links to these files

URLs are stored in three shapes:

1. Token URL - `https://firebasestorage.googleapis.com/v0/b/nirantarcrm.firebasestorage.app/o/<urlencoded path>?alt=media&token=<uuid>`
   (from `getDownloadURL()` in the web app and hand-built in `functions/src/{conversations/storage,media/service,
   documents/context,agency/ideasApi,dataRights/exportService,audit/exports,migrations/2026-11-base64-to-storage}.js`).
2. V4 signed URLs (`storage.googleapis.com/...&X-Goog-Signature=`) - minted on demand for exports and media
   downloads, expire within minutes/days; never need rewriting, just re-mint on the VPS.
3. A bare `storage_path` / `path` beside the URL (MediaFile, contact documents, Snippet attachments, exports) -
   the durable key; prefer it whenever present.

Known holders: `SubAccount.logo_url` (+ `logoUrl`), `Users.avatar_url / photo_url / photoURL`,
`Agency` branding, `SubAccount` staff photos, `MediaFile` (`url`, `storage_path`), `Snippet.attachments[].url/path`,
conversation messages `attachments[]` / `media_url` (also sent to Twilio for MMS), contact documents
(`file_url`, `storage_path` in `src/pages/account/ContactDetail.jsx`), `Document`/`PayInvoice` PDFs, Sites page JSON
(`image_url`, `og_image`, anything under `accounts/*/sites/`), ideas `screenshots[]`, support ticket attachments,
`AuditExport` / data-rights export jobs (`download_url`, `file.path`). Email templates/campaign HTML can also
embed token URLs inside HTML strings.

### Rewrite rule (do it during the Firestore -> Postgres load, not by hand per field)

Walk every string in every migrated JSON document/column (including HTML bodies) and replace with one regex:

```
https://firebasestorage\.googleapis\.com/v0/b/nirantarcrm\.firebasestorage\.app/o/([^?"'\s<>]+)\?alt=media(&token=[0-9a-f-]+)?
https://nirantarcrm\.firebasestorage\.app\.storage\.googleapis\.com/([^?"'\s<>]+)   and  https://storage\.googleapis\.com/nirantarcrm\.firebasestorage\.app/([^?"'\s<>]+)
gs://nirantarcrm\.firebasestorage\.app/(\S+)
```

-> `decodeURIComponent($1)` is the object path -> new URL `https://files.<domain>/<path>` for public prefixes
(`accounts/*/branding|staff|sites`, `users/*`) or the stable app route `https://app.<domain>/api/files/<path>`
for private ones (the API checks the tenant and 302s to a short-lived signed URL). Do **not** bake signed URLs
into the database. Log every URL whose path is missing from `_sync/manifest.jsonl` (file already deleted) instead
of failing. Keep the old Firebase bucket read-only for ~30 days so links already in sent emails/SMS keep working.

## 5. Serving files on the VPS

| | Local disk + Caddy | S3-compatible (R2 / B2 / MinIO) + CDN |
|---|---|---|
| Cost at today's size (10 MB) | 0 | ~0 (R2 free tier 10 GB, no egress fees) |
| Signed URLs | Caddy has none built in: API issues HMAC `?exp=&sig=` links; Caddy `forward_auth` to the API, or the API streams the file / sets `X-Accel-Redirect`-style internal path | native presigned GET/PUT (`@aws-sdk/s3-request-presigner`) |
| Browser uploads | through the API (size limits from storage.rules: 5 MB images, 500 MB video, 100 MB audio) | presigned PUT straight to the store, API only records metadata |
| Backups | must add (restic/rsync of `/srv/files`) | provider durability, versioning |
| Scale / VPS disk | competes with Postgres for disk | independent |

**Recommendation**: start with an S3-compatible store (Cloudflare R2 or MinIO on the VPS if keeping everything
on one box) behind one `files` module in the API (`put`, `getSignedUrl`, `delete`, `publicUrl`), so swapping
backends is config only. With 10 MB of data either choice is trivial; S3 semantics map 1:1 to today's code
(tokens -> presigned URLs, `bucket().file(path)` -> `GetObject`), and Twilio MMS / email recipients get the same
public-or-signed URL behaviour they have now. Public prefixes get `Cache-Control: public, max-age=31536000`
(as today) behind the CDN; private prefixes only via presigned links (<= 15 min, like `media/service.js`).

Moving the files later:

```
# to the VPS disk (run on the VPS with a token from the owner's gcloud login)
GOOGLE_OAUTH_ACCESS_TOKEN=$(gcloud auth print-access-token) node migration/storage/sync.mjs --dest /srv/files-mirror
# or push the existing local mirror to S3-compatible storage without re-downloading
npm i @aws-sdk/client-s3
AWS_ACCESS_KEY_ID=.. AWS_SECRET_ACCESS_KEY=.. node migration/storage/sync.mjs \
  --dest C:/nirantar-migration-data/storage/20261129-083000 --from-local --s3 s3://nirantar-files --s3-endpoint https://<id>.r2.cloudflarestorage.com
```

Re-running `sync.mjs` against the same `--dest` right before cutover fetches only new/changed objects
(by generation); download tokens are stripped from S3 object metadata.

## 6. Needs the owner

- Create the Google OAuth web client for VPS sign-in (phase B) and decide whether Google Calendar uses it too.
- Choose storage backend (R2 vs MinIO-on-VPS vs plain disk) and the public files domain.
- Decide MSG91 alongside Twilio (DLT template registration in India takes days).
- Keep `C:\nirantar-migration-data\auth\` off cloud-synced folders and delete it after phase B; it contains the
  project scrypt signer key and all password hashes.
