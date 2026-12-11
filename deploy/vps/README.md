# Nirantar CRM -- VPS (Postgres version)

Hostinger KVM 4 (4 vCPU, 15 GB RAM, 192 GB disk, Mumbai), Ubuntu 26.04.1 LTS,
`srv2214325.hstgr.cloud` / `189.72.185.30`. This folder is the source of truth for the box;
it is copied to `/opt/nirantar/deploy` on the VPS.

> This is **not** the Firebase app (`nirantarcrm`). Nothing here deploys to Firebase.

## What is installed

| Piece | Where | Notes |
|---|---|---|
| Docker Engine + Compose v2 plugin | preinstalled | log rotation 10 MB x 3 in `/etc/docker/daemon.json` |
| PostgreSQL 17 (`postgres:17`) | container `nirantar-postgres-1`, data `/srv/nirantar/pg/data` | config `postgres/postgresql.conf`; published on **127.0.0.1:5432 only** |
| Caddy 2 (`caddy:2`) | container `nirantar-caddy-1`, ports 80, 443/tcp, 443/udp (HTTP/3) | automatic Let's Encrypt cert; config `caddy/Caddyfile` |
| API (`nirantar-api:<tag>`, Node 22, Fastify) | containers `nirantar-api-N` + `nirantar-worker-1` | built on the VPS from `server/`; runtime role `nirantar_api` (DML only); see "Releases" |
| Migrations | one-shot `docker compose run --rm migrate` | owner role `nirantar` (DDL); run by every release before the api is replaced |
| Web app (Vite `dist/`) | `/opt/nirantar/web/releases/<tag>`, live = symlink `/opt/nirantar/web/current` | served by Caddy at `/` |
| Help site (`docs-site/`, plain Node build) | `/opt/nirantar/docs/releases/<tag>`, live = symlink `/opt/nirantar/docs/current` | served by Caddy on `docs.<BRAND_APEX>` (`/srv/docs/current`); `release.sh` builds and activates it with the web app (`--no-docs` skips it; `--no-api --no-web` releases only the docs) |
| Staging | compose project `nirantar-staging` (`/opt/nirantar/deploy/staging`), DB `nirantar_staging` | `https://<site>/staging/api/*`; same Postgres and Caddy |
| ufw | host | allow 22/tcp, 80/tcp, 443/tcp, 443/udp; deny everything else |
| fail2ban | host | sshd jail, 5 failures / 10 min -> 1 h ban (via ufw) |
| unattended-upgrades | host | security updates daily, **no automatic reboot** |
| 4 GB swap | `/swapfile` | `vm.swappiness=10` |
| sysctl | `/etc/sysctl.d/90-nirantar.conf` | basic network hardening, swappiness |
| backups | `nirantar-backup.timer` (02:30 IST) -> `backup.sh` | `/srv/nirantar/backups` |
| health check | `nirantar-health.timer` (every 5 min) -> `health.sh` | `/var/log/nirantar/health.log` + journal |
| rclone, postgresql-client, jq | host | rclone for off-server backups |

Timezone: host `Asia/Kolkata`. Postgres session `timezone = 'UTC'` (store `timestamptz`,
convert in the app), log timestamps in IST.

Databases and roles (`postgres/roles.sh`, idempotent, re-run by install.sh and every release):

| Database | Owner role (DDL, migrations) | Runtime role (api + worker) |
|---|---|---|
| `nirantar` | `nirantar` | `nirantar_api`: CONNECT + SELECT/INSERT/UPDATE/DELETE, sequences, EXECUTE; no CREATE in `public`; connection limit 60 |
| `nirantar_staging` | `nirantar_staging` | `nirantar_staging_api` (same grants; limit 20) |
| `postgres` | superuser `postgres` (backups, admin) | |

CONNECT is revoked from PUBLIC, so a role only reaches its own database (staging roles cannot open
`nirantar`, and the reverse). Default privileges give the runtime role DML on every table a later
migration creates.

