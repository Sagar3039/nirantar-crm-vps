/**
 * Stuck "sent" SMS re-check (master plan Phase 0.6, src/conversations/statusRecheck.js): texts still "sent" 2 h after
 * sending are asked of Twilio and updated like the status webhook does; paced per Twilio account, batched, each text
 * asked at most once per 20 h and 5 times.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { createConversationsContext } from "../src/conversations/context.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import * as repo from "../src/conversations/repo.js";
import { recheckStuckSms, stuckSentMessages, RECHECK } from "../src/conversations/statusRecheck.js";

const KEY = "22".repeat(32);
const AC1 = `AC${"1".repeat(32)}`;
const AC2 = `AC${"2".repeat(32)}`;
const sid = (n) => `SM${String(n).padStart(32, "0")}`;
const HOUR = 3600 * 1000;

let db;
let cx;
const twilio = { answers: {}, calls: [], at: [] };
async function fakeFetch(url) {
  const u = new URL(url);
  const m = /\/Accounts\/(AC\w+)\/Messages\/(\w+)\.json$/.exec(u.pathname);
  twilio.calls.push(m ? `${m[1]}:${m[2]}` : u.pathname);
  twilio.at.push(Date.now());
  const a = m && twilio.answers[m[2]];
  if (!a) return new Response(JSON.stringify({ code: 20404, message: "not found" }), { status: 404 });
  if (a === 429) return new Response(JSON.stringify({ code: 20429, message: "Too many requests" }), { status: 429 });
  return new Response(JSON.stringify({ sid: m[2], ...a }), { status: 200 });
}

async function msg(id, accountId, { status = "sent", ageMs = 3 * HOUR, data = {}, type = "sms", provider_sid = sid(id) } = {}) {
  await db.pool.query(
    `INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, body, from_number, to_number, provider_sid, data, created_at)
     VALUES ($1, $2, 'c1', $3, 'outbound', $4, 'hi', '+15550000001', '+15550000002', $5, $6, now() - make_interval(secs => $7 / 1000.0))`,
    [`m${id}`, accountId, type, status, provider_sid, data, ageMs],
  );
}
const row = async (id) => (await db.pool.query("SELECT status, data FROM activities WHERE id = $1", [`m${id}`])).rows[0];

before(async () => {
  db = await startPg();
  const box = createSecretBox(KEY);
  await repo.upsertTwilioCredDoc(db.pool, box, "t1", { sub_account_id: "R1", agency_id: "AG", account_sid: AC1, auth_token: "tok1" });
  await repo.upsertTwilioCredDoc(db.pool, box, "t2", { sub_account_id: "R2", agency_id: "AG", account_sid: AC2, auth_token: "tok2" });
  cx = createConversationsContext({ pool: db.pool, config: { credentialsKey: KEY, publicBaseUrl: "https://crm.test", twilioFetch: fakeFetch, billing: null } });
});
after(async () => { await db?.stop(); });

test("which texts are stuck: outbound, Twilio, 'sent', older than 2 h, inside the window, not asked lately", async () => {
  await msg(1, "R1");                                                   // yes
  await msg(2, "R1", { ageMs: HOUR });                                  // too new
  await msg(3, "R1", { status: "delivered" });                          // done
  await msg(4, "R1", { ageMs: 10 * 24 * HOUR });                        // outside the 3-day window (nightly: in)
  await msg(5, "R1", { data: { provider: "msg91" } });                  // not Twilio
  await msg(6, "R1", { data: { status_checked_at: new Date().toISOString(), status_checks: 1 } }); // asked lately
  await msg(7, "R1", { data: { status_checks: RECHECK.maxChecks } });   // given up
  await msg(8, "R1", { provider_sid: "wamid.x" });                      // Meta WhatsApp
  const regular = (await stuckSentMessages(db.pool)).map((r) => r.id);
  assert.deepEqual(regular, ["m1"]);
  const nightly = (await stuckSentMessages(db.pool, { lookbackDays: 30 })).map((r) => r.id).sort();
  assert.deepEqual(nightly, ["m1", "m4"]);
  await db.pool.query("DELETE FROM activities");
});

test("a run updates delivered / undelivered / failed with the error code, notes still-sent ones, paces per account", async () => {
  twilio.calls.length = 0;
  twilio.at.length = 0;
  await msg(11, "R1");
  await msg(12, "R1");
  await msg(13, "R1");
  await msg(14, "R2");
  await msg(15, "R1");
  twilio.answers[sid(11)] = { status: "delivered", error_code: null };
  twilio.answers[sid(12)] = { status: "undelivered", error_code: 30005, error_message: "Unknown destination handset" };
  twilio.answers[sid(13)] = { status: "sent", error_code: null };
  twilio.answers[sid(14)] = { status: "failed", error_code: 30007 };
  // 15: Twilio does not know it (404) -> noted, not changed
  const sleeps = [];
  const r = await recheckStuckSms(cx, { sleep: async (ms) => { sleeps.push(ms); } });
  assert.equal(r.candidates, 5);
  assert.equal(r.checked, 4);
  assert.equal(r.updated, 3);
  assert.deepEqual(r.byStatus, { delivered: 1, undelivered: 1, failed: 1 });
  assert.equal(r.errors, 1);
  assert.equal((await row(11)).status, "delivered");
  assert.ok((await row(11)).data.delivered_at);
  const m12 = await row(12);
  assert.equal(m12.status, "undelivered");
  assert.equal(m12.data.error_code, "30005");
  assert.equal(m12.data.error_message, "Unknown destination handset");
  assert.equal(m12.data.status_source, "recheck");
  assert.equal((await row(14)).status, "failed");
  assert.equal((await row(14)).data.error_code, "30007");
  const m13 = await row(13);
  assert.equal(m13.status, "sent");
  assert.equal(m13.data.status_checks, 1);
  assert.equal(m13.data.status_check_twilio, "sent");
  assert.ok(m13.data.status_checked_at);
  assert.match((await row(15)).data.status_check_error, /not found/);
  // R1's four requests went one after another with the pacing gap in between; R2's on its own queue
  assert.equal(twilio.calls.filter((c) => c.startsWith(AC1)).length, 4);
  assert.equal(sleeps.length, 3);
  assert.ok(sleeps.every((ms) => ms >= 1000 / RECHECK.perSecond));
  // asked again only after 20 h
  const again = await recheckStuckSms(cx, { sleep: async () => {} });
  assert.equal(again.candidates, 0);
  const later = await recheckStuckSms(cx, { now: new Date(Date.now() + 21 * HOUR), sleep: async () => {} });
  assert.deepEqual(later.byStatus, {});
  assert.equal(later.candidates, 2); // 13 (still sent) and 15 (unknown); the window moved but both are inside 3 days
  await db.pool.query("DELETE FROM activities");
});

test("Twilio rate limiting stops that account for the run; a STOP error code becomes an opt-out", async () => {
  await msg(21, "R1");
  await msg(22, "R1");
  await msg(23, "R2");
  twilio.answers[sid(21)] = 429;
  twilio.answers[sid(22)] = { status: "delivered" };
  twilio.answers[sid(23)] = { status: "undelivered", error_code: 21610 };
  const r = await recheckStuckSms(cx, { sleep: async () => {} });
  assert.ok(r.skippedAccounts.some((s) => s.includes(AC1) && /rate limited/.test(s)));
  assert.equal((await row(21)).status, "sent");
  assert.equal((await row(22)).status, "sent", "the rest of a rate-limited account waits for the next run");
  assert.equal((await row(23)).status, "undelivered");
  const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM messaging_opt_events WHERE sub_account_id = 'R2'");
  assert.ok(rows[0].n >= 1, "21610 recorded as an SMS opt-out");
});

test("the worker starts the re-check timer", async () => {
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(new URL("../src/conversations/messagingRegister.js", import.meta.url), "utf8"), /startStatusRecheck\(cx/);
});
