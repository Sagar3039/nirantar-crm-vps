# Staging off production's PostgreSQL

Status: plan written and the free parts built (branch `health/staging-plan`). Nothing has been changed on the VPS.
Numbers: read-only checks on 2026-12-06 and the performance agent's baseline (`pg_stat_statements` since 2026-11-29).

## 1. Why

| Measure | Production `nirantar` | Staging `nirantar_staging` |
|---|---|---|
| Query time, 7 days (`pg_stat_statements`) | 4,087 s | **3,513 s (46 % of the cluster)** |
| Blocks read from disk (`pg_stat_database`) | 0.36 M | **1.16 M (3.2x production)** |
| Size | 3.77 GB | 2.60 GB |
| Contacts | | 405,792 in 8 sub-accounts |
| Requests (Caddy, ~26 h) | ~10,000 | 84 |
| RAM of api + worker | 135 MB | 114 MB |

Staging is almost idle, but when it is used (load tests, page suites) it reads 2.6 GB through the same 4 GB of
`shared_buffers` and page cache as production and pushes production's tables out. That is what moves the RAM limit
in the capacity forecast to ~Feb 2027. With staging gone from the cluster, production has room for ~950k more
contacts instead of ~600k (performance baseline, section 6), roughly two more months.

**Privacy finding (for the lead / security lane):** staging holds copies of real customer sub-accounts:
`jV8RzAL7B9AZfEBAoIOx` 166,570 contacts, FranNest `QbJGv6Nt5zXrHbSt4phT` 159,848, `cbgLomtwgGL9bdrQLtyu` 78,701.
Any of the options below should also replace those with the Testing sub-account plus synthetic contacts. `move`
copies the database as it is; replacing the data is a separate decision.

## 2. Options and cost

| | A. Separate small VPS | B. Staging only while in use | C. Own Postgres container, hard limits (same VPS) |
|---|---|---|---|
| Money | Hostinger KVM 1 (1 vCPU / 4 GB / 50 GB): about Rs 599 a month for the first term (24 months paid up front, about Rs 14,400) then about Rs 999 a month at renewal, plus 18 % GST. Confirm the price at checkout | Rs 0 | Rs 0 |
| Owner action | Buy the VPS; DNS or a tunnel | None | None |
| Isolation | Full: CPU, RAM, disk I/O, a crash or a bad migration | Only while paused; the 2.6 GB still competes whenever staging runs, and that is exactly when it hurts | RAM **including page cache** capped at 1 GB (cgroup v2, checked on the VPS), CPU capped at 1.5 of 4 cores, own `shared_buffers` (256 MB). Disk I/O still shared |
| Work | 1-2 days: harden the box, Docker, ship each image there (`docker save | ssh docker load`), Caddy upstream over the internet (TLS or WireGuard), secrets, health checks and alerts for a second server | Small (built: `pause` / `resume`) | Built on this branch: one command, ~5-10 min of staging downtime, one command back |
| Load tests | On 1 vCPU, not production-shaped either | Same as today | Inside a 1.5 CPU / 1 GB box: measure the app, not the server |
| Running cost | A second server to patch and watch | None | None |

## 3. Recommendation

**C now, with B on top; A only later.**

- C removes the problem that matters. Staging can no longer evict production's cache or take more than 1.5 cores,
  and its query time leaves production's statistics. It costs nothing and needs no owner action. It can be undone
  with one command.
- B goes on top for free. `staging-db.sh pause` while nobody uses staging, `resume` before tests: 0 RAM and 0 CPU in
  between.
- A is worth it only when staging must run production-shaped load tests, or at the KVM 8 move. Then staging could
  keep the old KVM 4 instead of a new KVM 1.

## 4. What is built (branch `health/staging-plan`)

