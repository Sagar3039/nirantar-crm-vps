/**
 * Production watchdog (src/ops/watchdog.js): every check finds its seeded bad rows and ignores good rows and rows
 * outside the window; one summary e-mail per day; the flag-gated and log-only checks never fail the run;
 * GET /v1/admin/watchdog and platformHealth show the newest run to platform admins only.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { runChecks, runWatchdog, latestWatchdog, stateCountryConflict, failureSpike, summaryText, CHECKS } from "../src/ops/watchdog.js";
import { alertRecipient, DEFAULT_ALERT_EMAIL } from "../src/ops/alertRecipient.js";

let db;
const NOW = Date.now();
const ago = (h) => new Date(NOW - h * 3600_000).toISOString();
const US = JSON.stringify({ country: "United States", timezone: "America/New_York" });
const byId = (results) => Object.fromEntries(results.map((r) => [r.id, r]));
const accountIds = (r) => r.accounts.map((a) => a.id).sort();
const samples = (r, acc) => r.accounts.find((a) => a.id === acc)?.samples || [];

async function contact(id, acc, { address = US, phone = "+15550000000", created = ago(1), updated = created, source = "manual", cf = {} } = {}) {
  await db.pool.query(
    `INSERT INTO contacts (id, sub_account_id, first_name, phone, address, created_source, custom_fields, created_at, updated_at)
     VALUES ($1, $2, $1, $3, $4::jsonb, $5, $6::jsonb, $7, $8)`,
    [id, acc, phone, typeof address === "string" ? address : JSON.stringify(address), source, JSON.stringify(cf), created, updated]);
}
async function sms(id, acc, { to = "+15551112222", status = "delivered", type = "sms", direction = "outbound", title = "SMS", data = {}, created = ago(1) } = {}) {
  await db.pool.query(
    `INSERT INTO activities (id, sub_account_id, type, direction, status, title, to_number, from_number, data, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, '+15550009999', $8::jsonb, $9, $9)`,
    [id, acc, type, direction, status, title, to, JSON.stringify(data), created]);
}

before(async () => {
  db = await startPg();
  await db.pool.query(`INSERT INTO sub_accounts (id, agency_id, name, timezone, country, data) VALUES
    ('W_US', 'A1', 'US workspace', 'America/New_York', 'United States', '{"phone_country_code": "+1"}'),
    ('W_IN', 'A1', 'India workspace', 'Asia/Kolkata', 'India', '{}'),
    ('W_OK', 'A1', 'Clean workspace', 'America/Chicago', 'United States', '{}')`);
});
after(async () => { await db?.stop(); });

describe("pure rules", () => {
  test("country / state conflicts: only a state of ANOTHER known country", () => {
    assert.equal(stateCountryConflict("Florida", "India"), true);
    assert.equal(stateCountryConflict("Ontario", "United States"), true);
    assert.equal(stateCountryConflict("FL", "United States"), false);
    assert.equal(stateCountryConflict("Texas", "USA"), false);
    assert.equal(stateCountryConflict("Maharashtra", "India"), false);
    assert.equal(stateCountryConflict("WA", "Australia"), false);
    assert.equal(stateCountryConflict("Florida", ""), false);
    assert.equal(stateCountryConflict("Somewhere", "Narnia"), false);
  });
  test("failure spike: enough volume, 20%+, double and 10 points over the 7-day rate", () => {
    assert.equal(failureSpike({ n_now: 100, f_now: 40, n_base: 700, f_base: 35 }), true);
    assert.equal(failureSpike({ n_now: 10, f_now: 9, n_base: 700, f_base: 35 }), false, "too few texts to judge");
    assert.equal(failureSpike({ n_now: 100, f_now: 25, n_base: 700, f_base: 140 }), false, "no worse than usual");
    assert.equal(failureSpike({ n_now: 100, f_now: 15, n_base: 0, f_base: 0 }), false, "under 20%");
  });
  test("the alert recipient is ALERT_EMAIL, as deploy/vps/health.sh alerts use", () => {
    assert.equal(alertRecipient({ ALERT_EMAIL: " ops@example.com " }), "ops@example.com");
    assert.equal(alertRecipient({}), DEFAULT_ALERT_EMAIL);
  });
  test("every check is either per sub-account or global, with a title", () => {
    for (const c of CHECKS) {
      assert.ok(c.title && (typeof c.perAccount === "function") !== (typeof c.global === "function"), c.id);
    }
  });
});

describe("checks on seeded rows", () => {
  test("a clean database passes every check and sends nothing", async () => {
    const sent = [];
    const r = await runWatchdog(db.pool, { now: NOW, env: {}, transport: { send: async (m) => sent.push(m) } });
    assert.equal(r.ok, true, JSON.stringify(r.results.filter((x) => !x.ok)));
    assert.equal(sent.length, 0);
    assert.equal(byId(r.results).phones_without_plus.disabled.includes("phone-default"), true);
  });

  test("seed the bad rows (and good / old ones that must not count)", async () => {
    // blank_location
    await contact("blank_country", "W_US", { address: { timezone: "America/New_York" } });
    await contact("blank_tz", "W_US", { address: { country: "United States" } });
    await contact("blank_old", "W_US", { address: {}, created: ago(24 * 5) }); // outside the window
    await contact("good_us", "W_OK", { address: { country: "United States", timezone: "America/Chicago" } });
    // country_state_conflict
    await contact("india_florida", "W_US", { address: { country: "India", state: "Florida", timezone: "America/New_York" }, source: "import" });
    await contact("us_florida", "W_US", { address: { country: "United States", state: "FL", timezone: "America/New_York" } });
    // timezone_not_sub_account (log only): a non-imported contact with another zone; imported ones keep theirs
    await contact("tz_other", "W_US", { address: { country: "United States", timezone: "America/Los_Angeles" } });
    await contact("tz_imported", "W_US", { address: { country: "United States", timezone: "America/Denver" }, source: "import" });
    // phones_without_plus (flag)
    await contact("no_plus", "W_US", { phone: "5551234567" });
    // additional_custom_fields: a definition named "Additional Emails" with a value written in the window
    await db.pool.query("INSERT INTO custom_field_defs (id, sub_account_id, object_type, name, field_type) VALUES ('cf_add', 'W_US', 'contact', 'Additional Emails', 'TEXT'), ('cf_other', 'W_US', 'contact', 'Favourite colour', 'TEXT')");
    await contact("cf_written", "W_US", { cf: { cf_add: "x@example.com" } });
    await contact("cf_empty", "W_US", { cf: { cf_add: "" , cf_other: "blue" } });
    // sms_plus91_non_india: a US workspace texting +91; the India workspace may
    await sms("plus91_us", "W_US", { to: "+919876543210" });
    await sms("plus91_in", "W_IN", { to: "+919876543210" });
    await sms("plus91_inbound", "W_US", { to: "+919876543210", direction: "inbound" });
    // media_without_attachments
    await sms("mms_empty", "W_IN", { type: "sms", direction: "inbound", status: "completed", title: "MMS Received from +91 98", data: {} });
    await sms("mms_sent_empty", "W_IN", { type: "mms", data: { attachments: [] } });
    await sms("mms_ok", "W_IN", { type: "sms", direction: "inbound", status: "completed", title: "MMS Received from +91 98", data: { attachments: [{ url: "https://x/y.jpg" }] } });
    // sms_failure_spike in W_IN: 7 days at 5% failed, last 24 h at 50%
    for (let i = 0; i < 40; i++) await sms(`base_${i}`, "W_IN", { to: "+919800000000", status: i < 2 ? "failed" : "delivered", created: ago(48 + i) });
    for (let i = 0; i < 30; i++) await sms(`now_${i}`, "W_IN", { to: "+919800000000", status: i < 15 ? "undelivered" : "delivered", created: ago(2) });
    // jobs_stuck: in progress for 3 h with no progress; a fresh one is fine
    await db.pool.query(`INSERT INTO jobs (id, sub_account_id, type, status, started_at, created_at, updated_at, run_after) VALUES
      ('job_stuck', 'W_US', 'contact_import', 'in_progress', $1, $1, $1, $1),
      ('job_fresh', 'W_US', 'contact_import', 'in_progress', $2, $2, $2, $2)`, [ago(3), ago(0.1)]);
    // outbox_backlog: an event due for an hour
    await db.pool.query("INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, created_at, available_at) VALUES ('W_US', 'contact.created', 'contact', 'x', $1, $1)", [ago(1)]);
  });

  test("each check finds exactly its bad rows", async () => {
    const r = byId(await runChecks(db.pool, { now: NOW, env: { WATCHDOG_PHONE_PLUS: "on" } }));

    assert.deepEqual(accountIds(r.blank_location), ["W_US"]);
    assert.deepEqual(samples(r.blank_location, "W_US").sort(), ["blank_country", "blank_tz"]);

    assert.deepEqual(samples(r.country_state_conflict, "W_US"), ["india_florida"]);

    assert.equal(r.timezone_not_sub_account.logOnly, true);
    assert.deepEqual(samples(r.timezone_not_sub_account, "W_US"), ["tz_other"], "imported zones are allowed");

    assert.deepEqual(accountIds(r.sms_plus91_non_india), ["W_US"]);
    assert.deepEqual(samples(r.sms_plus91_non_india, "W_US"), ["plus91_us"]);

    assert.deepEqual(samples(r.media_without_attachments, "W_IN").sort(), ["mms_empty", "mms_sent_empty"]);

    assert.deepEqual(accountIds(r.sms_failure_spike), ["W_IN"]);
    assert.ok(r.sms_failure_spike.accounts[0].rate24h > 0.4, JSON.stringify(r.sms_failure_spike));

    assert.deepEqual(samples(r.additional_custom_fields, "W_US"), ["cf_written"]);

    assert.deepEqual(samples(r.jobs_stuck, "W_US"), ["contact_import:job_stuck"]);

    assert.equal(r.outbox_backlog.ok, false);

    assert.ok(samples(r.phones_without_plus, "W_US").includes("no_plus"));
    assert.ok(!samples(r.phones_without_plus, "W_US").includes("good_us"));
  });

  test("phones without + stays off unless WATCHDOG_PHONE_PLUS=on", async () => {
    const r = byId(await runChecks(db.pool, { now: NOW, env: {} }));
    assert.equal(r.phones_without_plus.ok, true);
    assert.ok(r.phones_without_plus.disabled);
    assert.equal(r.phones_without_plus.accounts.length, 0);
  });

  test("one summary e-mail a day to ALERT_EMAIL; log-only findings never fail the run", async () => {
    const sent = [];
    const transport = { send: async (m) => sent.push(m) };
    const env = { ALERT_EMAIL: "owner@example.com" };
    const a = await runWatchdog(db.pool, { now: NOW, env, transport });
    assert.equal(a.ok, false);
    assert.equal(a.emailed, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "owner@example.com");
    assert.match(sent[0].subject, /watchdog: \d+ check\(s\)/);
    assert.match(sent[0].text, /Texts sent to \+91 numbers from a sub-account outside India \[sms_plus91_non_india\]: 1/);
    assert.match(sent[0].text, /For a look \(log only/);
    assert.ok(!a.results.find((r) => r.id === "timezone_not_sub_account").ok);
    assert.equal(a.failing, a.results.filter((r) => !r.ok && !r.disabled && !r.logOnly).length);

    const b = await runWatchdog(db.pool, { now: NOW + 3600_000, env, transport });
    assert.equal(b.emailed, false, "the second run of the day sends nothing");
    assert.equal(sent.length, 1);

    const tomorrow = await runWatchdog(db.pool, { now: NOW + 26 * 3600_000, env, transport });
    assert.equal(tomorrow.emailed, true, "the next day gets its own summary");
  });

  test("an e-mail failure is recorded, not thrown", async () => {
    const r = await runWatchdog(db.pool, { now: NOW + 50 * 3600_000, env: {}, transport: { send: async () => { throw new Error("SES says no"); } } });
    assert.equal(r.emailed, false);
    const last = await latestWatchdog(db.pool);
    assert.equal(last.emailError, "SES says no");
  });

  test("summaryText lists each failing check with its sub-accounts", () => {
    const t = summaryText([{ id: "x", title: "X", ok: false, count: 2, accounts: [{ id: "S", name: "Shop", count: 2, samples: ["c1"] }] }]);
    assert.match(t, /\* X \[x\]: 2/);
    assert.match(t, /Shop \(S\): 2 {2}e\.g\. c1/);
  });
});

describe("where the results show", () => {
  let app;
  before(async () => {
    await seedTenancy(db.pool);
    // the newest run (a wide window so that the seeded rows are still in it)
    await runWatchdog(db.pool, { now: NOW + 60 * 3600_000, windowHours: 100, env: {}, transport: null });
    app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [] } });
    await app.ready();
  });
  after(async () => { await app?.close(); });

  test("GET /v1/admin/watchdog: platform admins only; newest run and the recent ones", async () => {
    assert.equal((await app.inject({ method: "GET", url: "/v1/admin/watchdog", headers: auth("agencyOwner") })).statusCode, 403);
    const r = await app.inject({ method: "GET", url: "/v1/admin/watchdog", headers: auth("platform") });
    assert.equal(r.statusCode, 200, r.body);
    const w = r.json();
    assert.equal(w.latest.ok, false);
    assert.ok(w.latest.results.some((c) => c.id === "sms_plus91_non_india" && !c.ok));
    assert.ok(w.recent.length >= 3);
  });

  test("platformHealth carries the watchdog summary (names and counts, no contact ids)", async () => {
    const r = await app.inject({ method: "POST", url: "/v1/callables/platformHealth", headers: auth("platform"), payload: { data: {} } });
    assert.equal(r.statusCode, 200, r.body);
    const body = r.json();
    const h = body.result || body.data || body;
    assert.ok(h.watchdog, JSON.stringify(Object.keys(h)));
    assert.equal(h.watchdog.ok, false);
    assert.ok(h.watchdog.checks.some((c) => c.id === "blank_location" && c.count >= 2));
    assert.ok(!JSON.stringify(h.watchdog).includes("india_florida"), "no contact ids on the health page");
  });
});
