/**
 * Documents & Contracts on the VPS (docs/vps/APPS.md). The Firebase logic (functions/src/documents/*: send, sign,
 * sweep, the public signing endpoint, payment after signing) is vendored unchanged in ./vendor and runs against the
 * apps document store (Document, DocumentTemplate, DocumentEvent tables of 952_apps_documents.sql). This file wires
 * its dependencies to the VPS modules:
 *   email        src/email/service.js (SES, the one send path)          sms     conversations deliverSms (Twilio)
 *   images       src/files/store.js (accounts/<a>/documents/<id>/...)    invoice payments service (save + send)
 *   workflows    crm_workflow_event() (document_sent / viewed / signed / completed / declined)
 *   rate limits  src/lib/rateLimit.js                                    bell    staff_notifications (apps/fb/notify.cjs)
 *
 * Routes (registration in src/app.js):
 *   POST /v1/callables/documentSend | documentVoid | documentRemind | documentSigningLink   (callable payloads)
 *   GET  /v1/accounts/:a/documents[?contact_id]  GET/PATCH/DELETE .../documents/:id  POST .../documents
 *   GET  /v1/accounts/:a/documents/:id/events
 *   GET  /v1/accounts/:a/document-templates  POST (id optional: starter templates use fixed ids)  PATCH/DELETE /:id
 *   GET/POST /v1/public/documents/doc | sign | decline | final         (no sign-in; the signing token is the key)
 * Worker: the daily sweep (expire, automatic reminders, invoice retry) every hour under an advisory lock, and the
 * outbox handler "document_payment" (an invoice of a document is paid -> the document shows Paid).
 * Workflow step send_document (registerWorkflowAction).
 */
import { createRequire } from "node:module";
import { appStore, registerCollections } from "../apps/store.js";
import { withTx } from "../db/tx.js";
import { hit } from "../lib/rateLimit.js";
import { isId, newId } from "../lib/ids.js";
import { checkLocks } from "../auth/permissions.js";
import { createMarketingContext } from "../email/register.js";
import { createConversationsContext } from "../conversations/context.js";
import { deliverSms } from "../conversations/send.js";
import { writeBuffer, readBuffer, stableUrl } from "../files/store.js";
import { genericDoc } from "../workflows/sources.js";
import { registerWorkflowAction } from "../workflows/actions.js";
import { failStep, memberName, displayName, contactName } from "../workflows/model.js";
import { activeTeamMember, userCanAccessSubAccount, loadUser } from "../workflows/context.js";
import { automatedSendsOff } from "../workflows/services.js";

const require = createRequire(import.meta.url);
const { createContext } = require("./vendor/context.cjs");
const { createSending } = require("./vendor/send.cjs");
const { createSigning } = require("./vendor/sign.cjs");
const { createSweep } = require("./vendor/sweep.cjs");
const { createPublicHandler } = require("./vendor/public.cjs");
const { documentPaymentUpdate } = require("./vendor/paymentSync.cjs");
const M = require("./vendor/model.cjs");

registerCollections({ Document: "app_documents", DocumentTemplate: "app_document_templates", DocumentEvent: "app_document_events" });

/* ---- the service ------------------------------------------------------------------------------------------------ */

/** Workflow events of the documents module: crm_workflow_event() with the workflow as actor when a workflow sent it. */
export async function emitEvents(pool, events, eventId) {
  const out = [];
  for (const [i, e] of events.entries()) {
    if (!e?.subAccountId || !e.type) continue;
    const actor = e.sourceAutomationId ? { type: "workflow", id: e.sourceAutomationId, hops: 1 } : { type: "system", source: "documents" };
    const key = events.length > 1 ? `${eventId}_${i}` : eventId;
    await withTx(pool, actor, (tx) => tx.query("SELECT crm_workflow_event($1, $2, $3, $4, $5, $6, $7)", [
      e.subAccountId, e.type, e.contactId || null, e.payload || {}, { collection: e.collection || "Document", id: e.recordId || null }, key, e.contactEmail || null,
    ]));
    out.push(key);
  }
  return out;
}

