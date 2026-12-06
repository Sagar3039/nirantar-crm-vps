/**
 * Retention (src/ops/retention.js, housekeeping in src/events/handlers.js): old outbox events, their
 * outbox_deliveries, the migration's import_doc_versions and the old Recycle Bin are deleted in small batches -
 * never one statement for everything (production: ~100k outbox events and ~500k deliveries come due on one day, under
 * a 60 s statement_timeout). Recent rows, undelivered events and young parked events stay.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { batchDelete, pruneOutbox, pruneImportDocVersions, purgeRecycleBin } from "../src/ops/retention.js";
import { housekeeping } from "../src/events/handlers.js";

let db;
const count = async (sql, p = []) => Number((await db.pool.query(sql, p)).rows[0].n);

async function events(n, { processedDaysAgo = null, lastError = null } = {}) {
  const { rows } = await db.pool.query(
    `INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, processed_at, last_error)
     SELECT 'S1', 'contact.updated', 'contact', 'c' || g, $2, $3 FROM generate_series(1, $1) g RETURNING id`,
    [n, processedDaysAgo == null ? null : new Date(Date.now() - processedDaysAgo * 86_400_000), lastError]);
  const ids = rows.map((r) => r.id);
  await db.pool.query(
    "INSERT INTO outbox_deliveries (event_id, handler) SELECT id, h FROM unnest($1::bigint[]) id, unnest(ARRAY['audit','last_activity','score']) h", [ids]);
  return ids;
}

before(async () => {
  db = await startPg();
  await db.pool.query(`CREATE TABLE IF NOT EXISTS import_doc_versions (
    collection text NOT NULL, id text NOT NULL, sub_account_id text, create_time timestamptz, update_time timestamptz, export_name text,
    loaded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (collection, id))`);
});
after(async () => { await db?.stop(); });

describe("batchDelete", () => {
  test("deletes in batches of the given size, one statement each, and stops at maxBatches", async () => {
    await db.pool.query("CREATE TABLE rt_t (id bigserial PRIMARY KEY, old boolean)");
    await db.pool.query("INSERT INTO rt_t (old) SELECT g <= 25 FROM generate_series(1, 30) g");
    const statements = [];
    const spy = { query: (sql, p) => { statements.push(sql); return db.pool.query(sql, p); } };
    assert.equal(await batchDelete(spy, { table: "rt_t", where: "old", batch: 10, maxBatches: 2, pauseMs: 0 }), 20);
    assert.equal(statements.length, 2);
    assert.ok(statements.every((s) => /LIMIT 10\)$/.test(s)), statements[0]);
    assert.equal(await batchDelete(db.pool, { table: "rt_t", where: "old", batch: 10, pauseMs: 0 }), 5, "the rest on the next run");
    assert.equal(await count("SELECT count(*) n FROM rt_t"), 5);
  });
});

describe("outbox", () => {
  test("delivered events older than 7 days go with their deliveries; recent, pending and young parked ones stay", async () => {
    await db.pool.query("TRUNCATE outbox CASCADE");
    const old = await events(45, { processedDaysAgo: 8 });
    const recent = await events(5, { processedDaysAgo: 2 });
    const pending = await events(3);
    const parkedYoung = await events(2, { processedDaysAgo: 10, lastError: "boom" });
    const parkedOld = await events(4, { processedDaysAgo: 31, lastError: "boom" });
    const r = await pruneOutbox(db.pool, { batch: 10, pauseMs: 0 });
    assert.deepEqual(r, { delivered: 45, parked: 4 });
    const left = (await db.pool.query("SELECT id FROM outbox ORDER BY id")).rows.map((x) => x.id);
    assert.deepEqual(left, [...recent, ...pending, ...parkedYoung]);
    assert.equal(await count("SELECT count(*) n FROM outbox_deliveries WHERE event_id = ANY($1::bigint[])", [[...old, ...parkedOld]]), 0);
    assert.equal(await count("SELECT count(*) n FROM outbox_deliveries"), left.length * 3);
  });
});

describe("import_doc_versions", () => {
  test("rows loaded more than 30 days ago go in batches; newer stay; a database without the table is fine", async () => {
    await db.pool.query(`INSERT INTO import_doc_versions (collection, id, loaded_at)
      SELECT 'contacts', 'old' || g, now() - interval '40 days' FROM generate_series(1, 23) g
      UNION ALL SELECT 'contacts', 'new' || g, now() - interval '3 days' FROM generate_series(1, 4) g`);
    assert.equal(await pruneImportDocVersions(db.pool, { batch: 5, pauseMs: 0 }), 23);
    assert.equal(await count("SELECT count(*) n FROM import_doc_versions"), 4);
    await db.pool.query("ALTER TABLE import_doc_versions RENAME TO import_doc_versions_x");
    try { assert.equal(await pruneImportDocVersions(db.pool), 0); } finally { await db.pool.query("ALTER TABLE import_doc_versions_x RENAME TO import_doc_versions"); }
  });
});

describe("Recycle Bin and housekeeping", () => {
  test("contacts in the bin for 30+ days are purged in batches; younger and live ones stay", async () => {
    await db.pool.query(`INSERT INTO contacts (id, sub_account_id, first_name, deleted_at)
      SELECT 'rb_old_' || g, 'S1', 'x', now() - interval '31 days' FROM generate_series(1, 12) g
      UNION ALL SELECT 'rb_young_' || g, 'S1', 'x', now() - interval '5 days' FROM generate_series(1, 2) g
      UNION ALL SELECT 'rb_live_' || g, 'S1', 'x', NULL FROM generate_series(1, 2) g`);
    assert.equal(await purgeRecycleBin(db.pool, { batch: 5, pauseMs: 0 }), 12);
    assert.equal(await count("SELECT count(*) n FROM contacts WHERE id LIKE 'rb_%'"), 4);
  });

  test("housekeeping runs all of it and reports each count", async () => {
    await db.pool.query("TRUNCATE outbox CASCADE");
    await events(7, { processedDaysAgo: 9 });
    await db.pool.query("INSERT INTO import_doc_versions (collection, id, loaded_at) VALUES ('c', 'hk1', now() - interval '60 days')");
    const r = await housekeeping(db.pool, { batch: { batch: 3, pauseMs: 0 } });
    assert.equal(r.prunedEvents, 7);
    assert.equal(r.prunedParkedEvents, 0);
    assert.equal(r.prunedImportDocVersions, 1);
    assert.equal(typeof r.purgedContacts, "number");
  });
});
