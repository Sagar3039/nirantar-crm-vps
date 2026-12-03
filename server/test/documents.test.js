/** Documents & Contracts on a real PostgreSQL: records API, send, public signing, void / remind, sweep, payment, workflow step. */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { documentsService, sendDocumentAction, documentPaymentHandler } from "../src/documents/index.js";
import { eventsFromOutbox } from "../src/workflows/sources.js";
import { actionFor, previewAction } from "../src/workflows/actions.js";

Object.assign(USERS, {
  docNoRecord: { status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { payments: { record_payments: false } } },
});

const mails = [];
const texts = [];
let now = Date.parse("2026-11-20T10:00:00.000Z");
const filesDir = fs.mkdtempSync(path.join(os.tmpdir(), "docs-files-"));
const config = {
  logger: false, streamSecret: "s", corsOrigins: [], publicBaseUrl: "https://crm.example.test", publicApiUrl: "https://crm.example.test/api",
  files: { dir: filesDir, secret: "files-secret" }, emailTransport: null, paymentsNotify: { email: null, sms: null }, billingMailer: null,
  clock: () => now,
  documentsDeps: {
    sendEmail: async (m) => { mails.push(m); return { id: `m${mails.length}` }; },
    sendSms: async (m) => { texts.push(m); return { sid: `s${texts.length}` }; },
  },
};

let db;
let app;
before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  await db.pool.query(
    `INSERT INTO contacts (id, sub_account_id, agency_id, first_name, last_name, email, phone) VALUES
     ('c1', 'S1', 'A1', 'Asha', 'Rao', 'asha@example.test', '+919800000001'), ('c2', 'S1', 'A1', 'Dnd', 'Person', 'dnd@example.test', '+919800000002')`,
  );
  await db.pool.query(`UPDATE contacts SET dnd_settings = '{"all": true}' WHERE id = 'c2'`);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
  fs.rmSync(filesDir, { recursive: true, force: true });
});

const blocks = [
  { id: "b1", type: "heading", text: "Agreement for {{contact.first_name}}", level: 1 },
  { id: "b2", type: "text", html: "<p>Hello <script>x</script>{{contact.first_name}}</p>" },
  { id: "b3", type: "pricing", items: [{ id: "i1", name: "Setup", quantity: 1, unit_price: 1500 }], currency: "INR", tax_percent: 0 },
  { id: "b4", type: "field", field: { id: "f_sig", kind: "signature", label: "Signature", required: true, role_id: "client" } },
  { id: "b5", type: "field", field: { id: "f_date", kind: "date_signed", label: "Date", role_id: "client" } },
];
const draft = (extra = {}) => ({
  name: "Agreement - {{contact.first_name}}", kind: "contract", status: "draft", blocks, roles: [{ id: "client", label: "Client" }],
  recipients: [{ id: "r1", role_id: "client", contact_id: "c1", name: "Asha Rao", email: "asha@example.test", channel: "email" }],
  contact_id: "c1", field_values: {}, signing_order: "parallel", ...extra,
});
const call = (name, body, uid = "agencyOwner") => app.inject({ method: "POST", url: `/v1/callables/${name}`, headers: auth(uid), payload: { accountId: "S1", ...body } });
const ok = async (p) => { const r = await p; assert.ok(r.statusCode < 300, `${r.statusCode} ${r.body}`); return r.json(); };
const pub = (op, opts = {}) => app.inject({ method: opts.body ? "POST" : "GET", url: `/v1/public/documents/${op}${opts.t ? `?t=${opts.t}` : ""}`, payload: opts.body, headers: { "user-agent": "test-agent", origin: "https://agency.example.test" } });
const tokenFrom = (m) => /\/sign\/([A-Za-z0-9_-]{43})/.exec(m.html || m.text)[1];
const PNG = `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(80, 1)]).toString("base64")}`;
const workflowEvents = async (type) => (await db.pool.query("SELECT * FROM outbox WHERE topic = 'workflow.event' AND after->>'type' = $1 ORDER BY id", [type])).rows;