/** The {{...}} context documents render with (templateRender normalize): contact, sender, sub-account, opportunity. */
export function mergeContextOf({ subAccountId, subAccount, contact, user, opportunity }) {
  return {
    contact: contact || {}, user: user || {}, location: subAccount ? { ...subAccount } : { id: subAccountId },
    customValues: {}, customFieldKeys: null, triggerLinks: null, extra: {}, opportunity: opportunity || {}, trigger: {}, ai: { output: "" },
  };
}

const services = new WeakMap();

/** One documents service per pool + config (tests pass fakes in config.documentsDeps). */
export function documentsService(pool, config = {}, env = process.env) {
  const byConfig = services.get(pool) || new WeakMap();
  services.set(pool, byConfig);
  if (byConfig.has(config)) return byConfig.get(config);
  const mk = createMarketingContext({ pool, config, env });
  let conversations = null;
  const appUrl = () => String(env.APP_ORIGIN || config.publicBaseUrl || "").replace(/\/+$/, "");
  const deps = {
    db: appStore(pool),
    now: config.clock || (() => Date.now()),
    sendEmail: async ({ accountId, to, subject, html, text, replyTo, senderName }) => {
      if (!mk.email) throw Object.assign(new Error("Email sending is not set up on the VPS (SES)."), { code: "unavailable" });
      return mk.email.send({ accountId, to, subject, html, text, replyTo, fromName: senderName, category: "document", tags: { category: "document" }, skipSuppression: true });
    },
    sendSms: ({ accountId, to, message }) => {
      conversations ||= createConversationsContext({ pool, config });
      return deliverSms(conversations, accountId, { to, message });
    },
    async saveImage({ path, buffer }) {
      await writeBuffer(mk.files, path, buffer, { maxBytes: M.LIMITS.signatureBytes * 2 });
      return stableUrl(mk.files, path, { absolute: true });
    },
    loadImage: (path) => readBuffer(mk.files, path, { maxBytes: M.LIMITS.signatureBytes * 2 }),
    async createInvoice({ accountId, docId, doc, draft, customer }) {
      const { billingContext } = await import("../billing/register.js");
      const svc = billingContext(pool, config, env).payments;
      const today = new Date().toISOString().slice(0, 10);
      const inv = await svc.save("invoice", accountId, {
        customer_name: customer.name, customer_email: customer.email, customer_phone: customer.phone, contact_id: customer.contact_id,
        title: String(doc.name || "Document").slice(0, 120), items: draft.items, discount_percent: draft.discount_percent, tax_percent: draft.tax_percent,
        issue_date: today, due_date: today, notes: `Payment for "${String(doc.name || "your signed document").slice(0, 200)}".`,
      });
      const sent = await svc.invoiceAction(accountId, inv.id, "send", { channels: { email: false, sms: false } });
      await pool.query("UPDATE pay_invoices SET doc = doc || jsonb_build_object('source', 'document', 'document_id', $2::text), updated_at = now() WHERE id = $1", [inv.id, docId]);
      return { id: inv.id, number: sent?.number || inv.number || "", token: inv.public_token, total_cents: inv.total_cents };
    },
    emit: (events, eventId) => emitEvents(pool, events, eventId),
    mergeContext: (args) => mergeContextOf(args),
    async rateLimit(bucket, key, perMinute) {
      const r = await hit(pool, bucket, key, perMinute);
      if (!r.ok) throw Object.assign(new Error("Too many requests. Please wait a minute and try again."), { code: "resource-exhausted" });
    },
    appUrl,
    ...(config.documentsDeps || {}),
  };
  const ctx = createContext(deps);
  const sending = createSending(ctx);
  const signing = createSigning(ctx);
  const sweeping = createSweep(ctx, sending);
  const service = { ...sending, ...signing, ...sweeping, ctx };
  service.http = createPublicHandler(service, { rateLimit: (...a) => ctx.dep("rateLimit")(...a) });
  byConfig.set(config, service);
  return service;
}

/* ---- staff API -------------------------------------------------------------------------------------------------- */

