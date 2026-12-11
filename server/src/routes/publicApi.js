/**
 * Public REST API with API keys: the VPS port of functions/src/agency/publicApi.js, same paths and JSON (Caddy strips
 * /api, so https://<site>/api/v1/contacts reaches /v1/contacts here, as on Firebase Hosting).
 *
 *   Authorization: Bearer nnt_live_<48 hex>      X-Sub-Account-Id: <id>   (or ?sub_account_id=)
 *   GET, POST /v1/contacts      GET, PATCH /v1/contacts/:id
 *   GET, POST /v1/opportunities GET, PATCH, DELETE /v1/opportunities/:id
 *   GET /v1/pipelines
 *   GET /v1/appointments        ?limit&cursor&from=<ISO>&to=<ISO> (src/calendars; manage-link secrets left out)
 *
 * Lists: { data: [...], next_cursor } ordered by id (cursor = last id), limit 1..100 (default 25); one object:
 * { data }. Errors: { error: { code, message } } with the Firebase codes. Checks in the Firebase order: key ->
 * 120 requests / minute per key -> scope (`*`, `contacts.*`, `contacts.read`, ...) -> sub-account of the key's agency
 * (not paused / pending deletion). Writes go through repo/contacts.js and repo/deals.js with the actor
 * { type: "api_key" }, so the outbox carries them to audit and workflows.
 */
import { withTx } from "../db/tx.js";
import { contactDoc, parseContactInput } from "../lib/contactModel.js";
import { currencyFor, dealDoc, DEAL_STATUSES, findStage, parseDealInput, pipelineDoc } from "../lib/dealModel.js";
import { isId } from "../lib/ids.js";
import { hit } from "../lib/rateLimit.js";
import { cleanTags } from "../lib/tags.js";
import { getContact, updateContact } from "../repo/contacts.js";
import { createOrMatchContact } from "../repo/contactMatch.js";
import { contactRoom, contactLimitMessage } from "../billing/contactLimit.js";
import { MATCH_MESSAGES } from "../lib/contactMatch.js";
import * as deals from "../repo/deals.js";
import { hashKey } from "./apiKeys.js";
import { contactCopies } from "./opportunities.js";
import { staffAppointmentDoc } from "../calendars/model.js";
import attributionLib from "../lib/attribution.cjs";

const { attributionPatch, buildAttribution } = attributionLib;

export const RATE_LIMIT_PER_MINUTE = 120;
const LAST_USED_THROTTLE_S = 300;

class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PHONE_RE = /^\+?[0-9 ()\-.]{6,32}$/;
const CF_KEY = /^[A-Za-z0-9_\-.]{1,64}$/;
const CONTACT_KEYS = ["first_name", "last_name", "email", "phone", "company", "tags", "source", "custom_fields", "attribution"];

