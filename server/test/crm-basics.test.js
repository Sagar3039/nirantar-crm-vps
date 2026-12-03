/**
 * GHL basics end to end on a real PostgreSQL (docs/vps/PARITY_CRM.md): the dashboard's date-range widgets
 * (opportunity value / conversion / funnel, lead sources, tasks, appointments), opportunity stage / status changes
 * starting workflows through the real outbox, the stage filter of the opportunity list, and "only assigned data"
 * followers not changing the owner.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createWorker } from "../src/events/worker.js";
import { workflowHandlers } from "../src/workflows/handler.js";
import { createJobRunner } from "../src/jobs/runner.js";

let db;
let app;
let worker;
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [] } });
  await app.ready();
  worker = createWorker({ pool: db.pool, handlers: workflowHandlers() });
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (method, url, uid = "agencyOwner", body) => app.inject({ method, url, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, body, uid = "agencyOwner", code = 200) => {
  const r = await call(method, url, uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
const q = (sql, vals) => db.pool.query(sql, vals).then((r) => r.rows);
const pump = async () => { for (let n; (n = await worker.runOnce()) > 0;); };
const DAY = 86400000;

describe("opportunities: workflows, stage filter, followers", () => {
  test("a stage move and a status change made on the board start the matching workflows (real outbox)", async () => {
    await ok("GET", "/v1/accounts/S1/pipelines");
    const c = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Wendy" }, "agencyOwner", 201)).contact;
    const mk = async (name, trigger) => {
      const wf = (await ok("POST", "/v1/accounts/S1/workflows", { workflow: { name, triggers: [trigger], steps: [{ id: `s_${name}`, kind: "action", type: "add_tag", config: { tags: [name] } }], settings: { allow_reenrollment: true } } }, "agencyOwner", 201)).workflow;
      await ok("POST", `/v1/accounts/S1/workflows/${wf.id}/publish`, {});
      return wf;
    };
    const stageWf = await mk("stagewf", { id: "t_stage", type: "opportunity_stage_changed", config: { pipeline_id: "S1_cold", stage_id: "cold_contacted" } });
    const wonWf = await mk("wonwf", { id: "t_won", type: "opportunity_status_changed", config: { status: "won" } });
    await pump();
    const d = (await ok("POST", "/v1/accounts/S1/deals", { title: "Flow deal", value: 500, contact_id: c.id, pipeline_id: "S1_cold" }, "agencyOwner", 201)).deal;
    await ok("PATCH", `/v1/accounts/S1/deals/${d.id}`, { stage_id: "cold_contacted" }); // the board's drag (pgUpdateDeal)
    await pump();
    await ok("PATCH", `/v1/accounts/S1/deals/${d.id}`, { status: "lost", lost_reason: "Price" });
    await pump();
    assert.equal((await q("SELECT count(*)::int AS n FROM automation_runs WHERE automation_id = $1", [wonWf.id]))[0].n, 0, "lost is not won");
    await ok("PATCH", `/v1/accounts/S1/deals/${d.id}`, { status: "won" });
    await pump();
    const runs = await q("SELECT automation_id, trigger_type, contact_id FROM automation_runs WHERE automation_id = ANY($1::text[]) ORDER BY trigger_type", [[stageWf.id, wonWf.id]]);
    assert.deepEqual(runs.map((r) => [r.automation_id, r.trigger_type, r.contact_id]), [[stageWf.id, "opportunity_stage_changed", c.id], [wonWf.id, "opportunity_status_changed", c.id]]);
  });

  test("create opportunities from contacts: the stage may be named instead of given by id (API callers)", async () => {
    const c = (await ok("POST", "/v1/accounts/S1/contacts", { first_name: "Staged" }, "agencyOwner", 201)).contact;
    const job = await ok("POST", "/v1/accounts/S1/jobs/opportunities", { op: "create_from_contacts", contactIds: [c.id], params: { pipeline_id: "S1_cold", stage: "contacted", value: 5 } }, "agencyOwner", 201);
    const runner = createJobRunner({ pool: db.pool, chunkSize: 10, leaseMs: 30000 });
    while ((await runner.runOnce()) > 0);
    const rows = await q("SELECT stage_id FROM deals WHERE contact_id = $1", [c.id]);
    assert.deepEqual(rows.map((r) => r.stage_id), ["cold_contacted"], JSON.stringify(job));
  });

  test("the list filters by stage (board Filters > Stage)", async () => {
    const a = (await ok("POST", "/v1/accounts/S1/deals", { title: "In new", pipeline_id: "S1_cold", stage_id: "cold_new_lead" }, "agencyOwner", 201)).deal;
    const b = (await ok("POST", "/v1/accounts/S1/deals", { title: "In contacted", pipeline_id: "S1_cold", stage_id: "cold_contacted" }, "agencyOwner", 201)).deal;
    const r = await ok("GET", "/v1/accounts/S1/deals?status=all&pipeline_id=S1_cold&stage_id=cold_contacted&limit=200&total=1");
    assert.ok(r.deals.some((x) => x.id === b.id));
    assert.ok(!r.deals.some((x) => x.id === a.id));
    assert.ok(r.deals.every((x) => x.stage_id === "cold_contacted"));
  });

  test("'only assigned data': a follower cannot take or hand over the opportunity; the owner still can share it", async () => {
    const followed = (await ok("POST", "/v1/accounts/S1/deals", { title: "Followed", owner_id: "staff", follower_ids: ["restricted"] }, "agencyOwner", 201)).deal;
    assert.equal((await call("PATCH", `/v1/accounts/S1/deals/${followed.id}`, "restricted", { owner_id: "restricted" })).statusCode, 403);
    assert.equal((await call("PATCH", `/v1/accounts/S1/deals/${followed.id}`, "restricted", { owner_id: "agencyOwner" })).statusCode, 403);
    assert.equal((await call("PATCH", `/v1/accounts/S1/deals/${followed.id}`, "restricted", { title: "Followed (edited)" })).statusCode, 200, "other edits are fine");
    const mine = (await ok("POST", "/v1/accounts/S1/deals", { title: "Mine" }, "restricted", 201)).deal;
    assert.equal(mine.owner_id, "restricted");
    assert.equal((await call("PATCH", `/v1/accounts/S1/deals/${mine.id}`, "restricted", { owner_id: "staff" })).statusCode, 403, "not without following it (they would lose it)");
    await ok("PATCH", `/v1/accounts/S1/deals/${mine.id}`, { follower_ids: ["restricted"] }, "restricted");
    assert.equal((await call("PATCH", `/v1/accounts/S1/deals/${mine.id}`, "restricted", { owner_id: "staff" })).statusCode, 200, "the owner may hand it over and keep following");
  });
});

describe("dashboard date range", () => {
  test("opportunities, conversion, funnel, lead sources, tasks and appointments follow the range", async () => {
    const now = Date.now();
    // S2 is empty apart from what this test writes
    const A = "/v1/accounts/S2";
    const as = "otherOwner";
    await ok("GET", `${A}/pipelines`, undefined, as);
    const pipes = (await ok("GET", `${A}/pipelines`, undefined, as)).pipelines;
    const cold = pipes.find((p) => p.is_default);
    for (const [first, source] of [["A", "Facebook"], ["B", "Facebook"], ["C", "Website"], ["D", ""]]) {
      await ok("POST", `${A}/contacts`, { first_name: first, source }, as, 201);
    }
    const old = (await ok("POST", `${A}/contacts`, { first_name: "Old", source: "Referral" }, as, 201)).contact;
    await db.pool.query("UPDATE contacts SET created_at = now() - interval '90 days' WHERE id = $1", [old.id]);
    const mk = (title, value, extra = {}) => ok("POST", `${A}/deals`, { title, value, pipeline_id: cold.id, ...extra }, as, 201).then((r) => r.deal);
    const s0 = cold.stages[0].id;
    const s1 = cold.stages[1].id;
    await mk("Open 1", 100, { stage_id: s0, source: "Facebook" });
    await mk("Open 2", 50, { stage_id: s1 });
    const w = await mk("Win", 1000, { source: "Website" });
    const l = await mk("Lose", 200);
    const oldWin = await mk("Old win", 5000);
    await ok("PATCH", `${A}/deals/${w.id}`, { status: "won" }, as);
    await ok("PATCH", `${A}/deals/${l.id}`, { status: "lost" }, as);
    await ok("PATCH", `${A}/deals/${oldWin.id}`, { status: "won" }, as);
    await db.pool.query("UPDATE deals SET created_at = now() - interval '90 days', won_at = now() - interval '80 days' WHERE id = $1", [oldWin.id]);
    const today = new Date(now).toISOString().slice(0, 10);
    const yesterday = new Date(now - DAY).toISOString().slice(0, 10);
    const tomorrow = new Date(now + DAY).toISOString().slice(0, 10);
    for (const [title, due, status] of [["t1", yesterday, "pending"], ["t2", today, "pending"], ["t3", tomorrow, "pending"], ["t4", yesterday, "done"], ["t5", "", "pending"]]) {
      await ok("POST", `${A}/activities`, { activity: { type: "task", title, due_date: due, status } }, as, 201);
    }
    const appt = (title, days, status) => ok("POST", `${A}/appointments`, { title, start_time: new Date(now + days * DAY).toISOString(), end_time: new Date(now + days * DAY + 1800000).toISOString(), status }, as, 201);
    await appt("Past showed", -2, "showed");
    await appt("Past no show", -3, "no_show");
    await appt("Soon", 1, "confirmed");
    await appt("Later", 2, "scheduled");
    await appt("Way back", -60, "showed");
    await ok("POST", `${A}/blocked-times`, { start_time: new Date(now + DAY).toISOString() }, as, 201);

    const range = (from, to = now + 7 * DAY) => ok("GET", `${A}/dashboard?from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}&tz=UTC`, undefined, as).then((r) => r.range);
    const r = await range(now - 30 * DAY);
    assert.deepEqual(r.opportunities.created, { count: 4, value: 1350 });
    assert.deepEqual(r.opportunities.won, { count: 1, value: 1000 });
    assert.deepEqual(r.opportunities.lost, { count: 1, value: 200 });
    assert.equal(r.opportunities.conversion, 50);
    assert.equal(r.funnel.pipeline.id, cold.id);
    assert.deepEqual(r.funnel.stages.slice(0, 2).map((s) => [s.id, s.count, s.value]), [[s0, 1, 100], [s1, 1, 50]]);
    assert.ok("show_in_funnel" in r.funnel.stages[0]);
    assert.deepEqual(r.leadSources, [{ source: "Facebook", contacts: 2 }, { source: "Unknown", contacts: 1 }, { source: "Website", contacts: 1 }]);
    assert.deepEqual(r.dealSources.find((x) => x.source === "Website"), { source: "Website", count: 1, value: 1000, won: 1 });
    assert.deepEqual([r.tasks.overdue, r.tasks.today, r.tasks.upcoming, r.tasks.undated, r.tasks.open], [1, 1, 1, 1, 4], "'done' is done");
    assert.deepEqual(r.appointments.byStatus, { showed: 1, no_show: 1, confirmed: 1, scheduled: 1 });
    assert.deepEqual(r.appointments.upcoming.map((x) => x.title), ["Soon", "Later"], "no blocked time");
    // a longer range takes the older ones in
    const r2 = await range(now - 100 * DAY);
    assert.deepEqual(r2.opportunities.won, { count: 2, value: 6000 });
    assert.equal(r2.leadSources.find((x) => x.source === "Referral").contacts, 1);
    assert.equal(r2.appointments.byStatus.showed, 2);
    // the all-time numbers stay as they were
    const plain = await ok("GET", `${A}/dashboard`, undefined, as);
    assert.equal(plain.range, undefined);
    assert.equal(plain.tasks.pending, 4);
    // bad ranges, other people
    assert.equal((await call("GET", `${A}/dashboard?from=yesterday`, as)).statusCode, 400);
    assert.equal((await call("GET", `${A}/dashboard?from=${new Date(now).toISOString()}&to=${new Date(now - DAY).toISOString()}`, as)).statusCode, 400);
    assert.equal((await call("GET", `${A}/dashboard?from=${new Date(now - DAY).toISOString()}`, "staff")).statusCode, 403);
  });
});