const SERVER_KEYS = ["token_hashes", "signing_origin", "payment_pending", "automation_key", "automation_id"];
const READ_ONLY = new Set(["id", "sub_account_id", "agency_id", "created_by", "created_at"]);
const isSignDocument = (d) => Boolean(d) && Object.prototype.hasOwnProperty.call(d, "blocks");

/** firestore.rules signDraftOk */
function signDraftOk(next) {
  return (next.status || "") === "draft" && JSON.stringify(next.field_values || {}) === "{}" && !next.final_hash && !next.sent_at && !next.completed_at;
}

const callableError = (HttpError, err) => {
  if (err instanceof M.DocError) {
    const status = err.status || { "invalid-argument": 400, "not-found": 404, "failed-precondition": 409, "permission-denied": 403, "resource-exhausted": 429, unavailable: 503 }[err.code] || 400;
    return new HttpError(status, err.code, err.message);
  }
  if (err?.code === "resource-exhausted") return new HttpError(429, "resource-exhausted", err.message);
  return err;
};

const displayNameOf = (p, fallback = "") => String(p?.display_name || p?.full_name || p?.name || [p?.first_name, p?.last_name].filter(Boolean).join(" ") || fallback).trim();

export function documentsRoutes(api, { pool, guard, HttpError, config = {} }) {
  const svc = () => documentsService(pool, config);
  const store = () => appStore(pool);
  const RECORD = (what) => ({ module: "payments", action: "view", boxes: [["payments", "record_payments", what]] });

  async function writer(req, accountId, what = "send or manage documents") {
    const ctx = await guard(req, accountId, RECORD(what));
    const l = checkLocks(ctx, { write: true });
    if (!l.ok) throw new HttpError(l.status, l.code, l.message);
    return ctx;
  }
  const sender = (ctx) => {
    const p = ctx.profile || {};
    const email = String(p.email || ctx.token?.email || "").toLowerCase();
    return { uid: ctx.uid, name: displayNameOf(p, email.split("@")[0]), email, profile: p };
  };
  const limit = async (bucket, key, n) => {
    const r = await hit(pool, bucket, key, n);
    if (!r.ok) throw new HttpError(429, "resource-exhausted", "Too many requests. Please wait a minute and try again.");
  };
  const run = async (fn) => {
    try { return await fn(); } catch (err) { throw callableError(HttpError, err); }
  };
  const docId = (v) => String(v || "").trim();

  /* callables (functions/src/documents/api.js) */
  api.post("/callables/documentSend", async (req) => {
    const d = req.body || {};
    const ctx = await writer(req, d.accountId);
    await limit("documents_send", ctx.accountId, 30);
    return run(() => svc().send({ accountId: ctx.accountId, documentId: docId(d.documentId), origin: d.origin, sender: sender(ctx) }));
  });
  api.post("/callables/documentVoid", async (req) => {
    const d = req.body || {};
    const ctx = await writer(req, d.accountId);
    await limit("documents_manage", ctx.accountId, 60);
    return run(() => svc().voidDocument({ accountId: ctx.accountId, documentId: docId(d.documentId), reason: d.reason || "", actor: { uid: ctx.uid }, notify: d.notify === true }));
  });
  api.post("/callables/documentRemind", async (req) => {
    const d = req.body || {};
    const ctx = await writer(req, d.accountId);
    await limit("documents_send", ctx.accountId, 30);
    return run(() => svc().remind({ accountId: ctx.accountId, documentId: docId(d.documentId), recipientId: d.recipientId ? String(d.recipientId) : null, actor: { uid: ctx.uid } }));
  });
  api.post("/callables/documentSigningLink", async (req) => {
    const d = req.body || {};
    const ctx = await writer(req, d.accountId);
    await limit("documents_manage", ctx.accountId, 60);
    return run(() => svc().signingLink({ accountId: ctx.accountId, documentId: docId(d.documentId), recipientId: String(d.recipientId || ""), origin: d.origin, actor: { uid: ctx.uid } }));
  });

  /* records (what firestore.rules let the browser read / write directly) */
  const listOf = async (table, accountId, extra = "", params = []) => {
    const { rows } = await pool.query(`SELECT id, doc FROM ${table} WHERE parent_id = '' AND sub_account_id = $1 ${extra} ORDER BY updated_at DESC, id LIMIT 2000`, [accountId, ...params]);
    return rows.map((r) => ({ id: r.id, ...r.doc }));
  };
  const getOwned = async (coll, accountId, id) => {
    if (!isId(id)) throw new HttpError(400, "invalid-argument", "A valid id is required.");
    const snap = await store().collection(coll).doc(id).get();
    const d = snap.exists ? snap.data() : null;
    if (!d || d.sub_account_id !== accountId) throw new HttpError(404, "not-found", "Not found.");
    return d;
  };
  const stamp = (ctx, body, now) => ({
    ...body, sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || body.agency_id || null, created_by: ctx.uid, created_at: body.created_at || now, updated_at: now,
  });
  const clean = (body) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "invalid-argument", "A JSON object is required.");
    if (JSON.stringify(body).length > 900 * 1024) throw new HttpError(413, "invalid-argument", "This document is too large.");
    const out = { ...body };
    delete out.id;
    return out;
  };

  api.get("/accounts/:accountId/documents", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "payments", action: "view" });
    const contactId = req.query?.contact_id;
    const docs = contactId ? await listOf("app_documents", ctx.accountId, "AND doc @> $2::jsonb", [JSON.stringify({ contact_id: String(contactId) })]) : await listOf("app_documents", ctx.accountId);
    return { documents: docs.filter(isSignDocument).map(({ token_hashes: _t, ...d }) => d) }; // eslint-disable-line no-unused-vars
  });
  api.get("/accounts/:accountId/documents/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "payments", action: "view" });
    const { token_hashes: _t, ...d } = await getOwned("Document", ctx.accountId, req.params.id); // eslint-disable-line no-unused-vars
    return { document: { id: req.params.id, ...d } };
  });
  api.post("/accounts/:accountId/documents", async (req, reply) => {
    const ctx = await writer(req, req.params.accountId);
    const body = clean(req.body);
    if (!isSignDocument(body)) throw new HttpError(400, "invalid-argument", "Only e-signature documents (with blocks) are created here.");
    if (!signDraftOk(body)) throw new HttpError(400, "invalid-argument", "A new document must be a draft without signatures.");
    if (SERVER_KEYS.some((k) => k in body)) throw new HttpError(400, "invalid-argument", "Some fields are set only by the server.");
    const id = newId();
    await store().collection("Document").doc(id).set(stamp(ctx, body, new Date().toISOString()));
    reply.code(201);
    return { id };
  });
  api.patch("/accounts/:accountId/documents/:id", async (req) => {
    const ctx = await writer(req, req.params.accountId);
    const cur = await getOwned("Document", ctx.accountId, req.params.id);
    const patch = clean(req.body);
    for (const k of READ_ONLY) delete patch[k];
    if (!isSignDocument(cur)) throw new HttpError(404, "not-found", "Not found.");
    if (cur.status !== "draft") throw new HttpError(409, "failed-precondition", "Only drafts can be edited.");
    if (SERVER_KEYS.some((k) => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(cur[k]))) throw new HttpError(400, "invalid-argument", "Some fields are set only by the server.");
    const next = { ...cur, ...patch };
    if (!isSignDocument(next) || !signDraftOk(next)) throw new HttpError(400, "invalid-argument", "A draft cannot hold signatures.");
    await store().collection("Document").doc(req.params.id).update({ ...patch, updated_at: new Date().toISOString() });
    return { ok: true };
  });
  api.delete("/accounts/:accountId/documents/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "payments", action: "delete" });
    const cur = await getOwned("Document", ctx.accountId, req.params.id);
    if (!isSignDocument(cur) || !["draft", "voided"].includes(cur.status || "")) throw new HttpError(409, "failed-precondition", "Only drafts and voided documents can be deleted.");
    await store().collection("Document").doc(req.params.id).delete();
    return { ok: true };
  });
  api.get("/accounts/:accountId/documents/:id/events", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "payments", action: "view" });
    const events = await listOf("app_document_events", ctx.accountId, "AND doc @> $2::jsonb", [JSON.stringify({ document_id: String(req.params.id) })]);
    return { events };
  });

  api.get("/accounts/:accountId/document-templates", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "payments", action: "view" });
    return { templates: await listOf("app_document_templates", ctx.accountId) };
  });
  api.post("/accounts/:accountId/document-templates", async (req, reply) => {
    const ctx = await writer(req, req.params.accountId, "manage document templates");
    const raw = req.body || {};
    const id = raw.id === undefined ? newId() : String(raw.id);
    if (!isId(id)) throw new HttpError(400, "invalid-argument", "A valid id is required.");
    const ref = store().collection("DocumentTemplate").doc(id);
    const existing = await ref.get();
    if (existing.exists && existing.data().sub_account_id !== ctx.accountId) throw new HttpError(409, "already-exists", "That record already exists.");
    await ref.set(stamp(ctx, clean(raw), new Date().toISOString()));
    reply.code(201);
    return { id };
  });
  api.patch("/accounts/:accountId/document-templates/:id", async (req) => {
    const ctx = await writer(req, req.params.accountId, "manage document templates");
    await getOwned("DocumentTemplate", ctx.accountId, req.params.id);
    const patch = clean(req.body);
    for (const k of READ_ONLY) delete patch[k];
    await store().collection("DocumentTemplate").doc(req.params.id).update({ ...patch, updated_at: new Date().toISOString() });
    return { ok: true };
  });
  api.delete("/accounts/:accountId/document-templates/:id", async (req) => {
    const ctx = await writer(req, req.params.accountId, "manage document templates");
    await getOwned("DocumentTemplate", ctx.accountId, req.params.id);
    await store().collection("DocumentTemplate").doc(req.params.id).delete();
    return { ok: true };
  });
}

