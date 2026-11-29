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
| API | container `nirantar-api-1` | placeholder until the real API is deployed (see below) |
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

Databases: `nirantar` (owner role `nirantar`, the app role) and `postgres` (superuser `postgres`).
Extensions in `nirantar` and `template1`: pg_trgm, citext, unaccent, pgcrypto, pg_stat_statements.

### SSH access

- `ssh -i ~/.ssh/nirantar_vps_ed25519 deploy@189.72.185.30` -- normal admin user, passwordless sudo, in `docker` group.
- `root@` with the same key still works (backup path; `PermitRootLogin prohibit-password`).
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
(only if missing; it never overwrites or prints them).

| File | Contents |
|---|---|
| `/etc/nirantar/postgres.env` | `POSTGRES_PASSWORD` (superuser), `APP_DB_PASSWORD` (role `nirantar`) |
| `/etc/nirantar/api.env` | env for the API container: `DATABASE_URL`, `PORT`, `CORS_ORIGINS`, ... |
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
| `docker-compose.yml` | postgres + api (placeholder) + caddy |
| `api.override.example.yml` | template for `docker-compose.override.yml` to deploy the real API |
| `postgres/postgresql.conf`, `postgres/initdb/10-nirantar.sh` | DB tuning; role/db/extensions on first start |
| `caddy/Caddyfile`, `www/index.html` | HTTPS site, `/api/*` -> `api:8080`, `/healthz`, placeholder page |
| `init-secrets.sh` | generate `/etc/nirantar/*.env` if missing |
| `install.sh` | (on VPS) secrets, dirs, systemd units, logrotate, `docker compose up -d` |
| `push.sh` | (on PC) copy this folder to the VPS and run `install.sh` |
| `backup.sh`, `restore.sh` | backups and restores |
| `health.sh`, `systemd/*` | health check and timers |

## Updating the box

From the repo on your PC (Git Bash): `deploy/vps/push.sh` (or `deploy/vps/push.sh deploy@189.72.185.30`).
It is safe to re-run; secrets and the VPS's own `docker-compose.override.yml` are kept.
Re-apply host hardening: `sudo /opt/nirantar/deploy/harden.sh system` (and `sshd`).

## Deploying the API

The API (`server/` in this repo, Node >= 22, Fastify) must listen on `0.0.0.0:8080` and read
its settings from env (`/etc/nirantar/api.env` is injected). Caddy forwards `/api/*`
**unchanged** (the API sees `/api/...`); switch `handle` to `handle_path` in the Caddyfile to
strip the prefix. `health.sh` probes `/api/health` (404 is tolerated until it exists).

1. Get the code on the VPS, e.g. a read-only GitHub deploy key for `nirantar-crm-vps`:
   `sudo git clone git@github.com:Sagar3039/nirantar-crm-vps.git /opt/nirantar/src`
   (or build an image in CI and push to GHCR, then use option B in the example file).
2. Add `server/Dockerfile` (e.g. `node:22-slim`, `npm ci --omit=dev`, `CMD ["node","src/index.js"]`).
3. `sudo cp /opt/nirantar/deploy/api.override.example.yml /opt/nirantar/deploy/docker-compose.override.yml`
4. Migrations: `cd /opt/nirantar/deploy && sudo docker compose run --rm api node src/db/migrate.js`
5. `sudo docker compose up -d --build api` and check `curl https://srv2214325.hstgr.cloud/api/health`.

### Rolling back

- **API**: tag every image (`nirantar-api:<git-sha>` or GHCR tag). To roll back, set the previous
  tag in `docker-compose.override.yml` and `sudo docker compose up -d api`. For a build-on-VPS
  setup: `git -C /opt/nirantar/src checkout <previous-sha>` then `docker compose up -d --build api`.
  Removing `docker-compose.override.yml` brings back the placeholder.
- **Infra config** (compose, Caddyfile, postgresql.conf): `git revert`/checkout the previous
  commit locally, then `deploy/vps/push.sh`. Postgres config changes need
  `sudo docker compose restart postgres` (a few seconds of downtime).
- **Schema / data**: migrations should be forward-only and backward compatible with the
  previous API version. If a migration damaged data, restore (below).
- Before risky changes take an on-demand backup: `sudo systemctl start nirantar-backup`.

## Backups

`backup.sh` (nightly 02:30 IST via `nirantar-backup.timer`, `Persistent=true` so a missed run
happens at boot):

- `pg_dump -Fc -Z zstd:6` of every non-template DB except `postgres`, plus
  `pg_dumpall --globals-only` (roles) as `globals.sql.gz`; each dump is verified with
  `pg_restore --list`, and a `SHA256SUMS` file is written.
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
- **Restore into a new database** (inspect / copy rows back selectively):
  `sudo /opt/nirantar/deploy/restore.sh into /srv/nirantar/backups/daily/<set> nirantar nirantar_restored`
- **Replace the live database** (downtime; deliberate manual steps):
  ```
  cd /opt/nirantar/deploy
  sudo systemctl start nirantar-backup                         # safety copy of the current state
  sudo docker compose stop api
  sudo ./restore.sh into /srv/nirantar/backups/daily/<set> nirantar nirantar_new
  sudo docker compose exec postgres psql -U postgres -c "ALTER DATABASE nirantar RENAME TO nirantar_old"
  sudo docker compose exec postgres psql -U postgres -c "ALTER DATABASE nirantar_new RENAME TO nirantar"
  sudo docker compose exec postgres psql -U postgres -d nirantar -c "REASSIGN OWNED BY postgres TO nirantar"
  sudo docker compose exec postgres psql -U postgres -c "ALTER DATABASE nirantar OWNER TO nirantar"
  sudo docker compose start api
  # when happy: DROP DATABASE nirantar_old
  ```
  (`REASSIGN OWNED BY postgres` in that DB moves the restored objects to the app role;
  extensions stay usable.) Roles can be recreated from `globals.sql.gz` on a new server:
  `zcat globals.sql.gz | docker compose exec -T postgres psql -U postgres`.
- **From the off-server copy**: `sudo rclone copy <remote>:<bucket>/pg/daily/<set> /srv/nirantar/backups/daily/<set>` then as above.

Test restore recorded 2026-11-29: 200,000-row contacts table (citext + trigram GIN index) +
50,000-row notes table -> 9.9 MB dump, restored in 5 s, row counts identical, all extensions
present. Run `restore.sh test` monthly.

## Monitoring

`health.sh` every 5 min (`nirantar-health.timer`): disk (WARN 80 %, CRIT 90 %), RAM available,
load, Postgres up + connection count, container state/health, HTTPS `/healthz` via Caddy,
`/api/health`, certificate days left, last backup age, ufw/fail2ban/ssh. One line per run in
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
