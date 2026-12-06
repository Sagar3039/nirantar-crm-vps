/**
 * The 60 s cache behind GET /accounts/:a/phone/numbers (src/phone/numbersCache.js): reuse within the TTL, a miss when
 * the credentials change, one Twilio load for concurrent page loads, no caching of failures, off when ttlMs is 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createNumbersCache, credVersion } from "../src/phone/numbersCache.js";

function clock() {
  let t = 1_000_000;
  return { now: () => t, tick: (ms) => { t += ms; } };
}

test("reuses the answer within the TTL and loads again after it", async () => {
  const c = clock();
  const cache = createNumbersCache({ ttlMs: 60_000, now: c.now });
  let loads = 0;
  const load = async () => ({ n: ++loads });
  assert.deepEqual(await cache.get("S1", "v1", load), { n: 1 });
  c.tick(59_000);
  assert.deepEqual(await cache.get("S1", "v1", load), { n: 1 });
  c.tick(2_000);
  assert.deepEqual(await cache.get("S1", "v1", load), { n: 2 });
  assert.equal(loads, 2);
});

test("a different credentials version or clear() is a miss; sub-accounts do not share entries", async () => {
  const cache = createNumbersCache({ ttlMs: 60_000 });
  let loads = 0;
  const load = async () => ++loads;
  await cache.get("S1", "v1", load);
  assert.equal(await cache.get("S1", "v2", load), 2);
  assert.equal(await cache.get("S2", "v2", load), 3);
  cache.clear("S1");
  assert.equal(await cache.get("S1", "v2", load), 4);
  assert.equal(await cache.get("S2", "v2", load), 3);
});

test("concurrent page loads share one Twilio load", async () => {
  const cache = createNumbersCache({ ttlMs: 60_000 });
  let loads = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const load = async () => { loads += 1; await gate; return "numbers"; };
  const all = Promise.all([cache.get("S1", "v", load), cache.get("S1", "v", load), cache.get("S1", "v", load)]);
  release();
  assert.deepEqual(await all, ["numbers", "numbers", "numbers"]);
  assert.equal(loads, 1);
});

test("a failed load is not cached", async () => {
  const cache = createNumbersCache({ ttlMs: 60_000 });
  await assert.rejects(cache.get("S1", "v", async () => { throw new Error("Twilio down"); }), /Twilio down/);
  assert.equal(await cache.get("S1", "v", async () => "ok"), "ok");
});

test("ttlMs 0 turns the cache off", async () => {
  const cache = createNumbersCache({ ttlMs: 0 });
  let loads = 0;
  await cache.get("S1", "v", async () => ++loads);
  await cache.get("S1", "v", async () => ++loads);
  assert.equal(loads, 2);
  assert.equal(cache.size(), 0);
});

test("the entry count stays bounded", async () => {
  const cache = createNumbersCache({ ttlMs: 60_000, max: 3 });
  for (const id of ["A", "B", "C", "D", "E"]) await cache.get(id, "v", async () => id);
  assert.equal(cache.size(), 3);
});

test("credVersion changes with what changes the answer", () => {
  const base = { sub_account_id: "S1", account_sid: "AC1", updated_at: "2026-12-06T00:00:00Z", assigned_numbers: ["+1555"], default_number: "+1555", twiml_app_sid: "AP1" };
  assert.equal(credVersion(base), credVersion({ ...base }));
  for (const patch of [{ updated_at: "2026-12-06T00:00:01Z" }, { assigned_numbers: ["+1555", "+1666"] }, { default_number: "+1666" }, { twiml_app_sid: "AP2" }, { account_sid: "AC2" }]) {
    assert.notEqual(credVersion({ ...base, ...patch }), credVersion(base), JSON.stringify(patch));
  }
  assert.equal(credVersion(null), "none");
});