/** publicApi.js validateContactInput. -> clean fields (only those present). */
export function validateContactBody(body, { partial = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "invalid_body", "The body must be a JSON object.");
  const unknown = Object.keys(body).filter((k) => !CONTACT_KEYS.includes(k));
  if (unknown.length) throw new ApiError(400, "unknown_fields", `Unknown fields: ${unknown.join(", ")}.`);
  const out = {};
  for (const k of ["first_name", "last_name", "company", "source"]) {
    if (body[k] === undefined) continue;
    if (body[k] !== null && typeof body[k] !== "string") throw new ApiError(400, "invalid_field", `${k} must be a string.`);
    out[k] = body[k] === null ? null : body[k].trim().slice(0, 200);
  }
  if (body.email !== undefined) {
    const e = body.email === null ? "" : String(body.email).trim().toLowerCase();
    if (e && (e.length > 254 || !EMAIL_RE.test(e))) throw new ApiError(400, "invalid_email", "email is not a valid address.");
    out.email = e || null;
  }
  if (body.phone !== undefined) {
    const p = body.phone === null ? "" : String(body.phone).trim();
    if (p && !PHONE_RE.test(p)) throw new ApiError(400, "invalid_phone", "phone is not a valid number.");
    out.phone = p ? p.replace(/[\s().-]/g, "") : null;
  }
  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags) || body.tags.length > 50 || body.tags.some((t) => typeof t !== "string" || t.length > 100)) throw new ApiError(400, "invalid_tags", "tags must be at most 50 strings of up to 100 characters.");
    out.tags = cleanTags(body.tags);
  }
  if (body.custom_fields !== undefined) {
    const cf = body.custom_fields;
    if (!cf || typeof cf !== "object" || Array.isArray(cf)) throw new ApiError(400, "invalid_custom_fields", "custom_fields must be an object.");
    const keys = Object.keys(cf);
    if (keys.length > 100 || keys.some((k) => !CF_KEY.test(k))) throw new ApiError(400, "invalid_custom_fields", "custom_fields has too many or invalid keys.");
    const clean = {};
    for (const k of keys) {
      const v = cf[k];
      if (v !== null && !["string", "number", "boolean"].includes(typeof v)) throw new ApiError(400, "invalid_custom_fields", `custom_fields.${k} must be a string, number, boolean or null.`);
      clean[k] = typeof v === "string" ? v.slice(0, 2000) : v;
    }
    out.custom_fields = clean;
  }
  if (body.attribution !== undefined && body.attribution !== null) {
    // { utm_source, utm_medium, utm_campaign, utm_id, utm_term, utm_content, gclid, fbclid, ..., page_url, referrer }
    const a = body.attribution;
    if (typeof a !== "object" || Array.isArray(a) || Object.keys(a).length > 40) throw new ApiError(400, "invalid_attribution", "attribution must be an object of UTM parameters.");
    const touch = buildAttribution({ utm: a, page: { url: typeof a.page_url === "string" ? a.page_url : "", referrer: typeof a.referrer === "string" ? a.referrer : "" }, channel: "api" });
    if (touch) out.attribution = touch;
  }
  if (!partial && !out.first_name && !out.last_name && !out.email && !out.phone) throw new ApiError(400, "missing_identity", "Give at least one of first_name, last_name, email or phone.");
  if (partial && !Object.keys(out).length) throw new ApiError(400, "empty_patch", "Nothing to change.");
  return out;
}

const fullName = (a, b) => [a, b].filter(Boolean).join(" ").trim();

