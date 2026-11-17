/**
 * Website chat / Facebook Messenger / Instagram in workflows: inbound messages are "Customer replied" events (trigger
 * channel filter, Wait for reply, Stop on response, goals), and the "Send social / chat message" action
 * (send_channel_message) sends through conversations/channels.deliverOutbound - dry run, success, failure mapping, DND.
 * Run with: cd functions && node --test test/conversations-channels-workflow.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

// ---- in-memory Firestore (same shape as workflow-actions.test.js) ----
const store = new Map();
const INC = Symbol("inc");
const FieldValue = { increment: (n) => ({ [INC]: n }), delete: () => ({ del: true }) };
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
function applyUpdate(cur, upd) {
  const out = clone(cur);
  for (const [k, v] of Object.entries(upd)) {
    const parts = k.split(".");
    let t = out;
    for (let i = 0; i < parts.length - 1; i++) { if (!t[parts[i]] || typeof t[parts[i]] !== "object") t[parts[i]] = {}; t = t[parts[i]]; }
    const last = parts[parts.length - 1];
    t[last] = v && typeof v === "object" && v[INC] !== undefined ? (Number(t[last]) || 0) + v[INC] : v === undefined ? undefined : clone(v);
  }
  return out;
}
let autoId = 0;
function snapOf(coll, id) {
  const key = `${coll}/${id}`;
  const d = store.get(key);
  return { id, exists: store.has(key), data: () => (d ? clone(d) : undefined), ref: docRef(coll, id) };
}
function docRef(coll, id) {
  const key = `${coll}/${id}`;
  return {
    id,
    async get() { return snapOf(coll, id); },
    async set(data) { store.set(key, clone(data)); },
    async create(data) { if (store.has(key)) { const e = new Error("already exists"); e.code = 6; throw e; } store.set(key, clone(data)); },
    async update(upd) { if (!store.has(key)) throw new Error(`not found: ${key}`); store.set(key, applyUpdate(store.get(key), upd)); },
    async delete() { store.delete(key); },
  };
}
function query(coll, filters = [], lim = Infinity) {
  return {
    where: (f, op, v) => query(coll, [...filters, [f, op, v]], lim),
    limit: (n) => query(coll, filters, n),
    orderBy: () => query(coll, filters, lim),
    async get() {
      const docs = [];
      for (const key of [...store.keys()].filter((k) => k.startsWith(`${coll}/`)).sort()) {
        const data = store.get(key);
        const ok = filters.every(([f, op, v]) => {
          const x = data[f];
          if (op === "==") return x === v;
          if (op === "<=") return x !== undefined && x !== null && x <= v;
          if (op === "<") return x !== undefined && x !== null && x < v;
          if (op === "array-contains") return Array.isArray(x) && x.includes(v);
          return false;
        });
        if (ok) docs.push(snapOf(coll, key.slice(coll.length + 1)));
      }
      const ineq = filters.find(([, op]) => op === "<=" || op === "<");
      if (ineq) docs.sort((a, b) => String(a.data()[ineq[0]]).localeCompare(String(b.data()[ineq[0]])));
      const sliced = docs.slice(0, lim);
      return { docs: sliced, empty: !sliced.length, size: sliced.length };
    },
  };
}
let txQueue = Promise.resolve();
const fakeDb = {
  collection: (coll) => ({
    doc: (id) => docRef(coll, id === undefined ? `auto${++autoId}` : id),
    where: (...a) => query(coll).where(...a),
    async add(data) { const id = `add${++autoId}`; store.set(`${coll}/${id}`, clone(data)); return { id }; },
  }),
  runTransaction(fn) {
    const tx = { get: (ref) => ref.get(), update: (ref, u) => ref.update(u), set: (ref, d) => ref.set(d), delete: (ref) => ref.delete() };
    const result = txQueue.then(() => fn(tx));
    txQueue = result.catch(() => null);
    return result;
  },
};

// ---- stubs ----
function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
require.cache[require.resolve("firebase-admin/firestore")] = { id: "x", filename: "x", loaded: true, exports: { FieldValue } };
{
  const hooks = require("../src/billing/hooks.js");
  hooks.checkCanSend = async () => {};
  hooks.checkNotLocked = async () => {};
  hooks.chargePremiumAction = async () => {};
}
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/lib/credentialsStore.js", { getTwilioCredDoc: async () => ({ default_country_code: "1" }), getEmailSettingsDoc: async () => ({}) });
const sent = { sms: [], channel: [] };
const behave = { channelErrors: [] };
stub("../src/twilioMessaging.js", {
  deliverSms: async (sub, msg) => { sent.sms.push({ sub, ...msg }); return { sid: `SM${sent.sms.length}`, formattedTo: msg.to, isWhatsApp: String(msg.to).startsWith("whatsapp:") }; },
});
stub("../src/mailbox.js", { MAILBOX_SECRETS: [], resolveSendingMailbox: async () => null, sendFromMailbox: async () => ({}) });
stub("../src/email.js", {
  resolveDefaultSender: async () => ({ name: "Sub One Team", email: "team@subone.com", hasSendGrid: true }),
  sendEmailInternal: async () => ({ success: true, id: "sg1", from: "team@subone.com" }),
});

const engine = require("../src/automation/engine");
const runner = require("../src/automation/runner");
const { flow } = require("../src/automation/actions");

/** A deliverOutbound stand-in: records the call (and the Activity it would write), or throws the queued error. */
runner.channelDeps.deliverOutbound = async (args) => {
  const err = behave.channelErrors.shift();
  if (err) throw err;
  sent.channel.push(args);
  return { activityId: `act${sent.channel.length}`, providerMessageId: `mid${sent.channel.length}` };
};
const httpsError = (code, message) => Object.assign(new Error(message), { code, httpErrorCode: { canonicalName: code.toUpperCase() } });

