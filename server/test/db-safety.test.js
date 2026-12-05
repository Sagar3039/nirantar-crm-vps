/**
 * Database safety settings (master plan 1.6, docs/vps/DB_SAFETY.md): every connection kind carries a statement
 * timeout and an idle-in-transaction timeout, a runaway query is cancelled, an abandoned transaction is ended, and
 * the admin status reports the role facts.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import pg from "pg";
import { startPg } from "./helpers/pg.js";
import { poolOptions, TIMEOUTS } from "../src/db/poolOptions.js";
import { dbSafety } from "../src/db/safety.js";

let db;
before(async () => { db = await startPg(); });
after(async () => { await db?.stop(); });

test("each connection kind has both timeouts, and the worker / scripts allow long batched jobs", () => {
  for (const kind of ["api", "worker", "script"]) {
    const o = poolOptions(kind, { connectionString: "postgres://x", env: {} });
    assert.ok(o.statement_timeout > 0 && o.idle_in_transaction_session_timeout > 0, kind);
    assert.equal(o.application_name, `nirantar-${kind}`);
  }
  assert.equal(TIMEOUTS.api.statement_timeout, 30000);
  assert.ok(TIMEOUTS.worker.statement_timeout >= TIMEOUTS.api.statement_timeout);
  assert.ok(TIMEOUTS.worker.idle_in_transaction_session_timeout >= 120000, "a job chunk may wait on DNS / provider calls");
  assert.equal(poolOptions("api", { env: { DB_STATEMENT_TIMEOUT_MS: "5000" } }).statement_timeout, 5000);
  assert.throws(() => poolOptions("nope"));
});

test("the API, the worker and the ops scripts open their pools with these options", () => {
  const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  assert.match(src("index.js"), /poolOptions\("api"/);
  assert.match(src("worker.js"), /poolOptions\("worker"/);
  assert.match(src("ops/lastActivityBackfill.js"), /poolOptions\("script"/);
  assert.match(src("ops/contactDataFix.js"), /poolOptions\("script"/);
  const roles = readFileSync(new URL("../../deploy/vps/postgres/roles.sh", import.meta.url), "utf8");
  assert.match(roles, /ALTER ROLE nirantar_api\s+SET statement_timeout = '60s'/);
  assert.match(roles, /ALTER ROLE nirantar_api\s+SET idle_in_transaction_session_timeout = '2min'/);
});

test("a pool with the API options is in force on the server, and a runaway statement is cancelled", async () => {
  const pool = new pg.Pool(poolOptions("api", { connectionString: db.url, max: 1, env: {} }));
  try {
    assert.equal((await pool.query("SHOW statement_timeout")).rows[0].statement_timeout, "30s");
    assert.equal((await pool.query("SHOW idle_in_transaction_session_timeout")).rows[0].idle_in_transaction_session_timeout, "1min");
  } finally { await pool.end(); }
  const quick = new pg.Pool(poolOptions("api", { connectionString: db.url, max: 1, env: { DB_STATEMENT_TIMEOUT_MS: "200" } }));
  try {
    await assert.rejects(quick.query("SELECT pg_sleep(2)"), (e) => e.code === "57014");
  } finally { await quick.end(); }
});

test("a transaction left idle is ended by the server", async () => {
  const c = new pg.Client(poolOptions("worker", { connectionString: db.url, env: { DB_IDLE_TX_TIMEOUT_MS: "300" } }));
  c.on("error", () => {});
  await c.connect();
  await c.query("BEGIN");
  await c.query("SELECT 1");
  await new Promise((r) => setTimeout(r, 1200));
  await assert.rejects(c.query("SELECT 1"));
  await c.end().catch(() => {});
});

test("dbSafety reports the role, its timeouts and the tables it owns", async () => {
  const r = await dbSafety(db.pool);
  assert.equal(typeof r.role, "string");
  assert.equal(typeof r.ownedTables, "number");
  assert.ok("statementTimeout" in r && "idleInTransactionTimeout" in r && "bypassRls" in r);
});
