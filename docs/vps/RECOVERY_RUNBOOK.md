# Recovery runbook

What to do when something breaks in production. Commands run from the PC (Git Bash) unless they say "on the VPS"
(`ssh -i ~/.ssh/nirantar_vps_ed25519 deploy@189.72.185.30`, compose project `nirantar` in `/opt/nirantar/deploy`).
Details of each tool: `deploy/vps/README.md` (Restore), `docs/vps/RELEASE_GATE.md`, `docs/vps/DB_SAFETY.md`.

## Where things are

| What | Where |
|---|---|
| Nightly backup (02:30 IST) | `/srv/nirantar/backups/daily/<YYYYMMDD-HHMM>` (14 daily, 8 weekly kept): `nirantar.dump`, `nirantar_staging.dump`, `globals.sql.gz`, `files.tar.gz`, `SHA256SUMS` |
| Off-server copy | Google Drive, encrypted: `gdrive-crypt:daily/<set>` (folder `inasuitcase-backups`, 90 days kept) |
| Encryption key for the Drive copy | `/etc/nirantar/backup-crypt.key` on the VPS (root, 600) and the owner's password manager. **Without it the Drive copy cannot be read.** |
| Last backup result | `sudo cat /var/lib/nirantar/backup.last` (`OK <time> <set> <size> files=<n> offsite=gdrive-crypt:`) |
| Secrets | `/etc/nirantar/api.env`, `backup.env`, `health.env` (root only, not in git) |
| Release history | `/var/lib/nirantar/releases.log` |
| Health / alerts | `health.sh` every 5 min, mails ALERT_EMAIL on CRIT (an unchanged problem at most once a day, one "recovered" mail) |

## 1. A release broke something

```
bash deploy/vps/release.sh --rollback        # previous API image + web build back, no CI gate
bash deploy/vps/release.sh --status
```
Migrations are not rolled back: they are written to be additive. If a migration itself is the problem, fix forward
(new migration, CI, release).

## 2. Data was deleted or damaged by mistake (DB still running)

On the VPS:
```
sudo /opt/nirantar/deploy/restore.sh into /srv/nirantar/backups/daily/<set> nirantar nirantar_restored
```
Then copy the needed rows back from `nirantar_restored` with SQL (filter by `sub_account_id`), and drop it.
Contacts deleted in the app are first in the Recycle Bin (restore from there before touching backups).

## 3. The database is lost or corrupt

Replace the live DB (downtime) - the exact steps are in `deploy/vps/README.md` under "Replace the live database".
Take `sudo systemctl start nirantar-backup` first if the DB still answers.

## 4. The VPS is lost (new server)

1. New Ubuntu server; `deploy/vps/install.sh` (Docker, Caddy, Postgres, users), `harden.sh`.
2. Put back `/etc/nirantar/*.env` (from the owner's password manager) and the backup key.
3. rclone config for `gdrive` (Drive OAuth, scope drive.file) and `gdrive-crypt` (remote `gdrive:inasuitcase-backups`,
   the key above), then:
   `sudo rclone copy gdrive-crypt:daily/<newest set> /srv/nirantar/backups/daily/<set>`
4. `zcat globals.sql.gz | docker compose exec -T postgres psql -U postgres` (roles), then restore `nirantar.dump` and
   `files.tar.gz` as in `deploy/vps/README.md` (Restore).
5. `bash deploy/vps/release.sh` from the PC, point DNS at the new IP, check `/healthz`, `/api/healthz`.

Data loss is up to 24 h (nightly backups). Point-in-time recovery (WAL archiving) is not set up yet: it needs
S3-compatible storage (Backblaze B2 / S3), not Google Drive.

## 5. Checks

- Monthly, automatic: `restore-drill.sh` (`nirantar-restore-drill.timer`, first Sunday 04:15 IST) runs
  `restore.sh test` (scratch DB + files, compares with live, cleans up), then the **off-site copy**: the newest set on
  `RCLONE_REMOTE` (gdrive-crypt:) must be the newest local set, is downloaded and decrypted into
  `/srv/nirantar/.drill-offsite-*`, goes through the same `restore.sh test <dir>` (checksums, scratch DB, files) and is
  deleted (about 370 MB and 3-5 minutes today). Then, once PITR is on, `pitr/walg.sh restore-test`;
  result in `/var/lib/nirantar/restore-drill.last`, one e-mail to ALERT_EMAIL either way, health.sh WARN when it failed
  or is older than 40 days. By hand: `sudo /opt/nirantar/deploy/restore-drill.sh`.
- Daily: the watchdog's `disk_forecast` (Platform Settings > Overview) shows disk use, growth per day and the days until
  85 %; it mails when the disk is 80 % full or will reach 85 % within 30 days.
  Last run 2026-12-05: DB restored in 157 s, files identical.
- After any backup change: `sudo cat /var/lib/nirantar/backup.last` shows `OK ... offsite=gdrive-crypt:`.