**Temporary `api_shim` schema** (until the API can skip its own `migrate()` on start): `server/src/index.js`
runs `CREATE TABLE IF NOT EXISTS schema_migrations` at startup, which PostgreSQL refuses for a role
without CREATE on the schema, even when the table exists. The runtime roles therefore get
`search_path = api_shim, public`, where `api_shim.schema_migrations` is a read-only view of
`public.schema_migrations`: the statement becomes a no-op and the API sees every migration as applied.
The runtime role can create objects only in that otherwise empty schema. Remove it once the server has a
switch (e.g. `MIGRATE_ON_START=false`):
`DROP SCHEMA api_shim CASCADE; ALTER ROLE nirantar_api IN DATABASE nirantar RESET search_path;` (and the staging pair).
Extensions in `nirantar` and `template1`: pg_trgm, citext, unaccent, pgcrypto, pg_stat_statements.

### SSH access

- `ssh -i ~/.ssh/nirantar_vps_ed25519 deploy@189.72.185.30` -- normal admin user, passwordless sudo, in `docker` group.
- `root@` over SSH is off once `harden.sh sshd` has run (`PermitRootLogin no`, `MaxAuthTries 3`): sign in as `deploy`
  and use sudo; pass `-o IdentitiesOnly=yes`. Rollback and console access: header of `harden.sh`.
