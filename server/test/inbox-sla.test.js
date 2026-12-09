/**
 * Conversations inbox parity with GoHighLevel on a real PostgreSQL (migration 999zzy_inbox_sla_parity.sql,
 * server/src/conversations/sla.js + inbox.js): SLA clocks kept by the activities triggers, SLA settings / dismiss,
 * the SLA / Follower / Last Outbound Message Type filters, the Manual Messages sorts, saved views, response analytics
 * and the thread's Activities.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { normalizeSlaSettings, slaState, slaVariant, slaDuration, SlaError, DEFAULT_SLA } from "../src/conversations/sla.js";
import { cleanViewConfig, statsRange } from "../src/conversations/inbox.js";
import { renderTargetUrl } from "../src/conversations/triggerLinks.js";

let db;
let app;
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], credentialsKey: "11".repeat(32) } });
  await app.ready();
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
const T0 = Date.parse("2026-12-01T10:00:00Z");
const at = (min) => new Date(T0 + min * 60_000).toISOString();
let n = 0;
async function msg(contact, min, direction, data = {}, { type = "sms", sender = null, account = "S1" } = {}) {
  const id = `m${++n}`;
  await db.pool.query(
    `INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, body, sender_id, data, created_at)
     VALUES ($1, $2, $3, $4, $5, 'delivered', $6, $7, $8, $9)`,
    [id, account, contact, type, direction, `${direction} ${min}`, sender, JSON.stringify(data), at(min)],
  );
  return id;
}
async function contact(id, extra = {}, account = "S1") {
  await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, extra) VALUES ($1, $2, $3, $4)", [id, account, id, JSON.stringify(extra)]);
}
const conv = (key, account = "S1") => db.pool.query("SELECT * FROM conversations WHERE sub_account_id = $1 AND conv_key = $2", [account, key]).then((r) => r.rows[0]);
const ms = (v) => (v ? v.getTime() : null);
const WF = { automated: true };
const BULK = { automated: true, bulk_action_id: "b1" };
const AI = { automated: true, ai_generated: true, ai_agent_id: "ag1" };

describe("pure SLA rules", () => {
  test("settings are checked: Due Soon before Overdue, units, at most 30 days", () => {
    const s = normalizeSlaSettings({ mode: "channel", common: { due_soon: { value: 10, unit: "minutes" }, overdue: { value: 2, unit: "hours" } }, channels: { email: { due_soon: { value: 4, unit: "hours" }, overdue: { value: 1, unit: "days" } } }, count_workflow: true, count_ai: false, dismiss: "admins" });
    assert.equal(s.mode, "channel");
    assert.deepEqual(s.channels.email.overdue, { value: 1, unit: "days" });
    assert.equal(slaVariant(s), "hw");
    assert.equal(slaVariant(DEFAULT_SLA), "ha");
    assert.throws(() => normalizeSlaSettings({ common: { due_soon: { value: 2, unit: "hours" }, overdue: { value: 1, unit: "hours" } } }), SlaError);
    assert.throws(() => normalizeSlaSettings({ common: { due_soon: { value: 1, unit: "hours" }, overdue: { value: 31, unit: "days" } } }), SlaError);
    assert.throws(() => normalizeSlaSettings({ common: { due_soon: { value: 1, unit: "weeks" }, overdue: { value: 2, unit: "days" } } }), SlaError);
  });
  test("status by time, channel targets, dismissed and waits before SLA was switched on", () => {
    const settings = normalizeSlaSettings({ mode: "channel", common: { due_soon: { value: 15, unit: "minutes" }, overdue: { value: 1, unit: "hours" } }, channels: { email: { due_soon: { value: 2, unit: "hours" }, overdue: { value: 4, unit: "hours" } } } });
    const cfg = { enabled: true, enabledAt: T0 - 1, settings };
    assert.equal(slaState({ since: T0, channel: "sms" }, cfg, T0 + 5 * 60_000).status, "on_track");
    assert.equal(slaState({ since: T0, channel: "sms" }, cfg, T0 + 20 * 60_000).status, "due_soon");
    assert.equal(slaState({ since: T0, channel: "sms" }, cfg, T0 + 61 * 60_000).status, "overdue");
    assert.equal(slaState({ since: T0, channel: "email" }, cfg, T0 + 61 * 60_000).status, "on_track");
    assert.equal(slaState({ since: T0, channel: "sms", dismissedAt: T0 + 1 }, cfg, T0 + 61 * 60_000).status, "none");
    assert.equal(slaState({ since: T0, channel: "sms" }, { ...cfg, enabledAt: T0 + 1 }, T0 + 61 * 60_000).status, "none");
    assert.equal(slaState({ since: T0, channel: "sms" }, { ...cfg, enabled: false }, T0 + 61 * 60_000).status, "none");
    assert.equal(slaDuration(3 * 3_600_000 + 5 * 60_000), "3h 5m");
  });
  test("saved view config keeps only known fields; analytics range is checked", () => {
    assert.deepEqual(cleanViewConfig({ rail: "followed", sort: "manual_latest", tab: "All", evil: 1, filters: { match: "any", conditions: [{ type: "assigned", op: "is", value: "me" }] } }),
      { rail: "followed", tab: "All", sort: "manual_latest", filters: { match: "any", conditions: [{ type: "assigned", op: "is", value: "me" }] } });
    assert.throws(() => cleanViewConfig({ filters: { conditions: [{ type: "nope", op: "is", value: "x" }] } }));
    assert.throws(() => statsRange({ from: "2026-01-01", to: "2026-12-01" }));
    assert.throws(() => statsRange({ from: "2026-12-02", to: "2026-12-01" }));
  });
});

describe("SLA clocks kept by the activities triggers", () => {
  test("each way of counting a reply has its own clock; recompute agrees with the insert path", async () => {
    await contact("k1");
    await msg("k1", 0, "inbound");
    let c = await conv("k1");
    for (const v of ["h", "hw", "ha", "hwa"]) assert.equal(ms(c[`sla_since_${v}`]), T0, v);
    await msg("k1", 1, "inbound"); // a second customer message keeps the start
    await msg("k1", 5, "outbound", WF);
    c = await conv("k1");
    assert.equal(ms(c.sla_since_h), T0);
    assert.equal(c.sla_since_hw, null);
    assert.equal(ms(c.sla_since_ha), T0);
    assert.equal(c.sla_since_hwa, null);
    assert.equal(c.last_outbound_kind, "workflow");
    await msg("k1", 6, "outbound", AI);
    c = await conv("k1");
    assert.equal(c.sla_since_ha, null);
    assert.equal(c.last_outbound_kind, "ai");
    assert.equal(ms(c.last_ai_reply_at), Date.parse(at(6)));
    await msg("k1", 8, "internal", {}, { type: "note" }); // a note never stops nor starts the clock
    assert.equal(ms((await conv("k1")).sla_since_h), T0);
    await msg("k1", 10, "outbound", {}, { sender: "staff1" });
    c = await conv("k1");
    assert.equal(c.sla_since_h, null);
    assert.equal(c.last_outbound_kind, "manual");
    await msg("k1", 20, "inbound");
    await msg("k1", 22, "outbound", BULK);
    const incremental = await conv("k1");
    assert.equal(ms(incremental.sla_since_h), Date.parse(at(20)));
    assert.equal(incremental.sla_since_hw, null);
    assert.equal(incremental.last_outbound_kind, "bulk");
    assert.equal(ms(incremental.last_manual_at), Date.parse(at(20)));
    await db.pool.query("SELECT crm_conversation_recompute('S1', 'k1')");
    const full = await conv("k1");
    for (const col of ["sla_since_h", "sla_since_hw", "sla_since_ha", "sla_since_hwa", "last_auto_reply_at", "last_ai_reply_at", "last_outbound_at", "last_outbound_kind", "last_reply_at", "last_inbound_at", "last_manual_at"]) {
      assert.deepEqual(full[col], incremental[col], col);
    }
  });

  test("deleting the reply re-opens the clock (recompute)", async () => {
    await contact("k2");
    await msg("k2", 0, "inbound");
    const reply = await msg("k2", 3, "outbound", {}, { sender: "u" });
    assert.equal((await conv("k2")).sla_since_h, null);
    await db.pool.query("DELETE FROM activities WHERE id = $1", [reply]);
    assert.equal(ms((await conv("k2")).sla_since_h), T0);
  });

  test("a message that arrives late (older time) does not move the clock wrongly", async () => {
    await contact("k3");
    await msg("k3", 10, "outbound", {}, { sender: "u" });
    await msg("k3", 5, "inbound"); // older than the reply: already answered
    assert.equal((await conv("k3")).sla_since_h, null);
    await db.pool.query("SELECT crm_conversation_recompute('S1', 'k3')");
    assert.equal((await conv("k3")).sla_since_h, null);
  });
});

describe("SLA settings, filter, dismiss", () => {
  const filt = (conditions, match = "all") => encodeURIComponent(JSON.stringify({ match, conditions }));
  const list = async (q, uid = "agencyOwner") => (await ok("GET", `/v1/accounts/S1/conversations?limit=200&${q}`, undefined, uid)).conversations;

  test("defaults, admin-only save, readable 400s", async () => {
    const d = await ok("GET", "/v1/accounts/S1/conversations/sla-settings", undefined, "staff");
    assert.equal(d.enabled, false);
    assert.equal(d.can_edit, false);
    const body = { enabled: true, settings: { mode: "common", common: { due_soon: { value: 15, unit: "minutes" }, overdue: { value: 1, unit: "hours" } }, count_workflow: false, count_ai: true, dismiss: "admins" } };
    assert.equal((await call("PUT", "/v1/accounts/S1/conversations/sla-settings", "staff", body)).statusCode, 403);
    const bad = await call("PUT", "/v1/accounts/S1/conversations/sla-settings", "agencyOwner", { enabled: true, settings: { common: { due_soon: { value: 2, unit: "hours" }, overdue: { value: 1, unit: "hours" } } } });
    assert.equal(bad.statusCode, 400);
    assert.match(bad.json().error.message, /Due Soon/);
    const s = await ok("PUT", "/v1/accounts/S1/conversations/sla-settings", body);
    assert.equal(s.enabled, true);
    assert.ok(s.enabled_at);
    // the test's messages are in the past: count them as started after SLA was switched on
    await db.pool.query("UPDATE inbox_sla_settings SET enabled_at = $2 WHERE sub_account_id = $1", ["S1", at(-60)]);
  });

  test("SLA filter + badge on the list; dismiss honours 'Admins only'", async () => {
    await contact("o1");
    await msg("o1", 30, "inbound"); // waiting since T0+30m: long overdue by now
    const rows = await list(`filters=${filt([{ type: "sla", op: "is", value: "overdue" }])}`);
    const ids = rows.map((r) => r.id);
    assert.ok(ids.includes("o1"));
    assert.ok(!ids.includes("k3"), "answered conversations have no SLA");
    const o1 = rows.find((r) => r.id === "o1");
    assert.equal(o1.sla.status, "overdue");
    assert.equal(o1.sla.since, at(30));
    assert.ok(!(await list(`filters=${filt([{ type: "sla", op: "is", value: "on_track" }])}`)).some((r) => r.id === "o1"));
    assert.ok((await list(`filters=${filt([{ type: "sla", op: "is_not", value: "overdue" }])}`)).some((r) => r.id === "k3"));
    assert.equal((await call("POST", "/v1/accounts/S1/conversations/o1/sla/dismiss", "staff", {})).statusCode, 403);
    await ok("POST", "/v1/accounts/S1/conversations/o1/sla/dismiss", {});
    assert.ok(!(await list(`filters=${filt([{ type: "sla", op: "is", value: "overdue" }])}`)).some((r) => r.id === "o1"));
    assert.equal((await list("keys=o1"))[0].sla.status, "none");
    await msg("o1", 40, "inbound"); // the customer writes again after an answer? no: still the same wait, stays dismissed
    assert.equal((await list("keys=o1"))[0].sla.status, "none");
    await msg("o1", 41, "outbound", {}, { sender: "u" });
    // a new wait after a reply, started after the dismissal (real time): the clock runs again
    await msg("o1", Math.ceil((Date.now() - T0) / 60_000) + 1, "inbound");
    assert.equal((await list("keys=o1"))[0].sla.status, "on_track");
  });

  test("Follower, Last Outbound Message Type, AND / OR, Manual Messages sorts", async () => {
    await contact("f1", { followers: ["u-follow", "x"] });
    await msg("f1", 60, "inbound");
    await msg("f1", 61, "outbound", WF);
    await contact("f2", { followers: ["x"] });
    await msg("f2", 2, "inbound");
    await msg("f2", 70, "outbound", AI);
    const ids = async (conditions, match) => (await list(`filters=${filt(conditions, match)}`)).map((r) => r.id);
    assert.deepEqual(await ids([{ type: "follower", op: "is", value: "u-follow" }]), ["f1"]);
    assert.ok(!(await ids([{ type: "follower", op: "is_not", value: "u-follow" }])).includes("f1"));
    assert.deepEqual(await ids([{ type: "outbound_type", op: "is", value: "workflow" }]), ["f1"]);
    assert.deepEqual((await ids([{ type: "outbound_type", op: "is", value: "ai" }, { type: "follower", op: "is", value: "u-follow" }], "any")).sort(), ["f1", "f2"]);
    assert.deepEqual(await ids([{ type: "outbound_type", op: "is", value: "ai" }, { type: "follower", op: "is", value: "u-follow" }], "all"), []);
    assert.equal((await call("GET", `/v1/accounts/S1/conversations?filters=${filt([{ type: "outbound_type", op: "is", value: "robot" }])}`)).statusCode, 400);
    // latest = f2 (AI at 70) before f1 (61); manual: f1's customer message at 60 is newer than f2's at 2
    const latest = (await list("sort=latest")).map((r) => r.id);
    assert.ok(latest.indexOf("f2") < latest.indexOf("f1"));
    const manual = (await list("sort=manual_latest")).map((r) => r.id);
    assert.ok(manual.indexOf("f1") < manual.indexOf("f2"));
    const oldest = (await list("sort=manual_oldest")).map((r) => r.id);
    assert.ok(oldest.indexOf("f2") < oldest.indexOf("f1"));
    // keyset paging in a manual order returns every row once
    const seen = [];
    let cursor = null;
    do {
      const r = await ok("GET", `/v1/accounts/S1/conversations?limit=2&sort=manual_latest${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...r.conversations.map((c) => c.id));
      cursor = r.nextCursor;
    } while (cursor);
    assert.deepEqual(seen, manual);
    const first = await ok("GET", "/v1/accounts/S1/conversations?limit=1&sort=latest");
    assert.equal((await call("GET", `/v1/accounts/S1/conversations?limit=1&sort=manual_latest&cursor=${first.nextCursor}`)).statusCode, 400);
    assert.equal((await call("GET", "/v1/accounts/S1/conversations?sort=random")).statusCode, 400);
  });
});

describe("saved views, analytics, thread activities", () => {
  test("views are personal; checked; at most 30", async () => {
    const v = (await ok("POST", "/v1/accounts/S1/inbox-views", { name: "  Overdue SMS ", config: { sort: "manual_latest", channel: "sms", filters: { match: "all", conditions: [{ type: "sla", op: "is", value: "overdue" }] } } }, "staff", 201)).view;
    assert.equal(v.name, "Overdue SMS");
    assert.equal(v.config.sort, "manual_latest");
    assert.deepEqual((await ok("GET", "/v1/accounts/S1/inbox-views", undefined, "subAdmin")).views, []);
    assert.equal((await call("PATCH", `/v1/accounts/S1/inbox-views/${v.id}`, "subAdmin", { name: "mine" })).statusCode, 404);
    assert.equal((await ok("PATCH", `/v1/accounts/S1/inbox-views/${v.id}`, { name: "Renamed" }, "staff")).view.name, "Renamed");
    assert.equal((await call("POST", "/v1/accounts/S1/inbox-views", "staff", { name: "" })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/inbox-views", "staff", { name: "x", config: { filters: { conditions: [{ type: "bad", op: "is", value: 1 }] } } })).statusCode, 400);
    await ok("DELETE", `/v1/accounts/S1/inbox-views/${v.id}`, undefined, "staff");
    assert.deepEqual((await ok("GET", "/v1/accounts/S1/inbox-views", undefined, "staff")).views, []);
  });

  test("response analytics: first and average response, overdue, per user and channel", async () => {
    // a day later than the other tests' messages: the range holds only these (SLA settings of S1: 1 h overdue,
    // workflows do not count, AI does)
    const D = 24 * 60;
    await contact("r1");
    await contact("r2");
    await msg("r1", D + 0, "inbound");
    await msg("r1", D + 10, "outbound", {}, { sender: "alice" }); // 10 min
    await msg("r1", D + 100, "inbound");
    await msg("r1", D + 190, "outbound", {}, { sender: "bob" }); // 90 min: overdue (1 h)
    await msg("r2", D + 0, "inbound", {}, { type: "email" });
    await msg("r2", D + 5, "outbound", WF, { type: "email" }); // workflows do not count
    await msg("r2", D + 20, "outbound", {}, { type: "email", sender: "alice" }); // 20 min
    const r = await ok("GET", `/v1/accounts/S1/conversations/response-stats?from=${encodeURIComponent(at(D - 10))}&to=${encodeURIComponent(at(D + 300))}`);
    assert.equal(r.totals.waits, 3);
    assert.equal(r.totals.answered, 3);
    assert.equal(r.totals.avg_response_ms, Math.round(((10 + 90 + 20) / 3) * 60_000));
    assert.equal(r.totals.first_response_ms, 15 * 60_000);
    assert.equal(r.totals.overdue, 1);
    const alice = r.by_user.find((u) => u.uid === "alice");
    assert.equal(alice.answered, 2);
    assert.equal(r.by_channel.find((c) => c.channel === "email").avg_response_ms, 20 * 60_000);
    assert.equal(r.sla_enabled, true);
    assert.ok(r.open_sla.overdue >= 1);
    assert.equal((await call("GET", "/v1/accounts/S1/conversations/response-stats?from=2026-01-01&to=2026-12-01")).statusCode, 400);
    assert.equal((await call("GET", "/v1/accounts/S2/conversations/response-stats")).statusCode, 403);
  });

  test("thread activities: appointments, opportunities, payments, invoices, AI replies of the contact only", async () => {
    await contact("t1");
    await db.pool.query("INSERT INTO appointments (id, sub_account_id, title, status, start_time, contact_id) VALUES ('ap1', 'S1', 'Demo', 'confirmed', $1, 't1'), ('ap2', 'S1', 'Other', 'confirmed', $1, 'zz')", [at(100)]);
    await db.pool.query("INSERT INTO deals (id, sub_account_id, title, value, contact_id) VALUES ('d1', 'S1', 'Big deal', 500, 't1')");
    await db.pool.query("INSERT INTO pay_transactions (id, sub_account_id, status, contact_id, amount_cents) VALUES ('p1', 'S1', 'succeeded', 't1', 1999)");
    await db.pool.query("INSERT INTO pay_invoices (id, sub_account_id, status, number, contact_id, total_cents) VALUES ('i1', 'S1', 'sent', 'INV-1', 't1', 5000)");
    await msg("t1", 1, "outbound", AI);
    const a = (await ok("GET", "/v1/accounts/S1/conversations/t1/activities")).activities;
    assert.deepEqual(a.map((x) => x.kind).sort(), ["ai_log", "appointment", "invoice", "opportunity", "payment"]);
    assert.ok(!a.some((x) => x.id === "ap2"));
    assert.equal((await call("GET", "/v1/accounts/S2/conversations/t1/activities")).statusCode, 403);
    assert.deepEqual((await ok("GET", "/v1/accounts/S1/conversations/n:5551234567/activities")).activities, []);
  });
});

describe("trigger links: merge tags in the URL, folders", () => {
  test("renderTargetUrl fills tags after the host only, URL-encoded", () => {
    const ctx = { contact: { first_name: "Ana María", email: "a@x.test" }, customValues: { promo: "SAVE 10" } };
    assert.equal(renderTargetUrl("https://shop.test/p?n={{contact.first_name}}&c={{custom_values.promo}}", ctx), "https://shop.test/p?n=Ana%20Mar%C3%ADa&c=SAVE%2010");
    assert.equal(renderTargetUrl("https://shop.test/%7B%7Bcontact.email%7D%7D", ctx), "https://shop.test/a%40x.test");
    assert.equal(renderTargetUrl("https://shop.test/plain", ctx), "https://shop.test/plain");
    // a tag in the host is never filled in
    assert.equal(renderTargetUrl("https://{{contact.email}}.test/x", ctx), "https://.test/x");
    // values cannot break out of the path into another host
    assert.equal(new URL(renderTargetUrl("https://shop.test/{{contact.first_name}}", { contact: { first_name: "//evil.test" } })).host, "shop.test");
  });

  test("API: tags kept on save, filled in on click; host tags refused; folders and Add to Folder", async () => {
    await db.pool.query("INSERT INTO custom_values (id, sub_account_id, name, key, value) VALUES ('cv1', 'S1', 'Promo', 'promo', 'WINTER 5')");
    await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, email) VALUES ('tl1', 'S1', 'Zoë', 'z@x.test')");
    assert.equal((await call("POST", "/v1/accounts/S1/trigger-links", "agencyOwner", { name: "Bad", target_url: "https://{{contact.email}}/x" })).statusCode, 400);
    const folder = (await ok("POST", "/v1/accounts/S1/trigger-link-folders", { name: "Promos" }, "agencyOwner", 201)).folder;
    assert.equal((await call("POST", "/v1/accounts/S1/trigger-link-folders", "agencyOwner", { name: "promos" })).statusCode, 409);
    assert.equal((await call("POST", "/v1/accounts/S1/trigger-links", "agencyOwner", { name: "x", target_url: "https://a.test", folder_id: "nope" })).statusCode, 400);
    const link = (await ok("POST", "/v1/accounts/S1/trigger-links", { name: "Offer", target_url: "https://shop.test/o?n={{contact.first_name}}&p={{custom_values.promo}}", folder_id: folder.id }, "agencyOwner", 201)).link;
    assert.equal(link.folder_id, folder.id);
    assert.match(link.target_url, /\{\{contact\.first_name\}\}/);
    const r = await app.inject({ method: "GET", url: `/v1/hooks/links/${link.key}?c=tl1`, headers: { "user-agent": "Mozilla/5.0" } });
    assert.equal(r.statusCode, 302);
    assert.equal(r.headers.location, "https://shop.test/o?n=Zo%C3%AB&p=WINTER%205");
    const scan = await app.inject({ method: "HEAD", url: `/v1/hooks/links/${link.key}?c=tl1` });
    assert.equal(scan.headers.location, "https://shop.test/o?n=&p=WINTER%205");
    // Add to Folder / move out; deleting the folder keeps the link
    assert.equal((await ok("PATCH", `/v1/accounts/S1/trigger-links/${link.id}`, { folder_id: null })).link.folder_id, null);
    await ok("PATCH", `/v1/accounts/S1/trigger-links/${link.id}`, { folder_id: folder.id });
    assert.equal((await ok("PATCH", `/v1/accounts/S1/trigger-link-folders/${folder.id}`, { name: "Promotions" })).folder.name, "Promotions");
    await ok("DELETE", `/v1/accounts/S1/trigger-link-folders/${folder.id}`);
    const after = (await ok("GET", "/v1/accounts/S1/trigger-links")).links.find((l) => l.id === link.id);
    assert.equal(after.folder_id, null);
    assert.deepEqual((await ok("GET", "/v1/accounts/S1/trigger-link-folders")).folders, []);
    assert.equal((await call("GET", "/v1/accounts/S2/trigger-link-folders")).statusCode, 403);
  });
});
