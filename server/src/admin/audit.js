/**
 * The audit log on PostgreSQL (table audit_entries, migrations/801_admin.sql): the same entries the Firebase version
 * writes to AuditLog, from the same pure code (src/admin/vendor/audit*.cjs = functions/src/audit/{model,records,query,
 * exports}.js, only require paths differ; re-copy them when the Firebase audit code changes).
 *
 *   buildAuditDoc(entry, now)        port of functions/src/lib/audit.js buildAuditDoc (no request context on the VPS)
 *   writeAudit(db, entry, opts)      one explicit entry (tenancy writes, exports, ...); never throws
 *   entriesForEvent(ev, actor)       outbox event -> Firebase-style entries (audit/records.js COLLECTIONS)
 *   auditEntriesHandler              outbox handler "audit_entries": contact / deal / pipeline / appointment /
 *                                    booking_calendar / media_file / invoice / automation / campaign / form /
 *                                    document / custom_field / tag events -> audit_entries
 *   listEntries / listActors         the auditLogs callable's list / actors (newest first, keyset cursor)
 *   pruneExpired(pool)               retention: entries whose expires_at passed (worker, hourly, in batches)
 */
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { contactDoc } from "../lib/contactModel.js";
import { dealDoc, pipelineDoc } from "../lib/dealModel.js";
import { appointmentDoc, calendarDoc } from "../calendars/model.js";

const require = createRequire(import.meta.url);
export const model = require("./vendor/auditModel.cjs");
export const records = require("./vendor/auditRecords.cjs");
export const auditQuery = require("./vendor/auditQuery.cjs");
export const auditExports = require("./vendor/auditExports.cjs");

/** The older coarse category (functions/src/lib/audit.js CATEGORIES). */
const CATEGORIES = Object.freeze({
  auth: "auth", team: "team", billing: "billing", snapshot: "snapshot", subaccount: "subaccount", api_key: "security",
  security: "security", audit_log: "security", settings: "settings", agency: "settings", platform: "settings", bulk_action: "bulk",
});
const SECRET_KEY = /(secret|password|token|key_hash|api_key|auth_token|private)/i;

export function categoryOf(action) {
  return CATEGORIES[String(action || "").split(".")[0]] || "other";
}

export function sanitizeMetadata(meta, depth = 0) {
  if (meta === null || meta === undefined) return null;
  if (typeof meta !== "object") return typeof meta === "string" ? meta.slice(0, 500) : meta;
  if (depth > 2) return null;
  if (meta instanceof Date) return meta.toISOString();
  if (Array.isArray(meta)) return meta.slice(0, 20).map((v) => sanitizeMetadata(v, depth + 1));
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(meta)) {
    if (n++ >= 30) break;
    if (SECRET_KEY.test(k) || v === undefined) continue;
    out[k] = sanitizeMetadata(v, depth + 1);
  }
  return out;
}

/** caller ({ uid, profile, token }) | an actor object | nothing -> a normalized actor (lib/audit.js resolveActor). */
export function resolveActor(actor, agencyId) {
  if (actor && typeof actor === "object" && actor.type && model.catalog.actorTypes[actor.type]) return model.normalizeActor(actor);
  if (actor && typeof actor === "object" && actor.uid) {
    return model.userActor(actor.uid, actor.profile || null, {
      tenantAgencyId: agencyId && agencyId !== "platform" ? agencyId : null,
      email: actor.email || actor.token?.email || actor.profile?.email || null,
    });
  }
  if (actor && typeof actor === "object" && (actor.email || actor.name)) {
    return model.normalizeActor({ type: "public", id: "public", name: actor.name || actor.email, email: actor.email || null, source: "public" });
  }
  return model.systemActor();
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

/** Pure: the AuditLog document of an entry (functions/src/lib/audit.js buildAuditDoc). */
export function buildAuditDoc(entry, now = Date.now(), env = process.env) {
  const { agencyId, subAccountId, actor, action, targetType, targetId, summary, metadata, module, actionLabel, documentId, documentName, changes, links, request } = entry || {};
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
    request: request && (request.ip !== undefined || request.user_agent !== undefined) ? { ip: request.ip ?? null, user_agent: request.user_agent ?? null } : null,
    metadata: sanitizeMetadata(metadata || null),
    created_at: new Date(now).toISOString(),
    expires_at: model.expiresAt(now, env).toISOString(),
  };
}

