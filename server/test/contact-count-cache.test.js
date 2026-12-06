/**
 * The 30 s cache of exact contact totals (src/repo/contactCountCache.js): reuse while nothing changed, a miss right
 * after a write in the sub-account (outbox version) or a different filter / user, other sub-accounts unaffected,
 * concurrent requests share one count, failures are not cached, off when ttlMs is 0, and the API routes use it.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createContactCountCache, createVersionedCache, countKey } from "../src/repo/contactCountCache.js";

let db;
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  await db.pool.query(`INSERT INTO contacts (id, sub_account_id, first_name, status)
                       SELECT 'c' || g, 'S1', 'N' || g, CASE WHEN g % 2 = 0 THEN 'customer' ELSE 'lead' END FROM generate_series(1, 40) g`);
  await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, status) SELECT 'o' || g, 'S2', 'O' || g, 'lead' FROM generate_series(1, 5) g");
});
after(async () => { await db?.stop(); });

/** The pool, counting the count(*) statements it runs. */
function spy() {
  const s = { counts: 0, query: (sql, values) => { if (/SELECT count\(\*\)::int AS n FROM contacts/.test(sql)) s.counts += 1; return db.pool.query(sql, values); } };
  return s;
}

describe("versioned cache", () => {
  test("TTL, version change, single flight, failures", async () => {
    let t = 0;
    const c = createVersionedCache({ ttlMs: 30_000, now: () => t });
    let loads = 0;
    const load = async () => ++loads;
    assert.equal(await c.get("k", "v1", load), 1);
    t = 29_000;
    assert.equal(await c.get("k", "v1", load), 1);
    assert.equal(await c.get("k", "v2", load), 2, "new version");
    t = 60_000;
    assert.equal(await c.get("k", "v2", load), 3, "expired");
    let release;
    const gate = new Promise((r) => { release = r; });
    const slow = async () => { loads += 1; await gate; return "x"; };
    const all = Promise.all([c.get("s", "v", slow), c.get("s", "v", slow)]);
    release();
    assert.deepEqual(await all, ["x", "x"]);
    assert.equal(loads, 4, "one load for two waiting requests");
    await assert.rejects(c.get("f", "v", async () => { throw new Error("boom"); }), /boom/);
    assert.equal(await c.get("f", "v", async () => "ok"), "ok");
  });

  test("the key ignores the request clock, keeps time zone, filters and the assigned-only user", () => {
    const f = (now, tz = "UTC", extra = {}) => ({ status: "lead", ...extra, filterCtx: { now, tz, customFields: { a: { field_type: "text" } } } });
    assert.equal(countKey("S1", f(new Date(1))), countKey("S1", f(new Date(2))));
    assert.notEqual(countKey("S1", f(1)), countKey("S1", f(1, "Asia/Kolkata")));
    assert.notEqual(countKey("S1", f(1)), countKey("S1", f(1, "UTC", { q: "ann" })));
    assert.notEqual(countKey("S1", f(1)), countKey("S2", f(1)));
    assert.notEqual(countKey("S1", f(1), "u1"), countKey("S1", f(1), "u2"));
  });
});

describe("contact count cache on PostgreSQL", () => {
  test("reused until a write in the sub-account; other sub-accounts and filters are separate", async () => {
    const cache = createContactCountCache({ ttlMs: 30_000 });
    const s = spy();
    assert.equal(await cache.count(s, "S1", {}), 40);
    assert.equal(await cache.count(s, "S1", {}), 40);
    assert.equal(s.counts, 1, "second request: no count");
    assert.equal(await cache.count(s, "S1", { status: "lead" }), 20);
    assert.equal(s.counts, 2, "another filter is another entry");
    assert.equal(await cache.count(s, "S2", {}), 5);
    // A write in S1 (insert, update, soft delete): the next count is fresh.
    await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, status) VALUES ('new1', 'S1', 'New', 'lead')");
    assert.equal(await cache.count(s, "S1", {}), 41);
    assert.equal(await cache.count(s, "S1", { status: "lead" }), 21);
    await db.pool.query("UPDATE contacts SET status = 'customer' WHERE id = 'new1'");
    assert.equal(await cache.count(s, "S1", { status: "lead" }), 20);
    await db.pool.query("UPDATE contacts SET deleted_at = now() WHERE id = 'c1'");
    assert.equal(await cache.count(s, "S1", {}), 40);
    const before = s.counts;
    assert.equal(await cache.count(s, "S2", {}), 5, "S2 did not change: still cached");
    assert.equal(s.counts, before);
  });

  test("ttlMs 0 counts every time", async () => {
    const cache = createContactCountCache({ ttlMs: 0 });
    const s = spy();
    await cache.count(s, "S1", {});
    await cache.count(s, "S1", {});
    assert.equal(s.counts, 2);
  });

  test("the count and list routes answer from the cache and see a new contact at once", async () => {
    const app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [] } });
    await app.ready();
    try {
      const get = async (url) => {
        const r = await app.inject({ method: "GET", url, headers: auth("agencyOwner") });
        assert.equal(r.statusCode, 200, r.body);
        return r.json();
      };
      const first = (await get("/v1/accounts/S1/contacts/count")).total;
      assert.equal((await get("/v1/accounts/S1/contacts?limit=5&total=1")).total, first);
      await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, status) VALUES ('new2', 'S1', 'Newer', 'lead')");
      assert.equal((await get("/v1/accounts/S1/contacts/count")).total, first + 1);
      assert.equal((await get("/v1/accounts/S1/contacts?limit=5&total=1")).total, first + 1);
    } finally {
      await app.close();
    }
  });
});