// ---- fixtures ----
function reset() {
  store.clear();
  sent.sms.length = 0; sent.channel.length = 0;
  behave.channelErrors.length = 0;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Sub One", timezone: "America/New_York" });
  store.set("Users/owner", { email: "owner@x.com", status: "active", agency_id: "ag1", role: "agency_owner" });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Jane", last_name: "Roe", email: "jane@x.com", phone: "+15551230000", tags: [], status: "lead", facebook_psid: "psid1", facebook_page_id: "pg1" });
}
const wf = (over = {}) => ({
  id: "w1", sub_account_id: "s1", name: "WF", status: "active", owner_uid: "owner",
  triggers: [{ id: "t", type: "contact_created", config: {} }], steps: [], settings: { allow_reenrollment: true }, ...over,
});
const putWf = (w) => store.set(`Automation/${w.id}`, w);
const created = (contactId = "c1") => ({ subAccountId: "s1", contactId, collection: "Contact", type: "contact_created", payload: {} });
const replied = (channel, body = "Hello", extra = {}) => ({ subAccountId: "s1", contactId: "c1", collection: "Activity", recordId: `in_${channel}`, type: "inbound_message_received", payload: { channel, body }, ...extra });
const getRun = (id) => store.get(`AutomationRun/${id}`);
const act = (id, type, config = {}) => ({ id, kind: "action", type, config });
const lastStep = (runId) => getRun(runId).steps.at(-1);

// ---- events ----

test("inbound website chat / Facebook / Instagram messages are Customer replied events; outbound and automated ones are not", () => {
  for (const type of ["live_chat", "facebook", "instagram"]) {
    const ev = engine.detectActivityEvents("a1", null, { type, direction: "inbound", description: "yes please", contact_id: "c1", sub_account_id: "s1" });
    assert.deepStrictEqual(ev.map((e) => [e.type, e.payload.channel, e.payload.intent]), [["inbound_message_received", type, "yes"]], type);
    assert.deepStrictEqual(engine.detectActivityEvents("a2", null, { type, direction: "outbound", description: "hi", contact_id: "c1", sub_account_id: "s1" }), [], `${type} outbound`);
    assert.deepStrictEqual(engine.detectActivityEvents("a3", null, { type, direction: "inbound", automated: true, description: "hi", contact_id: "c1", sub_account_id: "s1" }), [], `${type} automated`);
    // an edit of the stored message (read flag, status) is not a new reply
    assert.deepStrictEqual(engine.detectActivityEvents("a4", { type, direction: "inbound" }, { type, direction: "inbound", read: true, contact_id: "c1", sub_account_id: "s1" }), []);
  }
  assert.deepStrictEqual([...engine.REPLY_CHANNELS], ["sms", "whatsapp", "email", "live_chat", "facebook", "instagram"]);
  assert.ok(engine.VALID_ACTIONS.has("send_channel_message"));
});

test("trigger channel filter, Wait until reply channel and goal channel understand the new channels", async () => {
  reset();
  putWf(wf({ triggers: [{ id: "t", type: "inbound_message_received", config: { channel: "facebook" } }], steps: [act("a", "add_tag", { tag: "fb" })] }));
  await runner.processEvents([replied("instagram")], "ig1");
  assert.deepStrictEqual(store.get("Contact/c1").tags, [], "an Instagram message does not match a Facebook-only trigger");
  await runner.processEvents([replied("facebook")], "fb1");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["fb"]);

  const ev = { type: engine.TRIGGER_TYPES.INBOUND_MESSAGE_RECEIVED, payload: { channel: "live_chat" } };
  assert.strictEqual(flow.eventMatchesWait({ event: "replied", channel: "live_chat" }, ev), true);
  assert.strictEqual(flow.eventMatchesWait({ event: "replied", channel: "facebook" }, ev), false);
  assert.strictEqual(flow.eventMatchesWait({ event: "replied" }, ev), true, "any channel");
  assert.strictEqual(engine.goalMatches({ goal_type: "replied", channel: "instagram" }, { ...ev, payload: { channel: "instagram" } }), true);
  assert.strictEqual(engine.goalMatches({ goal_type: "replied", channel: "instagram" }, ev), false);
});

