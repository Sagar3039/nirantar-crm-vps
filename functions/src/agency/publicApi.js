/**
 * Public REST API (HTTP function `api`). Authenticated by agency API keys (Settings -> API Keys).
 *
 *   Authorization: Bearer nnt_live_...            (sha256 looked up in ApiKey.key_hash, revoked keys refused)
 *   X-Sub-Account-Id: <subAccountId>              (or ?sub_account_id=) - required, must belong to the key's agency
 *
 *   GET    /v1/contacts            ?limit=1..100&cursor=<id>&email=&phone=
 *   GET    /v1/contacts/:id
 *   POST   /v1/contacts            { first_name, last_name, email, phone, company, tags[], source, custom_fields{} }
 *   PATCH  /v1/contacts/:id        same fields
 *   GET    /v1/opportunities       ?limit&cursor&pipeline_id=&stage_id=&status=&owner_id=&contact_id=
 *                                   &created_after=<ISO>&created_before=<ISO>
 *   GET    /v1/opportunities/:id
 *   POST   /v1/opportunities       { title, value, pipeline_id?, stage? | stage_id?, status?, owner_id?, source?,
 *                                     lost_reason?, probability?, close_date?, contact_id? | contact_email? | contact_phone? }
 *   PATCH  /v1/opportunities/:id   same fields (unknown fields are refused)
 *   DELETE /v1/opportunities/:id
 *   GET    /v1/pipelines           every pipeline of the sub-account with its stages (needs opportunities.read)
 *   GET    /v1/appointments        ?limit&cursor&from=<ISO>&to=<ISO>
 *
 * Key permissions: ApiKey.permissions contains "*" or "<resource>.<read|write>" or "<resource>.*".
 * Opportunity writes go through dealModel.dealWriteFields (stage id + name, status dates, value, currency); a sub-account
 * without any pipeline gets the three default pipelines (lib/pipelines.js) before its first opportunity.
 * Per-key rate limit: RATE_LIMIT_PER_MINUTE requests per minute (429 + Retry-After past it).
 * Errors are JSON: { error: { code, message } }.
 */
const crypto = require("node:crypto");
const { DEAL_STATUSES, findStage, currencyFor, dealWriteFields } = require("../lib/dealModel");
const { ensureDefaultPipelines } = require("../lib/pipelines");
// Audit log: every write made through a key is stamped with the key (audit/context.js), so the record triggers show
// "<key name> · Public API" as who did it.
const auditContext = require("../audit/context");
const { writeAudit } = require("../lib/audit");

const RATE_LIMIT_PER_MINUTE = 120;
const LAST_USED_THROTTLE_MS = 5 * 60 * 1000;
const MAX_LIMIT = 100;

const CONTACT_FIELDS = ["first_name", "last_name", "email", "phone", "company", "tags", "source", "custom_fields"];
const OPPORTUNITY_FIELDS = [
  "title", "name", "value", "pipeline_id", "stage", "stage_id", "status", "owner_id", "source", "lost_reason", "probability",
  "close_date", "contact_id", "contact_email", "contact_phone",
];
const INACTIVE_USER = ["disabled", "suspended", "deleted", "removed"];
const SCAN_BATCH = 200; // created-date listing: deals read per round while filtering
const MAX_SCAN = 1000; //   ... and at most this many per request
const BLOCKED_LIFECYCLE = ["paused", "pending_deletion", "deleted"];

class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const hashKey = (token) => crypto.createHash("sha256").update(token).digest("hex");
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9 ()\-.]{6,32}$/;
const dropUndefined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

function hasPermission(perms, resource, action) {
  const list = Array.isArray(perms) && perms.length ? perms : ["*"];
  return list.includes("*") || list.includes(`${resource}.*`) || list.includes(`${resource}.${action}`);
}

function clampLimit(v) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n) || n < 1) return 25;
  return Math.min(MAX_LIMIT, n);
}

function str(v, max = 200) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" && typeof v !== "number") throw new ApiError(400, "invalid_field", "Expected a string value.");
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

