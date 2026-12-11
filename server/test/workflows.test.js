/**
 * The workflow engine on a real PostgreSQL: triggers from the outbox, enrolment dedupe / locks, waits and resumes,
 * conditions, every action (external services faked), retries, crash recovery, test runs, the inbound webhook,
 * date reminders, staff notifications and the API the builder uses.
 */
import { test, before, after, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { upsertUserDoc } from "../src/repo/tenancy.js";
import { buildApp } from "../src/app.js";
import { createWorker } from "../src/events/worker.js";
import { workflowHandlers, eventKeyOf } from "../src/workflows/handler.js";
import { createRunner } from "../src/workflows/runner.js";
import { runDateReminders, workflowHousekeeping } from "../src/workflows/scheduler.js";
import { workflowServices } from "../src/workflows/services.js";
import { eventsFromOutbox, genericDoc } from "../src/workflows/sources.js";
import { signingKey, signRequest } from "../src/workflows/ses.js";
import { normalizePhone, contactFromPayload } from "../src/workflows/webhook.js";
import { finalStatus, logStep } from "../src/workflows/model.js";
import { engine } from "../src/workflows/engine.js";

/* ---- fakes for the services outside PostgreSQL ------------------------------------------------------------------ */

function fakes() {
  const f = {
    sms: [], email: [], http: [],
    smsFail: null, emailFail: null, httpAnswer: { status: 200, headers: { "content-type": "application/json" }, text: '{"data":{"score":"42"}}' },
    smsIdempotent: false,
  };
  f.services = workflowServices({
    sms: {
      get idempotent() { return f.smsIdempotent; },
      async send(m) {
        if (f.smsFail) { const e = f.smsFail(m); if (e) throw e; }
        f.sms.push(m);
        return { id: `SM${f.sms.length}`, to: m.to, from: "+15550000000", status: "sent", provider: "fake" };
      },
    },
    email: {
      idempotent: false,
      async send(m) {
        if (f.emailFail) { const e = f.emailFail(m); if (e) throw e; }
        f.email.push(m);
        return { id: `EM${f.email.length}`, from: "no-reply@example.test", provider: "fake" };
      },
    },
    http: { async request(r) { f.http.push(r); return f.httpAnswer; } },
    templates: { async get(kind, id, accountId) { return id === "tpl1" ? { id, sub_account_id: accountId, body: "Template hi {{first_name}}", subject: "T {{first_name}}", name: "T" } : null; } },
  });
  return f;
}

let db;
let app;
let worker;
let runner;
let F;
const config = { logger: false, streamSecret: "test-secret", corsOrigins: [], publicApiUrl: "https://api.example.test/api" };

before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  // Team members with emails / phones (assignments, notifications).
  await upsertUserDoc(db.pool, "staff", { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], email: "staff@example.test", first_name: "Sam", last_name: "Staff", phone_number: "+919800000001" });
  await upsertUserDoc(db.pool, "staff2", { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], email: "staff2@example.test", first_name: "Tara" });
  await upsertUserDoc(db.pool, "viewer", { status: "active", role: "viewer", agency_id: "A1", assigned_subaccounts: ["S1"], email: "viewer@example.test" });
  F = fakes();
  config.workflowServices = F.services;
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
  worker = createWorker({ pool: db.pool, handlers: workflowHandlers() });
  runner = createRunner({ pool: db.pool, services: F.services, owner: "test-runner", leaseMs: 30000, log: (m) => { if (process.env.WF_DEBUG) console.log("[runner]", m); } });
});
after(async () => {
  await app?.close();
  await db?.stop();
});
beforeEach(() => {
  F.sms.length = 0; F.email.length = 0; F.http.length = 0; F.smsFail = null; F.emailFail = null; F.smsIdempotent = false;
});

