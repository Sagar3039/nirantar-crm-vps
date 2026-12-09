/**
 * SMS list hygiene and opt-out reduction (src/conversations/smsHygiene.js) on a real PostgreSQL, Twilio faked:
 *   - bulk SMS "Reply STOP to opt out." footer: on the first text to a number by default, always, or off
 *   - landlines / invalid numbers learnt from Twilio's answers (free) are skipped by later bulk sends, counted as skipped
 *   - paid Twilio Lookups: off by default; when on, at most the monthly cap
 *   - auto-DND: 3 undelivered texts in a row (30003 / 30005 / 30006) turn SMS DND on, with a note; a delivery resets the
 *     run; "Turn SMS back on" undoes it (not after a STOP)
 *   - the 30-day STOP rate the composer warns about (over 1.5 %)
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, SUBS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { createConversationsContext } from "../src/conversations/context.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { messagingJobHandlers } from "../src/conversations/messagingRegister.js";
import { twilioSignature } from "../src/conversations/twilio.js";
import * as repo from "../src/conversations/repo.js";
import { insertAccount, newAccountDoc, agencyKey } from "../src/billing/accounts.js";
import { cleanSettings, footerMode, lineTypeFromError, lineTypeFromLookup, OPT_OUT_FOOTER } from "../src/conversations/smsHygiene.js";

const KEY = "45".repeat(32);
const BASE = "https://crm.test";
const hex = (n, len = 32) => n.toString(16).padStart(len, "0");
const AC = `AC${hex(21)}`;
const TOKEN = "hygiene-auth-token";
const MAIN = "+15557771001";
const box = createSecretBox(KEY);

Object.assign(SUBS, { SH: { id: "SH", agency_id: "A1", timezone: "America/New_York", name: "Hygiene Shop" } });

/* ---- fake Twilio: sends, per-number errors, Lookup v2 ------------------------------------------------------------- */
const twilio = { calls: [], n: 0, answer: new Map(), lookup: new Map() };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function twilioFetch(url, opts = {}) {
  const body = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null;
  twilio.calls.push({ url, method: opts.method || "GET", body });
  if (url.endsWith("/Messages.json") && opts.method === "POST") {
    const a = twilio.answer.get(body.To);
    if (a) return json(a[0], a[1]);
    return json(201, { sid: `SM${hex(++twilio.n)}`, status: "queued" });
  }
  if (url.startsWith("https://lookups.twilio.com/v2/PhoneNumbers/")) {
    const n = decodeURIComponent(url.split("/PhoneNumbers/")[1].split("?")[0]);
    return json(200, { phone_number: n, valid: true, line_type_intelligence: { type: twilio.lookup.get(n) || "mobile" } });
  }
  if (/IncomingPhoneNumbers\.json/.test(url)) return json(200, { incoming_phone_numbers: [] });
  return json(404, { message: "not faked" });
}
const sendsTo = (to) => twilio.calls.filter((c) => c.url.endsWith("/Messages.json") && c.method === "POST" && c.body.To === to);
const lookups = () => twilio.calls.filter((c) => c.url.startsWith("https://lookups.twilio.com/"));