/** Validates + whitelists a contact body. `partial` for PATCH. */
function cleanContactInput(body, { partial = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "invalid_body", "Send a JSON object.");
  const unknown = Object.keys(body).filter((k) => !CONTACT_FIELDS.includes(k));
  if (unknown.length) throw new ApiError(400, "unknown_fields", `Unknown fields: ${unknown.join(", ")}. Allowed: ${CONTACT_FIELDS.join(", ")}.`);
  const out = {};
  for (const k of ["first_name", "last_name", "company", "source"]) {
    if (body[k] !== undefined) out[k] = str(body[k], 200);
  }
  if (body.email !== undefined) {
    const e = str(body.email, 254);
    if (e && !EMAIL_RE.test(e)) throw new ApiError(400, "invalid_email", "email is not a valid address.");
    out.email = e ? e.toLowerCase() : null;
  }
  if (body.phone !== undefined) {
    const p = str(body.phone, 32);
    if (p && !PHONE_RE.test(p)) throw new ApiError(400, "invalid_phone", "phone must be digits, optionally starting with +.");
    out.phone = p ? p.replace(/[\s()\-.]/g, "") : null;
  }
  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags) || body.tags.length > 50 || body.tags.some((t) => typeof t !== "string")) {
      throw new ApiError(400, "invalid_tags", "tags must be an array of up to 50 strings.");
    }
    // Once each whatever the case: ["Lead", "lead "] is one tag, "Lead" (the first spelling).
    const seen = new Set();
    out.tags = body.tags.map((t) => t.trim().slice(0, 100)).filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
  }
  if (body.custom_fields !== undefined) {
    const cf = body.custom_fields;
    if (!cf || typeof cf !== "object" || Array.isArray(cf) || Object.keys(cf).length > 100) {
      throw new ApiError(400, "invalid_custom_fields", "custom_fields must be an object with up to 100 keys.");
    }
    const clean = {};
    for (const [k, v] of Object.entries(cf)) {
      if (!/^[A-Za-z0-9_\-.]{1,64}$/.test(k)) throw new ApiError(400, "invalid_custom_fields", `Invalid custom field key "${k}".`);
      if (v !== null && !["string", "number", "boolean"].includes(typeof v)) {
        throw new ApiError(400, "invalid_custom_fields", `custom_fields.${k} must be a string, number, boolean or null.`);
      }
      clean[k] = typeof v === "string" ? v.slice(0, 2000) : v;
    }
    out.custom_fields = clean;
  }
  if (!partial && !out.first_name && !out.last_name && !out.email && !out.phone) {
    throw new ApiError(400, "missing_identity", "Provide at least one of first_name, last_name, email or phone.");
  }
  if (partial && Object.keys(out).length === 0) throw new ApiError(400, "empty_patch", "Nothing to update.");
  return out;
}

/**
 * Validates the plain opportunity fields of a body (pipeline, stage, owner and contact are resolved by the handler).
 * `partial` for PATCH, which also refuses unknown fields; POST ignores them as it always has.
 */
function cleanOpportunityInput(body, { partial = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "invalid_body", "Send a JSON object.");
  if (partial) {
    const unknown = Object.keys(body).filter((k) => !OPPORTUNITY_FIELDS.includes(k));
    if (unknown.length) throw new ApiError(400, "unknown_fields", `Unknown fields: ${unknown.join(", ")}. Allowed: ${OPPORTUNITY_FIELDS.join(", ")}.`);
    if (!Object.keys(body).length) throw new ApiError(400, "empty_patch", "Nothing to update.");
  }
  const out = {};
  if (!partial || body.title !== undefined || body.name !== undefined) {
    const title = str(body.title ?? body.name, 200);
    if (!title) throw new ApiError(400, "missing_title", "title is required.");
    out.title = title;
  }
  if (body.value !== undefined || !partial) {
    const value = body.value === undefined || body.value === null || body.value === "" ? 0 : Number(body.value);
    if (typeof body.value === "boolean" || !Number.isFinite(value) || value < 0) throw new ApiError(400, "invalid_value", "value must be a number >= 0.");
    out.value = value;
  }
  if (body.status !== undefined) {
    const status = String(str(body.status, 20) || "").toLowerCase();
    if (!DEAL_STATUSES.includes(status)) throw new ApiError(400, "invalid_status", "status must be open, won, lost or abandoned.");
    out.status = status;
  }
  if (body.source !== undefined) out.source = str(body.source, 200);
  if (body.lost_reason !== undefined) out.lost_reason = str(body.lost_reason, 200);
  if (body.probability !== undefined) {
    if (body.probability === null || body.probability === "") {
      out.probability = null; // use the stage's probability
    } else {
      const n = Number(body.probability);
      if (typeof body.probability === "boolean" || !Number.isFinite(n) || n < 0 || n > 100) {
        throw new ApiError(400, "invalid_probability", "probability must be a number from 0 to 100, or null to use the stage's.");
      }
      out.probability = Math.round(n);
    }
  }
  if (body.close_date !== undefined) {
    const d = str(body.close_date, 40);
    if (d && Number.isNaN(Date.parse(d))) throw new ApiError(400, "invalid_date", "close_date must be an ISO 8601 date.");
    out.close_date = d;
  }
  return out;
}