/** { ip, user_agent } of a Fastify request (the callable request info the Firebase entries keep). */
export const requestInfo = (req) => (req ? { ip: req.ip || null, user_agent: String(req.headers?.["user-agent"] || "").slice(0, 300) || null } : null);

const COLS = ["id", "agency_id", "sub_account_id", "module", "action", "action_label", "category", "document_id", "document_name", "target_type",
  "actor", "actor_key", "actor_type", "actor_uid", "actor_email", "summary", "changes", "links", "request", "metadata", "event_id", "created_at", "expires_at"];
const JSON_COLS = new Set(["actor", "changes", "links", "request", "metadata"]);

/** An AuditLog document (built or imported) -> the row values in COLS order. */
export function rowValues(id, d, eventId = null) {
  return COLS.map((c) => {
    if (c === "id") return id;
    if (c === "event_id") return eventId;
    const v = d[c] === undefined ? null : d[c];
    if (c === "changes") return JSON.stringify(Array.isArray(v) ? v : []);
    if (c === "actor") return JSON.stringify(v && typeof v === "object" ? v : {});
    if (JSON_COLS.has(c)) return v === null ? null : JSON.stringify(v);
    return v;
  });
}

const INSERT = (conflict) => `INSERT INTO audit_entries (${COLS.join(", ")}) VALUES (${COLS.map((_, i) => `$${i + 1}`).join(", ")}) ${conflict}`;
const ON_CONFLICT_NOTHING = INSERT("ON CONFLICT (id) DO NOTHING");
const ON_CONFLICT_REPLACE = INSERT(`ON CONFLICT (id) DO UPDATE SET ${COLS.filter((c) => c !== "id").map((c) => `${c} = EXCLUDED.${c}`).join(", ")}`);

export const newEntryId = () => randomBytes(15).toString("base64url");

async function agencyOfSubAccount(db, subAccountId) {
  const { rows } = await db.query("SELECT agency_id FROM sub_accounts WHERE id = $1", [subAccountId]);
  return rows[0]?.agency_id || null;
}

/**
 * Writes one entry. `id` gives it a fixed id (writing the same event twice keeps one entry; replace = the later write
 * wins, like Firestore set). Returns the id, or null when the entry has no tenant / could not be written (never throws).
 */
export async function writeAudit(db, entry, { id = null, now = Date.now(), replace = true, eventId = null, log = (m) => console.warn(m) } = {}) {
  // Inside a transaction (a pg client) the entry gets a savepoint: a failed audit write never aborts the change it
  // records (an aborted transaction would otherwise COMMIT as a silent ROLLBACK).
  const inTx = typeof db.totalCount !== "number";
  let saved = false;
  try {
    const d = buildAuditDoc(entry, now);
    if (!d.agency_id && !d.sub_account_id) return null;
    if (inTx) { await db.query("SAVEPOINT audit_entry"); saved = true; }
    if (!d.agency_id) d.agency_id = await agencyOfSubAccount(db, d.sub_account_id);
    const entryId = id ? String(id).slice(0, 300) : newEntryId();
    await db.query(id && !replace ? ON_CONFLICT_NOTHING : ON_CONFLICT_REPLACE, rowValues(entryId, d, eventId));
    if (saved) await db.query("RELEASE SAVEPOINT audit_entry");
    return entryId;
  } catch (err) {
    if (saved) await db.query("ROLLBACK TO SAVEPOINT audit_entry").catch(() => {});
    log(`writeAudit failed: ${err?.message || err}`);
    return null;
  }
}

/* ---- outbox events -> entries ------------------------------------------------------------------------------- */

const generic = (row) => {
  if (!row) return null;
  const { extra, doc, data, ...rest } = row;
  return { ...(doc && typeof doc === "object" ? doc : {}), ...(data && typeof data === "object" ? data : {}), ...(extra && typeof extra === "object" ? extra : {}), ...rest };
};

