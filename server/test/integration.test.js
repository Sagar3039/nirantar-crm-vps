/**
 * Modules wired together on a real PostgreSQL: workflow SMS / WhatsApp steps through the conversations send path
 * (sender rules, idempotency keys, the message in `activities`), inbound texts and calls from the signed Twilio
 * webhooks starting workflows and stopping runs, deals / form submissions / lead ads as workflow triggers, the form
 * staff notification email, and the single Activity table (migration 102: contact_activities is a view).
 * Twilio and SES are fakes: nothing leaves the machine.
 */
import { test, before, after, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createWorker } from "../src/events/worker.js";
import { lastActivityHandler } from "../src/events/handlers.js";
import { formNotifyHandler, notificationEmail, sendFormNotifications } from "../src/events/formNotify.js";
import { workflowHandlers } from "../src/workflows/handler.js";
import { createRunner } from "../src/workflows/runner.js";
import { workflowServices } from "../src/workflows/services.js";
import { createConversationsContext } from "../src/conversations/context.js";
import { createWorkflowSmsService } from "../src/conversations/workflowSms.js";
import { createSecretBox } from "../src/lib/secretBox.js";
import { twilioSignature } from "../src/conversations/twilio.js";
import * as repo from "../src/conversations/repo.js";

const KEY = "22".repeat(32);
const BASE = "https://crm.test";
const AC = `AC${"7".repeat(32)}`;
const TOKEN = "integration-token";
const MAIN = "+15550001111";
const SECOND = "+15550003333";

const twilio = { sent: [], fail: null, n: 0 };
async function fakeFetch(url, opts = {}) {
  const body = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : {};
  if (url.endsWith("/Messages.json")) {
    if (twilio.fail) return new Response(JSON.stringify(twilio.fail.body), { status: twilio.fail.status, headers: { "content-type": "application/json" } });
    twilio.sent.push(body);
    return new Response(JSON.stringify({ sid: `SM${String(++twilio.n).padStart(32, "0")}`, status: "queued" }), { status: 201, headers: { "content-type": "application/json" } });
  }
  return new Response("{}", { status: 404 });
}
const emails = [];
const fakeEmail = { idempotent: false, async send(m) { emails.push(m); return { id: `EM${emails.length}`, provider: "fake" }; } };

let db;
let app;
let cx;
let worker;
let runner;
const config = { logger: false, streamSecret: "s", corsOrigins: [], credentialsKey: KEY, publicBaseUrl: BASE, twilioFetch: fakeFetch };

before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  cx = createConversationsContext({ pool: db.pool, config });
  const services = workflowServices({ sms: createWorkflowSmsService(cx), email: fakeEmail });
  config.workflowServices = services;
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
  await repo.upsertTwilioCredDoc(db.pool, createSecretBox(KEY), "tcI", {
    sub_account_id: "S1", agency_id: "A1", account_sid: AC, auth_token: TOKEN, default_number: MAIN, assigned_numbers: [MAIN, SECOND], whatsapp_number: MAIN, default_country_code: "1",
  });
  worker = createWorker({ pool: db.pool, handlers: [lastActivityHandler, formNotifyHandler(), ...workflowHandlers()] });
  runner = createRunner({ pool: db.pool, services, owner: "int-runner", leaseMs: 30000 });
});
after(async () => {
  await app?.close();
  await db?.stop();
});
beforeEach(() => { twilio.sent.length = 0; twilio.fail = null; emails.length = 0; });

