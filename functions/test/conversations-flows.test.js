/**
 * Conversations end to end against an in-memory Firestore: one Activity per outbound email (server-owned), DND
 * refusal, STOP / START, scheduled send, inbound email dedupe and the mailbox poll.
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

// ---- in-memory Firestore with merge / create / orderBy -------------------------------------------
const store = new Map();
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const deepMerge = (a, b) => {
  const out = { ...(a || {}) };
  for (const [k, v] of Object.entries(b || {})) out[k] = v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k]) ? deepMerge(out[k], v) : v;
  return out;
};
let auto = 0;
function ref(coll, id) {
  const key = `${coll}/${id}`;
  return {
    id,
    async get() { return { id, exists: store.has(key), data: () => clone(store.get(key)), ref: ref(coll, id) }; },
    async set(data, opts = {}) { store.set(key, opts.merge ? deepMerge(store.get(key), clone(data)) : clone(data)); },
    async create(data) { if (store.has(key)) { const e = new Error("already exists"); e.code = 6; throw e; } store.set(key, clone(data)); },
    async update(data) { if (!store.has(key)) throw new Error("not found"); store.set(key, { ...store.get(key), ...clone(data) }); },
    async delete() { store.delete(key); },
  };
}
function q(coll, filters = [], order = null, lim = Infinity) {
  return {
    where: (f, op, v) => q(coll, [...filters, [f, op, v]], order, lim),
    orderBy: (f) => q(coll, filters, f, lim),
    limit: (n) => q(coll, filters, order, n),
    async get() {
      let docs = [];
      for (const [key, data] of store) {
        if (!key.startsWith(`${coll}/`)) continue;
        const ok = filters.every(([f, op, v]) => (op === "==" ? data[f] === v : op === "<=" ? data[f] <= v : op === "in" ? v.includes(data[f]) : false));
        if (ok) { const id = key.slice(coll.length + 1); docs.push({ id, data: () => clone(data), ref: ref(coll, id) }); }
      }
      if (order) docs.sort((a, b) => String(a.data()[order]).localeCompare(String(b.data()[order])));
      docs = docs.slice(0, lim);
      return { docs, empty: !docs.length, size: docs.length };
    },
  };
}
const db = {
  collection: (coll) => ({
    doc: (id) => ref(coll, id === undefined ? `auto${++auto}` : id),
    where: (...a) => q(coll).where(...a),
    async add(data) { const id = `auto${++auto}`; store.set(`${coll}/${id}`, clone(data)); return { id }; },
  }),
  async runTransaction(fn) { return fn({ get: (r) => r.get(), set: (r, d) => r.set(d), update: (r, d) => r.update(d) }); },
};

// ---- module stubs --------------------------------------------------------------------------------
function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, "..", rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
const sent = { sms: [], email: [] };
require.cache[require.resolve("firebase-admin/firestore")] = { id: "x", filename: "x", loaded: true, exports: { FieldValue: { increment: (n) => n } } };
require.cache[require.resolve("twilio")] = {
  id: "twilio", filename: "twilio", loaded: true,
  exports: () => ({ messages: { create: async (m) => { sent.sms.push(m); return { sid: `SM${sent.sms.length}`, status: "queued" }; } } }),
};
stub("src/lib/admin.js", { db, admin: {} });
stub("src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("src/billing/hooks.js", { checkCanSend: async () => {}, recordSms: async () => {}, recordEmail: async () => {}, recordInboundSms: async () => {} });
stub("src/lib/credentialsStore.js", {
  getTwilioCredDoc: async () => ({ account_sid: "AC1", auth_token: "t", default_number: "+15550000000", assigned_numbers: ["+15550000000"], whatsapp_number: "+15559999999" }),
  getEmailSettingsDoc: async () => ({}),
  upsertEmailSettingsDoc: async () => ({}),
  agencyIdForKey: async () => null,
  getTwilioCredDocForInbound: async () => null,
});
stub("src/mailbox.js", {
  MAILBOX_SECRETS: [],
  CONNECTIONS: "OAuthConnections",
  PROVIDERS: { google: { hasReadScope: () => true } },
  encKey: () => "k",
  htmlToText: (h) => String(h || "").replace(/<[^>]+>/g, ""),
  resolveSendingMailbox: async () => ({ provider: "google", email: "agent@gmail.com" }),
  sendFromMailbox: async (conn, m) => { sent.email.push(m); return { success: true, id: `gm${sent.email.length}`, from: conn.email, to: m.to, provider: "google" }; },
  getValidAccessToken: async () => "token",
});

const { performEmailSend } = require("../src/email");
const { performSmsSend } = require("../src/twilioMessaging");
const { handleOptKeyword } = require("../src/smsWebhooks");
const { runDueScheduledMessages } = require("../src/conversations/scheduled");
const { writeInboundEmailActivity, pollConnection } = require("../src/conversations/inboundEmail");

const sender = { uid: "u1", profile: { email: "agent@x.com", display_name: "Agent One", status: "active", role: "agency_owner", agency_id: "ag1" }, token: {} };
const activities = () => [...store.entries()].filter(([k]) => k.startsWith("Activity/")).map(([k, v]) => ({ id: k.slice(9), ...v }));

function seed() {
  store.clear(); sent.sms.length = 0; sent.email.length = 0;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Acme" });
  store.set("Users/u1", sender.profile);
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Ann", last_name: "Lee", phone: "+15551112222", email: "ann@x.com" });
  store.set("Contact/foreign", { sub_account_id: "s2", first_name: "Eve", phone: "+15553334444", email: "eve@x.com" });
}

test("email: exactly one outbound Activity, written by the server, with attachments recorded", async () => {
  seed();
  const pathA = "accounts/s1/conversations/c1/1_a.txt";
  // attachments are downloaded from Storage: stub the storage helper
  stub("src/conversations/storage.js", { loadAttachmentFiles: async (list) => list.map((a) => ({ filename: a.name, content_type: a.content_type, data: Buffer.from("x") })) });
  const res = await performEmailSend("s1", sender, {
    to: "ann@x.com", subject: "Quote", text: "Here you go", contactId: "c1",
    attachments: [{ path: pathA, url: `https://firebasestorage.googleapis.com/v0/b/b/o/${encodeURIComponent(pathA)}?alt=media`, name: "a.txt", content_type: "text/plain", size: 1 }],
  });
  const acts = activities();
  assert.equal(acts.length, 1, "one Activity only");
  assert.equal(res.activityId, acts[0].id);
  assert.equal(acts[0].type, "email");
  assert.equal(acts[0].direction, "outbound");
  assert.equal(acts[0].contact_id, "c1");
  assert.equal(acts[0].attachments[0].name, "a.txt");
  assert.equal(sent.email[0].attachments.length, 1, "file passed to the mailbox send");
});

test("email: refused when the contact has email DND (or global DND); nothing sent or stored", async () => {
  seed();
  store.set("Contact/c1", { ...store.get("Contact/c1"), dnd_settings: { email: true } });
  await assert.rejects(performEmailSend("s1", sender, { to: "ann@x.com", subject: "Hi", text: "x", contactId: "c1" }), /Do Not Disturb turned on for email/);
  store.set("Contact/c1", { ...store.get("Contact/c1"), dnd_settings: { all: true } });
  // found by address even without contactId
  await assert.rejects(performEmailSend("s1", sender, { to: "ann@x.com", subject: "Hi", text: "x" }), /all channels/);
  assert.equal(sent.email.length, 0);
  assert.equal(activities().length, 0);
});

test("SMS: DND refusal per channel; WhatsApp uses the configured WhatsApp sender; foreign contact ids are ignored", async () => {
  seed();
  store.set("Contact/c1", { ...store.get("Contact/c1"), dnd_settings: { sms: true } });
  await assert.rejects(performSmsSend("s1", sender, { to: "+15551112222", message: "hi", contactId: "c1" }), /Do Not Disturb turned on for SMS/);
  assert.equal(sent.sms.length, 0);

  // WhatsApp is a separate channel: allowed
  const wa = await performSmsSend("s1", sender, { to: "whatsapp:+15551112222", from: "whatsapp:+15550000000", message: "hi {{contact.first_name}}", contactId: "c1" });
  assert.equal(wa.channel, "whatsapp");
  assert.equal(sent.sms[0].from, "whatsapp:+15559999999", "configured WhatsApp sender wins over a client-supplied one");
  assert.equal(sent.sms[0].body, "hi Ann");

  // a contact of another sub-account is never used for merge tags / linking
  await performSmsSend("s1", sender, { to: "+15557778888", message: "hi {{contact.first_name}}", contactId: "foreign" });
  assert.equal(sent.sms[1].body, "hi Friend");
});

test("SMS: MMS media URLs go to Twilio and the Activity lists the attachments", async () => {
  seed();
  const p = "accounts/s1/conversations/c1/2_pic.png";
  const url = `https://firebasestorage.googleapis.com/v0/b/b/o/${encodeURIComponent(p)}?alt=media&token=1`;
  const r = await performSmsSend("s1", sender, { to: "+15551112222", message: "", contactId: "c1", attachments: [{ path: p, url, name: "pic.png", content_type: "image/png", size: 10 }] });
  assert.deepEqual(sent.sms[0].mediaUrl, [url]);
  assert.equal(sent.sms[0].body, undefined, "picture-only message");
  const act = store.get(`Activity/${r.activityId}`);
  assert.equal(act.attachments[0].name, "pic.png");
  assert.match(act.title, /^MMS Sent/);
});

test("STOP sets SMS DND + logs a note + returns the confirmation; START clears it", async () => {
  seed();
  const reply = await handleOptKeyword({ accountId: "s1", contactId: "c1", contactName: "Ann Lee", body: "Stop", isWhatsApp: false });
  assert.match(reply, /unsubscribed.*Acme/);
  assert.equal(store.get("Contact/c1").dnd_settings.sms, true);
  const note = activities().find((a) => a.dnd_event === "stop");
  assert.equal(note.type, "note");
  assert.equal(note.visibility, "internal");
  await assert.rejects(performSmsSend("s1", sender, { to: "+15551112222", message: "hi", contactId: "c1" }), /Do Not Disturb/);

  const back = await handleOptKeyword({ accountId: "s1", contactId: "c1", contactName: "Ann Lee", body: "START", isWhatsApp: false });
  assert.match(back, /resubscribed/);
  assert.equal(store.get("Contact/c1").dnd_settings.sms, false);
  assert.equal(await handleOptKeyword({ accountId: "s1", contactId: "c1", body: "please stop by tomorrow" }), null);
});

test("custom opt-out keywords from Settings > Compliance opt the contact out too", async () => {
  seed();
  store.set("SubAccount/s1", { ...store.get("SubAccount/s1"), compliance: { a2p: { opt_out_keywords: "STOP, remove, start" } } });
  assert.match(await handleOptKeyword({ accountId: "s1", contactId: "c1", body: "Remove!", isWhatsApp: false }), /unsubscribed.*Acme/);
  assert.equal(store.get("Contact/c1").dnd_settings.sms, true);
  // START can't be made an opt-out word; it still opts back in
  assert.match(await handleOptKeyword({ accountId: "s1", contactId: "c1", body: "start", isWhatsApp: false }), /resubscribed/);
  assert.equal(await handleOptKeyword({ accountId: "s1", contactId: "c1", body: "please remove me" }), null);
});

test("scheduled send: due messages go out once through the live path; DND at send time fails it; future ones wait", async () => {
  seed();
  const base = { sub_account_id: "s1", contact_id: "c1", created_by: "u1", created_by_name: "Agent One", attachments: [], status: "scheduled" };
  store.set("ScheduledMessage/m1", { ...base, channel: "sms", to: "+15551112222", body: "Reminder", send_at: "2026-01-01T10:00:00.000Z" });
  store.set("ScheduledMessage/m2", { ...base, channel: "email", to: "ann@x.com", subject: "Hello", body: "Email body", send_at: "2026-01-01T10:00:00.000Z" });
  store.set("ScheduledMessage/m3", { ...base, channel: "sms", to: "+15551112222", body: "Later", send_at: "2026-01-02T10:00:00.000Z" });
  store.set("ScheduledMessage/m4", { ...base, channel: "sms", to: "+15551112222", body: "Canceled", status: "canceled", send_at: "2026-01-01T09:00:00.000Z" });

  const r = await runDueScheduledMessages({ nowIso: "2026-01-01T10:00:30.000Z" });
  assert.deepEqual(r, { sent: 2, failed: 0, retried: 0 });
  assert.equal(store.get("ScheduledMessage/m1").status, "sent");
  assert.equal(store.get("ScheduledMessage/m2").status, "sent");
  assert.equal(store.get("ScheduledMessage/m3").status, "scheduled");
  assert.equal(store.get("ScheduledMessage/m4").status, "canceled");
  const smsAct = store.get(`Activity/${store.get("ScheduledMessage/m1").activity_id}`);
  assert.equal(smsAct.scheduled_message_id, "m1");
  assert.equal(smsAct.description, "Reminder");
  assert.equal(sent.email.length, 1);

  // a second sweep sends nothing again
  assert.deepEqual(await runDueScheduledMessages({ nowIso: "2026-01-01T10:01:30.000Z" }), { sent: 0, failed: 0, retried: 0 });

  // DND switched on before it is due -> failed with the reason, nothing sent
  store.set("Contact/c1", { ...store.get("Contact/c1"), dnd_settings: { sms: true } });
  const before = sent.sms.length;
  const r2 = await runDueScheduledMessages({ nowIso: "2026-01-02T10:00:30.000Z" });
  assert.equal(r2.failed, 1);
  assert.match(store.get("ScheduledMessage/m3").error, /Do Not Disturb/);
  assert.equal(sent.sms.length, before);
});

test("scheduled send: refused when the person who scheduled it lost access", async () => {
  seed();
  store.set("Users/u1", { ...sender.profile, agency_id: "other" });
  store.set("ScheduledMessage/m1", { sub_account_id: "s1", contact_id: "c1", created_by: "u1", channel: "sms", to: "+15551112222", body: "x", attachments: [], status: "scheduled", send_at: "2026-01-01T10:00:00.000Z" });
  const r = await runDueScheduledMessages({ nowIso: "2026-01-01T10:00:30.000Z" });
  assert.equal(r.failed, 1);
  assert.match(store.get("ScheduledMessage/m1").error, /can no longer message/);
  assert.equal(sent.sms.length, 0);
});

test("scheduled send: the per-minute limit waits; an empty wallet fails at once and says so; provider text is never stored", async () => {
  seed();
  const emailModule = require("../src/email");
  const { HttpsError } = require("firebase-functions/v2/https");
  const base = { sub_account_id: "s1", contact_id: "c1", created_by: "u1", created_by_name: "Agent One", attachments: [], status: "scheduled", channel: "email", to: "ann@x.com", subject: "S", body: "B", send_at: "2026-01-01T10:00:00.000Z" };
  const now = { nowIso: "2026-01-01T10:00:30.000Z" };
  const perform = emailModule.performEmailSend;
  const run = async (err, over = {}) => {
    store.set("ScheduledMessage/w1", { ...base, ...over });
    emailModule.performEmailSend = async () => { throw err; };
    return [await runDueScheduledMessages(now), store.get("ScheduledMessage/w1")];
  };
  try {
    let [r, m] = await run(new HttpsError("resource-exhausted", "Too many email requests for this account (60/min limit)."));
    assert.deepEqual([r.retried, m.status, m.rate_limited], [1, "scheduled", 1]);
    [r, m] = await run(new HttpsError("resource-exhausted", "Too many email requests for this account (60/min limit)."), { rate_limited: 60 });
    assert.deepEqual([r.failed, m.status], [1, "failed"]);
    [r, m] = await run(new HttpsError("resource-exhausted", "Wallet balance is too low, so sending is paused. Add funds in Settings."));
    assert.deepEqual([r.failed, m.status], [1, "failed"]);
    assert.match(m.error, /Wallet balance is too low/);
    [r, m] = await run(new HttpsError("invalid-argument", "AWS SES: User: arn:aws:iam::1:user/x is not authorized"));
    assert.equal(m.status, "failed");
    assert.doesNotMatch(m.error, /AWS|arn:|iam/);
  } finally {
    emailModule.performEmailSend = perform;
  }
});

// ---- scheduleMessage: the same send permissions as a live send; only the author or an admin changes a message ----

const { scheduleMessage } = require("../src/conversations/scheduled").cloudFunctions;
const schedule = (uid, data) => scheduleMessage.run({ auth: { uid, token: {} }, data: { accountId: "s1", ...data } });
const later = () => new Date(Date.now() + 3600 * 1000).toISOString();
const smsPlan = () => ({ op: "create", channel: "sms", contactId: "c1", body: "Hi", send_at: later() });
const emailPlan = () => ({ op: "create", channel: "email", contactId: "c1", subject: "Hi", body: "Hello", send_at: later() });
const refused = (p, re = /./) => assert.rejects(p, (e) => e.code === "permission-denied" && re.test(e.message));
function seedTeam() {
  seed();
  const member = (extra) => ({ status: "active", agency_id: "ag1", assigned_subaccounts: ["s1"], email: "m@x.com", ...extra });
  store.set("Users/viewer", member({ role: "viewer" }));
  store.set("Users/staff", member({ role: "staff" }));
  store.set("Users/staff2", member({ role: "staff" }));
  store.set("Users/noSms", member({ role: "staff", subaccount_access: { s1: { role: "staff", permissions: { conversations: { enabled: true, send_sms: false } } } } }));
  store.set("Users/noEmail", member({ role: "staff", subaccount_access: { s1: { role: "staff", permissions: { conversations: { enabled: true, send_email: false } } } } }));
  store.set("Users/scopedViewer", member({ role: "staff", subaccount_access: { s1: { role: "viewer" } } }));
  // An agency owner with an account-wide "send: false" left over from an earlier staff role.
  store.set("Users/staleOwner", member({ role: "agency_owner", assigned_subaccounts: [], permissions: { conversations: { send: false } } }));
}

test("scheduleMessage: viewers and staff without the channel's checkbox can't schedule; admins pass a stale switch", async () => {
  seedTeam();
  await refused(schedule("viewer", smsPlan()));
  await refused(schedule("scopedViewer", emailPlan()));
  await refused(schedule("noSms", smsPlan()), /send messages/);
  await refused(schedule("noSms", { ...smsPlan(), channel: "whatsapp" }));
  await refused(schedule("noEmail", emailPlan()), /send emails/);
  assert.equal((await schedule("noSms", emailPlan())).status, "scheduled");
  assert.equal((await schedule("noEmail", smsPlan())).status, "scheduled");
  assert.equal((await schedule("staleOwner", smsPlan())).status, "scheduled");
});

test("scheduleMessage: only the author or an admin of the sub-account edits or cancels a scheduled message", async () => {
  seedTeam();
  const { id } = await schedule("staff", smsPlan());
  await refused(schedule("staff2", { op: "cancel", id }), /person who scheduled/);
  await refused(schedule("staff2", { op: "update", id, body: "Changed by someone else" }), /person who scheduled/);
  assert.equal(store.get(`ScheduledMessage/${id}`).status, "scheduled");
  assert.equal(store.get(`ScheduledMessage/${id}`).body, "Hi");
  assert.equal((await schedule("staff", { op: "update", id, body: "Edited by the author" })).status, "scheduled");
  assert.equal(store.get(`ScheduledMessage/${id}`).body, "Edited by the author");
  // The owner of the sub-account's agency may cancel anyone's.
  assert.equal((await schedule("staleOwner", { op: "cancel", id })).status, "canceled");

  const { id: id2 } = await schedule("staff", smsPlan());
  assert.equal((await schedule("staff", { op: "cancel", id: id2 })).status, "canceled");
  // Losing "Send SMS messages" stops the author editing (cancelling never sends, so it stays allowed).
  const { id: id3 } = await schedule("staff", smsPlan());
  store.set("Users/staff", { ...store.get("Users/staff"), subaccount_access: { s1: { role: "staff", permissions: { conversations: { send_sms: false } } } } });
  await refused(schedule("staff", { op: "update", id: id3, body: "x" }));
  assert.equal((await schedule("staff", { op: "cancel", id: id3 })).status, "canceled");
});

test("scheduled send: refused at send time when the author lost the channel's permission or was disabled here", async () => {
  seedTeam();
  const base = { sub_account_id: "s1", contact_id: "c1", attachments: [], status: "scheduled", send_at: "2026-01-01T10:00:00.000Z" };
  store.set("ScheduledMessage/e1", { ...base, created_by: "noEmail", channel: "email", to: "ann@x.com", subject: "S", body: "B" });
  store.set("ScheduledMessage/s1", { ...base, created_by: "noEmail", channel: "sms", to: "+15551112222", body: "ok" });
  store.set("Users/gone", { status: "active", role: "staff", agency_id: "ag2", subaccount_access: { s1: { role: "staff", status: "suspended" } } });
  store.set("ScheduledMessage/g1", { ...base, created_by: "gone", channel: "sms", to: "+15551112222", body: "x" });
  const r = await runDueScheduledMessages({ nowIso: "2026-01-01T10:00:30.000Z" });
  assert.deepEqual(r, { sent: 1, failed: 2, retried: 0 });
  assert.equal(store.get("ScheduledMessage/s1").status, "sent");
  assert.match(store.get("ScheduledMessage/e1").error, /can no longer message/);
  assert.match(store.get("ScheduledMessage/g1").error, /can no longer message/);
  assert.equal(sent.email.length, 0);
});

test("inbound email: stored once per Message-ID (inbound parse + mailbox poll share the id)", async () => {
  seed();
  const contact = { id: "c1", ...store.get("Contact/c1") };
  const args = { accountId: "s1", contact, messageId: "<m1@x.com>", subject: "Re: Quote", text: "Yes!\n\nOn Mon, Agent wrote:\n> Quote", fromEmail: "ann@x.com", provider: "inbound_parse" };
  assert.equal(await writeInboundEmailActivity(args), true);
  assert.equal(await writeInboundEmailActivity({ ...args, provider: "google" }), false);
  const acts = activities();
  assert.equal(acts.length, 1);
  assert.equal(acts[0].direction, "inbound");
  assert.equal(acts[0].type, "email");
  assert.equal(acts[0].description, "Yes!");
  assert.equal(acts[0].title, "Re: Quote");
});

test("mailbox poll: records contacts' emails in sub-accounts the owner can access, skips own and unknown senders", async () => {
  seed();
  store.set("OAuthConnections/u1_google", { uid: "u1", provider: "google", email: "agent@gmail.com", status: "connected" });
  const messages = [
    { messageId: "<a@x>", from: "ann@x.com", subject: "Hi", text: "Question", receivedMs: Date.now() - 1000, attachments: [] },
    { messageId: "<b@x>", from: "eve@x.com", subject: "Other tenant", text: "x", receivedMs: Date.now() - 900, attachments: [] },
    { messageId: "<c@x>", from: "agent@gmail.com", subject: "Me", text: "x", receivedMs: Date.now() - 800, attachments: [] },
    { messageId: "<d@x>", from: "stranger@x.com", subject: "Spam", text: "x", receivedMs: Date.now() - 700, attachments: [] },
  ];
  const conn = { id: "u1_google", ...store.get("OAuthConnections/u1_google") };
  const n = await pollConnection(conn, { fetchMessages: async () => messages, getToken: async () => "t" });
  assert.equal(n, 1, "only Ann (s1, same agency); Eve is in s2 which the owner cannot access");
  assert.equal(activities()[0].contact_id, "c1");
  assert.ok(store.get("OAuthConnections/u1_google").inbound_synced_at);
  assert.equal(await pollConnection(conn, { fetchMessages: async () => messages, getToken: async () => "t" }), 0, "dedupe on re-poll");
});

test("email: one-off sends render merge tags (contact, custom values, location, user); unknown tags are blank", async () => {
  seed();
  store.set("CustomValue/v1", { sub_account_id: "s1", name: "Promo Code", value: "SPRING10" });
  await performEmailSend("s1", sender, {
    to: "ann@x.com", contactId: "c1",
    subject: "Hi {{contact.first_name}} from {{location.name}}",
    text: "Code {{custom_values.promo_code}} - {{user.name}}{{nope}}",
    html: "<p>{{contact.first_name}} {{custom_values.promo_code}}</p>",
  });
  assert.equal(sent.email[0].subject, "Hi Ann from Acme");
  assert.equal(sent.email[0].text, "Code SPRING10 - Agent One");
  assert.equal(sent.email[0].html, "<p>Ann SPRING10</p>");
  assert.equal(activities()[0].title, "Hi Ann from Acme");
});

test("sms: one-off sends render location, custom values and user with the shared renderer", async () => {
  seed();
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Acme", phone: "+15550001111" });
  store.set("CustomValue/v1", { sub_account_id: "s1", name: "Promo Code", value: "SPRING10" });
  await performSmsSend("s1", sender, { to: "+15551112222", message: "{{contact.first_name}}: {{custom_values.promo_code}} at {{location.name}} {{location.phone}} - {{user.name}}{{nope}}", contactId: "c1" });
  assert.equal(sent.sms[0].body, "Ann: SPRING10 at Acme +15550001111 - Agent One");
});
