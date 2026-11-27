/** Bulk SMS / email from the Contacts page: eligibility, delivery modes, pause / cancel, tracking, delivery stats. */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

const sent = { sms: [], email: [] };
const ctl = { rateLimitAfter: Infinity, smsFail: new Set(), onSms: null, smsCount: 0, mailbox: "gmail", mailboxAsked: [] };
stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
// These agencies have no billing set up; the send gates (lock / wallet) are covered in billing.test.js.
{ const hooks = require("../src/billing/hooks.js"); hooks.checkCanSend = async () => {}; hooks.checkNotLocked = async () => {}; }
stub("../src/lib/rateLimit.js", {
  enforceRateLimit: async (bucket) => {
    if (bucket === "bulk_sms" && ctl.smsCount >= ctl.rateLimitAfter) { const e = new Error("Too many requests"); e.code = "resource-exhausted"; throw e; }
  },
});
stub("../src/lib/credentialsStore.js", {
  getEmailSettingsDoc: async () => ({}),
  getTwilioCredDoc: async () => ({ account_sid: "AC1", auth_token: "t", default_number: "+15550000000", assigned_numbers: ["+15550000000"] }),
});
stub("../src/mailbox.js", {
  MAILBOX_SECRETS: [],
  resolveSendingMailbox: async (uid, provider) => { ctl.mailboxAsked.push(provider || null); return { provider: ctl.mailbox }; },
  sendFromMailbox: async (mb, m) => { sent.email.push(m); return { from: "owner@x.com", provider: "gmail", id: `m${sent.email.length}` }; },
});
stub("../src/twilioMessaging.js", {
  deliverSms: async (sub, { to, message, from }) => {
    if (ctl.smsFail.has(String(to).replace(/\D/g, ""))) throw new Error("The number is not a valid mobile number");
    ctl.smsCount++;
    sent.sms.push({ sub, to, message, from });
    if (ctl.onSms) await ctl.onSms(sent.sms.length);
    return { sid: `SM${sent.sms.length}`, status: "queued", formattedTo: to, isWhatsApp: false };
  },
});

const bulk = require("../src/bulkMessaging");
const tracking = require("../src/tracking");
const smsWebhooks = require("../src/smsWebhooks");

const owner = { uid: "owner", profile: { email: "owner@x.com", role: "agency_owner" } };
const run = (data) => bulk.createBulkAction({ accountId: "s1", caller: owner, data: { action_name: "Promo run", consent: true, ...data }, tokenEmail: "owner@x.com" });
const action = (id) => store.get(`BulkAction/${id}`);
const recs = (id) => [...store.entries()].filter(([k, v]) => k.startsWith("CampaignRecipient/") && v.campaign_id === id).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const byStatus = (id, st) => recs(id).filter((r) => r.status === st);

function seed(n = 5) {
  store.clear(); sent.sms.length = 0; sent.email.length = 0; ctl.rateLimitAfter = Infinity; ctl.smsFail = new Set(); ctl.onSms = null; ctl.smsCount = 0;
  store.set("SubAccount/s1", { agency_id: "ag1" });
  store.set("Users/owner", { email: "owner@x.com", display_name: "Olivia Owner", status: "active", agency_id: "ag1", role: "agency_owner" });
  for (let i = 1; i <= n; i++) store.set(`Contact/c${i}`, { sub_account_id: "s1", first_name: `Name${i}`, last_name: "L", email: `c${i}@x.com`, phone: `+1555000${1000 + i}`, tags: [] });
}
const ids = (n) => Array.from({ length: n }, (_, i) => `c${i + 1}`);
const NOW = { mode: "now" };

test("eligibility: no phone, DND, duplicate numbers, foreign and missing contacts are skipped with reasons", async () => {
  seed(3);
  store.set("Contact/nophone", { sub_account_id: "s1", first_name: "N", tags: [] });
  store.set("Contact/dnd", { sub_account_id: "s1", first_name: "D", phone: "+15557771111", dnd_settings: { sms: true } });
  store.set("Contact/dndall", { sub_account_id: "s1", first_name: "D2", phone: "+15557772222", dnd_settings: { all: true } });
  store.set("Contact/dup", { sub_account_id: "s1", first_name: "Dup", phone: "+1 (555) 000-1001" }); // same number as c1
  store.set("Contact/foreign", { sub_account_id: "s2", first_name: "F", phone: "+15559998888" });
  const res = await run({ channel: "sms", message: "Hi {{first_name}}", contactIds: ["c1", "c2", "c3", "nophone", "dnd", "dndall", "dup", "foreign", "ghost"], delivery: NOW });
  assert.strictEqual(res.eligible, 3);
  assert.strictEqual(res.skipped, 6);
  assert.strictEqual(res.skippedBy.dnd_sms, 2);
  assert.strictEqual(res.skippedBy.duplicate_address, 1);
  assert.strictEqual(res.skippedBy.contact_not_found, 2); // foreign tenant + missing look the same: never revealed
  assert.strictEqual(res.skippedBy.no_phone, 1);
  const a = action(res.actionId);
  assert.strictEqual(a.status, "in_progress");
  assert.strictEqual(a.stats.total, 9);
  assert.deepStrictEqual(a.created_by, { uid: "owner", name: "owner", email: "owner@x.com" });
  assert.strictEqual(a.created_by_uid, "owner");
  assert.strictEqual(byStatus(res.actionId, "pending").length, 3);
  assert.strictEqual(byStatus(res.actionId, "skipped").length, 6);
});