describe("records API (firestore.rules Document / DocumentTemplate)", () => {
  test("drafts: create, edit, permission and draft rules, list, delete", async () => {
    const { id } = await ok(app.inject({ method: "POST", url: "/v1/accounts/S1/documents", headers: auth("staff"), payload: draft() }));
    const got = await ok(app.inject({ method: "GET", url: `/v1/accounts/S1/documents/${id}`, headers: auth("viewer") }));
    assert.equal(got.document.sub_account_id, "S1");
    assert.equal(got.document.agency_id, "A1");
    assert.equal(got.document.created_by, "staff");
    for (const [uid, code] of [["docNoRecord", 403], ["viewer", 403], ["outsider", 403]]) {
      const r = await app.inject({ method: "POST", url: "/v1/accounts/S1/documents", headers: auth(uid), payload: draft() });
      assert.equal(r.statusCode, code, uid);
    }
    const bad = await app.inject({ method: "POST", url: "/v1/accounts/S1/documents", headers: auth("staff"), payload: draft({ token_hashes: ["x"] }) });
    assert.equal(bad.statusCode, 400);
    const signed = await app.inject({ method: "POST", url: "/v1/accounts/S1/documents", headers: auth("staff"), payload: draft({ field_values: { f: 1 } }) });
    assert.equal(signed.statusCode, 400);
    await ok(app.inject({ method: "PATCH", url: `/v1/accounts/S1/documents/${id}`, headers: auth("staff"), payload: { name: "Renamed" } }));
    const list = await ok(app.inject({ method: "GET", url: "/v1/accounts/S1/documents?contact_id=c1", headers: auth("staff") }));
    assert.ok(list.documents.some((d) => d.id === id && d.name === "Renamed"));
    assert.equal((await app.inject({ method: "GET", url: "/v1/accounts/S2/documents", headers: auth("staff") })).statusCode, 403);
    // Delete needs an explicit Payments delete grant (staff do not have it); the agency owner can.
    assert.equal((await app.inject({ method: "DELETE", url: `/v1/accounts/S1/documents/${id}`, headers: auth("staff") })).statusCode, 403);
    await ok(app.inject({ method: "DELETE", url: `/v1/accounts/S1/documents/${id}`, headers: auth("agencyOwner") }));
  });

  test("templates: fixed-id seeding, edit, soft delete, other sub-accounts refused", async () => {
    await ok(app.inject({ method: "POST", url: "/v1/accounts/S1/document-templates", headers: auth("staff"), payload: { id: "starter_S1_nda", name: "NDA", blocks, roles: [{ id: "client", label: "Client" }] } }));
    await ok(app.inject({ method: "PATCH", url: "/v1/accounts/S1/document-templates/starter_S1_nda", headers: auth("staff"), payload: { deleted_at: "2026-11-20T00:00:00Z" } }));
    const list = await ok(app.inject({ method: "GET", url: "/v1/accounts/S1/document-templates", headers: auth("staff") }));
    assert.equal(list.templates.find((t) => t.id === "starter_S1_nda").deleted_at, "2026-11-20T00:00:00Z");
    const steal = await app.inject({ method: "POST", url: "/v1/accounts/S2/document-templates", headers: auth("otherOwner"), payload: { id: "starter_S1_nda", name: "x" } });
    assert.equal(steal.statusCode, 409);
  });
});