export function publicApiRoutes(app, { pool, limit = RATE_LIMIT_PER_MINUTE }) {
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ error: { code: err.code, message: err.message, ...err.extra } });
    if (err.statusCode === 400 || err.validation) return reply.code(400).send({ error: { code: "invalid_body", message: "The body is not valid JSON." } });
    if (err.code === "23503") return reply.code(400).send({ error: { code: "invalid_field", message: "A referenced record is not in this sub-account." } });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: { code: err.code || "bad_request", message: err.message } });
    req.log.error(err);
    return reply.code(500).send({ error: { code: "internal", message: "Something went wrong." } });
  });

  app.addHook("onRequest", async (req, reply) => {
    reply.header("access-control-allow-origin", "*");
    reply.header("access-control-allow-headers", "Authorization, Content-Type, X-Sub-Account-Id");
    reply.header("access-control-allow-methods", "GET, POST, PATCH, DELETE, OPTIONS");
    reply.header("cache-control", "no-store");
  });

  /** Key -> rate limit -> scope -> sub-account. Sets req.api = { key, accountId, agencyId, actor }. */
  app.addHook("preHandler", async (req, reply) => {
    const scope = req.routeOptions?.config?.scope;
    if (!scope) return;
    const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || "");
    if (!m) throw new ApiError(401, "missing_api_key", "Send your API key as Authorization: Bearer <key>.");
    const token = m[1];
    if (token.length < 20 || token.length > 200) throw new ApiError(401, "invalid_api_key", "The API key is not valid.");
    const { rows } = await pool.query("SELECT k.*, a.status AS agency_status, (a.id IS NOT NULL) AS agency_exists FROM api_keys k LEFT JOIN agencies a ON a.id = k.agency_id WHERE k.key_hash = $1", [hashKey(token)]);
    const key = rows[0];
    if (!key) throw new ApiError(401, "invalid_api_key", "The API key is not valid.");
    if (key.revoked_at) throw new ApiError(401, "revoked_api_key", "This API key was revoked.");
    if (!key.agency_exists) throw new ApiError(401, "invalid_api_key", "The API key is not valid.");
    if (key.agency_status === "suspended") throw new ApiError(403, "agency_suspended", "This agency is suspended.");
    const rl = await hit(pool, "public_api", key.id, limit);
    if (!rl.ok) {
      reply.header("retry-after", String(rl.retryAfter));
      throw new ApiError(429, "rate_limited", `At most ${limit} requests per minute per key.`);
    }
    const [resource, access] = scope.split(".");
    const perms = key.permissions?.length ? key.permissions : ["*"];
    if (!perms.some((p) => p === "*" || p === `${resource}.*` || p === scope)) throw new ApiError(403, "insufficient_scope", `This key may not ${access} ${resource}.`);
    const accountId = String(req.headers["x-sub-account-id"] || req.query?.sub_account_id || "").trim();
    if (!accountId) throw new ApiError(400, "missing_sub_account", "Send the sub-account id in X-Sub-Account-Id.");
    if (!isId(accountId)) throw new ApiError(404, "sub_account_not_found", "Sub-account not found.");
    if (key.sub_account_id && key.sub_account_id !== accountId) throw new ApiError(403, "sub_account_forbidden", "This key belongs to another sub-account.");
    const { rows: subs } = await pool.query("SELECT * FROM sub_accounts WHERE id = $1", [accountId]);
    const sub = subs[0];
    if (!sub || sub.agency_id !== key.agency_id) throw new ApiError(404, "sub_account_not_found", "Sub-account not found.");
    if (["paused", "pending_deletion", "deleted"].includes(sub.lifecycle_status)) throw new ApiError(403, "sub_account_inactive", "This sub-account is not active.");
    req.api = { key, accountId, agencyId: key.agency_id, sub, actor: { type: "api_key", id: key.id, name: key.name || `API key ${key.prefix}…${key.last4}`, source: "api", ref: key.id } };
    pool.query(`UPDATE api_keys SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '${LAST_USED_THROTTLE_S} seconds')`, [key.id]).catch(() => {});
  });

  const tx = (req, fn) => withTx(pool, req.api.actor, fn);
  const pageSize = (q) => Math.min(Math.max(Number(q?.limit) || 25, 1), 100);
  const cursorOf = (q) => {
    if (q?.cursor === undefined || q.cursor === "") return null;
    if (!isId(String(q.cursor))) throw new ApiError(400, "invalid_cursor", "cursor is not valid.");
    return String(q.cursor);
  };
  const page = (rows, size) => ({ data: rows.slice(0, size), next_cursor: rows.length > size ? rows[size - 1].id : null });
  const notFound = () => new ApiError(404, "not_found", "Not found.");
  const r = (method, url, scope, handler) => app.route({ method, url, config: { scope }, handler });

  /* ---- contacts ------------------------------------------------------------------------------------------------ */

  const apiContact = (row) => ({ ...contactDoc(row), full_name: row.extra?.full_name ?? fullName(row.first_name, row.last_name) });

  r("GET", "/v1/contacts", "contacts.read", async (req) => {
    const q = req.query || {};
    const size = pageSize(q);
    const values = [req.api.accountId];
    let where = "sub_account_id = $1 AND deleted_at IS NULL";
    if (q.email) where += ` AND email_key = $${values.push(String(q.email).trim().toLowerCase())}`;
    if (q.phone) where += ` AND phone = $${values.push(String(q.phone).trim())}`;
    const c = cursorOf(q);
    // Firestore orders document ids byte-wise: COLLATE "C" keeps the same order and cursors.
    if (c) where += ` AND id COLLATE "C" > $${values.push(c)}`;
    const { rows } = await pool.query(`SELECT * FROM contacts WHERE ${where} ORDER BY id COLLATE "C" LIMIT ${size + 1}`, values);
    return page(rows.map(apiContact), size);
  });

  r("GET", "/v1/contacts/:id", "contacts.read", async (req) => {
    const row = isId(req.params.id) ? await getContact(pool, req.api.accountId, req.params.id) : null;
    if (!row) throw notFound();
    return { data: apiContact(row) };
  });

  r("POST", "/v1/contacts", "contacts.write", async (req, reply) => {
    const f = validateContactBody(req.body);
    // The duplicate rule (lib/contactMatch.js): same email -> that contact is updated (200, matched "email"; a new phone
    // replaces the old one, which is kept in additional_phones); else same phone -> that contact, unchanged (200,
    // matched "phone"); else a new contact (201).
    const { attribution: touch, ...fields } = f;
    const out = await tx(req, async (db) => {
      const doc = { ...fields, tags: fields.tags || [], source: fields.source || "API", full_name: fullName(fields.first_name, fields.last_name), created_via: "api", ...attributionPatch({}, touch) };
      const r = await createOrMatchContact(db, {
        accountId: req.api.accountId, agencyId: req.api.agencyId, actorUid: null, source: "api", doc: { ...fields }, input: parseContactInput(doc),
        beforeInsert: (d) => contactRoom(d, req.api.accountId, req.api.agencyId).then((room) => { // the plan's contacts per sub-account
          if (room.room < 1) throw new ApiError(403, "contact_limit_reached", contactLimitMessage(room));
        }),
      });
      // Matched by email: the touch becomes the last one (and the first when it had none). A phone match stays as it is.
      if (touch && !r.created && r.matchedBy === "email") {
        r.row = await updateContact(db, { accountId: req.api.accountId, id: r.row.id, actorUid: null, source: "api", input: parseContactInput(attributionPatch(r.row.extra, touch)) }) || r.row;
      }
      if (r.matchedBy === "email" && ("first_name" in f || "last_name" in f)) {
        const full = fullName(r.row.first_name, r.row.last_name);
        if (full !== r.row.extra?.full_name) r.row = await updateContact(db, { accountId: req.api.accountId, id: r.row.id, actorUid: null, source: "api", input: parseContactInput({ full_name: full }) }) || r.row;
      }
      return r;
    });
    return reply.code(out.created ? 201 : 200).send({ data: apiContact(out.row), matched: out.matchedBy, ...(out.matchedBy ? { message: MATCH_MESSAGES[out.matchedBy] } : {}) });
  });

  r("PATCH", "/v1/contacts/:id", "contacts.write", async (req) => {
    const f = validateContactBody(req.body, { partial: true });
    const row = await tx(req, async (db) => {
      const cur = isId(req.params.id) ? await getContact(db, req.api.accountId, req.params.id) : null;
      if (!cur) throw notFound();
      const { custom_fields: cf, attribution: touch, ...rest } = f;
      const body = { ...rest, ...attributionPatch(cur.extra, touch) };
      if (cf) for (const [k, v] of Object.entries(cf)) body[`custom_fields.${k}`] = v;
      if ("first_name" in f || "last_name" in f) body.full_name = fullName("first_name" in f ? f.first_name : cur.first_name, "last_name" in f ? f.last_name : cur.last_name);
      return updateContact(db, { accountId: req.api.accountId, id: cur.id, actorUid: null, source: "api", input: parseContactInput(body) });
    });
    return { data: apiContact(row) };
  });

  /* ---- opportunities ------------------------------------------------------------------------------------------- */

  r("GET", "/v1/opportunities", "opportunities.read", async (req) => {
    const q = req.query || {};
    const size = pageSize(q);
    const values = [req.api.accountId];
    let where = "sub_account_id = $1";
    for (const [param, col] of [["pipeline_id", "pipeline_id"], ["stage_id", "stage_id"], ["owner_id", "owner_id"], ["contact_id", "contact_id"]]) {
      if (q[param]) where += ` AND ${col} = $${values.push(String(q[param]))}`;
    }
    if (q.status) {
      if (!DEAL_STATUSES.includes(q.status)) throw new ApiError(400, "invalid_status", `status must be one of: ${DEAL_STATUSES.join(", ")}.`);
      where += ` AND status = $${values.push(q.status)}`;
    }
    for (const [param, op] of [["created_after", ">="], ["created_before", "<"]]) {
      if (!q[param]) continue;
      if (Number.isNaN(Date.parse(q[param]))) throw new ApiError(400, "invalid_date", `${param} must be an ISO date.`);
      where += ` AND created_at ${op} $${values.push(new Date(q[param]).toISOString())}::timestamptz`;
    }
    const c = cursorOf(q);
    if (c) where += ` AND id COLLATE "C" > $${values.push(c)}`;
    const { rows } = await pool.query(`SELECT * FROM deals WHERE ${where} ORDER BY id COLLATE "C" LIMIT ${size + 1}`, values);
    return page(rows.map(dealDoc), size);
  });

  r("GET", "/v1/opportunities/:id", "opportunities.read", async (req) => {
    const row = isId(req.params.id) ? await deals.getDeal(pool, req.api.accountId, req.params.id) : null;
    if (!row) throw notFound();
    return { data: dealDoc(row) };
  });

  /** owner_id must be an active person who works in this sub-account (publicApi.js resolveOwner). */
  async function ownerName(db, req, ownerId) {
    const { rows } = await db.query(
      `SELECT u.id, coalesce(u.display_name, u.full_name, nullif(btrim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), ''), u.email::text) AS name
         FROM users u WHERE u.id = $1 AND u.status = 'active'
          AND ($2 = ANY (u.assigned_subaccounts) OR EXISTS (SELECT 1 FROM user_subaccount_access s WHERE s.user_id = u.id AND s.sub_account_id = $2 AND s.status IS DISTINCT FROM 'suspended')
               OR (u.role IN ('agency_owner', 'agency_admin', 'admin', 'owner') AND u.agency_id = $3) OR u.id = $4)`,
      [ownerId, req.api.accountId, req.api.agencyId, req.api.sub.owner_uid || ""],
    );
    if (!rows[0]) throw new ApiError(400, "invalid_owner", "owner_id is not a team member of this sub-account.");
    return rows[0].name || null;
  }

  async function dealPatchFrom(db, req, b, { prev = null } = {}) {
    const patch = {};
    if (b.title !== undefined || b.name !== undefined) patch.title = String(b.title ?? b.name ?? "").trim().slice(0, 300);
    if (b.value !== undefined) {
      const v = Number(b.value);
      if (!Number.isFinite(v) || v < 0) throw new ApiError(400, "invalid_value", "value must be a number >= 0.");
      patch.value = v;
    }
    if (b.status !== undefined) {
      if (!DEAL_STATUSES.includes(b.status)) throw new ApiError(400, "invalid_status", `status must be one of: ${DEAL_STATUSES.join(", ")}.`);
      patch.status = b.status;
    }
    for (const k of ["source", "lost_reason"]) if (b[k] !== undefined) patch[k] = b[k] === null ? null : String(b[k]).trim().slice(0, 300);
    if (b.probability !== undefined) {
      if (b.probability !== null && (!Number.isFinite(Number(b.probability)) || Number(b.probability) < 0 || Number(b.probability) > 100)) throw new ApiError(400, "invalid_probability", "probability must be 0-100 or null.");
      patch.probability = b.probability === null ? null : Number(b.probability);
    }
    if (b.close_date !== undefined) {
      if (b.close_date !== null && Number.isNaN(Date.parse(b.close_date))) throw new ApiError(400, "invalid_date", "close_date must be an ISO date.");
      patch.close_date = b.close_date === null ? null : String(b.close_date);
    }
    let pipeline = null;
    if (b.pipeline_id !== undefined) {
      if (!b.pipeline_id || !isId(String(b.pipeline_id))) throw new ApiError(400, "invalid_pipeline", "pipeline_id is not a pipeline of this sub-account.");
      pipeline = await deals.getPipeline(db, req.api.accountId, String(b.pipeline_id));
      if (!pipeline) throw new ApiError(400, "invalid_pipeline", "pipeline_id is not a pipeline of this sub-account.");
      patch.pipeline_id = pipeline.id;
    } else if (prev?.pipeline_id) pipeline = await deals.getPipeline(db, req.api.accountId, prev.pipeline_id);
    if (!pipeline && !prev) {
      await deals.ensureDefaultPipelines(db, req.api.accountId, req.api.agencyId);
      pipeline = await deals.defaultPipeline(db, req.api.accountId);
      patch.pipeline_id = pipeline.id;
    }
    if (b.stage_id !== undefined || b.stage !== undefined) {
      const st = findStage({ stage_id: b.stage_id || null, stage: b.stage_id ? null : b.stage }, pipeline?.stages || []);
      if (!st) throw new ApiError(400, "invalid_stage", `Unknown stage. Stages of this pipeline: ${(pipeline?.stages || []).map((s) => s.name).join(", ")}.`);
      patch.stage_id = st.id;
    }
    if (b.owner_id !== undefined) {
      if (b.owner_id === null || b.owner_id === "") Object.assign(patch, { owner_id: null, owner_name: null });
      else Object.assign(patch, { owner_id: String(b.owner_id), owner_name: await ownerName(db, req, String(b.owner_id)) });
    }
    if (b.contact_id !== undefined || b.contact_email !== undefined || b.contact_phone !== undefined) {
      let cid = null;
      if (b.contact_id) cid = isId(String(b.contact_id)) ? String(b.contact_id) : null;
      else {
        const values = [req.api.accountId];
        let w = null;
        if (b.contact_email) w = `email_key = $${values.push(String(b.contact_email).trim().toLowerCase())}`;
        else if (b.contact_phone) w = `phone_tail = $${values.push(String(b.contact_phone).replace(/\D/g, "").slice(-10))}`;
        if (w) cid = (await db.query(`SELECT id FROM contacts WHERE sub_account_id = $1 AND ${w} AND deleted_at IS NULL ORDER BY created_at LIMIT 1`, values)).rows[0]?.id || null;
      }
      const copies = cid ? await contactCopies(db, req.api.accountId, cid) : null;
      if (!copies) throw new ApiError(404, "contact_not_found", "No such contact in this sub-account.");
      Object.assign(patch, { contact_id: cid, ...copies });
    }
    return { input: { patch: parseDealInput(patch).patch, extra: {}, merges: {} }, pipeline };
  }

  r("POST", "/v1/opportunities", "opportunities.write", async (req, reply) => {
    const b = req.body || {};
    if (typeof b !== "object" || Array.isArray(b)) throw new ApiError(400, "invalid_body", "The body must be a JSON object.");
    if (!String(b.title ?? b.name ?? "").trim()) throw new ApiError(400, "missing_title", "title is required.");
    const row = await tx(req, async (db) => {
      const { input, pipeline } = await dealPatchFrom(db, req, { value: 0, ...b });
      input.patch.source = input.patch.source || "API";
      return deals.insertDeal(db, { accountId: req.api.accountId, agencyId: req.api.agencyId, actorUid: null, pipeline, input, currency: currencyFor(req.api.sub), meta: { createdBy: null, createdVia: "api" } });
    });
    return reply.code(201).send({ data: dealDoc(row) });
  });

  const PATCHABLE = ["title", "name", "value", "pipeline_id", "stage", "stage_id", "status", "owner_id", "source", "lost_reason", "probability", "close_date", "contact_id", "contact_email", "contact_phone"];
  r("PATCH", "/v1/opportunities/:id", "opportunities.write", async (req) => {
    const b = req.body;
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new ApiError(400, "invalid_body", "The body must be a JSON object.");
    const unknown = Object.keys(b).filter((k) => !PATCHABLE.includes(k));
    if (unknown.length) throw new ApiError(400, "unknown_fields", `Unknown fields: ${unknown.join(", ")}.`);
    if (!Object.keys(b).length) throw new ApiError(400, "empty_patch", "Nothing to change.");
    const row = await tx(req, async (db) => {
      const cur = isId(req.params.id) ? await deals.getDeal(db, req.api.accountId, req.params.id, { forUpdate: true }) : null;
      if (!cur) throw notFound();
      if (("title" in b || "name" in b) && !String(b.title ?? b.name ?? "").trim()) throw new ApiError(400, "missing_title", "title cannot be empty.");
      const { input, pipeline } = await dealPatchFrom(db, req, b, { prev: cur });
      return deals.updateDeal(db, { accountId: req.api.accountId, prev: cur, input, pipeline, actorUid: null, currency: currencyFor(req.api.sub) });
    });
    return { data: dealDoc(row) };
  });

  r("DELETE", "/v1/opportunities/:id", "opportunities.write", async (req) => {
    const ids = isId(req.params.id) ? await tx(req, (db) => deals.deleteDeals(db, req.api.accountId, [req.params.id])) : [];
    if (!ids.length) throw notFound();
    return { data: { id: req.params.id, deleted: true } };
  });

  r("GET", "/v1/pipelines", "opportunities.read", async (req) => {
    const rows = await deals.listPipelines(pool, req.api.accountId);
    const list = rows.slice(0, 100).map(pipelineDoc).sort((a, b) => Number(b.is_default) - Number(a.is_default) || String(a.name).localeCompare(String(b.name)));
    return { data: list };
  });

  r("GET", "/v1/appointments", "appointments.read", async (req) => {
    const q = req.query || {};
    const size = pageSize(q);
    const from = q.from ? new Date(String(q.from)) : null;
    const to = q.to ? new Date(String(q.to)) : null;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) throw new ApiError(400, "invalid_date", "from / to must be ISO 8601 dates.");
    const values = [req.api.accountId];
    let where = "sub_account_id = $1";
    if (!from && !to) {
      // No range: ordered by id (Firestore byte order), cursor = last id.
      const c = cursorOf(q);
      if (c) where += ` AND id COLLATE "C" > $${values.push(c)}`;
      const { rows } = await pool.query(`SELECT * FROM appointments WHERE ${where} ORDER BY id COLLATE "C" LIMIT ${size + 1}`, values);
      return page(rows.map(staffAppointmentDoc), size);
    }
    // Date range: ordered by start_time; the cursor is the start_time of the last item returned (as on Firebase).
    const after = q.cursor ? new Date(String(q.cursor)) : null;
    if (after && Number.isNaN(after.getTime())) throw new ApiError(400, "invalid_cursor", "cursor is not valid.");
    const lower = after && (!from || after > from) ? after : from;
    if (lower) where += ` AND start_time ${after && lower === after ? ">" : ">="} $${values.push(lower.toISOString())}`;
    if (to) where += ` AND start_time <= $${values.push(to.toISOString())}`;
    const { rows } = await pool.query(`SELECT * FROM appointments WHERE ${where} AND start_time IS NOT NULL ORDER BY start_time, id LIMIT ${size + 1}`, values);
    const data = rows.slice(0, size).map(staffAppointmentDoc);
    return { data, next_cursor: rows.length > size ? data[data.length - 1].start_time : null };
  });
}