test("validation: message, delivery settings, limits, nothing sendable", async () => {
  seed(3);
  await assert.rejects(run({ channel: "sms", message: "  ", contactIds: ["c1"], delivery: NOW }), /message/);
  await assert.rejects(run({ channel: "sms", message: "x".repeat(1601), contactIds: ["c1"], delivery: NOW }), /too long/);
  await assert.rejects(run({ channel: "fax", message: "x", contactIds: ["c1"] }), /channel/);
  await assert.rejects(run({ channel: "sms", message: "x", contactIds: [] }), /at least one contact/);
  await assert.rejects(run({ channel: "sms", message: "x", contactIds: ids(3), delivery: { mode: "scheduled", scheduled_at: new Date(Date.now() - 1000).toISOString() } }), /future/);
  await assert.rejects(run({ channel: "sms", message: "x", contactIds: ids(3), delivery: { mode: "drip", batch_quantity: 0, repeat_after: 5, repeat_unit: "minutes" } }), /Batch quantity/);
  await assert.rejects(run({ channel: "sms", message: "x", contactIds: ids(3), delivery: { mode: "drip", batch_quantity: 10, repeat_after: 5, repeat_unit: "weeks" } }), /minutes, hours or days/);
  await assert.rejects(run({ channel: "sms", message: "x", contactIds: Array.from({ length: bulk.MAX_RECIPIENTS + 1 }, (_, i) => `x${i}`), delivery: NOW }), /at most/);
  store.set("Contact/c1", { sub_account_id: "s1", dnd_settings: { all: true } });
  await assert.rejects(run({ channel: "sms", message: "x", contactIds: ["c1"], delivery: NOW }), /None of the selected contacts can receive this SMS/);
  assert.strictEqual([...store.keys()].filter((k) => k.startsWith("BulkAction/")).length, 0); // nothing half-created
});

test("a bulk send needs the channel's send permission (admins first, then the legacy switch and the checkbox)", async () => {
  seed(2);
  const as = (uid, profile) => (data) => bulk.createBulkAction({ accountId: "s1", caller: { uid, profile: { status: "active", agency_id: "ag1", assigned_subaccounts: ["s1"], ...profile } }, data: { action_name: "Perm run", consent: true, ...data } });
  const sms = { channel: "sms", message: "Hi", contactIds: ids(2), delivery: NOW };
  const email = { channel: "email", subject: "S", body: "B", contactIds: ids(2), delivery: NOW };
  const noSms = as("st1", { role: "staff", subaccount_access: { s1: { role: "staff", permissions: { conversations: { enabled: true, send_sms: false } } } } });
  await assert.rejects(noSms(sms), (e) => e.code === "permission-denied" && /send messages/.test(e.message));
  await assert.rejects(noSms({ ...sms, channel: "whatsapp" }), (e) => e.code === "permission-denied");
  const noEmail = as("st2", { role: "staff", subaccount_access: { s1: { role: "staff", permissions: { conversations: { enabled: true, send_email: false } } } } });
  await assert.rejects(noEmail(email), (e) => e.code === "permission-denied" && /send emails/.test(e.message));
  await assert.rejects(as("v1", { role: "staff", subaccount_access: { s1: { role: "viewer" } } })(sms), (e) => e.code === "permission-denied");
  await assert.rejects(as("st3", { role: "staff", permissions: { conversations: { send: false } } })(sms), /Outbound messaging is disabled/);
  assert.strictEqual([...store.keys()].filter((k) => k.startsWith("BulkAction/")).length, 0);
  // The agency's owner is not held back by a stale account-wide switch.
  const res = await as("owner", { role: "agency_owner", permissions: { conversations: { send: false } } })(sms);
  assert.strictEqual(res.eligible, 2);
  assert.strictEqual((await noEmail(sms)).eligible, 2, "sending SMS needs only Send SMS");
});

