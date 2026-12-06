# Point-in-time recovery (roadmap task 1.2)

Today: one `pg_dump` a night (02:30 IST), so a lost server loses up to 24 hours. With this: every WAL segment goes to
Backblaze B2 within **5 minutes** (target: at most 15), plus a daily base backup, so the database can be rebuilt to any
moment of the last 8-14 days.

## Design

| Piece | Choice | Why |
|---|---|---|
| Tool | **wal-g v3.0.10** (one static binary, sha256-pinned) | Runs inside the stock `postgres:17` container through a read-only mount: no custom image. pgBackRest needs a package install in the image. Checked on the VPS 2026-12-06: the binary starts in `postgres:17`. |
| Storage | **Backblaze B2** (S3-compatible API) | $6/TB/month, first 10 GB free, egress free up to 3x stored. Google Drive (used for the nightly dumps) has no S3 API. |
| Encryption | client-side libsodium (`WALG_LIBSODIUM_KEY`) + zstd | B2 never sees plain data. The key is on the VPS (`/etc/nirantar/walg/walg.env`) and **must also be in the owner's password manager**. |
| RPO | `archive_timeout = 300` | A segment is closed and shipped after 5 min at most; the worker heartbeat writes every 30 s, so it always fires. |
| Base backups | daily 03:30 IST: full on Sunday, delta on other days (`WALG_DELTA_MAX_STEPS=6`) | `delete retain FULL 2` keeps two weekly chains: 8-14 days of PITR. |
| Restore drill | `walg.sh restore-test` | Scratch container, `archive_mode=off`, reports the last replayed transaction (= the real loss window) and row counts vs live, then removes everything. |
| Alarms | `health.sh` | CRIT: archiver failing, nothing archived for 20 min, base backup older than 50 h. Only once configured. |

### Size and cost (measured 2026-12-06)

* Cluster data: 6.3 GB (`nirantar` 3.8 GB + `nirantar_staging` ~2.5 GB); `pg_wal` 3.0 GB.
* WAL written: 25.7 GB in 7.3 days = **3.5 GB/day** (an import-heavy week). Already lz4-compressed in WAL; zstd on top
  gives roughly 1-1.5 GB/day in B2.
* Expected bucket: 2 full (~1.5-2 GB each) + deltas + 14 days of WAL = **20-30 GB = about $0.15/month**.
* Restore time: base fetch ~2-4 min at B2 speeds from Mumbai, replay of one day's WAL ~5-15 min.

### Files

* `deploy/vps/postgres/postgresql.conf`: `archive_mode = on`, `archive_command`, `archive_timeout = 300`.
* `deploy/vps/postgres/wal/`: `archive-wal.sh` (no-op until configured), `restore-wal.sh`, `walg-run.sh`.
* `deploy/vps/docker-compose.yml`: three read-only mounts into postgres.
* `deploy/vps/pitr/walg.sh`: `install | backup | status | restore-test [TIME] | restore-to DIR [TIME]`.
* `deploy/vps/systemd/nirantar-pitr-backup.{service,timer}`.
* Tests: `server/test/pitr-scripts.test.js`.

## Owner steps: Backblaze B2 bucket and key (about 10 minutes)

1. Open https://www.backblaze.com/sign-up/cloud-storage and create an account (B2 Cloud Storage). Choose the region
   **EU Central** if offered (any region works; remember which one).