let db;
let app;
let cx;
let clock = Date.now();
const config = { logger: false, streamSecret: "s", corsOrigins: [BASE], credentialsKey: KEY, publicBaseUrl: BASE, publicApiUrl: `${BASE}/api`, twilioFetch };
const work = async () => {
  clock += 3 * 60000;
  await db.pool.query("UPDATE jobs SET run_after = now() WHERE type = 'send_sms' AND status IN ('queued', 'in_progress') AND run_after > now()");
  await createJobRunner({ pool: db.pool, handlers: messagingJobHandlers(cx, { config, now: () => clock }) }).drain();
};

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
  cx = createConversationsContext({ pool: db.pool, config });
  await repo.upsertTwilioCredDoc(db.pool, box, "tcgSH", { sub_account_id: "SH", agency_id: "A1", account_sid: AC, auth_token: TOKEN, default_number: MAIN, assigned_numbers: [MAIN], default_country_code: "1" });
  const acc = newAccountDoc(agencyKey("A1"), { agencyId: "A1" });
  await insertAccount(db.pool, { ...acc, status: "active", plan_id: "unlimited", current_period_end: Date.now() + 20 * 86400000 });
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
const contact = (body) => ok("POST", "/v1/accounts/SH/contacts", body, "agencyOwner", 201).then((r) => r.contact);
const bulk = (body) => ok("POST", "/v1/accounts/SH/messaging/bulk", { consent: true, action_name: "Hygiene", channel: "sms", ...body }, "agencyOwner", 201);
const rowsOf = (id) => db.pool.query("SELECT * FROM campaign_recipients WHERE campaign_id = $1", [id]).then((r) => r.rows);
const jobOf = (id) => db.pool.query("SELECT * FROM jobs WHERE id = $1", [id]).then((r) => r.rows[0]);
const form = (p) => new URLSearchParams(p).toString();
const hook = (path, params) => app.inject({ method: "POST", url: path, payload: form(params), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSignature(TOKEN, `${BASE}${path}`, params) } });
const status = (sid, MessageStatus, ErrorCode) => hook("/webhooks/sms-status", { AccountSid: AC, MessageSid: sid, MessageStatus, ...(ErrorCode ? { ErrorCode } : {}) });
const contactRow = (id) => db.pool.query("SELECT * FROM contacts WHERE sub_account_id = 'SH' AND id = $1", [id]).then((r) => r.rows[0]);
/** One single text to the contact (the inbox composer), -> its Twilio sid. */
async function textTo(c) {
  await ok("POST", "/v1/accounts/SH/messages/sms", { to: c.phone, contactId: c.id, message: "Hello" });
  return (await db.pool.query("SELECT provider_sid FROM activities WHERE sub_account_id = 'SH' AND contact_id = $1 AND type = 'sms' ORDER BY created_at DESC LIMIT 1", [c.id])).rows[0].provider_sid;
}

describe("pure parts", () => {
  test("Twilio answers and lookups say what a number is", () => {
    assert.equal(lineTypeFromError("21614"), "landline");
    assert.equal(lineTypeFromError(21635), "landline");
    assert.equal(lineTypeFromError("21211"), null, "21211 is a format rejection: Retry failed must try it again");
    assert.equal(lineTypeFromError("30003"), null, "an unreachable phone is not a landline");
    assert.equal(lineTypeFromLookup({ valid: false }), "invalid");
    assert.equal(lineTypeFromLookup({ valid: true, line_type_intelligence: { type: "landline" } }), "landline");
    assert.equal(lineTypeFromLookup({ valid: true, line_type_intelligence: { type: "nonFixedVoip" } }), "voip");
    assert.equal(footerMode(undefined), "off", "off unless chosen (owner, 2026-12-09)");
    assert.equal(footerMode("off"), "off");
    assert.equal(footerMode("weird"), "off");
    assert.equal(footerMode("first"), "first");
  });
  test("settings: lookups off by default; limits are checked", () => {
    assert.deepEqual(cleanSettings({}), { lookup_enabled: false, lookup_monthly_cap: 1000, auto_dnd_enabled: true, auto_dnd_threshold: 3 });
    assert.throws(() => cleanSettings({ auto_dnd_threshold: 1 }), /between 2 and 10/);
    assert.throws(() => cleanSettings({ lookup_monthly_cap: -5 }), /between 0 and/);
  });
});

