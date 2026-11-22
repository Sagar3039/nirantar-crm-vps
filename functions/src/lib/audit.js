/**
 * Audit log helper. Writes one `AuditLog` document per thing someone did (schema: functions/src/audit/model.js).
 *
 * Any Cloud Function may call it (other build agents too):
 *
 *   const { writeAudit } = require("./lib/audit");          // from functions/src/*.js
 *   const { writeAudit } = require("../lib/audit");         // from functions/src/<folder>/*.js
 *   await writeAudit({
 *     agencyId,                 // required (string) - the agency the event belongs to
 *     subAccountId,             // optional - set for sub-account scoped events
 *     actor: request.auth,      // optional - a caller ({ uid, token: { email }, profile? }), { uid, email }, or an actor
 *                               //   from audit/model.js ({ type, id, name, ... }); default: the request's actor
 *                               //   (audit/context.js runAs), else "System"
 *     action: "team.invite",    // required - dotted code, see functions/src/audit/catalog.json (module + label)
 *     targetType: "user",       // optional - what was acted on
 *     targetId: "uid123",       // optional (document_id)
 *     documentName: "Jo Smith", // optional - the record's name, shown in the Name column
 *     summary: "Invited jo@x.com as staff", // optional - one human sentence
 *     changes: [{ field, before, after }],  // optional - field-level before / after (values cut, secrets hidden)
 *     links: { bulk_action_id },            // optional - ids the detail drawer links to
 *     request,                              // optional - the callable request (ip / user agent are kept)
 *     metadata: { role: "staff" },          // optional - small JSON-safe object (secrets are stripped)
 *   });
 *
 * It never throws: an audit failure must not break the action being audited (it logs instead).
 * Documents are client-read-only (rules: readable by the agency owner / sub-account admins; write: false).
 */
const { db: defaultDb } = require("./admin");
const model = require("../audit/model");
const auditContext = require("../audit/context");

/** The older coarse category (kept on every entry for clients built before modules). */
const CATEGORIES = Object.freeze({
  auth: "auth", // sign-in related: sessions revoked, MFA
  team: "team", // staff / role / invite changes
  billing: "billing",
  snapshot: "snapshot",
  subaccount: "subaccount",
  api_key: "security",
  security: "security",
  audit_log: "security",
  settings: "settings",
  agency: "settings",
  platform: "settings",
  bulk_action: "bulk", // every bulk operation: start and finish, with its stats (lib/bulkActionRecord.js)
});

const SECRET_KEY = /(secret|password|token|key_hash|api_key|auth_token|private)/i;

function categoryOf(action) {
  const prefix = String(action || "").split(".")[0];
  return CATEGORIES[prefix] || "other";
}

/** Drops secret-looking keys and caps size so a careless caller cannot bloat or leak into the log. */
function sanitizeMetadata(meta, depth = 0) {
  if (meta === null || meta === undefined) return null;
  if (typeof meta !== "object") {
    return typeof meta === "string" ? meta.slice(0, 500) : meta;
  }
  if (depth > 2) return null;
  if (meta instanceof Date) return meta.toISOString();
  if (Array.isArray(meta)) return meta.slice(0, 20).map((v) => sanitizeMetadata(v, depth + 1));
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(meta)) {
    if (n++ >= 30) break;
    if (SECRET_KEY.test(k)) continue;
    if (v === undefined) continue;
    out[k] = sanitizeMetadata(v, depth + 1);
  }
  return out;
}

/**
 * The actor of an entry: an actor object ({ type, ... }) as is; a caller / { uid, email } as that person; nothing ->
 * the request's actor (audit/context.js), else System.
 */
function resolveActor(actor, agencyId) {
  if (actor && typeof actor === "object" && actor.type && model.catalog.actorTypes[actor.type]) return model.normalizeActor(actor);
  if (actor && typeof actor === "object" && actor.uid) {
    return model.userActor(actor.uid, actor.profile || null, {
      tenantAgencyId: agencyId && agencyId !== "platform" ? agencyId : null,
      email: actor.email || actor.token?.email || actor.profile?.email || null,
    });
  }
  // Someone without a login, named by the caller (a client using a Social Planner connect invite link).
  if (actor && typeof actor === "object" && (actor.email || actor.name)) {
    return model.normalizeActor({ type: "public", id: "public", name: actor.name || actor.email, email: actor.email || null, source: "public" });
  }
  return auditContext.currentActor() || model.systemActor();
}