test("send now: personalised texts go out, activity + stats + status are recorded", async () => {
  seed(3);
  const { actionId } = await run({ channel: "sms", action_name: "October promo", message: "Hi {{first_name}}!", from_number: "+15550000000", contactIds: ids(3), delivery: NOW });
  assert.strictEqual(action(actionId).action_name, "October promo");
  const out = await bulk.processBulkAction(actionId);
  assert.strictEqual(out.completed, true);
  assert.deepStrictEqual(sent.sms.map((m) => m.message).sort(), ["Hi Name1!", "Hi Name2!", "Hi Name3!"]);
  assert.strictEqual(sent.sms[0].from, "+15550000000");
  const a = action(actionId);
  assert.strictEqual(a.status, "completed");
  assert.strictEqual(a.stats.sent, 3);
  assert.ok(a.completed_at);
  assert.strictEqual(a.lease_until, null);
  const acts = [...store.values()].filter((v) => v.type === "sms" && v.bulk_action_id === actionId);
  assert.strictEqual(acts.length, 3);
  assert.strictEqual(acts[0].owner_name, "Olivia Owner");
  assert.ok(acts.every((x) => x.bulk_recipient_id && x.status === "sent"));
  assert.strictEqual(byStatus(actionId, "sent").length, 3);
  // finished jobs are never processed again
  assert.strictEqual((await bulk.processBulkAction(actionId)).processed, false);
  assert.strictEqual(sent.sms.length, 3);
});

test("DND switched on after the job was created is honoured at send time", async () => {
  seed(3);
  const { actionId } = await run({ channel: "sms", message: "Hi", contactIds: ids(3), delivery: NOW });
  store.set("Contact/c2", { ...store.get("Contact/c2"), dnd_settings: { sms: true } });
  await bulk.processBulkAction(actionId);
  assert.strictEqual(sent.sms.length, 2);
  const a = action(actionId);
  assert.strictEqual(a.stats.sent, 2);
  assert.strictEqual(a.stats.skipped, 1);
  assert.strictEqual(byStatus(actionId, "skipped")[0].error, "dnd_sms");
});

test("a failing number is recorded as failed and the rest still go out; all-failed job is 'failed'", async () => {
  seed(3);
  ctl.smsFail = new Set(["15550001002"]);
  let { actionId } = await run({ channel: "sms", message: "Hi", contactIds: ids(3), delivery: NOW });
  await bulk.processBulkAction(actionId);
  assert.strictEqual(action(actionId).stats.sent, 2);
  assert.strictEqual(action(actionId).stats.failed, 1);
  assert.strictEqual(action(actionId).status, "completed_with_errors"); // finished, but not everyone got it
  assert.match(action(actionId).errors[0].reason, /not a valid mobile/);
  assert.match(byStatus(actionId, "failed")[0].error, /not a valid mobile/);

  seed(2);
  ctl.smsFail = new Set(["15550001001", "15550001002"]);
  ({ actionId } = await run({ channel: "sms", message: "Hi", contactIds: ids(2), delivery: NOW }));
  await bulk.processBulkAction(actionId);
  assert.strictEqual(action(actionId).status, "failed");
});

test("rate limit: the job pauses itself for a minute and resumes without double-sending", async () => {
  seed(7);
  ctl.rateLimitAfter = 3;
  const { actionId } = await run({ channel: "sms", message: "Hi {{first_name}}", contactIds: ids(7), delivery: NOW });
  const first = await bulk.processBulkAction(actionId);
  assert.strictEqual(first.completed, false);
  assert.ok(sent.sms.length >= 3 && sent.sms.length < 7);
  const a = action(actionId);
  assert.strictEqual(a.status, "in_progress");
  assert.ok(Date.parse(a.next_run_at) > Date.now() + 30000);
  assert.strictEqual(a.lease_until, null);
  assert.ok(byStatus(actionId, "pending").length > 0);
  assert.strictEqual(byStatus(actionId, "sending").length, 0); // a deferred row goes back to pending, never stuck
  assert.strictEqual((await bulk.processBulkAction(actionId)).processed, false); // too early

  ctl.rateLimitAfter = Infinity;
  store.set(`BulkAction/${actionId}`, { ...action(actionId), next_run_at: new Date(Date.now() - 1000).toISOString() });
  await bulk.processBulkAction(actionId);
  assert.strictEqual(action(actionId).status, "completed");
  assert.strictEqual(sent.sms.length, 7);
  assert.strictEqual(new Set(sent.sms.map((m) => m.message)).size, 7); // every contact exactly once
});