const call = (method, url, body) => app.inject({ method, url, headers: auth("agencyOwner"), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, body, code = 200) => {
  const r = await call(method, url, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
const q = (sql, vals) => db.pool.query(sql, vals).then((r) => r.rows);
async function pump(rounds = 30) {
  for (let i = 0; i < rounds; i++) {
    let a = 0;
    for (let n; (n = await worker.runOnce()) > 0;) a += n;
    const b = await runner.drainOnce();
    if (!a && !b) return;
  }
}
let seq = 0;
const sid = (p) => `${p}${++seq}`;
const action = (type, cfg = {}) => ({ id: sid("a"), kind: "action", type, config: cfg });
const trig = (type, cfg = {}) => ({ id: sid("t"), type, config: cfg });
async function flow({ name, triggers, steps, settings = {} }) {
  const created = await ok("POST", "/v1/accounts/S1/workflows", { workflow: { name, triggers, steps, settings: { allow_reenrollment: true, ...settings } } }, 201);
  return (await ok("POST", `/v1/accounts/S1/workflows/${created.workflow.id}/publish`, {})).workflow;
}
const unpublish = (wf) => ok("POST", `/v1/accounts/S1/workflows/${wf.id}/unpublish`, {});
const contact = (body) => ok("POST", "/v1/accounts/S1/contacts", body, 201).then((r) => r.contact);
const runsOf = (wf) => q("SELECT * FROM automation_runs WHERE automation_id = $1 ORDER BY created_at, id", [wf.id]);
const inbound = (from, body, to = MAIN) => {
  const params = { AccountSid: AC, From: from, To: to, Body: body, MessageSid: sid("SMin"), NumMedia: "0" };
  return app.inject({
    method: "POST", url: "/webhooks/sms-inbound", payload: new URLSearchParams(params).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSignature(TOKEN, `${BASE}/webhooks/sms-inbound`, params) },
  });
};

describe("workflow SMS through the conversations module", () => {
  test("a send_sms step texts from the assigned number, writes the outbound message to the conversation, once", async () => {
    const wf = await flow({ name: "Hello", triggers: [trig("tag_added", { tag: "hello" })], steps: [action("send_sms", { mode: "inline", body: "Hi {{first_name}}" })] });
    const c = await contact({ first_name: "Asha", phone: "+15551110001", tags: ["hello"] });
    await pump();
    const [run] = await runsOf(wf);
    assert.equal(run.status, "success", JSON.stringify(run.steps));
    assert.equal(twilio.sent.length, 1);
    assert.equal(twilio.sent[0].From, MAIN, "the default number (no conversation number yet)");
    assert.equal(twilio.sent[0].Body, "Hi Asha");
    assert.equal(twilio.sent[0].StatusCallback, `${BASE}/webhooks/sms-status`);
    const msgs = await q("SELECT * FROM activities WHERE contact_id = $1 AND type = 'sms'", [c.id]);
    assert.equal(msgs.length, 1, "one entry: the service records it, the step does not add a second");
    assert.equal(msgs[0].direction, "outbound");
    assert.match(msgs[0].provider_sid, /^SM\d{32}$/);
    assert.equal(msgs[0].data.automated, true);
    assert.equal(msgs[0].data.automation_id, wf.id);
    const conv = (await q("SELECT * FROM conversations WHERE sub_account_id = 'S1' AND conv_key = $1", [c.id]))[0];
    assert.equal(conv.last_message_id, msgs[0].id);
    assert.equal(conv.last_reply_at, null, "a workflow send is not a personal reply");
    const keys = await q("SELECT status, activity_id FROM message_send_keys WHERE sub_account_id = 'S1'");
    assert.ok(keys.some((k) => k.status === "sent" && k.activity_id === msgs[0].id));
    await unpublish(wf);
  });

  test("sender rules: the contact's conversation number while assigned; a step's unassigned From falls back to the default", async () => {
    const sms = createWorkflowSmsService(cx);
    const c = await contact({ first_name: "Conv", phone: "+15551110002" });
    await db.pool.query("UPDATE contacts SET extra = extra || jsonb_build_object('conversation_number', jsonb_build_object('number', $2::text)) WHERE id = $1", [c.id, SECOND]);
    await sms.send({ accountId: "S1", contactId: c.id, to: "+15551110002", message: "a", idempotencyKey: sid("k") });
    assert.equal(twilio.sent.at(-1).From, SECOND);
    await sms.send({ accountId: "S1", contactId: c.id, to: "+15551110002", from: "+15559999999", message: "b", idempotencyKey: sid("k") });
    assert.equal(twilio.sent.at(-1).From, SECOND, "not assigned -> ignored (not refused): the usual choice, here the conversation number");
    await db.pool.query("UPDATE contacts SET extra = extra - 'conversation_number' WHERE id = $1", [c.id]);
    await sms.send({ accountId: 'S1', contactId: c.id, to: '+15551110002', from: '+15559999999', message: 'b2', idempotencyKey: sid('k') });
    assert.equal(twilio.sent.at(-1).From, MAIN, "... else the default");
    await sms.send({ accountId: "S1", contactId: c.id, to: "+15551110002", message: "c", channel: "whatsapp", idempotencyKey: sid("k") });
    assert.equal(twilio.sent.at(-1).From, `whatsapp:${MAIN}`);
    assert.equal(twilio.sent.at(-1).To, "whatsapp:+15551110002");
    const types = (await q("SELECT type FROM activities WHERE contact_id = $1 ORDER BY created_at", [c.id])).map((r) => r.type);
    assert.deepEqual(types, ["sms", "sms", "sms", "whatsapp"]);
  });

  test("idempotency: the same key never texts twice; a key left sending is refused; a failure frees the key; 5xx is retryable", async () => {
    const sms = createWorkflowSmsService(cx);
    const c = await contact({ first_name: "Idem", phone: "+15551110003" });
    const key = sid("run:node:");
    const a = await sms.send({ accountId: "S1", contactId: c.id, to: "+15551110003", message: "once", idempotencyKey: key });
    const b = await sms.send({ accountId: "S1", contactId: c.id, to: "+15551110003", message: "once", idempotencyKey: key });
    assert.equal(twilio.sent.length, 1);
    assert.equal(b.id, a.id);
    assert.equal(b.recorded, true);
    await db.pool.query("INSERT INTO message_send_keys (key, sub_account_id) VALUES ('crashed', 'S1')");
    await assert.rejects(sms.send({ accountId: "S1", contactId: c.id, to: "+15551110003", message: "x", idempotencyKey: "crashed" }), (e) => e.isStepFailure && /interrupted/.test(e.message));
    twilio.fail = { status: 400, body: { code: 21211, message: "Invalid To" } };
    await assert.rejects(sms.send({ accountId: "S1", contactId: c.id, to: "+15551110003", message: "x", idempotencyKey: "bad1" }), (e) => e.isStepFailure === true);
    assert.equal((await q("SELECT count(*)::int n FROM message_send_keys WHERE key = 'bad1'"))[0].n, 0, "freed: a manual retry can send");
    twilio.fail = { status: 503, body: { message: "busy" } };
    await assert.rejects(sms.send({ accountId: "S1", contactId: c.id, to: "+15551110003", message: "x", idempotencyKey: "bad2" }), (e) => e.retryable === true);
    assert.equal(twilio.sent.length, 1);
  });

  test("internal notification texts a team member and leaves no conversation entry", async () => {
    const sms = createWorkflowSmsService(cx);
    const before = (await q("SELECT count(*)::int n FROM activities"))[0].n;
    const r = await sms.send({ accountId: "S1", to: "+15557770001", message: "New lead", internal: true, idempotencyKey: sid("n") });
    assert.equal(r.recorded, false);
    assert.equal(twilio.sent.at(-1).To, "+15557770001");
    assert.equal((await q("SELECT count(*)::int n FROM activities"))[0].n, before);
  });
});

describe("inbound texts and calls as workflow triggers", () => {
  test("a signed inbound text starts 'Customer replied' and stops a run with Stop on response", async () => {
    const stopper = await flow({ name: "Nurture", triggers: [trig("tag_added", { tag: "nurture" })], steps: [action("send_sms", { mode: "inline", body: "Hi" }), { id: sid("w"), kind: "wait", config: { mode: "duration", amount: 3, unit: "days" } }, action("add_tag", { tag: "never" })], settings: { stop_on_response: true } });
    const replied = await flow({ name: "Replied", triggers: [trig("inbound_message_received", { channel: "sms" })], steps: [action("add_tag", { tag: "replied" })] });
    const c = await contact({ first_name: "Rhea", phone: "+15551110004", tags: ["nurture"] });
    await pump();
    assert.equal((await runsOf(stopper))[0].status, "waiting");
    const r = await inbound("+15551110004", "yes interested");
    assert.equal(r.statusCode, 200, r.body);
    await pump();
    assert.equal((await runsOf(stopper))[0].status, "stopped");
    const [rr] = (await runsOf(replied)).filter((x) => x.contact_id === c.id);
    assert.equal(rr?.status, "success");
    assert.equal(rr.trigger_payload.body, "yes interested");
    const row = (await q("SELECT tags, last_activity_type FROM contacts WHERE id = $1", [c.id]))[0];
    assert.ok(row.tags.includes("replied"));
    assert.equal(row.last_activity_type, "sms_inbound");
    await unpublish(stopper);
    await unpublish(replied);
  });

  test("a bad signature is refused (403) and starts nothing", async () => {
    const params = { AccountSid: AC, From: "+15551110005", To: MAIN, Body: "hi", MessageSid: sid("SMbad") };
    const r = await app.inject({ method: "POST", url: "/webhooks/sms-inbound", payload: new URLSearchParams(params).toString(), headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "bogus" } });
    assert.equal(r.statusCode, 403);
    assert.equal((await q("SELECT count(*)::int n FROM activities WHERE provider_sid = $1", [params.MessageSid]))[0].n, 0);
  });

  test("a call finalised as missed starts 'Call missed'", async () => {
    const wf = await flow({ name: "Missed", triggers: [trig("call_missed", {})], steps: [action("add_tag", { tag: "call-back" })] });
    const c = await contact({ first_name: "Caller", phone: "+15551110006" });
    await repo.insertActivity(db.pool, { id: "call_CAint1", sub_account_id: "S1", contact_id: c.id, type: "call", direction: "inbound", status: "ringing", from_number: "+15551110006", to_number: MAIN, provider_sid: "CAint1" });
    await pump();
    await repo.patchActivity(db.pool, "S1", "call_CAint1", { columns: { status: "missed" }, data: { duration_seconds: 0 } });
    await pump();
    assert.equal((await runsOf(wf)).filter((r) => r.contact_id === c.id).length, 1);
    assert.ok((await q("SELECT tags FROM contacts WHERE id = $1", [c.id]))[0].tags.includes("call-back"));
    await unpublish(wf);
  });
});

describe("deals, forms and lead ads as workflow triggers", () => {
  test("a deal moved to another stage enrolls once (the derived outbox rows are not counted twice)", async () => {
    const created = await flow({ name: "DealNew", triggers: [trig("opportunity_created", {})], steps: [action("add_tag", { tag: "deal-new" })] });
    const moved = await flow({ name: "DealMoved", triggers: [trig("opportunity_stage_changed", {})], steps: [action("add_tag", { tag: "deal-moved" })] });
    const won = await flow({ name: "DealWon", triggers: [trig("opportunity_status_changed", { status: "won" })], steps: [action("add_tag", { tag: "deal-won" })] });
    const c = await contact({ first_name: "Dev", phone: "+15551110007" });
    await db.pool.query(`INSERT INTO pipelines (id, sub_account_id, name, is_default, stages) VALUES ('P1', 'S1', 'Sales', true, '[{"id":"s1","name":"New","order":0},{"id":"s2","name":"Won","order":1}]')`);
    await db.pool.query("INSERT INTO deals (id, sub_account_id, pipeline_id, stage_id, stage, title, contact_id) VALUES ('D1', 'S1', 'P1', 's1', 'New', 'Big deal', $1)", [c.id]);
    await pump();
    await db.pool.query("UPDATE deals SET stage_id = 's2', stage = 'Won', status = 'won', owner_id = 'staff', updated_at = now() WHERE id = 'D1'");
    await pump();
    assert.equal((await runsOf(created)).length, 1);
    assert.equal((await runsOf(moved)).length, 1, "deal.updated + deal.stage_changed + deal.status_changed + deal.assigned = one move");
    assert.equal((await runsOf(won)).length, 1);
    const tags = (await q("SELECT tags FROM contacts WHERE id = $1", [c.id]))[0].tags;
    for (const t of ["deal-new", "deal-moved", "deal-won"]) assert.ok(tags.includes(t), t);
    for (const wf of [created, moved, won]) await unpublish(wf);
  });

  test("a form submission starts 'Form submitted' and its staff notification goes out once through the email dispatcher step", async () => {
    const wf = await flow({ name: "FormWF", triggers: [trig("form_submitted", { form_id: "F1" })], steps: [action("add_tag", { tag: "form-lead" })] });
    await db.pool.query(`INSERT INTO forms (id, sub_account_id, name, status, steps, settings) VALUES ('F1', 'S1', 'Contact us', 'published',
      '[{"id":"st1","fields":[{"id":"email","type":"email","label":"Email","map_to":"email"}]}]', '{"notify_emails":["boss@example.test"]}')`);
    const r = await app.inject({ method: "POST", url: "/submitForm", payload: { accountId: "S1", formId: "F1", answers: { email: "visitor@example.test" }, _t: 5000 } });
    assert.equal(r.statusCode, 200, r.body);
    await pump();
    const [run] = await runsOf(wf);
    assert.equal(run?.status, "success");
    assert.equal(emails.length, 0, "the outbox handler only wakes the email dispatcher");
    assert.equal(await sendFormNotifications({ pool: db.pool, email: fakeEmail, appUrl: BASE, env: {} }), 1);
    assert.equal(await sendFormNotifications({ pool: db.pool, email: fakeEmail, appUrl: BASE, env: {} }), 0, "claimed once");
    const sub = (await q("SELECT notification, notification_error FROM form_submissions WHERE form_id = 'F1'"))[0];
    assert.equal(sub.notification, "sent", sub.notification_error);
    assert.equal(emails.length, 1);
    assert.equal(emails[0].to, "boss@example.test");
    assert.equal(emails[0].replyTo, "visitor@example.test");
    assert.match(emails[0].subject, /^New submission: Contact us/);
    assert.match(emails[0].text, /Email: visitor@example\.test/);
    const timeline = await q("SELECT type, direction FROM activities WHERE contact_id = $1", [run.contact_id]);
    assert.ok(timeline.some((a) => a.type === "form_submission"), "the form entry written through the compatibility view is in activities");
    await unpublish(wf);
  });

  test("notification email text escapes what the visitor typed", () => {
    const m = notificationEmail({ formName: "F <b>", rows: [{ label: "Name", value: "<script>x</script>" }] });
    assert.ok(!m.html.includes("<script>"));
    assert.match(m.html, /&lt;script&gt;/);
  });

  test("a saved lead ad starts 'Facebook lead form submitted' with its answers", async () => {
    const wf = await flow({ name: "Leads", triggers: [trig("facebook_lead_form_submitted", { form_id: "LF1" })], steps: [action("add_tag", { tag: "fb-lead" })] });
    const c = await contact({ first_name: "Fb", phone: "+15551110008" });
    await db.pool.query(`INSERT INTO lead_ads_leads (leadgen_id, sub_account_id, page_id, form_id, form_name, platform, status, contact_id, answers)
      VALUES ('L1', 'S1', 'PG1', 'LF1', 'Lead form', 'fb', 'received', $1, '[{"key":"city","label":"City","value":"Pune"}]')`, [c.id]);
    await pump();
    assert.equal((await runsOf(wf)).length, 0, "not before it is saved");
    await db.pool.query("UPDATE lead_ads_leads SET status = 'saved' WHERE leadgen_id = 'L1'");
    await pump();
    const [run] = await runsOf(wf);
    assert.equal(run?.status, "success");
    assert.equal(run.trigger_payload.answers.city, "Pune");
    await unpublish(wf);
  });
});

describe("one Activity table", () => {
  test("contact page notes live in activities and show in the conversation; the old table name is a writable view", async () => {
    const c = await contact({ first_name: "Notes", phone: "+15551110009" });
    const n = await ok("POST", `/v1/accounts/S1/contacts/${c.id}/notes`, { body: "Called, will buy" }, 201);
    assert.equal(n.activity.body, "Called, will buy");
    assert.equal(n.activity.created_by, "agencyOwner");
    const row = (await q("SELECT type, direction, sender_id FROM activities WHERE id = $1", [n.activity.id]))[0];
    assert.deepEqual(row, { type: "note", direction: "internal", sender_id: "agencyOwner" });
    const thread = await ok("GET", `/v1/accounts/S1/conversations/${c.id}/messages`);
    assert.ok(thread.messages.some((m) => m.id === n.activity.id));
    await db.pool.query("INSERT INTO contact_activities (id, sub_account_id, contact_id, type, body, data, created_by) VALUES ('viaView', 'S1', $1, 'task', 'Follow up', '{\"status\":\"pending\"}', 'u9')", [c.id]);
    const list = (await ok("GET", `/v1/accounts/S1/contacts/${c.id}/activities`)).activities;
    assert.deepEqual(list.map((a) => a.id).sort(), [n.activity.id, "viaView"].sort());
    assert.equal(list.find((a) => a.id === "viaView").created_by, "u9");
    const edited = await ok("PATCH", `/v1/accounts/S1/contacts/${c.id}/notes/${n.activity.id}`, { body: "Bought" });
    assert.equal(edited.activity.body, "Bought");
    await ok("DELETE", `/v1/accounts/S1/contacts/${c.id}/notes/${n.activity.id}`);
    assert.equal((await q("SELECT count(*)::int n FROM activities WHERE id = $1", [n.activity.id]))[0].n, 0);
    const outbox = await q("SELECT DISTINCT topic FROM outbox WHERE entity_id = 'viaView'");
    assert.deepEqual(outbox.map((o) => o.topic), ["message.created"]);
    assert.equal((await q("SELECT relkind FROM pg_class WHERE relname = 'contact_activities'"))[0].relkind, "v");
  });

  test("notes (a workflow's or a person's) are not the contact's last activity; a text is", async () => {
    const c = await contact({ first_name: "Last" });
    await repo.insertActivity(db.pool, { sub_account_id: "S1", contact_id: c.id, type: "note", direction: "internal", body: "wf", data: { automated: true, automation_id: "W" } });
    await pump();
    assert.equal((await q("SELECT last_activity_type FROM contacts WHERE id = $1", [c.id]))[0].last_activity_type, null);
    await ok("POST", `/v1/accounts/S1/contacts/${c.id}/notes`, { body: "person" }, 201);
    await pump();
    assert.equal((await q("SELECT last_activity_type FROM contacts WHERE id = $1", [c.id]))[0].last_activity_type, null);
    await repo.insertActivity(db.pool, { sub_account_id: "S1", contact_id: c.id, type: "sms", direction: "outbound", status: "sent", body: "hi" });
    await pump();
    assert.equal((await q("SELECT last_activity_type FROM contacts WHERE id = $1", [c.id]))[0].last_activity_type, "sms_outbound");
  });
});

describe("staging guard", () => {
  test("AUTOMATED_SENDS=off: workflow texts and emails fail clearly, scheduled messages are not sent", async () => {
    const env = { AUTOMATED_SENDS: "off" };
    const s = workflowServices({ sms: createWorkflowSmsService(cx), email: fakeEmail }, env);
    await assert.rejects(s.sms.send({ accountId: "S1", to: "+15551110010", message: "x" }), (e) => e.isStepFailure && /turned off/.test(e.message));
    await assert.rejects(s.email.send({ to: "a@example.test", subject: "x", text: "x" }), (e) => e.isStepFailure);
    assert.equal(twilio.sent.length, 0);
    const { createScheduledRunner } = await import("../src/conversations/scheduler.js");
    const r = await createScheduledRunner({ cx, env }).runOnce();
    assert.equal(r.off, true);
  });
});