/* ---- public signing endpoint ------------------------------------------------------------------------------------ */

/** Runs an Express-style handler (req.path / query / body / headers, res.set / status / json / send) inside Fastify. */
export async function runExpressHandler(handle, req, reply, path) {
  const headers = {};
  let status = 200;
  let body;
  let sent = false;
  const res = {
    set(k, v) { headers[k] = v; return res; },
    setHeader(k, v) { headers[k] = v; return res; },
    status(c) { status = c; return res; },
    json(b) { body = b; sent = true; headers["Content-Type"] = "application/json; charset=utf-8"; return res; },
    send(b) { body = b; sent = true; return res; },
    end(b) { body = b; sent = true; return res; },
  };
  const r = {
    method: req.method, path, query: req.query || {}, body: req.body, headers: req.headers, ip: req.ip, socket: req.socket,
    get: (h) => req.headers[String(h).toLowerCase()],
  };
  await handle(r, res);
  if (!sent) body = "";
  reply.code(status).headers(headers);
  return reply.send(typeof body === "object" && body !== null && !Buffer.isBuffer(body) ? JSON.stringify(body) : body ?? "");
}

export function documentsPublicRoutes(app, { pool, config = {} }) {
  const handler = (req, reply) => runExpressHandler(documentsService(pool, config).http.handle, req, reply, `/${req.params.op}`);
  app.get("/v1/public/documents/:op", handler);
  app.post("/v1/public/documents/:op", handler);
}

