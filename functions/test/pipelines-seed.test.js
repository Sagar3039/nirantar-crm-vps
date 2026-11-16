// Run with: cd functions && node --test test/pipelines-seed.test.js
const test = require("node:test");
const assert = require("node:assert");
const { makeAgencyDb } = require("./helpers/agencyFakeDb");
const { ensureDefaultPipelines, defaultPipelineDocs, DEFAULT_PIPELINES } = require("../src/lib/pipelines");
const { createBillingService } = require("../src/billing/service");
const { mock } = require("../src/billing/provider");

const pipelinesOf = (db, sub) => [...db.store.entries()]
  .filter(([k, v]) => k.startsWith("Pipeline/") && v.sub_account_id === sub)
  .map(([k, v]) => ({ id: k.slice("Pipeline/".length), ...v }));

test("default pipelines: fixed ids, cold is the default, stage ids unique and prefixed by the pipeline", () => {
  const docs = defaultPipelineDocs("acc1", "ag1", "2026-11-16T00:00:00.000Z");
  assert.deepEqual(docs.map((d) => d.id), ["acc1_cold", "acc1_warm", "acc1_hot"]);
  assert.deepEqual(docs.map((d) => d.name), ["Cold Opportunities", "Warm Opportunities", "Hot Opportunities"]);
  assert.deepEqual(docs.map((d) => d.is_default), [true, false, false]);
  const all = docs.flatMap((d) => d.stages.map((s) => s.id));
  assert.equal(new Set(all).size, all.length, "no stage id is shared between pipelines");
  for (const d of docs) {
    const key = d.id.split("_").pop();
    for (const [i, s] of d.stages.entries()) {
      assert.ok(s.id.startsWith(`${key}_`), s.id);
      assert.equal(s.order, i);
      assert.equal(typeof s.probability, "number");
      assert.ok(s.color);
    }
    assert.equal(d.sub_account_id, "acc1");
    assert.equal(d.agency_id, "ag1");
    assert.deepEqual(d.lost_reasons, []);
  }
  assert.equal(DEFAULT_PIPELINES.find((p) => p.key === "cold").stages[0].name, "New Lead");
});

test("ensureDefaultPipelines creates them once and never touches a sub-account that has a pipeline", async () => {
  const db = makeAgencyDb();
  const created = await ensureDefaultPipelines(db, "acc1", "ag1");
  assert.equal(created.length, 3);
  assert.equal(pipelinesOf(db, "acc1").length, 3);
  assert.equal((await ensureDefaultPipelines(db, "acc1", "ag1")).length, 0);
  assert.equal(pipelinesOf(db, "acc1").length, 3);

  db.store.set("Pipeline/own", { name: "Mine", sub_account_id: "acc2", stages: [] });
  assert.equal((await ensureDefaultPipelines(db, "acc2", "ag1")).length, 0);
  assert.deepEqual(pipelinesOf(db, "acc2").map((p) => p.id), ["own"]);
  assert.deepEqual(await ensureDefaultPipelines(db, "", "ag1"), []);
});

test("creating a sub-account seeds the default pipelines", async () => {
  const db = makeAgencyDb();
  const svc = createBillingService({ db, provider: mock, clock: () => Date.UTC(2026, 10, 16) });
  const sub = await svc.createSubAccount("ag1", { name: "Client" }, { createdBy: "u1", skipLimits: true });
  const ps = pipelinesOf(db, sub.id);
  assert.deepEqual(ps.map((p) => p.id).sort(), [`${sub.id}_cold`, `${sub.id}_hot`, `${sub.id}_warm`]);
  assert.ok(ps.every((p) => p.agency_id === "ag1"));
});
