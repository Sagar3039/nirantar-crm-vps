/**
 * The event worker's claim reads only undelivered events (migration 999zzp_perf_outbox_claim.sql): with a backlog
 * behind many delivered events, PostgreSQL used to walk outbox_pkey past every delivered row on each poll.
 * This fails if the claim index goes away or the claim query stops matching it.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { claimSql } from "../src/events/worker.js";

let db;
before(async () => { db = await startPg(); });
after(async () => { await db?.stop(); });

function scans(plan, out = []) {
  if (plan["Index Name"] || plan["Node Type"]) out.push({ node: plan["Node Type"], index: plan["Index Name"] || null, alias: plan.Alias || null, removed: plan["Rows Removed by Filter"] || 0 });
  for (const p of plan.Plans || []) scans(p, out);
  return out;
}

for (const table of ["outbox", "platform_events"]) {
  test(`${table}: the claim index exists and is partial on undelivered rows`, async () => {
    const { rows } = await db.pool.query("SELECT indexdef FROM pg_indexes WHERE tablename = $1 AND indexname = $2", [table, `${table}_claim`]);
    assert.equal(rows.length, 1, `${table}_claim missing`);
    assert.match(rows[0].indexdef, /\(id\) WHERE \(processed_at IS NULL\)/);
  });
}

test("outbox: a backlog behind 30k delivered events is claimed through outbox_claim, not by walking the primary key", async () => {
  await db.pool.query(`INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, after, processed_at)
                       SELECT 'S1', 'contact.updated', 'contact', 'c' || g, jsonb_build_object('pad', repeat('x', 400)), now()
                       FROM generate_series(1, 30000) g`);
  await db.pool.query(`INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id)
                       SELECT 'S1', 'contact.created', 'contact', 'n' || g FROM generate_series(1, 3000) g`);
  await db.pool.query("ANALYZE outbox");
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    const sql = claimSql("outbox").replace("$1", "100");
    const { rows } = await client.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`);
    await client.query("ROLLBACK");
    const plan = rows[0]["QUERY PLAN"][0].Plan;
    const inner = scans(plan).filter((s) => s.alias === "outbox_1" || (s.alias === "outbox" && s.index !== "outbox_pkey"));
    assert.ok(inner.some((s) => s.index === "outbox_claim"), `claim did not use outbox_claim: ${JSON.stringify(scans(plan))}`);
    const removed = scans(plan).reduce((n, s) => n + s.removed, 0);
    assert.ok(removed < 1000, `the claim filtered out ${removed} delivered rows`);
  } finally {
    client.release();
  }
});