test("drip: one batch per interval, then completes", async () => {
  seed(5);
  const { actionId, status } = await run({ channel: "sms", message: "Hi", contactIds: ids(5), delivery: { mode: "drip", batch_quantity: 2, repeat_after: 3, repeat_unit: "hours" } });
  assert.strictEqual(status, "in_progress");
  const due = () => store.set(`BulkAction/${actionId}`, { ...action(actionId), next_run_at: new Date(Date.now() - 1000).toISOString() });
  due();
  await bulk.processBulkAction(actionId);
  assert.strictEqual(sent.sms.length, 2);
  let a = action(actionId);
  assert.strictEqual(a.status, "in_progress");
  const wait = Date.parse(a.next_run_at) - Date.now();
  assert.ok(wait > 2.9 * 3600000 && wait < 3.1 * 3600000, `next run in ${wait}ms`);
  assert.strictEqual(a.batch_progress.current, 1); // batch 1 done, closed
  assert.strictEqual(a.batch_progress.open, false);
  assert.strictEqual(store.get(`BulkActionBatch/${actionId}_b1`).sent, 2);
  assert.strictEqual(store.get(`BulkActionBatch/${actionId}_b1`).size, 2);
  assert.strictEqual((await bulk.processBulkAction(actionId)).processed, false); // not due
  due(); await bulk.processBulkAction(actionId);
  assert.strictEqual(sent.sms.length, 4);
  due(); const last = await bulk.processBulkAction(actionId);
  assert.strictEqual(sent.sms.length, 5);
  assert.strictEqual(last.completed, true);
  assert.strictEqual(action(actionId).status, "completed");
});

test("drip 'send on' days and hours: nothing is sent outside them; the next run lands inside", async () => {
  seed(3);
  const today = new Date().getUTCDay();
  const allowed = [(today + 2) % 7, (today + 3) % 7];
  const { actionId } = await run({ channel: "sms", message: "Hi", contactIds: ids(3), delivery: { mode: "drip", batch_quantity: 3, repeat_after: 1, repeat_unit: "hours", send_on_days: allowed, window_start: "09:00", window_end: "17:00", timezone: "UTC" } });
  const next = Date.parse(action(actionId).next_run_at);
  assert.ok(allowed.includes(new Date(next).getUTCDay()));
  assert.ok(new Date(next).getUTCHours() >= 9 && new Date(next).getUTCHours() < 17);
  store.set(`BulkAction/${actionId}`, { ...action(actionId), next_run_at: new Date(Date.now() - 1000).toISOString() });
  const out = await bulk.processBulkAction(actionId);
  assert.ok(out.deferredUntil);
  assert.strictEqual(sent.sms.length, 0);
  assert.ok(allowed.includes(new Date(out.deferredUntil).getUTCDay()));
});

test("scheduled: waits for its time, then sends everything", async () => {
  seed(3);
  const at = new Date(Date.now() + 3600000).toISOString();
  const { actionId, status } = await run({ channel: "sms", message: "Hi", contactIds: ids(3), delivery: { mode: "scheduled", scheduled_at: at } });
  assert.strictEqual(status, "scheduled");
  assert.strictEqual(action(actionId).scheduled_at, at);
  assert.strictEqual((await bulk.processBulkAction(actionId)).processed, false);
  assert.strictEqual(await bulk.handlers.scheduler(), 0); // scheduler leaves future jobs alone
  store.set(`BulkAction/${actionId}`, { ...action(actionId), scheduled_at: new Date(Date.now() - 1000).toISOString(), next_run_at: new Date(Date.now() - 1000).toISOString() });
  assert.strictEqual(await bulk.handlers.scheduler(), 1); // no browser needed
  assert.strictEqual(sent.sms.length, 3);
  assert.strictEqual(action(actionId).status, "completed");
});