function serialize(doc) {
  const data = doc.data();
  return { id: doc.id, ...data };
}

/**
 * `planAccess(agencyId)` (optional) returns the agency's billing access ({ state, features }): keys stop working
 * when the plan has no API access (e.g. after a downgrade to Starter) or the subscription is locked / paused.
 */
function createApiHandler({ db, now = () => Date.now(), docIdField = "__name__", rateLimitPerMinute = RATE_LIMIT_PER_MINUTE, planAccess = null } = {}) {
  const col = (n) => db.collection(n);
  const iso = () => new Date(now()).toISOString();

  async function authenticate(req) {
    const header = String(req.headers?.authorization || req.headers?.Authorization || "");
    const m = header.match(/^Bearer\s+(\S+)$/i);
    if (!m) throw new ApiError(401, "missing_api_key", "Send your API key as: Authorization: Bearer <key>.");
    const token = m[1];
    if (token.length < 20 || token.length > 200) throw new ApiError(401, "invalid_api_key", "API key is not valid.");
    const snap = await col("ApiKey").where("key_hash", "==", hashKey(token)).limit(1).get();
    if (snap.empty) throw new ApiError(401, "invalid_api_key", "API key is not valid.");
    const doc = snap.docs[0];
    const key = { id: doc.id, ...doc.data() };
    if (key.revoked_at) throw new ApiError(401, "revoked_api_key", "This API key was revoked.");
    if (!key.agency_id) throw new ApiError(401, "invalid_api_key", "API key is not linked to an agency.");
    const agency = await col("Agency").doc(key.agency_id).get();
    if (!agency.exists || agency.data().status === "suspended") throw new ApiError(403, "agency_suspended", "This agency is suspended.");
    if (planAccess) {
      let access = null;
      try { access = await planAccess(key.agency_id); } catch (err) { console.warn("[api] plan check skipped:", err?.message); }
      if (access && (access.state === "restricted" || access.state === "setup_required")) {
        throw new ApiError(402, "subscription_inactive", "This agency's subscription is inactive. Reactivate it in Settings → Billing.");
      }
      if (access && !access.features?.api_access) {
        throw new ApiError(403, "plan_no_api_access", "API access is not included in this agency's plan. Upgrade to Unlimited or Agency Pro.");
      }
    }
    return key;
  }

  async function rateLimit(key) {
    const minute = Math.floor(now() / 60000);
    const ref = col("RateLimits").doc(`api_${key.id}_${minute}`);
    const count = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const next = (snap.exists ? snap.data().count || 0 : 0) + 1;
      tx.set(ref, { count: next, bucket: "public_api", api_key_id: key.id, agency_id: key.agency_id, updated_at: iso() });
      return next;
    });
    if (count > rateLimitPerMinute) {
      const retry = 60 - Math.floor((now() / 1000) % 60);
      throw new ApiError(429, "rate_limited", `Rate limit is ${rateLimitPerMinute} requests per minute per key.`, { retryAfter: retry });
    }
  }

  async function resolveSubAccount(req, key) {
    const id = str(req.headers?.["x-sub-account-id"] || req.query?.sub_account_id, 128);
    if (!id) throw new ApiError(400, "missing_sub_account", "Send the sub-account id in the X-Sub-Account-Id header or ?sub_account_id=.");
    if (key.sub_account_id && key.sub_account_id !== id) throw new ApiError(403, "sub_account_forbidden", "This key cannot access that sub-account.");
    const snap = await col("SubAccount").doc(id).get();
    if (!snap.exists || snap.data().agency_id !== key.agency_id) throw new ApiError(404, "sub_account_not_found", "Sub-account not found.");
    if (BLOCKED_LIFECYCLE.includes(snap.data().lifecycle_status)) throw new ApiError(403, "sub_account_inactive", "This sub-account is paused or being deleted.");
    return { id, agencyId: key.agency_id, data: snap.data() };
  }

  async function touchKey(key) {
    const last = key.last_used_at ? Date.parse(key.last_used_at) : 0;
    if (now() - last < LAST_USED_THROTTLE_MS) return;
    try {
      await col("ApiKey").doc(key.id).set({ last_used_at: iso() }, { merge: true });
    } catch (err) {
      console.warn("api: could not stamp last_used_at", err?.message || err);
    }
  }

  async function page(q, { limit, cursor }) {
    let query = q.orderBy(docIdField);
    if (cursor) query = query.startAfter(String(cursor));
    const snap = await query.limit(limit + 1).get();
    const docs = snap.docs.slice(0, limit);
    return { data: docs.map(serialize), next_cursor: snap.docs.length > limit ? docs[docs.length - 1].id : null };
  }

  async function loadTenantDoc(collection, id, sub) {
    const snap = await col(collection).doc(String(id)).get();
    if (!snap.exists || snap.data().sub_account_id !== sub.id) throw new ApiError(404, "not_found", `${collection === "Deal" ? "Opportunity" : collection} not found.`);
    return snap;
  }

  // ---- routes ----
  async function listContacts(req, sub) {
    let q = col("Contact").where("sub_account_id", "==", sub.id);
    if (req.query?.email) q = q.where("email", "==", String(req.query.email).trim().toLowerCase());
    if (req.query?.phone) q = q.where("phone", "==", String(req.query.phone).trim());
    return { status: 200, body: await page(q, { limit: clampLimit(req.query?.limit), cursor: req.query?.cursor }) };
  }

  async function getContact(req, sub, id) {
    const snap = await loadTenantDoc("Contact", id, sub);
    return { status: 200, body: { data: serialize(snap) } };
  }

  async function createContact(req, sub) {
    const input = cleanContactInput(req.body);
    if (input.email) {
      const dup = await col("Contact").where("sub_account_id", "==", sub.id).where("email", "==", input.email).limit(1).get();
      if (!dup.empty) throw new ApiError(409, "duplicate_contact", "A contact with this email already exists.", { existingId: dup.docs[0].id });
    }
    const t = iso();
    const docData = {
      ...input,
      tags: input.tags || [],
      source: input.source || "API",
      full_name: [input.first_name, input.last_name].filter(Boolean).join(" ") || null,
      sub_account_id: sub.id,
      agency_id: sub.agencyId,
      created_via: "api",
      created_date: t,
      created_at: t,
      updated_at: t,
    };
    const ref = await col("Contact").add({ ...docData, ...auditContext.currentStamp() });
    return { status: 201, body: { data: { id: ref.id, ...docData } } };
  }

  async function updateContact(req, sub, id) {
    const snap = await loadTenantDoc("Contact", id, sub);
    const input = cleanContactInput(req.body, { partial: true });
    const current = snap.data();
    if (input.custom_fields) input.custom_fields = { ...(current.custom_fields || {}), ...input.custom_fields };
    const next = { ...current, ...input, updated_at: iso() };
    if (input.first_name !== undefined || input.last_name !== undefined) {
      next.full_name = [next.first_name, next.last_name].filter(Boolean).join(" ") || null;
    }
    // Tenant fields can never be moved by the API.
    next.sub_account_id = current.sub_account_id;
    next.agency_id = current.agency_id || sub.agencyId;
    await col("Contact").doc(snap.id).set({ ...next, ...auditContext.currentStamp() });
    return { status: 200, body: { data: { id: snap.id, ...next } } };
  }

  // ---- opportunities & pipelines ----
  /** A pipeline as dealWriteFields expects it: { id, ...data } with its stages in board order. */
  function pipelineOf(snap) {
    const data = snap.data() || {};
    const list = (Array.isArray(data.stages) ? data.stages : []).filter(Boolean);
    const orderOf = (s, i) => (s && typeof s === "object" && s.order !== null && Number.isFinite(Number(s.order)) ? Number(s.order) : i);
    const stages = list.map((s, i) => ({ s, k: orderOf(s, i), i })).sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.s);
    return { id: snap.id, ...data, stages };
  }

  async function loadPipeline(sub, id) {
    return pipelineOf(await loadTenantDoc("Pipeline", id, sub));
  }

  /** The sub-account's default (else first) pipeline. A sub-account with none gets the three default pipelines first. */
  async function defaultPipeline(sub) {
    const pick = (docs) => pipelineOf(docs.find((d) => d.data().is_default) || docs[0]);
    const ps = await col("Pipeline").where("sub_account_id", "==", sub.id).limit(50).get();
    if (ps.docs.length) return pick(ps.docs);
    const created = await ensureDefaultPipelines(db, sub.id, sub.agencyId, { now: iso() });
    const p = created.find((x) => x.is_default) || created[0];
    if (p) {
      const { id, ...data } = p;
      return pipelineOf({ id, data: () => data });
    }
    const again = await col("Pipeline").where("sub_account_id", "==", sub.id).limit(50).get(); // created meanwhile
    return again.docs.length ? pick(again.docs) : null;
  }

  /** body.stage_id / body.stage resolved against the pipeline: { stage_id, stage }, or null when neither is given. */
  function stageInput(b, pipeline) {
    const stages = pipeline?.stages || [];
    const given = (v) => v !== undefined && v !== null && v !== "";
    if (given(b.stage_id)) {
      const st = findStage({ stage_id: String(b.stage_id) }, stages);
      if (!st) throw new ApiError(400, "invalid_stage", "stage_id is not a stage of that pipeline.");
      return { stage_id: st.id, stage: st.name };
    }
    if (given(b.stage)) {
      const want = str(b.stage, 120);
      const st = findStage({ stage: want }, stages);
      if (st) return { stage_id: st.id, stage: st.name };
      if (stages.length) {
        const names = stages.map((s) => (typeof s === "string" ? s : s.name)).join(", ");
        throw new ApiError(400, "invalid_stage", `stage must be one of: ${names}.`);
      }
      return { stage_id: null, stage: want }; // a pipeline without stages keeps the name
    }
    return null;
  }

  /** owner_id must be someone on the sub-account's team (assigned to it, its agency owner, or its owner). */
  async function ownerInput(ownerId, sub) {
    if (ownerId === null || ownerId === "") return { owner_id: null, owner_name: null };
    const id = str(ownerId, 128);
    const snap = await col("Users").doc(id).get();
    const u = snap.exists ? snap.data() : null;
    const member = Boolean(u)
      && !INACTIVE_USER.includes(u.status)
      && ((Array.isArray(u.assigned_subaccounts) && u.assigned_subaccounts.includes(sub.id))
        || (u.role === "agency_owner" && u.agency_id === sub.agencyId)
        || sub.data.owner_uid === id);
    if (!member) throw new ApiError(400, "invalid_owner", "owner_id must be a team member of this sub-account.");
    const name = u.full_name || u.display_name || [u.first_name, u.last_name].filter(Boolean).join(" ") || u.email || null;
    return { owner_id: id, owner_name: name };
  }

  /** The contact by contact_id, else by contact_email / contact_phone; null when none is given. */
  async function contactInput(b, sub) {
    let snap = null;
    if (b.contact_id !== undefined && b.contact_id !== null && b.contact_id !== "") {
      snap = await loadTenantDoc("Contact", str(b.contact_id, 128), sub);
    } else if (b.contact_email || b.contact_phone) {
      const byField = async (field, value) => {
        const r = await col("Contact").where("sub_account_id", "==", sub.id).where(field, "==", value).limit(1).get();
        return r.docs[0] || null;
      };
      if (b.contact_email) {
        const e = str(b.contact_email, 254);
        if (!e || !EMAIL_RE.test(e)) throw new ApiError(400, "invalid_email", "contact_email is not a valid address.");
        snap = await byField("email", e.toLowerCase());
      }
      if (!snap && b.contact_phone) {
        const p = str(b.contact_phone, 32);
        if (!p || !PHONE_RE.test(p)) throw new ApiError(400, "invalid_phone", "contact_phone must be digits, optionally starting with +.");
        snap = await byField("phone", p.replace(/[\s()\-.]/g, ""));
      }
      if (!snap) throw new ApiError(404, "contact_not_found", "No contact with that email or phone in this sub-account. Create it with POST /v1/contacts first.");
    } else if (b.contact_id === null || b.contact_id === "") {
      return { contact_id: null, contact_name: null, contact_email: null, contact_phone: null, contact_company: null };
    } else {
      return null;
    }
    const cd = snap.data();
    return {
      contact_id: snap.id,
      contact_name: cd.full_name || [cd.first_name, cd.last_name].filter(Boolean).join(" ") || cd.email || null,
      contact_email: cd.email || null,
      contact_phone: cd.phone || null,
      contact_company: cd.company || cd.company_name || null,
    };
  }

  async function listOpportunities(req, sub) {
    const q = req.query || {};
    const limit = clampLimit(q.limit);
    const filters = [];
    for (const k of ["pipeline_id", "stage_id", "owner_id", "contact_id"]) {
      if (q[k] !== undefined && q[k] !== "") filters.push([k, str(q[k], 128)]);
    }
    if (q.status !== undefined && q.status !== "") {
      const status = String(str(q.status, 20) || "").toLowerCase();
      if (!DEAL_STATUSES.includes(status)) throw new ApiError(400, "invalid_status", "status must be open, won, lost or abandoned.");
      filters.push(["status", status]);
    }
    const dateOf = (v, name) => {
      if (v === undefined || v === "") return null;
      const d = new Date(String(v));
      if (Number.isNaN(d.getTime())) throw new ApiError(400, "invalid_date", `${name} must be an ISO 8601 date.`);
      return d.toISOString();
    };
    const after = dateOf(q.created_after, "created_after");
    const before = dateOf(q.created_before, "created_before");

    if (!after && !before) {
      let query = col("Deal").where("sub_account_id", "==", sub.id);
      for (const [k, v] of filters) query = query.where(k, "==", v);
      return { status: 200, body: await page(query, { limit, cursor: q.cursor }) };
    }

    // Created-date range: ordered by created_at, then id (index: sub_account_id + created_at). The other filters are
    // applied while scanning, so any combination works without an index per combination. The cursor is a deal id.
    let base = col("Deal").where("sub_account_id", "==", sub.id);
    if (after) base = base.where("created_at", ">=", after);
    if (before) base = base.where("created_at", "<=", before);
    base = base.orderBy("created_at").orderBy(docIdField);
    let last = null;
    if (q.cursor) {
      last = await col("Deal").doc(String(q.cursor)).get();
      if (!last.exists || last.data().sub_account_id !== sub.id) throw new ApiError(400, "invalid_cursor", "cursor is not valid. Start again without it.");
    }
    const matches = (d) => filters.every(([k, v]) => d[k] === v);
    const found = [];
    let scanned = 0;
    let exhausted = false;
    while (found.length <= limit && scanned < MAX_SCAN) {
      const snap = await (last ? base.startAfter(last) : base).limit(SCAN_BATCH).get();
      for (const d of snap.docs) {
        scanned++;
        last = d;
        if (matches(d.data())) found.push(d);
        if (found.length > limit) break;
      }
      if (snap.docs.length < SCAN_BATCH) {
        exhausted = found.length <= limit;
        break;
      }
    }
    const docs = found.slice(0, limit);
    let next = null;
    if (found.length > limit) next = docs[docs.length - 1].id;
    else if (!exhausted && last) next = last.id; // scan budget used up: the next page carries on from here
    return { status: 200, body: { data: docs.map(serialize), next_cursor: next } };
  }

  async function getOpportunity(req, sub, id) {
    return { status: 200, body: { data: serialize(await loadTenantDoc("Deal", id, sub)) } };
  }

  async function createOpportunity(req, sub) {
    const b = req.body;
    const input = cleanOpportunityInput(b);
    const pipeline = b.pipeline_id ? await loadPipeline(sub, str(b.pipeline_id, 128)) : await defaultPipeline(sub);
    Object.assign(input, stageInput(b, pipeline) || {});
    if (b.owner_id !== undefined) Object.assign(input, await ownerInput(b.owner_id, sub));
    Object.assign(input, (await contactInput(b, sub)) || { contact_id: null, contact_name: null });
    if (pipeline) input.pipeline_id = pipeline.id;
    const t = iso();
    const docData = dropUndefined({
      follower_ids: [],
      ...dealWriteFields(null, { ...input, status: input.status || "open" }, pipeline, { now: t, currency: currencyFor(sub.data) }),
      source: input.source || "API",
      pipeline_id: pipeline ? pipeline.id : null,
      sub_account_id: sub.id,
      agency_id: sub.agencyId,
      created_by: null,
      created_via: "api",
      created_date: t,
    });
    const ref = await col("Deal").add({ ...docData, ...auditContext.currentStamp() });
    return { status: 201, body: { data: { id: ref.id, ...docData } } };
  }

  async function updateOpportunity(req, sub, id) {
    const snap = await loadTenantDoc("Deal", id, sub);
    const prev = snap.data();
    const b = req.body;
    const input = cleanOpportunityInput(b, { partial: true });
    let pipeline = null;
    if (b.pipeline_id !== undefined) {
      if (!b.pipeline_id) throw new ApiError(400, "invalid_pipeline", "pipeline_id cannot be empty.");
      pipeline = await loadPipeline(sub, str(b.pipeline_id, 128));
      input.pipeline_id = pipeline.id;
    } else if (prev.pipeline_id) {
      const p = await col("Pipeline").doc(String(prev.pipeline_id)).get();
      pipeline = p.exists && p.data().sub_account_id === sub.id ? pipelineOf(p) : null;
    } else if (b.stage_id !== undefined || b.stage !== undefined) {
      pipeline = await defaultPipeline(sub); // an old deal without a pipeline joins the default one
      if (pipeline) input.pipeline_id = pipeline.id;
    }
    Object.assign(input, stageInput(b, pipeline) || {});
    if (b.owner_id !== undefined) Object.assign(input, await ownerInput(b.owner_id, sub));
    if (b.contact_id !== undefined || b.contact_email || b.contact_phone) Object.assign(input, (await contactInput(b, sub)) || {});
    const patch = dropUndefined(dealWriteFields(prev, input, pipeline, { now: iso(), currency: currencyFor(sub.data) }));
    // Tenant fields can never be moved by the API (cleanOpportunityInput never lets them in; belt and braces).
    delete patch.sub_account_id;
    delete patch.agency_id;
    await col("Deal").doc(snap.id).set({ ...patch, ...auditContext.currentStamp() }, { merge: true });
    return { status: 200, body: { data: { id: snap.id, ...prev, ...patch } } };
  }

  async function deleteOpportunity(req, sub, id) {
    const snap = await loadTenantDoc("Deal", id, sub);
    const gone = snap.data() || {};
    await col("Deal").doc(snap.id).delete();
    // A deleted document carries no stamp: the entry is written here (actor: the key, from audit/context.js).
    await writeAudit({
      agencyId: sub.agencyId || gone.agency_id || null, subAccountId: sub.id, action: "opportunity.deleted", module: "opportunities",
      targetType: "Deal", documentId: snap.id, documentName: gone.title || gone.name || null, summary: "Deleted through the public API",
    }, { db });
    return { status: 200, body: { data: { id: snap.id, deleted: true } } };
  }

  async function listPipelines(req, sub) {
    const snap = await col("Pipeline").where("sub_account_id", "==", sub.id).limit(100).get();
    const data = snap.docs
      .map(pipelineOf)
      .filter((p) => !p.deleted_at)
      .map((p) => ({
        ...p,
        is_default: Boolean(p.is_default),
        stages: p.stages.map((s, i) => (typeof s === "string" ? { id: null, name: s, order: i } : { ...s, order: i })),
      }))
      .sort((a, b) => Number(b.is_default) - Number(a.is_default) || String(a.name || "").localeCompare(String(b.name || "")));
    return { status: 200, body: { data } };
  }

  async function listAppointments(req, sub) {
    const limit = clampLimit(req.query?.limit);
    const from = req.query?.from ? new Date(String(req.query.from)) : null;
    const to = req.query?.to ? new Date(String(req.query.to)) : null;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
      throw new ApiError(400, "invalid_date", "from / to must be ISO 8601 dates.");
    }
    let q = col("Appointment").where("sub_account_id", "==", sub.id);
    if (!from && !to) return { status: 200, body: await page(q, { limit, cursor: req.query?.cursor }) };
    // Date range: ordered by start_time; the cursor is the start_time of the last item returned.
    const after = req.query?.cursor ? new Date(String(req.query.cursor)) : null;
    if (from || after) {
      const lower = after && (!from || after > from) ? after : from;
      q = q.where("start_time", after && lower === after ? ">" : ">=", lower.toISOString());
    }
    if (to) q = q.where("start_time", "<=", to.toISOString());
    const snap = await q.orderBy("start_time").limit(limit + 1).get();
    const docs = snap.docs.slice(0, limit);
    return {
      status: 200,
      body: { data: docs.map(serialize), next_cursor: snap.docs.length > limit ? docs[docs.length - 1].data().start_time : null },
    };
  }

  const ROUTES = [
    { method: "GET", re: /^\/v1\/contacts\/?$/, resource: "contacts", action: "read", fn: listContacts },
    { method: "POST", re: /^\/v1\/contacts\/?$/, resource: "contacts", action: "write", fn: createContact },
    { method: "GET", re: /^\/v1\/contacts\/([^/]+)\/?$/, resource: "contacts", action: "read", fn: getContact },
    { method: "PATCH", re: /^\/v1\/contacts\/([^/]+)\/?$/, resource: "contacts", action: "write", fn: updateContact },
    { method: "GET", re: /^\/v1\/opportunities\/?$/, resource: "opportunities", action: "read", fn: listOpportunities },
    { method: "POST", re: /^\/v1\/opportunities\/?$/, resource: "opportunities", action: "write", fn: createOpportunity },
    { method: "GET", re: /^\/v1\/opportunities\/([^/]+)\/?$/, resource: "opportunities", action: "read", fn: getOpportunity },
    { method: "PATCH", re: /^\/v1\/opportunities\/([^/]+)\/?$/, resource: "opportunities", action: "write", fn: updateOpportunity },
    { method: "DELETE", re: /^\/v1\/opportunities\/([^/]+)\/?$/, resource: "opportunities", action: "write", fn: deleteOpportunity },
    { method: "GET", re: /^\/v1\/pipelines\/?$/, resource: "opportunities", action: "read", fn: listPipelines },
    { method: "GET", re: /^\/v1\/appointments\/?$/, resource: "appointments", action: "read", fn: listAppointments },
  ];

  /** Express-style (req, res). Works with the onRequest request/response objects. */
  async function handle(req, res) {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Sub-Account-Id");
    res.set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    res.set("Cache-Control", "no-store");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    try {
      // When served behind a Hosting rewrite (/api/**) the prefix is kept on the path.
      const path = String(req.path || req.url || "/").split("?")[0].replace(/^\/api(?=\/)/, "");
      const candidates = ROUTES.filter((r) => r.re.test(path));
      if (!candidates.length) throw new ApiError(404, "route_not_found", `No route for ${path}. See Settings -> API Keys for the reference.`);
      const route = candidates.find((r) => r.method === req.method);
      if (!route) throw new ApiError(405, "method_not_allowed", `${req.method} is not supported on ${path}.`);

      const key = await authenticate(req);
      await rateLimit(key);
      if (!hasPermission(key.permissions, route.resource, route.action)) {
        throw new ApiError(403, "insufficient_scope", `This key lacks the ${route.resource}.${route.action} permission.`);
      }
      const sub = await resolveSubAccount(req, key);
      const params = path.match(route.re).slice(1).map(decodeURIComponent);
      const apiActor = { type: "api_key", id: key.id, name: key.name || `API key ${key.prefix || ""}…${key.last4 || ""}`, source: "api", ref: key.id };
      const out = await auditContext.runAs(apiActor, () => route.fn(req, sub, ...params));
      await touchKey(key);
      res.status(out.status).json(out.body);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.extra?.retryAfter) res.set("Retry-After", String(err.extra.retryAfter));
        const body = { error: { code: err.code, message: err.message } };
        if (err.extra?.existingId) body.error.existing_id = err.extra.existingId;
        res.status(err.status).json(body);
        return;
      }
      console.error("api: unexpected error", err);
      res.status(500).json({ error: { code: "internal", message: "Something went wrong. Try again." } });
    }
  }

  return { handle, authenticate, hasPermission };
}

module.exports = { createApiHandler, cleanContactInput, cleanOpportunityInput, hasPermission, hashKey, ApiError, RATE_LIMIT_PER_MINUTE };
