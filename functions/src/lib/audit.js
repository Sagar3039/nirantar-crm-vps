/**
 * Audit log helper. Writes one `AuditLog` document per security-relevant action.
 *
 * Any Cloud Function may call it (other build agents too):
 *
 *   const { writeAudit } = require("./lib/audit");          // from functions/src/*.js
 *   const { writeAudit } = require("../lib/audit");         // from functions/src/<folder>/*.js
 *   await writeAudit({
 *     agencyId,                 // required (string) - the agency the event belongs to
 *     subAccountId,             // optional - set for sub-account scoped events
 *     actor: request.auth,      // optional - { uid, token: { email } } or { uid, email }
 *     action: "team.invite",    // required - dotted verb, see CATEGORIES below for the prefix
 *     targetType: "user",       // optional - what was acted on
 *     targetId: "uid123",       // optional
 *     summary: "Invited jo@x.com as staff", // optional - one human sentence
 *     metadata: { role: "staff" },          // optional - small JSON-safe object (secrets are stripped)
 *   });
 *
 * It never throws: an audit failure must not break the action being audited (it logs instead).
 * Documents are client-read-only (rules: readable by the agency owner / sub-account admins; write: false).
 */
const { db: defaultDb } = require("./admin");

/** The prefix of `action` decides the category shown in the UI filters. */
const CATEGORIES = Object.freeze({
  auth: "auth", // sign-in related: sessions revoked, MFA
  team: "team", // staff / role / invite changes
  billing: "billing",
  snapshot: "snapshot",
  subaccount: "subaccount",
  api_key: "security",
  security: "security",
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

function actorFields(actor) {
  if (!actor) return { actor_uid: null, actor_email: null };
  return {
    actor_uid: actor.uid || null,
    actor_email: actor.email || actor.token?.email || actor.profile?.email || null,
  };
}

/** Pure: builds the document (exported for tests). */
function buildAuditDoc({ agencyId, subAccountId, actor, action, targetType, targetId, summary, metadata }, now = Date.now()) {
  if (!action) throw new Error("audit action is required");
  return {
    agency_id: agencyId || null,
    sub_account_id: subAccountId || null,
    ...actorFields(actor),
    action: String(action),
    category: categoryOf(action),
    target_type: targetType || null,
    target_id: targetId ? String(targetId) : null,
    summary: summary ? String(summary).slice(0, 300) : null,
    metadata: sanitizeMetadata(metadata || null),
    created_at: new Date(now).toISOString(),
  };
}

/** `id` (optional) gives the entry a fixed document id, so writing the same event twice keeps one entry. */
async function writeAudit(entry, { db = defaultDb, now = Date.now(), id = null } = {}) {
  try {
    const docData = buildAuditDoc(entry, now);
    if (!docData.agency_id && !docData.sub_account_id) return null;
    if (id) {
      await db.collection("AuditLog").doc(String(id)).set(docData);
      return String(id);
    }
    const ref = await db.collection("AuditLog").add(docData);
    return ref.id;
  } catch (err) {
    console.warn("writeAudit failed:", err?.message || err);
    return null;
  }
}

module.exports = { writeAudit, buildAuditDoc, sanitizeMetadata, categoryOf, CATEGORIES };