test("pause stops mid-run, resume continues, cancel marks the rest cancelled", async () => {
  seed(12);
  let { actionId } = await run({ channel: "sms", message: "Hi", contactIds: ids(12), delivery: NOW });
  ctl.onSms = async (n) => { if (n === 3) await bulk.applyControl(actionId, "s1", "pause"); };
  const out = await bulk.processBulkAction(actionId);
  assert.strictEqual(out.stopped, "paused");
  assert.ok(sent.sms.length < 12 && sent.sms.length >= 3);
  assert.strictEqual(action(actionId).status, "paused");
  assert.strictEqual(action(actionId).lease_until, null);
  const sentSoFar = sent.sms.length;
  assert.strictEqual((await bulk.processBulkAction(actionId)).processed, false);
  assert.strictEqual(sent.sms.length, sentSoFar);

  ctl.onSms = null;
  await bulk.applyControl(actionId, "s1", "resume");
  assert.strictEqual(action(actionId).status, "in_progress");
  await bulk.processBulkAction(actionId);
  assert.strictEqual(sent.sms.length, 12);

  // cancel
  seed(4);
  ({ actionId } = await run({ channel: "sms", message: "Hi", contactIds: ids(4), delivery: NOW }));
  await bulk.applyControl(actionId, "s1", "cancel");
  assert.strictEqual(action(actionId).status, "cancelled");
  assert.strictEqual(byStatus(actionId, "cancelled").length, 4);
  assert.strictEqual((await bulk.processBulkAction(actionId)).processed, false);
  assert.strictEqual(sent.sms.length, 0);
  await assert.rejects(bulk.applyControl(actionId, "s1", "resume"), /Only paused/);
  await assert.rejects(bulk.applyControl(actionId, "s1", "pause"), /cannot be paused/);
  await assert.rejects(bulk.applyControl(actionId, "s2", "cancel"), /not found/); // another sub-account
  await assert.rejects(bulk.applyControl(actionId, "s1", "explode"), /pause, resume, update_schedule, run_now or cancel/);
});

test("two workers cannot process the same job; a worker that died mid-send never causes a resend", async () => {
  seed(3);
  const { actionId } = await run({ channel: "sms", message: "Hi", contactIds: ids(3), delivery: NOW });
  store.set(`BulkAction/${actionId}`, { ...action(actionId), lease_until: new Date(Date.now() + 60000).toISOString() });
  assert.strictEqual((await bulk.processBulkAction(actionId)).processed, false);
  assert.strictEqual(sent.sms.length, 0);
  // expired lease + a row stuck in "sending"
  const [stuck] = byStatus(actionId, "pending");
  store.set(`CampaignRecipient/${stuck.id}`, { ...stuck, status: "sending" });
  store.set(`BulkAction/${actionId}`, { ...action(actionId), lease_until: new Date(Date.now() - 1000).toISOString() });
  await bulk.processBulkAction(actionId);
  assert.strictEqual(sent.sms.length, 2);
  assert.strictEqual(store.get(`CampaignRecipient/${stuck.id}`).status, "failed");
  assert.match(store.get(`CampaignRecipient/${stuck.id}`).error, /Interrupted/);
});

