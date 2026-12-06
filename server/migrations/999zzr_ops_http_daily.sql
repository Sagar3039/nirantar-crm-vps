-- API traffic per day and status class (server/src/ops/httpStats.js): the API counts every response in memory and adds
-- the counts here once a minute, so the 7-day server-error rate is measurable whatever happens to the container logs
-- (the daily watchdog's error_rate check and weekly summary line, Platform Settings > Overview). Health probes are not
-- counted. Tiny: at most 5 rows a day per process name. Kept 400 days (pruned by httpStats.pruneHttpDaily).
CREATE TABLE IF NOT EXISTS ops_http_daily (
  day          date NOT NULL,
  status_class smallint NOT NULL,          -- 1..5 (2 = 2xx, 5 = 5xx)
  requests     bigint NOT NULL DEFAULT 0,
  slow         bigint NOT NULL DEFAULT 0,  -- answered in 1 s or more
  total_ms     double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (day, status_class)
);
