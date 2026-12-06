-- Row-level security and the search indexes (docs/vps/DB_SAFETY.md "Row-level security", security round 2026-12-06).
--
-- With RLS on, PostgreSQL only evaluates a query condition before the policy when its function is LEAKPROOF. LIKE
-- (pg_catalog.textlike, operator ~~) is not marked so, so every contact / opportunity search lost its trigram index
-- and scanned the whole table, every tenant's rows: 5 ms -> 231 ms on 166k contacts, and production's table is 504k.
-- textlike can only raise an error about the PATTERN (an escape at its end), never about the row it reads, so marking
-- it LEAKPROOF reveals nothing of other tenants' rows. Only a superuser may set it, and pg_catalog is per database:
-- deploy/vps/postgres/roles.sh runs this file as `postgres` on nirantar and nirantar_staging after every migration
-- (pg_dump / restore do not carry it; roles.sh puts it back). Idempotent.
ALTER FUNCTION pg_catalog.textlike(text, text) LEAKPROOF;
