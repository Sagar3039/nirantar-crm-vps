/**
 * Audit log model (pure: no Firestore, unit tested in functions/test/audit-logs.test.js).
 *
 * One AuditLog document per thing someone did, GoHighLevel style ("who did what to which record"):
 *
 *   AuditLog/{id}
 *     agency_id, sub_account_id          tenant (sub_account_id null for agency-level events)
 *     module                             catalog.json module id ("contacts", "workflows", ...)
 *     action, action_label               stable code ("contact.tag_added") + its label ("Tag Added")
 *     document_id, document_name         the record acted on (target_id / target_type kept for older readers)
 *     actor { type, id, name, email, role, source, label, impersonated }
 *       type    user | platform_admin | workflow | bulk_action | api_key | public | ai_agent | integration | system
 *       source  web | mobile | api | workflow | bulk_action | import | public | ai_agent | integration | scheduled | webhook | system
 *     actor_key "<type>:<id>"             one field for the "Select users" filter (Firestore `in`)
 *     actor_uid, actor_email              the person, when there is one (older entries only have these)
 *     changes [{ field, label, before, after }]   only the fields that changed; values cut to MAX_VALUE_CHARS,
 *                                         secrets hidden, at most MAX_CHANGES
 *     summary                            one human sentence
 *     links { bulk_action_id, workflow_id, contact_id, ... }
 *     request { ip, user_agent }         set when the server handled the request itself (callables)
 *     metadata                           small JSON (secret-looking keys dropped)
 *     category                           the older coarse filter (still written for older readers)
 *     created_at                         ISO string (sort key)
 *     expires_at                         Date: Firestore TTL deletes the entry then (RETENTION_DAYS)
 */
const catalog = require("./auditCatalog.json");

/** How long entries are kept (Firestore TTL policy on AuditLog.expires_at, firestore.indexes.json). */
const DEFAULT_RETENTION_DAYS = 365;
function retentionDays(env = process.env) {
  const n = Number(env.AUDIT_RETENTION_DAYS);
  return Number.isFinite(n) && n >= 30 && n <= 3650 ? Math.floor(n) : DEFAULT_RETENTION_DAYS;
}
const DAY_MS = 24 * 60 * 60 * 1000;
function expiresAt(now = Date.now(), env = process.env) {
  return new Date(now + retentionDays(env) * DAY_MS);
}

const MAX_CHANGES = 40;
const MAX_VALUE_CHARS = 300;
const MAX_LIST_ITEMS = 25;

const MODULE_IDS = new Set(catalog.modules.map((m) => m.id));
const MODULE_LABEL = Object.fromEntries(catalog.modules.map((m) => [m.id, m.label]));

/** The module an action belongs to: the catalog first, then its prefix (older action names). */
function moduleForAction(action) {
  const a = String(action || "");
  if (catalog.actions[a]) return catalog.actions[a].module;
  if (/^subaccount\.recording/.test(a)) return "recordings";
  if (/^subaccount\.data_export/.test(a)) return "security";
  const prefix = a.split(".")[0];
  return catalog.legacyPrefixes[prefix] || "settings";
}

const titleCase = (s) => String(s || "").replace(/[_.-]+/g, " ").trim().replace(/\b\w/g, (c) => c.toUpperCase());

function actionLabel(action) {
  const a = String(action || "");
  if (catalog.actions[a]) return catalog.actions[a].label;
  const verb = a.split(".").slice(1).join(" ") || a;
  return titleCase(verb) || "Event";
}

function actionKind(action) {
  const a = String(action || "");
  if (catalog.actions[a]) return catalog.actions[a].kind;
  if (/(created|added|invite|import|connected|uploaded)$/.test(a)) return "create";
  if (/(deleted|removed|revoked|purged)$/.test(a)) return "delete";
  return "update";
}

// ------------------------------------------------------------------------------------------------- values --

/** Field names whose values never go into the log (shown as "[hidden]"). */
const SECRET_FIELD = /(password|secret|token|api_?key|key_hash|auth_?token|private|otp|cvv|card_?number|iban|account_?number|routing|aadhaar|ssn|pan_?number)/i;
const isSecretField = (name) => SECRET_FIELD.test(String(name || ""));
const HIDDEN = "[hidden]";

