/**
 * Delivery status times on outbound message Activities (lib/messageStatus.js) for Conversations "Message info":
 * the Twilio status callback (applyTwilioStatus) moves the status only forward, stores sent_at / delivered_at /
 * read_at / failed_at once, fills in the sender number, and never touches another sub-account's message; the MSG91
 * report path (sms/queue.js applyStatusToActivity) stores delivered_at / failed_at once.
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

const db = makeDb();
function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, "..", rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
stub("src/lib/admin.js", { db, admin: {} });

const S = require("../src/lib/messageStatus");
const { applyTwilioStatus } = require("../src/smsWebhooks");
const { applyStatusToActivity } = require("../src/sms/queue");

const T0 = Date.parse("2026-11-22T10:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();

test("status rank: queued < sent < failed < delivered < read; unknown values never apply", () => {
  assert.ok(S.statusRank("queued") < S.statusRank("sent"));
  assert.ok(S.statusRank("sent") < S.statusRank("undelivered"));
  assert.ok(S.statusRank("failed") < S.statusRank("delivered"));
  assert.ok(S.statusRank("delivered") < S.statusRank("read"));
  assert.equal(S.statusRank("weird"), -1);
  assert.equal(S.movesForward("sent", "delivered"), true);
  assert.equal(S.movesForward("delivered", "sent"), false);
  assert.equal(S.movesForward("read", "delivered"), false);
  assert.equal(S.movesForward(undefined, "sent"), true, "a message with no status yet takes any known one");
  assert.equal(S.movesForward("sent", "receiving"), false);
});

test("status time fields: recorded once, never overwritten", () => {
  assert.deepStrictEqual(S.statusTimestamps({}, "delivered", "t1"), { delivered_at: "t1" });
  assert.deepStrictEqual(S.statusTimestamps({ delivered_at: "t0" }, "delivered", "t1"), {});
  assert.deepStrictEqual(S.statusTimestamps({}, "undelivered", "t1"), { failed_at: "t1" });
  assert.deepStrictEqual(S.statusTimestamps({}, "queued", "t1"), {}, "no time field for queued");
});

test("twilioStatusPatch: forward only, Twilio's 'sent' adds its time to a message stored as sent, error code on failure", () => {
  assert.deepStrictEqual(S.twilioStatusPatch({ status: "sent" }, { status: "sent" }, "t1"), { sent_at: "t1", updated_date: "t1" });
  assert.deepStrictEqual(S.twilioStatusPatch({ status: "sent", sent_at: "t1" }, { status: "sent" }, "t2"), null, "a repeat changes nothing");
  assert.deepStrictEqual(S.twilioStatusPatch({ status: "sent" }, { status: "delivered" }, "t2"), { status: "delivered", delivered_at: "t2", updated_date: "t2" });
  assert.deepStrictEqual(S.twilioStatusPatch({ status: "delivered" }, { status: "sent" }, "t3"), null, "a late 'sent' is ignored");
  assert.deepStrictEqual(S.twilioStatusPatch({ status: "sent" }, { status: "undelivered", errorCode: 30007 }, "t4"),
    { status: "undelivered", failed_at: "t4", error_code: "30007", updated_date: "t4" });
  assert.deepStrictEqual(S.twilioStatusPatch({ status: "delivered" }, { status: "sent", from: "+15550001111" }, "t5"),
    { from_number: "+15550001111", updated_date: "t5" }, "the sender number fills in even from a stale report");
  assert.deepStrictEqual(S.twilioStatusPatch({ status: "sent", from_number: "+1555" }, { status: "queued", from: "+1666" }, "t6"), null);
});

test("Twilio callback: sent -> delivered -> read with times; late and repeated reports change nothing", async () => {
  db.store.clear();
  db.store.set("Activity/a1", { sub_account_id: "s1", type: "whatsapp", direction: "outbound", status: "sent", provider_sid: "SM1", to_number: "whatsapp:+919800000001", created_date: iso(T0) });
  const before = await applyTwilioStatus({ accountId: "s1", messageSid: "SM1", status: "sent", from: "whatsapp:+14155238886", now: T0 + 1000 });
  assert.equal(before.status, "sent", "returns the Activity as it was (for the bulk stats / refund)");
  let a = db.store.get("Activity/a1");
  assert.equal(a.sent_at, iso(T0 + 1000));
  assert.equal(a.from_number, "whatsapp:+14155238886");

  await applyTwilioStatus({ accountId: "s1", messageSid: "SM1", status: "delivered", now: T0 + 5000 });
  await applyTwilioStatus({ accountId: "s1", messageSid: "SM1", status: "read", now: T0 + 9000 });
  await applyTwilioStatus({ accountId: "s1", messageSid: "SM1", status: "delivered", now: T0 + 12000 }); // late
  await applyTwilioStatus({ accountId: "s1", messageSid: "SM1", status: "sent", now: T0 + 13000 }); // late
  a = db.store.get("Activity/a1");
  assert.equal(a.status, "read");
  assert.equal(a.sent_at, iso(T0 + 1000));
  assert.equal(a.delivered_at, iso(T0 + 5000));
  assert.equal(a.read_at, iso(T0 + 9000));
});

test("Twilio callback: failure stores the time and the carrier code once; another sub-account's message is untouched", async () => {
  db.store.clear();
  db.store.set("Activity/f1", { sub_account_id: "s1", type: "sms", direction: "outbound", status: "sent", provider_sid: "SMF" });
  db.store.set("Activity/o1", { sub_account_id: "s2", type: "sms", direction: "outbound", status: "sent", provider_sid: "SMO" });
  await applyTwilioStatus({ accountId: "s1", messageSid: "SMF", status: "undelivered", errorCode: "30007", now: T0 });
  await applyTwilioStatus({ accountId: "s1", messageSid: "SMF", status: "undelivered", errorCode: "30007", now: T0 + 60000 });
  const f = db.store.get("Activity/f1");
  assert.equal(f.status, "undelivered");
  assert.equal(f.error_code, "30007");
  assert.equal(f.failed_at, iso(T0));

  assert.equal(await applyTwilioStatus({ accountId: "s1", messageSid: "SMO", status: "delivered", now: T0 }), null);
  assert.equal(db.store.get("Activity/o1").status, "sent");
  assert.equal(db.store.get("Activity/o1").delivered_at, undefined);
  assert.equal(await applyTwilioStatus({ accountId: "s1", messageSid: "SM-none", status: "delivered", now: T0 }), null);
});

test("MSG91 reports: delivered_at / failed_at stored once, with the report time when known", async () => {
  db.store.clear();
  db.store.set("Activity/m1", { sub_account_id: "s1", type: "sms", direction: "outbound", status: "sent", provider_sid: "req1", provider: "msg91" });
  db.store.set("Activity/m2", { sub_account_id: "s1", type: "sms", direction: "outbound", status: "sent", provider_sid: "req2", provider: "msg91" });
  assert.equal(await applyStatusToActivity("s1", "req1", "delivered", { at: "2026-11-22T10:05:00.000Z" }), true);
  await applyStatusToActivity("s1", "req1", "delivered", { at: "2026-11-22T11:00:00.000Z" });
  assert.equal(db.store.get("Activity/m1").status, "delivered");
  assert.equal(db.store.get("Activity/m1").delivered_at, "2026-11-22T10:05:00.000Z");

  await applyStatusToActivity("s1", "req2", "failed", { code: 16, reason: "Template Id not found on DLT" });
  const m2 = db.store.get("Activity/m2");
  assert.equal(m2.status, "failed");
  assert.ok(Number.isFinite(Date.parse(m2.failed_at)), "no report time: when the report reached us");
  assert.equal(m2.error_code, "16");
  assert.equal(await applyStatusToActivity("s2", "req1", "failed"), false, "another sub-account's message");
});
