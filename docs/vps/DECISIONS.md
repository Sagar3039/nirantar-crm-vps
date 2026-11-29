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
