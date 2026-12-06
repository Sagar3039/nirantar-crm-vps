/**
 * The staging RLS trial checks (src/db/rlsTrial.js, run by deploy/vps/rls-trial.sh): with RLS on they pass for a
 * runtime-like role, and they FAIL when the tenant policy lets another sub-account's rows through, so a broken policy
 * cannot pass the trial.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { startPg } from "./helpers/pg.js";
import { setRls } from "../src/db/rls.js";
import { whoami, pick, timing, isolation } from "../src/db/rlsTrial.js";

const ROLE = "crm_rls_trial_app";
let db;
let app;

before(async () => {
  db = await startPg();
  await db.pool.query(`
    INSERT INTO contacts (id, sub_account_id, agency_id, first_name, last_name, email, created_at, updated_at)
    SELECT 'rt' || g, CASE WHEN g <= 60 THEN 'SA' ELSE 'SB' END, 'AG', (ARRAY['amit','priya','rahul'])[1 + g % 3], 'sharma',
           'r' || g || '@example.test', now(), now()
      FROM generate_series(1, 100) g`);
  await db.pool.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN CREATE ROLE ${ROLE} NOSUPERUSER NOBYPASSRLS NOLOGIN; END IF; END $$`);
  await db.pool.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}; GRANT SELECT, UPDATE ON ALL TABLES IN SCHEMA public TO ${ROLE}; GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${ROLE}`);
  app = new pg.Pool({ connectionString: db.url, max: 2, options: `-c role=${ROLE}` });
});
after(async () => { await app?.end(); await db?.stop(); });

test("pick and whoami report the two biggest sub-accounts and the RLS state", async () => {
  const p = await pick(app);
  assert.equal(p.a, "SA");
  assert.equal(p.b, "SB");
  const w = await whoami(app);
  assert.equal(w.role, ROLE);
  assert.equal(w.bypassrls, false);
  assert.equal(w.rls, "off");
});

test("with RLS off the isolation check fails (it really looks at other tenants' rows)", async () => {
  const r = await isolation(app, "SA", "SB");
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((m) => /contacts: rows of another sub-account/.test(m)));
  assert.ok(r.problems.some((m) => /updated/.test(m)), "the UPDATE probe reached B's rows");
  assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM contacts WHERE sub_account_id = 'SB'")).rows[0].n, 40, "probe rolled back");
});

test("with RLS on the checks pass, and a policy that lets rows through fails them", async () => {
  await setRls(db.pool, true);
  try {
    assert.equal((await whoami(app)).rls, "on");
    const ok = await isolation(app, "SA", "SB");
    assert.deepEqual(ok.problems, []);
    assert.equal(ok.ok, true);
    assert.equal(ok.tables.contacts.own, true);
    const t = await timing(app, "SA");
    assert.equal(typeof t.ms, "number");
    assert.match(t.word, /^(amit|priya|rahul)$/);

    const { rows: [fn] } = await db.pool.query("SELECT pg_get_functiondef('crm_rls_allows(text)'::regprocedure) AS def");
    await db.pool.query("CREATE OR REPLACE FUNCTION crm_rls_allows(row_sub text) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true'");
    try {
      const broken = await isolation(app, "SA", "SB");
      assert.equal(broken.ok, false, "a policy that shows every row must fail the trial");
    } finally {
      await db.pool.query(fn.def);
    }
  } finally {
    await setRls(db.pool, false);
  }
});

test("sub-account ids are validated", async () => {
  await assert.rejects(isolation(app, "SA", "SA"), /must differ/);
  await assert.rejects(isolation(app, "x'; DROP TABLE contacts; --", "SB"), /not a sub-account id/);
  await assert.rejects(timing(app, ""), /not a sub-account id/);
});
