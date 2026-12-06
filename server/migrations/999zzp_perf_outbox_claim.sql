-- Performance: the outbox claim reads only undelivered events (perf agent, 2026-12-06).
--
-- The event worker (src/events/worker.js claimSql) polls
--   SELECT id FROM outbox WHERE processed_at IS NULL AND available_at <= now() ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED
-- With a backlog (an import writes one event per contact) PostgreSQL walked outbox_pkey in id order and filtered out
-- every delivered event kept for the 7-day retention (180k on production): pg_stat_statements 2026-11-29..12-06 shows
-- 414k polls, 2,293 s in total (the largest share of the database's time), 3,842 buffers per poll on average.
-- EXPLAIN ANALYZE on a copy with 180k delivered + 60k pending rows: 130.6 ms per poll before, 0.34 ms after.
--
-- Small (only undelivered rows), so the build is short, but CREATE INDEX blocks writes to the table while it runs and
-- migrations run in a transaction (no CONCURRENTLY). To skip even that, run before the release (outside a transaction):
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS outbox_claim ON outbox (id) WHERE processed_at IS NULL;
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS platform_events_claim ON platform_events (id) WHERE processed_at IS NULL;
-- and this migration is then a no-op.
CREATE INDEX IF NOT EXISTS outbox_claim ON outbox (id) WHERE processed_at IS NULL;
CREATE INDEX IF NOT EXISTS platform_events_claim ON platform_events (id) WHERE processed_at IS NULL;
