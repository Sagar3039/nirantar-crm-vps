/**
 * Reads AuditLog pages for the Audit Logs screens and exports: newest first, filtered by module, action, actors
 * ("Select users"), document id and a date range.
 *
 * One filter goes to Firestore with the tenant and the date range - the most selective one present, in the order
 * document id > action > actors > module - and the rest are applied to the documents read, at most `maxScan` per call
 * (the page then ends early and `nextCursor` continues from the last document looked at). Composite indexes
 * (firestore.indexes.json): (sub_account_id | agency_id) x (none | module | action | actor_key | document_id) x created_at desc.
 *
 * Entries written before modules existed (no module / document_id / actor_key) are read through normalizeEntry, so
 * they show and filter in memory like new ones; a Firestore-side filter on those fields cannot see them (run
 * functions/scripts/backfillAuditLog.js once to fill them in).
 */
const model = require("./auditModel.cjs");

const DEFAULT_PAGE = 25;
const MAX_PAGE = 100;
const MAX_SCAN = 600;
const BATCH = 100;
const MAX_ACTORS = 30; // Firestore `in`

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

function toIso(v) {
  if (!v) return null;
  if (typeof v === "string") return v;
  if (v instanceof Date) return v.toISOString();
  if (typeof v.toDate === "function") return v.toDate().toISOString();
  if (typeof v._seconds === "number") return new Date(v._seconds * 1000).toISOString();
  return null;
}

/** Cleans the filters a browser sent. Throws Error("...") with a readable message for bad input. */
function normalizeFilters(raw = {}) {
  const f = raw && typeof raw === "object" ? raw : {};
  const out = {};
  if (typeof f.module === "string" && f.module && f.module !== "all") {
    if (!model.MODULE_IDS.has(f.module)) throw new Error("Unknown module.");
    out.module = f.module;
  }
  if (typeof f.action === "string" && f.action && f.action !== "all") out.action = f.action.slice(0, 80);
  if (Array.isArray(f.actors) && f.actors.length) {
    const actors = Array.from(new Set(f.actors.map((a) => String(a || "").slice(0, 160)).filter((a) => /^[a-z_]+:.+/.test(a))));
    if (actors.length > MAX_ACTORS) throw new Error(`Pick at most ${MAX_ACTORS} users.`);
    if (actors.length) out.actors = actors;
  }
  if (typeof f.documentId === "string" && f.documentId.trim()) out.documentId = f.documentId.trim().slice(0, 200);
  for (const k of ["from", "to"]) {
    if (f[k] === undefined || f[k] === null || f[k] === "") continue;
    const s = String(f[k]);
    if (!ISO_RE.test(s) || Number.isNaN(Date.parse(s))) throw new Error(`"${k}" must be an ISO date-time.`);
    out[k] = new Date(s).toISOString();
  }
  if (out.from && out.to && out.from > out.to) throw new Error("The start date is after the end date.");
  if (typeof f.search === "string" && f.search.trim()) out.search = f.search.trim().toLowerCase().slice(0, 100);
  return out;
}

/** An entry as the screens use it, whatever version wrote it (older entries lack module / actor / document_id). */
function normalizeEntry(id, d = {}) {
  const action = String(d.action || "");
  let actor = d.actor && typeof d.actor === "object" ? model.normalizeActor(d.actor) : null;
  if (!actor) {
    actor = d.actor_uid
      ? model.normalizeActor({ type: "user", id: d.actor_uid, name: d.actor_email ? String(d.actor_email).split("@")[0] : "Team member", email: d.actor_email || null, source: "web" })
      : model.systemActor();
  }
  return {
    id,
    agency_id: d.agency_id || null,
    sub_account_id: d.sub_account_id || null,
    module: d.module && model.MODULE_IDS.has(d.module) ? d.module : model.moduleForAction(action),
    action,
    action_label: d.action_label || model.actionLabel(action),
    action_kind: model.actionKind(action),
    document_id: d.document_id || d.target_id || null,
    document_name: d.document_name || null,
    target_type: d.target_type || null,
    actor,
    actor_key: d.actor_key || model.actorKey(actor),
    summary: d.summary || null,
    changes: Array.isArray(d.changes) ? d.changes : [],
    links: d.links || null,
    request: d.request || null,
    metadata: d.metadata || null,
    category: d.category || null,
    created_at: toIso(d.created_at),
    expires_at: toIso(d.expires_at),
  };
}