/** A JSON-safe, size-capped copy of a value for before / after (Timestamps -> ISO, long text cut, deep maps flattened). */
function sanitizeValue(v, depth = 0) {
  if (v === undefined || v === null) return null;
  if (typeof v === "string") return v.length > MAX_VALUE_CHARS ? `${v.slice(0, MAX_VALUE_CHARS)}…` : v;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v.toDate === "function") {
    try { return v.toDate().toISOString(); } catch { return null; }
  }
  if (typeof v === "object" && typeof v.seconds === "number" && typeof v.nanoseconds === "number" && Object.keys(v).length === 2) {
    return new Date(v.seconds * 1000 + Math.floor(v.nanoseconds / 1e6)).toISOString();
  }
  if (typeof v === "object" && v.latitude !== undefined && v.longitude !== undefined && Object.keys(v).length <= 2) {
    return `${v.latitude},${v.longitude}`;
  }
  if (Array.isArray(v)) {
    const out = v.slice(0, MAX_LIST_ITEMS).map((x) => sanitizeValue(x, depth + 1));
    if (v.length > MAX_LIST_ITEMS) out.push(`… ${v.length - MAX_LIST_ITEMS} more`);
    return out;
  }
  if (typeof v === "object") {
    if (depth >= 2) {
      const s = JSON.stringify(v);
      return s && s.length > MAX_VALUE_CHARS ? `${s.slice(0, MAX_VALUE_CHARS)}…` : s;
    }
    const out = {};
    let n = 0;
    for (const [k, x] of Object.entries(v)) {
      if (n++ >= 20) { out["…"] = "more"; break; }
      out[k] = isSecretField(k) ? HIDDEN : sanitizeValue(x, depth + 1);
    }
    return out;
  }
  return String(v).slice(0, MAX_VALUE_CHARS);
}

/** Stable comparison of two stored values (key order of maps does not matter, Timestamps compare by instant). */
function canon(v) {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object" && typeof v.toDate === "function") {
    try { return v.toDate().toISOString(); } catch { return null; }
  }
  if (Array.isArray(v)) return v.map(canon);
  if (typeof v === "object") {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canon(v[k]);
    return out;
  }
  return v;
}
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

// -------------------------------------------------------------------------------------------------- diffs --

/**
 * Bookkeeping that changes all the time and says nothing about what a person did: timestamps the app or the server
 * keep, counters, search helpers, sync state, the actor stamps themselves.
 */
const IGNORED_KEYS = new Set([
  "updated_at", "updated_date", "updatedAt", "modified_at", "last_used_at", "last_activity_at", "last_activity_type",
  "conversation_number", // the number a contact last talked with (conversations/conversationNumber.js), kept by the server
  "automation_meta", "updated_by", "updated_by_source", "updated_by_at", "updated_by_ref", "updated_by_name",
  "score", "lead_score", "score_updated_at", "version", "_version", "schema_version", "rev", "revision",
  "reminders_sent", "lease_until", "next_run_at", "heartbeat_at", "stats", "metrics", "counters", "sync_state",
  "etag", "sequence", "ics_sequence", "search_tokens", "search_keywords", "keywords", "name_lower", "email_lower",
  "phone_digits", "phone_e164_digits", "normalized_phone", "lock", "locked_by",
]);
const IGNORED_PATTERNS = [
  /^_/, // private bookkeeping
  /_count$/, /^count_/, // counters
  /^last_.*_(at|date|id|by)$/, // last_review_request_at, last_merged_at, last_message_id ...
  /_lower(case)?$/, /_digits$/, /^search_/,
  /^sync_/, /^google_/, /^outlook_/, /^external_sync/, /_synced_at$/, /_sync_at$/,
];
function isIgnoredKey(key, extra = null) {
  if (IGNORED_KEYS.has(key)) return true;
  if (extra && extra.has(key)) return true;
  return IGNORED_PATTERNS.some((re) => re.test(key));
}

const FIELD_LABELS = {
  first_name: "First Name", last_name: "Last Name", full_name: "Full Name", name: "Name", email: "Email", phone: "Phone",
  company: "Company", company_name: "Company", assigned_to: "Owner", owner_id: "Owner", tags: "Tags", dnd: "DND",
  dnd_settings: "DND", source: "Source", address1: "Address", city: "City", state: "State", country: "Country",
  postal_code: "Postal Code", date_of_birth: "Date of Birth", website: "Website", timezone: "Time Zone",
  title: "Title", status: "Status", value: "Value", monetary_value: "Value", pipeline_id: "Pipeline", stage_id: "Stage",
  stage: "Stage", stage_name: "Stage", contact_id: "Contact", start_time: "Start", end_time: "End", calendar_id: "Calendar",
  notes: "Notes", description: "Description", steps: "Steps", triggers: "Triggers", trigger: "Trigger", settings: "Settings",
  draft: "Draft", subject: "Subject", body: "Body", fields: "Fields", total: "Total", due_date: "Due Date",
  custom_fields: "Custom Fields", additional_emails: "Additional Emails", additional_phones: "Additional Phones",
  lost_reason: "Lost Reason", follower_ids: "Followers", stages: "Stages", key: "Key", field_key: "Key", type: "Type",
};