test("Wait for reply continues when the contact answers on Facebook; Stop on response needs a social / chat message from the workflow", async () => {
  reset();
  putWf(wf({ steps: [{ id: "w", kind: "wait", config: { mode: "reply", amount: 1, unit: "days" } }, act("a", "add_tag", { tag: "replied" })] }));
  await runner.processEvents([created()], "wr1");
  assert.strictEqual(getRun("wr1_0_w1").wait_for_reply, true);
  await runner.processEvents([replied("facebook")], "wr1b");
  await runner.resumeDueRuns();
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["replied"]);

  // the workflow messaged them on Facebook -> an Instagram / chat / Facebook reply removes them
  reset();
  putWf(wf({ settings: { stop_on_response: true, allow_reenrollment: true }, steps: [
    act("m", "send_channel_message", { channel: "facebook", text: "Hi {{first_name}}" }),
    { id: "w", kind: "wait", config: { amount: 1, unit: "days" } },
    act("a", "add_tag", { tag: "should-not-happen" }),
  ] }));
  await runner.processEvents([created()], "so1");
  assert.strictEqual(getRun("so1_0_w1").status, "waiting");
  await runner.processEvents([replied("facebook")], "so1b");
  assert.strictEqual(getRun("so1_0_w1").status, "stopped");

  // the workflow only texted them -> a Facebook message is not an answer to it
  reset();
  store.set("Snippet/t1", { sub_account_id: "s1", body: "Hi" });
  putWf(wf({ settings: { stop_on_response: true, allow_reenrollment: true }, steps: [
    act("m", "send_sms", { template_id: "t1" }),
    { id: "w", kind: "wait", config: { amount: 1, unit: "days" } },
  ] }));
  await runner.processEvents([created()], "so2");
  await runner.processEvents([replied("facebook")], "so2b");
  assert.strictEqual(getRun("so2_0_w1").status, "waiting");
});

// ---- Send social / chat message ----