/* ---- worker ----------------------------------------------------------------------------------------------------- */

/** Outbox handler: a document's invoice was paid -> the document shows Paid (functions/src/documents/paymentSync.js). */
export function documentPaymentHandler() {
  return {
    name: "document_payment",
    topics: ["invoice.updated"],
    async handle(ev, tx) {
      const before = ev.before ? genericDoc(ev.before) : null;
      const after = ev.after ? genericDoc(ev.after) : null;
      if (after && !after.account_id) after.account_id = after.sub_account_id;
      const u = documentPaymentUpdate(ev.entity_id, before, after);
      if (!u) return;
      const { rows } = await tx.query("SELECT doc FROM app_documents WHERE parent_id = '' AND id = $1 FOR UPDATE", [u.documentId]);
      const doc = rows[0]?.doc;
      if (!doc || (u.accountId && doc.sub_account_id !== u.accountId)) return;
      if (doc.payment?.invoice_id && doc.payment.invoice_id !== ev.entity_id) return;
      if (doc.payment?.status === "paid") return;
      const next = { ...doc, payment: { ...(doc.payment || {}), status: "paid", paid_at: u.patch["payment.paid_at"] }, updated_at: u.patch.updated_at };
      await tx.query("UPDATE app_documents SET doc = $2, updated_at = now() WHERE parent_id = '' AND id = $1", [u.documentId, next]);
      await tx.query(
        "INSERT INTO app_document_events (id, sub_account_id, doc) VALUES ($1, $2, $3) ON CONFLICT (parent_id, id) DO NOTHING",
        [`paid_${ev.entity_id}`, doc.sub_account_id, { ...u.event, sub_account_id: doc.sub_account_id }],
      );
    },
  };
}