2. Turn on two-factor sign-in: **Account > My Settings > Sign In Settings**.
3. **B2 Cloud Storage > Buckets > Create a Bucket**:
   * Bucket name: `inasuitcase-pg-wal` (if taken, add a suffix such as `-mum1` and tell the team lead the name).
   * Files in Bucket are: **Private**. Default Encryption: **Enable** (extra, on top of wal-g's own). Object Lock: **Disable**.
   * **Create a Bucket**. On the bucket's card note the **Endpoint**, e.g. `s3.eu-central-003.backblazeb2.com`: the
     region is the middle part, `eu-central-003`.
   * **Lifecycle Settings**: **Keep only the last version of the file**. Save.
4. **Application Keys > Add a New Application Key**:
   * Name: `inasuitcase-vps-walg`. Allow access to Bucket(s): **inasuitcase-pg-wal** only. Type of Access: **Read and Write**.
     Leave the rest empty. **Create New Key**.
   * The page shows **keyID** and **applicationKey** once. Keep the tab open for the next step.
5. On the VPS (an SSH window of your own; the key never goes into chat, e-mail or git):
   ```
   ssh -i ~/.ssh/nirantar_vps_ed25519 deploy@189.72.185.30
   sudo install -m 600 /dev/null /etc/nirantar/walg-b2.env
   sudo nano /etc/nirantar/walg-b2.env
   ```
   Paste these four lines with your values, then Ctrl+O, Enter, Ctrl+X:
   ```
   B2_KEY_ID=<keyID>
   B2_APPLICATION_KEY=<applicationKey>
   B2_BUCKET=inasuitcase-pg-wal
   B2_REGION=eu-central-003
   ```
6. Save keyID and applicationKey in your password manager too, then tell the team lead "B2 key is in place".
7. After the team lead runs `walg.sh install` (below), copy the encryption key into the password manager:
   `sudo grep LIBSODIUM /etc/nirantar/walg/walg.env`. **Without it the B2 copy cannot be read** if the VPS is lost.

## Team lead: release and switch on

See "Release runbook (07:30 IST)" below.

## Disk guard (B2 unreachable)

`archive_command` never lets pg_wal fill the disk:
* each `wal-push` is cut off after 120 s (`WALG_PUSH_TIMEOUT`);
* a failed push is retried by PostgreSQL while fewer than **10 GB** of segments wait (`WALG_BACKLOG_CAP_MB=10240`;
  640 segments, about 3 days at the measured 3.5 GB/day; 170 GB are free);
* past 10 GB a segment that still fails is **given up**: exit 0, PostgreSQL recycles it, a line goes into
  `/srv/nirantar/pg/data/pitr_gap`. The database keeps running; PITR has a hole until the next **full** base backup,
  which `walg.sh backup` then forces and which clears `pitr_gap` (only if no segment was given up while it ran).
* health.sh: WARN at more than 64 segments (1 GB) waiting, CRIT while `pitr_gap` exists, CRIT when the archiver fails
  or nothing was archived for 20 min.
Tests: `server/test/pitr-scripts.test.js` (cap, timeout, gap handling).

## Release runbook (07:30 IST)

Who: the team lead, from the PC (Git Bash) and an SSH window. Needs: branch `health/pitr` merged into main with green
CI, and the owner's `/etc/nirantar/walg-b2.env` in place (check: `sudo test -s /etc/nirantar/walg-b2.env && echo ok`).
Expected impact: **20-40 s of API errors at step 4** (PostgreSQL restarts once). Total about 45 minutes.

| Time | Step | Command | Expect |
|---|---|---|---|
| 07:30 | 1. Health before | `sudo /opt/nirantar/deploy/health.sh` | every line OK (a WARN for staging is fine) |
| 07:31 | 2. Copies to fall back on | `sudo cp -a /opt/nirantar/deploy /opt/nirantar/deploy.before-pitr` then `sudo systemctl start nirantar-backup && sudo cat /var/lib/nirantar/backup.last` | `OK <now> ... offsite=gdrive-crypt:` (3-7 min) |
| 07:40 | 3. Room | `df -h / && sudo du -sh /srv/nirantar/pg/data/pg_wal` | over 100 GB free; pg_wal about 3 GB |
| 07:41 | 4. Ship | on the PC: `git checkout main && git pull && bash deploy/vps/push.sh` | ends with `docker compose ps`, postgres `healthy` within 60 s |
| 07:43 | 5. Check PostgreSQL | `sudo docker compose -p nirantar exec -T postgres psql -U postgres -Atc "SHOW archive_mode; SHOW archive_timeout; SHOW archive_command"` | `on`, `5min`, `/etc/postgresql/wal/archive-wal.sh %p` |
| 07:44 | 6. Check the app | `curl -s https://crm.inasuitcase.com/api/healthz` and `sudo /opt/nirantar/deploy/health.sh` | `{"ok":true}`; all OK; queues lag 0 |
| 07:45 | 7. Switch on | `sudo /opt/nirantar/deploy/pitr/walg.sh install` | `installed wal-g v3.0.10`, `wrote /etc/nirantar/walg/walg.env`, then `base backup --full` ... `done: base_...` (5-10 min) |
| 07:55 | 8. Archiving runs | `sudo /opt/nirantar/deploy/pitr/walg.sh status` twice, 5 min apart | `failed=0`, `archived=` higher the second time, a `base_` backup listed |
| 08:01 | 9. Drill | `sudo /opt/nirantar/deploy/pitr/walg.sh restore-test` | `PASS: restored in <N>s, last transaction <M>s before the test` (M under ~300 plus replay time) |
| 08:15 | 10. Close | `sudo /opt/nirantar/deploy/health.sh`; ask the owner to save the key (`sudo grep LIBSODIUM /etc/nirantar/walg/walg.env` into the password manager); `sudo rm -rf /opt/nirantar/deploy.before-pitr` after a day | `OK pitr WAL archived ...s ago`, `OK pitr base backup 0h ago` |

**Stop and roll back** if PostgreSQL is not healthy 2 minutes after step 4, or step 5/6 fails:
```
sudo rsync -a --delete /opt/nirantar/deploy.before-pitr/ /opt/nirantar/deploy/
cd /opt/nirantar/deploy && sudo docker compose up -d --no-deps postgres
sudo docker compose -p nirantar logs --tail 50 postgres
```
(the old compose file and postgresql.conf; data is untouched: archiving only reads WAL). If only wal-g misbehaves after
step 7 (archiver failing, CPU): `sudo mv /etc/nirantar/walg/walg.env /etc/nirantar/walg/walg.env.off` turns archiving
back into a no-op at once, no restart; put it back to resume (then `walg.sh backup --full`).

## Recover to a point in time

Data damaged at a known moment (for example a bad bulk delete at 14:05 IST): recover to just before it.

```
sudo /opt/nirantar/deploy/pitr/walg.sh restore-to /srv/nirantar/pg/pitr-restore "2026-12-06 14:04:00+05:30"
```

That leaves a stopped, promoted data directory and prints row counts. Then either:

* **Copy rows back** (preferred, no downtime): start it read-only on another port and copy the needed rows with SQL,
  filtered by `sub_account_id`, as in RECOVERY_RUNBOOK.md section 2:
  `docker run -d --name pitr-peek -u postgres -v /srv/nirantar/pg/pitr-restore:/var/lib/postgresql/data -p 127.0.0.1:5433:5432 postgres:17 postgres -c archive_mode=off -c default_transaction_read_only=on`
  then `docker rm -f pitr-peek` and `rm -rf /srv/nirantar/pg/pitr-restore` when done.
* **Replace the live database** (downtime, whole cluster goes back in time, staging too):
  `release.sh` maintenance on; `docker compose stop api worker`; `docker compose stop postgres`;
  `mv /srv/nirantar/pg/data /srv/nirantar/pg/data.before-pitr`; `mv /srv/nirantar/pg/pitr-restore /srv/nirantar/pg/data`;
  `docker compose up -d postgres`; check; `docker compose up -d api worker`. Keep `data.before-pitr` until sure.
  After a replace, take a new full base backup at once: `sudo /opt/nirantar/deploy/pitr/walg.sh backup --full`.

VPS lost: new server (RECOVERY_RUNBOOK.md section 4). **Before** anything writes to the new, empty cluster's archive:
`docker compose stop postgres`; put back `/etc/nirantar/walg-b2.env`; `walg.sh install --no-backup` (binary + settings);
replace the new `WALG_LIBSODIUM_KEY` in `/etc/nirantar/walg/walg.env` with the saved one; then
`walg.sh restore-to /srv/nirantar/pg/data-restored`, move it to `/srv/nirantar/pg/data`, `docker compose up -d postgres`,
and take a new full base backup (`walg.sh backup --full`).
