/**
 * Opportunity bulk jobs on the server (opportunities/dealJobs.js through bulkJobs.js OPS deals_update / deals_delete /
 * create_opportunities): batches of CHUNK_SIZE, a crash mid-batch redone without double counts or duplicates, cancel
 * between chunks, and the checks firestore.rules made on each browser write (Opportunities permissions, "only
 * assigned data", locked sub-accounts).
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk, batchLog } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
const hooks = require("../src/billing/hooks.js");
let locked = null;
hooks.checkNotLocked = async () => { if (locked) throw Object.assign(new Error(locked), { code: "permission-denied" }); };
hooks.checkCanSend = async () => {};
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });

const jobs = require("../src/bulkJobs");
const dealJobs = require("../src/opportunities/dealJobs");

const all = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v }));
const action = (id) => store.get(`BulkAction/${id}`);
const deal = (id) => store.get(`Deal/${id}`);
const chunks = (id) => all("BulkActionChunk").filter((c) => c.bulk_action_id === id);

const PROFILES = {
  owner: { email: "owner@x.com", display_name: "Olivia Owner", status: "active", agency_id: "ag1", role: "agency_owner" },
  staff: { email: "staff@x.com", full_name: "Sam Staff", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] },
  deleter: { email: "d@x.com", full_name: "Dee", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { opportunities: { delete: true } } },
  noEdit: { email: "ne@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { opportunities: { edit: false, create: false } } },
  oppsOff: { email: "off@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], permissions: { opportunities: { enabled: false } } },
  limited: { email: "l@x.com", full_name: "Lee Limited", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], restrict_assigned_data: true, permissions: { opportunities: { delete: true } } },
  viewer: { email: "v@x.com", status: "active", agency_id: "ag1", role: "viewer", assigned_subaccounts: ["s1"] },
};
const STAGES = [{ id: "st1", name: "New" }, { id: "st2", name: "Proposal" }, { id: "st3", name: "Negotiation" }];

function seed({ deals = 0, contacts = 0 } = {}) {
  store.clear(); batchLog.length = 0; locked = null;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "One", timezone: "Asia/Kolkata" });
  store.set("SubAccount/s2", { agency_id: "ag1", name: "Two" });
  for (const [uid, p] of Object.entries(PROFILES)) store.set(`Users/${uid}`, p);
  store.set("Pipeline/p1", { sub_account_id: "s1", name: "Sales", stages: STAGES });
  store.set("Pipeline/p2", { sub_account_id: "s1", name: "Renewals", stages: [{ id: "r1", name: "Due" }, { id: "r2", name: "Renewed" }] });
  store.set("Pipeline/px", { sub_account_id: "s2", name: "Other tenant", stages: [{ id: "x1", name: "X" }] });
  for (let i = 0; i < deals; i++) {
    store.set(`Deal/d${i}`, { sub_account_id: "s1", agency_id: "ag1", title: `Deal ${i}`, pipeline_id: "p1", stage_id: "st1", stage: "New", status: "open", value: 100, tags: ["old"], created_by: "owner" });
  }
  for (let i = 0; i < contacts; i++) store.set(`Contact/c${i}`, { sub_account_id: "s1", first_name: `C${i}`, last_name: "Doe", email: `c${i}@x.com` });
}
const req = (uid, data) => ({ auth: { uid, token: { email: PROFILES[uid]?.email } }, data: { accountId: "s1", ...data } });
const call = (uid, data) => jobs.handleBulkJobs(req(uid, data));
const start = (uid, op, ids, params) => call(uid, { action: "start", op, [op === "create_opportunities" ? "contactIds" : "dealIds"]: ids, params });
const ids = (n, prefix = "d") => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

async function runToEnd(actionId, { budgetMs } = {}) {
  for (let i = 0; i < 100; i++) {
    const a = action(actionId);
    if (!["queued", "in_progress", "scheduled"].includes(a.status)) return a;
    store.set(`BulkAction/${actionId}`, { ...a, next_run_at: null, lease_until: null });
    await jobs.processJob(actionId, budgetMs !== undefined ? { budgetMs } : {});
  }
  throw new Error("job never finished");
}

test("bulk status: chunks of 200, unchanged deals counted, every write goes through the deal rules, the bell links to Opportunities", async () => {
  seed({ deals: 450 });
  for (let i = 0; i < 10; i++) store.set(`Deal/d${i}`, { ...deal(`d${i}`), status: "won" });
  const res = await start("owner", "deals_update", ids(450), { operation: "status", status: "won", label: "Marked won" });
  let a = action(res.actionId);
  assert.strictEqual(a.type, "opportunities_update");
  assert.strictEqual(a.module, "opportunities");
  assert.strictEqual(a.runner, "server");
  assert.strictEqual(a.chunk_count, 3);
  assert.match(a.title, /Marked won \(450 opportunities\)/);
  a = await runToEnd(res.actionId);
  assert.strictEqual(a.status, "completed");
  assert.deepStrictEqual({ ...a.stats }, { processed: 450, succeeded: 450, failed: 0, skipped: 0, changed: 440, unchanged: 10 });
  assert.ok(batchLog.every((n) => n <= 500), `batch too big: ${batchLog}`);
  const d = deal("d200");
  assert.strictEqual(d.status, "won");
  assert.ok(d.won_at && d.last_status_change, "status timestamps from dealWriteFields");
  assert.strictEqual(d.lost_reason, null);
  assert.strictEqual(d.updated_by, "owner");
  assert.strictEqual(d.updated_by_source, "bulk_action");
  assert.strictEqual(d.updated_by_ref, res.actionId);
  assert.strictEqual(d.sub_account_id, "s1");
  assert.strictEqual(d.created_by, "owner", "an update never touches created_by");
  assert.ok(chunks(res.actionId).every((c) => c.status === "done"));
  assert.strictEqual(store.get(`AuditLog/${res.actionId}_finished`).action, "bulk_action.completed");
  assert.strictEqual(store.get(`Notification/bulk_${res.actionId}_done`).link, `/account/s1/opportunities?tab=bulk-actions&bulkAction=${res.actionId}`);
});

test("stage / pipeline / owner / tags: as the board decided them; legacy Opportunity docs are migrated; other tenants' deals are not found", async () => {
  seed({ deals: 5 });
  store.set("Deal/d4", { ...deal("d4"), pipeline_id: "p2", stage_id: "r1", stage: "Due" });
  store.set("Opportunity/old1", { sub_account_id: "s1", name: "Old one", pipeline_id: "p1", stage: "New", status: "open", monetary_value: 5 });
  store.set("Deal/foreign", { sub_account_id: "s2", title: "Theirs", pipeline_id: "px", status: "open" });
  let r = await start("owner", "deals_update", ["d0", "d1", "d4", "old1", "foreign", "nope"], { operation: "stage", pipeline_id: "p1", stage_id: "st2" });
  let a = await runToEnd(r.actionId);
  assert.strictEqual(deal("d0").stage_id, "st2");
  assert.strictEqual(deal("d0").stage, "Proposal");
  assert.ok(deal("d0").last_stage_change);
  assert.strictEqual(deal("d4").stage_id, "r1", "a deal in another pipeline keeps its stage");
  assert.strictEqual(deal("old1").migrated_from, "Opportunity");
  assert.strictEqual(deal("old1").stage_id, "st2");
  assert.strictEqual(deal("old1").title, undefined);
  assert.strictEqual(store.get("Opportunity/old1"), undefined, "the legacy copy is gone");
  assert.strictEqual(deal("foreign").stage_id, undefined, "another sub-account's deal is never touched");
  assert.deepStrictEqual({ ...a.stats }, { processed: 6, succeeded: 3, failed: 0, skipped: 3, changed: 3, unchanged: 0 });
  assert.ok(a.errors.some((e) => /Not in the "Sales" pipeline/.test(e.reason)));

  r = await start("owner", "deals_update", ["d0", "d1"], { operation: "pipeline", pipeline_id: "p2", stage_id: "r2" });
  await runToEnd(r.actionId);
  assert.deepStrictEqual([deal("d0").pipeline_id, deal("d0").stage_id, deal("d0").stage], ["p2", "r2", "Renewed"]);

  r = await start("owner", "deals_update", ["d0", "d1"], { operation: "owner", owner_id: "staff", owner_name: "Sam Staff" });
  await runToEnd(r.actionId);
  assert.deepStrictEqual([deal("d1").owner_id, deal("d1").owner_name], ["staff", "Sam Staff"]);

  r = await start("owner", "deals_update", ["d0", "d2"], { operation: "tags", add: ["Hot", "old"], remove: ["OLD"] });
  a = await runToEnd(r.actionId);
  assert.deepStrictEqual(deal("d2").tags, ["Hot", "old"], "removed, then added back once (any case)");
  assert.strictEqual(a.stats.changed, 2);

  await assert.rejects(start("owner", "deals_update", ["d0"], { operation: "stage", pipeline_id: "px", stage_id: "x1" }), /does not exist in this sub-account/);
  await assert.rejects(start("owner", "deals_update", ["d0"], { operation: "stage", pipeline_id: "p1", stage_id: "nope" }), /not in the "Sales" pipeline/);
  await assert.rejects(start("owner", "deals_update", ["d0"], { operation: "status", status: "maybe" }), /status must be one of/);
  await assert.rejects(start("owner", "deals_update", ["d0"], { operation: "rename" }), /operation must be one of/);
  await assert.rejects(start("owner", "deals_update", [], { operation: "status", status: "won" }), /Select at least one opportunity/);
});

test("permissions: Opportunities edit / delete / create, module switched off, viewers, a locked sub-account", async () => {
  seed({ deals: 3, contacts: 2 });
  await assert.rejects(start("viewer", "deals_update", ["d0"], { operation: "status", status: "won" }), /read-only/);
  await assert.rejects(start("noEdit", "deals_update", ["d0"], { operation: "status", status: "won" }), /permission to edit opportunities/);
  await assert.rejects(start("oppsOff", "deals_update", ["d0"], { operation: "status", status: "won" }), /permission/);
  await assert.rejects(start("staff", "deals_delete", ["d0"]), /permission to delete opportunities/, "delete needs an explicit grant");
  await assert.rejects(start("noEdit", "create_opportunities", ["c0"], { pipeline_id: "p1", stage_id: "st1" }), /permission to create opportunities/);
  locked = "Sub-account paused";
  await assert.rejects(start("owner", "deals_update", ["d0"], { operation: "status", status: "won" }), /paused/);
  locked = null;

  const r = await start("deleter", "deals_delete", ["d0", "d1"]);
  const a = await runToEnd(r.actionId);
  assert.strictEqual(a.type, "opportunities_delete");
  assert.strictEqual(a.stats.deleted, 2);
  assert.strictEqual(deal("d0"), undefined);
  assert.ok(deal("d2"), "not selected: kept");
  const entry = store.get(`AuditLog/bulk_${r.actionId}_d0_deleted`);
  assert.strictEqual(entry.action, "opportunity.deleted");
  assert.strictEqual(entry.actor.id, "deleter");
});

test("only assigned data: changes and deletes only owned / followed deals; opportunities they create are theirs", async () => {
  seed({ deals: 4, contacts: 2 });
  store.set("Deal/d0", { ...deal("d0"), owner_id: "limited" });
  store.set("Deal/d1", { ...deal("d1"), follower_ids: ["limited"] });
  let r = await start("limited", "deals_update", ids(4), { operation: "status", status: "lost", reason: "Price" });
  let a = await runToEnd(r.actionId);
  assert.strictEqual(a.params.restricted_uid, "limited");
  assert.strictEqual(deal("d0").status, "lost");
  assert.strictEqual(deal("d0").lost_reason, "Price");
  assert.strictEqual(deal("d1").status, "lost");
  assert.strictEqual(deal("d2").status, "open");
  assert.deepStrictEqual([a.stats.changed, a.stats.skipped], [2, 2]);
  assert.ok(a.errors.every((e) => e.reason === dealJobs.NOT_YOURS));

  r = await start("limited", "deals_delete", ["d1", "d3"]);
  a = await runToEnd(r.actionId);
  assert.strictEqual(deal("d1"), undefined);
  assert.ok(deal("d3"));

  r = await start("limited", "create_opportunities", ["c0", "c1"], { pipeline_id: "p1", stage: "Proposal", value: "250" });
  a = await runToEnd(r.actionId);
  assert.strictEqual(a.type, "opportunities_create");
  assert.strictEqual(a.module, "contacts", "listed with the contacts' bulk actions");
  const made = all("Deal").filter((d) => d.created_bulk_action_id === r.actionId);
  assert.strictEqual(made.length, 2);
  assert.ok(made.every((d) => d.owner_id === "limited" && d.created_by === "limited" && d.stage_id === "st2" && d.value === 250 && d.status === "open" && d.currency === "INR"));
  assert.strictEqual(made.find((d) => d.contact_id === "c0").title, "C0 Doe Opportunity");
});

test("a crash mid-batch: the chunk is redone, no deal is created twice, the counts stay right", async () => {
  seed({ contacts: 450 });
  const r = await start("owner", "create_opportunities", ids(450, "c"), { pipeline_id: "p1", stage_id: "st1", value: 10 });
  const origBatch = fakeDb.batch;
  let commits = 0;
  fakeDb.batch = () => {
    const b = origBatch.call(fakeDb);
    const commit = b.commit;
    b.commit = async () => {
      commits++;
      if (commits === 2) throw Object.assign(new Error("deadline exceeded"), { code: 4 });
      return commit();
    };
    return b;
  };
  try {
    const first = await jobs.processJob(r.actionId);
    assert.strictEqual(first.retrying, true);
  } finally {
    fakeDb.batch = origBatch;
  }
  assert.strictEqual(all("Deal").length, 200, "the first chunk is saved, the second not at all");
  const a = await runToEnd(r.actionId);
  assert.strictEqual(a.status, "completed");
  assert.strictEqual(all("Deal").length, 450);
  assert.deepStrictEqual({ ...a.stats }, { processed: 450, succeeded: 450, failed: 0, skipped: 0, created: 450 });
  assert.ok(all("Deal").every((d) => d.id === dealJobs.dealIdFor(r.actionId, d.contact_id)), "ids made from the job and the contact");
  // A chunk that fails for good is reported, the rest carries on.
  seed({ deals: 450 });
  const r2 = await start("owner", "deals_update", ids(450), { operation: "status", status: "won" });
  fakeDb.batch = () => {
    const b = origBatch.call(fakeDb);
    const commit = b.commit;
    let mine = false;
    let writes = 0;
    const update = b.update;
    // The second chunk's own batch (its deals + its mark) always fails; recording that failure still works.
    b.update = (ref, upd) => { writes++; if (String(ref.id || "").endsWith("_00001") && upd.status === "done") mine = true; return update(ref, upd); };
    b.commit = async () => { if (mine && writes > 2) throw new Error("boom"); return commit(); };
    return b;
  };
  try {
    const a2 = await runToEnd(r2.actionId);
    assert.strictEqual(a2.status, "completed_with_errors");
    assert.deepStrictEqual([a2.stats.processed, a2.stats.changed, a2.stats.failed], [450, 250, 200]);
  } finally {
    fakeDb.batch = origBatch;
  }
});

test("cancel between chunks: what is done stays done, the rest is cancelled", async () => {
  seed({ deals: 450 });
  const r = await start("owner", "deals_update", ids(450), { operation: "tags", add: ["vip"] });
  await jobs.processJob(r.actionId, { budgetMs: 0 }); // one chunk
  const out = await jobs.cancelJob(r.actionId);
  assert.strictEqual(out.cancelled, true);
  const a = action(r.actionId);
  assert.strictEqual(a.status, "cancelled");
  assert.strictEqual(a.stats.processed, 200);
  assert.strictEqual(all("Deal").filter((d) => d.tags.includes("vip")).length, 200);
  assert.deepStrictEqual(chunks(r.actionId).map((c) => c.status).sort(), ["cancelled", "cancelled", "done"]);
  assert.strictEqual(store.get(`AuditLog/${r.actionId}_finished`).action, "bulk_action.cancelled");
  // A worker holding the lease stops after its chunk.
  const r2 = await start("owner", "deals_update", ids(450), { operation: "tags", add: ["later"] });
  store.set(`BulkAction/${r2.actionId}`, { ...action(r2.actionId), lease_until: new Date(Date.now() + 60000).toISOString() });
  assert.strictEqual((await jobs.cancelJob(r2.actionId)).stopping, true);
  store.set(`BulkAction/${r2.actionId}`, { ...action(r2.actionId), lease_until: null });
  await jobs.processJob(r2.actionId);
  assert.strictEqual(action(r2.actionId).status, "cancelled");
  assert.strictEqual(all("Deal").filter((d) => d.tags.includes("later")).length, 0);
});

test("planDeal matches the board's makePatch", () => {
  const p = (x) => ({ operation: "status", ...x });
  assert.strictEqual(dealJobs.planDeal(p({ status: "won" }), { status: "won" }), null);
  assert.deepStrictEqual(dealJobs.planDeal(p({ status: "lost", lost_reason: "x", lost_note: null }), { status: "lost" }), { status: "lost", lost_reason: "x", lost_note: null });
  assert.deepStrictEqual(dealJobs.planDeal(p({ status: "open" }), { status: "won", probability: 100 }), { status: "open", probability: null });
  assert.strictEqual(dealJobs.planDeal({ operation: "owner", owner_id: null }, { owner_id: null }), null);
  assert.strictEqual(dealJobs.planDeal({ operation: "tags", add: ["A"], remove: [] }, { tags: ["a"] }), null);
  assert.deepStrictEqual(dealJobs.planDeal({ operation: "tags", add: [], remove: ["a"] }, { tags: ["A", "b"] }), { tags: ["b"] });
  assert.strictEqual(dealJobs.planDeal({ operation: "stage", pipeline_id: "p1", stage_id: "s2", stage: "Two" }, { pipeline_id: "p1", stage_id: "s2" }), null);
});
