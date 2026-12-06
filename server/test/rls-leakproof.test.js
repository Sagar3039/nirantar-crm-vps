/**
 * RLS and search indexes (deploy/vps/postgres/rls-leakproof.sql, run by roles.sh as superuser): with row-level security
 * on, a LIKE search on contacts may only use the trigram index (contacts_search) when pg_catalog.textlike is LEAKPROOF;
 * without it every search scans the whole table, every tenant's rows (5 ms -> 231 ms on 166k contacts). This test
 * builds a big sub-account plus a small one, switches RLS on and checks the plan as a runtime-like role: no index
 * before the file is applied, the index after it, and still no row of the other sub-account.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { startPg } from "./helpers/pg.js";
import { setRls } from "../src/db/rls.js";

const ROLE = "crm_rls_leak_app";
const SQL_FILE = fileURLToPath(new URL("../../deploy/vps/postgres/rls-leakproof.sql", import.meta.url));
let db;
let appPool;
let superuser = false;

before(async () => {
  db = await startPg();
  superuser = (await db.pool.query("SELECT rolsuper FROM pg_roles WHERE rolname = current_user")).rows[0]?.rolsuper === true;
  // 30,000 contacts in BIG (one in 97 with a rare surname), 300 in SMALL
  await db.pool.query(`
    INSERT INTO contacts (id, sub_account_id, agency_id, first_name, last_name, email, created_at, updated_at)
    SELECT 'lp' || g, CASE WHEN g <= 30000 THEN 'BIG' ELSE 'SMALL' END, 'AG',
      (ARRAY['amit','priya','rahul','sneha','vikram','anita'])[1 + g % 6],
      (ARRAY['sharma','verma','gupta','singh','patel','reddy','nair'])[1 + (g / 6) % 7] || CASE WHEN g % 97 = 0 THEN 'xq' || g ELSE '' END,
      'c' || g || '@example.test', now() - (g || ' minutes')::interval, now()
    FROM generate_series(1, 30300) g`);
  await db.pool.query("ANALYZE contacts");
  await setRls(db.pool, true);
  await db.pool.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN CREATE ROLE ${ROLE} NOSUPERUSER NOBYPASSRLS NOLOGIN; END IF; END $$`);
  await db.pool.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}; GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${ROLE}; GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${ROLE}`);
  appPool = new pg.Pool({ connectionString: db.url, max: 2, options: `-c role=${ROLE}` });
});
after(async () => { await appPool?.end(); await db?.stop(); });

/** EXPLAIN of the contact search (repo/contacts.js searchConds shape) as the runtime-like role inside BIG. */
async function searchPlan(word) {
  const c = await appPool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.sub_account_id', 'BIG', true)");
    const sql = `SELECT c.id FROM contacts c WHERE c.sub_account_id = 'BIG' AND c.deleted_at IS NULL AND c.search_text LIKE $1
                  ORDER BY c.created_at DESC, c.id DESC LIMIT 50`;
    const plan = (await c.query(`EXPLAIN (COSTS off) ${sql}`, [`%${word}%`])).rows.map((r) => r["QUERY PLAN"]).join("\n");
    const rows = (await c.query(sql, [`%${word}%`])).rows;
    const others = (await c.query("SELECT count(*)::int AS n FROM contacts WHERE sub_account_id <> 'BIG'")).rows[0].n;
    await c.query("ROLLBACK");
    return { plan, rows, others };
  } finally {
    c.release();
  }
}

test("with RLS on, a LIKE search keeps the trigram index once textlike is LEAKPROOF; isolation holds", async (t) => {
  if (!superuser) return t.skip("the test database user is not a superuser (ALTER FUNCTION ... LEAKPROOF needs one)");
  await db.pool.query("ALTER FUNCTION pg_catalog.textlike(text, text) NOT LEAKPROOF");
  const before = await searchPlan("xq9409");
  assert.doesNotMatch(before.plan, /contacts_search/, `without the fix the index is expected to be unusable:\n${before.plan}`);

  await db.pool.query(readFileSync(SQL_FILE, "utf8"));
  const { rows: [fn] } = await db.pool.query("SELECT proleakproof FROM pg_proc WHERE oid = 'pg_catalog.textlike(text, text)'::regprocedure");
  assert.equal(fn.proleakproof, true);

  const afterFix = await searchPlan("xq9409");
  assert.match(afterFix.plan, /contacts_search/, `the search must use the trigram index under RLS:\n${afterFix.plan}`);
  assert.deepEqual(afterFix.rows.map((r) => r.id), ["lp9409"]);
  assert.equal(afterFix.others, 0, "RLS still hides the other sub-account");
  await db.pool.query(readFileSync(SQL_FILE, "utf8")); // idempotent
});
