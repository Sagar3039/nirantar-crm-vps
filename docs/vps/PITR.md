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

1. Merge, then `bash deploy/vps/push.sh`. This **recreates the postgres container once** (new mounts, `archive_mode`):
   about 20-40 s of API errors while it restarts. Do it at a quiet time (before 08:00 IST). Archiving is a no-op until
   step 3, so nothing else changes.
2. Check: `sudo docker compose -p nirantar exec -T postgres psql -U postgres -Atc "SHOW archive_mode; SHOW archive_timeout"`
   gives `on` and `5min`.
3. After the owner's step 5: `sudo /opt/nirantar/deploy/pitr/walg.sh install` (binary, settings, first full backup,
   ~5-10 min).
4. `sudo /opt/nirantar/deploy/pitr/walg.sh status`: a `base_...` backup, `archived=` growing, `failed=0`.
5. Drill: `sudo /opt/nirantar/deploy/pitr/walg.sh restore-test` prints `PASS ... last transaction <N>s before the test`
   (N should be under 300 plus the replay time).
6. Ask the owner for step 7 (encryption key in the password manager).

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
