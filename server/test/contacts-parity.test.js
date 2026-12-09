/**
 * HighLevel parity of the Contacts list and the contact page (docs/vps/PARITY_CONTACTS.md) on a real PostgreSQL:
 * every feature is checked end to end (saved, read back, the side effect happened), not only that a route answers.
 *
 *   prev / next through the list ("Contact Details 2/5 < >"), followers, multiple emails / phones, DND per channel,
 *   email verification (one contact and the bulk job; "Exclude from email verification"), the export job (CSV with
 *   custom fields, downloadable), Trigger automation / Remove from workflow as bulk jobs, merge moving conversations,
 *   notes, tasks, opportunities, appointments, files and tags, the contact's audit log.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { createWorker } from "../src/events/worker.js";
import { auditEntriesHandler } from "../src/admin/audit.js";
import { setEmailResolver, verifyEmailAddress, csvCell, pruneExports } from "../src/jobs/contactParityHandlers.js";
import { createRunner } from "../src/workflows/runner.js";
import { workflowServices } from "../src/workflows/services.js";
import { workflowHandlers } from "../src/workflows/handler.js";

let db;
let app;
let runner;
const fakeDns = {
  async resolveMx(d) {
    if (d === "good.test" || d === "mailinator.com") return [{ exchange: `mx.${d}`, priority: 10 }];
    if (d === "slow.test") { const e = new Error("timeout"); e.code = "ETIMEOUT"; throw e; }
    if (d === "anoonly.test") { const e = new Error("no mx"); e.code = "ENODATA"; throw e; }
    const e = new Error("nx"); e.code = "ENOTFOUND"; throw e;
  },
  async resolve4(d) {
    if (d === "anoonly.test") return ["192.0.2.1"];
    const e = new Error("nx"); e.code = "ENOTFOUND"; throw e;
  },
};

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  setEmailResolver(fakeDns);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [] } });
  await app.ready();
  runner = createJobRunner({ pool: db.pool });
});
after(async () => {
  setEmailResolver(null);
  await app?.close();
  await db?.stop();
});

const call = (method, url, uid = "agencyOwner", body) => app.inject({ method, url, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (method, url, body, uid = "agencyOwner", code = 200) => {
  const r = await call(method, url, uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
const q = (sql, vals) => db.pool.query(sql, vals).then((r) => r.rows);
const make = (body) => ok("POST", "/v1/accounts/S1/contacts", body, "agencyOwner", 201).then((r) => r.contact);
const drain = async () => { while (await runner.runOnce()); };
const job = async (body) => {
  const r = await ok("POST", "/v1/accounts/S1/jobs/contacts", body, "agencyOwner", 201);
  await drain();
  return (await ok("GET", `/v1/accounts/S1/jobs/${r.actionId}`)).job;
};

describe("contact detail fields", () => {
  test("followers, extra emails / phones, date of birth, contact type and source are saved and read back", async () => {
    const c = await make({ first_name: "Fiona", email: "fiona@good.test", phone: "+919800000101" });
    await ok("PATCH", `/v1/accounts/S1/contacts/${c.id}`, {
      followers: ["staff", "subAdmin"], additional_emails: ["fi@good.test", "fiona.work@good.test"], additional_phones: ["+919800000102"],
      phone_labels: { "+919800000101": "mobile", "+919800000102": "work" }, date_of_birth: "1990-04-02", status: "customer", source: "Referral",
    });
    const back = (await ok("GET", `/v1/accounts/S1/contacts/${c.id}`)).contact;
    assert.deepEqual(back.followers, ["staff", "subAdmin"]);
    assert.deepEqual(back.additional_emails, ["fi@good.test", "fiona.work@good.test"]);
    assert.deepEqual(back.additional_phones, ["+919800000102"]);
    assert.deepEqual(back.phone_labels, { "+919800000101": "mobile", "+919800000102": "work" });
    assert.deepEqual([back.date_of_birth, back.status, back.source], ["1990-04-02", "customer", "Referral"]);
    // Inbound matching and duplicate checks find the contact by its main phone.
    const found = (await ok("POST", "/v1/accounts/S1/contacts/by-keys", { emails: ["FIONA@good.test"], phones: ["9800000101"] })).contacts;
    assert.deepEqual(found.map((x) => x.id), [c.id]);
  });

  test("DND per channel: saved one channel at a time (the others kept) and read back", async () => {
    // Enforcement on sending: SMS / WhatsApp (conversations.test.js "DND"), email (conversationEmail.js, email
    // dispatcher), calls (conversations.test.js "voice-outbound: a contact with Do Not Disturb for calls").
    const c = await make({ first_name: "Dee", email: "dee@good.test", phone: "+919800000111" });
    await ok("PATCH", `/v1/accounts/S1/contacts/${c.id}`, { "dnd_settings.sms": true });
    await ok("PATCH", `/v1/accounts/S1/contacts/${c.id}`, { "dnd_settings.email": true, "dnd_settings.calls": true });
    await ok("PATCH", `/v1/accounts/S1/contacts/${c.id}`, { "dnd_settings.calls": false });
    const back = (await ok("GET", `/v1/accounts/S1/contacts/${c.id}`)).contact;
    assert.deepEqual(back.dnd_settings, { sms: true, email: true, calls: false });
  });
});

describe("owner / follower pickers", () => {
  test("assignees (server/src/records/assignees.js): the people the owner / followers pickers offer", async () => {
    await db.pool.query("UPDATE users SET full_name = 'Sam Staff', email = 'sam@example.test' WHERE id = 'staff'");
    const r = await ok("GET", "/v1/accounts/S1/assignees", undefined, "staff");
    const ids = r.users.map((u) => u.id);
    assert.ok(ids.includes("staff") && ids.includes("subAdmin") && ids.includes("agencyOwner"), ids.join(","));
    assert.ok(!ids.includes("outsider") && !ids.includes("pending") && !ids.includes("otherOwner"));
    assert.equal(r.users.find((u) => u.id === "staff").name, "Sam Staff");
    assert.equal((await call("GET", "/v1/accounts/S1/assignees", "outsider")).statusCode, 403);
  });

  test("assignees: one entry per person when two user rows share an email (any case)", async () => {
    await db.pool.query("UPDATE users SET full_name = 'Sam Staff', email = 'sam@example.test' WHERE id = 'staff'");
    const before = (await db.pool.query("SELECT email FROM users WHERE id = 'subAdmin'")).rows[0]?.email ?? null;
    await db.pool.query("UPDATE users SET email = 'SAM@Example.test' WHERE id = 'subAdmin'");
    try {
      const r = await ok("GET", "/v1/accounts/S1/assignees", undefined, "staff");
      const sams = r.users.filter((u) => String(u.email || "").toLowerCase() === "sam@example.test");
      assert.equal(sams.length, 1, JSON.stringify(r.users));
      assert.equal(new Set(r.users.map((u) => u.id)).size, r.users.length);
    } finally {
      await db.pool.query("UPDATE users SET email = $1 WHERE id = 'subAdmin'", [before]);
    }
  });
});

describe("prev / next through the list", () => {
  let ids;
  before(async () => {
    await db.pool.query("DELETE FROM contacts WHERE sub_account_id = 'S1'");
    ids = [];
    for (let i = 0; i < 5; i++) {
      const c = await make({ first_name: `N${i}`, last_name: String.fromCharCode(69 - i), tags: i % 2 ? ["odd"] : ["even"] });
      await db.pool.query("UPDATE contacts SET created_at = now() - make_interval(mins => $2) WHERE id = $1", [c.id, 50 - i]);
      ids.push(c.id);
    }
  });

  test("newest first (the list's default): position, total, previous and next", async () => {
    const newest = [...ids].reverse();
    const mid = await ok("GET", `/v1/accounts/S1/contacts/${newest[2]}/neighbours`);
    assert.deepEqual(mid, { prevId: newest[1], nextId: newest[3], position: 3, total: 5 });
    const first = await ok("GET", `/v1/accounts/S1/contacts/${newest[0]}/neighbours`);
    assert.deepEqual([first.prevId, first.nextId, first.position], [null, newest[1], 1]);
    const last = await ok("GET", `/v1/accounts/S1/contacts/${newest[4]}/neighbours`);
    assert.deepEqual([last.prevId, last.nextId, last.position], [newest[3], null, 5]);
  });

  test("the list's filters and sort travel along (tag filter, last name A-Z)", async () => {
    const odd = await ok("GET", `/v1/accounts/S1/contacts/${ids[3]}/neighbours?tag=odd`);
    assert.deepEqual(odd, { prevId: null, nextId: ids[1], position: 1, total: 2 });
    // last names: N0=E, N1=D, N2=C, N3=B, N4=A
    const az = await ok("GET", `/v1/accounts/S1/contacts/${ids[2]}/neighbours?sort=last_name&direction=asc`);
    assert.deepEqual(az, { prevId: ids[3], nextId: ids[1], position: 3, total: 5 });
    // a contact the filter no longer matches has no place in that list
    const out = await ok("GET", `/v1/accounts/S1/contacts/${ids[2]}/neighbours?tag=odd`);
    assert.equal(out.position, null);
  });

  test("tenant scoped", async () => {
    assert.equal((await call("GET", `/v1/accounts/S2/contacts/${ids[0]}/neighbours`, "otherOwner")).statusCode, 404);
    assert.equal((await call("GET", `/v1/accounts/S1/contacts/${ids[0]}/neighbours`, "outsider")).statusCode, 403);
  });
});

describe("email verification", () => {
  test("the rules: invalid syntax / domain, risky role / throw-away / no MX, unknown on a DNS timeout, valid", async () => {
    const v = (e) => verifyEmailAddress(e, fakeDns).then((r) => r.status);
    assert.equal(await v("not an email"), "invalid");
    assert.equal(await v("a@nowhere.test"), "invalid");
    assert.equal(await v("info@good.test"), "risky");
    assert.equal(await v("x@mailinator.com"), "risky");
    assert.equal(await v("x@anoonly.test"), "risky");
    assert.equal(await v("x@slow.test"), "unknown");
    assert.equal(await v("Person@Good.test"), "valid");
  });

  test("one contact: checked now, the result kept on the contact; excluded contacts are refused", async () => {
    const c = await make({ first_name: "Vera", email: "vera@good.test" });
    const r = await ok("POST", `/v1/accounts/S1/contacts/${c.id}/verify-email`, {});
    assert.equal(r.verification.status, "valid");
    assert.equal((await ok("GET", `/v1/accounts/S1/contacts/${c.id}`)).contact.email_verification.status, "valid");
    await ok("PATCH", `/v1/accounts/S1/contacts/${c.id}`, { email_verification_excluded: true });
    assert.equal((await call("POST", `/v1/accounts/S1/contacts/${c.id}/verify-email`, "agencyOwner", {})).statusCode, 400);
    assert.equal((await call("POST", `/v1/accounts/S1/contacts/${c.id}/verify-email`, "viewer", {})).statusCode, 403);
  });

  test("bulk 'Verify email addresses' job: counts per result, excluded and email-less contacts skipped", async () => {
    const a = await make({ first_name: "A", email: "a@good.test" });
    const b = await make({ first_name: "B", email: "b@nowhere.test" });
    const c = await make({ first_name: "C" });
    const d = await make({ first_name: "D", email: "d@good.test", email_verification_excluded: true });
    const j = await job({ op: "verify_email", ids: [a.id, b.id, c.id, d.id] });
    assert.equal(j.status, "completed");
    assert.deepEqual([j.stats.valid, j.stats.invalid, j.stats.skipped, j.stats.succeeded], [1, 1, 2, 2]);
    const rows = await q("SELECT id, extra -> 'email_verification' ->> 'status' AS s FROM contacts WHERE id = ANY ($1::text[])", [[a.id, b.id, c.id, d.id]]);
    const by = Object.fromEntries(rows.map((r) => [r.id, r.s]));
    assert.deepEqual([by[a.id], by[b.id], by[c.id], by[d.id]], ["valid", "invalid", null, null]);
  });
});

describe("export (server job, CSV with custom fields)", () => {
  test("filtered set -> CSV download with the custom field columns; tenant and permission checks", async () => {
    await db.pool.query("INSERT INTO custom_field_defs (id, sub_account_id, object_type, name, field_type) VALUES ('cfBudget00000000001', 'S1', 'contact', 'Budget', 'number'), ('cfDeal000000000001', 'S1', 'opportunity', 'Deal Only', 'text')");
    const x = await make({ first_name: "Exp", last_name: "One", email: "exp1@good.test", tags: ["export-me", "vip"], custom_fields: { cfBudget00000000001: 5000 } });
    const y = await make({ first_name: "=cmd", last_name: "Two, Jr", email: "exp2@good.test", tags: ["export-me"] });
    await make({ first_name: "Not", tags: ["other"] });
    const j = await job({ op: "export", filters: { tag: "export-me" } });
    assert.equal(j.status, "completed");
    assert.equal(j.stats.exported, 2);
    const r = await call("GET", `/v1/accounts/S1/jobs/${j.id}/export.csv`);
    assert.equal(r.statusCode, 200);
    assert.match(r.headers["content-type"], /text\/csv/);
    assert.match(r.headers["content-disposition"], /attachment; filename="contacts-/);
    const lines = r.body.replace(/^﻿/, "").split("\r\n");
    assert.equal(lines.length, 3);
    assert.ok(lines[0].startsWith("First Name,Last Name,Email,Phone"));
    assert.ok(lines[0].includes(",Budget,Contact ID"), "the contact custom field is a column");
    assert.ok(!lines[0].includes("Deal Only"), "opportunity fields are not");
    const one = lines.find((l) => l.includes("exp1@good.test"));
    assert.ok(one.includes('"export-me, vip"') && one.includes(",5000,") && one.endsWith(x.id));
    const two = lines.find((l) => l.includes("exp2@good.test"));
    assert.ok(two.startsWith("'=cmd,\"Two, Jr\""), "formulas are neutralised, commas quoted");
    assert.ok(two.endsWith(y.id));
    assert.equal((await call("GET", `/v1/accounts/S2/jobs/${j.id}/export.csv`, "otherOwner")).statusCode, 404);
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    // expired exports are gone
    await db.pool.query("UPDATE jobs SET created_at = now() - interval '8 days' WHERE id = $1", [j.id]);
    assert.ok((await pruneExports(db.pool)) >= 1);
    assert.equal((await call("GET", `/v1/accounts/S1/jobs/${j.id}/export.csv`)).statusCode, 410);
  });
});

describe("workflows from the list (Trigger automation) and the contact page", () => {
  let wf;
  const services = workflowServices({
    sms: { idempotent: false, async send() { return { id: "SM1", status: "sent" }; } },
    email: { idempotent: false, async send() { return { id: "EM1" }; } },
    http: { async request() { return { status: 200, body: "" }; } },
    templates: { async get() { return null; } },
  });
  before(async () => {
    const created = await ok("POST", "/v1/accounts/S1/workflows", { workflow: { name: "Nurture", triggers: [{ id: "t1", type: "tag_added", config: { tag: "never-used" } }], steps: [{ id: "w1", kind: "wait", config: { mode: "duration", amount: 2, unit: "days" } }], settings: { allow_reenrollment: false } } }, "agencyOwner", 201);
    wf = (await ok("POST", `/v1/accounts/S1/workflows/${created.workflow.id}/publish`, {})).workflow;
  });
  const pumpWorkflows = async () => {
    const r = createRunner({ pool: db.pool, services, owner: "t", leaseMs: 30000 });
    const w = createWorker({ pool: db.pool, handlers: workflowHandlers() });
    for (let i = 0; i < 10; i++) {
      let a = 0;
      for (let n; (n = await w.runOnce()) > 0;) a += n;
      if (!a && !(await r.drainOnce())) break;
    }
  };

  test("bulk add_to_workflow enrolls each contact once; remove_from_workflow takes them out", async () => {
    const a = await make({ first_name: "WfA" });
    const b = await make({ first_name: "WfB" });
    const j = await job({ op: "add_to_workflow", ids: [a.id, b.id, "zzzzzzzzzzzzzzzzzzzz"], params: { automationId: wf.id } });
    assert.equal(j.type, "contacts_add_to_workflow");
    assert.deepEqual([j.stats.added, j.stats.skipped], [2, 1]);
    assert.match(j.title, /Add to "Nurture"/);
    const runs = await q("SELECT contact_id, status FROM automation_runs WHERE automation_id = $1 ORDER BY contact_id", [wf.id]);
    assert.deepEqual(runs.map((r) => r.contact_id).sort(), [a.id, b.id].sort());
    const again = await job({ op: "add_to_workflow", ids: [a.id], params: { automationId: wf.id } });
    assert.equal(again.stats.added || 0, 0, "already in it");
    await pumpWorkflows();
    assert.deepEqual((await q("SELECT DISTINCT status FROM automation_runs WHERE automation_id = $1", [wf.id])).map((r) => r.status), ["waiting"]);
    const out = await job({ op: "remove_from_workflow", ids: [a.id], params: { automationId: wf.id } });
    assert.equal(out.stats.removed, 1);
    const after = await q("SELECT contact_id, status FROM automation_runs WHERE automation_id = $1", [wf.id]);
    assert.equal(after.find((r) => r.contact_id === a.id).status, "stopped");
    assert.equal(after.find((r) => r.contact_id === b.id).status, "waiting");
  });

  test("an unpublished / unknown workflow is refused up front", async () => {
    const c = await make({ first_name: "WfC" });
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/contacts", "agencyOwner", { op: "add_to_workflow", ids: [c.id], params: { automationId: "nopeNopeNopeNope0000" } })).statusCode, 404);
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/contacts", "agencyOwner", { op: "add_to_workflow", ids: [c.id], params: {} })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/jobs/contacts", "viewer", { op: "add_to_workflow", ids: [c.id], params: { automationId: wf.id } })).statusCode, 403);
  });
});

describe("merge contacts (server side)", () => {
  test("conversations, notes, tasks, opportunities, appointments, files and tags move to the kept contact", async () => {
    const keep = await make({ first_name: "Keep", email: "keep@good.test", phone: "+919800000201", tags: ["a"] });
    const dup = await make({ first_name: "Dup", email: "dup@good.test", phone: "+919800000202", tags: ["b"] });
    await db.pool.query(
      `INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, body, from_number, to_number)
       VALUES ('mergeSms000000000001', 'S1', $1, 'sms', 'inbound', 'received', 'hello', '+919800000202', '+15550001111')`, [dup.id]);
    await ok("POST", `/v1/accounts/S1/contacts/${dup.id}/notes`, { body: "Dup note" }, "agencyOwner", 201);
    const task = (await ok("POST", "/v1/accounts/S1/records/Task", { record: { title: "Call dup", contact_id: dup.id, status: "pending" } }, "agencyOwner", 201)).record;
    const file = (await ok("POST", "/v1/accounts/S1/records/ContactFile", { record: { name: "id.pdf", contact_id: dup.id } }, "agencyOwner", 201)).record;
    await db.pool.query("INSERT INTO pipelines (id, sub_account_id, name, stages) VALUES ('pMerge00000000000001', 'S1', 'P', '[]') ON CONFLICT DO NOTHING");
    await db.pool.query("INSERT INTO deals (id, sub_account_id, pipeline_id, title, contact_id, status) VALUES ('dMerge00000000000001', 'S1', 'pMerge00000000000001', 'Deal', $1, 'open')", [dup.id]);
    await db.pool.query("INSERT INTO appointments (id, sub_account_id, title, contact_id, start_time, end_time) VALUES ('apMerge0000000000001', 'S1', 'Visit', $1, now(), now() + interval '1 hour')", [dup.id]);

    const r = await ok("POST", "/v1/accounts/S1/contacts/merge", { primaryId: keep.id, duplicateIds: [dup.id] });
    assert.equal(r.mergedCount, 1);
    assert.deepEqual([r.moved.deals, r.moved.appointments, r.moved.records], [1, 1, 2]);
    const kept = (await ok("GET", `/v1/accounts/S1/contacts/${keep.id}`)).contact;
    assert.deepEqual(kept.tags.sort(), ["a", "b"]);
    assert.ok(kept.additional_emails.includes("dup@good.test"));
    assert.equal((await call("GET", `/v1/accounts/S1/contacts/${dup.id}`)).statusCode, 404, "the duplicate is gone");
    const acts = (await ok("GET", `/v1/accounts/S1/contacts/${keep.id}/activities`)).activities;
    assert.ok(acts.some((a) => a.id === "mergeSms000000000001"), "the message moved");
    assert.ok(acts.some((a) => a.type === "note" && (a.description === "Dup note" || a.body === "Dup note")), "the note moved");
    const conv = await q("SELECT conv_key FROM conversations WHERE sub_account_id = 'S1' AND conv_key = ANY ($1::text[])", [[keep.id, dup.id]]);
    assert.deepEqual(conv.map((x) => x.conv_key), [keep.id], "the conversation is the kept contact's");
    assert.equal((await ok("GET", `/v1/accounts/S1/records/Task/${task.id}`)).record.contact_id, keep.id);
    assert.equal((await ok("GET", `/v1/accounts/S1/records/ContactFile/${file.id}`)).record.contact_id, keep.id);
    assert.equal((await q("SELECT contact_id FROM deals WHERE id = 'dMerge00000000000001'"))[0].contact_id, keep.id);
    assert.equal((await q("SELECT contact_id FROM appointments WHERE id = 'apMerge0000000000001'"))[0].contact_id, keep.id);
  });
});

describe("audit log of one contact", () => {
  test("created / edited entries for that contact only; admins only", async () => {
    const c = await make({ first_name: "Audit" });
    await ok("PATCH", `/v1/accounts/S1/contacts/${c.id}`, { last_name: "Trail" });
    const w = createWorker({ pool: db.pool, handlers: [auditEntriesHandler] });
    while ((await w.runOnce()) > 0);
    const r = await ok("GET", `/v1/accounts/S1/contacts/${c.id}/audit-logs`);
    assert.ok(r.items.length >= 1);
    assert.ok(r.items.every((e) => e.document_id === c.id));
    assert.ok(r.items.some((e) => /created/.test(e.action)));
    assert.equal((await call("GET", `/v1/accounts/S1/contacts/${c.id}/audit-logs`, "staff")).statusCode, 403);
  });
});
