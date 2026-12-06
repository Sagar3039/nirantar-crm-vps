# Performance baseline and capacity plan (2026-12-06)

Performance agent, first round. Production was only read: `pg_stat_statements`, catalog views, `EXPLAIN` on
SELECTs, `docker stats` / `free` / `iostat`, Caddy access logs, and read-only API calls from the owner's browser.
The one write-style experiment (outbox claim) used a session TEMP table in the staging database.

## 1. Findings, ranked

| # | Finding | Evidence | Status |
| --- | --- | --- | --- |
| 1 | `GET /accounts/:a/phone/numbers` takes 1.5–5.5 s and runs on **every page** (the dialer loads it). | Caddy log (26 h): 168 calls, p50 1,414 ms, p95 3,145 ms, max 5,540 ms, 17 over 2 s. It is the only API route with a p95 over 1 s. From the browser: FranNest 3.7–5.5 s, Testing 1.6–4.2 s. Each call makes several sequential Twilio REST calls (numbers, Messaging Services, each number's webhooks, TwiML App) and writes `twilio_credentials`. | Fixed: `perf/phone-numbers-cache` |
| 2 | The outbox poll walks the primary key past every delivered event when there is a backlog. | `pg_stat_statements` (7 days): 414k polls, **2,293 s**, the largest single share of production database time; 3,842 buffers per poll on average. On a copy (180k delivered + 60k pending): 130.6 ms per poll; with the new partial index: 0.34 ms. | Fixed: `perf/outbox-claim-index` |
| 3 | Staging shares production's PostgreSQL and used **46 %** of its query time this week. | `pg_stat_statements` by database: `nirantar_staging` 3,484 s and `nirantar` 4,026 s. Staging (2.6 GB, 406k contacts) also competes for the same 4 GB of `shared_buffers` and page cache. The top staging statements are contact counts, search and board queries: load tests and page suites. | Owner / lead decision (section 6) |
| 4 | Smart lists that filter on a **custom field** read the whole sub-account. | FranNest: 1.3–1.6 s (`pg_stat_statements`, 140–166k buffers per call). Time grows linearly, so a sub-account of about 240k contacts passes 2 s. The 172k-contact sub-account `jV8RzAL7B9AZfEBAoIOx` is already close. | Next round (section 7) |
| 5 | The exact contact count is the most-called expensive read. | Production `count(*)` 1,240 calls, mean 60 ms, max 3.7 s (cold cache). 30 ms warm for FranNest (parallel index-only scan, 102k buffers). Load test ceiling: about 67 totals/s. | Fine now; cache it before it matters (section 7) |
| 6 | 262 MB of leftover backup tables. | `bak_contacts_loc_20261205` (206 MB) and `bak_contacts_phone_20261205` (53 MB), from the 2026-12-05 phone and location data fix. | Owner OK needed to drop them (section 6) |
| 7 | About 190 MB of indexes never used since the stats reset (2026-11-29). | `contacts_activity` 63 MB, `contacts_custom_fields` 49 MB, `audit_entries_document` 17 MB, `audit_log_entity` 13 MB, `audit_entries_sub_actor` / `_agency_actor` 11 MB each, `contacts_source` 11 MB, and smaller ones. Each one slows every contact or audit write. | Report only: review after 30 days of stats, then drop the ones that are still unused |
| 8 | The API access log keeps only about 26 hours. | `docker compose logs caddy --since 168h` returns 2026-12-05 07:30 → 12-06 09:09. Docker rotates the stdout log, and every line carries all the request headers. | Proposal for the reliability / DevOps lane (section 5) |

Checked and fine:
- Contacts list, count, search, tag and phone filters, smart lists, inbox and board are all under 0.9 s on FranNest
  (section 3).
- The "first server search takes about 25 s" problem did not reproduce: FranNest search took 145–813 ms.
- Rewriting the import-list filter `$x = ANY(import_lists)` as GIN `@>` was **not** a win. FranNest's largest list
  holds 51 % of its contacts, and the count went from 198 ms to 906 ms (cold). Not changed.

## 2. Database baseline (production)

- PostgreSQL 17.12. Settings: `shared_buffers` 4 GB, `effective_cache_size` 10 GB, `work_mem` 32 MB,
  `maintenance_work_mem` 1 GB, `max_connections` 200, `random_page_cost` 1.1, `max_parallel_workers_per_gather` 2,
  `jit` on, `log_min_duration_statement` 500 ms, `track_io_timing` on.
- **`pg_stat_statements` is already enabled** (`shared_preload_libraries = pg_stat_statements`; extension 1.11; stats
  reset 2026-11-29 02:55). No restart is needed. The app role `nirantar` cannot read other roles' query text (it shows
  `<insufficient privilege>`). Read it as the `postgres` role inside the container, or
  `GRANT pg_read_all_stats TO nirantar;` (lead's call).
- Database sizes: `nirantar` 3,767 MB, `nirantar_staging` 2,604 MB.
- Cache hit ratio 99.984 %. 0 deadlocks. 455 rollbacks out of 5.08M commits. 15 temp files (66 MB) in a week.
- Connections: 37 in total (API 19, staging API 7, worker 3, others). `max_connections` is 200.
- Autovacuum is healthy: dead tuples are about 0 on every big table. The largest transaction ID age is 1.43M (far from
  wraparound). Checkpoints: 693 timed, 12 requested.
- WAL: `pg_wal` 3.0 GB (`max_wal_size` 4 GB). The container has written 66.7 GB in 7 days of uptime (about 9.5 GB a
  day: WAL, checkpoints and nightly dumps).

Largest tables (heap + indexes):

| Table | Rows | Total | Heap | Indexes |
| --- | --- | --- | --- | --- |
| contacts | 504,495 | 1,555 MB | 743 MB | 812 MB |
| audit_entries | 282,024 | 682 MB | 463 MB | 165 MB |
| activities | 424,729 | 419 MB | 138 MB | 281 MB |
| outbox | 186,547 | 392 MB | 292 MB | 26 MB |
| import_doc_versions | 822,900 | 231 MB | 130 MB | 101 MB |
| bak_contacts_loc_20261205 | 500,095 | 206 MB | 206 MB | 0 |
| outbox_deliveries | 899,455 | 86 MB | 52 MB | 34 MB |

Tables with the most sequential reads (rows read by full scans): contacts 118.7M (1,093 scans, mostly one-off data
fixes and analytics), activities 107.9M (736 scans), outbox 22.3M, jobs 10.7M (562k scans of a 70-row table: fine).

Top production statements by total time (7 days, excluding `COPY` backups and `ANALYZE`):

| Calls | Total s | Mean ms | Max ms | Statement |
| --- | --- | --- | --- | --- |
| 414,174 | 2,292.6 | 5.5 | 539 | outbox claim (finding 2) |
| 14,614 | 140.6 | 9.6 | 16,537 | `UPDATE jobs SET stats = jsonb_set(...)` (job counters; max is lock wait) |
| 97 / 96 | 78.8 / 78.7 | 812 / 820 | 2,102 / 4,611 | phone / location data-fix batches (one-off, 2026-12-05) |
| 1,240 | 74.5 | 60.1 | 3,710 | contact count |
| 1,224 | 62.9 | 51.3 | 247 | bulk contact insert (imports) |
| 189 | 42.6 | 225.2 | 3,304 | count with an import-list filter |
| 459 | 39.0 | 85.1 | 642 | status breakdown (`GROUP BY status`) |
| 2,221 + 3,035 | 56.3 | 9–13 | 341 | inbox activities |

Backups (`COPY ... TO stdout`, nightly `pg_dump` of both databases): the largest is `audit_entries` at 19–36 s.

## 3. Large-account timings (owner's Chrome, read-only GET / list calls, 2 runs each, ms end to end)

The network floor from the PC is about 130–150 ms (server-side p50 for these routes is 5–10 ms).

| Action | FranNest (166k) | Testing (62) |
| --- | --- | --- |
| Contacts list, first page + total | 210 / 208 | 136 / 133 |
| Count | 205 / 193 | 147 / 140 |
| Search "john" | 183 / 183 | 138 / 127 |
| Search "john smith" | 399 / 171 | 140 / 150 |
| Search phone fragment | 183 / 145 | 140 / 135 |
| Search "gmail.com" + total | 813 / 378 | 172 / 150 |
| Filter has-phone + total | 400 / 478 | 141 / 152 |
| Filter tag + total | 1,342 / 195 | 148 / 153 |
| Sort by name | 160 / 181 | 152 / 163 |
| Count with status filter | 1,141 / 213 | 161 / 150 |
| Smart lists (6), list + total | 291–663 | 168–176 |
| Conversations inbox (50) | 348 / 443 | 167 / 156 |
| Pipelines | 132 / 145 | 151 / 160 |
| Opportunities board | 123–167 | 149–360 |
| **phone/numbers** | **3,691–5,450** | **1,595–4,187** |
| Contacts page, all calls on load | max 558 except phone/numbers 4,256 | — |

Only the first, cold run of a FranNest filter goes over 1 s. No action other than `phone/numbers` passes 2 s.

## 4. VPS baseline

- 4 vCPU (AMD EPYC 9354P), 15.6 GB RAM, 4 GB swap (0 used), 193 GB disk with 22 GB used (11 %).
- Load average 0.23 / 0.32 / 0.18. `vmstat`: 98 % idle, 0 % IO wait. `iostat`: sda 1.6 writes/s, 0.02 % utilisation.
- Memory: 5.5 GB used (4.2 GB of that is PostgreSQL shared memory), 12.4 GB buff/cache, 10.5 GB available.
- Containers (`docker stats`): postgres 18 % of a CPU and 4.4 GB; api 13 % and 75 MB of its 1 GB limit; worker 0.3 % and
  61 MB of 512 MB; caddy 2.5 % and 94 MB; staging api and worker about 57 MB each.
- API latency (Caddy log, 9,828 API requests over 26 h): p50 5 ms, p95 47 ms, p99 1,194 ms (the p99 is
  `phone/numbers`), max 5,540 ms. Status codes: 9,814 2xx, 13 4xx, 0 5xx. Traffic averages about 0.1 request/s.

## 5. Worker and queues

- Queues are empty: outbox 0 pending, 0 parked; `platform_events` 0 pending; no job past its lease (0 stuck);
  `automation_runs` 232 success, 20 failed (old, 2026-11-17 to 12-02).
- Jobs: `contacts_import` of 75,382 rows finished in 118 s (about 640 rows/s, so 166k takes about 4.5 min). Queue wait
  averages 1 s. `send_sms` jobs run 2–5 hours, but that is the drip schedule (`mode: drip`, batches at slot times),
  not slowness.
- The load test from 2026-11-29 (`docs/vps/LOAD_TEST.md`) measured 112 workflow runs/s.
- Concurrency for a 4 vCPU / 16 GB VPS: the worker is one Node process with a pool of 5 connections shared by about
  20 loops (outbox, 2 job slots, email dispatcher, workflows, sweeps). It uses 0.3 % CPU and 61 MB, and the logs show
  no "timeout exceeded when trying to connect" this week. This is enough for today. When imports and bulk sends start
  to overlap, raise the pool to 10 and `JOB_RUNNER_SLOTS` to 3 (one environment change each, no code). Do not run
  more slots than the 4 cores can serve: each import chunk is CPU work for PostgreSQL.
- Proposal (reliability / DevOps lane), to keep 14 days of API latency: add a file output to the Caddy `log` block
  and drop the request headers. Caddy needs a config reload, not a restart:
  ```
  log {
      output file /data/access.log {
          roll_size 50MiB
          roll_keep 14
      }
      format filter {
          wrap json
          fields {
              request>headers delete
              resp_headers delete
          }
      }
  }
  ```
  Then `deploy/vps/loadtest/caddy_latency.py` (p50 / p95 / p99 per route, requests over 2 s) runs on the file; today it runs on `docker compose logs caddy`.

## 6. Capacity plan

Unit costs measured on production: about **7.5 KB of database per contact**, all-in (3,767 MB / 505k contacts:
contacts 3.1 KB, plus activities, audit and outbox). Growth this week: 20k contacts and 16k activities.

What runs out first is **RAM for the working set, not CPU or disk**. Today the hot data of both databases
(6.4 GB) fits in `shared_buffers` and the page cache, so the cache hit ratio is 99.98 %. About 11 GB of database can
stay cached on this 16 GB VPS (4 GB `shared_buffers` + about 7 GB page cache, keeping 1.5 GB for the containers).

| Scenario | Database room left | Extra contacts before the cache runs out |
| --- | --- | --- |
| As today (staging on the same PostgreSQL) | 11 − 6.4 ≈ 4.6 GB | about **600k** (e.g. 3–4 more FranNest-size accounts, or about 120 sub-accounts of 5k contacts) |
| Staging moved off this server | 11 − 3.8 ≈ 7.2 GB | about **950k** (1.45M contacts in all) |

- **CPU headroom is large.** Traffic averages 0.1 request/s. The staging load test served 490 list requests/s, but
  only about 67 FranNest-size exact totals/s (CPU-bound). If a page load does one exact total, that is roughly
  4,000 page loads a minute on big accounts.
- **Disk is not a limit.** 172 GB free; the database plus 14 days of dumps is under 60 GB at 1.5M contacts.
- **Per sub-account limit, earlier than the VPS limit.** Custom-field smart lists cross 2 s at about 240k contacts in
  one sub-account. The status breakdown and exact totals pass 0.5 s at about 1M. These are fixed by query work, not
  by hardware (section 7).

Next steps, in order:
1. **Now (free):** move `nirantar_staging` off production's PostgreSQL. Options: give staging its own small Postgres
   container with `shared_buffers` 512 MB and a 1 GB memory limit, or keep only a cut-down copy (Testing plus one
   large account) and stop running load tests against data on the production server. This frees about 2.6 GB of
   cache and about 46 % of database CPU.
2. **When the database passes about 10 GB, the cache hit ratio drops under 99 %, or the 15-minute load average stays
   over 3 at peak:** move to a bigger VPS (Hostinger KVM 8: 8 vCPU / 32 GB) and set `shared_buffers` 8 GB and
   `effective_cache_size` 22 GB. That covers about 3.5M contacts. At this week's growth (20k/week) that is years
   away; the next import of a large agency could bring it to months.
3. **Past about 3M contacts, or when reports and exports start slowing interactive pages:** use a separate database
   server (managed or a second VPS in Mumbai) with a streaming **read replica**, and send exports, reports and the
   exact totals to the replica. A read replica alone does not help before then: today's load is writes from imports
   plus a few reads.

## 7. Next round (proposed)

1. Custom-field smart-list filters: a typed side table `contact_field_values (sub_account_id, field_id, value_norm,
   contact_id)` with a btree index, kept up to date by the contact write path. Target under 200 ms on FranNest.
2. Cache exact totals for 30 s per (sub-account, filter), as `LOAD_TEST.md` already suggests, or show the
   `pg_class` estimate first.
3. After 30 days of statistics, drop the indexes that are still unused (finding 7), in one migration, together with
   the lead.
4. Re-run `deploy/vps/loadtest/run.mjs` after the staging move to get a clean production-shaped baseline.

## 8. Owner / lead steps

None of the fixes needs a PostgreSQL restart.
- **Before releasing `perf/outbox-claim-index` (optional, avoids a 1–2 s write lock on `outbox`)**, on the VPS:
  ```
  cd /opt/nirantar/deploy
  docker compose -p nirantar exec -T postgres psql -U postgres -d nirantar -c "CREATE INDEX CONCURRENTLY IF NOT EXISTS outbox_claim ON outbox (id) WHERE processed_at IS NULL;"
  docker compose -p nirantar exec -T postgres psql -U postgres -d nirantar -c "CREATE INDEX CONCURRENTLY IF NOT EXISTS platform_events_claim ON platform_events (id) WHERE processed_at IS NULL;"
  ```
  The migration then finds both indexes and does nothing.
- **Leftover backup tables (finding 6), only after the owner confirms the 2026-12-05 data fix is good.** This cannot be
  undone; the nightly dump keeps a copy for its retention period.
  ```
  docker compose -p nirantar exec -T postgres psql -U postgres -d nirantar -c "DROP TABLE bak_contacts_loc_20261205, bak_contacts_phone_20261205;"
  ```
- **Optional:** `GRANT pg_read_all_stats TO nirantar;` so the app role can read `pg_stat_statements` query text.
- **Staging move (section 6, step 1):** the owner decides which option.