| File | What |
|---|---|
| `deploy/vps/staging/docker-compose.yml` | Service `staging-postgres` (`postgres:17`, profile `ownpg` so a plain `up` never starts it, `mem_limit` / `memswap_limit` 1g, `cpus` 1.5, `pids_limit` 200, data `/srv/nirantar/pg-staging/data`, journald tag). It sits on a new internal network `stagingdb` only: not on `backend`, no host port. The staging api / worker / migrate also join `stagingdb` |
| `deploy/vps/staging/postgresql.conf` | 256 MB `shared_buffers`, 40 connections, `wal_level = minimal`, no archive, `synchronous_commit = off`, `pg_stat_statements` |
| `deploy/vps/staging/staging-db.sh` | `status`, `move`, `back`, `drop-old --yes`, `pause`, `resume` (header of the file) |
| `deploy/vps/postgres/roles.sh` | Once `/etc/nirantar/staging-own-pg` exists, the staging roles, database, grants and leakproof settings go to `staging-postgres`, and production's cluster is never given `nirantar_staging` again. Unchanged behaviour until then |
| `deploy/vps/health.sh` | Checks `staging-postgres` and staging's queues in it once moved. While paused it reports "staging paused" (OK), not a WARN |
| `server/test/staging-db.test.js` | Runs the real scripts against a stand-in `docker`: order of the move, copy check, every refusal, `back`, `drop-old` guards, pause / resume, roles.sh routing, no password on a command line, compose caps |

What `move` does, in order:
1. Refuses if already moved, if staging is paused, or if either staging env file does not point at `postgres:5432/nirantar_staging`.
2. Stops staging-api and staging-worker.
3. Fingerprints the original: table count, migrations, contacts, activities, audit_entries.
4. Starts `staging-postgres`.
5. Creates the two roles and the database.
6. `pg_dump -Fc | pg_restore --exit-on-error` (owners kept), then `ANALYZE`.
7. Compares the fingerprint.
8. Runs `roles.sh` (passwords and grants).
9. Rewrites the host in `DATABASE_URL` of `staging-api.env` and `staging-migrate.env`, keeping `*.before-staging-postgres` copies (values are never printed).
10. Writes the marker and recreates staging-api / worker, then waits for healthy.

Any failure before step 9 leaves staging pointing at production's copy.

## 5. Runbook for the lead (staging only; production is not restarted)

Any time of day. Production is touched only by one `pg_dump` read of the staging database.

| Step | Command (on the VPS, as root) | Expect |
|---|---|---|
| 1 | Merge, then `deploy/vps/push.sh` from the PC | install.sh runs `config -q` on the staging compose; no container changes |
| 2 | `sudo /opt/nirantar/deploy/staging/staging-db.sh status` | "in production's postgres", staging running |
| 3 | `df -h /srv` | well over 6 GB free (172 GB today) |
| 4 | `sudo /opt/nirantar/deploy/staging/staging-db.sh move` | the fingerprint lines, then "done"; 5-10 min |
| 5 | `sudo /opt/nirantar/deploy/health.sh` | `container staging/staging-postgres running healthy`, `queues-stg` OK, `staging /staging/api/healthz 200` |
| 6 | `docker stats --no-stream \| grep staging` | staging-postgres at or under 1 GiB |
| 7 | Sign in to staging once (or `server/scripts/staging-token.mjs` + one API call) | data as before |
| 8 | 7 days later: `sudo .../staging-db.sh drop-old --yes` | the old 2.6 GB copy dropped from production's cluster |
| 9 | Optional, after 8, on production's postgres: `SELECT pg_stat_statements_reset();` | clean production-only statistics |

- **Rollback** (before step 8): `sudo .../staging-db.sh back`. Staging goes back to production's copy; anything written to staging since the move stays only in staging-postgres.
- **Pause staging when unused:** `staging-db.sh pause`. Run `staging-db.sh resume` before tests and **before `release.sh --staging`**, because the migration step needs the database up.
- **Release order:** this branch changes the staging compose file (a new network). The next `release.sh --staging` recreates the staging api / worker, which is normal for a staging release. `roles.sh` runs on every release and behaves as before until the marker exists.

## 6. Network isolation (branch `health/staging-isolation`)

Before this change, staging-api sat on production's `backend` and `web`, and staging-worker on `backend`. A staging
container could therefore open `api:8080`, the production worker's network and production's postgres port directly.
PR #4 fixed that by putting production's postgres on a staging network. That restarts production's database, and it
still leaves staging next to it. With staging's own postgres (section 4) staging needs nothing of production at all:

| Network | Kind | Who is on it |
|---|---|---|
| `nirantar-staging_stagingdb` | internal, staging project | staging-postgres, staging-api, staging-worker, staging-migrate |
| `nirantar_staging_web` | internal, made by the production project | Caddy, staging-api (Caddy proxies `/staging/api/*` to `staging-api:8081`) |
| `nirantar-staging_stagingout` | staging project | staging-api, staging-worker (the way out to Firebase keys, Twilio, SES) |

Production's postgres, api and worker are on none of them. Caddy is the only shared container, and it keeps its
internet access through `web`. Guards:
- `server/test/staging-network.test.js` fails if a staging service joins `backend` / `web` (directly, through the
  x-app anchor, or under another key name that maps to `nirantar_backend` / `nirantar_web`). It also fails if
  anything but Caddy joins `staging_web`.
- `health.sh` warns (`staging-net`) if a running staging container is on either production network.
- `staging-db.sh move` refuses until `nirantar_staging_web` exists. `back` refuses while staging is isolated, because
  it could not reach production's postgres. `resume` and `rollout.sh` refuse a staging start or release while the
  database is still in production's postgres.

### One-time switch (lead, quiet hour, ~15 minutes)

Checked against the live files on 2026-12-07 (`docker compose config --hash`): of production's containers, only
**caddy** changes, and **postgres, api and worker are not restarted**.

| Step | Command | What restarts, for how long |
|---|---|---|
| 1 | Merge, then `deploy/vps/push.sh` from the PC. install.sh runs `up -d --no-deps postgres caddy` | **caddy** is recreated with the new network: every site (CRM, API, staging, brand, help) answers nothing for **~1-2 s**; open live-update (SSE) connections reconnect by themselves. postgres: unchanged, not touched. Staging keeps running on the old networks. health.sh shows `WARN staging-net` until step 3 (expected) |
| 2 | `sudo /opt/nirantar/deploy/staging/staging-db.sh status` | nothing; expect "in production's postgres" |
| 3 | `sudo /opt/nirantar/deploy/staging/staging-db.sh move` | **staging only, ~5-10 min down**: staging-api and worker stop; staging-postgres starts (first start ~10 s); 2.6 GB copied; staging-api and worker recreated on the new networks. Production: one `pg_dump` read, no restart |
| 4 | `docker ps -q --filter label=com.docker.compose.project=nirantar-staging \| xargs docker inspect -f '{{.Name}} {{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'` | nothing; expect only `nirantar-staging_stagingdb`, `nirantar_staging_web`, `nirantar-staging_stagingout` |
| 5 | `docker exec $(docker ps -qf name=staging-api \| head -1) node -e "for (const u of ['http://api:8080/healthz','http://postgres:5432']) fetch(u).then(()=>console.log('REACHABLE',u)).catch(e=>console.log('blocked',u,e.cause?.code))"` | nothing; expect `blocked ... ENOTFOUND` twice |
| 6 | `curl -s -o /dev/null -w '%{http_code}\n' https://srv2214325.hstgr.cloud/staging/api/healthz` and `.../api/healthz`, then `sudo /opt/nirantar/deploy/health.sh` | nothing; 200, 200, `staging-net isolated`, `container staging/staging-postgres running healthy` |
| 7 | 7 days later: `staging-db.sh drop-old --yes` | nothing restarts; production's old 2.6 GB copy goes |

**If step 3 fails** it says what failed, and staging still points at production's copy. Fastest way back, with no
production restart: `docker start` the stopped staging containers. They are only stopped, not removed, and they keep
their old networks:
`docker start $(docker ps -aqf label=com.docker.compose.project=nirantar-staging -f status=exited)`.
Then `rm -rf /srv/nirantar/pg-staging/data` before trying again. To undo the whole branch: `git revert` it,
`push.sh` (caddy ~1-2 s again), then `staging-db.sh resume`.

Total production impact: one Caddy restart of ~1-2 s. Do not combine it with the PITR release, which restarts
postgres. Either order works.