test("send_channel_message: merge tags, automated Activity stamp, Automatic picks the channel the contact wrote on", async () => {
  reset();
  store.set("Contact/c1", { ...store.get("Contact/c1"), instagram_igsid: "ig1" });
  putWf(wf({ triggers: [{ id: "t", type: "inbound_message_received", config: {} }], steps: [act("m", "send_channel_message", { channel: "auto", text: "Thanks {{first_name}}!" })] }));
  const [r] = await runner.processEvents([replied("instagram")], "ok1");
  assert.strictEqual(r.status, "success");
  const call = sent.channel[0];
  assert.strictEqual(call.channel, "instagram", "the triggering message's channel");
  assert.strictEqual(call.text, "Thanks Jane!");
  assert.strictEqual(call.accountId, "s1");
  assert.strictEqual(call.contactId, "c1");
  assert.strictEqual(call.extra.automated, true, "a workflow message never marks the customer's message read");
  assert.strictEqual(call.extra.automation_id, "w1");
  assert.strictEqual(call.extra.automation_run_id, "ok1_0_w1");
  assert.match(lastStep("ok1_0_w1").message, /Instagram message sent/);

  // no triggering message: the newest inbound chat-style Activity decides (an SMS does not count)
  reset();
  store.set("Contact/c1", { ...store.get("Contact/c1"), chat_session_id: "cs1", instagram_igsid: "ig1" });
  store.set("Activity/a1", { contact_id: "c1", sub_account_id: "s1", direction: "inbound", type: "instagram", created_date: "2026-11-01T10:00:00.000Z" });
  store.set("Activity/a2", { contact_id: "c1", sub_account_id: "s1", direction: "inbound", type: "live_chat", created_date: "2026-11-02T10:00:00.000Z" });
  store.set("Activity/a3", { contact_id: "c1", sub_account_id: "s1", direction: "inbound", type: "sms", created_date: "2026-11-03T10:00:00.000Z" });
  store.set("Activity/x1", { contact_id: "c1", sub_account_id: "s2", direction: "inbound", type: "facebook", created_date: "2026-11-04T10:00:00.000Z" });
  putWf(wf({ steps: [act("m", "send_channel_message", { text: "Hi" })] }));
  await runner.processEvents([created()], "ok2");
  assert.strictEqual(sent.channel[0].channel, "live_chat");
  assert.match(lastStep("ok2_0_w1").message, /Website chat message sent \(the contact's latest channel\)/);

  // nothing written yet: the first channel the contact has an id for
  reset();
  putWf(wf({ steps: [act("m", "send_channel_message", { channel: "auto", text: "Hi" })] }));
  await runner.processEvents([created()], "ok3");
  assert.strictEqual(sent.channel[0].channel, "facebook");
});

test("send_channel_message failures: no conversation, DND, empty text, channel errors (permanent vs retried)", async () => {
  reset();
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Jane", tags: [] });
  putWf(wf({ steps: [act("m", "send_channel_message", { channel: "auto", text: "Hi" })] }));
  await runner.processEvents([created()], "f1");
  assert.strictEqual(lastStep("f1_0_w1").status, "failed");
  assert.match(lastStep("f1_0_w1").message, /hasn't messaged you on website chat, Facebook or Instagram/);

  reset();
  putWf(wf({ steps: [act("m", "send_channel_message", { channel: "instagram", text: "Hi" })] }));
  await runner.processEvents([created()], "f2");
  assert.match(lastStep("f2_0_w1").message, /hasn't messaged you on Instagram/);

  reset();
  store.set("Contact/c1", { ...store.get("Contact/c1"), dnd_settings: { facebook: true } });
  putWf(wf({ steps: [act("m", "send_channel_message", { channel: "facebook", text: "Hi" })] }));
  await runner.processEvents([created()], "f3");
  assert.match(lastStep("f3_0_w1").message, /Do Not Disturb enabled for Facebook/);

  reset();
  putWf(wf({ steps: [act("m", "send_channel_message", { channel: "facebook", text: "   " })] }));
  await runner.processEvents([created()], "f4");
  assert.match(lastStep("f4_0_w1").message, /message is empty/);
  assert.strictEqual(sent.channel.length, 0, "nothing was sent in any of these");

  // Meta's 24-hour rule (failed-precondition): a permanent failure that keeps the channel's own explanation
  reset();
  behave.channelErrors.push(httpsError("failed-precondition", "Facebook only allows replies within 24 hours of the contact's last message."));
  putWf(wf({ steps: [act("m", "send_channel_message", { channel: "facebook", text: "Hi" }), act("a", "add_tag", { tag: "after" })] }));
  const [r5] = await runner.processEvents([created()], "f5");
  const failed = getRun("f5_0_w1").steps.find((s) => s.node_id === "m");
  assert.strictEqual(failed.status, "failed");
  assert.strictEqual(failed.message, "Facebook only allows replies within 24 hours of the contact's last message.");
  assert.notStrictEqual(r5.status, "waiting", "not parked for a retry");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["after"], "the workflow carries on after a failed step");

  // a provider hiccup is retried like SMS
  reset();
  behave.channelErrors.push(httpsError("unavailable", "Facebook is temporarily unavailable."));
  putWf(wf({ steps: [act("m", "send_channel_message", { channel: "facebook", text: "Hi" })] }));
  await runner.processEvents([created()], "f6");
  assert.strictEqual(getRun("f6_0_w1").status, "waiting");
  assert.strictEqual(lastStep("f6_0_w1").status, "retrying");
});

test("send_channel_message dry run: says what would be sent, sends nothing", async () => {
  reset();
  const automation = wf({ steps: [act("m", "send_channel_message", { channel: "auto", text: "Hi {{first_name}}" })] });
  putWf(automation);
  const plan = await runner.previewWorkflow(automation, { id: "c1", ...store.get("Contact/c1") }, { id: "s1", ...store.get("SubAccount/s1") });
  const step = plan.find((p) => p.node_id === "m" || p.type === "send_channel_message") || plan[0];
  assert.strictEqual(step.outcome, "would_run");
  assert.match(step.detail, /Would send a Facebook message: "Hi Jane"/);
  assert.deepStrictEqual(step.preview, { channel: "facebook", message: "Hi Jane" });
  assert.strictEqual(sent.channel.length, 0);

  const dnd = await runner.previewWorkflow(automation, { id: "c1", ...store.get("Contact/c1"), dnd_settings: { all: true } }, { id: "s1" });
  assert.strictEqual((dnd.find((p) => p.type === "send_channel_message") || dnd[0]).outcome, "would_fail");
});

test("Update DND accepts the chat channels", async () => {
  reset();
  putWf(wf({ steps: [act("d", "set_dnd", { channel: "instagram", enabled: true })] }));
  await runner.processEvents([created()], "d1");
  assert.strictEqual(store.get("Contact/c1").dnd_settings.instagram, true);
});