describe("bulk SMS opt-out footer", () => {
  test("first text to a number gets 'Reply STOP to opt out.'; the next bulk text does not; 'always' / 'off' / a message naming STOP", async () => {
    const c = await contact({ first_name: "Foot", phone: "+15552220001" });
    const pc = await contact({ first_name: "Plain", phone: "+15552220009" });
    const plain = await bulk({ contactIds: [pc.id], message: "Plain" });
    assert.equal((await jobOf(plain.actionId)).params.content.opt_out_footer, "off", "the default of a new bulk text: no line (owner, 2026-12-09)");
    const first = await bulk({ contactIds: [c.id], message: "Hi {{contact.first_name}}", opt_out_footer: "first" });
    await work();
    assert.equal(sendsTo("+15552220001").at(-1).body.Body, `Hi Foot\n\n${OPT_OUT_FOOTER}`);
    await bulk({ contactIds: [c.id], message: "Again" });
    await work();
    assert.equal(sendsTo("+15552220001").at(-1).body.Body, "Again", "texted before: no footer");
    await bulk({ contactIds: [c.id], message: "Always", opt_out_footer: "always" });
    await work();
    assert.equal(sendsTo("+15552220001").at(-1).body.Body, `Always\n\n${OPT_OUT_FOOTER}`);
    const d = await contact({ first_name: "Off", phone: "+15552220002" });
    await bulk({ contactIds: [d.id], message: "No footer", opt_out_footer: "off" });
    const e = await contact({ first_name: "Own", phone: "+15552220003" });
    await bulk({ contactIds: [e.id], message: "Text STOP to quit" });
    await work();
    assert.equal(sendsTo("+15552220002").at(-1).body.Body, "No footer");
    assert.equal(sendsTo("+15552220003").at(-1).body.Body, "Text STOP to quit", "already names STOP: not added twice");
  });

  test("a job started before the option existed (no opt_out_footer) is sent as written", async () => {
    const c = await contact({ first_name: "Old", phone: "+15552220004" });
    const r = await bulk({ contactIds: [c.id], message: "Legacy" });
    await db.pool.query("UPDATE jobs SET params = params #- '{content,opt_out_footer}' WHERE id = $1", [r.actionId]);
    await work();
    assert.equal(sendsTo("+15552220004").at(-1).body.Body, "Legacy");
  });
});

describe("landlines and dead numbers", () => {
  test("a landline Twilio refused (21614) is remembered, and the next bulk send skips it without calling Twilio", async () => {
    const land = await contact({ first_name: "Land", phone: "+15553330001" });
    const mob = await contact({ first_name: "Mob", phone: "+15553330002" });
    twilio.answer.set("+15553330001", [400, { code: 21614, message: "'To' number is not a valid mobile number" }]);
    const r1 = await bulk({ contactIds: [land.id, mob.id], message: "One", opt_out_footer: "off" });
    await work();
    assert.equal((await rowsOf(r1.actionId)).find((x) => x.contact_id === land.id).status, "failed");
    const known = (await db.pool.query("SELECT line_type, line_type_source FROM sms_number_health WHERE sub_account_id = 'SH' AND phone_digits = '5553330001'")).rows[0];
    assert.deepEqual(known, { line_type: "landline", line_type_source: "twilio_error" });

    const before = sendsTo("+15553330001").length;
    const r2 = await bulk({ contactIds: [land.id, mob.id], message: "Two", opt_out_footer: "off" });
    await work();
    const rows = await rowsOf(r2.actionId);
    assert.equal(rows.find((x) => x.contact_id === land.id).status, "skipped");
    assert.equal(rows.find((x) => x.contact_id === land.id).error, "landline");
    assert.equal(sendsTo("+15553330001").length, before, "Twilio not called for the landline");
    const job = await jobOf(r2.actionId);
    assert.deepEqual([job.stats.sent, job.stats.skipped], [1, 1], "counted in the campaign stats");
    assert.equal(lookups().length, 0, "no paid lookup: they are off by default");
  });

  test("paid lookups: only when the sub-account turns them on, and at most the monthly cap", async () => {
    assert.equal((await call("PUT", "/v1/accounts/SH/sms-hygiene", "staff", { lookup_enabled: true })).statusCode, 403, "not a sub-account admin");
    const s = await ok("PUT", "/v1/accounts/SH/sms-hygiene", { lookup_enabled: true, lookup_monthly_cap: 1 });
    assert.equal(s.lookup_enabled, true);
    assert.equal(s.lookups_this_month, 0);
    const a = await contact({ first_name: "A", phone: "+15554440001" });
    const b = await contact({ first_name: "B", phone: "+15554440002" });
    twilio.lookup.set("+15554440001", "landline");
    twilio.lookup.set("+15554440002", "landline");
    const r = await bulk({ contactIds: [a.id, b.id], message: "Lookup", opt_out_footer: "off" });
    await work();
    assert.equal(lookups().length, 1, "the cap of 1");
    const rows = await rowsOf(r.actionId);
    const looked = rows.filter((x) => x.error === "landline");
    assert.equal(looked.length, 1, "the looked-up landline is skipped");
    assert.equal(rows.filter((x) => x.status === "sent").length, 1, "the other one (no lookup left) is sent");
    assert.equal((await ok("GET", "/v1/accounts/SH/sms-hygiene")).lookups_this_month, 1);
  });
});