- Password and keyboard-interactive logins are off (`/etc/ssh/sshd_config.d/00-nirantar-hardening.conf`,
  which sorts before cloud-init's `50-cloud-init.conf`; sshd uses the first value it sees).
- If locked out: Hostinger hPanel -> VPS -> Browser terminal / recovery console.
- If you get banned by fail2ban: from another IP or the console, `fail2ban-client set sshd unbanip <ip>`.

### Why no PgBouncer (yet)

`max_connections = 200`; the API is one long-running Node process with a `pg` pool
(`PG_POOL_MAX=20`). Even with an API + a worker + a few admin sessions we stay far below
200, and a pooler would add a hop plus transaction-pooling caveats (no session state,
prepared statements need care). Add PgBouncer (transaction mode) when either: several API
replicas/workers push total pool size past ~120, or something opens a connection per request
(serverless-style jobs). It would sit on the `backend` network; the API's `DATABASE_URL`
would point to it instead of `postgres:5432`.

### Docker vs ufw

Docker publishes ports with its own iptables rules, **bypassing ufw**. Only Caddy publishes
public ports. Postgres is published as `127.0.0.1:5432:5432` -- never change that to
`5432:5432`. To reach Postgres from your PC use an SSH tunnel:
`ssh -i ~/.ssh/nirantar_vps_ed25519 -L 5432:127.0.0.1:5432 deploy@189.72.185.30`.

## Secrets (paths only -- never in git)

All root-owned, mode 600, directory `/etc/nirantar` mode 700. Created by `init-secrets.sh`
(only missing files / keys are added; it never overwrites or prints them).

| File | Contents |
|---|---|
| `/etc/nirantar/postgres.env` | `POSTGRES_PASSWORD` (superuser), `APP_DB_PASSWORD` (owner role `nirantar`) |
| `/etc/nirantar/db-roles.env` | `API_DB_PASSWORD`, `STAGING_OWNER_DB_PASSWORD`, `STAGING_API_DB_PASSWORD` |
| `/etc/nirantar/api.env` | production api + worker: `DATABASE_URL` (runtime role), `FIREBASE_PROJECT_ID=nirantarcrm`, `STREAM_SECRET`, `METRICS_TOKEN`, `CORS_ORIGINS`, `CREDENTIALS_KEY` (encrypts the Twilio secrets in PostgreSQL; losing it means re-loading them), `PUBLIC_BASE_URL`, ... (server/.env.example) |
| `/etc/nirantar/migrate.env` | `DATABASE_URL` with the owner role (migrations only) |
| `/etc/nirantar/staging-api.env`, `staging-migrate.env` | the same for staging (`PORT=8081`, its own `STREAM_SECRET`) |
| `/etc/nirantar/backup.env` | `RCLONE_REMOTE`, `KEEP_DAILY`, `KEEP_WEEKLY`, `REMOTE_KEEP_DAYS` |
| `/etc/nirantar/health.env` (optional) | `PUSH_URL` for an external push monitor |
| `/root/.config/rclone/rclone.conf` (when configured) | off-server storage credentials |

Read one: `sudo cat /etc/nirantar/api.env`. Changing `APP_DB_PASSWORD` later needs
`ALTER ROLE nirantar PASSWORD '...'` too (the initdb script only runs on an empty data dir;
re-run it with `docker compose exec postgres bash /docker-entrypoint-initdb.d/10-nirantar.sh`).

## Files here

| File | Purpose |
|---|---|
| `harden.sh` | idempotent host hardening: `user`, `system`, `sshd` steps |
| `docker-compose.yml` | production: postgres, api, worker, migrate (one-shot), caddy |
| `staging/docker-compose.yml` | staging project `nirantar-staging`: staging-api, staging-worker, staging-migrate; staging-postgres (profile `ownpg`, capped) once moved |
| `staging/staging-db.sh` | staging database in its own container (`move` / `back` / `drop-old`), staging on demand (`pause` / `resume`); docs/vps/STAGING.md |
| `postgres/postgresql.conf`, `postgres/initdb/10-nirantar.sh` | DB tuning; role/db/extensions on first start |
| `postgres/roles.sh` | roles, staging DB, grants, `api_shim` (idempotent) |
| `caddy/Caddyfile` | HTTPS site: `/api/*`, `/staging/api/*`, `/healthz`, the web app |
| `www/index.html` | placeholder page (before the first web release) |
| `init-secrets.sh` | generate missing `/etc/nirantar/*.env` files / keys |
| `install.sh` | (on VPS) secrets, dirs, systemd units, logrotate, postgres + caddy up, roles, caddy reload |
| `rollout.sh` | (on VPS) build image / web, migrate, rolling api restart with rollback, prune, status |
| `push.sh` | (on PC) copy this folder to the VPS and run `install.sh` |
| `release.sh` | (on PC) one-command release: push + build + migrate + rollout (+ web) |
| `backup.sh`, `restore.sh` | backups and restores |
| `health.sh`, `systemd/*` | health check and timers |

## Updating the box

From the repo on your PC (Git Bash): `deploy/vps/push.sh` (default `deploy@189.72.185.30`).
It is safe to re-run; secrets and the VPS's `.env` files (image tags) are kept, and the api/worker
containers are not restarted (releases do that).
Re-apply host hardening: `sudo /opt/nirantar/deploy/harden.sh system` (and `sshd`).

## Releases (API, worker, web app)

From the repo on the PC (Git Bash); only committed code is shipped (`git archive HEAD`):

```
deploy/vps/release.sh                 # production: infra push + API image + web build + migrate + rollout
deploy/vps/release.sh --staging       # staging API only
deploy/vps/release.sh --tag <tag>     # promote an image / web build already on the VPS (e.g. what staging runs)
deploy/vps/release.sh --no-web | --no-api | --no-push
deploy/vps/release.sh --rollback [--staging]
deploy/vps/release.sh --status
deploy/vps/release.sh --force-untested   # EMERGENCY ONLY: ship although CI did not pass (logged, see below)
```

**Release gate** ([docs/vps/RELEASE_GATE.md](../../docs/vps/RELEASE_GATE.md)): a release (and `--tag`) is refused
unless the GitHub "CI" workflow concluded `success` for exactly the commit being shipped (`deploy/vps/ci-gate.sh`).
Push, wait for CI to go green, then release. `--force-untested` ships anyway with a loud warning and an
`UNTESTED-release` line in `/var/lib/nirantar/releases.log`. `--rollback` / `--status` are never gated.

What happens (`rollout.sh` on the VPS, as root):

1. Tag `YYYYMMDD-HHMM-<sha8>` (UTC). `server/` is streamed over SSH into `docker build` on the VPS
   (`nirantar-api:<tag>`; no registry, no GitHub key on the box). The web app source (repo minus
   server/, tests/, docs/, deploy/, migration/) is built on the VPS in a throwaway `node:22` container
   with `VITE_APP_HOSTS=<site>` (so the app treats this host as its own, not as a customer's custom
   domain) and `VITE_BUILD_ID=<tag>`; `VITE_CONTACTS_BACKEND` stays at its default (Firestore).
2. `docker compose run --rm migrate` as the owner role, then `postgres/roles.sh` (grants for new tables).
   A failed migration stops the release before anything else changes.
3. A new api container is started next to the running one (`--scale api=2 --no-recreate`); both
   answer `api:8080` while the new one warms up. When it is `healthy` the old one gets SIGTERM (15 s
   grace) and is removed. Caddy retries a failed dial for up to 5 s (`lb_try_duration`), so a release
   drops no plain requests (measured: 319/319 OK during a rollout); open SSE streams reconnect.
4. `https://<site>/api/healthz` is checked through Caddy, then the worker is recreated and must stay up.
5. Any failure in 3-4: the new container is removed or the previous tag is rolled out again
   (automatic). The history is in `/var/lib/nirantar/releases.log`.
6. Web: `/opt/nirantar/web/current` is switched atomically to the new build, then `/`, `/app.html`,
   `/contacts`, `/login` must answer 200, otherwise the symlink goes back.
7. Prune: the 3 newest api images and web builds are kept (plus whatever prod / staging run).

Migrations must be backward compatible with the previous API version (a rollback does not undo them).
`docker compose` commands for api/worker read the tag from `/opt/nirantar/deploy/.env` (`API_TAG`)
and `/opt/nirantar/deploy/staging/.env` (`STAGING_API_TAG`). `push.sh` never copies `.env` files.

### Routing (Caddyfile)

| Path | Goes to |
|---|---|
| `/api/*` | `api:8080` with `/api` stripped (`/api/healthz` -> `/healthz`, `/api/v1/...` -> `/v1/...`), `flush_interval -1` |
| `/staging/api/*` | `staging-api:8081`, prefix stripped, same options |
| `/webhooks/*` | `api:8080` **unchanged** (Twilio webhooks, `server/src/conversations/webhooks.js`). Not stripped: Twilio signs the exact public URL and the API checks `X-Twilio-Signature` against `PUBLIC_BASE_URL` + the path. Idle until a sub-account's numbers are repointed ([docs/vps/CONVERSATIONS.md](../../docs/vps/CONVERSATIONS.md)) |
| `/staging/webhooks/*` | `staging-api:8081` with `/staging` stripped (staging `PUBLIC_BASE_URL=https://<site>/staging`) |
| `/api/metrics`, `/staging/api/metrics` | 404 (internal only: backend network / `docker compose exec`) |
| `/s/*` | `api:8080` unchanged: published funnels / websites rendered with their SEO tags (`server/src/sites/public.js`) |
| any other host (`https://` catch-all) | customers' own site domains: on-demand TLS only for hosts `GET /sitesPublic/domain-check` accepts (verified site domains); web-release files served, other paths -> `api:8080/sites-host/...` ([docs/vps/SITES.md](../../docs/vps/SITES.md)) |
| `/healthz` | Caddy itself |
| everything else | the web app: `/` -> `index.html` (the prerendered home page), existing file or cleanUrls (`/pricing` -> `pricing.html`), app prefixes and extension-less paths -> `/app.html`, missing files with an extension -> `/404.html` |

Responses are compressed only for text / JSON / JS / CSS / SVG content types, never
`text/event-stream`, so SSE is not buffered (verified: events sent 1 s apart arrive 1 s apart through
Caddy). Cache headers follow firebase.json: `/assets/*` 1 year immutable, media 7 days, `/widget/*`
5 min, robots/sitemap 1 h, everything else (HTML, `app.html`, `sw.js`, manifest) `no-cache`. The whole
host sends `X-Robots-Tag: noindex` (it is a technical address, not the public site).

### Staging

- Compose project `nirantar-staging`, files in `/opt/nirantar/deploy/staging`, services `staging-api`
  (port 8081), `staging-worker`, `staging-migrate`, `staging-postgres` (own capped PostgreSQL, profile `ownpg`).
- Networks (docs/vps/STAGING.md section 6): staging is never on production's `backend` / `web`. It uses
  `stagingdb` (internal, its postgres), `nirantar_staging_web` (internal, made by the production project, shared with
  Caddy only) and `stagingout` (its own way out to the internet). No staging container can reach production's
  postgres, api or worker. `server/test/staging-network.test.js` fails if a staging service joins `backend` / `web`;
  health.sh warns (`staging-net`) if a running one does.
- Database `nirantar_staging` in `staging-postgres` (after `staging/staging-db.sh move`), roles `nirantar_staging` (owner) /
  `nirantar_staging_api` (runtime), its own `STREAM_SECRET`; `CORS_ORIGINS` also allows
  `http://localhost:5173` so a local `npm run dev` can use `VITE_CRM_API_URL=https://<site>/staging/api`.
- URL: `https://srv2214325.hstgr.cloud/staging/api/healthz`. No staging web app (the front end has no
  base-path support); test the API from a local dev build.
- Not in the nightly backup once moved (backup.sh dumps production's postgres only): staging is rebuilt from a
  fresh copy or seed if it is lost.

### Rolling back

- **API**: `deploy/vps/release.sh --rollback` (or `--staging --rollback`) redeploys the tag that was live
  before; `release.sh --tag <older-tag> --no-web` for any image still on the box (`--status` lists them).
- **Web**: `release.sh --tag <older-tag> --no-api` (if that build is still kept), or on the VPS
  `sudo ln -sfn releases/<tag> /opt/nirantar/web/current`.
- **Infra config** (compose, Caddyfile, postgresql.conf): `git revert`/checkout the previous
  commit locally, then `deploy/vps/push.sh`. Postgres config changes need
  `sudo docker compose restart postgres` (a few seconds of downtime).
- **Schema / data**: migrations should be forward-only and backward compatible with the
  previous API version. If a migration damaged data, restore (below).
- Before risky changes take an on-demand backup: `sudo systemctl start nirantar-backup`.

### Known limits right now

- Authenticated API calls that need the caller's profile (everything under `/v1/accounts/...`) answer
  500 ("Could not load the default credentials"): `server/src/auth/firebase.js` still reads Users /
  SubAccount / TenantLock from Firestore with application-default credentials, and DECISIONS.md #8 rules
  out a service account. The tenancy tables must move into Postgres (server work) before the API can
  serve the app. ID-token verification itself needs only `FIREBASE_PROJECT_ID`.
- Google sign-in (popup / redirect) on `srv2214325.hstgr.cloud` fails until the owner adds that domain
  in Firebase console > Authentication > Settings > Authorized domains (deliberately not done from here).
  Email/password sign-in and phone OTP go to Firebase Auth / callable Functions directly and do not
  depend on that list.
- Gmail / Outlook mailbox and calendar OAuth connect flows return only to origins the Cloud Functions
  allow (`APP_ALLOWED_ORIGINS`), so they do not work from this host yet.
- Firebase-Hosting-only paths (`/webhooks/*`, `/auth/otp/*`, `/oauth/*`, `/api/sitesPublic`,
  `/api/submitForm`, server-rendered `/s/*`) are Cloud Functions rewrites on the Firebase domain; here
  `/api/*` is the VPS API and the others fall through to the app.

## Backups

`backup.sh` (nightly 02:30 IST via `nirantar-backup.timer`, `Persistent=true` so a missed run
happens at boot):

- `pg_dump -Fc -Z zstd:6` of every non-template DB except `postgres`, plus
  `pg_dumpall --globals-only` (roles) as `globals.sql.gz`; each dump is verified with
  `pg_restore --list`, and a `SHA256SUMS` file is written.
- Files: `/srv/nirantar/files` (production + staging Media Storage, uploads, the Storage mirror) as
  `files.tar.gz` in the same set (one tar per run, owners / modes kept, checked with `tar -t`, in `SHA256SUMS`),
  so it rotates with the dumps. A file changed during the run (an upload) does not fail the backup.
- Layout: `/srv/nirantar/backups/daily/YYYYMMDD-HHMM/`; Sunday's set is hard-linked into
  `weekly/`. Keeps 14 daily + 8 weekly (`KEEP_DAILY`, `KEEP_WEEKLY` in `backup.env`).
- Status line in `/var/lib/nirantar/backup.last` (checked by `health.sh`; CRIT if > 26 h old).
- Logs: `journalctl -u nirantar-backup`.

### Off-server copy (owner to decide -- currently NOT configured)

Backups on the same disk do not survive losing the VPS. Pick one remote, create a bucket and a
key that can only write to it, then on the VPS:

```
sudo rclone config            # creates /root/.config/rclone/rclone.conf
sudo nano /etc/nirantar/backup.env   # RCLONE_REMOTE=<remote>:<bucket>/pg
sudo systemctl start nirantar-backup && sudo cat /var/lib/nirantar/backup.last   # shows offsite=<remote>
```

| Option | Notes |
|---|---|
| **AWS S3** (`ap-south-1` Mumbai) | Owner already has an AWS account (SES). Make a dedicated IAM user with `s3:PutObject`/`ListBucket`/`GetObject`/`DeleteObject` on one bucket; enable bucket versioning + a lifecycle rule. ~USD 0.025/GB-month. rclone type `s3`, provider `AWS`. |
| **Cloudflare R2** | No egress fees, 10 GB free; S3-compatible (rclone `s3`, provider `Cloudflare`). |
| **Backblaze B2** | Cheapest storage (~USD 0.006/GB-month), application keys scoped to one bucket, object lock available. rclone type `b2`. |

`rclone copy` is used (never `sync`), so a wiped local disk cannot delete remote copies;
remote files older than `REMOTE_KEEP_DAYS` (90) are pruned. Prefer a bucket with versioning or
object lock so a compromised VPS cannot destroy old backups.

## Restore

`restore.sh` verifies checksums first and never touches the live DB by itself.

- **Test restore** (scratch DB, compare exact row counts with live, then drop it):
  `sudo /opt/nirantar/deploy/restore.sh test [SET_DIR]`
- **Files test restore** (unpack `files.tar.gz` into a scratch dir, compare paths / sizes / owners / modes /
  sha256 with the live `/srv/nirantar/files`, remove it): `sudo /opt/nirantar/deploy/restore.sh files-test [SET_DIR]`
  (`restore.sh test` runs it too when the set has the tarball).
- **Restore files into a new directory**: `sudo /opt/nirantar/deploy/restore.sh files <set> /srv/nirantar/files-restored`,
  then with api + worker stopped swap the directories by hand (`mv files files-old && mv files-restored/files files`).
- **Restore into a new database** (inspect / copy rows back selectively):
  `sudo /opt/nirantar/deploy/restore.sh into /srv/nirantar/backups/daily/<set> nirantar nirantar_restored`
- **Replace the live database** (downtime; deliberate manual steps):
  ```
  cd /opt/nirantar/deploy
  sudo systemctl start nirantar-backup                         # safety copy of the current state
  sudo docker compose stop api worker
  sudo ./restore.sh into /srv/nirantar/backups/daily/<set> nirantar nirantar_new
  sudo docker compose exec postgres psql -U postgres -c "ALTER DATABASE nirantar RENAME TO nirantar_old"
  sudo docker compose exec postgres psql -U postgres -c "ALTER DATABASE nirantar_new RENAME TO nirantar"
  sudo docker compose exec postgres psql -U postgres -d nirantar -c "REASSIGN OWNED BY postgres TO nirantar"
  sudo docker compose exec postgres psql -U postgres -c "ALTER DATABASE nirantar OWNER TO nirantar"
  sudo docker compose start api worker
  # when happy: DROP DATABASE nirantar_old
  ```
  (`REASSIGN OWNED BY postgres` in that DB moves the restored objects to the app role;
  extensions stay usable.) Roles can be recreated from `globals.sql.gz` on a new server:
  `zcat globals.sql.gz | docker compose exec -T postgres psql -U postgres`.
- **From the off-server copy** (Google Drive, encrypted): `sudo rclone copy gdrive-crypt:daily/<set> /srv/nirantar/backups/daily/<set>` then as above. Full steps: `docs/vps/RECOVERY_RUNBOOK.md`.

Test restore recorded 2026-11-29: 200,000-row contacts table (citext + trigram GIN index) +
50,000-row notes table -> 9.9 MB dump, restored in 5 s, row counts identical, all extensions
present. Run `restore.sh test` monthly.
Test restore 2026-11-29 (with files): found that pg_restore's empty search_path broke the generated columns that call
`crm_digits` / `crm_tag_key` through another helper; fixed by `server/migrations/311_restore_safe_functions.sql`.

## SES events (bounces, complaints, deliveries)

SES publishes what happened to each email to an SNS topic; SNS POSTs it to the API (`POST /hooks/ses-events`,
`server/src/email/publicRoutes.js`: SNS signature, topic allowlist, account check, subscription confirmation), which
updates the send log, recipient rows, counters, contact DND and the suppression list. The Firebase version has its own
set / topic (`nirantar-crm-events` / `nirantar-ses-events`); the VPS never uses them.

Set up (account 762399037917, region ap-southeast-2; done 2026-11-29 with the AWS CLI profile `nirantar`):

| | Production | Staging |
|---|---|---|
| Configuration set | `nirantar-vps-events` | `nirantar-vps-events-staging` |
| Event destination | `sns-nirantar-vps-events`: SEND, REJECT, BOUNCE, COMPLAINT, DELIVERY, DELIVERY_DELAY, RENDERING_FAILURE (opens / clicks come from the API's own pixel / redirect) | same, `sns-nirantar-vps-events-staging` |
| SNS topic | `arn:aws:sns:ap-southeast-2:762399037917:nirantar-vps-events` | `...:nirantar-vps-events-staging` |
| Topic policy | `ses.amazonaws.com` may publish, only with `AWS:SourceAccount` = the account and `AWS:SourceArn` = that configuration set | same |
| Subscription (HTTPS) | `https://srv2214325.hstgr.cloud/api/hooks/ses-events` | `https://srv2214325.hstgr.cloud/staging/api/hooks/ses-events` |
| Env | `/etc/nirantar/api.env`: `SES_CONFIGURATION_SET=nirantar-vps-events`, `SES_SNS_TOPIC_ARNS=<topic arn>` | `/etc/nirantar/staging-api.env`: the staging pair |

Owner steps to redo it (console or CLI):

1. SNS > Topics > Create topic (Standard) `nirantar-vps-events`; access policy: allow `ses.amazonaws.com`
   `SNS:Publish` with the two conditions above.
2. SES > Configuration sets > Create `nirantar-vps-events`; Event destinations > Add: the event types above,
   destination Amazon SNS, the topic.
3. On the VPS: `SES_CONFIGURATION_SET` and `SES_SNS_TOPIC_ARNS` in `/etc/nirantar/api.env` (comma-separated ARNs),
   then a release (or `docker compose up -d --force-recreate api worker`): the API must know the topic **before**
   the subscription, because it confirms only allowlisted topics.
4. SNS > the topic > Create subscription: protocol HTTPS, the endpoint above (raw message delivery off). The API
   confirms it by itself within seconds (status "Confirmed"; `aws sns list-subscriptions-by-topic`).
5. Check: send one email (SES is in the sandbox: only verified recipients) and look for its events:
   `sudo docker compose exec postgres psql -U postgres -d nirantar -c "SELECT kind, outcome, received_at FROM email_events ORDER BY received_at DESC LIMIT 5"`.

## Monitoring

`health.sh` every 5 min (`nirantar-health.timer`): disk (WARN 80 %, CRIT 90 %), RAM available,
load, Postgres up + connection count, container state/health, HTTPS `/healthz` via Caddy,
`/api/healthz` (CRIT unless 200), `/staging/api/healthz` (WARN), `/` (web), api / worker / staging containers, certificate days left, last backup age, ufw/fail2ban/ssh. One line per run in
`/var/log/nirantar/health.log` (weekly logrotate); full output in `journalctl -u nirantar-health`;
CRIT makes the unit fail (`systemctl --failed`). Run by hand: `sudo /opt/nirantar/deploy/health.sh`.

Optional alerting (nothing configured yet):
- **External uptime monitor** (recommended, free): UptimeRobot / Better Stack / healthchecks.io
  checking `https://srv2214325.hstgr.cloud/healthz` from outside -- catches the whole VPS being down.
- **Push / dead-man switch**: create a healthchecks.io check or an Uptime Kuma "Push" monitor and
  put its URL in `/etc/nirantar/health.env` as `PUSH_URL=...`; `health.sh` pings it only when all
  checks are OK, so silence = alert.
- **Uptime Kuma self-hosted**: possible as another compose service behind Caddy, but a monitor on
  the same box cannot report the box being down; prefer an external one.

## Useful commands

```
cd /opt/nirantar/deploy
sudo docker compose ps
sudo docker compose logs -f --tail=100 caddy
sudo docker compose logs -f --tail=100 api worker
sudo /opt/nirantar/deploy/rollout.sh status
(cd staging && sudo docker compose ps)
sudo docker compose exec postgres psql -U postgres -d nirantar
sudo systemctl list-timers 'nirantar-*'
sudo fail2ban-client status sshd
sudo ufw status verbose
```

## Owner decisions pending

1. Off-server backup storage (S3 Mumbai / R2 / B2) -- see above.
2. Domain: currently `srv2214325.hstgr.cloud`. For an own domain, point an A (and AAAA
   `2a02:4780:63:125c::1`) record at the VPS and set `SITE_ADDRESS=crm.example.com` in
   `/opt/nirantar/deploy/.env` (or edit the Caddyfile); Caddy fetches the cert automatically.
3. Optional ACME email in the Caddyfile global block (certificate expiry notices).
4. Optional huge pages for Postgres (`vm.nr_hugepages` ~ 2200); currently `huge_pages=try` -> off.
