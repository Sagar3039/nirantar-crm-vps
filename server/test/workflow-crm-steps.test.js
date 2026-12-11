/**
 * The workflow steps that work on the CRM's own records, on a real PostgreSQL (src/workflows/crmActions.js): opportunities,
 * create / find / delete contact, custom values, files attached to a message - and that they set off other workflows but
 * never themselves, never run for ever, and never touch another sub-account.
 */
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { upsertUserDoc } from "../src/repo/tenancy.js";
import { buildApp } from "../src/app.js";
import { createWorker } from "../src/events/worker.js";
import { filesConfig, writeBuffer } from "../src/files/store.js";
import { workflowHandlers } from "../src/workflows/handler.js";
import { createRunner } from "../src/workflows/runner.js";
import { workflowServices } from "../src/workflows/services.js";

const sent = { sms: [], email: [] };
let db;
let app;
let worker;
let runner;
let dir;
let files;

before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  await upsertUserDoc(db.pool, "staff", { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], email: "staff@example.test", first_name: "Sam", last_name: "Staff" });
  await upsertUserDoc(db.pool, "staff2", { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], email: "staff2@example.test", first_name: "Tara" });
  dir = mkdtempSync(path.join(tmpdir(), "wf-files-"));
  files = { ...filesConfig({}, { publicApiUrl: "https://api.example.test/api", streamSecret: "test-secret" }), dir };
  const services = workflowServices({
    sms: { idempotent: false, async send(m) { sent.sms.push(m); return { id: `SM${sent.sms.length}`, to: m.to, from: "+15550000000", status: "sent", provider: "fake" }; } },
    email: { idempotent: false, async send(m) { sent.email.push(m); return { id: `EM${sent.email.length}`, from: "no-reply@example.test", provider: "fake" }; } },
    http: { async request() { return { status: 200, headers: {}, text: '{"score":"42"}' }; } },
    files,
  });
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "test-secret", corsOrigins: [], publicApiUrl: "https://api.example.test/api", workflowServices: services } });
  await app.ready();
  worker = createWorker({ pool: db.pool, handlers: workflowHandlers() });
  runner = createRunner({ pool: db.pool, services, owner: "test-runner", leaseMs: 30000, log: () => {} });
  const stages = JSON.stringify([{ id: "s1", name: "New" }, { id: "s2", name: "Talking" }, { id: "s3", name: "Done" }]);
  await q("INSERT INTO pipelines (id, sub_account_id, name, stages) VALUES ('p1', 'S1', 'Sales', $1), ('p2', 'S1', 'Service', $1), ('pX', 'S2', 'Foreign', $1)", [stages]);
});
after(async () => {
  await app?.close();
  await db?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => { sent.sms.length = 0; sent.email.length = 0; });

const q = (sql, vals) => db.pool.query(sql, vals).then((r) => r.rows);
const call = (method, url, body) => app.inject({ method, url, headers: auth("agencyOwner"), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, body, code = 200) => {
  const r = await call(method, url, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
/** Outbox -> handlers, then due runs, until nothing moves. -> did it come to rest? */
async function pump(rounds = 60) {
  for (let i = 0; i < rounds; i++) {
    let a = 0;
    for (let n; (n = await worker.runOnce()) > 0;) a += n;
    if (!a && !(await runner.drainOnce())) return true;
    if (a) await runner.drainOnce();
  }
  return false;
}
let seq = 0;
const id = (p) => `${p}${++seq}`;
const step = (type, config = {}) => ({ id: id("a"), kind: "action", type, config });
const on = (type, config = {}) => ({ id: id("t"), type, config });
async function flow(name, triggers, steps) {
  const { workflow } = await ok("POST", "/v1/accounts/S1/workflows", { workflow: { name, triggers: [].concat(triggers), steps, settings: { allow_reenrollment: true } } }, 201);
  return (await ok("POST", `/v1/accounts/S1/workflows/${workflow.id}/publish`, {})).workflow;
}
const stop = async (...list) => { for (const w of list) await ok("POST", `/v1/accounts/S1/workflows/${w.id}/unpublish`, {}); };
const person = (body) => ok("POST", "/v1/accounts/S1/contacts", body, 201).then((r) => r.contact);
const runs = (wf) => q("SELECT * FROM automation_runs WHERE automation_id = $1 ORDER BY created_at, id", [wf.id]);
const messages = async (wf) => (await runs(wf)).flatMap((r) => r.steps.map((s) => s.message));
const row = (c) => q("SELECT * FROM contacts WHERE id = $1", [c.id || c]).then((r) => r[0]);
const deals = (c) => q("SELECT * FROM deals WHERE sub_account_id = 'S1' AND contact_id = $1 ORDER BY created_at, id", [c.id]);

test("create / update opportunity: one deal, moved on later; other workflows hear about it, this one never starts itself again", async () => {
  const created = await flow("Deal made", on("opportunity_created", { pipeline_id: "p1" }), [step("add_tag", { tag: "deal-made" })]);
  const moved = await flow("Deal moved", on("opportunity_stage_changed", { pipeline_id: "p1", stage: "Talking" }), [step("add_tag", { tag: "deal-moved" })]);
  const main = await flow("Deals", [on("tag_added", { tag: "deal" }), on("opportunity_stage_changed", { pipeline_id: "p1" }), on("opportunity_created", { pipeline_id: "p1" })], [
    step("create_update_opportunity", { v: 2, pipeline_id: "p1", stage_id: "s1", stage: "New", title: "{{first_name}} deal", value: "150", source: "Web", owner: "staff", allow_backward: true, allow_duplicate: false }),
    step("create_update_opportunity", { v: 2, pipeline_id: "p1", stage_id: "s2", stage: "Talking", title: "", value: "", status: "", owner: "", allow_backward: true, allow_duplicate: false }),
    step("assign_opportunity_user", { user: "staff2", pipeline_id: "", only_unassigned: false }),
    step("add_opportunity_followers", { users: ["staff", "staff2"], pipeline_id: "" }),
    step("remove_opportunity_followers", { users: ["staff"], pipeline_id: "p1" }),
  ]);
  const c = await person({ first_name: "Ona", last_name: "Ray", email: "ona@x.test", tags: ["deal"] });
  assert.equal(await pump(), true);
  const [deal, ...more] = await deals(c);
  assert.equal(more.length, 0);
  assert.deepEqual([deal.title, Number(deal.value), deal.stage_id, deal.stage, deal.status, deal.source, deal.owner_id], ["Ona deal", 150, "s2", "Talking", "open", "Web", "staff2"]);
  assert.deepEqual(deal.follower_ids, ["staff2"]);
  assert.equal((await runs(main)).length, 1, "its own opportunity never starts it again");
  assert.equal((await runs(main))[0].status, "success", JSON.stringify((await runs(main))[0].steps));
  assert.equal((await runs(created)).length, 1);
  assert.equal((await runs(moved)).length, 1);
  assert.ok((await row(c)).tags.includes("deal-made") && (await row(c)).tags.includes("deal-moved"));

  // again: the same deal is updated; a stage further on stays when going back is off
  await stop(main, created, moved);
  const again = await flow("Again", on("tag_added", { tag: "again" }), [step("create_update_opportunity", { v: 2, pipeline_id: "p1", stage_id: "s1", stage: "New", value: 200, status: "won", allow_backward: false })]);
  await ok("PATCH", `/v1/accounts/S1/contacts/${c.id}`, { tags: ["deal", "again"] });
  await pump();
  const [after, ...extra] = await deals(c);
  assert.equal(extra.length, 0);
  assert.deepEqual([Number(after.value), after.status, after.stage_id], [200, "won", "s2"]);
  assert.match((await messages(again)).join(" "), /Kept in "Talking"/);
  await stop(again);
});

test("allow duplicates makes a second one; a pipeline of another sub-account is refused", async () => {
  const wf = await flow("Dup", on("tag_added", { tag: "dup" }), [1, 2].map(() => step("create_update_opportunity", { v: 2, pipeline_id: "p1", allow_duplicate: true })));
  const foreign = await flow("Foreign", on("tag_added", { tag: "dup" }), [step("create_update_opportunity", { v: 2, pipeline_id: "pX" })]);
  const c = await person({ first_name: "Dee", tags: ["dup"] });
  await pump();
  assert.equal((await deals(c)).length, 2);
  assert.match((await messages(foreign)).join(" "), /Pipeline not found in this sub-account/);
  assert.equal((await q("SELECT 1 FROM deals WHERE pipeline_id = 'pX'")).length, 0);
  await stop(wf, foreign);
});

test("remove opportunity: only this contact's, only in the chosen pipeline", async () => {
  const make = await flow("Make", on("tag_added", { tag: "make" }), [step("create_update_opportunity", { v: 2, pipeline_id: "p1" }), step("create_update_opportunity", { v: 2, pipeline_id: "p2" })]);
  const c = await person({ first_name: "Rem", tags: ["make"] });
  const other = await person({ first_name: "Other", tags: ["make"] });
  await pump();
  const remove = await flow("Remove", on("tag_added", { tag: "remove" }), [step("remove_opportunity", { pipeline_id: "p1" })]);
  await ok("PATCH", `/v1/accounts/S1/contacts/${c.id}`, { tags: ["make", "remove"] });
  await pump();
  assert.deepEqual((await deals(c)).map((d) => d.pipeline_id), ["p2"]);
  assert.equal((await deals(other)).length, 2);
  assert.match((await messages(remove)).join(" "), /Removed 1 opportunity\./);
  await stop(make, remove);
});

test("the preview says what would happen and writes nothing", async () => {
  const { workflow } = await ok("POST", "/v1/accounts/S1/workflows", { workflow: { name: "Dry", triggers: [on("tag_added", { tag: "never" })], steps: [step("create_update_opportunity", { v: 2, pipeline_id: "p1" }), step("create_contact", { first_name: "New" }), step("delete_contact")] } }, 201);
  const c = await person({ first_name: "Pre" });
  const { plan } = await ok("POST", `/v1/accounts/S1/workflows/${workflow.id}/test`, { contactId: c.id, dry_run: true });
  assert.match(JSON.stringify(plan), /Would create the opportunity/);
  assert.match(JSON.stringify(plan), /Would move this contact to the Recycle Bin/);
  assert.equal((await deals(c)).length, 0);
  assert.equal((await row(c)).deleted_at, null);
});

test("create contact: a new one (or the one with that email); the next steps are for whoever the step says", async () => {
  const same = await flow("Referral", on("tag_added", { tag: "refer" }), [step("create_contact", { first_name: "Friend of {{first_name}}", email: "friend@x.test", tags: "friend, new", use_contact: false }), step("add_tag", { tag: "thanked" })]);
  const c = await person({ first_name: "Giver", tags: ["refer"] });
  await pump();
  const [friend] = await q("SELECT * FROM contacts WHERE sub_account_id = 'S1' AND email = 'friend@x.test'");
  assert.deepEqual([friend.first_name, friend.tags.slice().sort()], ["Friend of Giver", ["friend", "new"]]);
  assert.ok((await row(c)).tags.includes("thanked"));
  await stop(same);
  const next = await flow("Referral 2", on("tag_added", { tag: "refer2" }), [step("create_contact", { email: "friend@x.test", use_contact: true }), step("add_tag", { tag: "welcomed" })]);
  await ok("PATCH", `/v1/accounts/S1/contacts/${c.id}`, { tags: ["refer2"] });
  await pump();
  assert.equal((await q("SELECT 1 FROM contacts WHERE sub_account_id = 'S1' AND email = 'friend@x.test'")).length, 1);
  assert.ok((await row(friend)).tags.includes("welcomed"));
  assert.ok(!(await row(c)).tags.includes("welcomed"));
  assert.equal((await runs(next))[0].contact_id, friend.id);
  await stop(next);
});

test("find contact: by email or phone in this sub-account only; nobody found ends the workflow (or carries on)", async () => {
  await q("INSERT INTO contacts (id, sub_account_id, first_name, email) VALUES ('cForeign', 'S2', 'Foreign', 'foreign@x.test')");
  const target = await person({ first_name: "Target", email: "target@x.test" });
  const found = await flow("Find", on("tag_added", { tag: "find" }), [step("find_contact", { email: "target@x.test", use_contact: true, if_not_found: "end" }), step("add_tag", { tag: "found" })]);
  const gone = await flow("Find foreign", on("tag_added", { tag: "find" }), [step("find_contact", { email: "foreign@x.test", use_contact: true, if_not_found: "end" }), step("add_tag", { tag: "found-end" })]);
  const on2 = await flow("Find or go on", on("tag_added", { tag: "find" }), [step("find_contact", { email: "nobody@x.test", use_contact: true, if_not_found: "continue" }), step("add_tag", { tag: "went-on" })]);
  const c = await person({ first_name: "Seeker", tags: ["find"] });
  await pump();
  assert.ok((await row(target)).tags.includes("found"));
  const tags = (await row(c)).tags;
  assert.deepEqual(["found", "found-end", "went-on"].filter((t) => tags.includes(t)), ["went-on"]);
  assert.deepEqual((await row("cForeign")).tags, []);
  await stop(found, gone, on2);
});

test("delete contact: to the Recycle Bin, and the workflow ends there", async () => {
  const wf = await flow("Clean up", on("tag_added", { tag: "bin" }), [step("delete_contact"), step("add_tag", { tag: "still-here" })]);
  const c = await person({ first_name: "Bin", tags: ["bin"] });
  await pump();
  const r = await row(c);
  assert.ok(r.deleted_at);
  assert.equal(r.deleted_via, "workflow");
  assert.ok(!r.tags.includes("still-here"));
  assert.ok(!["running", "waiting"].includes((await runs(wf))[0].status));
  await stop(wf);
});

test("update custom value: this sub-account's only", async () => {
  await q("INSERT INTO custom_values (id, sub_account_id, name, key, value) VALUES ('cv1', 'S1', 'Offer', 'offer', 'old'), ('cvX', 'S2', 'Offer', 'offer', 'theirs')");
  const wf = await flow("CV", on("tag_added", { tag: "cv" }), [step("update_custom_value", { custom_value_id: "cv1", value: "For {{first_name}}" }), step("send_sms", { mode: "inline", body: "Now: {{custom_values.offer}}" })]);
  const bad = await flow("CV foreign", on("tag_added", { tag: "cv" }), [step("update_custom_value", { custom_value_id: "cvX", value: "hacked" })]);
  await person({ first_name: "Cleo", phone: "+919800000077", tags: ["cv"] });
  await pump();
  assert.deepEqual((await q("SELECT id, value FROM custom_values ORDER BY id")).map((r) => [r.id, r.value]), [["cv1", "For Cleo"], ["cvX", "theirs"]]);
  assert.equal(sent.sms[0]?.message, "Now: For Cleo");
  assert.match((await messages(bad)).join(" "), /Custom value not found in this sub-account/);
  await stop(wf, bad);
});

test("membership access: taking it away from somebody who has none is not an error", async () => {
  const wf = await flow("Out", on("tag_added", { tag: "out" }), [step("membership_access", { action: "revoke", offer_id: "" })]);
  await person({ first_name: "Mem", email: "mem@x.test", tags: ["out"] });
  await pump();
  assert.match((await messages(wf)).join(" "), /is not a member - nothing to revoke/);
  await stop(wf);
});

test("two workflows that create contacts for each other stop after a few rounds", async () => {
  const a = await flow("Loop A", on("contact_created"), [step("create_contact", { email: "a{{email}}" })]);
  const b = await flow("Loop B", on("contact_created"), [step("create_contact", { email: "b{{email}}" })]);
  await person({ first_name: "Loop", email: "loop@x.test" });
  assert.equal(await pump(), true, "it comes to rest");
  const n = (await q("SELECT 1 FROM contacts WHERE sub_account_id = 'S1' AND email LIKE '%loop@x.test'")).length;
  assert.ok(n >= 3 && n <= 12, `${n} contacts`);
  await stop(a, b);
});

test("files from Media Storage go out with an email and a text; another sub-account's file never does", async () => {
  const bytes = Buffer.from("%PDF-1.4 hello");
  await writeBuffer(files, "accounts/S1/media/root/price.pdf", bytes);
  await writeBuffer(files, "accounts/S1/media/root/a b.png", bytes);
  await q(`INSERT INTO media_files (id, sub_account_id, name, storage_path, content_type, size) VALUES
    ('mfw1', 'S1', 'price.pdf', 'accounts/S1/media/root/price.pdf', 'application/pdf', 14),
    ('mfw2', 'S1', 'a b.png', 'accounts/S1/media/root/a b.png', 'image/png', 14),
    ('mfwX', 'S2', 'secret.pdf', 'accounts/S2/media/root/secret.pdf', 'application/pdf', 14)`);
  const wf = await flow("Files", on("tag_added", { tag: "files" }), [
    step("send_email", { mode: "inline", subject: "Prices", body: "See attached", body_format: "text", attachments: [{ media_id: "mfw1", name: "renamed.pdf" }, { media_id: "mfw2" }] }),
    step("send_sms", { mode: "inline", body: "", attachments: [{ media_id: "mfw2" }] }),
  ]);
  const bad = await flow("Files foreign", on("tag_added", { tag: "files" }), [step("send_email", { mode: "inline", subject: "Prices", body: "x", attachments: [{ media_id: "mfwX" }] })]);
  const c = await person({ first_name: "Fil", email: "fil@x.test", phone: "+919800000078", tags: ["files"] });
  await pump();
  assert.equal((await runs(wf))[0].status, "success", JSON.stringify((await runs(wf))[0].steps));
  assert.equal(sent.email.length, 1);
  assert.deepEqual(sent.email[0].attachments.map((x) => [x.filename, x.contentType, Buffer.compare(x.content, bytes)]), [["price.pdf", "application/pdf", 0], ["a b.png", "image/png", 0]]);
  assert.deepEqual(sent.sms[0].mediaUrls, ["https://api.example.test/api/v1/files/accounts/S1/media/root/a%20b.png"]);
  assert.match((await messages(bad)).join(" "), /Not sent: An attached file is not in this sub-account's Media Storage/);
  const [mail] = await q("SELECT data FROM activities WHERE sub_account_id = 'S1' AND contact_id = $1 AND type = 'email' ORDER BY created_at LIMIT 1", [c.id]);
  assert.deepEqual(mail.data.attachments.map((x) => x.name), ["price.pdf", "a b.png"]);
  await stop(wf, bad);
});

test("a webhook's answer can be saved in a custom value", async () => {
  await q("INSERT INTO custom_values (id, sub_account_id, name, key, value) VALUES ('cvHook', 'S1', 'Score', 'score', '')");
  const wf = await flow("Hook", on("tag_added", { tag: "hook" }), [step("custom_webhook", { method: "POST", url: "https://hooks.example.test/x", response_map: [{ path: "score", target: "custom_values.cvHook" }] })]);
  await person({ first_name: "Hook", tags: ["hook"] });
  await pump();
  assert.equal((await q("SELECT value FROM custom_values WHERE id = 'cvHook'"))[0].value, "42", (await messages(wf)).join(" "));
  await stop(wf);
});