/** In-memory check of every filter except the one Firestore already applied. */
function matches(e, f, applied) {
  if (f.module && applied !== "module" && e.module !== f.module) return false;
  if (f.action && applied !== "action" && e.action !== f.action) return false;
  if (f.actors && applied !== "actors" && !f.actors.includes(e.actor_key)) return false;
  if (f.documentId && applied !== "documentId" && e.document_id !== f.documentId) return false;
  if (f.from && (!e.created_at || e.created_at < f.from)) return false;
  if (f.to && (!e.created_at || e.created_at > f.to)) return false;
  if (f.search) {
    const hay = [e.summary, e.action_label, e.document_name, e.document_id, e.actor?.name, e.actor?.email].filter(Boolean).join(" ").toLowerCase();
    if (!hay.includes(f.search)) return false;
  }
  return true;
}

/** Which filter Firestore applies: [name, field, op, value] or null. */
function primaryFilter(f) {
  if (f.documentId) return ["documentId", "document_id", "==", f.documentId];
  if (f.action) return ["action", "action", "==", f.action];
  if (f.actors) return ["actors", "actor_key", f.actors.length === 1 ? "==" : "in", f.actors.length === 1 ? f.actors[0] : f.actors];
  if (f.module) return ["module", "module", "==", f.module];
  return null;
}

function createAuditLogQuery({ db }) {
  /**
   * scope: { field: "sub_account_id" | "agency_id", value }
   * -> { items, nextCursor, scanned }
   */
  async function list({ scope, filters = {}, pageSize = DEFAULT_PAGE, cursor = null, maxScan = MAX_SCAN }) {
    if (!scope || !["agency_id", "sub_account_id"].includes(scope.field) || !scope.value) throw new Error("Invalid audit scope.");
    const f = filters;
    const size = Math.max(1, Math.min(MAX_PAGE, Number(pageSize) || DEFAULT_PAGE));
    const primary = primaryFilter(f);
    let startAfterSnap = null;
    if (cursor) {
      const snap = await db.collection("AuditLog").doc(String(cursor)).get();
      if (snap.exists && snap.data()[scope.field] === scope.value) startAfterSnap = snap;
    }
    const items = [];
    let scanned = 0;
    let lastScannedId = null;
    let exhausted = false;
    while (items.length < size && scanned < maxScan) {
      let q = db.collection("AuditLog").where(scope.field, "==", scope.value);
      if (primary) q = q.where(primary[1], primary[2], primary[3]);
      if (f.from) q = q.where("created_at", ">=", f.from);
      if (f.to) q = q.where("created_at", "<=", f.to);
      q = q.orderBy("created_at", "desc");
      if (startAfterSnap) q = q.startAfter(startAfterSnap);
      const lim = Math.min(BATCH, maxScan - scanned);
      const snap = await q.limit(lim).get();
      if (snap.empty) { exhausted = true; break; }
      for (const d of snap.docs) {
        scanned++;
        lastScannedId = d.id;
        startAfterSnap = d;
        const e = normalizeEntry(d.id, d.data());
        if (matches(e, f, primary?.[0])) {
          items.push(e);
          if (items.length >= size) break;
        }
      }
      if (snap.docs.length < lim && items.length < size) { exhausted = true; break; }
    }
    return { items, nextCursor: exhausted ? null : lastScannedId, scanned };
  }

  /** Every matching entry, oldest last, in pages (exports). onPage(items) is awaited; stops after maxRows. */
  async function each({ scope, filters = {}, maxRows = 50000, onPage }) {
    let cursor = null;
    let rows = 0;
    for (;;) {
      const page = await list({ scope, filters, pageSize: MAX_PAGE, cursor, maxScan: 2000 });
      const take = page.items.slice(0, Math.max(0, maxRows - rows));
      if (take.length) await onPage(take);
      rows += take.length;
      if (!page.nextCursor || rows >= maxRows) return { rows, truncated: Boolean(page.nextCursor) && rows >= maxRows };
      cursor = page.nextCursor;
    }
  }

  return { list, each };
}

module.exports = { createAuditLogQuery, normalizeFilters, normalizeEntry, matches, primaryFilter, toIso, MAX_SCAN, MAX_PAGE };
