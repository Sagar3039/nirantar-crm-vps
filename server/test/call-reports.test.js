/**
 * The call, appointment and agent reports (src/admin/callReports.js) and call tracking (src/phone/callTracking.js) on a
 * real PostgreSQL: how calls are counted, filters, sources, who may see what, number pools and the website snippet.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { cleanDomain, cleanVisit, leaseNumber, originAllowed, snippetScript, trackingFor } from "../src/phone/callTracking.js";

Object.assign(USERS, {
  ann: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], full_name: "Ann Agent" },
  ben: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], full_name: "Ben Agent", restrict_assigned_data: true },
});
const OURS = "+15551110001";
const POOL1 = "+15551110002";
const POOL2 = "+15551110003";

let db;
let app;
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "t", corsOrigins: [], publicBaseUrl: "https://crm.test" } });
  await app.ready();
  for (const [n, d] of [[OURS, true], [POOL1, false], [POOL2, false]]) await db.pool.query("INSERT INTO phone_number_assignments (sub_account_id, digits, phone_number, is_default) VALUES ('S1', $1, $2, $3)", [n.slice(1), n, d]);
  await db.pool.query("INSERT INTO phone_number_assignments (sub_account_id, digits, phone_number) VALUES ('S2', '15559990000', '+15559990000')");
  await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, last_name, phone, source) VALUES ('c1', 'S1', 'Asha', 'Rao', '+15558880001', 'Facebook'), ('c2', 'S1', 'Bo', 'Li', '+15558880002', NULL)");
  let n = 0;
  const call = (o) => db.pool.query(
    "INSERT INTO activities (id, sub_account_id, type, direction, status, contact_id, from_number, to_number, sender_id, data, created_at) VALUES ($1, $2, 'call', $3, $4, $5, $6, $7, $8, $9, now() - $10::interval)",
    [`call_${++n}`, o.sub || "S1", o.dir, o.status, o.contact || null, o.from, o.to, o.sender || null, o.data || {}, o.ago]);
  await call({ dir: "inbound", status: "completed", contact: "c1", from: "+15558880001", to: OURS, data: { duration_seconds: 60, answered_by: "ann" }, ago: "400 days" }); // before the range: not the first call any more
  await call({ dir: "inbound", status: "completed", contact: "c1", from: "+15558880001", to: OURS, data: { duration_seconds: 120, answered_by: "ann" }, ago: "3 days" });
  await call({ dir: "inbound", status: "missed", contact: "c2", from: "+15558880002", to: OURS, ago: "2 days" });
  await call({ dir: "inbound", status: "voicemail", from: "+15558880003", to: OURS, data: { voicemail_duration_seconds: 5, last_recording_sid: "RE1", recording_kind: "voicemail" }, ago: "2 days" });
  await call({ dir: "inbound", status: "ringing", from: "+15558880004", to: OURS, ago: "5 hours" }); // never finished: missed
  await call({ dir: "outbound", status: "completed", contact: "c2", from: OURS, to: "+15558880002", sender: "ann", data: { duration_seconds: "30", disposition: "Interested" }, ago: "1 day" });
  await call({ dir: "outbound", status: "no-answer", contact: "c1", from: POOL1, to: "+15558880001", sender: "ben", data: { duration: "bad" }, ago: "1 day" });
  await call({ dir: "outbound", status: "busy", from: OURS, to: "+15558880009", sender: "ann", ago: "1 day" });
  await call({ sub: "S2", dir: "inbound", status: "completed", from: "+15558880001", to: "+15559990000", data: { duration_seconds: 999 }, ago: "1 day" });
  await db.pool.query("INSERT INTO deals (id, sub_account_id, title, status, value, contact_id, owner_id, won_at) VALUES ('d1', 'S1', 'Won', 'won', 500, 'c1', 'ann', now() - interval '1 day')");
  await db.pool.query("INSERT INTO booking_calendars (id, sub_account_id, name) VALUES ('cal1', 'S1', 'Consults')");
  const appt = (id, status, owner, start, extra = {}) => db.pool.query("INSERT INTO appointments (id, sub_account_id, title, status, owner_uid, start_time, booking_calendar_id, contact_id, source, type) VALUES ($1, $2, 'A', $3, $4, now() + $5::interval, $6, $7, $8, $9)",
    [id, extra.sub || "S1", status, owner, start, extra.cal || null, extra.contact || null, extra.source || null, extra.type || null]);
  await appt("a1", "showed", "ann", "-2 days", { cal: "cal1", contact: "c1", source: "public_booking" });
  await appt("a2", "completed", "ann", "-1 day", { cal: "cal1" });
  await appt("a3", "no_show", "ben", "-1 day");
  await appt("a4", "confirmed", "ann", "40 days");
  await appt("a5", "blocked", "ann", "-1 day", { type: "blocked" });
  await appt("a6", "showed", "x", "-1 day", { sub: "S2" });
});
after(async () => { await app?.close(); await db?.stop(); });

const iso = (days) => new Date(Date.now() + days * 86400000).toISOString();
const get = (path, uid = "subAdmin", q = {}, acc = "S1") => app.inject({ method: "GET", url: `/v1/accounts/${acc}${path}?${new URLSearchParams({ from: iso(-30), to: iso(1), tz: "Asia/Kolkata", ...q })}`, headers: auth(uid) });
const json = async (...a) => { const r = await get(...a); assert.equal(r.statusCode, 200, r.body); return r.json(); };
const send = (method, path, uid, body) => app.inject({ method, url: `/v1/accounts/S1${path}`, headers: auth(uid), ...(body ? { payload: body } : {}) });

describe("call report", () => {
  const count = (b, f) => b.filter(f).reduce((s, x) => s + x.n, 0);
  test("counts by direction and outcome, talk time, first-time callers", async () => {
    const { buckets } = await json("/reports/calls");
    const of = (direction, outcome) => count(buckets, (x) => x.direction === direction && x.outcome === outcome);
    assert.deepEqual([of("inbound", "answered"), of("inbound", "missed"), of("inbound", "voicemail"), of("outbound", "answered"), of("outbound", "no-answer"), of("outbound", "busy")], [1, 2, 1, 1, 1, 1]);
    assert.equal(count(buckets, () => true), 7, "other sub-accounts' calls and older ones are not counted");
    assert.equal(buckets.reduce((s, x) => s + x.seconds, 0), 150);
    assert.equal(count(buckets, (x) => x.first_time), 4, "c2, the voicemail, the unfinished one and the busy number; c1 had called before");
  });
  test("sources, won deals, people, outcomes and numbers", async () => {
    const r = await json("/reports/calls");
    const fb = r.sources.find((s) => s.source === "Facebook" && s.direction === "inbound");
    assert.deepEqual([fb.n, fb.won, fb.seconds], [1, 1, 120]);
    assert.deepEqual(r.agents.map((a) => [a.name, a.n, a.answered]), [["Ann Agent", 3, 2], ["Ben Agent", 1, 0]]);
    assert.deepEqual(r.dispositions, [{ disposition: "Interested", n: 1 }]);
    assert.deepEqual(r.numbers.map((x) => [x.number, x.n]), [[OURS, 6], [POOL1, 1]]);
    assert.equal(r.days.reduce((s, d) => s + d.inbound + d.outbound, 0), 7);
  });
  test("the list: filters, pages, one row's details", async () => {
    const all = await json("/reports/calls/list", "staff", { page_size: "3" });
    assert.deepEqual([all.total, all.calls.length], [7, 3]);
    assert.equal((await json("/reports/calls/list", "staff", { page_size: "3", page: "3" })).calls.length, 1);
    const missed = await json("/reports/calls/list", "staff", { status: "missed", direction: "inbound" });
    assert.equal(missed.total, 2);
    const first = await json("/reports/calls/list", "staff", { first_time: "1", number: OURS });
    assert.equal(first.total, 4);
    assert.equal((await json("/reports/calls/list", "staff", { min_seconds: "100" })).total, 1);
    assert.equal((await json("/reports/calls/list", "staff", { disposition: "Interested" })).total, 1);
    assert.equal((await json("/reports/calls/list", "staff", { agent: "ben" })).total, 1);
    const vm_ = (await json("/reports/calls/list", "staff", { status: "voicemail" })).calls[0];
    assert.deepEqual([vm_.recording_sid, vm_.first_time, vm_.number, vm_.contact_number], ["RE1", true, OURS, "+15558880003"]);
    const asha = (await json("/reports/calls/list", "staff", { source: "Facebook", direction: "inbound" })).calls[0];
    assert.deepEqual([asha.contact_name, asha.seconds, asha.agent_name, asha.contact_id], ["Asha Rao", 120, "Ann Agent", "c1"]);
    assert.equal((await json("/reports/calls/list", "staff", { source: "x'; DROP TABLE activities; --" })).total, 0);
  });
  test("who may see it, and a wrong date range", async () => {
    for (const p of ["/reports/calls", "/reports/calls/list", "/reports/appointments", "/reports/appointments/list", "/reports/agents"]) {
      assert.equal((await get(p, "outsider")).statusCode, 403, p);
      assert.equal((await get(p, "suspended")).statusCode, 403, p);
    }
    assert.equal((await get("/reports/calls", "staff", { from: iso(2), to: iso(1) })).statusCode, 400);
    assert.equal((await get("/reports/calls", "staff", { from: "nonsense" })).statusCode, 400);
  });
});

describe("appointment report", () => {
  test("by the day it was made, or the day it takes place", async () => {
    const made = await json("/reports/appointments");
    assert.equal(made.total, 4);
    assert.deepEqual(made.status, { showed: 2, no_show: 1, confirmed: 1 });
    assert.deepEqual(made.byCalendar.find((c) => c.id === "cal1"), { id: "cal1", name: "Consults", n: 2, showed: 2, no_show: 0 });
    assert.deepEqual(made.owners.map((o) => [o.name, o.n, o.showed, o.no_show]), [["Ann Agent", 3, 2, 0], ["Ben Agent", 1, 0, 1]]);
    assert.equal(made.channels.find((c) => c.name === "public_booking").n, 1);
    assert.equal(made.sources.find((c) => c.name === "Facebook").n, 1);
    assert.equal((await json("/reports/appointments", "staff", { by: "start" })).total, 3, "the one in 40 days is outside the range");
    assert.equal((await json("/reports/appointments", "staff", { calendar: "cal1" })).total, 2);
    const list = await json("/reports/appointments/list", "staff", { status: "showed" });
    assert.equal(list.total, 2);
    assert.equal(list.appointments[0].calendar, "Consults");
  });
});

describe("agent report", () => {
  test("one row per person", async () => {
    const r = await json("/reports/agents");
    const ann = r.agents.find((a) => a.uid === "ann");
    assert.deepEqual([ann.outbound, ann.connected, ann.inbound, ann.seconds, ann.talked, ann.appointments, ann.showed, ann.won, ann.won_value], [2, 1, 1, 150, 2, 2, 2, 1, 500]);
    assert.equal(r.agents.find((a) => a.uid === "ben").no_show, 1);
    assert.ok(r.agents.some((a) => a.uid === "staff" && a.outbound === 0), "people without any activity are listed too");
    assert.equal(r.only_me, false);
  });
  test("someone limited to their own data only sees themselves", async () => {
    const r = await json("/reports/agents", "ben");
    assert.deepEqual([r.agents.map((a) => a.uid), r.only_me], [["ben"], true]);
  });
});

describe("call tracking", () => {
  let poolId;
  test("only admins change it; only the sub-account's own numbers", async () => {
    assert.equal((await send("PATCH", "/phone/tracking/numbers", "staff", { phone_number: OURS, name: "x" })).statusCode, 403);
    assert.equal((await send("POST", "/phone/tracking/pools", "staff", {})).statusCode, 403);
    assert.equal((await send("GET", "/phone/tracking", "outsider")).statusCode, 403);
    assert.equal((await send("PATCH", "/phone/tracking/numbers", "subAdmin", { phone_number: "+15559990000", name: "x" })).statusCode, 404);
    const r = await send("PATCH", "/phone/tracking/numbers", "subAdmin", { phone_number: OURS, name: "Main line", source: "Google Ads", campaign: "Spring" });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json().numbers[0], { phone_number: OURS, is_default: true, name: "Main line", source: "Google Ads", campaign: "Spring", pool_id: null });
  });
  test("calls to a tracking number count under its source", async () => {
    const r = await json("/reports/calls");
    assert.equal(r.sources.find((s) => s.source === "Google Ads").n, 4);
    assert.equal(r.numbers[0].name, "Main line");
    assert.deepEqual((({ source, campaign }) => ({ source, campaign }))(await trackingFor(db.pool, "S1", OURS)), { source: "Google Ads", campaign: "Spring" });
    assert.equal(await trackingFor(db.pool, "S1", POOL1), null);
    assert.equal(await trackingFor(db.pool, "S2", OURS), null);
  });
  test("a number pool: checks, then numbers handed to visitors", async () => {
    const bad = async (b, re) => { const r = await send("POST", "/phone/tracking/pools", "subAdmin", { name: "Site", swap_number: OURS, domains: ["example.com"], numbers: [POOL1], ...b }); assert.equal(r.statusCode, 400, r.body); assert.match(r.json().error.message, re); };
    await bad({ name: " " }, /name/);
    await bad({ domains: ["not a site"] }, /website/);
    await bad({ numbers: ["+15559990000"] }, /own numbers/);
    await bad({ numbers: [OURS] }, /can't also be/);
    const r = await send("POST", "/phone/tracking/pools", "subAdmin", { name: "Site", swap_number: OURS, domains: ["https://www.Example.com/x"], numbers: [POOL1, POOL2] });
    assert.equal(r.statusCode, 201, r.body);
    poolId = r.json().id;
    assert.deepEqual(r.json().pools[0], { id: poolId, name: "Site", swap_number: OURS, domains: ["example.com"], active: true, numbers: [POOL1, POOL2] });
    const ask = (session, visit, origin = "https://shop.example.com") => app.inject({ method: "POST", url: `/v1/public/call-tracking/${poolId}`, headers: { origin }, payload: { session, visit } });
    const one = await ask("visitor-0001", { source: "Newsletter", campaign: "May", keyword: "roof", landing_page: "https://example.com/a?email=x@y.z" });
    assert.equal(one.headers["access-control-allow-origin"], "*");
    assert.equal(one.json().number, POOL1);
    assert.equal((await ask("visitor-0001", { source: "Newsletter", campaign: "May", landing_page: "https://example.com/a?email=x@y.z" })).json().number, POOL1, "the same visitor keeps it");
    assert.equal((await ask("visitor-0002", { source: "Bing" })).json().number, POOL2);
    assert.equal((await ask("visitor-0003", {})).json().number, null, "all in use: the page keeps its own number");
    assert.equal((await ask("visitor-0004", {}, "https://evil.test")).json().number, null);
    assert.equal((await ask("x", {})).json().number, null);
    const t = await trackingFor(db.pool, "S1", POOL1);
    assert.deepEqual([t.source, t.campaign, t.landing_page], ["Newsletter", "May", "https://example.com/a"]);
    await db.pool.query("UPDATE call_pool_leases SET seen_at = now() - interval '31 minutes' WHERE session = 'visitor-0001'");
    assert.equal((await ask("visitor-0003", { source: "Yahoo" })).json().number, POOL1, "free again after half an hour");
    await db.pool.query("UPDATE call_pool_leases SET seen_at = now() - interval '2 days'");
    assert.equal(await trackingFor(db.pool, "S1", POOL1), null, "an old visit is not credited");
  });
  test("two visitors at once never share a number; a number that was taken away is never shown", async () => {
    await db.pool.query("DELETE FROM call_pool_leases");
    const p = { id: poolId, sub_account_id: "S1" };
    const got = await Promise.all(["s-aaaaaaa1", "s-aaaaaaa2", "s-aaaaaaa3"].map((s) => leaseNumber(db.pool, p, s, {})));
    assert.deepEqual(got.filter(Boolean).sort(), [POOL1, POOL2]);
    await db.pool.query("DELETE FROM call_pool_leases");
    await db.pool.query("DELETE FROM phone_number_assignments WHERE sub_account_id = 'S1' AND phone_number = $1", [POOL1]);
    assert.equal(await leaseNumber(db.pool, p, "s-bbbbbbb1", {}), POOL2);
    assert.equal(await leaseNumber(db.pool, p, "s-bbbbbbb2", {}), null);
  });
  test("the snippet swaps the number on the page, text and links", async () => {
    const r = await app.inject({ method: "GET", url: `/v1/public/call-tracking/${poolId}/script.js` });
    assert.match(r.headers["content-type"], /javascript/);
    const { JSDOM } = await import("jsdom").catch(() => ({}));
    new vm.Script(r.body); // it is a valid script
    assert.doesNotMatch(snippetScript({ url: "</script><b>", swap: "5551110001" }), /<\/script>/);
    if (!JSDOM) return;
    const dom = new JSDOM(`<body><p>Call (555) 111-0001 or +1 555.111.0001, not 15551110001234</p><a href="tel:+15551110001">x</a></body>`, { url: "https://example.com/?utm_source=News", runScripts: "outside-only" });
    let asked;
    dom.window.fetch = async (url, o) => { asked = { url, body: JSON.parse(o.body) }; return { ok: true, json: async () => ({ number: POOL2 }) }; };
    dom.window.eval(r.body);
    await new Promise((ok) => setTimeout(ok, 50));
    assert.equal(asked.url, `https://crm.test/api/v1/public/call-tracking/${poolId}`);
    assert.equal(asked.body.visit.source, "News");
    assert.equal(dom.window.document.querySelector("p").textContent, "Call (555) 111-0003 or (555) 111-0003, not 15551110001234");
    assert.equal(dom.window.document.querySelector("a").getAttribute("href"), `tel:${POOL2}`);
    dom.window.close();
  });
  test("switched off or deleted: nothing is shown any more", async () => {
    const body = { name: "Site", swap_number: OURS, domains: ["example.com"], numbers: [POOL2], active: false };
    assert.equal((await send("PATCH", `/phone/tracking/pools/${poolId}`, "subAdmin", body)).statusCode, 200);
    assert.match((await app.inject({ method: "GET", url: `/v1/public/call-tracking/${poolId}/script.js` })).body, /switched off/);
    const d = await send("DELETE", `/phone/tracking/pools/${poolId}`, "subAdmin");
    assert.equal(d.statusCode, 200, d.body);
    assert.deepEqual(d.json().pools, []);
    assert.equal((await send("DELETE", `/phone/tracking/pools/${poolId}`, "subAdmin")).statusCode, 404);
  });
  test("helpers", () => {
    assert.deepEqual(["HTTPS://www.Foo.com/a?b", "foo.co.uk:80", "nope", "a b.com"].map(cleanDomain), ["foo.com", "foo.co.uk", "", ""]);
    assert.equal(originAllowed("https://notexample.com", ["example.com"]), false);
    assert.equal(originAllowed(undefined, ["example.com"]), false);
    assert.equal(cleanVisit({ landing_page: "javascript:alert(1)" }).landing_page, "");
  });
});