const without = (d, keys) => {
  if (!d) return null;
  for (const k of keys) delete d[k];
  return d;
};
/** Columns the engine / the dispatcher keep (counters, run bookkeeping): never "a change" of the record. */
const AUTOMATION_COLUMNS = ["enrolled_total", "enrolled_active", "run_count", "completed_count", "failed_count", "stopped_count", "goal_count",
  "last_run_at", "last_run_status", "published_at", "trigger_types", "created_by", "version"];
const CAMPAIGN_COLUMNS = ["total_recipients", "sent_count", "failed_count", "skipped_count", "delivered_count", "open_count", "click_count", "bounce_count",
  "hard_bounce_count", "spam_count", "unsubscribe_count", "sending_started_at", "audience_at", "last_dispatched_at", "last_error", "sender"];
/** custom_field_defs row -> the CustomField document (data holds it; columns name / object_type / field_type over it). */
function customFieldDoc(r) {
  if (!r) return null;
  const d = r.data && typeof r.data === "object" ? r.data : {};
  return { ...d, id: r.id, sub_account_id: r.sub_account_id, field_name: d.field_name ?? r.name ?? null, object_type: d.object_type ?? r.object_type ?? null, field_type: d.field_type ?? r.field_type ?? null };
}

/** entity_type -> [Firestore collection the records builders know, row -> document]. */
export const EVENT_SOURCES = {
  contact: ["Contact", contactDoc],
  deal: ["Deal", dealDoc],
  pipeline: ["Pipeline", pipelineDoc],
  appointment: ["Appointment", appointmentDoc],
  booking_calendar: ["BookingCalendar", calendarDoc],
  media_file: ["MediaFile", generic],
  invoice: ["PayInvoice", (r) => (r ? { ...generic(r), account_id: r.sub_account_id || r.account_id } : null)],
  // 992_audit_sources.sql
  automation: ["Automation", (r) => without(generic(r), AUTOMATION_COLUMNS)],
  campaign: ["Campaign", (r) => without(generic(r), CAMPAIGN_COLUMNS)],
  form: ["Form", (r) => without(generic(r), ["submission_count", "last_submission_at"])],
  document: ["Document", (r) => (r ? { ...r } : null)],
  custom_field: ["CustomField", customFieldDoc],
  tag: ["Tag", (r) => (r ? { id: r.tag_key, sub_account_id: r.sub_account_id, name: r.name, color: r.color } : null)],
};

const safeId = (s) => String(s).replace(/[/\s]+/g, "_").slice(0, 300);

/** The outbox actor ({ type, id, name, source }, crm_actor()) as an audit actor; `profile` = the person's Users doc. */
export function actorFromOutbox(a, profile = null, agencyId = null) {
  const x = a && typeof a === "object" ? a : {};
  if (x.type === "user" && x.id) return model.userActor(x.id, profile || { display_name: x.name || null }, { source: x.source === "mobile" ? "mobile" : x.source === "api" ? "api" : "web", tenantAgencyId: agencyId });
  if (x.type === "workflow") return model.workflowActor(x.id || null, x.name || null);
  if (x.type === "api_key") return model.normalizeActor({ type: "api_key", id: x.id || "api", name: x.name || "API key", source: "api" });
  if (x.type === "public") return model.publicActor(x.name || undefined);
  if (x.type === "bulk_action" || x.type === "job") return model.normalizeActor({ type: "bulk_action", id: x.id || "bulk", name: x.name || "Bulk action", source: "bulk_action", ref: x.id || null });
  return model.systemActor(x.name || "System");
}

/**
 * The audit entries of one outbox event (same builders as the Firestore triggers). -> [{ id, entry }]
 * `actor` is the resolved audit actor. Entry ids: "ob_<event id>_<n>", or for "edited" entries one id per record, actor
 * and 10-minute window (records.DEDUPE_WINDOW_MS), so a burst of saves is one entry, as on Firebase.
 */
