# Decisions (2026-11-29)

Owner instruction: move everything from Firebase to the VPS; the agent team decides and builds; the Firebase version stays untouched until each part is cut over. These answer DESIGN.md section 11.

1. **"Only assigned data"** mirrors the Firebase version exactly (opportunities only, not contacts). `RESTRICT_ASSIGNED_CONTACTS` stays false.
2. **Off-site backups**: on hold (needs owner approval for Cloudflare R2). Local nightly backups + restore test run on the VPS meanwhile.
3. **Domains**: use `srv2214325.hstgr.cloud` for now: app at `/`, API at `/api/*`. Own domain later via `SITE_ADDRESS`.
4. **Cutover order**: sub-account "Testing" (`nRfdfjqM3WvMGV0DmONY`) first, then small sub-accounts, FranNest (`QbJGv6Nt5zXrHbSt4phT`, ~79k contacts) last. A 15-minute write freeze per sub-account is acceptable.
5. **Role-change delay**: up to 30 s is acceptable.
6. **Staging**: a second database `nirantar_staging` and a second compose project on the same VPS (no Mac mini yet).
7. **Media**: VPS disk under `/srv/nirantar/files`, served through the API with signed URLs (11 files, 9 MB today). No CDN yet.
8. **No new Google service account / no IAM changes on the Firebase project.** The API verifies Firebase ID tokens with the public keys only (project id is enough). Tenancy data (Users, agencies, SubAccount, roles, TenantLock) moves into Postgres early and is loaded from the read-only export, so the API does not read Firestore at runtime.
9. **Login stays on Firebase Authentication permanently** (owner, 2026-11-29: "keep the login in firebase"). The VPS verifies Firebase ID tokens; users, passwords, Google sign-in, email links and custom tokens stay in Firebase Auth. The "own auth" phase is dropped: no password-hash migration, no own OAuth client. Profiles, roles and tenancy still live in Postgres. Phone OTP keeps minting Firebase custom tokens; on the VPS that needs a signing credential for `createCustomToken` — to be decided when the OTP endpoint moves (options: keep the OTP callable on Firebase, or a narrowly scoped key for token signing only, with the owner's OK).
10. **Target: near production ready**, everything except a live payment gateway (owner, 2026-11-29). Payments, invoices, plans, wallet and usage are built fully on the VPS, but the gateway (Razorpay, chosen; Stripe legacy) sits behind an interface with a "manual / not connected" provider; connecting Razorpay comes later. Production-ready means: every module the Firebase version offers works on the VPS, tests pass, monitoring/alerts, backups with restore tests, security review, load test on FranNest-size data, documented runbooks and rollback.
11. **Priority**: contacts and conversations are built; their remaining gaps (WhatsApp templates, MSG91, recordings page, call wallet) wait until the end. Agents go to modules not yet on the VPS first.