test("bulk email: tracked, personalised, preview text, unsubscribed contacts skipped, opens / clicks / unsubscribes counted on the job", async () => {
  seed(3);
  store.set("Contact/c3", { ...store.get("Contact/c3"), dnd_settings: { email: true } });
  store.set("Contact/noemail", { sub_account_id: "s1", first_name: "X" });
  const res = await run({
    channel: "email", action_name: "Newsletter", subject: "Hello {{first_name}}", preview_text: "Quick news for {{first_name}}", from_name: "Acme",
    body: "Hi {{first_name}}\nVisit https://shop.com today", contactIds: ["c1", "c2", "c3", "noemail"], delivery: NOW,
  });
  assert.strictEqual(res.eligible, 2);
  assert.strictEqual(res.skippedBy.unsubscribed_or_dnd_email, 1);
  assert.strictEqual(res.skippedBy.no_valid_email, 1);
  await bulk.processBulkAction(res.actionId);
  assert.strictEqual(sent.email.length, 2);
  const m = sent.email.find((e) => e.to === "c1@x.com");
  assert.strictEqual(m.subject, "Hello Name1");
  assert.match(m.html, /Quick news for Name1/);
  assert.match(m.html, /trackClick\/[^/]+\/0/);
  assert.match(m.html, /trackOpen\//);
  assert.match(m.html, /unsubscribe\//);
  assert.match(m.html, /Hi Name1\nVisit/); // line breaks survive
  assert.strictEqual(action(res.actionId).stats.sent, 2);
  assert.strictEqual(action(res.actionId).status, "completed");

  // the public endpoints credit the BulkAction, not a Campaign
  const rec = byStatus(res.actionId, "sent").find((r) => r.email === "c1@x.com");
  const call = (fn, o) => new Promise((resolve) => {
    const r = { headers: {}, statusCode: 200 };
    r.status = (c) => { r.statusCode = c; return r; }; r.set = () => r; r.redirect = (c, u) => { r.location = u; resolve(r); }; r.send = (b) => { r.body = b; resolve(r); }; r.end = r.send;
    fn({ method: o.method || "GET", path: o.path, query: {}, get: () => "Mozilla/5.0", body: {} }, r);
  });
  await call(tracking.handlers.trackOpen, { path: `/${rec.id}.gif` });
  await call(tracking.handlers.trackClick, { path: `/${rec.id}/0` });
  await call(tracking.handlers.unsubscribe, { method: "POST", path: `/${rec.unsub_token}` });
  const st = action(res.actionId).stats;
  assert.strictEqual(st.opened, 1);
  assert.strictEqual(st.clicked, 1);
  assert.strictEqual(st.unsubscribed, 1);
  assert.strictEqual(store.get("Contact/c1").dnd_settings.email, true);
  assert.ok(!store.get("Campaign/" + res.actionId));
});

test("bulk email with Media Storage files: checked when the job is made, read once, attached to every email", async () => {
  seed(3);
  const files = require("../src/lib/emailAttachments");
  const stored = new Map([["accounts/s1/media/root/1_price.pdf", Buffer.from("%PDF-price")], ["accounts/s1/conversations/bulk/2_menu.pdf", Buffer.from("%PDF-menu")]]);
  const downloads = [];
  files.deps.download = async (path) => {
    downloads.push(path);
    if (!stored.has(path)) { const e = new Error("No such object: " + path); e.code = 404; throw e; }
    return stored.get(path);
  };
  const media = (id, extra) => store.set(`MediaFile/${id}`, { sub_account_id: "s1", name: "price list.pdf", storage_path: "accounts/s1/media/root/1_price.pdf", url: "https://firebasestorage.googleapis.com/v0/b/b/o/x?alt=media&token=t", content_type: "application/pdf", size: 10, ...extra });
  media("m1");
  const uploaded = { path: "accounts/s1/conversations/bulk/2_menu.pdf", url: "https://firebasestorage.googleapis.com/v0/b/b/o/accounts%2Fs1%2Fconversations%2Fbulk%2F2_menu.pdf?alt=media&token=t", name: "menu.pdf", content_type: "application/pdf", size: 9 };
  const email = (extra) => run({ channel: "email", subject: "Prices for {{first_name}}", body: "<p>Hi {{first_name}}</p>", contactIds: ids(3), delivery: NOW, ...extra });

  const res = await email({ attachments: [{ media_id: "m1" }, uploaded] });
  assert.deepStrictEqual(action(res.actionId).content.attachments.map((a) => [a.name, a.path, a.media_id || null]), [["price list.pdf", "accounts/s1/media/root/1_price.pdf", "m1"], ["menu.pdf", "accounts/s1/conversations/bulk/2_menu.pdf", null]]);
  await bulk.processBulkAction(res.actionId);
  assert.strictEqual(sent.email.length, 3);
  for (const m of sent.email) {
    assert.deepStrictEqual(m.attachments.map((a) => [a.filename, a.content_type, a.data.toString()]), [["price list.pdf", "application/pdf", "%PDF-price"], ["menu.pdf", "application/pdf", "%PDF-menu"]]);
  }
  assert.strictEqual(downloads.length, 2, "each file is read once for the whole job, not once per email");
  assert.strictEqual(action(res.actionId).status, "completed");

  // refused when the job is made, with nothing created
  const before = [...store.keys()].filter((k) => k.startsWith("BulkAction/")).length;
  media("exe", { name: "setup.exe" });
  await assert.rejects(email({ attachments: [{ media_id: "exe" }] }), (e) => e.code === "invalid-argument" && /refuse \.exe files/.test(e.message));
  media("foreign", { sub_account_id: "s2", storage_path: "accounts/s2/media/root/x.pdf" });
  await assert.rejects(email({ attachments: [{ media_id: "foreign" }] }), /not in this sub-account's Media Storage/);
  media("link", { storage_path: "" });
  await assert.rejects(email({ attachments: [{ media_id: "link" }] }), /no stored copy/);
  media("big1", { size: 6 * 1024 * 1024 }); media("big2", { size: 5 * 1024 * 1024 });
  await assert.rejects(email({ attachments: [{ media_id: "big1" }, { media_id: "big2" }] }), /10 MB in total/);
  await assert.rejects(email({ attachments: Array.from({ length: 6 }, () => ({ media_id: "m1" })) }), /at most 5/);
  await assert.rejects(email({ attachments: [{ path: "accounts/s2/conversations/x.pdf", url: uploaded.url, name: "x.pdf", size: 1 }] }), /not in this sub-account/);
  media("mid1", { size: 2 * 1024 * 1024 }); media("mid2", { size: 2 * 1024 * 1024 });
  ctl.mailbox = "microsoft";
  try {
    await assert.rejects(email({ attachments: [{ media_id: "mid1" }, { media_id: "mid2" }] }), /Outlook mailboxes take up to 3 MB/);
  } finally { ctl.mailbox = "gmail"; }
  assert.ok((await email({ attachments: [{ media_id: "mid1" }, { media_id: "mid2" }] })).actionId, "4 MB through Gmail is fine");
  assert.strictEqual([...store.keys()].filter((k) => k.startsWith("BulkAction/")).length, before + 1);

  // a file deleted from Media Storage after the job was made: the job pauses with the reason, nobody gets a half email
  sent.email.length = 0;
  const later = await email({ attachments: [{ media_id: "m1" }] });
  stored.delete("accounts/s1/media/root/1_price.pdf");
  await bulk.processBulkAction(later.actionId);
  const a = action(later.actionId);
  assert.strictEqual(sent.email.length, 0);
  assert.strictEqual(a.status, "paused");
  assert.strictEqual(a.paused_reason, "attachment");
  assert.match(a.last_error, /"price list\.pdf" was deleted from Media Storage/);
  assert.strictEqual(byStatus(later.actionId, "pending").length, 3, "the rest waits");
});

test("bulk email written as plain text stays plain text; the test email looks like the real one", async () => {
  seed(1);
  store.set("CustomValue/v1", { sub_account_id: "s1", name: "Offer Code", value: "DIWALI20" });
  const res = await run({ channel: "email", subject: "Hi", format: "plain", body: "Use <b>bold</b> code {{custom_values.offer_code}}\nsee https://shop.com", contactIds: ids(1), delivery: NOW });
  await bulk.processBulkAction(res.actionId);
  const m = sent.email[0];
  assert.match(m.html, /Use &lt;b&gt;bold&lt;\/b&gt; code DIWALI20\nsee <a href="[^"]+">/, "typed tags show as typed, line breaks and links kept");

  const files = require("../src/lib/emailAttachments");
  files.deps.download = async () => Buffer.from("%PDF");
  store.set("MediaFile/m1", { sub_account_id: "s1", name: "menu.pdf", storage_path: "accounts/s1/media/root/menu.pdf", url: "https://firebasestorage.googleapis.com/x", content_type: "application/pdf", size: 4 });
  sent.email.length = 0; ctl.mailboxAsked.length = 0;
  const out = await bulk.sendBulkTestEmail.run({
    auth: { uid: "owner", token: { email: "owner@x.com" } },
    data: { accountId: "s1", subject: "Hello {{first_name}}", body: "Code {{custom_values.offer_code}} for {{user.name}}", format: "plain", preview_text: "Psst {{first_name}}", mailbox_provider: "microsoft", attachments: [{ media_id: "m1" }] },
  });
  assert.deepStrictEqual(out, { success: true, to: "owner@x.com" });
  const t = sent.email[0];
  assert.strictEqual(t.subject, "[Test] Hello Alex");
  assert.match(t.html, /Psst Alex/);
  assert.match(t.html, /Code DIWALI20 for Olivia Owner/, "custom values and {{user.*}} filled in like the real send");
  assert.deepStrictEqual(t.attachments.map((x) => x.filename), ["menu.pdf"]);
  assert.ok(ctl.mailboxAsked.includes("microsoft"), "the mailbox picked in the dialog sends the test");
});

test("SMS delivery results from Twilio are counted once on the job", async () => {
  seed(2);
  const { actionId } = await run({ channel: "sms", message: "Hi", contactIds: ids(2), delivery: NOW });
  await bulk.processBulkAction(actionId);
  const [r1, r2] = byStatus(actionId, "sent");
  const act = (r) => ({ bulk_recipient_id: r.id, bulk_action_id: actionId });
  await smsWebhooks.recordBulkDelivery(act(r1), "queued"); // not final
  await smsWebhooks.recordBulkDelivery(act(r1), "delivered", undefined);
  await smsWebhooks.recordBulkDelivery(act(r1), "delivered", undefined); // duplicate webhook
  await smsWebhooks.recordBulkDelivery(act(r2), "undelivered", "30003");
  const st = action(actionId).stats;
  assert.strictEqual(st.delivered, 1);
  assert.strictEqual(st.undelivered, 1);
  assert.strictEqual(store.get(`CampaignRecipient/${r1.id}`).delivered, true);
  assert.strictEqual(store.get(`CampaignRecipient/${r2.id}`).delivery_error_code, "30003");
});

test("SMS campaigns above the per-minute limit are refused with a pointer to Bulk SMS", async () => {
  seed(2);
  const marketing = require("../src/marketing");
  store.set("Campaign/big", { id: "big", sub_account_id: "s1", type: "sms", content: "hi", status: "draft", target: { mode: "all" } });
  for (let i = 3; i <= 405; i++) store.set(`Contact/c${i}`, { sub_account_id: "s1", first_name: "N", phone: `+1555${String(2000000 + i)}` });
  const claimed = await marketing.claimCampaign("big", "s1");
  await assert.rejects(marketing.runCampaign({ campaign: claimed, accountId: "s1", sender: { uid: "owner", email: "o@x.com", name: "O" } }), /limited to 400 contacts.*Bulk SMS/);
});

test("jobs made by the old browser runner are converted and then sent by the server", async () => {
  seed(4);
  store.set("BulkAction/legacy", {
    sub_account_id: "s1", type: "send_sms", mode: "scheduled", status: "scheduled", action_name: "Old schedule", message_body: "Hello {{first_name}}",
    scheduled_at: new Date(Date.now() - 1000).toISOString(), stats: { sent: 1, failed: 0 }, created_at: new Date().toISOString(),
    target_contacts: ids(4).map((id) => ({ id, first_name: "x", phone: store.get(`Contact/${id}`).phone })),
  });
  assert.strictEqual(await bulk.handlers.scheduler(), 1);
  assert.strictEqual(sent.sms.length, 3); // the first one was already sent by the old runner
  const a = action("legacy");
  assert.strictEqual(a.status, "completed");
  assert.strictEqual(a.channel, "sms");
  assert.strictEqual(a.stats.sent, 4);
  assert.strictEqual(a.target_contacts, undefined);
  assert.ok(sent.sms.every((m) => /^Hello Name\d$/.test(m.message)));
});

test("run now brings the next scheduled / drip run forward; unknown action kinds are left alone", async () => {
  seed(3);
  const { actionId } = await run({ channel: "sms", message: "Hi", contactIds: ids(3), delivery: { mode: "scheduled", scheduled_at: new Date(Date.now() + 86400000).toISOString() } });
  await bulk.applyControl(actionId, "s1", "run_now");
  assert.ok(Date.parse(action(actionId).scheduled_at) < Date.now());
  assert.strictEqual(await bulk.handlers.scheduler(), 1);
  assert.strictEqual(sent.sms.length, 3);
  await assert.rejects(bulk.applyControl(actionId, "s1", "run_now"), /Only scheduled or drip/);

  seed(1);
  store.set("BulkAction/tagjob", { sub_account_id: "s1", type: "add_tag", status: "in_progress", mode: "scheduled", created_at: new Date().toISOString() });
  assert.strictEqual((await bulk.processBulkAction("tagjob")).processed, false);
  assert.strictEqual(action("tagjob").status, "in_progress");
});

test("the same number written with and without a country code is one contact", async () => {
  seed(1);
  store.set("Contact/x1", { sub_account_id: "s1", first_name: "X1", phone: "+1 (555) 777-1234" });
  store.set("Contact/x2", { sub_account_id: "s1", first_name: "X2", phone: "555-777-1234" });
  const res = await run({ channel: "sms", message: "Hi", contactIds: ["x1", "x2"], delivery: NOW });
  assert.strictEqual(res.eligible, 1);
  assert.strictEqual(res.skippedBy.duplicate_address, 1);
});

test("controlBulkAction: an opportunity job is cancelled with Opportunities edit, a contacts job still needs Contacts edit", async () => {
  store.clear();
  store.set("SubAccount/s9", { agency_id: "ag9", name: "Nine" });
  store.set("Users/oppOnly", { email: "o@x.com", status: "active", agency_id: "ag9", role: "staff", assigned_subaccounts: ["s9"], permissions: { contacts: { enabled: false } } });
  const job = (id, module) => store.set(`BulkAction/${id}`, {
    sub_account_id: "s9", runner: "server", status: "queued", module, type: module === "opportunities" ? "opportunities_update" : "contacts_add_tags",
    stats: { processed: 0, succeeded: 0, failed: 0, skipped: 0 }, total: 1, params: { op: module === "opportunities" ? "deals_update" : "add_tags" }, audit_ids: [], created_at: new Date().toISOString(),
  });
  job("oppJob", "opportunities");
  job("contactJob", "contacts");
  const call = (actionId) => bulk.handlers.control({ auth: { uid: "oppOnly", token: { email: "o@x.com" } }, data: { accountId: "s9", actionId, op: "cancel" } });
  const res = await call("oppJob");
  assert.strictEqual(res.success, true);
  assert.strictEqual(store.get("BulkAction/oppJob").status, "cancelled");
  await assert.rejects(call("contactJob"), /permission/);
  assert.strictEqual(store.get("BulkAction/contactJob").status, "queued");
});