/** The daily documents job (expire / remind / invoice retry), checked hourly, one worker at a time. -> { stop } */
export function startDocumentsWorker(pool, { config = {}, log = () => {}, intervalMs = 60 * 60 * 1000, env = process.env } = {}) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    // Staging (AUTOMATED_SENDS=off): no automatic reminders / expiry notices to real customers.
    if (automatedSendsOff(env)) return;
    busy = true;
    const client = await pool.connect();
    try {
      const { rows } = await client.query("SELECT pg_try_advisory_lock(727951) AS ok");
      if (!rows[0].ok) return;
      try {
        const out = await documentsService(pool, config).sweep({ deadline: Date.now() + 10 * 60 * 1000 });
        if (out.expired || out.reminded || out.invoices || out.errors.length) log(`[documents] sweep ${JSON.stringify({ ...out, errors: out.errors.slice(0, 5) })}`);
      } finally {
        await client.query("SELECT pg_advisory_unlock(727951)").catch(() => {});
      }
    } catch (err) {
      log(`[documents] sweep failed: ${err.message}`);
    } finally {
      client.release();
      busy = false;
    }
  };
  const t = setInterval(tick, intervalMs);
  t.unref?.();
  const first = setTimeout(tick, 45000);
  first.unref?.();
  return { tick, stop() { clearInterval(t); clearTimeout(first); } };
}

/* ---- workflow step: send_document (functions/src/automation/actions/documents.js) ------------------------------- */

