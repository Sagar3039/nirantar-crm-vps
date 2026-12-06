-- Performance: text custom-field filters ("is" / "is any of") read an index instead of the whole sub-account
-- (perf agent, 2026-12-06; docs/team/reports/perf-baseline-2026-12-06.md finding 4).
--
-- A smart list such as "custom field X is 'abc'" compared lower(btrim(crm_jsonb_text(custom_fields -> X))) row by
-- row: FranNest (166k contacts) took 1.3-1.6 s, and the time grows with the sub-account.
--
-- crm_cf_tokens(custom_fields) lists every non-blank value as  <field key> U+001F <first 64 characters of
-- lower(btrim(value as text))>.  The filter engine (src/lib/contactFilterSql.js customTokens) adds
--   crm_cf_tokens(c.custom_fields) && <the tokens of the wanted values>
-- in front of the exact comparison, which stays: the tokens only narrow the rows, they never decide a match.
-- A row whose value equals v has the token key U+001F left(v, 64), so the narrowing never drops a match.
-- COST 1000: when page 1 walks contacts_list (a common value), the cheap exact comparison runs first and the tokens
-- are built only for the rows that pass it. Scalars skip the crm_jsonb_text call (a nested SQL function call per
-- value); this function runs on every contact write and in the index build.
CREATE OR REPLACE FUNCTION crm_cf_tokens(cf jsonb) RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE COST 1000 AS $$
  SELECT coalesce(array_agg(DISTINCT e.key || chr(31) || left(v.s, 64)), '{}')
  FROM jsonb_each(CASE WHEN jsonb_typeof(cf) = 'object' THEN cf ELSE '{}'::jsonb END) AS e,
       LATERAL (SELECT lower(btrim(CASE WHEN jsonb_typeof(e.value) IN ('string', 'number', 'boolean') THEN e.value #>> '{}'
                                        ELSE public.crm_jsonb_text(e.value) END)) AS s) AS v
  WHERE v.s <> ''
$$;

-- Estimated 10-20 s on production's ~505k contacts (the 375k-row test copy built it in a few seconds), and CREATE INDEX blocks contact writes while it runs (migrations run in a
-- transaction, so no CONCURRENTLY here). Build it before the release, outside a transaction:
--   CREATE OR REPLACE FUNCTION crm_cf_tokens ... (the function above)
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS contacts_cf_tokens ON contacts USING gin (public.crm_cf_tokens(custom_fields)) WHERE deleted_at IS NULL;
-- and this migration then only replaces the function (same body) and finds the index.
CREATE INDEX IF NOT EXISTS contacts_cf_tokens ON contacts USING gin (public.crm_cf_tokens(custom_fields)) WHERE deleted_at IS NULL;

-- The planner ignores the statistics of a partial index's expression, so without this it guessed 0.5% of the rows
-- for every token: a common value ("status is Won", a third of the account) then read 50k rows through the index and
-- sorted them (1 s) instead of walking contacts_list (0.15 s). Expression statistics (PostgreSQL 14+) give it the real
-- token frequencies. ANALYZE samples 30k rows (a few seconds on production; it does not block writes).
CREATE STATISTICS IF NOT EXISTS contacts_cf_tokens_stx ON (public.crm_cf_tokens(custom_fields)) FROM contacts;
ANALYZE contacts;
