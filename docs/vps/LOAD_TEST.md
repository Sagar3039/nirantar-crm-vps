# Load test on staging (2026-11-29)

Target: `https://srv2214325.hstgr.cloud/staging/api` (Hostinger KVM 4, Mumbai; staging API container `mem_limit 512m`,
pool 5, sharing PostgreSQL 17 with production). Data: the staging copy of every sub-account — 405,792 contacts,
408,890 activities — plus 80,000 synthetic deals in one pipeline of "Testing" for the board (removed afterwards).
Client: `deploy/vps/loadtest/run.mjs` from the owner's PC in India over HTTPS (Node fetch, closed loop: N workers each
send the next request when the previous answered), 30 s per scenario, signed in with a staging test token
(`STAGING_TEST_AUTH_SECRET`, platform admin uid). Read-only scenarios; latencies include the network
(healthz baseline p50 70 ms).

Big sub-account: `jV8RzAL7B9AZfEBAoIOx` (166,570 live contacts, 167,967 activities) for list / search / inbox / thread.

## Results after tuning (ms, end to end from the PC)

| Scenario | Conc. | req/s | p50 | p95 | p99 |
| --- | --- | --- | --- | --- | --- |
| contacts list (50 / page, keyset cursor) | 10 | 132 | 73 | 90 | 168 |
| | 25 | 312 | 77 | 104 | 166 |
| | 50 | 492 | 98 | 133 | 192 |
| contacts list + exact total | 10 | 69 | 144 | 175 | 204 |
| | 25 | 68 | 370 | 413 | 435 |
| | 50 | 67 | 758 | 811 | 843 |
| contacts search (name / email / phone fragments) | 10 | 119 | 72 | 153 | 192 |
| | 25 | 173 | 108 | 327 | 808 |
| | 50 | 238 | 194 | 359 | 440 |
| inbox (50 conversations) | 10 | 131 | 73 | 97 | 146 |
| | 25 | 312 | 77 | 99 | 174 |
| | 50 | 492 | 96 | 145 | 217 |
| thread (50 messages) | 10 | 139 | 72 | 85 | 93 |
| | 25 | 313 | 76 | 97 | 240 |
| | 50 | 452 | 101 | 182 | 247 |
| pipeline board (80k deals, 5 columns, sums + 50 cards each) | 10 | 46 | 214 | 266 | 333 |
| | 25 | 48 | 523 | 601 | 636 |
| | 50 | 47 | 1087 | 1245 | 1333 |

Workflow throughput: a tag-only workflow (add tag, remove tag) bulk-enrolled for the 61 contacts of "Testing",
20 rounds back to back: 1,220 runs started and finished in 10.9 s = **112 runs/s** end to end (enrol API call +
worker scheduler + two contact writes + outbox per run). No errors in any scenario.

## Before tuning (first run, same data)

| Scenario | Conc. | req/s | p50 | p95 | p99 |
| --- | --- | --- | --- | --- | --- |
| contacts list + total | 10 | 46 | 216 | 268 | 299 |
| | 25 | 46 | 555 | 621 | 670 |
| pipeline board | 10 | 17 | 602 | 768 | 831 |
| | 25 | 17 | 1503 | 1664 | 1747 |

## Tuning done

1. **Board** (`server/src/repo/deals.js board()`, `server/migrations/991_board_index.sql`): the cards query ranked
   every deal of the pipeline with a window function (sorting 68k rows per request). Now each column is an index range
   read (`deals_board_cards (sub_account_id, pipeline_id, status, stage_id, created_at DESC, id DESC) INCLUDE (value,
   probability, stage)`), legacy deals with an unknown stage id are ranked separately and merged, so the answer is
   unchanged (opportunities tests). The column sums are an index-only scan of the same index. 2.8x throughput.
2. **Counts after a bulk load**: the exact total (`count(*)` over 166k contacts) used 34k heap fetches because the
   visibility map was not set after the import. `VACUUM (ANALYZE)` of contacts / companies / activities / deals: total
   p50 216 -> 144 ms at 10 workers. `deploy/vps/cutover.sh` now vacuums after every load.
3. Pool / Postgres: no change needed (pool waiting stayed 0; shared_buffers 4 GB, work_mem 32 MB, 2 parallel workers).

## Limits and follow-ups

- The exact total is the most expensive read (~50 ms of CPU, parallel scan): the app asks for it on the first page /
  a filter change only. If many users of a FranNest-size account open Contacts at once, cache the count for ~30 s or
  show "160,000+" from `pg_class` estimates first.
- Board throughput (~47 req/s) is CPU bound on the sums over 68k open deals; real pipelines are far smaller today
  (staging: at most 3 deals per sub-account). A per-stage summary table kept by triggers would remove it if needed.
- Search p99 grows at 25+ workers (trigram scans on short fragments); fine for interactive use.
- Production runs a 1 GB API container with pool 20; staging is smaller, so these numbers are a floor.
- Rerun: `STAGING_TOKEN=... node deploy/vps/loadtest/run.mjs --base https://<site>/staging/api --contacts <id>
  --inbox <id> --board <id> [--board-pipeline <id>] [--workflow <id>] --concurrency 10,25,50`.