describe("send and sign (vendored functions/src/documents)", () => {
  let id;
  let token;
  test("send: merge tags, link by email, events, workflow event", async () => {
    ({ id } = await ok(app.inject({ method: "POST", url: "/v1/accounts/S1/documents", headers: auth("staff"), payload: draft({ payment: { enabled: true } }) })));
    const r = await ok(call("documentSend", { documentId: id, origin: "https://crm.example.test" }, "staff"));
    assert.equal(r.status, "sent");
    assert.equal(r.sent, 1);
    const mail = mails.at(-1);
    assert.equal(mail.to, "asha@example.test");
    assert.match(mail.subject, /Agreement - Asha/);
    token = tokenFrom(mail);
    const stored = (await db.pool.query("SELECT doc FROM app_documents WHERE id = $1", [id])).rows[0].doc;
    assert.equal(stored.status, "sent");
    assert.equal(stored.name, "Agreement - Asha");
    assert.equal(stored.blocks[0].text, "Agreement for Asha");
    assert.doesNotMatch(JSON.stringify(stored.blocks), /<script>/);
    assert.equal(stored.token_hashes.length, 1);
    assert.equal(stored.recipients[0].delivery.status, "sent");
    const ev = await workflowEvents("document_sent");
    assert.equal(ev.length, 1);
    assert.equal(ev[0].after.contact_id, "c1");
    const [engineEvent] = eventsFromOutbox(ev[0]);
    assert.equal(engineEvent.type, "document_sent");
    assert.equal(engineEvent.payload.document_id, id);
    assert.equal((await call("documentSend", { documentId: id, origin: "https://crm.example.test" }, "staff")).statusCode, 409);
    assert.equal((await call("documentSend", { documentId: id, origin: "https://crm.example.test" }, "docNoRecord")).statusCode, 403);
    const contact = (await db.pool.query("SELECT last_activity_type FROM contacts WHERE id = 'c1'")).rows[0];
    assert.notEqual(contact.last_activity_type, "document", "a document event is not last activity (only messages and calls)");
  });

  test("public page: view, bad tokens, sign with a drawn signature -> completed, invoice, final copy", async () => {
    const bad = await pub("doc", { t: "x".repeat(43) });
    assert.equal(bad.statusCode, 404);
    assert.equal(bad.json().code, "invalid");
    const view = await pub("doc", { t: token });
    assert.equal(view.statusCode, 200, view.body);
    assert.equal(view.headers["access-control-allow-origin"], "https://agency.example.test");
    assert.equal(view.headers["cache-control"], "no-store");
    const v = view.json();
    assert.equal(v.document.name, "Agreement - Asha");
    assert.equal(v.canSign, true);
    assert.equal((await workflowEvents("document_viewed")).length, 1);
    const noConsent = await pub("sign", { body: { t: token, values: {}, signature: { type: "draw", data: PNG } } });
    assert.equal(noConsent.statusCode, 400);
    assert.equal(noConsent.json().code, "consent");
    const signed = await pub("sign", { body: { t: token, values: {}, signature: { type: "draw", data: PNG }, consent: true } });
    assert.equal(signed.statusCode, 200, signed.body);
    const s = signed.json();
    assert.equal(s.status, "completed");
    assert.equal(s.completed, true);
    assert.match(s.payUrl, /^https:\/\/crm\.example\.test\/pay\/invoice\//);
    const doc = (await db.pool.query("SELECT doc FROM app_documents WHERE id = $1", [id])).rows[0].doc;
    assert.ok(doc.final_hash);
    assert.match(doc.field_values.f_sig.value, /\/api\/v1\/files\/accounts\/S1\/documents\//);
    assert.ok(fs.existsSync(path.join(filesDir, "accounts", "S1", "documents", id)));
    const inv = (await db.pool.query("SELECT * FROM pay_invoices WHERE id = $1", [doc.payment.invoice_id])).rows[0];
    assert.equal(inv.total_cents, "150000");
    assert.equal(inv.doc.document_id, id);
    assert.equal(inv.status, "sent");
    assert.equal((await workflowEvents("document_signed")).length, 1);
    assert.equal((await workflowEvents("document_completed")).length, 1);
    const bell = (await db.pool.query("SELECT * FROM staff_notifications WHERE record_id = $1", [id])).rows;
    assert.ok(bell.some((b) => b.user_id === "staff" && /Signed/.test(b.title)));
    const final = await pub("final", { t: token });
    assert.equal(final.statusCode, 200, final.body);
    const f = final.json();
    assert.match(JSON.stringify(f), /data:image\/png;base64/);
    assert.ok(f.events.some((e) => e.type === "completed"));
    const again = await pub("sign", { body: { t: token, values: {}, signature: { type: "draw", data: PNG }, consent: true } });
    assert.equal(again.statusCode, 409);
    // Paying the invoice marks the document paid (outbox handler).
    const before = { ...inv };
    const after = { ...inv, status: "paid", doc: { ...inv.doc, status: "paid", paid_at: "2026-11-21T00:00:00.000Z" } };
    await db.pool.query("BEGIN");
    await documentPaymentHandler().handle({ topic: "invoice.updated", entity_id: inv.id, before, after }, db.pool);
    await db.pool.query("COMMIT");
    const paid = (await db.pool.query("SELECT doc FROM app_documents WHERE id = $1", [id])).rows[0].doc;
    assert.equal(paid.payment.status, "paid");
    const ev = (await db.pool.query("SELECT doc FROM app_document_events WHERE id = $1", [`paid_${inv.id}`])).rows[0].doc;
    assert.equal(ev.detail.amount, 1500);
    const list = await ok(app.inject({ method: "GET", url: `/v1/accounts/S1/documents/${id}/events`, headers: auth("viewer") }));
    assert.deepEqual([...new Set(list.events.map((e) => e.type))].sort(), ["completed", "paid", "sent", "signed", "viewed"]);
  });

  test("decline, void, remind, signing link, DND", async () => {
    const mk = async (extra) => (await ok(app.inject({ method: "POST", url: "/v1/accounts/S1/documents", headers: auth("staff"), payload: draft(extra) }))).id;
    const d1 = await mk();
    await ok(call("documentSend", { documentId: d1, origin: "https://crm.example.test" }, "staff"));
    const t1 = tokenFrom(mails.at(-1));
    const rem = await ok(call("documentRemind", { documentId: d1 }, "staff"));
    assert.equal(rem.reminded, 1);
    const t1b = tokenFrom(mails.at(-1));
    assert.notEqual(t1b, t1);
    const link = await ok(call("documentSigningLink", { documentId: d1, recipientId: "r1", origin: "https://crm.example.test" }, "staff"));
    assert.match(link.url, /\/sign\//);
    const dec = await pub("decline", { body: { t: link.url.split("/sign/")[1], reason: "Not now" } });
    assert.equal(dec.statusCode, 200, dec.body);
    assert.equal(dec.json().status, "declined");
    assert.equal((await workflowEvents("document_declined")).length, 1);
    const d2 = await mk();
    await ok(call("documentSend", { documentId: d2, origin: "https://crm.example.test" }, "staff"));
    const t2 = tokenFrom(mails.at(-1));
    const v = await ok(call("documentVoid", { documentId: d2, reason: "Mistake", notify: true }, "staff"));
    assert.equal(v.status, "voided");
    assert.equal((await pub("doc", { t: t2 })).statusCode, 404);
    // A contact with Do Not Disturb on all channels is not emailed.
    const d3 = await mk({ contact_id: "c2", recipients: [{ id: "r1", role_id: "client", contact_id: "c2", name: "Dnd Person", email: "dnd@example.test", channel: "email" }] });
    const sent = mails.length;
    const r3 = await ok(call("documentSend", { documentId: d3, origin: "https://crm.example.test" }, "staff"));
    assert.equal(r3.sent, 0);
    assert.equal(mails.length, sent);
  });

  test("daily sweep: expiry and automatic reminders", async () => {
    const id2 = (await ok(app.inject({ method: "POST", url: "/v1/accounts/S1/documents", headers: auth("staff"), payload: draft({ expires_at: "2026-11-25T00:00:00.000Z", reminders: { enabled: true, every_days: 2, max: 3 } }) }))).id;
    await ok(call("documentSend", { documentId: id2, origin: "https://crm.example.test" }, "staff"));
    const svc = documentsService(db.pool, config);
    now += 3 * 86400000;
    const s1 = await svc.sweep();
    assert.equal(s1.reminded, 1, JSON.stringify(s1));
    now += 3 * 86400000;
    const s2 = await svc.sweep();
    assert.ok(s2.expired >= 1, JSON.stringify(s2));
    assert.equal((await db.pool.query("SELECT doc->>'status' AS s FROM app_documents WHERE id = $1", [id2])).rows[0].s, "expired");
  });
});

describe("workflow step send_document", () => {
  test("registered: preview, send once per step, failures", async () => {
    await ok(app.inject({ method: "POST", url: "/v1/accounts/S1/document-templates", headers: auth("staff"), payload: { id: "tpl1", name: "Welcome {{contact.first_name}}", blocks, roles: [{ id: "client", label: "Client" }] } }));
    const def = actionFor("send_document");
    assert.equal(def.idempotent, true);
    const contact = (await db.pool.query("SELECT id, first_name, last_name, email, phone FROM contacts WHERE id = 'c1'")).rows[0];
    const run = { runId: "run1", automation: { id: "wf1", sub_account_id: "S1", owner_uid: "staff", name: "WF" }, contact, subAccount: { id: "S1", agency_id: "A1", name: "Sub One" } };
    const x = { cfg: { template_id: "tpl1", channel: "email" }, run, node: { id: "n1", type: "send_document" }, db: db.pool, key: "run1:n1:1", isTest: false };
    const p = await previewAction({ id: "n1", type: "send_document", config: x.cfg }, run, {}, {}, db.pool);
    assert.equal(p.outcome, "would_run", p.detail);
    assert.match(p.detail, /Would send "Welcome/);
    const a = sendDocumentAction(db.pool, config, {});
    const plan = await a.prepare(x);
    const out = await a.send(x, plan);
    assert.equal(out.sent, 1);
    assert.match(a.record(null, x, plan, out), /sent for signature to Asha Rao by email/);
    const again = await a.send(x, plan);
    assert.equal(again.already, true);
    const docs = (await db.pool.query("SELECT doc FROM app_documents WHERE doc @> '{\"automation_id\": \"wf1\"}'")).rows;
    assert.equal(docs.length, 1);
    const ev = (await workflowEvents("document_sent")).at(-1);
    assert.equal(ev.actor.type, "workflow");
    assert.equal(eventsFromOutbox(ev)[0].sourceAutomationId, "wf1");
    await assert.rejects(a.prepare({ ...x, cfg: {} }), /choose a template/);
    await assert.rejects(a.prepare(x, {}).then(() => sendDocumentAction(db.pool, config, { AUTOMATED_SENDS: "off" }).prepare(x)), /AUTOMATED_SENDS=off/);
  });
});