describe("auto-DND after failed deliveries", () => {
  test("3 undelivered texts in a row (30003 / 30005 / 30006) turn SMS DND on with a note; a repeated report counts once", async () => {
    const c = await contact({ first_name: "Dead", phone: "+15556660001" });
    const s1 = await textTo(c);
    await status(s1, "undelivered", "30003");
    await status(s1, "undelivered", "30003"); // the same message reported twice
    const s2 = await textTo(c);
    await status(s2, "undelivered", "30005");
    let row = await contactRow(c.id);
    assert.notEqual(row.dnd_settings?.sms, true, "2 failures: not yet");
    const s3 = await textTo(c);
    await status(s3, "failed", "30006");
    row = await contactRow(c.id);
    assert.equal(row.dnd_settings.sms, true);
    assert.equal(row.extra.sms_auto_dnd.code, "30006");
    assert.equal(row.extra.sms_auto_dnd.count, 3);
    const note = (await db.pool.query("SELECT title, body FROM activities WHERE sub_account_id = 'SH' AND contact_id = $1 AND type = 'note' ORDER BY created_at DESC LIMIT 1", [c.id])).rows[0];
    assert.equal(note.title, "SMS turned off automatically");
    assert.match(note.body, /3 texts in a row/);
    // the contact's Consent history shows it (banner with "Turn SMS back on")
    let hist = await ok("GET", `/v1/accounts/SH/contacts/${c.id}/consent-history`);
    assert.equal(hist.auto_dnd.code, "30006");
    assert.equal(hist.auto_dnd.count, 3);

    // "Turn SMS back on"
    const u = await ok("POST", `/v1/accounts/SH/contacts/${c.id}/sms-auto-dnd/undo`, {});
    assert.equal(u.dnd_settings.sms, false);
    row = await contactRow(c.id);
    assert.equal(row.extra.sms_auto_dnd, undefined);
    hist = await ok("GET", `/v1/accounts/SH/contacts/${c.id}/consent-history`);
    assert.equal(hist.auto_dnd, null, "the banner goes away");
    assert.equal((await db.pool.query("SELECT fail_streak FROM sms_number_health WHERE sub_account_id = 'SH' AND phone_digits = '5556660001'")).rows[0].fail_streak, 0);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM activities WHERE sub_account_id = 'SH' AND contact_id = $1 AND title = 'SMS turned back on'", [c.id])).rows[0].n, 1);
    assert.equal((await call("POST", `/v1/accounts/SH/contacts/${c.id}/sms-auto-dnd/undo`, "agencyOwner", {})).statusCode, 412, "nothing to undo");
  });

  test("a delivery resets the run; other errors (30007 filtering) do not count", async () => {
    const c = await contact({ first_name: "Flaky", phone: "+15556660002" });
    await status(await textTo(c), "undelivered", "30003");
    await status(await textTo(c), "undelivered", "30003");
    await status(await textTo(c), "delivered");
    await status(await textTo(c), "undelivered", "30003");
    await status(await textTo(c), "undelivered", "30007");
    assert.notEqual((await contactRow(c.id)).dnd_settings?.sms, true);
    assert.equal((await db.pool.query("SELECT fail_streak FROM sms_number_health WHERE sub_account_id = 'SH' AND phone_digits = '5556660002'")).rows[0].fail_streak, 1);
  });

  test("auto-DND can be turned off; Turn SMS back on is refused after a STOP", async () => {
    await ok("PUT", "/v1/accounts/SH/sms-hygiene", { auto_dnd_enabled: false });
    const c = await contact({ first_name: "Kept", phone: "+15556660003" });
    for (let i = 0; i < 3; i++) await status(await textTo(c), "undelivered", "30003");
    assert.notEqual((await contactRow(c.id)).dnd_settings?.sms, true, "setting off: no auto-DND");
    await ok("PUT", "/v1/accounts/SH/sms-hygiene", { auto_dnd_enabled: true, auto_dnd_threshold: 2 });

    const s = await contact({ first_name: "Stopper", phone: "+15556660004" });
    await status(await textTo(s), "undelivered", "30005");
    await status(await textTo(s), "undelivered", "30005");
    assert.equal((await contactRow(s.id)).dnd_settings.sms, true, "threshold 2");
    await hook("/webhooks/sms-inbound", { AccountSid: AC, From: "+15556660004", To: MAIN, Body: "STOP", MessageSid: `SM${hex(880001)}`, NumMedia: "0" });
    const r = await call("POST", `/v1/accounts/SH/contacts/${s.id}/sms-auto-dnd/undo`, "agencyOwner", {});
    assert.equal(r.statusCode, 412);
    assert.match(r.json().error.message, /replied STOP/);
  });
});

