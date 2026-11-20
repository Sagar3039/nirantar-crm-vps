/**
 * Workflow actions & flow control added for GoHighLevel parity (functions/src/automation/actions/*):
 * inline composer (SMS / email / WhatsApp, attachments, sender), every new action and its dry run, retry
 * classification, drip release order, wait until event / time of day, live goals, round-robin cursor, merge tags
 * ({{trigger.*}}, {{appointment.*}}, {{ai.output}}).
 * Run with: cd functions && node --test test/workflow-actions.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const http = require("node:http");

// ---- in-memory Firestore (same shape as workflow-engine-reliability.test.js) ----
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
      // Inequality queries come back in field order, like Firestore (the resume worker relies on resume_at order).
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
const sent = { sms: [], email: [], meter: [] };
const behave = { smsErrors: [] };
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
require.cache[require.resolve("firebase-admin/firestore")] = { id: "x", filename: "x", loaded: true, exports: { FieldValue } };
{
  const hooks = require("../src/billing/hooks.js");
  hooks.checkCanSend = async () => {};
  hooks.checkNotLocked = async () => {};
  hooks.chargePremiumAction = async (sub, ref) => { sent.meter.push(ref); };
}
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/lib/credentialsStore.js", { getTwilioCredDoc: async () => ({ default_country_code: "1" }), getEmailSettingsDoc: async () => ({}) });
stub("../src/twilioMessaging.js", {
  deliverSms: async (sub, msg) => {
    const err = behave.smsErrors.shift();
    if (err) throw err;
    sent.sms.push({ sub, ...msg });
    const wa = String(msg.to).startsWith("whatsapp:");
    return { sid: `SM${sent.sms.length}`, formattedTo: msg.to, isWhatsApp: wa };
  },
});
stub("../src/mailbox.js", {
  MAILBOX_SECRETS: [],
  resolveSendingMailbox: async () => ({ provider: "google", email: "owner@x.com" }),
  sendFromMailbox: async (mb, m) => { sent.email.push({ ...m, via: "mailbox" }); return { from: "owner@x.com", provider: "google", id: "gm1" }; },
});
stub("../src/email.js", {
  resolveDefaultSender: async () => ({ name: "Sub One Team", email: "team@subone.com", hasSendGrid: true }),
  sendEmailInternal: async (m) => { sent.email.push({ ...m, via: "sendgrid" }); return { success: true, id: "sg1", from: "team@subone.com" }; },
});

const engine = require("../src/automation/engine");
const netGuard = require("../src/automation/netGuard");
const runner = require("../src/automation/runner");
const actions = require("../src/automation/actions");
const { flow, messaging, ai, commerce } = actions;

// ---- fixtures ----
function reset() {
  store.clear();
  sent.sms.length = 0; sent.email.length = 0; sent.meter.length = 0;
  behave.smsErrors.length = 0;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Sub One", timezone: "America/New_York" });
  store.set("SubAccount/s2", { agency_id: "ag1", name: "Sub Two", timezone: "America/New_York" });
  store.set("Users/owner", { email: "owner@x.com", status: "active", agency_id: "ag1", role: "agency_owner" });
  store.set("Users/rep", { email: "rep@x.com", display_name: "Rita Rep", phone_number: "+15550001111", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] });
  store.set("Users/rep2", { email: "rep2@x.com", display_name: "Ravi Rep", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] });
  store.set("Users/gone", { email: "gone@x.com", display_name: "Gone", status: "inactive", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Jane", last_name: "Roe", email: "jane@x.com", phone: "+15551230000", tags: [], status: "lead" });
  store.set("Snippet/t1", { sub_account_id: "s1", body: "Hi {{first_name}}!" });
}
const wf = (over = {}) => ({
  id: "w1", sub_account_id: "s1", name: "WF", status: "active", owner_uid: "owner",
  triggers: [{ id: "t", type: "contact_created", config: {} }], steps: [], settings: { allow_reenrollment: true }, ...over,
});
const putWf = (w) => store.set(`Automation/${w.id}`, w);
const created = (contactId = "c1", payload = {}) => ({ subAccountId: "s1", contactId, collection: "Contact", type: "contact_created", payload });
const getRun = (id) => store.get(`AutomationRun/${id}`);
const runs = () => [...store.entries()].filter(([k]) => k.startsWith("AutomationRun/")).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const docs = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const dueNow = (id) => store.set(`AutomationRun/${id}`, { ...getRun(id), resume_at: new Date(Date.now() - 1000).toISOString() });
const act = (id, type, config = {}) => ({ id, kind: "action", type, config });
const tag = (id, t) => act(id, "add_tag", { tag: t });
const wait = (id, config) => ({ id, kind: "wait", config });
const lastMsg = (runId) => getRun(runId).steps.at(-1).message;

// ---- inline composer ----

test("inline SMS: merge tags, picture from Media Storage, chosen sender number; legacy template steps still work", async () => {
  reset();
  store.set("MediaFile/m1", { sub_account_id: "s1", url: "https://firebasestorage.googleapis.com/v0/b/x/o/pic.png", name: "pic.png", content_type: "image/png", size: 10, storage_path: "accounts/s1/media/pic.png" });
  putWf(wf({ steps: [
    act("s", "send_sms", { mode: "inline", body: "Hello {{first_name}}, budget {{trigger.answers.budget}}", from: "+15550009999", attachments: [{ media_id: "m1", name: "pic.png" }] }),
    act("legacy", "send_sms", { template_id: "t1" }),
  ] }));
  const [r] = await runner.processEvents([created("c1", { answers: { Budget: "5000" } })], "in1");
  assert.strictEqual(r.status, "success");
  assert.strictEqual(sent.sms[0].message, "Hello Jane, budget 5000", "{{trigger.*}} reads the trigger payload (keys case-insensitive)");
  assert.strictEqual(sent.sms[0].from, "+15550009999");
  assert.deepStrictEqual(sent.sms[0].mediaUrls, ["https://firebasestorage.googleapis.com/v0/b/x/o/pic.png"]);
  assert.strictEqual(sent.sms[1].message, "Hi Jane!");
  const activities = docs("Activity").filter((a) => a.type === "sms");
  assert.strictEqual(activities[0].attachments[0].name, "pic.png");

  // an attachment from another sub-account is refused
  reset();
  store.set("MediaFile/m9", { sub_account_id: "s2", url: "https://firebasestorage.googleapis.com/x", name: "x.png" });
  putWf(wf({ steps: [act("s", "send_sms", { mode: "inline", body: "x", attachments: [{ media_id: "m9", name: "x.png" }] })] }));
  await runner.processEvents([created()], "in2");
  assert.match(lastMsg("in2_0_w1"), /no longer in this sub-account's Media Storage/);
  assert.strictEqual(sent.sms.length, 0);
});

test("inline email: subject / HTML body rendered with escaping, attachments downloaded, List-Unsubscribe header passed on", async () => {
  reset();
  store.set("Contact/c1", { ...store.get("Contact/c1"), first_name: "<b>Jane</b>" });
  store.set("MediaFile/f1", { sub_account_id: "s1", url: "https://firebasestorage.googleapis.com/v0/b/x/o/a.pdf", name: "a.pdf", content_type: "application/pdf", size: 3, storage_path: "accounts/s1/media/a.pdf" });
  const realDownload = messaging.deps.download;
  messaging.deps.download = async (p) => Buffer.from(`file:${p}`);
  try {
    putWf(wf({ steps: [act("e", "send_email", { mode: "inline", subject: "Hi {{first_name}}", body: "<p>Hello {{first_name}}</p>", body_format: "html", attachments: [{ media_id: "f1" }] })] }));
    const [r] = await runner.processEvents([created()], "em1");
    assert.strictEqual(r.status, "success");
    const m = sent.email[0];
    assert.strictEqual(m.subject, "Hi <b>Jane</b>");
    assert.match(m.html, /Hello &lt;b&gt;Jane&lt;\/b&gt;/, "merge values are escaped in HTML");
    assert.strictEqual(m.attachments[0].filename, "a.pdf");
    assert.strictEqual(String(m.attachments[0].data), "file:accounts/s1/media/a.pdf");
    assert.match(m.headers["List-Unsubscribe"], /^<.+unsubscribe\/.+>$/);
  } finally {
    messaging.deps.download = realDownload;
  }
});

test("Send WhatsApp: whatsapp: address, WhatsApp DND, activity type whatsapp", async () => {
  reset();
  putWf(wf({ steps: [act("w", "send_whatsapp", { mode: "inline", body: "Hola {{first_name}}" })] }));
  await runner.processEvents([created()], "wa1");
  assert.strictEqual(sent.sms[0].to, "whatsapp:+15551230000");
  assert.strictEqual(docs("Activity")[0].type, "whatsapp");
  reset();
  store.set("Contact/c1", { ...store.get("Contact/c1"), dnd_settings: { whatsapp: true } });
  putWf(wf({ steps: [act("w", "send_whatsapp", { mode: "inline", body: "x" })] }));
  await runner.processEvents([created()], "wa2");
  assert.match(lastMsg("wa2_0_w1"), /Do Not Disturb enabled for WhatsApp/);
  assert.strictEqual(sent.sms.length, 0);
});

// ---- retry classification ----

test("provider 429 / 5xx (Twilio details) are retried; a 400 is not; AI overloads are retryable", async () => {
  const httpsErr = (status) => Object.assign(new Error("Twilio said no"), { code: "invalid-argument", details: { status, code: status === 429 ? 20429 : 21211 } });
  assert.ok(engine.isRetryableError(runner.providerError(httpsErr(429))));
  assert.ok(engine.isRetryableError(runner.providerError(httpsErr(503))));
  assert.ok(!engine.isRetryableError(runner.providerError(httpsErr(400))));
  assert.ok(ai.retryableAiError({ status: 529 }) && ai.retryableAiError({ status: 429 }) && ai.retryableAiError({ name: "APIConnectionError", message: "Connection error." }));
  assert.ok(!ai.retryableAiError({ status: 400, message: "bad request" }));

  reset();
  behave.smsErrors.push(httpsErr(503));
  putWf(wf({ steps: [act("s", "send_sms", { mode: "inline", body: "Hi" })] }));
  const [r] = await runner.processEvents([created()], "rt1");
  assert.strictEqual(r.status, "waiting");
  assert.deepStrictEqual(getRun("rt1_0_w1").retry, { node_id: "s", attempts: 1 });
  dueNow("rt1_0_w1");
  await runner.resumeDueRuns();
  assert.strictEqual(getRun("rt1_0_w1").status, "success");
});

// ---- contact actions ----

test("update contact field: every standard field, merge tags, validation, clearing", async () => {
  reset();
  putWf(wf({ steps: [
    act("a", "update_contact_field", { field: "city", value: "{{trigger.body.city}}" }),
    act("b", "update_contact_field", { field: "email", value: "NEW@Example.com" }),
    act("c", "update_contact_field", { field: "date_of_birth", value: "1990-05-21" }),
    act("d", "update_contact_field", { field: "timezone", value: "Mars/Olympus" }),
    act("e", "update_contact_field", { field: "last_name", value: "", clear: true }),
  ] }));
  await runner.processEvents([created("c1", { body: { city: "Pune" } })], "uf1");
  const c = store.get("Contact/c1");
  assert.strictEqual(c.city, "Pune");
  assert.strictEqual(c.email, "new@example.com");
  assert.strictEqual(c.date_of_birth, "1990-05-21");
  assert.strictEqual(c.last_name, "");
  assert.strictEqual(c.automation_meta.automation_id, "w1", "writes are stamped");
  assert.match(getRun("uf1_0_w1").steps.find((s) => s.node_id === "d").message, /not a time zone/);
});

test("round robin: the cursor rotates across runs, skips people who left, honours only-if-unassigned", async () => {
  reset();
  for (const id of ["c2", "c3"]) store.set(`Contact/${id}`, { sub_account_id: "s1", first_name: id, tags: [] });
  store.set("Contact/c4", { sub_account_id: "s1", first_name: "c4", tags: [], assigned_to: "rep2" });
  putWf(wf({ steps: [act("rr", "assign_user", { mode: "round_robin", users: ["rep", "gone", "rep2"], only_unassigned: true })] }));
  for (const id of ["c1", "c2", "c3", "c4"]) await runner.processEvents([created(id)], `rr_${id}`);
  assert.deepStrictEqual(["c1", "c2", "c3"].map((id) => store.get(`Contact/${id}`).assigned_to), ["rep", "rep2", "rep"]);
  assert.match(lastMsg("rr_c4_0_w1"), /already has an assigned user/);
  assert.strictEqual(store.get("AutomationState/w1_rr").rr_next, 1, "cursor kept per workflow step (after rep, rep2, rep); c4 did not move it");
});

test("copy contact to another sub-account: only for agency-owner workflows; matches by email; fills blanks", async () => {
  reset();
  store.set("Contact/c1", { ...store.get("Contact/c1"), tags: ["vip"], company: "Acme", custom_fields: { cfA: "gold" } });
  store.set("CustomField/cfA", { sub_account_id: "s1", field_name: "Tier" });
  store.set("CustomField/cfB", { sub_account_id: "s2", field_name: "tier" });
  putWf(wf({ steps: [act("cp", "copy_contact", { sub_account_id: "s2", add_tags: "from-s1" })] }));
  await runner.processEvents([created()], "cp1");
  const copy = docs("Contact").find((c) => c.sub_account_id === "s2");
  assert.ok(copy, "created in s2");
  assert.deepStrictEqual(copy.tags, ["vip", "from-s1"]);
  assert.deepStrictEqual(copy.custom_fields, { cfB: "gold" }, "custom field mapped by name");
  assert.strictEqual(copy.copied_from.contact_id, "c1");
  // second time: the match is updated, not duplicated
  store.set(`Contact/${copy.id}`, { ...store.get(`Contact/${copy.id}`), company: "" });
  await runner.processEvents([created()], "cp2");
  assert.strictEqual(docs("Contact").filter((c) => c.sub_account_id === "s2").length, 1);
  assert.strictEqual(store.get(`Contact/${copy.id}`).company, "Acme");
  // a workflow owned by staff cannot do it
  reset();
  putWf(wf({ owner_uid: "rep", steps: [act("cp", "copy_contact", { sub_account_id: "s2" })] }));
  await runner.processEvents([created()], "cp3");
  assert.match(lastMsg("cp3_0_w1"), /owned by the agency owner/);
});

test("update custom value: later steps see the new value", async () => {
  reset();
  store.set("CustomValue/cv1", { sub_account_id: "s1", name: "Promo", unique_key: "{{custom_values.promo}}", value: "old" });
  putWf(wf({ steps: [
    act("s0", "send_sms", { mode: "inline", body: "Before: {{custom_values.promo}}" }),
    act("cv", "update_custom_value", { custom_value_id: "cv1", value: "{{first_name}} special" }),
    act("s1", "send_sms", { mode: "inline", body: "After: {{custom_values.promo}}" }),
  ] }));
  await runner.processEvents([created()], "cv1");
  assert.strictEqual(store.get("CustomValue/cv1").value, "Jane special");
  assert.deepStrictEqual(sent.sms.map((m) => m.message), ["Before: old", "After: Jane special"]);
});

test("end workflow stops the run there", async () => {
  reset();
  putWf(wf({ steps: [tag("a", "one"), act("end", "end_workflow"), tag("b", "two")] }));
  const [r] = await runner.processEvents([created()], "end1");
  assert.strictEqual(r.status, "success");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["one"]);
});

// ---- tasks & notifications ----

test("create task: manual call for the contact's assigned user, due in hours (shows in Manual Actions)", async () => {
  reset();
  store.set("Contact/c1", { ...store.get("Contact/c1"), assigned_to: "rep" });
  putWf(wf({ steps: [act("t", "create_task", { task_type: "call", title: "", assignee: "contact_owner", due_amount: 2, due_unit: "hours" })] }));
  await runner.processEvents([created()], "tk1");
  const task = docs("Activity").find((a) => a.type === "task");
  assert.strictEqual(task.task_type, "call");
  assert.strictEqual(task.title, "Call Jane Roe");
  assert.strictEqual(task.assignee_id, "rep");
  assert.strictEqual(task.owner_email, "rep@x.com");
  const dueIn = Date.parse(task.due_date) - Date.now();
  assert.ok(dueIn > 7000000 && dueIn <= 7200000, "due in ~2 hours (ISO time)");
});

test("internal notification: assigned user, in-app bell + SMS, no email", async () => {
  reset();
  store.set("Contact/c1", { ...store.get("Contact/c1"), assigned_to: "rep" });
  putWf(wf({ steps: [act("n", "internal_notification", { recipients: [], include_assigned_user: true, channels: { email: false, sms: true, in_app: true }, subject: "New lead {{first_name}}", body: "Call {{phone}}" })] }));
  const [r] = await runner.processEvents([created()], "nt1");
  assert.strictEqual(r.status, "success");
  const bell = docs("Notification")[0];
  assert.strictEqual(bell.user_id, "rep");
  assert.strictEqual(bell.title, "New lead Jane");
  assert.strictEqual(bell.read, false);
  assert.strictEqual(sent.sms[0].to, "+15550001111");
  assert.strictEqual(sent.email.length, 0);
  assert.match(lastMsg("nt1_0_w1"), /SMS to rep@x.com; in-app to rep@x.com/);
});

// ---- webhook ----

test("webhook: custom JSON body with merge tags, bearer auth, query params, response mapped to a custom field", async () => {
  let seen = null;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen = { url: req.url, method: req.method, auth: req.headers.authorization, type: req.headers["content-type"], body };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: { id: "ord_1", items: [{ sku: "A1" }] } }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const real = netGuard.assertPublicUrl;
  netGuard.assertPublicUrl = async (raw) => ({ url: new URL(raw), address: "127.0.0.1", family: 4 });
  try {
    reset();
    putWf(wf({ steps: [act("h", "custom_webhook", {
      method: "PUT", url: `http://hooks.example:${port}/orders/{{first_name}}`, query: [{ key: "src", value: "wf {{email}}" }],
      auth: { type: "bearer", token: "tok123" }, body_type: "json", body: '{ "email": "{{email}}", "name": "{{full_name}}" }',
      response_map: [{ path: "data.id", target: "custom_fields.order" }, { path: "data.items[0].sku", target: "company" }, { path: "nope", target: "city" }],
    })] }));
    const [r] = await runner.processEvents([created()], "wh1");
    assert.strictEqual(r.status, "success");
    assert.strictEqual(seen.method, "PUT");
    assert.strictEqual(seen.url, "/orders/Jane?src=wf+jane%40x.com");
    assert.strictEqual(seen.auth, "Bearer tok123");
    assert.deepStrictEqual(JSON.parse(seen.body), { email: "jane@x.com", name: "Jane Roe" });
    const c = store.get("Contact/c1");
    assert.strictEqual(c.custom_fields.order, "ord_1");
    assert.strictEqual(c.company, "A1");
    assert.match(lastMsg("wh1_0_w1"), /Not found in the response: nope/);
    assert.deepStrictEqual(sent.meter, ["wf:wh1_0_w1:h:0"]);
  } finally {
    netGuard.assertPublicUrl = real;
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

// ---- AI, OTP, membership, invoice ----

test("AI step: text kept as {{ai.output}} across a wait and saved to a field; no key -> clear failure", async () => {
  reset();
  const realAi = ai.deps.ai;
  const calls = [];
  ai.deps.ai = () => ({
    MODEL: "claude-opus-5-5",
    deps: {
      apiKey: () => "sk-test", checkModule: async () => {}, recordAiMessage: async () => {},
      createClient: () => ({ beta: { messages: { create: async (req) => { calls.push(req); return { model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "text", text: "Hello Jane, thanks!" }], usage: { input_tokens: 5, output_tokens: 5 } }; } } } }),
    },
  });
  try {
    putWf(wf({ steps: [
      act("ai", "ai_generate", { prompt: "Thank {{first_name}}", save_to: "custom_fields.reply", length: "short" }),
      wait("w", { amount: 1, unit: "hours" }),
      act("s", "send_sms", { mode: "inline", body: "{{ai.output}}" }),
    ] }));
    await runner.processEvents([created()], "ai1");
    assert.strictEqual(calls[0].model, "claude-opus-5-5");
    assert.match(calls[0].messages[0].content, /Thank Jane/);
    assert.strictEqual(store.get("Contact/c1").custom_fields.reply, "Hello Jane, thanks!");
    assert.strictEqual(getRun("ai1_0_w1").ai_output, "Hello Jane, thanks!");
    dueNow("ai1_0_w1");
    await runner.resumeDueRuns();
    assert.strictEqual(sent.sms[0].message, "Hello Jane, thanks!", "{{ai.output}} survives the wait");

    reset();
    ai.deps.ai = () => ({ MODEL: "m", deps: { apiKey: () => "" } });
    putWf(wf({ steps: [act("ai", "ai_generate", { prompt: "x" })] }));
    await runner.processEvents([created()], "ai2");
    assert.match(lastMsg("ai2_0_w1"), /ANTHROPIC_API_KEY/);
  } finally {
    ai.deps.ai = realAi;
  }
});

test("AI step: prepaid before the model call (empty wallet -> clear failure, no call); a failed call is given back", async () => {
  reset();
  const realAi = ai.deps.ai;
  const calls = [];
  const billing = { prepaid: [], released: [], captured: [], refuse: null, modelError: null };
  ai.deps.ai = () => ({
    MODEL: "claude-opus-5-5",
    deps: {
      apiKey: () => "sk-test", checkModule: async () => {},
      authorizeAi: async (acc, ref) => { if (billing.refuse) throw billing.refuse; billing.prepaid.push([acc, ref]); },
      releaseAi: async (acc, ref, why) => { billing.released.push([acc, ref, why]); },
      recordAiMessage: async (acc, ref) => { billing.captured.push([acc, ref]); },
      createClient: () => ({ beta: { messages: { create: async (req) => {
        calls.push(req);
        if (billing.modelError) throw billing.modelError;
        return { model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "text", text: "Hi!" }], usage: {} };
      } } } }),
    },
  });
  try {
    putWf(wf({ steps: [act("ai", "ai_generate", { prompt: "Greet {{first_name}}" })] }));
    await runner.processEvents([created()], "aip1");
    assert.equal(billing.prepaid.length, 1);
    assert.match(billing.prepaid[0][1], /^wf:aip1_0_w1:ai:0$/);
    assert.deepEqual(billing.captured, billing.prepaid, "captured with the same reference");

    reset();
    billing.refuse = Object.assign(new Error("Your agency wallet balance is too low, so sending is paused."), { code: "resource-exhausted" });
    putWf(wf({ steps: [act("ai", "ai_generate", { prompt: "x" })] }));
    const before = calls.length;
    await runner.processEvents([created()], "aip2");
    assert.match(lastMsg("aip2_0_w1"), /wallet balance is too low/);
    assert.equal(calls.length, before, "the model is not called without a prepaid charge");
    billing.refuse = null;

    reset();
    billing.modelError = Object.assign(new Error("invalid request"), { status: 400 });
    putWf(wf({ steps: [act("ai", "ai_generate", { prompt: "x" })] }));
    await runner.processEvents([created()], "aip3");
    assert.deepEqual(billing.released.at(-1)?.[2], "model_error");
  } finally {
    ai.deps.ai = realAi;
  }
});

test("one-time code: saved to the custom field, texted, never shown in the run log or the conversation", async () => {
  reset();
  const realCode = commerce.deps.randomCode;
  commerce.deps.randomCode = (n) => "4".repeat(n);
  try {
    putWf(wf({ steps: [act("o", "send_otp", { save_to: "custom_fields.otp", length: 6, channel: "sms", message: "Code {{otp.code}} for {{first_name}}" })] }));
    await runner.processEvents([created()], "otp1");
    assert.strictEqual(store.get("Contact/c1").custom_fields.otp, "444444");
    assert.strictEqual(sent.sms[0].message, "Code 444444 for Jane");
    assert.ok(!JSON.stringify(getRun("otp1_0_w1").steps).includes("444444"));
    assert.ok(!docs("Activity")[0].description.includes("444444"));
  } finally {
    commerce.deps.randomCode = realCode;
  }
});

test("membership access: grant with welcome email, revoke all", async () => {
  reset();
  store.set("Offer/o1", { sub_account_id: "s1", name: "Course A", status: "active" });
  store.set("Member/m1", { sub_account_id: "s1", email: "jane@x.com", status: "active" });
  const calls = [];
  const realM = commerce.deps.memberships;
  commerce.deps.memberships = () => ({
    grantAccess: async (a) => { calls.push(["grant", a.offer.id, a.email, a.sendWelcome, a.subAccount.id]); return { memberId: "m1", welcome_email: { status: "sent" } }; },
    revokeAccess: async (a) => { calls.push(["revoke", a.memberId, a.offerId]); return { revoked: 1 }; },
  });
  try {
    putWf(wf({ steps: [act("g", "membership_access", { action: "grant", offer_id: "o1" }), act("r", "membership_access", { action: "revoke", offer_id: "all" })] }));
    const [r] = await runner.processEvents([created()], "mb1");
    assert.strictEqual(r.status, "success");
    assert.deepStrictEqual(calls, [["grant", "o1", "jane@x.com", true, "s1"], ["revoke", "m1", null]]);
  } finally {
    commerce.deps.memberships = realM;
  }
});

test("send invoice: created once per step execution (a retry reuses it), sent by email and SMS", async () => {
  reset();
  const realP = commerce.deps.payments;
  let saves = 0;
  const actionsSeen = [];
  commerce.deps.payments = () => ({
    save: async (type, sub, input) => {
      saves++;
      const id = `inv${saves}`;
      const doc = { account_id: sub, number: `INV-${1000 + saves}`, total_cents: input.items.reduce((n, i) => n + i.qty * i.unit_cents, 0), ...input };
      store.set(`PayInvoice/${id}`, doc);
      return { id, ...doc };
    },
    invoiceAction: async (sub, id, action, payload) => { actionsSeen.push([id, action, payload.channels]); return { ok: true, delivery: { email: { ok: true, to: "jane@x.com" }, sms: { ok: true, to: "+15551230000" } } }; },
  });
  try {
    putWf(wf({ steps: [act("inv", "send_invoice", { title: "Order for {{first_name}}", items: [{ name: "Setup", qty: 2, price: "49.50" }], due_days: 3, channels: { email: true, sms: true } })] }));
    await runner.processEvents([created()], "iv1");
    assert.match(lastMsg("iv1_0_w1"), /Invoice INV-1001 for 99.00 sent by email to jane@x.com and SMS to \+15551230000/);
    const inv = store.get("PayInvoice/inv1");
    assert.strictEqual(inv.title, "Order for Jane");
    assert.strictEqual(inv.automation_key, "wf_iv1_0_w1_inv_0");
    // the same execution again (a retry) finds the invoice it made
    const run = { automation: { ...store.get("Automation/w1"), id: "w1" }, contact: { id: "c1", ...store.get("Contact/c1") }, subAccount: { id: "s1" }, runId: "iv1_0_w1", jumps: 0 };
    await runner.executeAction(act("inv", "send_invoice", store.get("Automation/w1").steps[0].config), run, {});
    assert.strictEqual(saves, 1);
    assert.deepStrictEqual(actionsSeen.map((a) => a[1]), ["send", "send"]);
  } finally {
    commerce.deps.payments = realP;
  }
});

// ---- flow control ----

test("drip: batch of 2 per hour - first batch at once, later contacts released in arrival order", async () => {
  const size = 2;
  const intervalMs = 3600000;
  let st = null;
  const slots = [];
  for (let i = 0; i < 5; i++) { const o = flow.dripSlot(st, { now: 1000, size, intervalMs }); st = o.state; slots.push([o.batch, o.position, o.releaseAt]); }
  assert.deepStrictEqual(slots, [[1, 1, 1000], [1, 2, 1000], [2, 1, 3601000], [2, 2, 3601000], [3, 1, 7201000]]);
  // after a quiet period a new batch opens at once
  assert.strictEqual(flow.dripSlot(st, { now: 99999999, size, intervalMs }).releaseAt, 99999999);

  reset();
  for (const id of ["c2", "c3", "c4"]) store.set(`Contact/${id}`, { sub_account_id: "s1", first_name: id, tags: [] });
  putWf(wf({ steps: [act("d", "drip", { batch_size: 2, interval_amount: 1, interval_unit: "hours" }), tag("t", "released")] }));
  for (const id of ["c1", "c2", "c3", "c4"]) await runner.processEvents([created(id)], `dr_${id}`);
  assert.deepStrictEqual(["c1", "c2", "c3", "c4"].map((id) => store.get(`Contact/${id}`).tags), [["released"], ["released"], [], []]);
  const r3 = getRun("dr_c3_0_w1");
  const r4 = getRun("dr_c4_0_w1");
  assert.strictEqual(r3.status, "waiting");
  assert.ok(Date.parse(r3.resume_at) - Date.now() > 3500000);
  assert.ok(r3.resume_at < r4.resume_at, "the earlier arrival is released first");
  dueNow("dr_c3_0_w1"); dueNow("dr_c4_0_w1");
  await runner.resumeDueRuns();
  assert.deepStrictEqual(store.get("Contact/c4").tags, ["released"]);

  // dry run shows the batch without taking a place
  const before = JSON.stringify(store.get("AutomationState/w1_d"));
  const plan = await runner.previewWorkflow(store.get("Automation/w1"), { id: "c1", ...store.get("Contact/c1") }, { id: "s1" });
  assert.match(plan[0].detail, /Drip/);
  assert.strictEqual(JSON.stringify(store.get("AutomationState/w1_d")), before);
});

test("wait until event: tag added wakes the run at once; timeout can go to another step or end", async () => {
  reset();
  const steps = [
    wait("w", { mode: "event", event: "tag_added", tag: "VIP", amount: 2, unit: "days", on_timeout: "goto", timeout_step_id: "late" }),
    tag("ok", "came-in-time"),
    act("end", "end_workflow"),
    tag("late", "timed-out"),
  ];
  putWf(wf({ steps }));
  await runner.processEvents([created()], "we1");
  let run = getRun("we1_0_w1");
  assert.strictEqual(run.status, "waiting");
  assert.deepStrictEqual(run.watch_events, ["tag_added"]);
  // an unrelated tag does nothing, the right one (any case) wakes it
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "tag_added", payload: { tag: "other" } }], "ev1");
  assert.ok(getRun("we1_0_w1").resume_at > new Date().toISOString());
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "tag_added", payload: { tag: "vip" } }], "ev2");
  run = getRun("we1_0_w1");
  assert.ok(Date.parse(run.resume_at) <= Date.now());
  assert.strictEqual(run.last_wait_result, "event");
  await runner.resumeDueRuns();
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["came-in-time"]);

  // timeout -> go to "late"
  reset();
  putWf(wf({ steps }));
  await runner.processEvents([created()], "we2");
  dueNow("we2_0_w1");
  await runner.resumeDueRuns();
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["timed-out"]);
  assert.ok(getRun("we2_0_w1").steps.some((s) => /was not added before the timeout - jumping to/.test(s.message)));

  // conditions already true -> continues at once
  reset();
  store.set("Contact/c1", { ...store.get("Contact/c1"), status: "customer" });
  putWf(wf({ steps: [wait("w", { mode: "event", event: "condition", conditions: [{ field: "contact.status", operator: "equals", value: "customer" }], amount: 1, unit: "days" }), tag("t", "go")] }));
  await runner.processEvents([created()], "we3");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["go"]);
});

test("wait until time of day: next 09:00 on the chosen weekdays in the sub-account's time zone", async () => {
  // Tue 17 Nov 2026, 15:00 in New York -> next Monday 09:00 EST (14:00 UTC)
  const at = flow.nextTimeOfDay({ time: "09:00", days: [1] }, "America/New_York", Date.parse("2026-11-17T20:00:00Z"));
  assert.strictEqual(new Date(at).toISOString(), "2026-11-23T14:00:00.000Z");
  // any day, before 9 -> the same day
  assert.strictEqual(new Date(flow.nextTimeOfDay({ time: "09:00" }, "America/New_York", Date.parse("2026-11-17T12:00:00Z"))).toISOString(), "2026-11-17T14:00:00.000Z");
  assert.throws(() => flow.nextTimeOfDay({ time: "25:00" }, "UTC"), /time of day/);
  reset();
  putWf(wf({ steps: [wait("w", { mode: "time_of_day", time: "09:00", days: [] }), tag("t", "x")] }));
  await runner.processEvents([created()], "tod1");
  const run = getRun("tod1_0_w1");
  assert.strictEqual(run.status, "waiting");
  assert.match(run.steps[0].message, /09:00 in America\/New_York/);
});

test("goals checked live: a contact change that meets a goal ahead wakes the waiting run and skips to the goal", async () => {
  reset();
  putWf(wf({ steps: [
    wait("w", { amount: 3, unit: "days" }),
    act("s", "send_sms", { mode: "inline", body: "reminder" }),
    act("g", "goal_event", { conditions: [{ field: "contact.tags", operator: "has_tag", value: "paid" }], match: "all", if_not_met: "end" }),
    tag("t", "after-goal"),
  ] }));
  await runner.processEvents([created()], "gl1");
  let run = getRun("gl1_0_w1");
  assert.strictEqual(run.goal_watch, true);
  assert.deepStrictEqual(run.watch_events, ["contact_updated"]);
  // a change that does not meet the goal does nothing
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_updated", payload: { fields: ["city"] } }], "gx0");
  assert.strictEqual(getRun("gl1_0_w1").goal_wake ?? null, null);
  store.set("Contact/c1", { ...store.get("Contact/c1"), tags: ["paid"] });
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_updated", payload: { fields: [] } }], "gx1");
  run = getRun("gl1_0_w1");
  assert.ok(run.goal_wake && Date.parse(run.resume_at) <= Date.now());
  await runner.resumeDueRuns();
  run = getRun("gl1_0_w1");
  assert.strictEqual(run.status, "success");
  assert.strictEqual(sent.sms.length, 0, "the reminder before the goal was skipped");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["paid", "after-goal"]);
  assert.ok(run.steps.some((s) => /Goal met while waiting/.test(s.message)));

  // the goal stopped holding before the worker ran: back to the wait, nothing skipped
  reset();
  putWf(wf({ steps: [wait("w", { amount: 3, unit: "days" }), act("g", "goal_event", { conditions: [{ field: "contact.tags", operator: "has_tag", value: "paid" }] })] }));
  await runner.processEvents([created()], "gl2");
  const original = getRun("gl2_0_w1").resume_at;
  store.set("Contact/c1", { ...store.get("Contact/c1"), tags: ["paid"] });
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_updated", payload: {} }], "gx2");
  store.set("Contact/c1", { ...store.get("Contact/c1"), tags: [] });
  await runner.resumeDueRuns();
  run = getRun("gl2_0_w1");
  assert.strictEqual(run.status, "waiting");
  assert.strictEqual(run.resume_at, original);
});

test("event goals (goal_type) are reached by the event itself while the contact waits", { skip: typeof engine.goalMatches !== "function" }, async () => {
  reset();
  putWf(wf({ steps: [
    wait("w", { amount: 3, unit: "days" }),
    act("g", "goal_event", { goal_type: "tag_added", tag: "booked", conditions: [], if_not_met: "end" }),
    tag("t", "after"),
  ] }));
  await runner.processEvents([created()], "eg1");
  assert.deepStrictEqual(getRun("eg1_0_w1").watch_events, ["tag_added"]);
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "tag_added", payload: { tag: "booked" } }], "egx");
  await runner.resumeDueRuns();
  const run = getRun("eg1_0_w1");
  assert.strictEqual(run.status, "success");
  assert.ok(run.steps.some((s) => s.node_id === "g" && s.message === "Goal achieved."), "the goal step counts as achieved, so if_not_met=end does not end it");
  assert.ok(store.get("Contact/c1").tags.includes("after"));
});

// ---- merge tags + dry run ----

test("{{appointment.*}} merge tags: the contact's next appointment in the account's time zone", async () => {
  reset();
  store.set("Appointment/a1", { sub_account_id: "s1", contact_id: "c1", title: "Demo", start_time: "2027-01-05T15:00:00Z", status: "confirmed", calendar_title: "Sales", meeting_url: "https://meet.example/abc" });
  putWf(wf({ steps: [act("s", "send_sms", { mode: "inline", body: "{{appointment.start_time}} | {{appointment.calendar_name}} | {{appointment.meeting_link}} | {{appointment.status}}" })] }));
  await runner.processEvents([created()], "ap1");
  assert.strictEqual(sent.sms[0].message, "Tue, Jan 5, 2027, 10:00 AM EST | Sales | https://meet.example/abc | confirmed");
});

test("dry run of the new actions sends and writes nothing", async () => {
  reset();
  store.set("CustomValue/cv1", { sub_account_id: "s1", name: "Promo", value: "old" });
  store.set("Offer/o1", { sub_account_id: "s1", name: "Course A" });
  const automation = wf({ steps: [
    act("wa", "send_whatsapp", { mode: "inline", body: "Hi {{first_name}}" }),
    act("uf", "update_contact_field", { field: "city", value: "Pune" }),
    act("cv", "update_custom_value", { custom_value_id: "cv1", value: "new" }),
    act("rr", "assign_user", { mode: "round_robin", users: ["rep", "rep2"] }),
    act("cp", "copy_contact", { sub_account_id: "s2" }),
    act("ai", "ai_generate", { prompt: "Say hi" }),
    act("sl", "slack_message", { webhook_url: "https://hooks.slack.com/services/T/B/x", text: "Lead {{first_name}} - {{ai.output}}" }),
    act("gs", "google_sheets_row", { script_url: "https://script.google.com/macros/s/abc/exec", columns: [{ key: "Name", value: "{{full_name}}" }] }),
    act("otp", "send_otp", { save_to: "custom_fields.otp", channel: "sms", message: "{{otp.code}}" }),
    act("mb", "membership_access", { action: "grant", offer_id: "o1" }),
    act("iv", "send_invoice", { items: [{ name: "A", qty: 1, price: 10 }], channels: { email: true } }),
    act("tk", "create_task", { task_type: "sms", assignee: "rep" }),
    act("nt", "internal_notification", { recipients: ["rep@x.com"], channels: { in_app: true }, subject: "s", body: "b" }),
    act("wh", "custom_webhook", { url: "https://hooks.example/x", body_type: "json", body: "{\"a\": \"{{email}}\"}" }),
    wait("we", { mode: "event", event: "email_opened", amount: 1, unit: "days", on_timeout: "end" }),
    tag("never", "x"),
  ] });
  putWf(automation);
  const snapshot = JSON.stringify([...store.entries()]);
  const plan = await runner.previewWorkflow(automation, { id: "c1", ...store.get("Contact/c1") }, { id: "s1", ...store.get("SubAccount/s1") });
  assert.strictEqual(JSON.stringify([...store.entries()]), snapshot, "nothing written");
  assert.strictEqual(sent.sms.length + sent.email.length + sent.meter.length, 0, "nothing sent");
  const by = Object.fromEntries(plan.map((p) => [p.stepId, p]));
  for (const id of ["wa", "uf", "cv", "rr", "cp", "ai", "sl", "gs", "otp", "mb", "iv", "tk", "nt", "wh"]) assert.strictEqual(by[id].outcome, "would_run", `${id}: ${by[id].detail}`);
  assert.match(by.rr.detail, /Rita Rep/);
  assert.match(by.ai.detail, /not called in a dry run/);
  assert.strictEqual(by.we.outcome, "wait");
  assert.ok(!by.never, "on_timeout=end: the dry run stops at the wait");
});

test("condition data: sub-account time zone, 'is in workflow' ids and the next appointment are loaded only when used", { skip: typeof engine.usesWorkflowMembership !== "function" }, async () => {
  reset();
  store.set("AutomationRun/other", { sub_account_id: "s1", contact_id: "c1", automation_id: "w9", status: "waiting", is_test: false });
  store.set("Appointment/a1", { sub_account_id: "s1", contact_id: "c1", start_time: "2099-01-01T10:00:00Z", status: "confirmed" });
  const plain = await runner.withConditionData({ contact: { id: "c1" } }, "s1", [wf()], { timezone: "America/New_York" });
  assert.strictEqual(plain.timeZone, "America/New_York");
  assert.strictEqual(plain.activeWorkflowIds, undefined, "not loaded when no condition needs it");
  const reads = wf({ steps: [{ id: "ie", kind: "if_else", branches: [{ id: "b", name: "In W9", match: "all", conditions: [{ field: "contact.workflows", operator: "is_in_workflow", value: "w9" }], steps: [tag("yes", "in-w9")] }], else_steps: [] }] });
  const ctx = await runner.withConditionData({ contact: { id: "c1" } }, "s1", [reads], null);
  assert.deepStrictEqual(ctx.activeWorkflowIds, ["w9"]);
  putWf(reads);
  await runner.processEvents([created()], "cd1");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["in-w9"], "the If / Else saw the membership");
  const appt = await runner.withConditionData({ contact: { id: "c1" } }, "s1", [wf({ steps: [act("x", "add_tag", { tag: "t" })], conditions: [{ field: "appointment.status", operator: "equals", value: "confirmed" }] })], null);
  assert.strictEqual(appt.appointment?.id, "a1");
});