function cleanLinks(links) {
  if (!links || typeof links !== "object") return null;
  const out = {};
  for (const [k, v] of Object.entries(links)) {
    if (v === undefined || v === null || v === "") continue;
    out[String(k).slice(0, 40)] = String(v).slice(0, 200);
  }
  return Object.keys(out).length ? out : null;
}

/** Pure: builds the document (exported for tests). */
function buildAuditDoc(entry, now = Date.now()) {
  const {
    agencyId, subAccountId, actor, action, targetType, targetId, summary, metadata,
    module, actionLabel, documentId, documentName, changes, links, request,
  } = entry || {};
  if (!action) throw new Error("audit action is required");
  const a = resolveActor(actor, agencyId);
  const docId = documentId || targetId;
  const mod = module && model.MODULE_IDS.has(module) ? module : model.moduleForAction(action);
  return {
    agency_id: agencyId || null,
    sub_account_id: subAccountId || null,
    module: mod,
    action: String(action),
    action_label: String(actionLabel || model.actionLabel(action)).slice(0, 80),
    category: categoryOf(action),
    document_id: docId ? String(docId).slice(0, 200) : null,
    document_name: documentName ? String(documentName).slice(0, 200) : null,
    target_type: targetType || null,
    target_id: docId ? String(docId).slice(0, 200) : null,
    actor: a,
    actor_key: model.actorKey(a),
    actor_type: a.type,
    actor_uid: a.type === "user" || a.type === "platform_admin" ? a.id || null : null,
    actor_email: a.email || null,
    summary: summary ? String(summary).slice(0, 300) : null,
    changes: model.sanitizeChanges(changes),
    links: cleanLinks(links),
    request: request ? (request.ip !== undefined || request.user_agent !== undefined ? request : auditContext.requestInfo(request)) : null,
    metadata: sanitizeMetadata(metadata || null),
    created_at: new Date(now).toISOString(),
    expires_at: model.expiresAt(now),
  };
}

/** The agency of a sub-account (entries written with only a sub-account still show on the agency's log). Cached. */
const agencyCache = new Map();
async function agencyOfSubAccount(db, subAccountId) {
  const hit = agencyCache.get(subAccountId);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.value;
  let value = null;
  try {
    const snap = await db.collection("SubAccount").doc(String(subAccountId)).get();
    value = snap.exists ? snap.data().agency_id || null : null;
  } catch {
    value = null;
  }
  if (agencyCache.size > 1000) agencyCache.clear();
  agencyCache.set(subAccountId, { at: Date.now(), value });
  return value;
}

const ALREADY_EXISTS = (err) => err?.code === 6 || err?.code === "already-exists" || /already exists/i.test(String(err?.message || ""));

/**
 * `id` (optional) gives the entry a fixed document id, so writing the same event twice keeps one entry.
 * `ifAbsent` with an id: keep an existing entry instead of replacing it.
 */
async function writeAudit(entry, { db = defaultDb, now = Date.now(), id = null, ifAbsent = false } = {}) {
  try {
    const docData = buildAuditDoc(entry, now);
    if (!docData.agency_id && !docData.sub_account_id) return null;
    if (!docData.agency_id) docData.agency_id = await agencyOfSubAccount(db, docData.sub_account_id);
    if (id) {
      const ref = db.collection("AuditLog").doc(String(id));
      if (ifAbsent && typeof ref.create === "function") {
        try {
          await ref.create(docData);
        } catch (err) {
          if (!ALREADY_EXISTS(err)) throw err;
        }
      } else if (ifAbsent) {
        const snap = await ref.get();
        if (!snap.exists) await ref.set(docData);
      } else {
        await ref.set(docData);
      }
      return String(id);
    }
    const ref = await db.collection("AuditLog").add(docData);
    return ref.id;
  } catch (err) {
    console.warn("writeAudit failed:", err?.message || err);
    return null;
  }
}

/** Adds an entry to a write batch (it commits with the change it records). Returns the entry id, or null. */
function addAuditToBatch(batch, db, entry, { now = Date.now(), id = null } = {}) {
  try {
    const docData = buildAuditDoc(entry, now);
    if (!docData.agency_id && !docData.sub_account_id) return null;
    const ref = id ? db.collection("AuditLog").doc(String(id)) : db.collection("AuditLog").doc();
    batch.set(ref, docData);
    return ref.id;
  } catch (err) {
    console.warn("addAuditToBatch failed:", err?.message || err);
    return null;
  }
}

module.exports = { writeAudit, addAuditToBatch, buildAuditDoc, sanitizeMetadata, categoryOf, resolveActor, CATEGORIES };