describe("STOP rate", () => {
  test("the bulk preview gives the 30-day STOP rate and flags it over 1.5 %", async () => {
    await db.pool.query("DELETE FROM messaging_opt_events WHERE sub_account_id = 'SH'");
    // 200 delivered texts, 4 STOP replies = 2 %
    await db.pool.query(
      `INSERT INTO activities (id, sub_account_id, agency_id, type, direction, status, to_number, from_number, created_at)
       SELECT 'rate' || g, 'SH', 'A1', 'sms', 'outbound', 'delivered', '+1555777' || lpad(g::text, 4, '0'), $1, now() - interval '1 day' FROM generate_series(1, 200) g`,
      [MAIN],
    );
    await db.pool.query("INSERT INTO messaging_opt_events (sub_account_id, phone_digits, channel, keyword, source) SELECT 'SH', '555777000' || g, 'sms', 'stop', 'keyword' FROM generate_series(1, 4) g");
    const c = await contact({ first_name: "Rate", phone: "+15558880001" });
    const p = await ok("POST", "/v1/accounts/SH/messaging/bulk/preview", { channel: "sms", contactIds: [c.id] });
    assert.ok(p.stop_rate.delivered >= 200);
    assert.equal(p.stop_rate.stops, 4);
    assert.equal(p.stop_rate.high, true);
    assert.equal(p.stop_rate.warn_at, 0.015);
    assert.equal(p.opt_out_footer_text, OPT_OUT_FOOTER);
    await db.pool.query("DELETE FROM messaging_opt_events WHERE sub_account_id = 'SH' AND phone_digits LIKE '555777000%'");
    await db.pool.query("INSERT INTO messaging_opt_events (sub_account_id, phone_digits, channel, keyword, source) VALUES ('SH', '5557770001', 'sms', 'stop', 'keyword')");
    assert.equal((await ok("POST", "/v1/accounts/SH/messaging/bulk/preview", { channel: "sms", contactIds: [c.id] })).stop_rate.high, false, "0.5 %");
  });
});