function fieldLabel(path) {
  const parts = String(path).split(".");
  const last = parts[parts.length - 1];
  if (parts.length > 1 && (parts[0] === "custom_fields" || parts[0] === "customFields")) return `Custom Field: ${titleCase(last)}`;
  if (parts.length > 1 && parts[0] === "dnd_settings") return `DND (${last === "all" ? "all channels" : titleCase(last)})`;
  if (parts.length === 1) return FIELD_LABELS[last] || titleCase(last);
  return `${FIELD_LABELS[parts[0]] || titleCase(parts[0])}: ${FIELD_LABELS[last] || titleCase(last)}`;
}

/** Maps whose keys are diffed one level down (each changed key is its own row). */
const NESTED_DIFF = new Set(["custom_fields", "customFields", "dnd_settings", "settings", "address", "company_settings"]);

/**
 * The fields that changed between two versions of a document: [{ field, label, before, after }], ignored keys skipped,
 * values sanitized, at most MAX_CHANGES rows (sorted by field). `ignore` adds collection-specific keys to skip.
 */
function diffFields(before, after, { ignore = null, nested = NESTED_DIFF } = {}) {
  const b = before || {};
  const a = after || {};
  const keys = Array.from(new Set([...Object.keys(b), ...Object.keys(a)])).sort();
  const out = [];
  for (const k of keys) {
    if (isIgnoredKey(k, ignore)) continue;
    if (same(b[k], a[k])) continue;
    const bothMaps = b[k] && a[k] && typeof b[k] === "object" && typeof a[k] === "object" && !Array.isArray(b[k]) && !Array.isArray(a[k]);
    if (nested.has(k) && (bothMaps || (a[k] && typeof a[k] === "object" && !Array.isArray(a[k]) && !b[k]) || (b[k] && typeof b[k] === "object" && !Array.isArray(b[k]) && !a[k]))) {
      const bm = b[k] && typeof b[k] === "object" ? b[k] : {};
      const am = a[k] && typeof a[k] === "object" ? a[k] : {};
      for (const sk of Array.from(new Set([...Object.keys(bm), ...Object.keys(am)])).sort()) {
        if (isIgnoredKey(sk, ignore) || same(bm[sk], am[sk])) continue;
        out.push(changeRow(`${k}.${sk}`, bm[sk], am[sk]));
      }
      continue;
    }
    out.push(changeRow(k, b[k], a[k]));
  }
  return out.slice(0, MAX_CHANGES);
}

function changeRow(field, before, after) {
  const secret = isSecretField(field.split(".").pop());
  return {
    field,
    label: fieldLabel(field),
    before: secret ? (before === undefined || before === null ? null : HIDDEN) : sanitizeValue(before),
    after: secret ? (after === undefined || after === null ? null : HIDDEN) : sanitizeValue(after),
  };
}

/** Changes supplied by a caller (already { field, before, after }), sanitized the same way. */
function sanitizeChanges(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_CHANGES).filter((c) => c && c.field).map((c) => ({
    ...changeRow(String(c.field).slice(0, 120), c.before, c.after),
    ...(c.label ? { label: String(c.label).slice(0, 120) } : {}),
  }));
}

// ------------------------------------------------------------------------------------------------- actors --

const nameOfProfile = (p = {}, fallback = "") => {
  const full = [p.first_name, p.last_name].filter(Boolean).join(" ").trim();
  return String(p.display_name || p.full_name || p.name || full || (p.email ? String(p.email).split("@")[0] : "") || fallback || "Team member").slice(0, 120);
};

const PLATFORM_ROLES = new Set(["platform_admin", "platformAdmin"]);

function actorLabel(actor) {
  if (!actor) return catalog.actorTypes.system;
  if (actor.type === "platform_admin") return catalog.actorTypes.platform_admin;
  if (actor.type === "user") return catalog.sourceLabels[actor.source] || catalog.actorTypes.user;
  return catalog.actorTypes[actor.type] || catalog.sourceLabels[actor.source] || "System";
}

/** Fills label / key defaults. Every actor written goes through this. */
function normalizeActor(actor) {
  const a = actor && typeof actor === "object" ? actor : {};
  const type = catalog.actorTypes[a.type] ? a.type : a.uid || a.id ? "user" : "system";
  const out = {
    type,
    id: a.id || a.uid || (type === "system" ? "system" : null),
    name: String(a.name || (type === "system" ? "System" : type === "public" ? "Public visitor" : "Unknown")).slice(0, 120),
    email: a.email ? String(a.email).slice(0, 200) : null,
    role: a.role ? String(a.role).slice(0, 40) : null,
    source: catalog.sourceLabels[a.source] ? a.source : type === "user" || type === "platform_admin" ? "web" : type === "system" ? "system" : type,
    impersonated: Boolean(a.impersonated),
  };
  if (a.ref) out.ref = String(a.ref).slice(0, 128);
  out.label = actorLabel(out);
  return out;
}

