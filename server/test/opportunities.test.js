/** Opportunities (pipelines, deals, board, links, views, jobs, outbox events, worker handlers) on a real PostgreSQL. */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS } from "./helpers/fixtures.js";
import { buildApp } from "../src/app.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { createWorker } from "../src/events/worker.js";
import { opportunityEventHandlers } from "../src/events/opportunityHandlers.js";
import { dealWriteFields, normalizeStages, validateStages, findStage, parseDealInput, currencyFor } from "../src/lib/dealModel.js";
import { planBulkUpdate } from "../src/jobs/opportunityHandlers.js";
import { dealActivityEntries } from "../src/lib/dealActivityModel.js";
import { restoreTimesOf } from "../src/lib/dealModel.js";

// People only this file needs (each test file runs in its own process).
Object.assign(USERS, {
  oppDelete: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { opportunities: { delete_deals: true } } },
  oppOff: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { opportunities: { enabled: false } } },
  oppNoEdit: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { opportunities: { edit_deals: false } } },
  restricted2: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], restrict_assigned_data: true },
});

let db;
let app;
let runner;
const config = { logger: false, streamSecret: "test-secret", corsOrigins: [] };

before(async () => {
  db = await startPg();
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
  runner = createJobRunner({ pool: db.pool, chunkSize: 3, leaseMs: 30000 });
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (method, url, uid = "agencyOwner", body, headers = {}) => app.inject({ method, url, headers: { ...auth(uid), ...headers }, ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, body, uid = "agencyOwner", code = 200) => {
  const r = await call(method, url, uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
const drain = async () => { while ((await runner.runOnce()) > 0); };
const deal = (body, uid = "agencyOwner") => ok("POST", "/v1/accounts/S1/deals", body, uid, 201).then((r) => r.deal);
const events = async (entityId) => (await db.pool.query("SELECT topic, changed, before, after, actor FROM outbox WHERE entity_id = $1 ORDER BY id", [entityId])).rows;
const job = (id) => ok("GET", `/v1/accounts/S1/jobs/${id}`).then((r) => r.job);
let pipes;
const cold = () => pipes.find((p) => p.id === "S1_cold");
const warm = () => pipes.find((p) => p.id === "S1_warm");

describe("pure model", () => {
  test("dealWriteFields: stage id + name, first stage on create, status times, lost fields cleared", () => {
    const pipeline = { id: "P", stages: normalizeStages([{ id: "a", name: "A" }, { id: "b", name: "B" }]) };
    const now = "2026-11-29T10:00:00.000Z";
    const c = dealWriteFields(null, { title: "x", value: "12.5" }, pipeline, { now, currency: "INR" });
    assert.deepEqual([c.pipeline_id, c.stage_id, c.stage, c.status, c.value, c.currency, c.last_stage_change, c.created_at], ["P", "a", "A", "open", 12.5, "INR", now, now]);
    const m = dealWriteFields({ ...c, id: "d" }, { stage: "b" }, pipeline, { now: "2026-11-30T00:00:00.000Z" });
    assert.equal(m.stage_id, "b");
    assert.equal(m.last_stage_change, "2026-11-30T00:00:00.000Z");
    const won = dealWriteFields(c, { status: "WON", lost_reason: "x" }, pipeline, { now });
    assert.equal(won.status, "won");
    assert.equal(won.won_at, now);
    assert.equal(won.lost_reason, null);
    const lost = dealWriteFields(c, { status: "lost", lost_reason: "Price" }, pipeline, { now });
    assert.equal(lost.lost_reason, "Price");
    assert.equal(lost.lost_at, now);
  });
  test("stages: normalize, validate, find by id then name", () => {
    const s = normalizeStages([{ name: " One " }, "Two", { id: "x", name: "Three", probability: 150, rot_days: -1 }]);
    assert.deepEqual(s.map((x) => [x.name, x.order, x.probability, x.rot_days]), [["One", 0, 10], ["Two", 1, 50], ["Three", 2, 100]].map((a) => [...a, null]));
    assert.match(s[0].id, /^stg_/);
    assert.equal(validateStages([{ name: "a" }, { name: "A " }]), 'Two stages are called "A". Stage names must be different.');
    assert.equal(validateStages([]), "A pipeline needs at least one stage.");
    assert.equal(findStage({ stage_id: "nope", stage: "two" }, s).name, "Two");
    assert.equal(currencyFor({ country: "IN" }), "INR");
    assert.equal(currencyFor({ data: { business_currency: "aed" } }), "AED");
  });
  test("parseDealInput keeps server keys out, custom field merges, unknown keys in extra", () => {
    const r = parseDealInput({ title: "T", value: "5", created_by: "x", skip_automation: true, "custom_fields.f1": 3, notes: "n", status: "open" });
    assert.deepEqual(r.patch, { title: "T", value: 5, status: "open" });
    assert.deepEqual(r.merges, { f1: 3 });
    assert.deepEqual(r.extra, { notes: "n" });
    assert.throws(() => parseDealInput({ status: "maybe" }), /status must be/);
    assert.throws(() => parseDealInput({ probability: 120 }), /between 0 and 100/);
  });
  test("bulk update plans", () => {
    assert.equal(planBulkUpdate({ status: "won" }, { kind: "status", status: "won" }), null);
    assert.deepEqual(planBulkUpdate({ pipeline_id: "A", stage_id: "s1", status: "open" }, { kind: "stage_status", pipeline_id: "A", stage_id: "s2", status: "won" }), { stage_id: "s2", status: "won" });
    assert.equal(planBulkUpdate({ pipeline_id: "A", stage_id: "s2", status: "won" }, { kind: "stage_status", pipeline_id: "A", stage_id: "s2", status: "won" }), null);
    assert.deepEqual(planBulkUpdate({ status: "won", probability: 100 }, { kind: "status", status: "open" }), { status: "open", probability: null });
    assert.deepEqual(planBulkUpdate({ pipeline_id: "B" }, { kind: "stage", pipeline_id: "A", stage_id: "s" }), { skip: "Now in another pipeline" });
    assert.deepEqual(planBulkUpdate({ tags: ["A", "b"] }, { kind: "tags", add: ["B", "c"], remove: ["a"] }), { tags: ["b", "c"] });
  });
});

describe("pipelines", () => {
  test("the first read seeds the three default pipelines once", async () => {
    const r = await ok("GET", "/v1/accounts/S1/pipelines");
    pipes = r.pipelines;
    assert.deepEqual(pipes.map((p) => p.id), ["S1_cold", "S1_hot", "S1_warm"], "default first, then by name (same creation time)");
    assert.equal(pipes.filter((p) => p.is_default).length, 1);
    assert.equal(cold().stages[0].id, "cold_new_lead");
    const again = await ok("GET", "/v1/accounts/S1/pipelines");
    assert.equal(again.pipelines.length, 3);
    assert.equal((await call("GET", "/v1/accounts/S1/pipelines", "outsider")).statusCode, 403);
  });
  test("create / rename / set default / delete an empty pipeline; validation; permissions", async () => {
    assert.equal((await call("POST", "/v1/accounts/S1/pipelines", "agencyOwner", { name: "X", stages: [{ name: "a" }, { name: "A" }] })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/pipelines", "viewer", { name: "X", stages: ["a"] })).statusCode, 403);
    const p = (await ok("POST", "/v1/accounts/S1/pipelines", { name: "Sales", stages: ["Lead", "Won"] }, "agencyOwner", 201)).pipeline;
    assert.equal(p.is_default, false);
    const r = await ok("PATCH", `/v1/accounts/S1/pipelines/${p.id}`, { name: "Sales 2" });
    assert.equal(r.pipeline.name, "Sales 2");
    assert.equal(r.job, undefined);
    await ok("POST", `/v1/accounts/S1/pipelines/${p.id}/default`, {});
    let list = (await ok("GET", "/v1/accounts/S1/pipelines")).pipelines;
    assert.deepEqual(list.filter((x) => x.is_default).map((x) => x.id), [p.id]);
    assert.equal((await call("DELETE", `/v1/accounts/S1/pipelines/${p.id}`, "staff")).statusCode, 403, "delete needs an explicit grant");
    await ok("DELETE", `/v1/accounts/S1/pipelines/${p.id}`, undefined, "oppDelete");
    list = (await ok("GET", "/v1/accounts/S1/pipelines")).pipelines;
    assert.equal(list.length, 3);
    assert.equal(list.filter((x) => x.is_default).length, 1, "the default passed on");
    await ok("POST", "/v1/accounts/S1/pipelines/S1_cold/default", {});
  });
});

describe("deals", () => {
  test("create: default pipeline, first stage, contact copies, currency, creator; restricted people own what they create", async () => {
    const c = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Asha", last_name: "Rao", email: "asha@x.test", phone: "9876543210", company: "Acme" }, "agencyOwner", 201)).contact;
    const d = await deal({ title: "Big one", value: 1000, contact_id: c.id, tags: ["Hot"] });
    assert.equal(d.pipeline_id, "S1_cold");
    assert.equal(d.stage_id, "cold_new_lead");
    assert.equal(d.stage, "New Lead");
    assert.equal(d.status, "open");
    assert.equal(d.contact_name, "Asha Rao");
    assert.equal(d.contact_company, "Acme");
    assert.equal(d.created_by, "agencyOwner");
    assert.ok(d.last_stage_change);
    const ev = await events(d.id);
    assert.deepEqual(ev.map((e) => e.topic), ["deal.created"]);
    assert.equal(ev[0].actor.id, "agencyOwner");
    const mine = await deal({ title: "Mine", owner_id: "someoneElse" }, "restricted");
    assert.equal(mine.owner_id, "restricted");
    assert.equal((await call("POST", "/v1/accounts/S1/deals", "viewer", { title: "x" })).statusCode, 403);
    assert.equal((await call("POST", "/v1/accounts/S1/deals", "oppOff", { title: "x" })).statusCode, 403, "module switched off");
    assert.equal((await call("POST", "/v1/accounts/S1/deals", "agencyOwner", { title: "x", pipeline_id: "nope" })).statusCode, 400);
  });

  test("stage move, status, owner: derived outbox topics; rename-only is not a move; If-Match", async () => {
    const d = await deal({ title: "Mover", value: 10 });
    const m = (await ok("POST", `/v1/accounts/S1/deals/${d.id}/move`, { stage_id: "cold_contacted" })).deal;
    assert.equal(m.stage, "Contacted");
    const w = (await ok("PATCH", `/v1/accounts/S1/deals/${d.id}`, { status: "won" })).deal;
    assert.ok(w.won_at);
    await ok("PATCH", `/v1/accounts/S1/deals/${d.id}`, { owner_id: "staff", owner_name: "Staff" });
    await ok("PATCH", `/v1/accounts/S1/deals/${d.id}`, { title: "Mover 2" });
    await ok("PATCH", `/v1/accounts/S1/deals/${d.id}`, { pipeline_id: "S1_warm" });
    const topics = (await events(d.id)).map((e) => e.topic);
    assert.deepEqual(topics, ["deal.created", "deal.updated", "deal.stage_changed", "deal.updated", "deal.status_changed", "deal.updated", "deal.assigned", "deal.updated", "deal.updated", "deal.stage_changed"]);
    const moved = (await ok("GET", `/v1/accounts/S1/deals/${d.id}`)).deal;
    assert.equal(moved.stage_id, "warm_contacted", "a pipeline move keeps a stage of the same name (dealWriteFields), else the first stage");
    const stale = await call("PATCH", `/v1/accounts/S1/deals/${d.id}`, "agencyOwner", { title: "x" }, { "if-match": String(moved.version - 1) });
    assert.equal(stale.statusCode, 409);
    // the stage-name write of a rename (stage_id unchanged) is not a stage move
    await db.pool.query("UPDATE deals SET stage = 'Lead In (renamed)' WHERE id = $1", [d.id]);
    assert.equal((await events(d.id)).at(-1).topic, "deal.updated");
    assert.equal((await call("PATCH", `/v1/accounts/S1/deals/${d.id}`, "oppNoEdit", { title: "x" })).statusCode, 403);
  });

  test("only assigned data: owner or follower only, everywhere", async () => {
    const other = await deal({ title: "Not yours", owner_id: "staff" });
    const followed = await deal({ title: "Followed", owner_id: "staff", follower_ids: ["restricted"] });
    assert.equal((await call("GET", `/v1/accounts/S1/deals/${other.id}`, "restricted")).statusCode, 404);
    assert.equal((await call("GET", `/v1/accounts/S1/deals/${followed.id}`, "restricted")).statusCode, 200);
    assert.equal((await call("PATCH", `/v1/accounts/S1/deals/${other.id}`, "restricted", { title: "x" })).statusCode, 404);
    const list = (await ok("GET", "/v1/accounts/S1/deals?status=all&limit=200", undefined, "restricted")).deals;
    assert.ok(list.every((d) => d.owner_id === "restricted" || d.follower_ids.includes("restricted")));
    assert.ok(list.some((d) => d.id === followed.id));
    const board = await ok("GET", "/v1/accounts/S1/pipelines/S1_cold/board?status=all", undefined, "restricted");
    assert.ok(board.stages.flatMap((s) => s.deals).every((d) => d.owner_id === "restricted" || d.follower_ids.includes("restricted")));
    assert.equal((await call("DELETE", "/v1/accounts/S1/pipelines/S1_hot", "restricted")).statusCode, 403);
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/pipelines", "restricted", { op: "move_pipeline", pipelineId: "S1_hot", toPipelineId: "S1_cold" })).statusCode, 403);
    // admins are never limited
    assert.equal((await call("GET", `/v1/accounts/S1/deals/${other.id}`, "subAdmin")).statusCode, 200);
  });

  test("delete: explicit grant; hard delete emits deal.deleted", async () => {
    const d = await deal({ title: "Bye" });
    assert.equal((await call("DELETE", `/v1/accounts/S1/deals/${d.id}`, "staff")).statusCode, 403);
    await ok("DELETE", `/v1/accounts/S1/deals/${d.id}`, undefined, "oppDelete");
    assert.equal((await call("GET", `/v1/accounts/S1/deals/${d.id}`)).statusCode, 404);
    assert.equal((await events(d.id)).at(-1).topic, "deal.deleted");
  });

  test("links to more contacts; a contact's deals", async () => {
    const a = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Link A" }, "agencyOwner", 201)).contact;
    const b = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Link B" }, "agencyOwner", 201)).contact;
    const d = await deal({ title: "Linked", contact_id: a.id });
    assert.equal((await ok("POST", `/v1/accounts/S1/deals/${d.id}/contacts`, { contactIds: [b.id], role: "Decision maker" })).linked, 1);
    assert.equal((await ok("POST", `/v1/accounts/S1/deals/${d.id}/contacts`, { contactIds: [b.id] })).linked, 0, "once");
    assert.equal((await call("POST", `/v1/accounts/S1/deals/${d.id}/contacts`, "agencyOwner", { contactIds: ["nope"] })).statusCode, 400);
    const linked = (await ok("GET", `/v1/accounts/S1/deals/${d.id}/contacts`)).contacts;
    assert.deepEqual(linked.map((l) => [l.contact_id, l.role]), [[b.id, "Decision maker"]]);
    assert.deepEqual((await ok("GET", `/v1/accounts/S1/contacts/${b.id}/deals`)).deals.map((x) => x.id), [d.id]);
    assert.deepEqual((await ok("GET", `/v1/accounts/S1/contacts/${a.id}/deals`)).deals.map((x) => x.id), [d.id]);
    await ok("POST", `/v1/accounts/S1/deals/${d.id}/contacts/unlink`, { contactIds: [b.id] });
    assert.equal((await ok("GET", `/v1/accounts/S1/contacts/${b.id}/deals`)).deals.length, 0);
  });
});

describe("board", () => {
  test("per stage counts, totals, weighted totals, first page and the next page of one column", async () => {
    const p = (await ok("POST", "/v1/accounts/S1/pipelines", { name: "Board", stages: [{ id: "b1", name: "One", probability: 10 }, { id: "b2", name: "Two", probability: 50 }] }, "agencyOwner", 201)).pipeline;
    for (let i = 0; i < 5; i++) await deal({ title: `One ${i}`, value: 100, pipeline_id: p.id, stage_id: "b1", tags: i % 2 ? ["VIP"] : [] });
    await deal({ title: "Two a", value: 200, pipeline_id: p.id, stage_id: "b2", probability: 80 });
    await deal({ title: "Won one", value: 999, pipeline_id: p.id, stage_id: "b2", status: "won" });
    // a deal whose stage the pipeline no longer has shows in the first column
    await db.pool.query("INSERT INTO deals (id, sub_account_id, pipeline_id, stage_id, stage, title, value) VALUES ('ghost1', 'S1', $1, 'gone', 'Gone', 'Ghost', 50)", [p.id]);
    const b = await ok("GET", `/v1/accounts/S1/pipelines/${p.id}/board?per_stage=2&sort=value&direction=desc`);
    const [one, two] = b.stages;
    assert.deepEqual([one.count, one.total, one.weighted], [6, 550, 55]);
    assert.deepEqual([two.count, two.total, two.weighted], [1, 200, 160], "won deals are not open; deal probability wins over the stage's");
    assert.equal(one.deals.length, 2);
    assert.ok(one.nextCursor);
    assert.equal(two.nextCursor, null);
    assert.equal(b.count, 7);
    const rest = await ok("GET", `/v1/accounts/S1/deals?pipeline_id=${p.id}&stage_id=b1&sort=value&direction=desc&limit=10&cursor=${encodeURIComponent(one.nextCursor)}`);
    assert.equal(rest.deals.length, 4);
    assert.ok(rest.deals.some((d) => d.id === "ghost1"));
    const all = await ok("GET", `/v1/accounts/S1/pipelines/${p.id}/board?status=all`);
    assert.equal(all.stages[1].count, 2);
    assert.equal(all.stages[1].weighted, 160 + 999);
    const vip = await ok("GET", `/v1/accounts/S1/pipelines/${p.id}/board?tag=vip`);
    assert.equal(vip.stages[0].count, 2);
    const q = await ok("GET", `/v1/accounts/S1/pipelines/${p.id}/board?q=two`);
    assert.deepEqual(q.stages.map((s) => s.count), [0, 1]);
    const val = await ok("GET", `/v1/accounts/S1/deals?pipeline_id=${p.id}&value_min=150&status=all`);
    assert.deepEqual(val.deals.map((d) => d.title).sort(), ["Two a", "Won one"]);
    const summary = await ok("GET", "/v1/accounts/S1/pipelines?summary=1");
    assert.equal(summary.summaries.find((s) => s.pipeline_id === p.id).open_count, 7);
  });

  test("filters: owner __me / __unassigned, stale only, sort by days in stage", async () => {
    const p = (await ok("POST", "/v1/accounts/S1/pipelines", { name: "Stale", stages: [{ id: "s1", name: "S", rot_days: 3 }] }, "agencyOwner", 201)).pipeline;
    const old = await deal({ title: "Old", pipeline_id: p.id, owner_id: "agencyOwner" });
    await deal({ title: "New", pipeline_id: p.id });
    await db.pool.query("UPDATE deals SET last_stage_change = now() - interval '10 days' WHERE id = $1", [old.id]);
    const stale = await ok("GET", `/v1/accounts/S1/pipelines/${p.id}/board?stale=1`);
    assert.deepEqual(stale.stages[0].deals.map((d) => d.title), ["Old"]);
    const me = await ok("GET", `/v1/accounts/S1/deals?pipeline_id=${p.id}&owner=__me`);
    assert.deepEqual(me.deals.map((d) => d.title), ["Old"]);
    const none = await ok("GET", `/v1/accounts/S1/deals?pipeline_id=${p.id}&owner=__unassigned`);
    assert.deepEqual(none.deals.map((d) => d.title), ["New"]);
    const days = await ok("GET", `/v1/accounts/S1/deals?pipeline_id=${p.id}&sort=days_in_stage&direction=desc`);
    assert.equal(days.deals[0].title, "Old", "longest in stage first");
  });
});

describe("saved views", () => {
  test("own and shared views; only the owner (or an admin for shared ones) changes them", async () => {
    const v = (await ok("POST", "/v1/accounts/S1/opportunity-views", { name: "Mine", filters: { status: "won" } }, "staff", 201)).view;
    assert.equal((await call("POST", "/v1/accounts/S1/opportunity-views", "staff", { name: "mine" })).statusCode, 409);
    const shared = (await ok("POST", "/v1/accounts/S1/opportunity-views", { name: "Team", shared: true }, "staff", 201)).view;
    const seen = (await ok("GET", "/v1/accounts/S1/opportunity-views", undefined, "viewer")).views.map((x) => x.id);
    assert.ok(seen.includes(shared.id) && !seen.includes(v.id));
    assert.equal((await call("PATCH", `/v1/accounts/S1/opportunity-views/${shared.id}`, "viewer", { name: "x" })).statusCode, 403);
    await ok("PATCH", `/v1/accounts/S1/opportunity-views/${shared.id}`, { name: "Team 2" }, "subAdmin");
    assert.equal((await call("DELETE", `/v1/accounts/S1/opportunity-views/${v.id}`, "viewer")).statusCode, 404);
    await ok("DELETE", `/v1/accounts/S1/opportunity-views/${v.id}`, undefined, "staff");
  });
});

describe("jobs", () => {
  test("stage delete moves its deals (a stage move); a rename writes the name only (not a move)", async () => {
    const p = (await ok("POST", "/v1/accounts/S1/pipelines", { name: "Stages", stages: [{ id: "x1", name: "Keep" }, { id: "x2", name: "Drop" }, { id: "x3", name: "Old name" }] }, "agencyOwner", 201)).pipeline;
    const drop = [];
    for (let i = 0; i < 4; i++) drop.push((await deal({ title: `D${i}`, pipeline_id: p.id, stage_id: "x2" })).id);
    const ren = await deal({ title: "R", pipeline_id: p.id, stage_id: "x3" });
    await db.pool.query("INSERT INTO deals (id, sub_account_id, pipeline_id, stage, title) VALUES ('nameonly1', 'S1', $1, 'Old name', 'Name only')", [p.id]);
    const r = await ok("PATCH", `/v1/accounts/S1/pipelines/${p.id}`, { stages: [{ id: "x1", name: "Keep" }, { id: "x3", name: "New name" }], moves: [{ from: { id: "x2" }, to: { id: "x1" } }] });
    assert.ok(r.actionId);
    assert.equal(r.job.module, "opportunities");
    await drain();
    const j = await job(r.actionId);
    assert.equal(j.status, "completed");
    assert.deepEqual([j.stats.moved, j.stats.renamed, j.stats.relinked], [4, 2, 1]);
    const rows = (await db.pool.query("SELECT id, stage_id, stage FROM deals WHERE pipeline_id = $1 ORDER BY id", [p.id])).rows;
    for (const id of drop) assert.deepEqual(rows.find((x) => x.id === id).stage_id, "x1");
    assert.equal(rows.find((x) => x.id === ren.id).stage, "New name");
    assert.deepEqual(rows.find((x) => x.id === "nameonly1"), { id: "nameonly1", stage_id: "x3", stage: "New name" });
    assert.ok((await events(drop[0])).some((e) => e.topic === "deal.stage_changed"));
    assert.ok(!(await events(ren.id)).some((e) => e.topic === "deal.stage_changed"), "rename is not a move");
    assert.ok(!(await events("nameonly1")).some((e) => e.topic === "deal.stage_changed"), "relink is not a move");
    assert.equal((await call("PATCH", `/v1/accounts/S1/pipelines/${p.id}`, "agencyOwner", { stages: [{ id: "x1", name: "Keep" }], moves: [{ from: { id: "x3" }, to: { id: "zz" } }] })).statusCode, 400);
  });

  test("move a whole pipeline and delete it; the default flag passes on", async () => {
    const p = (await ok("POST", "/v1/accounts/S1/pipelines", { name: "Doomed", stages: ["A"], is_default: true }, "agencyOwner", 201)).pipeline;
    for (let i = 0; i < 4; i++) await deal({ title: `M${i}`, pipeline_id: p.id });
    assert.equal((await call("DELETE", `/v1/accounts/S1/pipelines/${p.id}`, "oppDelete")).statusCode, 409, "still has deals");
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/pipelines", "staff", { op: "move_pipeline", pipelineId: p.id, toPipelineId: "S1_hot", deletePipeline: true })).statusCode, 403, "delete grant needed");
    const s = await ok("POST", "/v1/accounts/S1/jobs/pipelines", { op: "move_pipeline", pipelineId: p.id, toPipelineId: "S1_hot", toStageId: "hot_meeting", deletePipeline: true }, "agencyOwner", 201);
    await drain();
    const j = await job(s.actionId);
    assert.equal(j.status, "completed");
    assert.equal(j.stats.moved, 4);
    assert.equal(j.params.pipeline_deleted, true);
    const list = (await ok("GET", "/v1/accounts/S1/pipelines")).pipelines;
    assert.ok(!list.some((x) => x.id === p.id));
    assert.equal(list.find((x) => x.is_default).id, "S1_hot");
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM deals WHERE pipeline_id = 'S1_hot' AND stage_id = 'hot_meeting'")).rows[0].n, 4);
    await ok("POST", "/v1/accounts/S1/pipelines/S1_cold/default", {});
  });

  test("bulk update (status, tags, owner), delete, create from contacts; only-assigned skips", async () => {
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push((await deal({ title: `B${i}`, pipeline_id: "S1_warm", tags: ["a"] })).id);
    const st = await ok("POST", "/v1/accounts/S1/jobs/opportunities", { op: "update", ids: [...ids, "missing1"], params: { kind: "status", status: "lost", lost_reason: "Price" } }, "agencyOwner", 201);
    await drain();
    let j = await job(st.actionId);
    assert.deepEqual([j.status, j.stats.changed, j.stats.skipped], ["completed", 5, 1]);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM deals WHERE id = ANY ($1) AND status = 'lost' AND lost_reason = 'Price'", [ids])).rows[0].n, 5);
    const tg = await ok("POST", "/v1/accounts/S1/jobs/opportunities", { op: "update", filters: { pipeline_id: "S1_warm", tag: "a", status: "lost" }, params: { kind: "tags", add: ["B"], remove: ["A"] } }, "agencyOwner", 201);
    await drain();
    j = await job(tg.actionId);
    assert.equal(j.stats.changed, 5);
    assert.deepEqual((await db.pool.query("SELECT DISTINCT tags FROM deals WHERE id = ANY ($1)", [ids])).rows.map((r) => r.tags), [["B"]]);
    const ow = await ok("POST", "/v1/accounts/S1/jobs/opportunities", { op: "update", ids, params: { kind: "owner", owner_id: "restricted2", owner_name: "R2" } }, "agencyOwner", 201);
    await drain();
    assert.equal((await job(ow.actionId)).stats.changed, 5);
    // a restricted person's bulk action only touches their own
    const mineOnly = await ok("POST", "/v1/accounts/S1/jobs/opportunities", { op: "update", ids: [ids[0], (await deal({ title: "Other" })).id], params: { kind: "status", status: "open" } }, "restricted2", 201);
    await drain();
    j = await job(mineOnly.actionId);
    assert.deepEqual([j.stats.changed, j.stats.skipped], [1, 1]);
    assert.ok(j.errors.some((e) => /only assigned/.test(e.reason)));
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/opportunities", "staff", { op: "delete", ids })).statusCode, 403);
    const del = await ok("POST", "/v1/accounts/S1/jobs/opportunities", { op: "delete", ids }, "oppDelete", 201);
    await drain();
    assert.equal((await job(del.actionId)).stats.deleted, 5);
    const c1 = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Bulk", last_name: "One" }, "agencyOwner", 201)).contact;
    const cr = await ok("POST", "/v1/accounts/S1/jobs/opportunities", { op: "create_from_contacts", contactIds: [c1.id, "gone1"], params: { pipeline_id: "S1_hot", value: 50 } }, "agencyOwner", 201);
    await drain();
    j = await job(cr.actionId);
    assert.deepEqual([j.stats.created, j.stats.skipped], [1, 1]);
    const made = (await db.pool.query("SELECT * FROM deals WHERE contact_id = $1", [c1.id])).rows;
    assert.deepEqual([made.length, made[0].title, Number(made[0].value), made[0].stage_id, made[0].created_bulk_action_id], [1, "Bulk One Opportunity", 50, "hot_lead_in", cr.actionId]);
    // re-running the same job id would not duplicate (deterministic ids)

    // Contacts' "Manage opportunities": update existing (stage + status), or create the missing ones too.
    const c2 = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Bulk", last_name: "Two" }, "agencyOwner", 201)).contact;
    const up = await ok("POST", "/v1/accounts/S1/jobs/opportunities/manage", { mode: "update", contactIds: [c1.id, c2.id], params: { pipeline_id: "S1_hot", stage_id: "hot_meeting", status: "won" } }, "agencyOwner", 201);
    assert.equal(up.jobs.length, 1, "update only: no create job");
    await drain();
    let rows = (await db.pool.query("SELECT contact_id, stage_id, status FROM deals WHERE contact_id = ANY ($1) ORDER BY contact_id", [[c1.id, c2.id]])).rows;
    assert.deepEqual(rows.map((r) => [r.contact_id, r.stage_id, r.status]), [[c1.id, "hot_meeting", "won"]], "c2 has no deal and update mode makes none");
    const ups = await ok("POST", "/v1/accounts/S1/jobs/opportunities/manage", { mode: "upsert", contactIds: [c1.id, c2.id], params: { pipeline_id: "S1_hot", stage_id: "hot_lead_in", value: 9 } }, "agencyOwner", 201);
    assert.equal(ups.jobs.length, 2);
    await drain();
    rows = (await db.pool.query("SELECT contact_id, stage_id, status FROM deals WHERE contact_id = ANY ($1) AND pipeline_id = 'S1_hot'", [[c1.id, c2.id]])).rows;
    assert.equal(rows.length, 2, "one deal each, the existing one not duplicated");
    assert.ok(rows.every((r) => r.stage_id === "hot_lead_in"));
    for (const bad of [{ mode: "nope" }, { mode: "update", params: { pipeline_id: "S1_hot" } }, { mode: "update", params: { pipeline_id: "S1_hot", stage_id: "warm_followup" } }, { mode: "update", params: { pipeline_id: "S1_hot", status: "maybe" } }]) {
      assert.equal((await call("POST", "/v1/accounts/S1/jobs/opportunities/manage", "agencyOwner", { contactIds: [c1.id], ...bad })).statusCode, 400, JSON.stringify(bad));
    }
  });

  test("CSV import: rows, commit, creates contacts and deals, updates in update mode", async () => {
    const existing = await deal({ title: "Existing", pipeline_id: "S1_warm", tags: ["x"] });
    const start = await ok("POST", "/v1/accounts/S1/jobs/opportunity-imports", { fileName: "deals.csv", decided: { skipped: 1 }, params: { duplicate_mode: "update", create_contacts: true, skip_automation: true } }, "agencyOwner", 201);
    assert.equal(start.status, "preparing");
    const rows = [
      { _row: 2, title: "Imported A", kind: "create", patch: { title: "Imported A", value: "300", pipeline_id: "S1_warm", stage: "Follow Up", tags: ["csv"] }, contact: { key: "k1", data: { name: "Ravi Kumar", email: "ravi@x.test" } } },
      { _row: 3, title: "Imported B", kind: "create", patch: { title: "Imported B" }, contact: { key: "k1", data: { name: "Ravi Kumar", email: "ravi@x.test" } }, warnings: ["Unknown owner"] },
      { _row: 4, title: "Existing", kind: "update", deal_id: existing.id, patch: { value: 77, tags: ["y"], pipeline_id: "S1_hot" } },
      { _row: 5, title: "Gone", kind: "update", deal_id: "nope", patch: { value: 1 } },
    ];
    await ok("POST", `/v1/accounts/S1/jobs/${start.actionId}/rows`, { part: 0, rows });
    await ok("POST", `/v1/accounts/S1/jobs/${start.actionId}/commit`, { parts: 1 });
    await drain();
    const j = await job(start.actionId);
    assert.equal(j.status, "completed_with_errors");
    assert.deepEqual([j.stats.created, j.stats.updated, j.stats.contacts_created, j.stats.failed, j.stats.warnings, j.stats.skipped], [2, 1, 1, 1, 1, 1]);
    const a = (await db.pool.query("SELECT * FROM deals WHERE title = 'Imported A'")).rows[0];
    assert.deepEqual([a.stage_id, Number(a.value), a.skip_automation, a.source, a.contact_name], ["warm_followup", 300, true, "CSV import", "Ravi Kumar"]);
    const b = (await db.pool.query("SELECT * FROM deals WHERE title = 'Imported B'")).rows[0];
    assert.equal(b.contact_id, a.contact_id, "rows sharing a contact key share one new contact");
    assert.equal(b.pipeline_id, "S1_cold");
    const e = (await db.pool.query("SELECT * FROM deals WHERE id = $1", [existing.id])).rows[0];
    assert.deepEqual([Number(e.value), e.tags, e.pipeline_id], [77, ["x", "y"], "S1_warm"], "update fills, appends tags, never moves the pipeline");
    const created = (await events(a.id))[0];
    assert.equal(created.after.skip_automation, true, "workflows can skip import-created deals");
  });
});

describe("worker handlers", () => {
  test("contact changes reach its deals; deal changes roll up onto the contact without a contact event", async () => {
    const c = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Sync", email: "sync@x.test" }, "agencyOwner", 201)).contact;
    const d1 = await deal({ title: "S1", value: 100, contact_id: c.id });
    await deal({ title: "S2", value: 50, contact_id: c.id, pipeline_id: "S1_warm" });
    await deal({ title: "S3", value: 999, contact_id: c.id, status: "won" });
    await ok("PATCH", `/v1/accounts/S1/contacts/${c.id}`, { first_name: "Synced", company: "NewCo" });
    const w = createWorker({ pool: db.pool, handlers: opportunityEventHandlers });
    while ((await w.runOnce()) > 0);
    const d = (await db.pool.query("SELECT contact_name, contact_company FROM deals WHERE id = $1", [d1.id])).rows[0];
    assert.deepEqual(d, { contact_name: "Synced", contact_company: "NewCo" });
    const row = (await db.pool.query("SELECT extra FROM contacts WHERE id = $1", [c.id])).rows[0];
    assert.equal(row.extra.opportunity_value, 150);
    assert.equal(row.extra.pipeline, "Warm Opportunities");
    const contactEvents = (await db.pool.query("SELECT topic, changed FROM outbox WHERE entity_id = $1 ORDER BY id", [c.id])).rows;
    assert.ok(!contactEvents.some((e) => e.changed.includes("extra")), "the roll-up writes no contact event");
    const audit = (await db.pool.query("SELECT action FROM audit_log WHERE entity_id = $1 ORDER BY id", [d1.id])).rows.map((r) => r.action);
    assert.ok(audit[0] === "create" && audit.includes("update"));
    await ok("DELETE", `/v1/accounts/S1/contacts/${c.id}`, undefined, "agencyOwner");
    while ((await w.runOnce()) > 0);
    assert.equal((await db.pool.query("SELECT contact_deleted FROM deals WHERE id = $1", [d1.id])).rows[0].contact_deleted, true);
  });
});

describe("opportunity timeline, undo, card signals", () => {
  test("pure: entries like the Firebase board; undo; restore_times checks", () => {
    const b = { title: "T", stage_id: "a", stage: "A", pipeline_id: "P", status: "open", value: 5, currency: "INR" };
    assert.deepEqual(dealActivityEntries(null, b).map((e) => [e.title, e.description]), [["New Opportunity: T", 'Value: ₹5 in stage "A"']]);
    const moved = dealActivityEntries(b, { ...b, stage_id: "b", stage: "B", status: "lost", lost_reason: "Price", lost_note: "too high" });
    assert.deepEqual(moved.map((e) => [e.title, e.description]), [["Opportunity Moved: T", 'Stage changed from "A" to "B"'], ["Opportunity Marked Lost: T", "Lost reason: Price - too high"]]);
    assert.deepEqual(moved[0].extra, { from_stage_id: "a", to_stage_id: "b" });
    const other = dealActivityEntries(b, { ...b, pipeline_id: "Q", stage_id: "x", stage: "X" }, { pipelineName: () => "Warm" });
    assert.equal(other[0].description, 'Stage changed from "A" to "Warm › X"');
    assert.equal(dealActivityEntries(b, { ...b, status: "won" }, { undo: true })[0].title, "Opportunity Change Undone: T");
    assert.deepEqual(dealActivityEntries(b, { ...b, title: "x" }), []);
    assert.equal(restoreTimesOf(undefined), null);
    assert.deepEqual(restoreTimesOf({ won_at: null, last_stage_change: "2026-01-01T00:00:00Z" }), { won_at: null, last_stage_change: "2026-01-01T00:00:00.000Z" });
    assert.throws(() => restoreTimesOf({ created_at: "2026-01-01" }), /cannot be restored/);
    assert.throws(() => restoreTimesOf({ won_at: "2999-01-01" }), /past date/);
  });

  test("a person's moves / status changes / undo write Activity entries once; jobs and plain edits none; the Activity tab reads them", async () => {
    const c = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Timeline" }, "agencyOwner", 201)).contact;
    const d = await deal({ title: "Tl", value: 7, contact_id: c.id });
    const at = (await ok("GET", `/v1/accounts/S1/deals/${d.id}`)).deal.last_stage_change;
    await ok("POST", `/v1/accounts/S1/deals/${d.id}/move`, { stage_id: "cold_contacted" });
    await ok("PATCH", `/v1/accounts/S1/deals/${d.id}`, { title: "Tl" });
    const undone = (await ok("PATCH", `/v1/accounts/S1/deals/${d.id}`, { stage_id: d.stage_id, restore_times: { last_stage_change: at } })).deal;
    assert.equal(undone.last_stage_change, at, "the undo puts the stage time back");
    assert.equal((await call("PATCH", `/v1/accounts/S1/deals/${d.id}`, "agencyOwner", { restore_times: { won_at: "2999-01-01" } })).statusCode, 400);
    await ok("PATCH", `/v1/accounts/S1/deals/${d.id}`, { status: "won" });
    const w = createWorker({ pool: db.pool, handlers: opportunityEventHandlers });
    while ((await w.runOnce()) > 0);
    await db.pool.query("UPDATE outbox SET processed_at = NULL WHERE entity_id = $1", [d.id]);
    await db.pool.query("DELETE FROM outbox_deliveries WHERE handler = 'deal_activity'");
    while ((await w.runOnce()) > 0);
    const tab = (await ok("GET", `/v1/accounts/S1/deals/${d.id}/activity`)).activities;
    assert.deepEqual(tab.map((a) => a.title).reverse(), ["New Opportunity: Tl", "Opportunity Moved: Tl", "Opportunity Change Undone: Tl", "Opportunity Marked Won: Tl"], "once each, even when the events run again");
    assert.equal(tab[0].type, "opportunity");
    assert.equal(tab[0].deal_id, d.id);
    assert.equal(tab[0].contact_id, c.id);
    assert.equal(tab.find((a) => a.title.startsWith("Opportunity Moved")).to_stage_id, "cold_contacted");
    assert.equal((await call("GET", `/v1/accounts/S1/deals/${d.id}/activity`, "restricted")).statusCode, 404, "only assigned data");
  });

  test("card signals: tasks, notes, messages, upcoming appointments and states of the cards' contacts", async () => {
    const c = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Cards" }, "agencyOwner", 201)).contact;
    const ins = (id, type, extra = {}) => db.pool.query(
      "INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, data, created_at) VALUES ($1, 'S1', $2, $3, $4, $5, $6, now())",
      [id, c.id, type, extra.direction || null, extra.status || null, JSON.stringify(extra.data || {})],
    );
    await ins("cs_task", "task", { status: "pending", data: { due_date: "2020-01-01" } });
    await ins("cs_note", "note");
    await ins("cs_sms", "sms", { direction: "inbound" });
    await db.pool.query("INSERT INTO appointments (id, sub_account_id, contact_id, title, status, start_time, end_time) VALUES ('cs_appt', 'S1', $1, 'Call', 'scheduled', now() + interval '1 day', now() + interval '1 day 1 hour'), ('cs_old', 'S1', $1, 'Old', 'scheduled', now() - interval '1 day', now())", [c.id]);
    const r = await ok("POST", "/v1/accounts/S1/deals/card-signals", { contact_ids: [c.id, "nobody"] });
    assert.deepEqual(r.activities.map((a) => a.id).sort(), ["cs_note", "cs_sms", "cs_task"]);
    assert.deepEqual(r.appointments.map((a) => a.id), ["cs_appt"]);
    assert.deepEqual(r.states, []);
    assert.equal((await call("POST", "/v1/accounts/S1/deals/card-signals", "agencyOwner", { contact_ids: [] })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/deals/card-signals", "outsider", { contact_ids: [c.id] })).statusCode, 403);
  });
});