export function entriesForEvent(ev, actor, now = Date.now()) {
  const src = EVENT_SOURCES[ev.entity_type];
  if (!src) return [];
  const [collection, toDoc] = src;
  const cfg = records.COLLECTIONS[collection];
  const before = ev.before ? toDoc(ev.before) : null;
  const after = ev.after ? toDoc(ev.after) : null;
  const doc = after || before;
  const subAccountId = records.tenantOf(collection, doc) || ev.sub_account_id;
  if (!subAccountId) return [];
  const built = cfg.build(ev.entity_id, before, after);
  const at = ev.created_at ? Date.parse(ev.created_at) || now : now;
  return built.map((e, i) => ({
    id: e.dedupe ? safeId(`${collection}_${ev.entity_id}_${e.action}_${model.actorKey(actor)}_${Math.floor(at / records.DEDUPE_WINDOW_MS)}`) : `ob_${ev.id}_${i}`,
    dedupe: Boolean(e.dedupe),
    entry: {
      agencyId: doc?.agency_id || null, subAccountId, actor, action: e.action, module: cfg.module, targetType: collection,
      documentId: ev.entity_id, documentName: e.documentName, summary: e.summary, changes: e.changes,
      links: { ...(ev.actor?.run_id ? { workflow_run_id: ev.actor.run_id } : {}), ...(ev.actor?.type === "workflow" && ev.actor?.id ? { workflow_id: ev.actor.id } : {}), ...(e.links || {}) },
      metadata: e.metadata || null,
    },
    at,
  }));
}

const PROFILE_SQL = "SELECT id, email::text AS email, role, display_name, full_name, first_name, last_name, agency_id FROM users WHERE id = $1";

export const auditEntriesHandler = {
  name: "audit_entries",
  topics: ["contact.*", "deal.created", "deal.updated", "deal.deleted", "pipeline.*", "appointment.*", "booking_calendar.*", "media_file.*", "invoice.*",
    "automation.*", "campaign.*", "form.*", "document.*", "custom_field.*", "tag.*"],
  async handle(ev, tx) {
    if (!EVENT_SOURCES[ev.entity_type]) return;
    const a = ev.actor || {};
    const profile = a.type === "user" && a.id ? (await tx.query(PROFILE_SQL, [a.id])).rows[0] || null : null;
    const agencyId = ev.after?.agency_id || ev.before?.agency_id || null;
    const actor = actorFromOutbox(a, profile, agencyId);
    for (const x of entriesForEvent(ev, actor)) {
      await writeAudit(tx, x.entry, { id: x.id, now: x.at, replace: x.dedupe, eventId: Number(ev.id), log: () => {} });
    }
  },
};

/* ---- reads ------------------------------------------------------------------------------------------------- */

/** A row -> the entry the screens use (audit/query.js normalizeEntry, so older imported entries look the same). */
export function entryOut(r) {
  const d = {
    ...r,
    created_at: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
    expires_at: r.expires_at instanceof Date ? r.expires_at.toISOString() : r.expires_at,
  };
  return auditQuery.normalizeEntry(r.id, d);
}

const encodeCursor = (r) => Buffer.from(JSON.stringify([r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at, r.id])).toString("base64url");
function decodeCursor(c) {
  try {
    const [at, id] = JSON.parse(Buffer.from(String(c), "base64url").toString("utf8"));
    if (typeof at === "string" && typeof id === "string" && !Number.isNaN(Date.parse(at))) return { at, id };
  } catch { /* not ours */ }
  return null;
}

/**
 * One page, newest first. scope { field: "sub_account_id" | "agency_id", value }; filters as audit/query.js
 * normalizeFilters (module, action, actors, documentId, from, to, search). -> { items, nextCursor }
 */