const CHANNELS = ["email", "sms", "both"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function documentSettings(cfg) {
  const templateId = String(cfg?.template_id || "").trim();
  if (!templateId) return { error: "Send document: choose a template." };
  const channel = CHANNELS.includes(cfg?.channel) ? cfg.channel : "email";
  const days = cfg?.expires_days === undefined || cfg?.expires_days === "" ? 0 : Number(cfg.expires_days);
  if (!Number.isFinite(days) || days < 0 || days > 365) return { error: "Send document: expiry must be 0 to 365 days." };
  return { templateId, channel, expiresDays: Math.round(days), companySigner: String(cfg?.company_signer || "").trim() };
}
function reachProblem(contact, channel) {
  const email = String(contact?.email || "").trim();
  const phone = String(contact?.phone || "").replace(/\D/g, "");
  if (channel !== "sms" && !EMAIL_RE.test(email)) return "the contact has no valid email address";
  if (channel !== "email" && phone.length < 7) return "the contact has no phone number for text messages";
  return null;
}
async function countersigner(db, s, run) {
  if (!s.companySigner) return null;
  const user = await activeTeamMember(db, s.companySigner, run);
  if (!user) return { error: "Send document: the team member who signs for your company no longer has access to this sub-account." };
  return { uid: user.id, name: memberName(user), email: String(user.email || "").toLowerCase() };
}

export function sendDocumentAction(pool, config = {}, env = process.env) {
  return {
    external: true,
    idempotent: true, // one document per step execution (automation_key): a repeated send finds it
    async prepare(x) {
      const s = documentSettings(x.cfg);
      if (s.error) failStep(s.error);
      const problem = reachProblem(x.run.contact, s.channel);
      if (problem) failStep(`Send document: ${problem}.`);
      if (automatedSendsOff(env)) failStep("Automated documents are turned off in this environment (AUTOMATED_SENDS=off, staging) - nothing was sent.");
      const company = await countersigner(x.db, s, x.run);
      if (company?.error) failStep(company.error);
      return { s, company };
    },
    async send(x, { s, company }) {
      const { automation, contact, subAccount } = x.run;
      const owner = automation.owner_uid ? await loadUser(x.db, automation.owner_uid) : null;
      const ownerOk = owner && userCanAccessSubAccount(owner, subAccount);
      const sender = ownerOk
        ? { uid: automation.owner_uid, name: displayName(owner), email: String(owner.email || "").toLowerCase(), profile: owner }
        : { uid: null, name: subAccount?.name || "", email: "" };
      const key = `wf_${x.run.runId}_${x.node?.id || "document"}_${Number(x.run.jumps) || 0}`;
      try {
        return await documentsService(pool, config, env).sendFromTemplate({
          accountId: automation.sub_account_id, templateId: s.templateId, contact, company, channel: s.channel, expiresDays: s.expiresDays,
          automation: { id: automation.id, key, runId: x.run.runId || null, ownerUid: ownerOk ? automation.owner_uid : null }, sender,
        });
      } catch (err) {
        if (err?.isStepFailure) throw err;
        return failStep(`Send document: ${err?.message || "the document could not be sent"}`, { retryable: !(err instanceof M.DocError) });
      }
    },
    record(tx, x, { s, company }, out) {
      if (out.already) return `Document "${out.name}" was already sent (${String(out.status || "").replace("_", " ")}).`;
      const failed = (out.failed || []).map((f) => `${f.name || "recipient"}: ${f.error}`);
      if (!out.sent) failStep(`Document "${out.name}" was created but could not be delivered (${failed.join("; ") || "no channel worked"}). Send it again from Documents.`);
      return `Document "${out.name}" sent for signature to ${contactName(x.run.contact)} by ${s.channel === "both" ? "email and SMS" : s.channel === "sms" ? "SMS" : "email"}${company ? `, countersigned by ${company.name}` : ""}.${failed.length ? ` Not delivered: ${failed.join("; ")}.` : ""}`;
    },
    async preview(x) {
      const s = documentSettings(x.cfg);
      if (s.error) return { outcome: "would_fail", detail: s.error };
      const problem = reachProblem(x.run.contact, s.channel);
      if (problem) return { outcome: "would_fail", detail: `Send document: ${problem}.` };
      const company = await countersigner(x.db, s, x.run);
      if (company?.error) return { outcome: "would_fail", detail: company.error };
      let p;
      try {
        p = await documentsService(pool, config, env).previewFromTemplate({ accountId: x.run.automation.sub_account_id, templateId: s.templateId, contact: x.run.contact, company, channel: s.channel, expiresDays: s.expiresDays });
      } catch (err) {
        return { outcome: "would_fail", detail: `Send document: ${err?.message || "the template could not be read"}` };
      }
      if (p.issues.length) return { outcome: "would_fail", detail: `Send document: ${p.issues.join(" ")}` };
      const how = s.channel === "both" ? "email and SMS" : s.channel === "sms" ? "SMS" : "email";
      const who = p.recipients.map((r) => r.name).filter(Boolean).join(" and ") || contactName(x.run.contact);
      const expires = s.expiresDays ? `, expiring in ${s.expiresDays} day${s.expiresDays === 1 ? "" : "s"}` : "";
      return { outcome: "would_run", detail: `Would send "${p.name}" for signature to ${who} by ${how}${expires}.` };
    },
  };
}

/** Registration of the workflow step (src/apps/register.js). */
export function registerDocumentsWorkflow(pool, config, env) {
  registerWorkflowAction("send_document", sendDocumentAction(pool, config, env));
}

/** Record loader for document_* workflow events (record collection "Document"). */
export async function loadDocumentRecord(db, accountId, id) {
  const { rows } = await db.query("SELECT doc FROM app_documents WHERE parent_id = '' AND id = $1 AND sub_account_id = $2", [id, accountId]);
  if (!rows[0]) return null;
  const { token_hashes: _t, blocks: _b, ...rest } = rows[0].doc; // eslint-disable-line no-unused-vars
  return { id, ...rest };
}
