/**
 * Benchmark: text custom-field filters on a synthetic FranNest-size sub-account (perf agent, 2026-12-06).
 * Never run against production: it uses server/test/helpers/pg.js (TEST_DATABASE_URL or embedded PostgreSQL).
 *
 *   node scripts/bench-custom-field-filter.mjs [contacts=250000]
 *
 * Builds one sub-account with N contacts whose custom_fields look like FranNest's (about 4.7 string values per
 * contact out of 8 fields; low, mid and high cardinality), then times list page 1 (50 + 1 rows) and the exact count
 * for several "is" / "is any of" filters, with the token pre-filter (after) and without it (before).
 */
import { startPg } from "../test/helpers/pg.js";
import { listContacts, countContacts, loadFilterContext } from "../src/repo/contacts.js";

const N = Number(process.argv[2]) || 250_000;
const RUNS = 5;
const ACC = "BIG";

const db = await startPg();
const pool = db.pool;
const t0 = Date.now();
await pool.query(`INSERT INTO sub_accounts (id, agency_id, name) VALUES ('${ACC}', 'A1', 'Big'), ('OTHER', 'A1', 'Other') ON CONFLICT DO NOTHING`).catch(() => {});
const defs = ["status", "source", "city", "job", "company", "notes", "joined", "ref"];
for (const [i, k] of defs.entries()) {
  await pool.query("INSERT INTO custom_field_defs (id, sub_account_id, name, field_type, data) VALUES ($1, $2, $3, 'text', '{}'::jsonb) ON CONFLICT DO NOTHING", [`cf_${k}`, ACC, k]).catch(() => {});
  void i;
}
const cf = `jsonb_strip_nulls(jsonb_build_object(
  'cf_status',  CASE WHEN g % 10 < 9 THEN (ARRAY['New','Contacted','Qualified','Won','Lost','Nurture'])[1 + g % 6] END,
  'cf_source',  CASE WHEN g % 10 < 7 THEN 'Source ' || (g % 20) END,
  'cf_city',    CASE WHEN g % 10 < 6 THEN 'City ' || (g % 500) END,
  'cf_job',     CASE WHEN g % 10 < 5 THEN 'Job title ' || (g % 2000) END,
  'cf_company', CASE WHEN g % 10 < 5 THEN 'Company ' || (g / 3) END,
  'cf_notes',   CASE WHEN g % 10 < 3 THEN 'Notes about lead number ' || g || ' ' || repeat('x', 30) END,
  'cf_joined',  CASE WHEN g % 10 < 2 THEN '2026-' || lpad((1 + g % 12)::text, 2, '0') || '-01' END,
  'cf_ref',     CASE WHEN g % 10 < 1 THEN 'REF-' || g END))`;
// Seeding only: skip triggers (outbox, audit) on one connection, like the one-time import (crm.suppress_outbox).
const seed = await pool.connect();
await seed.query("SET session_replication_role = replica");
for (const [acc, n] of [[ACC, N], ["OTHER", Math.round(N / 2)]]) {
  for (let from = 1; from <= n; from += 50_000) {
    const to = Math.min(n, from + 49_999);
    await seed.query(
      `INSERT INTO contacts (id, sub_account_id, first_name, last_name, email, status, created_at, custom_fields)
       SELECT '${acc}' || g, '${acc}', 'First' || g, 'Last' || g, 'p' || g || '@example.com', 'lead',
              timestamptz '2025-01-01' + (g || ' seconds')::interval, ${cf}
         FROM generate_series(${from}, ${to}) AS g`,
    );
  }
}
seed.release();
await pool.query("VACUUM ANALYZE contacts");
console.log(`seeded ${N} + ${Math.round(N / 2)} contacts in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
const size = (await pool.query("SELECT pg_size_pretty(pg_relation_size('contacts_cf_tokens')) s, pg_size_pretty(pg_relation_size('contacts')) h")).rows[0];
console.log(`contacts heap ${size.h}, contacts_cf_tokens ${size.s}`);

const ctx = await loadFilterContext(pool, ACC);
const cond = (field, operator, value) => ({ conditions: { match: "all", groups: [{ match: "all", conditions: [{ field: `custom.${field}`, operator, value }] }] }, filterCtx: ctx });
const cases = [
  ["ref is REF-12340", cond("cf_ref", "is", "REF-12340")],
  ["company is Company 4000", cond("cf_company", "is", "company 4000")],
  ["job is Job title 77", cond("cf_job", "is", "Job title 77")],
  ["city is City 42", cond("cf_city", "is", "city 42")],
  ["city is any of 3 cities", cond("cf_city", "is_any_of", ["City 1", "City 2", "City 3"])],
  ["source is Source 3", cond("cf_source", "is", "Source 3")],
  ["status is Won", cond("cf_status", "is", "won")],
  ["no match", cond("cf_city", "is", "Atlantis")],
];
const pools = [["default", pool]];
if (process.env.BENCH_SERIAL) pools.push(["no parallel workers", new (await import("pg")).default.Pool({ connectionString: db.url, max: 4, options: "-c max_parallel_workers_per_gather=0" })]);
for (const [poolLabel, pool] of pools) {
const strip = { query: (sql, values) => pool.query(sql.replace(/\(crm_cf_tokens\(c\.custom_fields\) && (\$\d+)::text\[\] AND /g, "($1::text[] IS NOT NULL AND "), values) };
const med = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
async function time(fn) {
  await fn(); // warm
  const ms = [];
  for (let i = 0; i < RUNS; i++) { const s = performance.now(); await fn(); ms.push(performance.now() - s); }
  return med(ms);
}
console.log(`\n${poolLabel}`);
console.log("| Filter | rows | list before | list after | count before | count after |");
console.log("| --- | --- | --- | --- | --- | --- |");
for (const [label, filters] of cases) {
  const n = await countContacts(pool, ACC, filters);
  const nb = await countContacts(strip, ACC, filters);
  if (n !== nb) throw new Error(`${label}: count differs with / without the pre-filter (${n} vs ${nb})`);
  const lb = await time(() => listContacts(strip, ACC, { filters, limit: 50 }));
  const la = await time(() => listContacts(pool, ACC, { filters, limit: 50 }));
  const cb = await time(() => countContacts(strip, ACC, filters));
  const ca = await time(() => countContacts(pool, ACC, filters));
  console.log(`| ${label} | ${n} | ${lb.toFixed(0)} ms | ${la.toFixed(0)} ms | ${cb.toFixed(0)} ms | ${ca.toFixed(0)} ms |`);
}
}
if (process.env.BENCH_EXPLAIN) {
  const { whereFor } = await import("../src/repo/contacts.js");
  for (const [label, filters] of [cases[0], cases[6], cases[7]]) {
    const { sql, p } = whereFor(ACC, filters);
    for (const [kind, q] of [["after", sql], ["before", sql.replace(/\(crm_cf_tokens\(c\.custom_fields\) && (\$\d+)::text\[\] AND /g, "($1::text[] IS NOT NULL AND ")]]) {
      for (const shape of ["list", "count"]) {
        const stmt = shape === "list" ? `SELECT c.* FROM contacts c WHERE ${q} ORDER BY c.created_at DESC, c.id DESC LIMIT 51` : `SELECT count(*) FROM contacts c WHERE ${q}`;
        const plan = await pool.query(`EXPLAIN (ANALYZE) ${stmt}`, p.values);
        console.log(`--- ${label} [${kind} ${shape}]\n${plan.rows.map((r) => r["QUERY PLAN"]).join("\n")}`);
      }
    }
  }
}
await Promise.all(pools.slice(1).map(([, p]) => p.end()));
await db.stop();
