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
 *   GET    /v1/opportunities       ?limit&cursor&pipeline_id=&status=
 *   POST   /v1/opportunities       { title, value, pipeline_id?, stage? | stage_id?, contact_id?, status? }
 *   GET    /v1/appointments        ?limit&cursor&from=<ISO>&to=<ISO>
 *
 * Key permissions: ApiKey.permissions contains "*" or "<resource>.<read|write>" or "<resource>.*".
 * Per-key rate limit: RATE_LIMIT_PER_MINUTE requests per minute (429 + Retry-After past it).
 * Errors are JSON: { error: { code, message } }.
 */
const crypto = require("node:crypto");

const RATE_LIMIT_PER_MINUTE = 120;
const LAST_USED_THROTTLE_MS = 5 * 60 * 1000;
const MAX_LIMIT = 100;

const CONTACT_FIELDS = ["first_name", "last_name", "email", "phone", "company", "tags", "source", "custom_fields"];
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
    if (p && !/^\+?[0-9 ()\-.]{6,32}$/.test(p)) throw new ApiError(400, "invalid_phone", "phone must be digits, optionally starting with +.");
    out.phone = p ? p.replace(/[\s()\-.]/g, "") : null;
  }
  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags) || body.tags.length > 50 || body.tags.some((t) => typeof t !== "string")) {
      throw new ApiError(400, "invalid_tags", "tags must be an array of up to 50 strings.");
    }
    out.tags = Array.from(new Set(body.tags.map((t) => t.trim().slice(0, 100)).filter(Boolean)));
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
    const ref = await col("Contact").add(docData);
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
    await col("Contact").doc(snap.id).set(next);
    return { status: 200, body: { data: { id: snap.id, ...next } } };
  }

  async function listOpportunities(req, sub) {
    let q = col("Deal").where("sub_account_id", "==", sub.id);
    if (req.query?.pipeline_id) q = q.where("pipeline_id", "==", String(req.query.pipeline_id));
    if (req.query?.status) q = q.where("status", "==", String(req.query.status));
    return { status: 200, body: await page(q, { limit: clampLimit(req.query?.limit), cursor: req.query?.cursor }) };
  }

  async function createOpportunity(req, sub) {
    const b = req.body;
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new ApiError(400, "invalid_body", "Send a JSON object.");
    const title = str(b.title ?? b.name, 200);
    if (!title) throw new ApiError(400, "missing_title", "title is required.");
    const value = b.value === undefined || b.value === null || b.value === "" ? 0 : Number(b.value);
    if (!Number.isFinite(value) || value < 0) throw new ApiError(400, "invalid_value", "value must be a number >= 0.");
    const status = b.status === undefined ? "open" : str(b.status, 20);
    if (!["open", "won", "lost", "abandoned"].includes(status)) throw new ApiError(400, "invalid_status", "status must be open, won, lost or abandoned.");

    // Pipeline: the one given, else the sub-account's default (or first) pipeline.
    let pipelineDoc = null;
    if (b.pipeline_id) {
      pipelineDoc = await loadTenantDoc("Pipeline", str(b.pipeline_id, 128), sub);
    } else {
      const ps = await col("Pipeline").where("sub_account_id", "==", sub.id).limit(50).get();
      pipelineDoc = ps.docs.find((d) => d.data().is_default) || ps.docs[0] || null;
    }
    const stages = pipelineDoc ? [...(pipelineDoc.data().stages || [])].sort((a, c) => (a.order || 0) - (c.order || 0)) : [];
    // Stages are { id, name } objects (very old pipelines: plain names). Deals store both the
    // stage name and its id, so renaming a stage does not detach the deal.
    const stageNameOf = (s) => (s && typeof s === "object" ? String(s.name ?? "") : String(s ?? ""));
    const stageIdOf = (s) => (s && typeof s === "object" && s.id !== undefined && s.id !== null && s.id !== "" ? String(s.id) : null);
    let stageName = null;
    let stageId = null;
    if (b.stage_id !== undefined) {
      const st = stages.find((s) => stageIdOf(s) !== null && stageIdOf(s) === String(b.stage_id));
      if (!st) throw new ApiError(400, "invalid_stage", "stage_id is not a stage of that pipeline.");
      stageName = stageNameOf(st);
      stageId = stageIdOf(st);
    } else if (b.stage !== undefined) {
      const want = str(b.stage, 120);
      const st = stages.find((s) => stageNameOf(s).toLowerCase() === String(want || "").toLowerCase());
      if (stages.length && !st) throw new ApiError(400, "invalid_stage", `stage must be one of: ${stages.map(stageNameOf).join(", ")}.`);
      stageName = st ? stageNameOf(st) : want;
      stageId = st ? stageIdOf(st) : null;
    } else {
      stageName = stages[0] ? stageNameOf(stages[0]) : null;
      stageId = stages[0] ? stageIdOf(stages[0]) : null;
    }

    let contact = null;
    if (b.contact_id) contact = await loadTenantDoc("Contact", str(b.contact_id, 128), sub);
    const cd = contact ? contact.data() : null;
    const t = iso();
    const docData = {
      title,
      value,
      status,
      stage: stageName,
      stage_id: stageId,
      pipeline_id: pipelineDoc ? pipelineDoc.id : null,
      contact_id: contact ? contact.id : null,
      contact_name: cd ? cd.full_name || [cd.first_name, cd.last_name].filter(Boolean).join(" ") || cd.email || null : null,
      sub_account_id: sub.id,
      agency_id: sub.agencyId,
      created_via: "api",
      created_at: t,
      created_date: t,
      updated_at: t,
    };
    const ref = await col("Deal").add(docData);
    return { status: 201, body: { data: { id: ref.id, ...docData } } };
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
    { method: "GET", re: /^\/v1\/appointments\/?$/, resource: "appointments", action: "read", fn: listAppointments },
  ];

  /** Express-style (req, res). Works with the onRequest request/response objects. */
  async function handle(req, res) {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Sub-Account-Id");
    res.set("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS");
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
      const out = await route.fn(req, sub, ...params);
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

module.exports = { createApiHandler, cleanContactInput, hasPermission, hashKey, ApiError, RATE_LIMIT_PER_MINUTE };