const call = (method, url, uid = "agencyOwner", body) => app.inject({ method, url, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, body, uid = "agencyOwner", code = 200) => {
  const r = await call(method, url, uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
const q = (sql, vals) => db.pool.query(sql, vals).then((r) => r.rows);

/** Outbox -> handlers, then due runs, until nothing moves. */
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
const action = (type, config = {}, extra = {}) => ({ id: sid("a"), kind: "action", type, config, ...extra });
const wait = (config) => ({ id: sid("w"), kind: "wait", config });

/** Creates and publishes a workflow. */
async function flow({ name = "WF", triggers, steps, settings = {}, account = "S1", publish = true }) {
  const created = await ok("POST", `/v1/accounts/${account}/workflows`, { workflow: { name, triggers, steps, settings: { allow_reenrollment: true, ...settings } } }, "agencyOwner", 201);
  if (!publish) return created.workflow;
  const p = await ok("POST", `/v1/accounts/${account}/workflows/${created.workflow.id}/publish`, {});
  return p.workflow;
}
const unpublish = (wf) => ok("POST", `/v1/accounts/S1/workflows/${wf.id}/unpublish`, {});
const trig = (type, config = {}) => ({ id: sid("t"), type, config });
const contact = (body, account = "S1") => ok("POST", `/v1/accounts/${account}/contacts`, body, "agencyOwner", 201).then((r) => r.contact);
const runsOf = (wf) => q("SELECT * FROM automation_runs WHERE automation_id = $1 ORDER BY created_at, id", [wf.id]);
const contactRow = (id) => q("SELECT * FROM contacts WHERE id = $1", [id]).then((r) => r[0]);
const patchContact = (id, body) => ok("PATCH", `/v1/accounts/S1/contacts/${id}`, body);
const dueNow = (runId) => db.pool.query("UPDATE automation_runs SET resume_at = now() - interval '1 second' WHERE id = $1", [runId]);
const automationRow = (wf) => q("SELECT * FROM automations WHERE id = $1", [wf.id]).then((r) => r[0]);

/* ---- pure pieces ------------------------------------------------------------------------------------------------ */

describe("pure pieces", () => {
  test("SES SigV4 signing key matches the AWS documentation example", () => {
    const key = signingKey("wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", "20120215", "us-east-1", "iam");
    assert.equal(key.toString("hex"), "f4780e2d9f65fa895f9c67b32ce1baf0b0d8a43505a000a1a9e090d414db404d");
  });
  test("SES request is signed with the credential scope and the session token", () => {
    const h = signRequest({ method: "POST", url: "https://email.ap-southeast-2.amazonaws.com/v2/email/outbound-emails", body: "{}", region: "ap-southeast-2", service: "ses",
      credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret", sessionToken: "tok" }, now: new Date("2026-11-29T10:00:00Z") });
    assert.equal(h["x-amz-date"], "20261129T100000Z");
    assert.equal(h["x-amz-security-token"], "tok");
    assert.match(h.authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261129\/ap-southeast-2\/ses\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/);
  });
  test("webhook payload -> contact fields, phone normalisation", () => {
    assert.deepEqual(contactFromPayload({ name: "Asha Rao", email: "A@X.test", tags: "a, b" }), { first_name: "Asha", last_name: "Rao", email: "a@x.test", phone: "", company: "", source: "", tags: ["a", "b"] });
    assert.equal(normalizePhone("98765 43210"), "+919876543210");
    assert.equal(normalizePhone("+1 (555) 123-4567"), "+15551234567");
    assert.equal(normalizePhone("12"), "");
  });
  test("outbox rows -> engine events: workflow writes carry the hop count, deletes are not triggers", () => {
    const row = { id: "c1", sub_account_id: "S1", first_name: "A", tags: ["x"], custom_fields: {}, dnd_settings: {}, address: {}, extra: {} };
    const created = eventsFromOutbox({ id: 7, topic: "contact.created", entity_type: "contact", entity_id: "c1", after: row, actor: { type: "user", id: "u" } });
    assert.deepEqual(created.map((e) => e.type), ["contact_created", "tag_added"]);
    const byWf = eventsFromOutbox({ id: 8, topic: "contact.updated", entity_type: "contact", entity_id: "c1", before: row, after: { ...row, tags: ["x", "y"] }, actor: { type: "workflow", id: "wfA", run_id: "r1", hops: 2 } });
    assert.equal(byWf[0].sourceAutomationId, "wfA");
    assert.equal(byWf[0].hops, 2);
    assert.deepEqual(eventsFromOutbox({ id: 9, topic: "contact.updated", entity_type: "contact", entity_id: "c1", before: row, after: { ...row, tags: ["z"] }, actor: { type: "workflow", id: "wfA", hops: 5 } }), [], "hop limit");
    assert.deepEqual(eventsFromOutbox({ id: 10, topic: "contact.deleted", entity_type: "contact", entity_id: "c1", before: row, after: { ...row, deleted_at: "x" } }), []);
    assert.equal(genericDoc({ id: "d", data: { stage: "Won" }, created_at: new Date("2026-01-01T00:00:00Z") }).created_date, "2026-01-01T00:00:00.000Z");
    assert.equal(eventKeyOf({ id: 3, topic: "workflow.event", after: { key: "grant 1" } }), "ev_grant_1");
  });
  test("run log helpers keep Firebase's status rules", () => {
    const steps = [];
    logStep(steps, { status: "success" });
    logStep(steps, { status: "failed", superseded: true });
    assert.equal(finalStatus(steps), "success");
    logStep(steps, { status: "failed" });
    assert.equal(finalStatus(steps), "partial");
    assert.deepEqual(steps.map((s) => s.index), [0, 1, 2]);
  });
});

/* ---- API ------------------------------------------------------------------------------------------------------- */

describe("workflow API", () => {
  test("create, read, autosave with conflict check, publish (compiles, keeps a version), unpublish, delete, restore", async () => {
    const created = await ok("POST", "/v1/accounts/S1/workflows", { workflow: { name: "Welcome", triggers: [trig("contact_created")], steps: [], owner_uid: "someoneElse", enrolled_total: 99 } }, "agencyOwner", 201);
    const wf = created.workflow;
    assert.equal(wf.owner_uid, "agencyOwner", "the creator owns it");
    assert.equal(wf.enrolled_total, 0, "counters are server-kept");
    assert.equal(wf.status, "draft");
    const r1 = await call("POST", `/v1/accounts/S1/workflows/${wf.id}/publish`, "agencyOwner", {});
    assert.equal(r1.statusCode, 400, "no steps -> cannot publish");
    const saved = await ok("PATCH", `/v1/accounts/S1/workflows/${wf.id}`, { patch: { steps: [action("add_tag", { tag: "new" })], notes: [{ text: "n" }] }, expected_updated_at: wf.updated_at });
    const stale = await call("PATCH", `/v1/accounts/S1/workflows/${wf.id}`, "staff", { patch: { name: "x" }, expected_updated_at: wf.updated_at });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().remote.id, wf.id);
    const pub = await ok("POST", `/v1/accounts/S1/workflows/${wf.id}/publish`, { expected_updated_at: saved.workflow.updated_at });
    assert.equal(pub.workflow.status, "active");
    assert.deepEqual(pub.workflow.trigger_types, ["contact_created"]);
    // A draft of the published workflow, then "publish changes".
    await ok("PATCH", `/v1/accounts/S1/workflows/${wf.id}`, { patch: { draft: { steps: [action("add_tag", { tag: "newer" })] } } });
    const again = await ok("POST", `/v1/accounts/S1/workflows/${wf.id}/publish`, {});
    assert.equal(again.workflow.steps[0].config.tag, "newer");
    assert.equal(again.workflow.draft, undefined);
    const versions = await ok("GET", `/v1/accounts/S1/workflows/${wf.id}/versions`);
    assert.deepEqual(versions.versions.map((v) => v.label).sort(), ["Published", "Published changes"]);
    await ok("POST", `/v1/accounts/S1/workflows/${wf.id}/versions`, { label: "Mine" }, "agencyOwner", 201);
    assert.equal((await ok("POST", `/v1/accounts/S1/workflows/${wf.id}/unpublish`, {})).workflow.status, "draft");
    await ok("DELETE", `/v1/accounts/S1/workflows/${wf.id}`);
    assert.equal((await ok("GET", "/v1/accounts/S1/workflows")).workflows.some((w) => w.id === wf.id), false);
    assert.equal((await ok("GET", "/v1/accounts/S1/workflows?deleted=1")).workflows.some((w) => w.id === wf.id), true);
    await ok("POST", `/v1/accounts/S1/workflows/${wf.id}/restore`, {});
    assert.equal((await ok("GET", `/v1/accounts/S1/workflows/${wf.id}`)).workflow.deleted_at, undefined);
  });

  test("permissions: viewers read only, other sub-accounts see nothing, delete needs the explicit grant, live edits need publish", async () => {
    const wf = await flow({ name: "Perm", triggers: [trig("contact_created")], steps: [action("add_tag", { tag: "p" })] });
    assert.equal((await call("GET", `/v1/accounts/S1/workflows/${wf.id}`, "viewer")).statusCode, 200);
    assert.equal((await call("PATCH", `/v1/accounts/S1/workflows/${wf.id}`, "viewer", { patch: { name: "x" } })).statusCode, 403);
    assert.equal((await call("GET", `/v1/accounts/S1/workflows/${wf.id}`, "outsider")).statusCode, 403);
    assert.equal((await call("GET", `/v1/accounts/S2/workflows/${wf.id}`, "otherOwner")).statusCode, 404);
    assert.equal((await call("DELETE", `/v1/accounts/S1/workflows/${wf.id}`, "staff")).statusCode, 403, "delete_workflows must be granted");
    assert.equal((await call("PATCH", `/v1/accounts/S1/workflows/${wf.id}`, "staff", { patch: { name: "Renamed" } })).statusCode, 200, "staff may rename");
    assert.equal((await call("POST", `/v1/accounts/S1/workflows/${wf.id}/owner`, "staff", { newOwnerUid: "staff" })).statusCode, 403, "owner transfer: admins only");
    const t = await ok("POST", `/v1/accounts/S1/workflows/${wf.id}/owner`, { newOwnerUid: "staff" });
    assert.equal(t.owner_uid, "staff");
    assert.equal((await call("POST", `/v1/accounts/S1/workflows/${wf.id}/owner`, "agencyOwner", { newOwnerUid: "viewer" })).statusCode, 400);
    await unpublish(wf);
  });
  test("list names the creator when they are not on the sub-account team (platform / agency admin), not 'Former team member'", async () => {
    await upsertUserDoc(db.pool, "platform", { status: "active", role: "platform_admin", display_name: "Pat Platform", email: "pat@example.test" });
    const made = await ok("POST", "/v1/accounts/S1/workflows", { workflow: { name: "Made by platform", triggers: [], steps: [] } }, "platform", 201);
    const list = await ok("GET", "/v1/accounts/S1/workflows", undefined, "viewer");
    const row = list.workflows.find((w) => w.id === made.workflow.id);
    assert.equal(row.owner_uid, "platform");
    assert.equal(row.owner_name, "Pat Platform");
    assert.equal((await automationRow(made.workflow)).doc.owner_name, undefined, "the name is added to the answer, not stored");
  });
});

/* ---- triggers from the outbox ----------------------------------------------------------------------------------- */

describe("triggers and actions", () => {
  test("contact created -> tag + SMS + email; history, counters, conversation entries", async () => {
    const wf = await flow({
      name: "New lead",
      triggers: [trig("contact_created")],
      steps: [action("add_tag", { tag: "welcomed" }), action("send_sms", { mode: "inline", body: "Hi {{first_name}}!" }), action("send_email", { mode: "inline", subject: "Welcome {{first_name}}", body: "Hello {{contact.first_name}}" })],
    });
    const c = await contact({ first_name: "Asha", phone: "+919876543210", email: "asha@example.test" });
    await pump();
    const [run] = await runsOf(wf);
    assert.equal(run.status, "success", JSON.stringify(run.steps));
    assert.deepEqual(run.steps.map((s) => s.message), ['Tag "welcomed" added.', "SMS sent to +919876543210.", 'Email "Welcome Asha" sent to asha@example.test from no-reply@example.test.']);
    assert.deepEqual((await contactRow(c.id)).tags, ["welcomed"]);
    assert.equal(F.sms[0].message, "Hi Asha!");
    assert.equal(F.sms[0].idempotencyKey, `${run.id}:${wf.steps[1].id}:2`);
    assert.equal(F.email[0].text, "Hello Asha");
    const acts = await q("SELECT type, data FROM activities WHERE contact_id = $1 ORDER BY created_at", [c.id]);
    assert.deepEqual(acts.map((a) => a.type).sort(), ["email", "sms"]);
    assert.equal(acts[0].data.automation_run_id, run.id);
    const a = await automationRow(wf);
    assert.deepEqual([a.enrolled_total, a.enrolled_active, a.run_count, a.completed_count, a.last_run_status], [1, 0, 1, 1, "success"]);
    const sends = await q("SELECT status FROM automation_step_sends WHERE run_id = $1", [run.id]);
    assert.deepEqual(sends.map((s) => s.status), ["sent", "sent"]);
    await unpublish(wf);
  });

  test("a workflow's own write never re-triggers it; ping-pong between two workflows stops at the hop limit", async () => {
    const self = await flow({ name: "Self", triggers: [trig("tag_added", { tag: "loop-self" })], steps: [action("remove_tag", { tag: "loop-self" }), action("add_tag", { tag: "loop-self" })] });
    const c1 = await contact({ first_name: "Self" });
    await patchContact(c1.id, { tags: ["loop-self"] });
    await pump();
    assert.equal((await runsOf(self)).length, 1, "its own tag write did not enroll it again");

    const a = await flow({ name: "Ping", triggers: [trig("tag_added", { tag: "ping" })], steps: [action("remove_tag", { tag: "pong" }), action("add_tag", { tag: "pong" })] });
    const b = await flow({ name: "Pong", triggers: [trig("tag_added", { tag: "pong" })], steps: [action("remove_tag", { tag: "ping" }), action("add_tag", { tag: "ping" })] });
    const c2 = await contact({ first_name: "Ping" });
    await patchContact(c2.id, { tags: ["ping"] });
    await pump(60);
    const total = (await runsOf(a)).length + (await runsOf(b)).length;
    assert.ok(total >= 2 && total <= 6, `chain stopped (runs: ${total})`);
    await unpublish(a);
    await unpublish(b);
    await unpublish(self);
  });

  test("trigger filters and workflow conditions; tag trigger on create; no enrolment for unmatched", async () => {
    const wf = await flow({
      name: "VIP", triggers: [{ ...trig("tag_added", { tag: "VIP" }), conditions: [{ field: "contact.status", operator: "equals", value: "customer" }] }],
      steps: [action("add_note", { body: "VIP {{first_name}}" })],
    });
    const yes = await contact({ first_name: "Yes", status: "customer", tags: ["vip"] });
    const no = await contact({ first_name: "No", status: "lead", tags: ["VIP"] });
    const other = await contact({ first_name: "Other", status: "customer", tags: ["Gold"] });
    await pump();
    const runs = await runsOf(wf);
    assert.deepEqual(runs.map((r) => r.contact_id), [yes.id]);
    const notes = await q("SELECT body FROM contact_activities WHERE contact_id = $1 AND type = 'note'", [yes.id]);
    assert.deepEqual(notes.map((n) => n.body), ["VIP Yes"]);
    assert.equal((await q("SELECT 1 FROM automation_runs WHERE contact_id = ANY ($1)", [[no.id, other.id]])).length, 0);
    await unpublish(wf);
  });

  test("if / else on contact data and on the result of the last wait", async () => {
    const wf = await flow({
      name: "Branch", triggers: [trig("tag_added", { tag: "branch" })],
      steps: [{
        id: sid("if"), kind: "if_else", name: "Customer?",
        branches: [{ id: "b1", name: "Customer", conditions: [{ field: "contact.status", operator: "equals", value: "customer" }], steps: [action("add_tag", { tag: "is-customer" })] }],
        else_steps: [action("add_tag", { tag: "is-lead" })],
      }],
    });
    const c1 = await contact({ first_name: "C", status: "customer", tags: ["branch"] });
    const c2 = await contact({ first_name: "L", status: "lead", tags: ["branch"] });
    await pump();
    assert.ok((await contactRow(c1.id)).tags.includes("is-customer"));
    assert.ok((await contactRow(c2.id)).tags.includes("is-lead"));
    const [r1] = await q("SELECT steps FROM automation_runs WHERE contact_id = $1", [c1.id]);
    assert.equal(r1.steps[0].message, 'Took branch "Customer".');
    await unpublish(wf);
  });

  test("dedupe: a redelivered outbox event and a second matching event enroll once; re-entry off blocks a second run", async () => {
    const wf = await flow({ name: "Once", triggers: [trig("tag_added")], steps: [wait({ mode: "duration", amount: 1, unit: "days" })], settings: { allow_reenrollment: false } });
    const c = await contact({ first_name: "Dup", tags: ["a", "b"] }); // two tag_added events in one write
    await pump();
    assert.equal((await runsOf(wf)).length, 1);
    // Redeliver every outbox row of this contact (as if the worker crashed before recording the delivery).
    await db.pool.query("DELETE FROM outbox_deliveries WHERE event_id IN (SELECT id FROM outbox WHERE entity_id = $1)", [c.id]);
    await db.pool.query("UPDATE outbox SET processed_at = NULL WHERE entity_id = $1", [c.id]);
    await pump();
    assert.equal((await runsOf(wf)).length, 1, "deterministic run ids");
    await patchContact(c.id, { tags: ["a", "b", "c"] });
    await pump();
    assert.equal((await runsOf(wf)).length, 1, "the contact is waiting in it (enrollment lock)");
    const [run] = await runsOf(wf);
    await db.pool.query("UPDATE automation_runs SET status = 'success', resume_at = NULL WHERE id = $1", [run.id]);
    await patchContact(c.id, { tags: ["a", "b", "c", "d"] });
    await pump();
    assert.equal((await runsOf(wf)).length, 1, "allow re-entry off");
    await unpublish(wf);
  });

  test("Wait (duration) parks the run; it resumes when due and finishes; unpublished meanwhile -> stopped", async () => {
    const wf = await flow({ name: "Wait", triggers: [trig("tag_added", { tag: "wait" })], steps: [wait({ mode: "duration", amount: 2, unit: "hours" }), action("add_tag", { tag: "waited" })] });
    const c = await contact({ first_name: "W", tags: ["wait"] });
    await pump();
    let [run] = await runsOf(wf);
    assert.equal(run.status, "waiting");
    assert.ok(run.resume_at > new Date(Date.now() + 3600000));
    assert.equal(run.current_node_id, wf.steps[1].id);
    await dueNow(run.id);
    await pump();
    [run] = await runsOf(wf);
    assert.equal(run.status, "success");
    assert.ok((await contactRow(c.id)).tags.includes("waited"));

    const c2 = await contact({ first_name: "W2", tags: ["wait"] });
    await pump();
    await unpublish(wf);
    const [r2] = await q("SELECT id FROM automation_runs WHERE contact_id = $1", [c2.id]);
    await dueNow(r2.id);
    await pump();
    const [s2] = await q("SELECT status, steps FROM automation_runs WHERE id = $1", [r2.id]);
    assert.equal(s2.status, "stopped");
    assert.equal(s2.steps.at(-1).message, "Workflow is no longer published - enrollment stopped.");
  });

  test("Wait for reply: an inbound message wakes it (last wait result = replied); a timeout continues with timeout", async () => {
    const wf = await flow({
      name: "Reply", triggers: [trig("tag_added", { tag: "reply" })],
      steps: [wait({ mode: "reply", amount: 1, unit: "days" }), {
        id: sid("if"), kind: "if_else", branches: [{ id: "r", name: "Replied", conditions: [{ field: "workflow.last_wait_result", operator: "equals", value: "replied" }], steps: [action("add_tag", { tag: "answered" })] }],
        else_steps: [action("add_tag", { tag: "silent" })],
      }],
    });
    const c1 = await contact({ first_name: "R1", tags: ["reply"] });
    const c2 = await contact({ first_name: "R2", tags: ["reply"] });
    await pump();
    await ok("POST", `/v1/accounts/S1/contacts/${c1.id}/notes`, { body: "not a reply" }, "agencyOwner", 201).catch(() => null);
    // The conversations module writes inbound messages; here an Activity row with the same shape.
    await db.pool.query("INSERT INTO activities (id, sub_account_id, contact_id, type, direction, body) VALUES ('in1', 'S1', $1, 'sms', 'inbound', 'yes please')", [c1.id]);
    await pump();
    const [r1] = await q("SELECT * FROM automation_runs WHERE contact_id = $1 AND automation_id = $2", [c1.id, wf.id]);
    assert.equal(r1.status, "success", JSON.stringify(r1.steps));
    assert.ok((await contactRow(c1.id)).tags.includes("answered"));
    const [r2] = await q("SELECT * FROM automation_runs WHERE contact_id = $1 AND automation_id = $2", [c2.id, wf.id]);
    assert.equal(r2.status, "waiting");
    await dueNow(r2.id);
    await pump();
    assert.ok((await contactRow(c2.id)).tags.includes("silent"));
    const [d2] = await q("SELECT steps FROM automation_runs WHERE id = $1", [r2.id]);
    assert.ok(d2.steps.some((s) => s.message === "No reply before the timeout - continuing."));
    await unpublish(wf);
  });

  test("Stop on response removes a run that messaged the contact", async () => {
    const wf = await flow({ name: "Stop", triggers: [trig("tag_added", { tag: "stopme" })], steps: [action("send_sms", { mode: "inline", body: "Hi" }), wait({ mode: "duration", amount: 3, unit: "days" }), action("add_tag", { tag: "never" })], settings: { stop_on_response: true } });
    const c = await contact({ first_name: "S", phone: "+919811111111", tags: ["stopme"] });
    await pump();
    await db.pool.query("INSERT INTO activities (id, sub_account_id, contact_id, type, direction, body) VALUES ('in2', 'S1', $1, 'sms', 'inbound', 'who is this')", [c.id]);
    await pump();
    const [run] = await runsOf(wf);
    assert.equal(run.status, "stopped");
    assert.equal(run.steps.at(-1).message, "Contact replied - removed from the workflow (Stop on response).");
    assert.equal((await automationRow(wf)).stopped_count, 1);
    await unpublish(wf);
  });

  test("Wait until event (tag added) ends early when the tag arrives; the timeout can end the workflow", async () => {
    const wf = await flow({ name: "Event", triggers: [trig("tag_added", { tag: "ev" })], steps: [wait({ mode: "event", event: "tag_added", tag: "paid", amount: 2, unit: "days", on_timeout: "end" }), action("add_tag", { tag: "after-paid" })] });
    const c1 = await contact({ first_name: "E1", tags: ["ev"] });
    const c2 = await contact({ first_name: "E2", tags: ["ev"] });
    await pump();
    assert.equal((await q("SELECT watch_events FROM automation_runs WHERE contact_id = $1", [c1.id]))[0].watch_events.includes("tag_added"), true);
    await patchContact(c1.id, { tags: ["ev", "Paid"] });
    await pump();
    assert.ok((await contactRow(c1.id)).tags.includes("after-paid"));
    const [r2] = await q("SELECT id FROM automation_runs WHERE contact_id = $1", [c2.id]);
    await dueNow(r2.id);
    await pump();
    const [d2] = await q("SELECT status, steps FROM automation_runs WHERE id = $1", [r2.id]);
    assert.equal(d2.status, "success", "the timeout's log line counts, as in Firebase finalStatus");
    assert.equal(d2.steps.at(-1).message, 'The tag "paid" was not added before the timeout - workflow ended.');
    assert.ok(!(await contactRow(c2.id)).tags.includes("after-paid"));
    await unpublish(wf);
  });

  test("Wait until a date (event_time on a contact field) and go-to with its loop guard", async () => {
    const future = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    const wf = await flow({ name: "Date", triggers: [trig("tag_added", { tag: "dt" })], steps: [wait({ mode: "event_time", anchor: "contact_field", field: "date_of_birth", direction: "before", amount: 1, unit: "days" })] });
    const c = await contact({ first_name: "D", date_of_birth: future, tags: ["dt"] });
    await pump();
    const [run] = await runsOf(wf);
    assert.equal(run.status, "waiting");
    assert.match(run.steps[0].message, /^Waiting until .* \(1 days before the contact's date_of_birth\)\.$/);
    await unpublish(wf);

    const g1 = sid("g");
    const loop = await flow({ name: "Loop", triggers: [trig("tag_added", { tag: "loop" })], steps: [{ id: g1, kind: "action", type: "add_note", config: { body: "n" } }, { id: sid("goto"), kind: "go_to", config: { target_step_id: g1 } }] });
    await contact({ first_name: "G", tags: ["loop"] });
    await pump();
    const [lr] = await runsOf(loop);
    assert.equal(lr.status, "failed");
    assert.equal(lr.steps.at(-1).message, "Go To was used more than 10 times - workflow stopped to avoid an endless loop.");
    await unpublish(loop);
  });

  test("contact actions: update field, assign (round robin), remove assignee, DND, task, formatter, goal, end workflow", async () => {
    const wf = await flow({
      name: "Contact actions", triggers: [trig("tag_added", { tag: "ca" })],
      steps: [
        action("update_contact_field", { field: "job_title", value: "Head of {{first_name}}" }),
        action("update_contact_field", { field: "custom_fields.score", value: "10" }),
        action("assign_user", { mode: "round_robin", users: ["staff", "staff2"] }),
        action("set_dnd", { channel: "sms", enabled: true }),
        action("create_task", { title: "Call {{first_name}}", assignee: "contact_owner", due_amount: 2, due_unit: "days" }),
        action("formatter", { operation: "number_add", input: "{{custom_fields.score}}", operand: "5", output_field: "custom_fields.score" }),
        action("goal_event", { conditions: [{ field: "contact.job_title", operator: "contains", value: "Head" }] }),
        action("remove_assigned_user"),
        action("end_workflow"),
        action("add_tag", { tag: "unreachable" }),
      ],
    });
    const c1 = await contact({ first_name: "Ana", tags: ["ca"] });
    const c2 = await contact({ first_name: "Ben", tags: ["ca"] });
    await pump();
    const runs = await runsOf(wf);
    assert.deepEqual(runs.map((r) => r.status), ["success", "success"], JSON.stringify(runs.map((r) => r.steps.filter((s) => s.status !== "success"))));
    const r1 = runs.find((r) => r.contact_id === c1.id);
    const msgs = r1.steps.map((s) => s.message);
    assert.equal(msgs[0], '"job_title" set to "Head of Ana".');
    assert.match(msgs[2], /^Assigned to (Sam Staff|Tara) \(round robin\)\.$/);
    assert.equal(msgs[3], 'DND "sms" turned on.');
    assert.match(msgs[4], /^Task "Call Ana" created \(due \d{4}-\d{2}-\d{2}\) for (Sam Staff|Tara)\.$/);
    assert.equal(msgs[6], "Goal achieved.");
    assert.equal(msgs.at(-1), "Workflow ended for this contact.");
    const rows = [await contactRow(c1.id), await contactRow(c2.id)];
    assert.equal(rows[0].job_title, "Head of Ana");
    assert.equal(rows[0].dnd_settings.sms, true);
    assert.equal(rows[0].custom_fields.score, "15");
    assert.equal(rows[0].assigned_to, null);
    assert.ok(!rows[0].tags.includes("unreachable"));
    const assignees = runs.map((r) => r.steps[2].message.includes("Sam") ? "staff" : "staff2").sort();
    assert.deepEqual(assignees, ["staff", "staff2"], "round robin alternates");
    assert.ok(r1.goal_reached_at);
    assert.equal((await automationRow(wf)).goal_count, 2);
    const [task] = await q("SELECT status, direction, data FROM activities WHERE contact_id = $1 AND type = 'task'", [c1.id]);
    assert.equal(task.status, "pending");
    assert.equal(task.data.automation_id, wf.id);
    await unpublish(wf);
  });

  test("DND blocks a message; a missing phone fails the step; the run is partial", async () => {
    const wf = await flow({ name: "DND", triggers: [trig("tag_added", { tag: "dnd" })], steps: [action("send_sms", { mode: "inline", body: "x" }), action("send_whatsapp", { mode: "inline", body: "y" }), action("add_tag", { tag: "ok" })] });
    await contact({ first_name: "N", phone: "+919800000009", dnd_settings: { sms: true }, tags: ["dnd"] });
    await pump();
    const [run] = await runsOf(wf);
    assert.equal(run.status, "partial");
    assert.equal(run.steps[0].message, "Contact has Do Not Disturb enabled for SMS - not sent.");
    assert.equal(run.steps[1].message, "WhatsApp message sent to +919800000009.");
    assert.equal(F.sms.length, 1);
    assert.equal(F.sms[0].channel, "whatsapp");
    await unpublish(wf);
  });

  test("webhook step (merge tags in the URL, response mapped into a field), Slack, Google Sheets", async () => {
    const wf = await flow({
      name: "Hooks", triggers: [trig("tag_added", { tag: "hook" })],
      steps: [
        action("custom_webhook", { method: "POST", url: "https://hooks.example.test/in?name={{first_name}}", body_type: "json", body: '{"email":"{{email}}"}', response_map: [{ path: "data.score", target: "custom_fields.hook_score" }] }),
        action("slack_message", { webhook_url: "https://hooks.slack.com/services/T/B/X", text: "New {{first_name}}" }),
        action("google_sheets_row", { script_url: "https://script.google.com/macros/s/abc/exec", columns: [{ key: "Name", value: "{{first_name}}" }] }),
      ],
    });
    const c = await contact({ first_name: "Hook Ü", email: "h@example.test", tags: ["hook"] });
    await pump();
    const [run] = await runsOf(wf);
    assert.equal(run.status, "success", JSON.stringify(run.steps));
    assert.equal(F.http[0].url, "https://hooks.example.test/in?name=Hook%20%C3%9C");
    assert.deepEqual(JSON.parse(F.http[0].body), { email: "h@example.test" });
    assert.equal(run.steps[0].message, "Webhook POST hooks.example.test returned HTTP 200. Saved data.score → custom field hook_score.");
    assert.equal((await contactRow(c.id)).custom_fields.hook_score, "42");
    assert.equal(JSON.parse(F.http[1].body).text, "New Hook Ü");
    assert.equal(JSON.parse(F.http[2].body).row.Name, "Hook Ü");
    await unpublish(wf);
  });

  test("internal notification: bell entries (once per person) and email; people without access are skipped", async () => {
    const wf = await flow({ name: "Notify", triggers: [trig("tag_added", { tag: "notify" })], steps: [action("internal_notification", { recipients: ["staff@example.test", "stranger@example.test"], include_assigned_user: true, channels: { email: true, in_app: true }, subject: "Lead {{first_name}}", body: "Call {{first_name}}" })] });
    const c = await contact({ first_name: "Nia", tags: ["notify"], assigned_to: "staff2" });
    await pump();
    const [run] = await runsOf(wf);
    assert.equal(run.status, "success", JSON.stringify(run.steps));
    assert.equal(run.steps[0].message, "Notification sent: email to staff@example.test, staff2@example.test; in-app to staff@example.test, staff2@example.test; skipped (no access): stranger@example.test.");
    const bell = await q("SELECT user_id, title FROM staff_notifications WHERE automation_id = $1 ORDER BY user_id", [wf.id]);
    assert.deepEqual(bell.map((b) => [b.user_id, b.title]), [["staff", "Lead Nia"], ["staff2", "Lead Nia"]]);
    assert.deepEqual(F.email.map((e) => e.to).sort(), ["staff2@example.test", "staff@example.test"]);
    assert.ok(c.id);
    await unpublish(wf);
  });

  test("add to / remove from workflow; the hop guard stops workflows adding each other forever", async () => {
    const target = await flow({ name: "Target", triggers: [trig("tag_added", { tag: "never-used" })], steps: [wait({ mode: "duration", amount: 1, unit: "days" })] });
    const adder = await flow({ name: "Adder", triggers: [trig("tag_added", { tag: "add" })], steps: [action("add_to_workflow", { workflow_id: target.id })] });
    const c = await contact({ first_name: "Add", tags: ["add"] });
    await pump();
    assert.equal((await runsOf(adder))[0].steps[0].message, 'Added to "Target".');
    const [tr] = await runsOf(target);
    assert.equal(tr.status, "waiting");
    assert.equal(tr.trigger_type, "added_from_workflow");
    const remover = await flow({ name: "Remover", triggers: [trig("tag_added", { tag: "remove" })], steps: [action("remove_from_workflow", { workflow_id: target.id })] });
    await patchContact(c.id, { tags: ["add", "remove"] });
    await pump();
    assert.equal((await runsOf(remover))[0].steps[0].message, "Removed from 1 workflow.");
    assert.equal((await runsOf(target))[0].status, "stopped");
    for (const w of [target, adder, remover]) await unpublish(w);
  });

  test("a step that isn't available yet: publishing refuses it by name; one already live fails and says so", async () => {
    const draft = await flow({ name: "Missing", triggers: [trig("tag_added", { tag: "miss" })], steps: [action("send_invoice", {})], publish: false });
    const refused = await call("POST", `/v1/accounts/S1/workflows/${draft.id}/publish`, "agencyOwner", {});
    assert.equal(refused.statusCode, 400);
    assert.match(refused.json().error.message, /"Send invoice \/ text-to-pay" isn't available yet. Remove that step, then publish again/);
    await q("UPDATE automations SET status = 'active' WHERE id = $1", [draft.id]); // published before
    await contact({ first_name: "M", tags: ["miss"] });
    await pump();
    const [run] = await runsOf(draft);
    assert.equal(run.status, "failed");
    assert.match(run.steps[0].message, /The step "Send invoice \/ text-to-pay" isn't available yet/);
    await unpublish(draft);
  });

  test("update appointment status: the contact's next appointment; other workflows' status triggers fire, its own do not", async () => {
    const c = await contact({ first_name: "Apu", tags: [] });
    await db.pool.query(`INSERT INTO appointments (id, sub_account_id, contact_id, title, status, start_time, end_time) VALUES
      ('ap_past', 'S1', $1, 'Past', 'scheduled', now() - interval '2 days', now() - interval '2 days' + interval '30 minutes'),
      ('ap_next', 'S1', $1, 'Next', 'scheduled', now() + interval '1 day', now() + interval '1 day 30 minutes'),
      ('ap_blk', 'S1', $1, 'Blocked', 'blocked', now() + interval '1 hour', now() + interval '2 hours')`, [c.id]);
    await db.pool.query("UPDATE appointments SET type = 'blocked' WHERE id = 'ap_blk'");
    await pump();
    const setter = await flow({ name: "Confirm", triggers: [trig("tag_added", { tag: "confirm-appt" })], steps: [action("update_appointment_status", { status: "confirmed", which: "next" })] });
    const self = await flow({ name: "SelfWatch", triggers: [trig("appointment_status_changed", { status: "confirmed" })], steps: [action("add_tag", { tag: "seen-by-other" })] });
    await patchContact(c.id, { tags: ["confirm-appt"] });
    await pump();
    const [run] = await runsOf(setter);
    assert.equal(run.status, "success", JSON.stringify(run.steps));
    assert.match(run.steps[0].message, /Appointment "Next" set to "confirmed"/);
    const rows = await q("SELECT id, status, updated_by FROM appointments WHERE contact_id = $1 ORDER BY id", [c.id]);
    assert.deepEqual(rows.map((r) => `${r.id}:${r.status}`), ["ap_blk:blocked", "ap_next:confirmed", "ap_past:scheduled"]);
    assert.equal(rows.find((r) => r.id === "ap_next").updated_by, `workflow:${setter.id}`);
    assert.equal((await runsOf(self)).length, 1, "another workflow's appointment_status_changed trigger fired");
    // already confirmed -> no change, no new event
    await patchContact(c.id, { tags: [] });
    await patchContact(c.id, { tags: ["confirm-appt"] });
    await pump();
    const runs = await runsOf(setter);
    assert.match(runs.at(-1).steps[0].message, /already "confirmed"/);
    assert.equal((await runsOf(self)).length, 1);
    // no appointment -> the step fails with the Firebase text
    const lonely = await contact({ first_name: "Lone", tags: ["confirm-appt"] });
    await pump();
    const failed = (await runsOf(setter)).find((r) => r.contact_id === lonely.id);
    assert.equal(failed.status, "failed");
    assert.match(failed.steps[0].message, /no upcoming appointment/);
    for (const wf of [setter, self]) await unpublish(wf);
  });

  test("templates come from the templates service; a file that is not in Media Storage stops the email", async () => {
    const wf = await flow({ name: "Tpl", triggers: [trig("tag_added", { tag: "tpl" })], steps: [action("send_sms", { mode: "template", template_id: "tpl1" }), action("send_email", { mode: "inline", subject: "s", body: "b", attachments: [{ media_id: "m1", name: "f.pdf" }] })] });
    await contact({ first_name: "Tia", phone: "+919800000010", email: "t@example.test", tags: ["tpl"] });
    await pump();
    const [run] = await runsOf(wf);
    assert.equal(F.sms[0].message, "Template hi Tia");
    assert.match(run.steps[1].message, /Not sent: An attached file is not in this sub-account's Media Storage/);
    await unpublish(wf);
  });
});

/* ---- other trigger sources -------------------------------------------------------------------------------------- */

describe("other trigger sources", () => {
  test("module events through crm_workflow_event (form submitted) and record rows (deal stage changed, payment by email)", async () => {
    const form = await flow({ name: "Form", triggers: [trig("form_submitted", { form_id: "f1" })], steps: [action("add_tag", { tag: "form-lead" })] });
    const deal = await flow({ name: "Stage", triggers: [trig("opportunity_stage_changed", { pipeline_id: "p1", stage: "Won" })], steps: [action("add_tag", { tag: "won" })] });
    const pay = await flow({ name: "Paid", triggers: [trig("payment_received")], steps: [action("add_tag", { tag: "paid" })] });
    const c = await contact({ first_name: "F", email: "payer@example.test" });
    await db.pool.query("SELECT crm_workflow_event('S1', 'form_submitted', $1, '{\"form_id\":\"f1\",\"answers\":{}}', NULL, 'sub_1')", [c.id]);
    await db.pool.query("SELECT crm_workflow_event('S1', 'form_submitted', $1, '{\"form_id\":\"f1\",\"answers\":{}}', NULL, 'sub_1')", [c.id]);
    // What the opportunities / payments modules' outbox triggers write.
    const before = { id: "d1", sub_account_id: "S1", contact_id: c.id, pipeline_id: "p1", stage: "New", status: "open" };
    await db.pool.query("INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, before, after) VALUES ('S1', 'deal.updated', 'deal', 'd1', $1, $2)", [before, { ...before, stage: "Won" }]);
    await db.pool.query("INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, before, after) VALUES ('S1', 'payment.updated', 'payment', 'tx1', $1, $2)",
      [{ sub_account_id: "S1", status: "pending", customer_email: "payer@example.test", amount_cents: 500 }, { sub_account_id: "S1", status: "succeeded", customer_email: "PAYER@example.test", amount_cents: 500 }]);
    await pump();
    assert.equal((await runsOf(form)).length, 1, "the same p_key is one event");
    assert.equal((await runsOf(deal)).length, 1);
    assert.equal((await runsOf(deal))[0].record_id, "d1");
    assert.equal((await runsOf(pay))[0].contact_id, c.id, "payer found by email");
    assert.deepEqual((await contactRow(c.id)).tags.sort(), ["form-lead", "paid", "won"]);
    for (const w of [form, deal, pay]) await unpublish(w);
  });

  test("inbound webhook: wrong secret 404, creates / finds the contact, maps fields, body in {{trigger.body}}", async () => {
    const wf = await flow({
      name: "Hook in", triggers: [trig("inbound_webhook", { mapping: [{ key: "lead.city", field: "city" }, { key: "lead.score", field: "custom_fields.score" }] })],
      steps: [action("add_note", { body: "Order {{trigger.body.order_id}}" })],
    });
    const { url } = await ok("POST", `/v1/accounts/S1/workflows/${wf.id}/webhook-url`, {});
    assert.match(url, new RegExp(`^https://api\\.example\\.test/api/v1/hooks/workflows/${wf.id}/[0-9a-f]{48}$`));
    const path = new URL(url).pathname.replace(/^\/api/, "");
    const bad = await app.inject({ method: "POST", url: `/v1/hooks/workflows/${wf.id}/nope`, payload: { email: "x@y.test" } });
    assert.equal(bad.statusCode, 404);
    const r1 = await app.inject({ method: "POST", url: path, payload: { name: "Web Lead", email: "web@example.test", phone: "98765 11111", order_id: "A-17", lead: { city: "Pune", score: 7 } } });
    assert.equal(r1.statusCode, 200, r1.body);
    assert.equal(r1.json().created, true);
    await pump(); // the first run finishes (a contact is in one workflow once at a time)
    const r2 = await app.inject({ method: "POST", url: path, payload: { phone: "+91 98765 11111", order_id: "A-18" } });
    assert.equal(r2.json().contact_id, r1.json().contact_id, "found by phone");
    await pump();
    const row = await contactRow(r1.json().contact_id);
    assert.deepEqual([row.first_name, row.last_name, row.phone, row.address.city, row.custom_fields.score, row.source], ["Web", "Lead", "+919876511111", "Pune", "7", "Inbound webhook"]);
    const runs = await runsOf(wf);
    assert.equal(runs.length, 2, "re-entry allowed: one run per post");
    const notes = await q("SELECT body FROM contact_activities WHERE contact_id = $1 AND type = 'note' ORDER BY created_at", [row.id]);
    assert.deepEqual(notes.map((n) => n.body).sort(), ["Order A-17", "Order A-18"]);
    const rotated = await ok("POST", `/v1/accounts/S1/workflows/${wf.id}/webhook-url`, { rotate: true });
    assert.notEqual(rotated.url, url);
    assert.equal((await app.inject({ method: "POST", url: path, payload: { email: "web@example.test" } })).statusCode, 404, "the old URL stops working");
    await unpublish(wf);
  });

  test("birthday reminders are queued once per occasion at 09:00 in the sub-account's time zone", async () => {
    const wf = await flow({ name: "Birthday", triggers: [trig("birthday_reminder")], steps: [action("add_tag", { tag: "bday" })] });
    // A contact whose birthday is the next 09:00 (UTC: S1 has no time zone) the sweep looks at.
    const now = Date.now();
    const slot = engine.localTimesInRange("UTC", now - 2 * 3600000, now + 24 * 3600000, 9, 0).find((s) => s.at > now);
    const dob = `1990-${slot.date.slice(5)}`;
    const c = await contact({ first_name: "B", date_of_birth: dob });
    await contact({ first_name: "NoDob" });
    await pump();
    const first = await runDateReminders(db.pool);
    const second = await runDateReminders(db.pool);
    assert.ok(first.queued >= 1, JSON.stringify(first));
    assert.equal(second.queued, 0, "deterministic ids: the sweep can run every hour");
    const runs = await runsOf(wf);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].contact_id, c.id);
    assert.ok(runs[0].resume_at > new Date(), "queued for 09:00, not now");
    await unpublish(wf);
  });

  test("manual enroll (bulk) skips contacts already in it; stop removes a waiting contact", async () => {
    const wf = await flow({ name: "Manual", triggers: [trig("tag_added", { tag: "manual-x" })], steps: [wait({ mode: "duration", amount: 1, unit: "days" }), action("add_tag", { tag: "m" })] });
    const a = await contact({ first_name: "A" });
    const b = await contact({ first_name: "B" });
    const r = await ok("POST", `/v1/accounts/S1/workflows/${wf.id}/enroll`, { contactIds: [a.id, b.id, "nope_not_there"], source: "contacts" });
    assert.deepEqual([r.enrolled, r.notFound, r.skipped], [2, 1, 0]);
    const again = await ok("POST", `/v1/accounts/S1/workflows/${wf.id}/enroll`, { contactIds: [a.id] });
    assert.equal(again.skipped, 1);
    await pump();
    const runs = await runsOf(wf);
    assert.deepEqual(runs.map((x) => [x.status, x.source]), [["waiting", "contacts"], ["waiting", "contacts"]]);
    assert.equal((await call("POST", `/v1/accounts/S1/workflow-runs/${runs[0].id}/stop`, "viewer", {})).statusCode, 403);
    await ok("POST", `/v1/accounts/S1/workflow-runs/${runs[0].id}/stop`, {});
    assert.equal((await q("SELECT status FROM automation_runs WHERE id = $1", [runs[0].id]))[0].status, "stopped");
    const list = await ok("GET", `/v1/accounts/S1/workflow-runs?automation_id=${wf.id}&limit=1`);
    assert.equal(list.runs.length, 1);
    assert.ok(list.nextCursor);
    const page2 = await ok("GET", `/v1/accounts/S1/workflow-runs?automation_id=${wf.id}&limit=1&cursor=${encodeURIComponent(list.nextCursor)}`);
    assert.notEqual(page2.runs[0].id, list.runs[0].id);
    const one = await ok("GET", `/v1/accounts/S1/workflow-runs/${runs[1].id}`);
    assert.equal(one.run.automation_id, wf.id);
    assert.equal(one.run.lease_owner, undefined);
    const a2 = await automationRow(wf);
    assert.deepEqual([a2.enrolled_total, a2.enrolled_active, a2.stopped_count], [2, 1, 1]);
    await unpublish(wf);
  });

  test("staff notifications: a contact assigned to someone puts it in their bell once", async () => {
    const c = await contact({ first_name: "Bell" });
    await patchContact(c.id, { assigned_to: "staff" });
    await pump();
    await db.pool.query("DELETE FROM outbox_deliveries WHERE event_id IN (SELECT id FROM outbox WHERE entity_id = $1)", [c.id]);
    await db.pool.query("UPDATE outbox SET processed_at = NULL WHERE entity_id = $1", [c.id]);
    await pump();
    const bell = await q("SELECT user_id, type, title, email_status FROM staff_notifications WHERE contact_id = $1 AND automation_id IS NULL", [c.id]);
    // The new, unassigned contact went to the sub-account's admins (in-app only), the assignment to the assignee.
    assert.deepEqual(bell.map((b) => [b.user_id, b.type, b.title, b.email_status]).sort(), [
      ["staff", "contact_assigned", "Contact assigned to you: Bell", "pending"],
      ["subAdmin", "new_lead", "New contact: Bell", null],
    ]);
  });
});

/* ---- reliability ------------------------------------------------------------------------------------------------ */

describe("retries, crashes, test runs", () => {
  test("a transient send failure is retried later on the same step; a permanent one fails it", async () => {
    const wf = await flow({ name: "Retry", triggers: [trig("tag_added", { tag: "retry" })], steps: [action("send_sms", { mode: "inline", body: "R" }), action("add_tag", { tag: "after" })] });
    let fails = 1;
    F.smsFail = () => (fails-- > 0 ? Object.assign(new Error("Twilio said 503"), { retryable: true }) : null);
    const c = await contact({ first_name: "T", phone: "+919800000011", tags: ["retry"] });
    await pump();
    let [run] = await runsOf(wf);
    assert.equal(run.status, "waiting");
    assert.equal(run.steps[0].status, "retrying");
    assert.match(run.steps[0].message, /Trying again in 1 minute \(attempt 1 of 5\)\.$/);
    assert.deepEqual(run.retry, { node_id: wf.steps[0].id, attempts: 1 });
    await dueNow(run.id);
    await pump();
    [run] = await runsOf(wf);
    assert.equal(run.status, "success");
    assert.equal(run.steps.at(-2).attempts, 2);
    assert.equal(F.sms.length, 1);
    assert.ok((await contactRow(c.id)).tags.includes("after"));

    F.smsFail = () => Object.assign(new Error("Number is blocked"), { retryable: false });
    await contact({ first_name: "T2", phone: "+919800000012", tags: ["retry"] });
    await pump();
    const r2 = (await runsOf(wf))[1];
    assert.equal(r2.status, "partial");
    assert.equal(r2.steps[0].message, "Number is blocked");
    await unpublish(wf);
  });

  test("crash with nothing in flight: the run continues where it was (database steps are atomic)", async () => {
    const wf = await flow({ name: "CrashDb", triggers: [trig("tag_added", { tag: "crashdb" })], steps: [wait({ mode: "duration", amount: 1, unit: "hours" }), action("add_tag", { tag: "survived" })] });
    const c = await contact({ first_name: "C", tags: ["crashdb"] });
    await pump();
    const [run] = await runsOf(wf);
    // A worker claimed it and died before doing anything (lease already over).
    await db.pool.query("UPDATE automation_runs SET status = 'running', lease_owner = 'dead', lease_until = now() - interval '1 minute', wait_node_id = NULL WHERE id = $1", [run.id]);
    assert.equal((await runner.drainOnce()), 0, "a running run is not claimed again while it is 'running'");
    const rec = await runner.recoverStale();
    assert.deepEqual(rec, { resumed: 1, failed: 0 });
    await pump();
    assert.equal((await runsOf(wf))[0].status, "success");
    assert.ok((await contactRow(c.id)).tags.includes("survived"));
    await unpublish(wf);
  });

  test("crash during a send: not repeated for a non-idempotent service (failed, Retry continues); repeated with the same key for an idempotent one", async () => {
    const wf = await flow({ name: "CrashSend", triggers: [trig("tag_added", { tag: "crashsend" })], steps: [action("send_sms", { mode: "inline", body: "once" }), action("add_tag", { tag: "sent-ok" })] });
    // The provider call "hangs" -> we simulate the worker dying after the "sending" mark.
    let die = true;
    F.smsFail = () => { if (die) { die = false; throw Object.assign(new Error("worker died"), { simulateCrash: true }); } return null; };
    const c = await contact({ first_name: "X", phone: "+919800000013", tags: ["crashsend"] });
    await pump();
    let [run] = await runsOf(wf);
    // The step failed permanently in this simulation; turn it into the crash shape: running, lease over, send in flight.
    await db.pool.query("UPDATE automation_runs SET status = 'running', lease_owner = 'dead', lease_until = now() - interval '1 minute', current_node_id = $2, steps = '[]', finished_at = NULL WHERE id = $1", [run.id, wf.steps[0].id]);
    await db.pool.query("UPDATE automation_step_sends SET status = 'sending' WHERE run_id = $1", [run.id]);
    assert.deepEqual(await runner.recoverStale(), { resumed: 0, failed: 1 });
    [run] = await runsOf(wf);
    assert.equal(run.status, "failed");
    assert.match(run.steps.at(-1).message, /^Run was interrupted \(server restart\)\. It was not retried automatically to avoid duplicate messages/);
    assert.equal(F.sms.length, 0);
    const retried = await ok("POST", `/v1/accounts/S1/workflow-runs/${run.id}/retry`, {});
    assert.deepEqual([retried.mode, retried.restartAt], ["continue", wf.steps[0].id]);
    await pump();
    [run] = await runsOf(wf);
    assert.equal(run.status, "partial", "the interruption stays in the log (Firebase retryRun 'continue' mode)");
    assert.equal(run.steps.at(-2).message, "SMS sent to +919800000013.");
    assert.equal(F.sms.length, 1);
    assert.ok((await contactRow(c.id)).tags.includes("sent-ok"));

    // Idempotent service: the same key is sent again.
    F.smsIdempotent = true;
    await contact({ first_name: "Y", phone: "+919800000014", tags: ["crashsend"] });
    await pump();
    const r2 = (await runsOf(wf))[1];
    const keyBefore = F.sms.at(-1).idempotencyKey;
    await db.pool.query("UPDATE automation_runs SET status = 'running', lease_owner = 'dead', lease_until = now() - interval '1 minute', current_node_id = $2, finished_at = NULL WHERE id = $1", [r2.id, wf.steps[0].id]);
    await db.pool.query("UPDATE automation_step_sends SET status = 'sending' WHERE run_id = $1 AND node_id = $2", [r2.id, wf.steps[0].id]);
    await db.pool.query("UPDATE automation_runs SET step_seq = 1 WHERE id = $1", [r2.id]);
    assert.deepEqual(await runner.recoverStale(), { resumed: 1, failed: 0 });
    await pump();
    assert.equal(F.sms.at(-1).idempotencyKey, keyBefore, "same idempotency key");
    await unpublish(wf);
  });

  test("retry of a failed step runs just that step again (single mode) and fixes the counters", async () => {
    const wf = await flow({ name: "RetryStep", triggers: [trig("tag_added", { tag: "rs" })], steps: [action("send_email", { mode: "inline", subject: "S", body: "B" }), action("add_tag", { tag: "rs-done" })] });
    F.emailFail = () => Object.assign(new Error("Mailbox full"), { retryable: false });
    await contact({ first_name: "Q", email: "q@example.test", tags: ["rs"] });
    await pump();
    let [run] = await runsOf(wf);
    assert.equal(run.status, "partial");
    F.emailFail = null;
    const r = await ok("POST", `/v1/accounts/S1/workflow-runs/${run.id}/retry`, {});
    assert.equal(r.mode, "step");
    await pump();
    [run] = await runsOf(wf);
    assert.equal(run.status, "success");
    assert.ok(run.steps.find((s) => s.status === "failed").superseded);
    const a = await automationRow(wf);
    assert.deepEqual([a.run_count, a.completed_count, a.failed_count, a.enrolled_active], [1, 1, 0, 0]);
    assert.equal((await call("POST", `/v1/accounts/S1/workflow-runs/${run.id}/retry`, "agencyOwner", {})).statusCode, 400, "nothing to retry any more");
    await unpublish(wf);
  });

  test("test run: real sends, waits skipped, its writes trigger nothing; dry run plans without sending", async () => {
    const watcher = await flow({ name: "Watcher", triggers: [trig("tag_added", { tag: "from-test" })], steps: [action("add_tag", { tag: "watched" })] });
    const wf = await flow({ name: "Tested", triggers: [trig("contact_created")], steps: [wait({ mode: "duration", amount: 3, unit: "days" }), action("add_tag", { tag: "from-test" }), action("send_sms", { mode: "inline", body: "Test {{first_name}}" })], publish: false });
    const c = await contact({ first_name: "Tess", phone: "+919800000015" });
    await pump();
    const dry = await ok("POST", `/v1/accounts/S1/workflows/${wf.id}/test`, { contactId: c.id, dry_run: true });
    assert.deepEqual(dry.plan.map((p) => p.outcome), ["would_wait", "would_run", "would_run"]);
    assert.equal(dry.plan[2].preview.message, "Test Tess");
    assert.equal(F.sms.length, 0);
    const res = await ok("POST", `/v1/accounts/S1/workflows/${wf.id}/test`, { contactId: c.id });
    assert.equal(res.status, "success");
    assert.deepEqual(res.steps.map((s) => s.status), ["skipped", "success", "success"]);
    assert.equal(F.sms.length, 1);
    await pump();
    assert.equal((await runsOf(watcher)).length, 0, "test writes stamp the hop limit");
    const [testRun] = await q("SELECT is_test, status FROM automation_runs WHERE id = $1", [res.runId]);
    assert.deepEqual([testRun.is_test, testRun.status], [true, "success"]);
    assert.equal((await ok("GET", `/v1/accounts/S1/workflow-runs?automation_id=${wf.id}`)).runs.length, 0, "test runs are hidden by default");
    assert.equal((await call("POST", `/v1/accounts/S1/workflows/${wf.id}/test`, "viewer", { contactId: c.id })).statusCode, 403);
    await unpublish(watcher);
  });

  test("two runners never run the same enrollment (SKIP LOCKED); housekeeping removes expired runs", async () => {
    const wf = await flow({ name: "Parallel", triggers: [trig("tag_added", { tag: "par" })], steps: [action("send_sms", { mode: "inline", body: "P" })] });
    for (let i = 0; i < 6; i++) await contact({ first_name: `P${i}`, phone: `+91980000010${i}`, tags: ["par"] });
    for (let n; (n = await worker.runOnce()) > 0;);
    const other = createRunner({ pool: db.pool, services: F.services, owner: "other-runner" });
    await Promise.all([runner.drainOnce({ batch: 3 }), other.drainOnce({ batch: 3 }), runner.drainOnce({ batch: 3 })]);
    await pump();
    assert.equal(F.sms.length, 6, "each contact got exactly one SMS");
    assert.deepEqual([...new Set((await runsOf(wf)).map((r) => r.status))], ["success"]);
    await db.pool.query("UPDATE automation_runs SET expires_at = now() - interval '1 day' WHERE automation_id = $1", [wf.id]);
    assert.equal((await workflowHousekeeping(db.pool)).deletedRuns, 6);
    await unpublish(wf);
  });
});

/* ---- more waits and goals ---------------------------------------------------------------------------------------- */

describe("more waits, goals, drip, providers", () => {
  test("Wait for a trigger-link click wakes on that link only", async () => {
    const wf = await flow({ name: "Click", triggers: [trig("tag_added", { tag: "click" })], steps: [wait({ mode: "click", link_id: "L1", amount: 1, unit: "days" }), action("add_tag", { tag: "clicked" })] });
    const c = await contact({ first_name: "K", tags: ["click"] });
    await pump();
    await db.pool.query("SELECT crm_workflow_event('S1', 'trigger_link_clicked', $1, '{\"link_id\":\"L2\"}', NULL, 'click_a')", [c.id]);
    await pump();
    assert.equal((await runsOf(wf))[0].status, "waiting", "another link does not count");
    await db.pool.query("SELECT crm_workflow_event('S1', 'trigger_link_clicked', $1, '{\"link_id\":\"L1\"}', NULL, 'click_b')", [c.id]);
    await pump();
    const [run] = await runsOf(wf);
    assert.equal(run.status, "success");
    assert.equal(run.last_wait_result, "clicked");
    assert.ok((await contactRow(c.id)).tags.includes("clicked"));
    await unpublish(wf);
  });

  test("a goal ahead that becomes true while waiting wakes the run and skips ahead to it", async () => {
    const goal = { id: sid("goal"), kind: "action", type: "goal_event", name: "Bought", config: { conditions: [{ field: "contact.status", operator: "equals", value: "customer" }] } };
    const wf = await flow({ name: "Goal", triggers: [trig("tag_added", { tag: "goal" })], steps: [wait({ mode: "duration", amount: 7, unit: "days" }), action("add_tag", { tag: "nurture" }), goal, action("add_tag", { tag: "thanks" })] });
    const c = await contact({ first_name: "G", status: "lead", tags: ["goal"] });
    await pump();
    let [run] = await runsOf(wf);
    assert.equal(run.goal_watch, true);
    assert.ok(run.watch_events.includes("contact_updated"));
    await patchContact(c.id, { status: "customer" });
    await pump();
    [run] = await runsOf(wf);
    assert.equal(run.status, "success", JSON.stringify(run.steps));
    assert.ok(run.steps.some((s) => s.message === 'Goal met while waiting - skipped ahead to "Bought".'));
    const tags = (await contactRow(c.id)).tags;
    assert.ok(tags.includes("thanks") && !tags.includes("nurture"), "the steps before the goal were skipped");
    assert.equal((await automationRow(wf)).goal_count, 1);
    await unpublish(wf);
  });

  test("drip releases contacts N at a time", async () => {
    const wf = await flow({ name: "Drip", triggers: [trig("tag_added", { tag: "drip" })], steps: [action("drip", { batch_size: 2, interval_amount: 1, interval_unit: "hours" }), action("add_tag", { tag: "dripped" })] });
    for (let i = 0; i < 3; i++) await contact({ first_name: `D${i}`, tags: ["drip"] });
    await pump();
    const runs = await runsOf(wf);
    assert.deepEqual(runs.map((r) => r.status).sort(), ["success", "success", "waiting"]);
    const waiting = runs.find((r) => r.status === "waiting");
    assert.match(waiting.steps[0].message, /^Drip: in batch 2 \(contact 1 of 2\) - continues /);
    await unpublish(wf);
  });

  test("time-of-day wait parks until the next HH:MM; the business-hours window holds actions", async () => {
    const wf = await flow({ name: "TOD", triggers: [trig("tag_added", { tag: "tod" })], steps: [wait({ mode: "time_of_day", time: "09:30", days: [] }), action("add_tag", { tag: "x" })] });
    await contact({ first_name: "T", tags: ["tod"] });
    await pump();
    const [run] = await runsOf(wf);
    assert.equal(run.status, "waiting");
    assert.equal(run.resume_at.toISOString().slice(11, 16), "09:30");
    await unpublish(wf);
    const closed = { enabled: true, timezone: "UTC", days: [0, 1, 2, 3, 4, 5, 6], start: "00:00", end: "00:01" };
    const wf2 = await flow({ name: "Window", triggers: [trig("tag_added", { tag: "win" })], steps: [action("add_tag", { tag: "in-hours" })], settings: { time_window: closed } });
    const c = await contact({ first_name: "H", tags: ["win"] });
    await pump();
    const [r2] = await runsOf(wf2);
    if (r2.status === "waiting") assert.match(r2.steps[0].message, /^Outside the time window \(UTC\); continues /);
    else assert.ok((await contactRow(c.id)).tags.includes("in-hours"), "ran inside the one open minute");
    await unpublish(wf2);
  });

  test("a contact deleted while waiting is stopped when the wait ends", async () => {
    const wf = await flow({ name: "Gone", triggers: [trig("tag_added", { tag: "gone" })], steps: [wait({ mode: "duration", amount: 1, unit: "hours" }), action("add_tag", { tag: "z" })] });
    const c = await contact({ first_name: "Del", tags: ["gone"] });
    await pump();
    await ok("DELETE", `/v1/accounts/S1/contacts/${c.id}`, undefined, "agencyOwner").catch(async () => db.pool.query("UPDATE contacts SET deleted_at = now() WHERE id = $1", [c.id]));
    await db.pool.query("UPDATE contacts SET deleted_at = coalesce(deleted_at, now()) WHERE id = $1", [c.id]);
    const [run] = await runsOf(wf);
    await dueNow(run.id);
    await pump();
    const [r] = await runsOf(wf);
    assert.equal(r.status, "stopped");
    assert.equal(r.steps.at(-1).message, "Contact no longer exists.");
    await unpublish(wf);
  });

  test("a runner that lost its lease stops without writing (another worker owns the run)", async () => {
    const wf = await flow({ name: "Lease", triggers: [trig("tag_added", { tag: "lease" })], steps: [action("add_tag", { tag: "l1" })] });
    const c = await contact({ first_name: "L", tags: ["lease"] });
    for (let n; (n = await worker.runOnce()) > 0;);
    const [claimed] = await runner.claimDue(1);
    assert.equal(claimed.automation_id, wf.id);
    await db.pool.query("UPDATE automation_runs SET lease_owner = 'thief' WHERE id = $1", [claimed.id]);
    await runner.resumeOne(claimed).catch(() => null);
    assert.ok(!(await contactRow(c.id)).tags.includes("l1"), "the step's transaction was rolled back");
    await db.pool.query("UPDATE automation_runs SET status = 'waiting', lease_owner = NULL, resume_at = now() WHERE id = $1", [claimed.id]);
    await pump();
    assert.ok((await contactRow(c.id)).tags.includes("l1"));
    await unpublish(wf);
  });
});
