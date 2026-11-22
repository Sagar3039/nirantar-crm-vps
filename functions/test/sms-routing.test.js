/**
 * India SMS end to end against an in-memory Firestore: provider routing in deliverSms (Twilio unchanged, MSG91 with DLT
 * templates), refusals, the promotional queue and its drain, the MSG91 delivery-report webhook (idempotent, tenant
 * scoped), the bulk / workflow pre-checks, and the smsSettings callable (permissions, registry, templates, CSV import).
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");
const { HttpsError } = require("firebase-functions/v2/https");

// ---- Firestore + module stubs ---------------------------------------------------------------------------------------
const db = makeDb();
db.batch = () => {
  const ops = [];
  return { set: (ref, data) => { ops.push(() => ref.set(data)); }, commit: async () => { for (const op of ops) await op(); } };
};
function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, "..", rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
const calls = { twilio: [], fetch: [], check: [], record: [], refund: [], audit: [] };
const ctl = { locked: false, msg91Reply: null };
require.cache[require.resolve("firebase-admin/firestore")] = { id: "fa", filename: "fa", loaded: true, exports: { FieldValue: { increment: (n) => n } } };
require.cache[require.resolve("twilio")] = {
  id: "twilio", filename: "twilio", loaded: true,
  exports: () => ({ messages: { create: async (m) => { calls.twilio.push(m); return { sid: `SM${calls.twilio.length}`, status: "queued" }; } } }),
};
stub("src/lib/admin.js", { db, admin: {} });
stub("src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("src/lib/audit.js", { writeAudit: async (a) => { calls.audit.push(a); } });
stub("src/billing/hooks.js", {
  checkCanSend: async (acc, opts) => {
    calls.check.push({ acc, ...opts });
    if (ctl.locked) throw new HttpsError("failed-precondition", "This sub-account is paused, so nothing can be sent.");
  },
  recordSms: async (acc, x) => { calls.record.push({ acc, ...x }); },
  recordInboundSms: async () => {},
  refundFailedMessage: async (acc, ref, status) => { calls.refund.push({ acc, ref, status }); },
  recordEmail: async () => {},
});
stub("src/lib/credentialsStore.js", {
  getTwilioCredDoc: async () => ({ account_sid: "AC1", auth_token: "t", default_number: "+15550000000", assigned_numbers: ["+15550000000"] }),
  getTwilioCredDocForInbound: async () => null,
  getEmailSettingsDoc: async () => ({}),
  agencyIdForKey: async () => null,
});

const routing = require("../src/sms/routing");
const store = require("../src/sms/store");
const queue = require("../src/sms/queue");
const webhook = require("../src/sms/webhook");
const api = require("../src/sms/api");
const { deliverSms, performSmsSend } = require("../src/twilioMessaging");
const bulk = require("../src/bulkMessaging");

let requestSeq = 0;
function fakeFetch(url, init) {
  const body = init.body ? JSON.parse(init.body) : null;
  calls.fetch.push({ url, init, body });
  const reply = typeof ctl.msg91Reply === "function" ? ctl.msg91Reply(url, body) : ctl.msg91Reply;
  const r = reply || (url.endsWith("/flows")
    ? { body: { msg_type: "Success", data: [{ flow_id: "65a1b2c3d4e5f60718293a4b", flow_name: "Order" }] } }
    : { body: { type: "success", message: `req${++requestSeq}` } });
  return Promise.resolve({ status: r.status || 200, ok: (r.status || 200) < 300, text: async () => JSON.stringify(r.body) });
}
const clock = { now: new Date("2026-11-21T06:30:00Z") }; // 12:00 IST
routing.deps.fetch = fakeFetch;
routing.deps.now = () => clock.now;
api.deps.fetch = fakeFetch;
api.deps.now = () => clock.now;

const ORDER = "1107161234567890123";
const PROMO = "1107161234567890124";
const UNLINKED = "1107161234567890125";
const sender = { uid: "owner", profile: { email: "owner@x.com", display_name: "Owner", status: "active", role: "agency_owner", agency_id: "ag1" }, token: {} };

function seed({ provider = "msg91" } = {}) {
  db.store.clear();
  for (const k of Object.keys(calls)) calls[k].length = 0;
  ctl.locked = false;
  ctl.msg91Reply = null;
  requestSeq = 0;
  clock.now = new Date("2026-11-21T06:30:00Z");
  store.invalidate();
  const put = (p, d) => db.store.set(p, JSON.parse(JSON.stringify(d)));
  put("SubAccount/s1", { agency_id: "ag1", name: "Acme" });
  put("SubAccount/s2", { agency_id: "ag2", name: "Other" });
  put("Users/owner", sender.profile);
  put("Users/staff", { status: "active", role: "staff", agency_id: "ag1", assigned_subaccounts: ["s1"], email: "staff@x.com" });
  put("Users/owner2", { status: "active", role: "agency_owner", agency_id: "ag2", email: "o2@x.com" });
  put("Contact/c1", { sub_account_id: "s1", first_name: "Ann", last_name: "Lee", phone: "+919876543210" });
  if (provider) put("SmsProviderConfig/s1", { sub_account_id: "s1", agency_id: "ag1", provider, msg91_auth_key: "KEYabcdef123456", webhook_token: "tok_s1_secret", default_country_code: "91" });
  put("SmsProviderConfig/s2", { sub_account_id: "s2", agency_id: "ag2", provider: "msg91", msg91_auth_key: "KEYother1234567", webhook_token: "tok_s2_secret" });
  put("DltRegistry/s1", { sub_account_id: "s1", entity_id: "1201160000000000001", headers: ["NIRNTR", "123456"] });
  const tpl = (id, extra) => put(`DltTemplate/s1_${id}`, { sub_account_id: "s1", agency_id: "ag1", template_id: id, headers: ["NIRNTR"], msg91_vars: [], active: true, ...extra });
  tpl(ORDER, { name: "Order ready", category: "service_implicit", content: "Dear {#var#}, your order {#var#} is ready for pickup.", msg91_template_id: "65a1b2c3d4e5f60718293a4b", msg91_vars: ["name", "order"] });
  tpl(PROMO, { name: "Weekend offer", category: "promotional", content: "Flat {#numeric#}% off this weekend at {#var#}. T&C apply.", headers: ["123456"], msg91_template_id: "65a1b2c3d4e5f60718293a4c" });
  tpl(UNLINKED, { name: "Visit confirmed", category: "service_implicit", content: "Your visit on {#var#} is confirmed.", msg91_template_id: "" });
}
const docs = (coll) => db.ids(coll).map((id) => ({ id, ...db.store.get(`${coll}/${id}`) }));
const activities = () => docs("Activity");
const flowCalls = () => calls.fetch.filter((c) => c.url.endsWith("/flow"));

// ---- routing ----------------------------------------------------------------------------------------------------------

test("Twilio sub-accounts are unchanged: no provider saved, or Twilio chosen", async () => {
  seed({ provider: null });
  db.store.delete("SmsProviderConfig/s1");
  const a = await deliverSms("s1", { to: "+919876543210", message: "anything at all" });
  assert.equal(a.sid, "SM1");
  seed({ provider: "twilio" });
  const b = await deliverSms("s1", { to: "+919876543210", message: "anything at all" });
  assert.equal(b.sid, "SM1");
  assert.equal(b.provider, undefined);
  assert.equal(calls.fetch.length, 0, "MSG91 never called");
  assert.equal(calls.twilio.length, 1);
});

test("MSG91: a manual send matches the DLT template, sends its variables, logs it and meters it at charge 0", async () => {
  seed();
  const res = await performSmsSend("s1", sender, { to: "+91 98765 43210", message: "Dear {{contact.first_name}}, your order A-12 is ready for pickup.", contactId: "c1" });
  assert.equal(res.sid, "req1");
  assert.equal(calls.twilio.length, 0, "never falls back to Twilio");
  const [call] = flowCalls();
  assert.equal(call.init.headers.authkey, "KEYabcdef123456");
  assert.deepStrictEqual(call.body, { template_id: "65a1b2c3d4e5f60718293a4b", short_url: "0", recipients: [{ mobiles: "919876543210", name: "Ann", order: "A-12" }] });
  const [act] = activities();
  assert.equal(act.status, "sent");
  assert.equal(act.provider_sid, "req1");
  assert.equal(act.provider, "msg91");
  assert.equal(act.dlt_template_id, ORDER);
  assert.equal(act.contact_id, "c1");
  const log = db.store.get("SmsMessageLog/msg91_req1");
  assert.equal(log.sub_account_id, "s1");
  assert.equal(log.dlt_template_id, ORDER);
  assert.equal(log.status, "sent");
  assert.deepStrictEqual(calls.record.map((r) => [r.sid, r.account, r.isWhatsApp]), [["msg91:req1", "customer", false]], "D3: the agency's own MSG91 account pays");
  assert.equal(calls.check[0].account, "customer");
  assert.equal(calls.check[0].service, "sms_outbound");
});

test("MSG91 refusals: no matching template, not linked to MSG91, no entity ID, no key, attachments, unregistered header, locked account", async () => {
  seed();
  await assert.rejects(deliverSms("s1", { to: "+919876543210", message: "Hi Ann, your order is ready" }),
    (e) => e.code === "failed-precondition" && /^Not sent: This text does not match any approved DLT template, so Indian carriers would block it\. Closest is "Order ready"/.test(e.message));
  await assert.rejects(deliverSms("s1", { to: "+919876543210", message: `Dear ${"x".repeat(31)}, your order 1 is ready for pickup.` }), /DLT allows at most 30/);
  await assert.rejects(deliverSms("s1", { to: "+919876543210", message: "Your visit on Monday is confirmed." }), /matches DLT template "Visit confirmed", but that template is not linked to an MSG91 template yet/);
  await assert.rejects(deliverSms("s1", { to: "+919876543210", message: "Dear Ann, your order 1 is ready for pickup.", mediaUrls: ["https://x/y.png"] }), /carries text only/);

  db.store.set("DltTemplate/s1_" + ORDER, { ...db.store.get("DltTemplate/s1_" + ORDER), headers: ["OTHERH"] });
  store.invalidate();
  await assert.rejects(deliverSms("s1", { to: "+919876543210", message: "Dear Ann, your order 1 is ready for pickup." }), /uses sender header OTHERH, which is not one of your registered headers \(NIRNTR, 123456\)/);

  seed();
  db.store.set("DltRegistry/s1", { sub_account_id: "s1", entity_id: "", headers: [] });
  await assert.rejects(deliverSms("s1", { to: "+919876543210", message: "Dear Ann, your order 1 is ready for pickup." }), /add your DLT entity \(PE\) ID/);

  seed();
  db.store.set("SmsProviderConfig/s1", { ...db.store.get("SmsProviderConfig/s1"), msg91_auth_key: null });
  await assert.rejects(deliverSms("s1", { to: "+919876543210", message: "Dear Ann, your order 1 is ready for pickup." }), /auth key is missing/);

  seed();
  ctl.locked = true;
  await assert.rejects(deliverSms("s1", { to: "+919876543210", message: "Dear Ann, your order 1 is ready for pickup." }), /paused/);
  assert.equal(flowCalls().length, 0);
  assert.equal(calls.twilio.length, 0);
  assert.equal(activities().length, 0);
});

test("Do Not Disturb still blocks a manual MSG91 send before anything is sent", async () => {
  seed();
  db.store.set("Contact/c1", { ...db.store.get("Contact/c1"), dnd_settings: { sms: true } });
  await assert.rejects(performSmsSend("s1", sender, { to: "+919876543210", message: "Dear Ann, your order 1 is ready for pickup.", contactId: "c1" }), /Do Not Disturb turned on for SMS/);
  assert.equal(flowCalls().length, 0);
});

test("MSG91 errors keep their HTTP status so workflows retry outages but not refusals", async () => {
  seed();
  ctl.msg91Reply = { status: 503, body: { type: "error", message: "busy" } };
  await assert.rejects(deliverSms("s1", { to: "+919876543210", message: "Dear Ann, your order 1 is ready for pickup." }), (e) => e.code === "unavailable" && e.details.status === 503);
  ctl.msg91Reply = { status: 200, body: { type: "error", message: "Template not approved" } };
  await assert.rejects(deliverSms("s1", { to: "+919876543210", message: "Dear Ann, your order 1 is ready for pickup." }), (e) => e.code === "failed-precondition" && /Template not approved/.test(e.message));
  assert.equal(calls.record.length, 0, "nothing metered for a message that was not sent");
});

// ---- promotional window ------------------------------------------------------------------------------------------------

test("promotional SMS after 21:00 IST is queued, then sent by the drain at 10:00 IST and its Activity updated", async () => {
  seed();
  clock.now = new Date("2026-11-21T16:00:00Z"); // 21:30 IST
  const res = await performSmsSend("s1", sender, { to: "+919876543210", message: "Flat 20% off this weekend at Acme Store. T&C apply.", contactId: "c1" });
  assert.equal(res.queued, true);
  assert.equal(res.send_after, "2026-11-22T04:30:00.000Z");
  assert.match(res.notice, /waits until 22 Nov, 10:00 IST/);
  assert.equal(flowCalls().length, 0, "not sent at night");
  const [q] = docs("SmsQueue");
  assert.equal(q.status, "queued");
  assert.equal(q.send_after, "2026-11-22T04:30:00.000Z");
  const [act] = activities();
  assert.equal(act.status, "queued");
  assert.equal(act.provider_sid, `dltq_${q.id}`);
  assert.equal(act.queued_until, "2026-11-22T04:30:00.000Z");

  // 09:00 IST: nothing due yet
  assert.deepStrictEqual(await queue.drainQueue({ now: new Date("2026-11-22T03:30:00Z") }), { synced: 0 });
  // 10:05 IST: sent
  clock.now = new Date("2026-11-22T04:35:00Z");
  const out = await queue.drainQueue({ now: clock.now });
  assert.equal(out.sent, 1);
  assert.equal(flowCalls().length, 1);
  assert.deepStrictEqual(flowCalls()[0].body.recipients, [{ mobiles: "919876543210", VAR1: "20", VAR2: "Acme Store" }]);
  const after = db.store.get(`SmsQueue/${q.id}`);
  assert.equal(after.status, "sent");
  assert.equal(after.send_after, null);
  assert.equal(after.request_id, "req1");
  const sentAct = activities()[0];
  assert.equal(sentAct.status, "sent");
  assert.equal(sentAct.provider_sid, "req1");
  assert.equal(sentAct.queued_until, null);
  // running again sends nothing twice
  await queue.drainQueue({ now: new Date("2026-11-22T04:40:00Z") });
  assert.equal(flowCalls().length, 1);
});

test("queued promotional SMS: DND turned on, template removed, account locked, MSG91 outage, interrupted send", async () => {
  const queueOne = async () => {
    clock.now = new Date("2026-11-21T02:00:00Z"); // 07:30 IST
    const r = await performSmsSend("s1", sender, { to: "+919876543210", message: "Flat 20% off this weekend at Acme. T&C apply.", contactId: "c1" });
    assert.equal(r.queued, true);
    return docs("SmsQueue").find((d) => d.status === "queued");
  };
  const at1005 = new Date("2026-11-21T04:35:00Z");

  seed();
  let q = await queueOne();
  db.store.set("Contact/c1", { ...db.store.get("Contact/c1"), dnd_settings: { sms: true } });
  assert.equal((await queue.drainQueue({ now: at1005 })).cancelled, 1);
  assert.equal(db.store.get(`SmsQueue/${q.id}`).status, "cancelled");
  assert.equal(activities()[0].status, "failed");
  assert.match(activities()[0].error_message, /turned on Do Not Disturb/);

  seed();
  q = await queueOne();
  db.store.delete(`DltTemplate/s1_${PROMO}`);
  store.invalidate();
  assert.equal((await queue.drainQueue({ now: at1005 })).failed, 1);
  assert.match(db.store.get(`SmsQueue/${q.id}`).error, /does not match any approved DLT template/);

  seed();
  q = await queueOne();
  ctl.locked = true;
  assert.equal((await queue.drainQueue({ now: at1005 })).failed, 1);
  assert.match(db.store.get(`SmsQueue/${q.id}`).error, /paused/);

  seed();
  q = await queueOne();
  ctl.msg91Reply = { status: 502, body: { type: "error", message: "bad gateway" } };
  assert.equal((await queue.drainQueue({ now: at1005 })).requeued, 1);
  const retry = db.store.get(`SmsQueue/${q.id}`);
  assert.equal(retry.status, "queued");
  assert.equal(retry.send_after, "2026-11-21T04:45:00.000Z", "tried again 10 minutes later");
  assert.equal(activities()[0].status, "queued");

  seed();
  q = await queueOne();
  db.store.set(`SmsQueue/${q.id}`, { ...db.store.get(`SmsQueue/${q.id}`), status: "sending", lease_until: "2026-11-21T04:00:00.000Z" });
  assert.equal((await queue.drainQueue({ now: at1005 })).failed, 1);
  assert.equal(db.store.get(`SmsQueue/${q.id}`).status, "failed");
  assert.equal(flowCalls().length, 0, "an interrupted send is never sent again");
  assert.equal(activities()[0].status, "failed");
});

// ---- delivery reports -------------------------------------------------------------------------------------------------

function hit(query, body, method = "POST") {
  const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, send(b) { this.body = b; return this; }, json(b) { this.body = b; return this; } };
  return webhook.handleMsg91Webhook({ method, query, body, get: () => "" }, res).then(() => res);
}

test("delivery webhook: token per sub-account, status applied once, never backwards, refunds failures, bulk stats", async () => {
  seed();
  await performSmsSend("s1", sender, { to: "+919876543210", message: "Dear Ann, your order 7 is ready for pickup.", contactId: "c1" });
  const actId = activities()[0].id;
  db.store.set(`Activity/${actId}`, { ...db.store.get(`Activity/${actId}`), bulk_action_id: "b1", bulk_recipient_id: "r1" });
  db.store.set("CampaignRecipient/r1", { sub_account_id: "s1", status: "sent" });
  db.store.set("BulkAction/b1", { sub_account_id: "s1", stats: { delivered: 0 } });

  assert.equal((await hit({ account: "s1", token: "wrong" }, { requestId: "req1", status: "1" })).statusCode, 403);
  assert.equal((await hit({ account: "s1" }, { requestId: "req1", status: "1" })).statusCode, 403);
  assert.equal((await hit({ account: "s2", token: "tok_s1_secret" }, { requestId: "req1", status: "1" })).statusCode, 403, "another sub-account's token");
  // a valid token of another sub-account cannot touch this message
  const foreign = await hit({ account: "s2", token: "tok_s2_secret" }, { requestId: "req1", status: "2" });
  assert.deepStrictEqual(foreign.body, { ok: true, received: 1, updated: 0 });
  assert.equal(db.store.get(`Activity/${actId}`).status, "sent");

  const ok = await hit({ account: "s1", token: "tok_s1_secret" }, { requestId: "req1", telNum: "919876543210", status: "1", eventName: "delivered" });
  assert.deepStrictEqual(ok.body, { ok: true, received: 1, updated: 1 });
  assert.equal(db.store.get(`Activity/${actId}`).status, "delivered");
  assert.equal(db.store.get("SmsMessageLog/msg91_req1").status, "delivered");
  assert.equal(db.store.get("CampaignRecipient/r1").delivery_status, "delivered");
  // repeats and late "sent" / "failed" change nothing
  assert.equal((await hit({ account: "s1", token: "tok_s1_secret" }, { requestId: "req1", status: "1" })).body.updated, 0);
  assert.equal((await hit({ account: "s1", token: "tok_s1_secret" }, { data: JSON.stringify([{ requestId: "req1", report: [{ number: "919876543210", status: "2", desc: "FAILED" }] }]) })).body.updated, 0);
  assert.equal(db.store.get(`Activity/${actId}`).status, "delivered");
  assert.equal(calls.refund.length, 0);

  // a failed message: status, reason, refund (a no-op for the customer's own account, but always asked)
  await performSmsSend("s1", sender, { to: "+919876543210", message: "Dear Ann, your order 8 is ready for pickup.", contactId: "c1" });
  const act2 = activities().find((a) => a.provider_sid === "req2");
  await hit({ account: "s1", token: "tok_s1_secret" }, { requestId: "req2", status: "2", failureReason: "Template Id not found on DLT" });
  await hit({ account: "s1", token: "tok_s1_secret" }, { requestId: "req2", status: "2", failureReason: "Template Id not found on DLT" });
  assert.equal(db.store.get(`Activity/${act2.id}`).status, "failed");
  assert.equal(db.store.get(`Activity/${act2.id}`).error_message, "Template Id not found on DLT");
  assert.deepStrictEqual(calls.refund, [{ acc: "s1", ref: "msg91:req2", status: "failed" }], "refunded once");
});

test("a report that arrives before its Activity is kept and copied over by the drain", async () => {
  seed();
  await deliverSms("s1", { to: "+919876543210", message: "Dear Ann, your order 9 is ready for pickup." }); // no Activity written
  await hit({ account: "s1", token: "tok_s1_secret" }, { requestId: "req1", status: "9" });
  assert.equal(db.store.get("SmsMessageLog/msg91_req1").needs_activity_sync, true);
  db.store.set("Activity/late", { sub_account_id: "s1", provider_sid: "req1", status: "sent", type: "sms" });
  const out = await queue.drainQueue({ now: clock.now });
  assert.equal(out.synced, 1);
  assert.equal(db.store.get("Activity/late").status, "undelivered");
  assert.equal(db.store.get("SmsMessageLog/msg91_req1").needs_activity_sync, false);
});

// ---- bulk and workflow pre-checks --------------------------------------------------------------------------------------

test("bulk SMS start: MSG91 sub-accounts need no Twilio number but a template the text (with merge tags) fits", async () => {
  seed();
  const caller = { uid: "owner", profile: sender.profile };
  const base = { action_name: "DLT run", consent: true, channel: "sms", contactIds: ["c1"] };
  await assert.rejects(bulk.createBulkAction({ accountId: "s1", caller, data: { ...base, message: "Big sale today!" } }),
    (e) => e.code === "failed-precondition" && /^Not started: This text does not match any approved DLT template/.test(e.message));
  const ok = await bulk.createBulkAction({ accountId: "s1", caller, data: { ...base, message: "Dear {{first_name}}, your order {{custom_values.order_no}} is ready for pickup.", from_number: "+15550000000" } });
  assert.ok(ok);
  const [job] = docs("BulkAction");
  assert.equal(job.content.from_number, undefined, "MSG91 sends from the DLT header, not a Twilio number");
  assert.ok(job.content.sender_header, "the template's DLT header is recorded");
  assert.equal(job.schedule.dlt_window, undefined, "service messages may go out at any hour");
  // MSG91 carries text only: attached files are refused up front
  await assert.rejects(bulk.createBulkAction({ accountId: "s1", caller, data: { ...base, message: "Dear {{first_name}}, your order 7 is ready for pickup.", attachments: [{ path: "accounts/s1/conversations/bulk/x.png", url: "https://firebasestorage.googleapis.com/v0/b/b/o/accounts%2Fs1%2Fconversations%2Fbulk%2Fx.png", size: 10 }] } }),
    (e) => e.code === "invalid-argument" && /text only/.test(e.message));
  // promotional DLT text: the job keeps to 10:00-21:00 IST (queued until then, not failed)
  const promo = await bulk.createBulkAction({ accountId: "s1", caller, data: { ...base, message: "Flat 20% off this weekend at Acme. T&C apply." } });
  const promoJob = db.store.get(`BulkAction/${promo.actionId}`);
  assert.deepStrictEqual(promoJob.schedule.dlt_window, { start: "10:00", end: "21:00", tz: "Asia/Kolkata" });
  const ist = (ms) => { const d = new Date(ms + 5.5 * 3600000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
  const firstAt = Date.parse(promoJob.next_run_at);
  assert.ok(ist(firstAt) >= 600 && ist(firstAt) < 1260, `first run inside 10:00-21:00 IST (${promoJob.next_run_at})`);
  const check = await routing.checkSms("s1", "Flat 20% off this weekend at Acme. T&C apply.");
  assert.equal(check.ok, true);
  assert.equal(check.template.template_name, "Weekend offer");
  assert.equal(await routing.checkSms("s2-twilio", "x"), null, "Twilio sub-accounts: nothing to check");
});

// ---- settings callable --------------------------------------------------------------------------------------------------

const as = (uid, data) => api.handle({ auth: { uid, token: { email: `${uid}@x.com` } }, data });

test("smsSettings: staff see the provider and active templates but no secrets, and cannot change anything", async () => {
  seed();
  const st = await as("staff", { accountId: "s1", action: "status", include_templates: true });
  assert.equal(st.provider, "msg91");
  assert.equal(st.msg91.configured, true);
  assert.equal(st.msg91.key_masked, null);
  assert.equal(st.webhook_url, undefined);
  assert.equal(st.can_manage, false);
  assert.deepStrictEqual(st.templates.map((t) => t.template_id).sort(), [ORDER, PROMO, UNLINKED]);
  assert.ok(!JSON.stringify(st).includes("KEYabcdef123456") && !JSON.stringify(st).includes("tok_s1_secret"));
  for (const action of ["save_provider", "save_registry", "save_template", "delete_template", "import_csv", "test_connection", "rotate_webhook", "disconnect_msg91", "list_templates"]) {
    await assert.rejects(as("staff", { accountId: "s1", action, provider: "twilio" }), (e) => e.code === "permission-denied", action);
  }
  await assert.rejects(as("owner2", { accountId: "s1", action: "status" }), (e) => e.code === "permission-denied", "another agency");
  await assert.rejects(as("owner", { accountId: "agency_default", action: "status" }), /belong to a sub-account/);

  const admin = await as("owner", { accountId: "s1", action: "status" });
  assert.equal(admin.can_manage, true);
  assert.match(admin.webhook_url, /\/msg91Webhook\?account=s1&token=tok_s1_secret$/);
  assert.equal(admin.msg91.key_masked, "KEYabc*****3456");
  assert.match(admin.payload_template, /\{\{requestId\}\}/);
});

test("smsSettings: provider switch, key check, test connection, disconnect, webhook rotation", async () => {
  seed({ provider: null });
  db.store.delete("SmsProviderConfig/s1");
  await assert.rejects(as("owner", { accountId: "s1", action: "save_provider", provider: "msg91" }), /Add your MSG91 auth key first/);
  await assert.rejects(as("owner", { accountId: "s1", action: "save_provider", provider: "msg91", auth_key: "short" }), /does not look like an MSG91 auth key/);
  await assert.rejects(as("owner", { accountId: "s1", action: "save_provider", provider: "sinch" }), /Choose Twilio or MSG91/);
  const saved = await as("owner", { accountId: "s1", action: "save_provider", provider: "msg91", auth_key: "NEWkey1234567890" });
  assert.equal(saved.provider, "msg91");
  const cfg = db.store.get("SmsProviderConfig/s1");
  assert.equal(cfg.msg91_auth_key, "NEWkey1234567890");
  assert.equal(cfg.agency_id, "ag1");
  assert.ok(cfg.webhook_token && cfg.webhook_token.length >= 32);
  assert.equal(calls.audit.at(-1).action, "settings.sms_provider");
  assert.ok(!JSON.stringify(calls.audit).includes("NEWkey1234567890"), "the key never reaches the audit log");

  const t = await as("owner", { accountId: "s1", action: "test_connection" });
  assert.equal(t.ok, true);
  assert.equal(t.message, "Connected. MSG91 has 1 template, but 1 of your 2 linked DLT templates points to an MSG91 template ID this account does not have.");
  assert.deepStrictEqual(t.missing, [{ name: "Weekend offer", msg91_template_id: "65a1b2c3d4e5f60718293a4c" }]);
  assert.equal(calls.fetch.at(-1).init.headers.authkey, "NEWkey1234567890");
  assert.equal(db.store.get("SmsProviderConfig/s1").last_test.ok, true);
  ctl.msg91Reply = { status: 401, body: { status: "fail", errors: "Unauthorized" } };
  const bad = await as("owner", { accountId: "s1", action: "test_connection", auth_key: "WRONGkey12345678" });
  assert.equal(bad.ok, false);
  assert.match(bad.message, /rejected this auth key/);
  assert.equal(db.store.get("SmsProviderConfig/s1").last_test.ok, true, "testing a typed key does not overwrite the saved key's result");

  const before = db.store.get("SmsProviderConfig/s1").webhook_token;
  await as("owner", { accountId: "s1", action: "rotate_webhook" });
  assert.notEqual(db.store.get("SmsProviderConfig/s1").webhook_token, before);

  const off = await as("owner", { accountId: "s1", action: "disconnect_msg91" });
  assert.equal(off.provider, "twilio");
  assert.equal(db.store.get("SmsProviderConfig/s1").msg91_auth_key, null);
  store.invalidate();
  assert.equal((await deliverSms("s1", { to: "+919876543210", message: "free text again" })).sid, "SM1", "back on Twilio");
});

test("smsSettings: registry, templates (add, duplicate, edit, delete), CSV import keeps MSG91 links", async () => {
  seed();
  await assert.rejects(as("owner", { accountId: "s1", action: "save_registry", entity_id: "123", headers: [] }), /usually 19 digits/);
  await assert.rejects(as("owner", { accountId: "s1", action: "save_registry", entity_id: "1201160000000000001", headers: ["TOOLONG1"] }), /not a DLT header/);
  const reg = await as("owner", { accountId: "s1", action: "save_registry", entity_id: "1201 1600 0000 0000 001", headers: "nirntr, 123456, ABCDEF" });
  assert.deepStrictEqual(reg.headers, ["NIRNTR", "123456", "ABCDEF"]);
  assert.equal(db.store.get("DltRegistry/s1").entity_id, "1201160000000000001");

  await assert.rejects(as("owner", { accountId: "s1", action: "save_template", template: { template_id: "1", content: "x", category: "promotional" } }), /usually 19 digits/);
  const added = await as("owner", { accountId: "s1", action: "save_template", template: { name: "Thanks", template_id: "1107161234567890200", content: "Thanks {#var#} for visiting.", category: "Service Implicit", headers: ["NIRNTR"] } });
  assert.equal(added.template.id, "s1_1107161234567890200");
  assert.equal(db.store.get("DltTemplate/s1_1107161234567890200").category, "service_implicit");
  await assert.rejects(as("owner", { accountId: "s1", action: "save_template", template: { template_id: ORDER, content: "x {#var#}", category: "promotional" } }), /already saved here/);
  // edit, changing the DLT ID moves the document
  await as("owner", { accountId: "s1", action: "save_template", template: { id: "s1_1107161234567890200", name: "Thanks", template_id: "1107161234567890201", content: "Thanks {#var#} for visiting.", category: "service_implicit", msg91_template_id: "65a1b2c3d4e5f60718293a4d" } });
  assert.equal(db.store.has("DltTemplate/s1_1107161234567890200"), false);
  assert.equal(db.store.get("DltTemplate/s1_1107161234567890201").msg91_template_id, "65a1b2c3d4e5f60718293a4d");
  await assert.rejects(as("owner", { accountId: "s1", action: "save_template", template: { id: "s2_x", template_id: "1107161234567890202", content: "a {#var#}", category: "promotional" } }), /another sub-account/);
  await assert.rejects(as("owner", { accountId: "s1", action: "delete_template", id: "s2_1107161234567890123" }), /not found/i);
  await as("owner", { accountId: "s1", action: "delete_template", id: "s1_1107161234567890201" });
  assert.equal(db.store.has("DltTemplate/s1_1107161234567890201"), false);

  const csv = [
    "Template ID,Template Name,Template Content,Template Type,Header,Status,Entity ID",
    `${ORDER},Order ready v2,"Dear {#var#}, your order {#var#} is ready for pickup.",Service Implicit,NIRNTR,Approved,1201160000000000009`,
    "1107161234567890300,Feedback,\"How was your visit, {#var#}?\",Service Explicit,NIRNTR,Approved,1201160000000000009",
    "1107161234567890301,Rejected,Nope,Promotional,123456,Rejected,1201160000000000009",
  ].join("\n");
  const imp = await as("owner", { accountId: "s1", action: "import_csv", csv });
  assert.deepStrictEqual([imp.added, imp.updated, imp.skipped.length], [1, 1, 1]);
  assert.match(imp.warning, /entity ID 1201160000000000009, but this sub-account's entity ID is 1201160000000000001/);
  const order = db.store.get(`DltTemplate/s1_${ORDER}`);
  assert.equal(order.name, "Order ready v2");
  assert.equal(order.msg91_template_id, "65a1b2c3d4e5f60718293a4b", "the MSG91 link survives a re-import");
  assert.deepStrictEqual(order.msg91_vars, ["name", "order"]);
  assert.equal(db.store.get("DltTemplate/s1_1107161234567890300").source, "csv");
  const again = await as("owner", { accountId: "s1", action: "import_csv", csv });
  assert.deepStrictEqual([again.added, again.updated, again.unchanged], [0, 0, 2]);
  await assert.rejects(as("owner", { accountId: "s1", action: "import_csv", csv: "Name,Text\nx,y" }), /Could not find the template ID/);
  const list = await as("owner", { accountId: "s1", action: "list_templates" });
  assert.ok(list.templates.some((t) => t.template_id === "1107161234567890300" && t.variables === 1));
});
