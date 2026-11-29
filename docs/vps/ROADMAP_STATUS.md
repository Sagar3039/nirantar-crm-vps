# VPS migration: roadmap status

Phases from [DESIGN.md](DESIGN.md) section 9, decisions in [DECISIONS.md](DECISIONS.md). Updated 2026-11-29.
Status: `[x]` done (merged or on a branch named in the line), `[~]` in progress, `[ ]` not started.
Each agent updates its own lines; branch names say where the work is until it is merged to `main`.

## Phases

- [~] **0. Platform**: server hardening, Compose (PostgreSQL 17, Caddy, api, worker), backups, health checks
  (branch `vps-infra`, then `vps-deploy`). Off-site backups on hold (DECISIONS.md #2). Staging DB `nirantar_staging` (#6).
- [~] **1. CRM core**: contacts and companies API, cursor pagination, trigram search, bulk tags, recycle bin, SSE live
  updates, outbox worker (audit, last activity) on `main`; front-end adapter behind `VITE_CONTACTS_BACKEND=postgres`.
  Firestore -> Postgres loader + verifier `migration/importer/` (branch `importer`): tenancy, companies, contacts, Recycle
  Bin, tags, contact activities; idempotent, no outbox events, Storage links rewritten; staging loaded for all
  sub-accounts (production `nirantar` not loaded). Still to do: writes from the browser (branch `writes`), CSV imports
  and bulk jobs as worker jobs, smart lists, duplicates / merge, export, custom field definitions; per sub-account
  cutover (Testing first, FranNest last; DECISIONS.md #4).
- [ ] **2. Opportunities**: Pipeline, Deal / Opportunity, OpportunityView; "only assigned data" filter in SQL (DECISIONS.md #1).
- [ ] **3. Conversations, SMS, voice**: webhooks dual-run per number, `messages` partitioned by month.
- [ ] **4. Email**: AWS SES worker jobs, SNS events.
- [ ] **5. Automations / workflows**: engine on the outbox + `run_at` job table.
- [ ] **6. Calendars / bookings**.
- [ ] **7. Marketing, social, reputation, lead ads**.
- [ ] **8. Sites, forms, memberships, documents**.
- [ ] **9. Payments** (Razorpay; Stripe legacy read-only).
- [~] **10. Tenancy, users, team, billing locks**: reads done on branch `tenancy` (below); writes not started.
- [~] **11. Storage / media**: export and mirror tooling on branch `migration-auth-storage` (AUTH_STORAGE.md); the 11
  objects copied to `/srv/nirantar/files/staging` (uid 1000, not web-public; `migration/importer/files-to-vps.sh`); the
  loader rewrites stored Firebase Storage URLs to `/api/v1/files/<path>`. The files route itself (signed URLs) is not
  built yet (DECISIONS.md #7).
- [ ] **12. Scheduled jobs** (22 `onSchedule`): worker cron with an advisory-lock leader.
- [ ] **13. Hosting**: Caddy serves the Vite build at `/`, API at `/api/*` on `srv2214325.hstgr.cloud` (DECISIONS.md #3).
- [~] **14. Identity**: Phase A (Firebase ID tokens verified with Google public keys only) done on branch `tenancy`;
  phase B (own auth, scrypt -> argon2id) planned in AUTH_STORAGE.md, export tooling on `migration-auth-storage`.

## Phase 10 detail: tenancy and identity

Done (branch `tenancy`):

- [x] `server/migrations/003_tenancy.sql`: `users` (Firebase uid PK, email citext, role, status, home `agency_id`,
  `assigned_subaccounts`, `permissions`, `restrict_assigned_data`, the rest in `data`), `user_subaccount_access`
  (normalized `subaccount_access`), `agencies`, `sub_accounts` (agency, owner, plan, labs features, settings,
  lifecycle / billing lock state), `tenant_locks` (TenantLock markers, same ids), `platform_settings` (SystemSettings).
- [x] `server/src/repo/tenancy.js`: Firestore document <-> rows (`upsertUserDoc`, `upsertSubAccountDoc`,
  `upsertAgencyDoc`, `setTenantLock`, `upsertPlatformSetting` for the loader; `get*Doc` return the documents as they
  were in Firestore).
- [x] `server/src/auth/firebase.js`: no Firestore, no credentials. ID tokens checked against Google's public
  certificates (aud / iss `nirantarcrm`); profiles, sub-accounts, locks, maintenance mode read from PostgreSQL, 30 s cache.
- [x] Read endpoints: `GET /v1/me` (profile + agencies + switcher list), `GET /v1/agencies/:id`, `GET /v1/accounts/:id`
  (document, locks, maintenance, whether it can be opened).
- [x] Tests: every user x sub-account x action decided identically from PostgreSQL and from Firestore-shaped fixtures,
  locks and maintenance from PostgreSQL, cache expiry, token checks, the routes.

To do:

- [x] **Loader**: `migration/importer/load.mjs` (branch `importer`) calls the `upsert*` functions above for `Users`,
  `Agency`, `SubAccount`, `TenantLock`, `SystemSettings` from the NDJSON export, in one transaction; locks no longer in
  the export are removed. Re-run `migration/importer/to-vps.sh <export> --only tenancy` after a fresh export.
- [ ] **Keeping Postgres in step while Firebase still owns tenancy writes**: the API must not read Firestore, so role
  changes, invitations, new sub-accounts and billing locks made in the Firebase app reach the VPS only through a fresh
  export + reload. Until the writes below move, re-run the tenancy export/load (small: ~12 users, 10 sub-accounts,
  6 agencies) before each cutover and on a schedule from the owner's PC, or freeze team changes during the transition.
- [ ] Front end: AuthContext / SubAccountSwitcher read `GET /v1/me` behind a flag (today they read Firestore directly).
- [ ] Tenancy **writes** on the VPS (each a port of the Firebase callable, with audit log and the same checks):
  - [ ] user role / status changes, approve / suspend (`auth.js` team management; Team page, My Staff)
  - [ ] per sub-account role, permissions, "disabled in this sub-account" (`subaccount_access`), "only assigned data"
  - [ ] invitations: `SubAccountInvitations` (create, revoke, accept by token, max uses, expiry) and `AccessRequest`
  - [ ] own-profile edits (display name, photo, notifications, ui_theme, availability, signature; not privileged fields)
  - [ ] `ensureUserProfile` equivalent (first sign-in creates the profile / agency; maintenance and self-registration checks)
  - [ ] sub-account create (plan limit, `SubAccountCreateLock`), settings / business profile, delete / pause / restore
    (`billing/lifecycle.js`), call-recording settings
  - [ ] agency settings (owner-editable fields only; never status / billing_locked / referral_code)
  - [ ] billing locks derived on write (port of `billing/lockMarkers.js`: markers follow Agency.billing_locked /
    status and SubAccount.billing_locked / lifecycle_status), instead of being loaded from TenantLock
  - [ ] platform settings (maintenance mode, self-registration) for platform admins
  - [ ] BrandSettings, ApiKey, RateLimits, snapshots, data rights / account export
- [ ] Drop the unused `firebase-admin` dependency from `server/package.json` (left in to avoid lockfile conflicts
  with parallel branches).
- [ ] Invalidate the 30 s cache on tenancy writes once they run on the VPS (today a change applies within 30 s).