export async function listEntries(db, { scope, filters = {}, pageSize = 25, cursor = null }) {
  if (!scope || !["agency_id", "sub_account_id"].includes(scope.field) || !scope.value) throw new Error("Invalid audit scope.");
  const size = Math.max(1, Math.min(auditQuery.MAX_PAGE, Number(pageSize) || 25));
  const where = [`${scope.field} = $1`];
  const args = [scope.value];
  const add = (sql, v) => { args.push(v); where.push(sql.replace("?", `$${args.length}`)); };
  if (filters.module) add("module = ?", filters.module);
  if (filters.action) add("action = ?", filters.action);
  if (filters.actors?.length) add("actor_key = ANY(?::text[])", filters.actors);
  if (filters.documentId) add("document_id = ?", filters.documentId);
  if (filters.from) add("created_at >= ?::timestamptz", filters.from);
  if (filters.to) add("created_at <= ?::timestamptz", filters.to);
  if (filters.search) {
    add(`strpos(lower(concat_ws(' ', summary, action_label, document_name, document_id, actor->>'name', actor->>'email')), ?) > 0`, filters.search);
  }
  const c = cursor ? decodeCursor(cursor) : null;
  if (c) {
    args.push(c.at, c.id);
    where.push(`(created_at, id) < ($${args.length - 1}::timestamptz, $${args.length})`);
  }
  args.push(size + 1);
  const { rows } = await db.query(`SELECT * FROM audit_entries WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT $${args.length}`, args);
  const more = rows.length > size;
  const page = rows.slice(0, size);
  return { items: page.map(entryOut), nextCursor: more ? encodeCursor(page[page.length - 1]) : null };
}

/** Every matching entry in pages (CSV export). */
export async function eachEntry(db, { scope, filters = {}, maxRows = auditExports.MAX_ROWS, onPage }) {
  let cursor = null;
  let rows = 0;
  for (;;) {
    const page = await listEntries(db, { scope, filters, pageSize: auditQuery.MAX_PAGE, cursor });
    const take = page.items.slice(0, Math.max(0, maxRows - rows));
    if (take.length) await onPage(take);
    rows += take.length;
    if (!page.nextCursor || rows >= maxRows) return { rows, truncated: Boolean(page.nextCursor) && rows >= maxRows };
    cursor = page.nextCursor;
  }
}

/** Choices for "Select users" (wave/audit.js listActors). */
export async function listActors(db, { scope, agencyId, subAccountId }) {
  const people = new Map();
  const addUser = (p) => {
    if (!p?.id || people.has(p.id)) return;
    const a = model.userActor(p.id, p, {});
    people.set(p.id, { key: `user:${p.id}`, name: a.name, email: a.email, type: "user", label: a.type === "platform_admin" ? "Platform Admin" : "Team member" });
  };
  const COLS_SQL = "SELECT id, email::text AS email, role, display_name, full_name, first_name, last_name, agency_id FROM users";
  if (subAccountId) (await db.query(`${COLS_SQL} WHERE $1 = ANY(assigned_subaccounts) LIMIT 500`, [subAccountId])).rows.forEach(addUser);
  if (agencyId && agencyId !== "platform") {
    const { rows } = await db.query(`${COLS_SQL} WHERE agency_id = $1 LIMIT 500`, [agencyId]);
    rows.forEach((p) => { if (!subAccountId || ["agency_owner", "agency_admin", "admin", "owner"].includes(p.role)) addUser(p); });
  }
  const workflows = [];
  if (scope.field === "sub_account_id") {
    const { rows } = await db.query("SELECT id, name FROM automations WHERE sub_account_id = $1 AND deleted_at IS NULL LIMIT 500", [scope.value]).catch(() => ({ rows: [] }));
    rows.forEach((w) => workflows.push({ key: `workflow:${w.id}`, name: w.name || "Untitled workflow", email: null, type: "workflow", label: "Workflow" }));
  }
  const byName = (a, b) => a.name.localeCompare(b.name);
  return [
    ...[...people.values()].sort(byName),
    ...workflows.sort(byName),
    { key: "system:system", name: "System", email: null, type: "system", label: "System" },
    { key: "public:public", name: "Public visitor", email: null, type: "public", label: "Forms, booking pages, chat" },
  ];
}

/** Retention: deletes entries past expires_at, `batch` at a time (AUDIT_RETENTION_DAYS; Firestore TTL). -> count */
export async function pruneExpired(pool, { batch = 5000, maxBatches = 40, now = new Date() } = {}) {
  let total = 0;
  for (let i = 0; i < maxBatches; i++) {
    const r = await pool.query("DELETE FROM audit_entries WHERE id IN (SELECT id FROM audit_entries WHERE expires_at < $1 LIMIT $2)", [now, batch]);
    total += r.rowCount;
    if (r.rowCount < batch) break;
  }
  await pool.query("DELETE FROM audit_exports WHERE expires_at < $1 - interval '30 days'", [now]).catch(() => {});
  return total;
}
