/**
 * Custom dashboards (src/dashboards) on a real PostgreSQL: who sees / changes / deletes which dashboard, versions,
 * sharing, the default, the layout rules, and the numbers of every widget (with the date range, pipeline and owner
 * filters, "only assigned data", the module permissions and the payments permission, and no other sub-account's rows).
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS, SUBS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { METRICS, cleanLayout, cleanRange } from "../src/dashboards/model.js";
import { purgeSubAccount } from "../src/billing/purge.js";
import { buildApp } from "../src/app.js";

const person = (full_name, extra = {}) => ({ status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], full_name, email: `${full_name.toLowerCase()}@example.test`, ...extra });
Object.assign(USERS, {
  ann: person("Ann"), ben: person("Ben"), cat: person("Cat"), rob: person("Rob", { restrict_assigned_data: true }),
  noPay: person("Nopay", { permissions: { payments: { view_payments: false } } }), noDeals: person("Nodeals", { permissions: { opportunities: { enabled: false } } }),
  noConv: person("Noconv", { permissions: { conversations: { enabled: false } } }), both: person("Both", { assigned_subaccounts: ["S1", "S3"] }),
});
Object.assign(SUBS, { S3: { id: "S3", agency_id: "A1" } });

let db;
let app;
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "test-secret", corsOrigins: [] } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (method, url, uid, body, acc = "S1") => app.inject({ method, url: `/v1/accounts/${acc}/dashboards${url}`, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, uid, body, code = 200, acc = "S1") => {
  const r = await call(method, url, uid, body, acc);
  assert.equal(r.statusCode, code, `${method} ${url} as ${uid}: ${r.body}`);
  return r.json();
};
const status = async (...a) => (await call(...a)).statusCode;
const make = async (uid, name, extra = {}, acc = "S1") => (await ok("POST", "", uid, { name, ...extra }, 201, acc)).dashboard;
const names = async (uid, acc = "S1") => (await ok("GET", "", uid, undefined, 200, acc)).dashboards.map((d) => d.name);

describe("dashboards", () => {
  test("a private one is its owner's alone, admins included", async () => {
    const d = await make("ann", "  Ann   board ", { layout: [{ metric: "funnel" }] });
    assert.equal(d.name, "Ann board");
    assert.equal(d.visibility, "private");
    assert.equal(d.owner_name, "Ann");
    assert.equal(d.version, 1);
    assert.equal(d.layout[0].chart, "funnel");
    assert.ok((await names("ann")).includes("Ann board"));
    for (const uid of ["ben", "subAdmin", "agencyOwner", "owner1"]) {
      assert.ok(!(await names(uid)).includes("Ann board"), uid);
      assert.equal(await status("GET", `/${d.id}`, uid), 404, uid);
      assert.equal(await status("PATCH", `/${d.id}`, uid, { version: 1, name: "x" }), 404, uid);
      assert.equal(await status("POST", `/${d.id}/duplicate`, uid, {}), 404, uid);
      assert.equal(await status("DELETE", `/${d.id}`, uid), 404, uid);
    }
    assert.equal(await status("POST", "/default", "subAdmin", { id: d.id }), 404);
  });

  test("shared with everyone: all see it, only the owner and admins change it", async () => {
    const d = await make("ann", "Team board", { visibility: "everyone" });
    const ben = (await ok("GET", "", "ben")).dashboards.find((x) => x.id === d.id);
    assert.equal(ben.can_edit, false);
    assert.equal(ben.shared_with, undefined);
    assert.equal(await status("PATCH", `/${d.id}`, "ben", { version: 1, name: "x" }), 403);
    assert.equal(await status("DELETE", `/${d.id}`, "ben"), 403);
    const viewer = await ok("GET", "", "viewer");
    assert.equal(viewer.can_create, false);
    assert.equal(await status("POST", "", "viewer", { name: "x" }), 403);
    assert.equal(await status("POST", `/${d.id}/duplicate`, "viewer", {}), 403);

    const up = (await ok("PATCH", `/${d.id}`, "subAdmin", { version: 1, name: "Team" })).dashboard;
    assert.equal(up.name, "Team");
    assert.equal(up.owner_id, "ann", "the owner stays the owner");
    assert.equal(await status("PATCH", `/${d.id}`, "subAdmin", { version: 2, visibility: "private" }), 403, "an admin cannot hide it for its owner");
    await ok("DELETE", `/${d.id}`, "subAdmin");
    assert.equal(await status("GET", `/${d.id}`, "ann"), 404);
  });

  test("shared with chosen people of the sub-account", async () => {
    const d = await make("ann", "For Ben", { visibility: "people", shared_with: ["ben", "ben"] });
    assert.deepEqual(d.shared_with, ["ben"]);
    assert.ok((await names("ben")).includes("For Ben"));
    assert.ok(!(await names("cat")).includes("For Ben"));
    assert.equal(await status("GET", `/${d.id}`, "cat"), 404);
    assert.ok((await names("subAdmin")).includes("For Ben"), "admins see shared ones");
    for (const uid of ["outsider", "unassigned", "suspended", "nobody"]) assert.equal(await status("PATCH", `/${d.id}`, "ann", { version: 1, shared_with: [uid] }), 400, uid);
    const all = (await ok("PATCH", `/${d.id}`, "ann", { version: 1, visibility: "everyone" })).dashboard;
    assert.deepEqual(all.shared_with, []);
    assert.ok((await names("cat")).includes("For Ben"));
  });

  test("a copy is private and belongs to the person who made it", async () => {
    const d = await make("ann", "Original", { visibility: "everyone", layout: [{ id: "w1", metric: "calls", chart: "donut" }] });
    const copy = (await ok("POST", `/${d.id}/duplicate`, "ben", { name: "Original (copy)" }, 201)).dashboard;
    assert.deepEqual([copy.name, copy.visibility, copy.owner_id, copy.is_default, copy.can_edit], ["Original (copy)", "private", "ben", false, true]);
    assert.deepEqual(copy.layout, d.layout);
    assert.equal(await status("GET", `/${copy.id}`, "ann"), 404);
  });

  test("version: the second of two saves is refused", async () => {
    const d = await make("ann", "Edited twice", { visibility: "everyone" });
    const first = (await ok("PATCH", `/${d.id}`, "ann", { version: 1, layout: [{ metric: "tasks" }] })).dashboard;
    assert.equal(first.version, 2);
    const r = await call("PATCH", `/${d.id}`, "subAdmin", { version: 1, layout: [] });
    assert.equal(r.statusCode, 409);
    assert.equal(r.json().error.code, "conflict");
    assert.equal((await ok("GET", `/${d.id}`, "ann")).dashboard.layout.length, 1, "the first save is kept");
    assert.equal(await status("PATCH", `/${d.id}`, "ann", { name: "x" }), 400, "no version");
  });

  test("default: admins only, shared with everyone only, one at a time", async () => {
    const a = await make("ann", "Def A", { visibility: "everyone" });
    const b = await make("ann", "Def B", { visibility: "everyone" });
    const p = await make("subAdmin", "Def P");
    const current = async () => (await ok("GET", "", "ben")).dashboards.filter((x) => x.is_default).map((x) => x.name);
    assert.equal(await status("POST", "/default", "ann", { id: a.id }), 403);
    assert.equal(await status("POST", "/default", "subAdmin", { id: p.id }), 412);
    await ok("POST", "/default", "subAdmin", { id: a.id });
    await ok("POST", "/default", "subAdmin", { id: b.id });
    assert.deepEqual(await current(), ["Def B"]);
    assert.equal(await status("POST", "/default", "subAdmin", { id: "nope" }), 404);
    await ok("PATCH", `/${b.id}`, "ann", { version: 1, visibility: "private" });
    assert.deepEqual(await current(), [], "a private one cannot stay the default");
    await ok("POST", "/default", "subAdmin", { id: a.id });
    await ok("POST", "/default", "subAdmin", { id: null });
    assert.deepEqual(await current(), []);
  });

  test("other sub-accounts and signed-out people get nothing", async () => {
    const d = await make("both", "In S3", { visibility: "everyone" }, "S3");
    assert.deepEqual(await names("both", "S3"), ["In S3"]);
    for (const [m, u, b] of [["GET", `/${d.id}`], ["PATCH", `/${d.id}`, { version: 1, name: "x" }], ["POST", `/${d.id}/duplicate`, {}], ["DELETE", `/${d.id}`]]) assert.equal(await status(m, u, "both", b), 404, `${m} from S1`);
    for (const uid of ["ann", "outsider", "pending"]) {
      assert.equal(await status("GET", "", uid, undefined, "S3"), 403, uid);
      assert.equal(await status("POST", "/data", uid, { widgets: [], from: "2026-01-01", to: "2026-02-01" }, "S3"), 403, uid);
    }
    assert.equal((await app.inject({ method: "GET", url: "/v1/accounts/S1/dashboards" })).statusCode, 401);
  });

  test("what a dashboard may hold", async () => {
    for (const body of [{}, { name: " " }, { name: "x".repeat(81) }, { name: "x", visibility: "public" }, { name: "x", layout: {} }, { name: "x", layout: [{ metric: "constructor" }] },
      { name: "x", layout: [{ metric: "funnel", chart: "line" }] }, { name: "x", layout: [{ metric: "funnel", pipeline_id: "a b; --" }] }, { name: "x", layout: Array(31).fill({ metric: "tasks" }) }]) {
      assert.equal(await status("POST", "", "cat", body), 400, JSON.stringify(body).slice(0, 80));
    }
    assert.deepEqual(await names("cat").then((l) => l.filter((n) => n === "x")), []);
    const [w, w2, t] = cleanLayout([{ id: "a", metric: "calls", sql: "drop", owner_id: "u1", pipeline_id: "p1", width: 5, height: "huge" }, { id: "a", metric: "tasks", width: 12, height: "small" }, { metric: "text", text: " hi " }]);
    assert.deepEqual(w, { id: "a", metric: "calls", chart: "bar", title: "", width: 6, height: "medium", owner_id: "u1" });
    assert.notEqual(w2.id, "a");
    assert.deepEqual([w2.width, w2.height, t.text], [12, "small", "hi"]);
    assert.equal(cleanRange({ from: "2026-01-01", to: "2026-02-01", tz: "+05:30" }, "Asia/Kolkata").tz, "Asia/Kolkata");
  });
});

describe("widget numbers", () => {
  const RANGE = { from: "2026-06-01T00:00:00Z", to: "2026-07-01T00:00:00Z", tz: "UTC" };
  const IN = "2026-06-10T10:00:00Z";
  const OLD = "2026-01-10T10:00:00Z";
  let n = 0;
  const add = async (table, row) => {
    const full = { id: `t${++n}`, sub_account_id: "S1", ...row };
    const cols = Object.keys(full);
    await db.pool.query(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`, cols.map((c) => full[c]));
    return full.id;
  };
  const data = async (uid, widgets, range = RANGE, acc = "S1") => {
    const r = await ok("POST", "/data", uid, { widgets, ...range }, 200, acc);
    return r.results.map((x) => (x.error ? { error: x.error.code } : x.data));
  };
  const one = async (uid, metric, chart, extra = {}, range = RANGE) => (await data(uid, [{ metric, chart, ...extra }], range))[0];
  const rowsOf = (d, col = d.main) => Object.fromEntries(d.rows.map((r) => [r.label ?? r.key, r[col]]));
  let bobContact;

  before(async () => {
    const stages = JSON.stringify([{ id: "s1", name: "New", order: 1 }, { id: "s2", name: "Talk", order: 2 }, { id: "s3", name: "Close", order: 3, show_in_pie: false }]);
    await add("pipelines", { id: "p1", name: "Sales", is_default: true, stages });
    await add("pipelines", { id: "p2", name: "Other", stages: JSON.stringify([{ id: "o1", name: "Only" }]) });
    await add("pipelines", { id: "px", sub_account_id: "S2", name: "Foreign", is_default: true, stages });

    bobContact = await add("contacts", { source: "Facebook", status: "customer", assigned_to: "rob", created_at: IN });
    const c2 = await add("contacts", { source: " Facebook ", status: "Lead", assigned_to: "ann", created_at: "2026-06-11T23:30:00Z" });
    await add("contacts", { source: null, status: null, created_at: IN });
    await add("contacts", { source: "Deleted", created_at: IN, deleted_at: IN });
    await add("contacts", { source: "Old", created_at: OLD });
    await add("contacts", { sub_account_id: "S2", source: "Foreign", created_at: IN });

    const deal = (row) => add("deals", { title: "d", created_at: IN, updated_at: IN, ...row });
    await deal({ pipeline_id: "p1", stage_id: "s1", value: 100, owner_id: "ann", source: "Ads" });
    await deal({ stage_id: "s2", value: 50, owner_id: "rob", source: "Ads" }); // no pipeline: the default one's
    await deal({ pipeline_id: "p1", stage_id: "s2", value: 400, status: "won", won_at: IN, owner_id: "ann", source: "Web" });
    await deal({ pipeline_id: "p1", stage_id: "s2", value: 70, status: "lost", lost_at: IN, owner_id: "ben", follower_ids: ["rob"] });
    await deal({ pipeline_id: "p1", stage_id: "s1", value: 900, status: "won", won_at: "2026-06-20T00:00:00Z", owner_id: "rob", created_at: OLD });
    await deal({ pipeline_id: "p2", stage_id: "o1", value: 5, owner_id: "ann" });
    await deal({ sub_account_id: "S2", pipeline_id: "px", stage_id: "s1", value: 100000, owner_id: "ann" });

    const day = (k) => new Date(Date.now() + k * 86400000).toISOString().slice(0, 10);
    const task = (status_, due, assignee, extra = {}) => add("activities", { type: "task", status: status_, data: JSON.stringify({ ...(due ? { due_date: due } : {}), assignee_id: assignee }), ...extra });
    await task("pending", day(-2), "ann");
    await task("pending", day(0), "rob");
    await task("pending", day(3), "rob@example.test");
    await task("pending", null, "ben");
    await task("completed", day(-2), "ann");
    await task("pending", day(-2), "ann", { sub_account_id: "S2" });

    const appt = (status_, owner_uid, extra = {}) => add("appointments", { status: status_, owner_uid, start_time: IN, ...extra });
    await appt("confirmed", "ann");
    await appt("showed", "rob");
    await appt("no-show", "ben", { contact_id: bobContact });
    await appt("blocked", "ann");
    await appt("confirmed", "ann", { start_time: OLD });
    await appt("confirmed", "ann", { sub_account_id: "S2" });

    const act = (type, direction, status_, extra = {}) => add("activities", { type, direction, status: status_, created_at: IN, ...extra });
    await act("call", "outbound", "completed", { sender_id: "ann" });
    await act("call", "outbound", "busy", { data: JSON.stringify({ agent_uid: "rob" }) });
    await act("call", "inbound", "missed", { contact_id: bobContact });
    await act("call", "inbound", "no-answer", { contact_id: c2 });
    await act("call", "outbound", "completed", { created_at: OLD });
    await act("sms", "outbound", "sent", { sender_id: "ann" });
    await act("sms", "outbound", "sent", { sender_id: "workflow" });
    await act("sms", "inbound", "received", { contact_id: bobContact });
    await act("email", "outbound", "sent", { sender_id: "ben" });
    await act("note", "internal", null);
    await act("sms", "inbound", "received", { sub_account_id: "S2" });

    const pay = (amount_cents, doc = {}, extra = {}) => add("pay_transactions", { status: "succeeded", amount_cents, doc: JSON.stringify({ currency: "usd", ...doc }), created_at: IN, ...extra });
    await pay(10000, {}, { contact_id: bobContact });
    await pay(5000, { refunded_cents: 2000 }, { status: "partially_refunded" });
    await pay(700, { currency: "eur" });
    await pay(99900, {}, { status: "failed" });
    await pay(99900, {}, { status: "refunded" });
    await pay(99900, { mode: "test" });
    await pay(99900, { duplicate_payment: true });
    await pay(99900, {}, { created_at: OLD });
    await pay(99900, {}, { sub_account_id: "S2" });
  });

  test("contacts: new ones, by status, by source, by owner", async () => {
    assert.deepEqual(await one("ann", "contacts_new", "number"), { kind: "number", unit: "count", value: 3 });
    assert.equal((await one("ann", "contacts_new", "number", { owner_id: "ann" })).value, 1);
    assert.deepEqual(rowsOf(await one("ann", "contacts_status", "donut")), { lead: 2, customer: 1 });
    const src = await one("ann", "lead_sources", "bar");
    assert.deepEqual(src.rows, [{ key: "Facebook", label: "Facebook", count: 2 }, { key: "", label: null, count: 1 }]);
  });

  test("over time: every day of the range, in the viewer's zone; weeks and months for longer ranges", async () => {
    const days = await one("ann", "contacts_new", "line");
    assert.equal(days.bucket, "day");
    assert.equal(days.points.length, 30);
    assert.deepEqual(days.points.filter((p) => p.value), [{ t: "2026-06-10", value: 2 }, { t: "2026-06-11", value: 1 }]);
    const india = await one("ann", "contacts_new", "line", {}, { from: "2026-05-31T18:30:00Z", to: "2026-06-30T18:30:00Z", tz: "Asia/Kolkata" });
    assert.equal(india.points.length, 30);
    assert.equal(india.points[0].t, "2026-06-01");
    assert.deepEqual(india.points.filter((p) => p.value).map((p) => p.t), ["2026-06-10", "2026-06-12"]);
    assert.equal((await one("ann", "contacts_new", "bar", {}, { ...RANGE, from: "2026-04-01T00:00:00Z" })).bucket, "week");
    const months = await one("ann", "contacts_new", "line", {}, { ...RANGE, from: "2025-07-01T00:00:00Z" });
    assert.deepEqual([months.bucket, months.points.length, months.points.filter((p) => p.value).map((p) => [p.t, p.value])], ["month", 12, [["2026-01-01", 1], ["2026-06-01", 3]]]);
  });

  test("opportunities: new, status, value, won, conversion, sources", async () => {
    assert.equal((await one("ann", "opportunities_new", "number")).value, 5);
    assert.deepEqual(await one("ann", "opportunities_new", "number", { measure: "value" }), { kind: "number", unit: "money", value: 625, count: 5 });
    assert.equal((await one("ann", "opportunities_new", "number", { pipeline_id: "p1" })).value, 4, "the default pipeline has those without one");
    assert.equal((await one("ann", "opportunities_new", "number", { pipeline_id: "p2" })).value, 1);
    assert.equal((await one("ann", "opportunities_new", "number", { pipeline_id: "px" })).value, 0, "another sub-account's pipeline");
    assert.deepEqual(rowsOf(await one("ann", "opportunity_status", "donut")), { open: 3, won: 1, lost: 1 });
    assert.deepEqual(rowsOf(await one("ann", "opportunity_value", "bar")), { open: 155, won: 400, lost: 70 });
    assert.equal((await one("ann", "opportunity_value", "number")).value, 625);
    assert.deepEqual(await one("ann", "opportunities_won", "number", { measure: "value" }), { kind: "number", unit: "money", value: 1300, count: 2 });
    assert.deepEqual((await one("ann", "opportunities_won", "line")).points.filter((p) => p.value), [{ t: "2026-06-10", value: 1 }, { t: "2026-06-20", value: 1 }]);
    assert.deepEqual(await one("ann", "conversion_rate", "number"), { kind: "number", unit: "percent", value: 66.7, won: 2, count: 3 });
    assert.equal((await one("ann", "conversion_rate", "number", {}, { ...RANGE, from: "2020-01-01T00:00:00Z", to: "2020-02-01T00:00:00Z" })).value, null);
    const src = await one("ann", "opportunity_sources", "table");
    assert.deepEqual(src.rows, [{ key: "", label: null, count: 2, won: 0, amount: 75 }, { key: "Ads", label: "Ads", count: 2, won: 0, amount: 150 }, { key: "Web", label: "Web", count: 1, won: 1, amount: 400 }]);
  });

  test("funnel and stages: the default pipeline unless one is chosen", async () => {
    const f = await one("ann", "funnel", "funnel");
    assert.equal(f.pipeline, "Sales");
    // created in the range: 1 open in New, 1 open in Talk, 1 lost in Talk, 1 won (= every stage)
    assert.deepEqual(f.rows.map((r) => [r.label, r.count, r.amount]), [["New", 4, 620], ["Talk", 3, 520], ["Close", 1, 400], [null, 1, 400]]);
    const st = await one("ann", "stage_distribution", "bar");
    assert.deepEqual(st.rows.map((r) => [r.label, r.count, r.amount]), [["New", 1, 100], ["Talk", 1, 50]], "open ones only; Close is hidden from charts");
    assert.equal((await one("ann", "stage_distribution", "donut", { measure: "value" })).main, "amount");
    assert.deepEqual((await one("ann", "stage_distribution", "bar", { pipeline_id: "p2" })).rows.map((r) => [r.label, r.count]), [["Only", 1]]);
    assert.deepEqual(await one("ann", "funnel", "funnel", { pipeline_id: "px" }), { error: "not-found" });
  });

  test("tasks, appointments, calls, messages", async () => {
    assert.deepEqual(rowsOf(await one("ann", "tasks", "bar")), { overdue: 1, today: 1, upcoming: 1, undated: 1 });
    assert.equal((await one("ann", "tasks", "number")).value, 4);
    assert.deepEqual(rowsOf(await one("ann", "tasks", "bar", { owner_id: "rob" })), { overdue: 0, today: 1, upcoming: 1, undated: 0 }, "by uid or by e-mail");
    assert.deepEqual(rowsOf(await one("ann", "appointments", "bar")), { confirmed: 1, showed: 1, no_show: 1 });
    assert.equal((await one("ann", "appointments", "number")).value, 3);
    assert.deepEqual(rowsOf(await one("ann", "calls", "donut")), { answered: 1, missed: 2, busy: 1 });
    assert.equal((await one("ann", "calls", "number", { owner_id: "rob" })).value, 1);
    assert.deepEqual((await one("ann", "messages", "table")).rows, [{ key: "sms", label: null, inbound: 1, outbound: 2, count: 3 }, { key: "email", label: null, inbound: 0, outbound: 1, count: 1 }]);
    assert.equal((await one("ann", "messages", "number")).value, 4);
  });

  test("team performance", async () => {
    const t = await one("ann", "agent_performance", "table");
    assert.deepEqual(t.columns, ["won", "amount", "calls", "messages", "appointments"]);
    assert.deepEqual(t.rows, [
      { key: "rob", label: "Rob", won: 1, amount: 900, calls: 1, messages: 0, appointments: 1 },
      { key: "ann", label: "Ann", won: 1, amount: 400, calls: 1, messages: 1, appointments: 1 },
      { key: "ben", label: "Ben", won: 0, amount: 0, calls: 0, messages: 1, appointments: 1 },
    ]);
    assert.deepEqual((await one("ann", "agent_performance", "table", { owner_id: "ann" })).rows.map((r) => r.key), ["ann"]);
    assert.deepEqual((await one("noConv", "agent_performance", "table")).columns, ["won", "amount", "appointments"]);
  });

  test("payments: refunds taken off, test / failed / duplicate ones left out, currencies apart", async () => {
    const p = await one("ann", "payments", "number");
    assert.deepEqual(p, { kind: "number", unit: "money", value: 130, count: 3, currency: "USD", amounts: [{ currency: "USD", value: 130 }, { currency: "EUR", value: 7 }] });
    assert.deepEqual((await one("ann", "payments", "table")).rows.map((r) => [r.key, r.count, r.amount]), [["USD", 2, 130], ["EUR", 1, 7]]);
    const line = await one("ann", "payments", "line");
    assert.deepEqual([line.currency, line.left_out, line.points.filter((x) => x.value)], ["USD", ["EUR"], [{ t: "2026-06-10", value: 130 }]]);
  });

  test("no permission for a module: that widget says so, the others still answer", async () => {
    assert.deepEqual(await one("noPay", "payments", "number"), { error: "permission-denied" });
    assert.deepEqual(await one("viewer", "payments", "number"), { error: "permission-denied" });
    for (const m of ["opportunities_new", "opportunity_status", "opportunity_value", "opportunities_won", "conversion_rate", "funnel", "stage_distribution", "opportunity_sources", "agent_performance"]) {
      assert.deepEqual(await one("noDeals", m), { error: "permission-denied" }, m);
    }
    for (const m of ["calls", "messages"]) assert.deepEqual(await one("noConv", m), { error: "permission-denied" }, m);
    const r = await ok("POST", "/data", "noPay", { ...RANGE, widgets: [{ id: "a", metric: "payments" }, { id: "b", metric: "nope" }, null, { id: "d", metric: "contacts_new" }, { id: "e", metric: "funnel", chart: "line" }, { id: "f", metric: "text", text: "hi" }] });
    assert.deepEqual(r.results.map((x) => [x.id, x.error?.code || x.data.kind]), [["a", "permission-denied"], ["b", "invalid-argument"], ["2", "invalid-argument"], ["d", "number"], ["e", "invalid-argument"], ["f", "text"]]);
    assert.equal(r.currency, "INR", "the sub-account's currency (country IN)");
  });

  test("only assigned data: own records only, whatever owner is asked for", async () => {
    const got = async (metric, chart, extra) => one("rob", metric, chart, extra);
    assert.equal((await got("contacts_new", "number")).value, 1);
    assert.equal((await got("contacts_new", "number", { owner_id: "ann" })).value, 0);
    assert.deepEqual(rowsOf(await got("opportunity_status", "donut")), { open: 1, lost: 1 }, "his own and the one he follows");
    assert.equal((await got("opportunities_won", "number", { measure: "value" })).value, 900);
    assert.deepEqual(rowsOf(await got("stage_distribution", "bar")), { New: 0, Talk: 1 });
    assert.deepEqual(rowsOf(await got("tasks", "bar")), { overdue: 0, today: 1, upcoming: 1, undated: 0 });
    assert.deepEqual(rowsOf(await got("appointments", "bar")), { showed: 1, no_show: 1 });
    assert.deepEqual(rowsOf(await got("calls", "bar")), { missed: 1, busy: 1 });
    assert.equal((await got("messages", "number")).value, 1);
    assert.equal((await got("payments", "number")).value, 100);
    assert.deepEqual((await got("agent_performance", "table")).rows.map((r) => r.key), ["rob"]);
    assert.deepEqual((await got("agent_performance", "table", { owner_id: "ann" })).rows, []);
  });

  test("another sub-account shows none of these numbers", async () => {
    const all = Object.entries(METRICS).flatMap(([metric, m]) => m.charts.map((chart) => ({ metric, chart, owner_id: "ann" })));
    for (let i = 0; i < all.length; i += 30) {
      const list = await data("both", all.slice(i, i + 30).map(({ owner_id: _o, ...w }) => w), RANGE, "S3");
      list.forEach((d, k) => {
        const w = all[i + k];
        const label = `${w.metric} / ${w.chart}`;
        if (d.kind === "number") assert.ok(!d.value, label);
        else if (d.kind === "series") assert.ok(d.points.length === 30 && d.points.every((p) => p.value === 0), label);
        else if (d.kind === "rows") assert.ok(d.rows.every((r) => !r[d.main]), label);
        else if (d.error) assert.ok(d.error === "not-found" && ["funnel", "stage_distribution"].includes(w.metric), `${label} ${d.error}`);
        else assert.equal(d.kind, "text", label);
      });
    }
    // and every one of them runs with an owner and a pipeline chosen too
    for (let i = 0; i < all.length; i += 30) (await data("rob", all.slice(i, i + 30).map((w) => ({ ...w, pipeline_id: "p1" })))).forEach((d, k) => assert.ok(d.kind, `${all[i + k].metric} / ${all[i + k].chart}: ${d.error}`));
  });

  test("a bad range or list is refused", async () => {
    for (const body of [{ widgets: [] }, { ...RANGE }, { ...RANGE, widgets: "x" }, { widgets: [], from: RANGE.to, to: RANGE.from }, { widgets: [], from: "2020-01-01", to: "2026-01-01" }, { ...RANGE, widgets: Array(31).fill({ metric: "tasks" }) }]) {
      assert.equal(await status("POST", "/data", "ann", body), 400, JSON.stringify(body).slice(0, 80));
    }
  });
});

test("deleting a sub-account deletes its dashboards", async () => {
  await make("both", "Gone soon", {}, "S3");
  const r = await purgeSubAccount(db.pool, "S3");
  assert.ok(r.complete && r.deleted.dashboards >= 1, JSON.stringify(r));
  assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM dashboards WHERE sub_account_id = 'S3'")).rows[0].n, 0);
});