const actorKey = (actor) => `${actor?.type === "platform_admin" ? "user" : actor?.type || "system"}:${actor?.id || "system"}`;

/**
 * A person (Users profile) as an actor. A platform admin working inside an agency that is not their own is flagged
 * (impersonated: true): they are "viewing as" that agency.
 */
function userActor(uid, profile = null, { source = "web", tenantAgencyId = null, email = null } = {}) {
  const p = profile || {};
  const isPlatform = PLATFORM_ROLES.has(p.role);
  return normalizeActor({
    type: isPlatform ? "platform_admin" : "user",
    id: uid,
    name: nameOfProfile(p, email), // never the raw uid: "Team member" when nothing better is known
    email: p.email || email || null,
    role: p.role || null,
    source,
    impersonated: isPlatform && Boolean(tenantAgencyId) && tenantAgencyId !== (p.agency_id || null),
  });
}

const systemActor = (name = "System", source = "system") => normalizeActor({ type: "system", id: "system", name, source });
const workflowActor = (id, name) => normalizeActor({ type: "workflow", id, name: name || "Workflow", source: "workflow" });
const publicActor = (name = "Public visitor") => normalizeActor({ type: "public", id: "public", name, source: "public" });

// ------------------------------------------------------------------------------------------------ stamps --

/**
 * "Who made this write" stamp on a record, read by the audit triggers (attribution.js):
 *   updated_by         uid (people) / workflow / api key id
 *   updated_by_source  web | mobile (browsers, enforced by firestore.rules) or a server source (bulk_action, api, ...)
 *   updated_by_at      ISO time: a stamp only counts for the write that changed it
 *   updated_by_ref     what it ran as (bulk action id, api key id) - server writes only
 *   updated_by_name    display name for server stamps
 * Browsers may only stamp themselves from web / mobile (firestore.rules actorStampOk); server writes are trusted.
 */
const STAMP_KEYS = ["updated_by", "updated_by_source", "updated_by_at", "updated_by_ref", "updated_by_name"];

function stampFields(actor, now = new Date()) {
  const a = normalizeActor(actor);
  return {
    updated_by: a.type === "system" ? null : a.id,
    updated_by_source: a.source,
    updated_by_at: (now instanceof Date ? now : new Date(now)).toISOString(),
    updated_by_ref: a.ref || null,
    updated_by_name: a.name,
  };
}

/**
 * The stamp this write set, or null (missing, or carried over from the previous version). updated_by_at is what makes a
 * stamp new: firestore.rules only let a browser touch it while naming itself from web / mobile, so a browser can
 * neither stamp someone else nor revive an old server stamp by changing updated_by alone.
 */
function freshStamp(before, after) {
  if (!after || !after.updated_by_at || !after.updated_by_source) return null;
  if (before && same(before.updated_by_at, after.updated_by_at)) return null;
  return {
    by: after.updated_by || null,
    source: String(after.updated_by_source),
    ref: after.updated_by_ref || null,
    name: after.updated_by_name || null,
  };
}

/** The workflow that made this write (runner.workflowStamp sets automation_meta with a fresh write_id), or null. */
function freshWorkflowWrite(before, after) {
  const m = after?.automation_meta;
  if (!m || !m.write_id || !m.automation_id) return null;
  if (before?.automation_meta?.write_id === m.write_id) return null;
  return { automationId: String(m.automation_id), runId: m.last_run_id || null };
}

const BROWSER_SOURCES = new Set(["web", "mobile"]);

module.exports = {
  catalog, MODULE_IDS, MODULE_LABEL, DEFAULT_RETENTION_DAYS, retentionDays, expiresAt, MAX_CHANGES, MAX_VALUE_CHARS,
  moduleForAction, actionLabel, actionKind, titleCase,
  SECRET_FIELD, isSecretField, HIDDEN, sanitizeValue, same, IGNORED_KEYS, isIgnoredKey, fieldLabel, diffFields, sanitizeChanges,
  nameOfProfile, normalizeActor, actorKey, actorLabel, userActor, systemActor, workflowActor, publicActor,
  STAMP_KEYS, stampFields, freshStamp, freshWorkflowWrite, BROWSER_SOURCES,
};
