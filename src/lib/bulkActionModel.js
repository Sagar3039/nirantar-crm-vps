/**
 * Bulk Actions: the shared record of every bulk operation, as the screens read it. No Firebase in here (unit tested).
 *
 * The record (BulkAction/{id}, schema_version 2) is described in functions/src/lib/bulkActionRecord.js:
 *   type, module, title, runner (server | messaging | browser), status, total,
 *   stats { processed, succeeded, failed, skipped, ...type counters }, errors [{ row?, contact_id?, label?, reason,
 *   outcome }], error_count, created_by { uid, name, email }, created_by_uid, created_at / started_at / updated_at /
 *   completed_at, duration_ms, cancellable, cancel_requested_at, params, audit_ids.
 * normalizeAction() turns that - or a record written before it existed (imports, tags, opportunity edits, old bulk
 * messages) - into one shape the tab, the drawer and the floating tray use.
 */
import { lt } from "./libText.js";

export const RUNNING_STATUSES = ["queued", "preparing", "scheduled", "in_progress", "paused"];
export const FINAL_STATUSES = ["completed", "completed_with_errors", "failed", "cancelled"];
export const isRunningStatus = (s) => RUNNING_STATUSES.includes(s);
export const isFinalStatus = (s) => FINAL_STATUSES.includes(s);

/** Browser-run records write progress at most this often (and on every 10% step). */
export const PROGRESS_WRITE_MS = 1500;
/** The tray keeps finished items of the current user this long. */
export const TRAY_RECENT_MS = 30 * 60 * 1000;
/** A browser-run job silent for this long can be closed from another tab (functions/src/bulkJobs.js). */
export const BROWSER_STALE_MS = 2 * 60 * 1000;
export const ERROR_SAMPLE_MAX = 100;

export const TYPES = {
  contacts_import: { en: "Import contacts", module: "contacts", category: "import", noun: "rows" },
  hubspot_import: { en: "Import from HubSpot", module: "contacts", category: "import", noun: "rows" },
  contacts_delete: { en: "Delete contacts", module: "contacts", category: "delete", noun: "contacts" },
  contacts_add_tags: { en: "Add tags", module: "contacts", category: "tags", noun: "contacts" },
  contacts_remove_tags: { en: "Remove tags", module: "contacts", category: "tags", noun: "contacts" },
  contacts_update_field: { en: "Update contacts", module: "contacts", category: "update", noun: "contacts" },
  contacts_add_to_workflow: { en: "Add to workflow", module: "contacts", category: "workflow", noun: "contacts" },
  contacts_remove_from_workflow: { en: "Remove from workflow", module: "contacts", category: "workflow", noun: "contacts" },
  contacts_export: { en: "Export contacts", module: "contacts", category: "export", noun: "contacts" },
  contacts_verify_email: { en: "Verify email addresses", module: "contacts", category: "update", noun: "contacts" },
  contacts_restore: { en: "Restore contacts", module: "contacts", category: "recycle_bin", noun: "contacts" },
  contacts_purge: { en: "Delete contacts forever", module: "contacts", category: "recycle_bin", noun: "contacts" },
  contacts_bin_empty: { en: "Empty Recycle Bin", module: "contacts", category: "recycle_bin", noun: "contacts" },
  tags_rename: { en: "Rename tag", module: "contacts", category: "tags", noun: "contacts" },
  tags_delete: { en: "Remove tags", module: "contacts", category: "tags", noun: "contacts" },
  companies_import: { en: "Import companies", module: "contacts", category: "import", noun: "rows" },
  opportunities_create: { en: "Create opportunities", module: "contacts", category: "opportunities", noun: "contacts" },
  opportunities_import: { en: "Import opportunities", module: "opportunities", category: "import", noun: "rows" },
  opportunities_update: { en: "Update opportunities", module: "opportunities", category: "update", noun: "opportunities" },
  opportunities_delete: { en: "Delete opportunities", module: "opportunities", category: "delete", noun: "opportunities" },
  opportunities_stage_move: { en: "Move opportunities", module: "opportunities", category: "update", noun: "opportunities" },
  conversations_delete: { en: "Delete conversations", module: "contacts", category: "delete", noun: "messages" },
  members_import: { en: "Import members", module: "contacts", category: "import", noun: "rows" },
  send_sms: { en: "Send SMS", module: "contacts", category: "messages", noun: "contacts" },
  send_email: { en: "Send email", module: "contacts", category: "messages", noun: "contacts" },
  send_whatsapp: { en: "Send WhatsApp", module: "contacts", category: "messages", noun: "contacts" },
};
// `en` is the English name the records save as their title (src/lib/bulkActions.js, the server's bulkActionRecord.js);
// `label` is that name in the person's language, for the screens.
for (const [id, def] of Object.entries(TYPES)) {
  Object.defineProperty(def, "label", { enumerable: true, get: () => lt(`bulkAction.types.${id}`, {}, def.en) });
}

export const CATEGORY_FILTERS = [
  { value: "all", get label() { return lt("bulkAction.categories.all", {}, "Any type"); } },
  { value: "import", get label() { return lt("bulkAction.categories.import", {}, "Imports"); } },
  { value: "messages", get label() { return lt("bulkAction.categories.messages", {}, "Messages (SMS, email, WhatsApp)"); } },
  { value: "delete", get label() { return lt("bulkAction.categories.delete", {}, "Deletes"); } },
  { value: "tags", get label() { return lt("bulkAction.categories.tags", {}, "Tags"); } },
  { value: "update", get label() { return lt("bulkAction.categories.update", {}, "Field updates"); } },
  { value: "workflow", get label() { return lt("bulkAction.categories.workflow", {}, "Add to workflow"); } },
  { value: "export", get label() { return lt("bulkAction.categories.export", {}, "Exports"); } },
  { value: "recycle_bin", get label() { return lt("bulkAction.categories.recycle_bin", {}, "Recycle Bin"); } },
  { value: "opportunities", get label() { return lt("bulkAction.categories.opportunities", {}, "Create opportunities"); } },
];

export const STATUS_FILTERS = [
  { value: "all", get label() { return lt("bulkAction.status_filters.all", {}, "Any status"); } },
  { value: "running", get label() { return lt("bulkAction.status_filters.running", {}, "Running"); } },
  ...["queued", "scheduled", "paused"].map((value) => ({ value, get label() { return STATUS_META[value].label; } })),
  { value: "completed", get label() { return lt("bulkAction.status_filters.completed", {}, "Completed"); } },
  { value: "completed_with_errors", get label() { return lt("bulkAction.status_filters.completed_with_errors", {}, "Completed with errors"); } },
  { value: "failed", get label() { return lt("bulkAction.status_filters.failed", {}, "Failed"); } },
  { value: "cancelled", get label() { return lt("bulkAction.status_filters.cancelled", {}, "Cancelled"); } },
];

const STATUS_META = {
  queued: { get label() { return lt("bulkAction.statuses.queued", {}, "Queued"); }, tone: "neutral" },
  preparing: { get label() { return lt("bulkAction.statuses.preparing", {}, "Preparing"); }, tone: "neutral" },
  scheduled: { get label() { return lt("bulkAction.statuses.scheduled", {}, "Scheduled"); }, tone: "neutral" },
  in_progress: { get label() { return lt("bulkAction.statuses.in_progress", {}, "In progress"); }, tone: "blue" },
  paused: { get label() { return lt("bulkAction.statuses.paused", {}, "Paused"); }, tone: "amber" },
  completed: { get label() { return lt("bulkAction.statuses.completed", {}, "Completed"); }, tone: "green" },
  completed_with_errors: { get label() { return lt("bulkAction.statuses.completed_with_errors", {}, "Completed with errors"); }, tone: "amber" },
  failed: { get label() { return lt("bulkAction.statuses.failed", {}, "Failed"); }, tone: "red" },
  cancelled: { get label() { return lt("bulkAction.statuses.cancelled", {}, "Cancelled"); }, tone: "neutral" },
};

export function statusMeta(status, { cancelRequested = false } = {}) {
  if (cancelRequested && isRunningStatus(status)) return { label: lt("bulkAction.statuses.cancelling", {}, "Cancelling…"), tone: "amber" };
  return STATUS_META[status] || { label: String(status || "Unknown").replace(/_/g, " "), tone: "neutral" };
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const MESSAGE_CHANNEL_TYPE = { sms: "send_sms", email: "send_email", whatsapp: "send_whatsapp" };

/** Type of a record written before the shared schema. */
function legacyType(a) {
  const ch = String(a.channel || "").toLowerCase();
  const t = String(a.type || "").toLowerCase();
  if (MESSAGE_CHANNEL_TYPE[ch]) return MESSAGE_CHANNEL_TYPE[ch];
  if (TYPES[t]) return t;
  if (Array.isArray(a.target_contacts)) return "send_sms";
  if (ch === "opportunity_import" || t === "opportunity_import") return "opportunities_import";
  if (ch === "opportunity_bulk_edit" || t === "opportunity_bulk_edit") return a.operation === "delete" ? "opportunities_delete" : "opportunities_update";
  if (ch === "import" || t === "import" || a.operation === "Import") return "contacts_import";
  if (ch === "tag" || t.includes("tag")) return "contacts_add_tags";
  if (t.includes("delete")) return "contacts_delete";
  return null;
}

function legacyStats(a, type) {
  const s = a.stats || {};
  if (type === "opportunities_import") {
    const created = num(a.created_count); const updated = num(a.updated_count);
    const skipped = num(a.skipped_count); const failed = num(a.failed_count);
    return { total: created + updated + skipped + failed, stats: { processed: created + updated + skipped + failed, succeeded: created + updated, failed, skipped, created, updated } };
  }
  if (type === "opportunities_update" || type === "opportunities_delete") {
    const done = num(a.count); const failed = num(a.failed_count);
    return { total: done + failed, stats: { processed: done + failed, succeeded: done, failed, skipped: 0 } };
  }
  if (/^send_/.test(type)) {
    const sent = num(s.sent); const failed = num(s.failed); const skipped = num(s.skipped);
    return {
      total: num(s.total ?? s.eligible),
      stats: { ...s, processed: num(s.processed) || sent + failed + skipped, succeeded: num(s.succeeded) || sent, sent, failed, skipped },
    };
  }
  // contact import / tags written by the browser after the fact: "sent" was the number that worked
  const ok = num(s.sent ?? s.delivered); const failed = num(s.failed); const skipped = num(s.skipped);
  return { total: num(s.total) || ok + failed + skipped, stats: { processed: ok + failed + skipped, succeeded: ok, failed, skipped } };
}

function personOf(a) {
  const c = a.created_by;
  if (c && typeof c === "object") return { uid: c.uid || a.created_by_uid || null, name: c.name || c.email || "Team member", email: c.email || "" };
  const text = typeof c === "string" ? c : a.created_by_name || a.userName || a.user_email || "";
  const email = /@/.test(text) ? text : a.user_email || "";
  return { uid: a.created_by_uid || a.user_uid || null, name: text || email || "Team member", email };
}

/** Who ran it, with the team member's name when the record only kept an email. */
export function runBy(person, members = []) {
  if (!/@/.test(person?.name || "")) return person;
  const mail = String(person.email || person.name).trim().toLowerCase();
  const m = members.find((x) => (person.uid && (x.id === person.uid || x.uid === person.uid)) || String(x.email || "").trim().toLowerCase() === mail);
  const name = String(m?.name || m?.full_name || "").trim();
  return name ? { ...person, name } : person;
}

function timeOf(v) {
  if (!v) return null;
  if (typeof v?.toMillis === "function") return v.toMillis();
  if (typeof v?.seconds === "number") return v.seconds * 1000;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

/** One shape for every record, old or new. */
export function normalizeAction(raw) {
  const a = raw || {};
  const legacy = !a.schema_version;
  const type = legacy ? legacyType(a) : a.type;
  const def = TYPES[type] || { label: a.operation || lt("bulkAction.types.unknown", {}, "Bulk action"), module: "contacts", category: "other", noun: "items" };
  const status = String(a.status || "completed").toLowerCase() === "complete" ? "completed" : String(a.status || "completed").toLowerCase();
  let total = num(a.total);
  let stats = { processed: 0, succeeded: 0, failed: 0, skipped: 0, ...(a.stats || {}) };
  if (legacy && type) ({ total, stats } = legacyStats(a, type));
  if (!total && a.stats?.total) total = num(a.stats.total);
  const createdAt = timeOf(a.created_at || a.executed_at);
  const startedAt = timeOf(a.started_at) ?? createdAt;
  const completedAt = timeOf(a.completed_at);
  const durationMs = Number.isFinite(a.duration_ms) ? a.duration_ms : completedAt && startedAt ? Math.max(0, completedAt - startedAt) : null;
  const runner = a.runner || (MESSAGE_CHANNEL_TYPE[String(a.channel || "")] || Array.isArray(a.target_contacts) ? "messaging" : legacy ? "browser" : null);
  return {
    id: a.id,
    raw: a,
    legacy,
    type: type || "unknown",
    typeLabel: def.label,
    module: a.module || (String(a.channel || a.type || "").startsWith("opportunit") ? "opportunities" : def.module),
    category: def.category,
    noun: def.noun,
    title: a.title || a.action_name || a.name || def.label,
    status,
    running: isRunningStatus(status),
    final: isFinalStatus(status),
    runner,
    channel: a.channel || null,
    total,
    stats,
    errors: Array.isArray(a.errors) ? a.errors : [],
    errorCount: num(a.error_count) || (Array.isArray(a.errors) ? a.errors.length : 0),
    createdBy: personOf(a),
    createdAt,
    startedAt,
    updatedAt: timeOf(a.updated_at) ?? createdAt,
    heartbeatAt: timeOf(a.heartbeat_at) ?? timeOf(a.updated_at) ?? createdAt,
    completedAt,
    durationMs,
    cancellable: legacy ? runner === "messaging" : a.cancellable !== false,
    cancelRequested: Boolean(a.cancel_requested_at) && isRunningStatus(status),
    params: a.params || null,
    fileName: a.file_name || a.params?.file_name || null,
    details: a.details || null,
    auditIds: Array.isArray(a.audit_ids) ? a.audit_ids : [],
    lastError: a.last_error || null,
    interrupted: Boolean(a.interrupted),
    mode: a.schedule?.mode || a.mode || null,
    schedule: a.schedule && typeof a.schedule === "object" ? a.schedule : null,
    nextRunAt: timeOf(a.next_run_at),
    batch: a.batch_progress && typeof a.batch_progress === "object"
      ? { current: num(a.batch_progress.current), total: num(a.batch_progress.total), open: Boolean(a.batch_progress.open) }
      : null,
    pausedReason: status === "paused" ? a.paused_reason || null : null,
    consent: a.consent?.confirmed ? { by: a.consent.by?.name || a.consent.by?.email || "", email: a.consent.by?.email || "", at: timeOf(a.consent.at) } : null,
  };
}

/** "IST" for India, else the short zone name. */
function zoneShort(tz) {
  if (tz === "Asia/Kolkata" || tz === "Asia/Calcutta") return "IST";
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value || tz;
  } catch {
    return "";
  }
}

/** "Nov 25, 10:00 AM IST" in the action's own (sub-account) time zone. */
export function formatInZone(ms, tz) {
  if (!Number.isFinite(ms)) return "";
  const opts = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
  try {
    return `${new Date(ms).toLocaleString("en-US", tz ? { ...opts, timeZone: tz } : opts)}${tz ? ` ${zoneShort(tz)}` : ""}`;
  } catch {
    return new Date(ms).toLocaleString("en-US", opts);
  }
}

/**
 * Where a scheduled / drip action stands, in one line (Bulk Actions and the tray), or "" when there is nothing to say:
 *   "Starts Nov 25, 10:00 AM IST" · "Batch 3 of 10 · next batch Nov 25, 2:00 PM IST" · "Batch 3 of 10 sending…"
 *   "Waiting until Nov 25, 10:00 AM IST" (DLT hours / rate limit) · "Paused: wallet balance too low"
 */
export function scheduleLine(view, { now = Date.now() } = {}) {
  if (!view) return "";
  const tz = view.schedule?.tz || null;
  const next = view.nextRunAt;
  const drip = view.mode === "drip";
  const n = (x) => x.toLocaleString("en-US");
  const batch = view.batch && view.batch.total > 0 ? lt("bulkAction.schedule.batch", { current: n(Math.max(view.batch.current, 1)), total: n(view.batch.total) }, "Batch {{current}} of {{total}}") : "";
  if (view.status === "paused") {
    if (view.pausedReason === "wallet") return lt("bulkAction.schedule.paused_wallet", {}, "Paused: wallet balance too low. Add funds, then resume.");
    if (["account", "deliverability", "attachment"].includes(view.pausedReason) && view.lastError) return lt("bulkAction.schedule.paused_error", { error: view.lastError }, "Paused: {{error}}");
    return drip && view.batch?.current
      ? lt("bulkAction.schedule.paused_after", { current: view.batch.current, total: view.batch.total }, "Paused after batch {{current}} of {{total}}")
      : lt("bulkAction.statuses.paused", {}, "Paused");
  }
  if (!view.running) return drip && view.batch?.total ? lt("bulkAction.schedule.batches", { count: view.batch.total, n: n(view.batch.total) }, { one: "{{n}} batch", other: "{{n}} batches" }) : "";
  if (view.status === "scheduled") return next ? lt("bulkAction.schedule.starts", { when: formatInZone(next, tz) }, "Starts {{when}}") : lt("bulkAction.statuses.scheduled", {}, "Scheduled");
  if (drip && view.batch) {
    if (view.batch.open || !view.batch.current) return lt("bulkAction.schedule.sending", { batch: batch || lt("bulkAction.schedule.batch_first", {}, "Batch 1") }, "{{batch}} sending…");
    if (next && next > now + 30000) return lt("bulkAction.schedule.next_batch", { batch, when: formatInZone(next, tz) }, "{{batch}} done · next batch {{when}}");
    return lt("bulkAction.schedule.next_batch_starting", { batch }, "{{batch}} done · next batch starting");
  }
  if (next && next > now + 90000) return lt("bulkAction.schedule.waiting", { when: formatInZone(next, tz) }, "Waiting until {{when}}");
  return "";
}

/** { done, total, percent } for a progress bar. Final records are 100%; nothing known yet is 0. */
export function progressOf(view) {
  if (!view) return { done: 0, total: 0, percent: 0 };
  const total = Math.max(0, num(view.total));
  const done = Math.min(total || Infinity, Math.max(0, num(view.stats?.processed)));
  if (view.status === "completed" || view.status === "completed_with_errors") return { done: total || done, total, percent: 100 };
  const percent = total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : 0;
  return { done: Number.isFinite(done) ? done : 0, total, percent };
}


/**
 * The numbers worth showing for this type, in order: [{ key, label, value, tone }].
 * tone: neutral | green | red | amber | blue.
 */
/**
 * The base of each messaging tile's percentage: Sent, Failed, Skipped of Total; Delivered, Undelivered of Sent;
 * Replied (and e-mail Opened, Clicked, Unsubscribed) of Delivered.
 */
export const TILE_BASES = Object.freeze({ sent: "total", failed: "total", skipped: "total", delivered: "sent", undelivered: "sent", replied: "delivered", opened: "delivered", clicked: "delivered", unsubscribed: "delivered" });
/** n of base in % with one decimal; null when the base is 0 (nothing to compare with yet). */
export const percentOf = (n, base) => (num(base) > 0 ? Math.round((num(n) / num(base)) * 1000) / 10 : null);
function withPercentages(tiles) {
  const value = Object.fromEntries(tiles.map((x) => [x.key, x.value]));
  const baseLabel = { total: () => lt("bulkAction.tiles.pct_of.total", {}, "of total"), sent: () => lt("bulkAction.tiles.pct_of.sent", {}, "of sent"), delivered: () => lt("bulkAction.tiles.pct_of.delivered", {}, "of delivered") };
  return tiles.map((x) => {
    const base = TILE_BASES[x.key];
    if (!base) return x;
    return { ...x, base, pct: percentOf(x.value, value[base]), baseLabel: baseLabel[base]() };
  });
}

export function statTiles(view) {
  const s = view?.stats || {};
  const t = view?.type || "";
  const tiles = [{ key: "total", label: lt(`bulkAction.tiles.total.${view?.noun || "items"}`, {}, `Total ${view?.noun || "items"}`), value: num(view?.total), tone: "neutral" }];
  if (t === "contacts_import" || t === "opportunities_import" || t === "companies_import" || t === "hubspot_import") {
    tiles.push(
      { key: "created", label: lt("bulkAction.tiles.created", {}, "Created"), value: num(s.created ?? (view?.legacy ? s.succeeded : 0)), tone: "green" },
      { key: "updated", label: lt("bulkAction.tiles.updated", {}, "Updated"), value: num(s.updated), tone: "blue" },
      { key: "duplicates", label: lt("bulkAction.tiles.duplicates", {}, "Duplicates skipped"), value: num(s.duplicates ?? (t === "opportunities_import" || t === "hubspot_import" ? 0 : s.skipped)), tone: "amber" },
    );
    if (num(s.no_match)) tiles.push({ key: "no_match", label: lt("bulkAction.tiles.no_match", {}, "No matching contact"), value: num(s.no_match), tone: "amber" });
    // The duplicate rule (server/src/lib/contactMatch.js): updated by email / left unchanged by a phone match.
    if (t === "contacts_import" && num(s.updated_by_email)) tiles.push({ key: "updated_by_email", label: lt("bulkAction.tiles.updated_by_email", {}, "Updated by email"), value: num(s.updated_by_email), tone: "blue" });
    if (t === "contacts_import" && num(s.unchanged_by_phone)) tiles.push({ key: "unchanged_by_phone", label: lt("bulkAction.tiles.unchanged_by_phone", {}, "Left unchanged (phone match)"), value: num(s.unchanged_by_phone), tone: "neutral" });
    if ((t === "opportunities_import" || t === "hubspot_import") && num(s.skipped)) tiles.push({ key: "skipped", label: lt("bulkAction.tiles.skipped", {}, "Skipped"), value: num(s.skipped), tone: "amber" });
    // Imported rows where a value didn't fit its field (not a date, not an option, ...): that value was left out.
    if (num(s.warnings)) tiles.push({ key: "warnings", label: lt("bulkAction.tiles.warnings", {}, "Values left out"), value: num(s.warnings), tone: "amber" });
    tiles.push({ key: "failed", label: lt("bulkAction.tiles.failed", {}, "Failed"), value: num(s.failed), tone: "red" });
    return tiles;
  }
  if (/^send_/.test(t)) {
    tiles.push(
      { key: "sent", label: lt("bulkAction.tiles.sent", {}, "Sent"), value: num(s.sent), tone: "green" },
      { key: "delivered", label: lt("bulkAction.tiles.delivered", {}, "Delivered"), value: num(s.delivered), tone: "green" },
    );
    // Texts always show Undelivered (the owner reads it next to Delivered); e-mail only when there is any.
    if (num(s.undelivered) || t !== "send_email") tiles.push({ key: "undelivered", label: lt("bulkAction.tiles.undelivered", {}, "Undelivered"), value: num(s.undelivered), tone: "red" });
    if (t === "send_email") {
      tiles.push(
        { key: "opened", label: lt("bulkAction.tiles.opened", {}, "Opened"), value: num(s.opened), tone: "blue" },
        { key: "clicked", label: lt("bulkAction.tiles.clicked", {}, "Clicked"), value: num(s.clicked), tone: "blue" },
        { key: "unsubscribed", label: lt("bulkAction.tiles.unsubscribed", {}, "Unsubscribed"), value: num(s.unsubscribed), tone: "amber" },
      );
    } else {
      tiles.push({ key: "replied", label: lt("bulkAction.tiles.replied", {}, "Replied"), value: num(s.replied), tone: "blue" });
    }
    tiles.push(
      { key: "failed", label: lt("bulkAction.tiles.failed", {}, "Failed"), value: num(s.failed), tone: "red" },
      { key: "skipped", label: lt("bulkAction.tiles.skipped_messages", {}, "Skipped (DND, no address, duplicates)"), value: num(s.skipped), tone: "amber" },
    );
    return withPercentages(tiles);
  }
  const doneLabel = {
    contacts_delete: "Deleted", opportunities_delete: "Deleted", contacts_add_to_workflow: "Added to workflow", opportunities_create: "Created",
    contacts_remove_from_workflow: "Removed from workflow", contacts_export: "Exported", contacts_verify_email: "Checked",
    contacts_restore: "Restored", contacts_purge: "Deleted forever", contacts_bin_empty: "Deleted forever", tags_rename: "Renamed", tags_delete: "Removed",
    conversations_delete: "Messages deleted", opportunities_stage_move: "Changed", members_import: "Got access",
  }[t] || "Done";
  tiles.push({ key: "succeeded", label: lt(`bulkAction.tiles.done.${doneLabel === "Done" ? "other" : t}`, {}, doneLabel), value: num(s.succeeded), tone: "green" });
  if (s.changed !== undefined) tiles.push({ key: "changed", label: lt("bulkAction.tiles.changed", {}, "Actually changed"), value: num(s.changed), tone: "blue" });
  tiles.push(
    { key: "failed", label: lt("bulkAction.tiles.failed", {}, "Failed"), value: num(s.failed), tone: "red" },
    { key: "skipped", label: SKIPPED_LABEL[t] ? lt(`bulkAction.tiles.skipped_by_type.${t}`, {}, SKIPPED_LABEL[t]) : lt("bulkAction.tiles.skipped_not_found", {}, "Skipped (not found)"), value: num(s.skipped), tone: "amber" },
  );
  return tiles;
}

const SKIPPED_LABEL = {
  contacts_add_to_workflow: "Skipped (already in it / not found)",
  contacts_remove_from_workflow: "Skipped (not in it / not found)",
  contacts_verify_email: "Skipped (no email, excluded, not found)",
  contacts_restore: "Skipped (already back / no longer in the bin)",
  contacts_purge: "Skipped (no longer in the bin)",
  members_import: "Skipped (already members, invalid emails)",
};

/** One line of results for lists and the tray ("7 created · 2 duplicates · 1 failed"). */
export function summaryLine(view) {
  if (!view) return "";
  const s = view.stats || {};
  const parts = [];
  const t = view.type;
  // "7 created": a count and its word, in the person's language (the number as the English screens show it)
  const part = (key, count, english) => lt(`bulkAction.summary.${key}`, { count: num(count), n: num(count).toLocaleString("en-US") }, english);
  if (t === "contacts_import" || t === "opportunities_import" || t === "companies_import" || t === "hubspot_import") {
    if (num(s.created) || !view.legacy) parts.push(part("created", s.created, "{{n}} created"));
    else parts.push(part("imported", s.succeeded, "{{n}} imported"));
    if (num(s.updated)) parts.push(part("updated", s.updated, "{{n}} updated"));
    if (num(s.duplicates)) parts.push(part("duplicates", s.duplicates, { one: "{{n}} duplicate", other: "{{n}} duplicates" }));
    else if (num(s.skipped)) parts.push(part("skipped", s.skipped, "{{n}} skipped"));
    if (num(s.warnings)) parts.push(part("warnings", s.warnings, { one: "{{n}} row with values left out", other: "{{n}} rows with values left out" }));
  } else if (/^send_/.test(t)) {
    parts.push(part("sent", s.sent, "{{n}} sent"));
    if (num(s.delivered)) parts.push(part("delivered", s.delivered, "{{n}} delivered"));
    if (num(s.skipped)) parts.push(part("skipped", s.skipped, "{{n}} skipped"));
  } else {
    const verb = {
      contacts_delete: "deleted", opportunities_delete: "deleted", contacts_add_to_workflow: "added", opportunities_create: "created",
      contacts_remove_from_workflow: "removed", contacts_export: "exported", contacts_verify_email: "checked",
      contacts_restore: "restored", contacts_purge: "deleted forever", contacts_bin_empty: "deleted forever", tags_rename: "renamed", tags_delete: "removed",
      conversations_delete: "messages deleted", opportunities_stage_move: "changed", members_import: "got access",
    }[t];
    parts.push(part(`done.${verb ? t : "other"}`, s.succeeded, `{{n}} ${verb || "done"}`));
    if (num(s.skipped)) parts.push(part("skipped", s.skipped, "{{n}} skipped"));
  }
  if (num(s.failed)) parts.push(part("failed", s.failed, "{{n}} failed"));
  return parts.join(" · ");
}

export function formatDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return "under 1s";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/**
 * Filters for the tab. f: { category, status, user (uid or name), from / to ("YYYY-MM-DD", local days), search }.
 */
export function filterActions(views, f = {}) {
  const from = f.from ? new Date(`${f.from}T00:00:00`).getTime() : null;
  const to = f.to ? new Date(`${f.to}T23:59:59.999`).getTime() : null;
  const q = String(f.search || "").trim().toLowerCase();
  return (views || []).filter((v) => {
    if (f.category && f.category !== "all" && (f.category.startsWith("type:") ? v.type !== f.category.slice(5) : v.category !== f.category)) return false;
    if (f.status && f.status !== "all") {
      if (f.status === "running" ? !v.running : v.status !== f.status) return false;
    }
    if (f.user && f.user !== "all" && userKey(v.createdBy) !== f.user) return false;
    if (from && (v.createdAt ?? 0) < from) return false;
    if (to && (v.createdAt ?? 0) > to) return false;
    if (q && !`${v.title} ${v.typeLabel} ${v.createdBy.name} ${v.createdBy.email} ${v.fileName || ""}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

/** The "one action" filters of a Bulk Actions tab: every type of the module, by name ([{ value: "type:<type>", label }]). */
export const typeFilters = (module) => Object.entries(TYPES).filter(([, d]) => d.module === module)
  .map(([id, d]) => ({ value: `type:${id}`, label: d.label })).sort((a, b) => a.label.localeCompare(b.label));

export const userKey = (p) => p?.uid || p?.email || p?.name || "unknown";

/** People who ran something in this list, for the "Run by" filter: [{ value, label }]. */
export function usersOf(views) {
  const seen = new Map();
  for (const v of views || []) {
    const k = userKey(v.createdBy);
    if (!seen.has(k)) seen.set(k, v.createdBy.name || v.createdBy.email || "Team member");
  }
  return [...seen.entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * What the floating tray shows: running actions started by `uid` (every running one when showAll), then the user's
 * own actions that finished in the last TRAY_RECENT_MS and were not dismissed. Newest first.
 */
export function trayItems(views, { uid, showAll = false, now = Date.now(), dismissed = [], recentMs = TRAY_RECENT_MS } = {}) {
  const hidden = new Set(dismissed);
  const mine = (v) => Boolean(uid) && v.createdBy?.uid === uid;
  const seen = new Set();
  const running = [];
  const recent = [];
  for (const v of views || []) {
    if (!v?.id || seen.has(v.id) || hidden.has(v.id)) continue;
    seen.add(v.id);
    if (v.running && v.status !== "scheduled" && (showAll || mine(v))) running.push(v);
    else if (v.final && mine(v) && v.completedAt && now - v.completedAt <= recentMs) recent.push(v);
  }
  const newest = (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0);
  return [...running.sort(newest), ...recent.sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))];
}

/** How long the tray stays open after a bulk action starts before it shrinks to its chip. */
export const TRAY_PEEK_MS = 5000;
/** A running action first seen this long after it was created is not "just started" (it was already running). */
export const TRAY_FRESH_MS = 2 * 60 * 1000;

/**
 * The tray's "a bulk action just started" check: ids of running items in `shown` (trayItems()) that are not in
 * `known` (ids this page has already seen) and were created in the last TRAY_FRESH_MS. `known` null = the first load:
 * nothing counts as new (what was already running when the page opened does not pop the tray open).
 */
export function freshTrayIds(shown, known, { now = Date.now(), freshMs = TRAY_FRESH_MS } = {}) {
  if (!known) return [];
  return (shown || [])
    .filter((v) => v?.id && v.running && !known.has(v.id) && (v.createdAt == null || now - v.createdAt <= freshMs))
    .map((v) => v.id);
}

/**
 * Can Cancel be offered? Server jobs and messages while they run; a browser-run job only from the tab running it
 * (`local`), or once it has gone quiet (its tab is gone).
 */
export function canCancel(view, { local = false, now = Date.now() } = {}) {
  if (!view?.running || view.cancelRequested) return false;
  if (view.runner === "browser") return local || (view.heartbeatAt != null && now - view.heartbeatAt >= BROWSER_STALE_MS);
  if (view.runner === "server" || view.runner === "messaging") return view.cancellable !== false;
  return false;
}

export const isMessaging = (view) => /^send_/.test(view?.type || "");

export const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * Problem outcomes, listed in this order: "failed" (not saved), "warning" (saved, but a value was left out - an
 * import value that didn't fit its field), "skipped".
 */
export const PROBLEM_OUTCOMES = ["failed", "warning", "skipped"];
export const problemRank = (e) => {
  const i = PROBLEM_OUTCOMES.indexOf(e?.outcome);
  return i < 0 ? 0 : i;
};
export const PROBLEM_LABELS = { failed: "Failed", warning: "Imported, value left out", skipped: "Skipped" };

/** The recorded problems (failures first) as CSV text. */
export function failuresCsv(view) {
  const rows = [["Row", "Contact / item", "Contact ID", "Outcome", "Reason"]];
  const errors = [...(view?.errors || [])].sort((a, b) => problemRank(a) - problemRank(b));
  for (const e of errors) rows.push([e.row ?? "", e.label ?? "", e.contact_id ?? "", PROBLEM_LABELS[PROBLEM_OUTCOMES[problemRank(e)]], e.reason ?? ""]);
  return rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

export function csvFileName(view, what = "problems") {
  const base = String(view?.title || "bulk-action").replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "bulk-action";
  return `${base}_${what}.csv`;
}

/** Settings > Audit Logs filtered to this action's entries (the audit search matches the target id). */
export const auditLogUrl = (accountId, actionId) =>
  `/account/${encodeURIComponent(accountId)}/settings-account?tab=audit-logs&audit_search=${encodeURIComponent(actionId)}`;

/** The Bulk Actions tab where this action is listed, with its details open. */
export function bulkActionUrl(accountId, view) {
  const id = encodeURIComponent(view?.id || "");
  return view?.module === "opportunities"
    ? `/account/${encodeURIComponent(accountId)}/opportunities?tab=bulk-actions&bulkAction=${id}`
    : `/account/${encodeURIComponent(accountId)}/contacts?tab=bulk-actions&bulkAction=${id}`;
}

// ---- contact CSV imports ---------------------------------------------------------------------------------------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const blank = (v) => v === null || v === undefined || String(v).trim() === "";

/** Why an import row cannot be imported, in plain words, or null when it can. */
export function importRowProblem(row) {
  const r = row || {};
  const hasName = (!blank(r.first_name) && r.first_name !== "Unknown") || !blank(r.last_name) || !blank(r.full_name);
  if (!hasName && blank(r.email) && blank(r.phone) && blank(r.company)) return "Empty row: no name, email, phone or company";
  if (!blank(r.email) && !EMAIL_RE.test(String(r.email).trim())) return `Invalid email address "${String(r.email).trim().slice(0, 80)}"`;
  if (!blank(r.phone) && String(r.phone).replace(/\D/g, "").length < 7) return `Invalid phone number "${String(r.phone).trim().slice(0, 40)}"`;
  return null;
}

/** Who a row is, for error lists ("Jane Doe", "jane@x.com"). */
export function rowLabel(row) {
  const r = row || {};
  const name = `${r.first_name && r.first_name !== "Unknown" ? r.first_name : ""} ${r.last_name || ""}`.trim();
  return name || String(r.email || r.phone || r.company || "").trim();
}

/**
 * Splits rows into the ones to import and the invalid ones. Rows may carry `_row` (their line in the file) and
 * `_warnings` (values the import left out, see contactImportModel); both are removed from what is imported.
 * Returns { valid: [{ line, row, warnings }], invalid: [{ row: line, label, reason, outcome }] }.
 */
export function splitImportRows(rows = []) {
  const valid = [];
  const invalid = [];
  rows.forEach((raw, i) => {
    const { _row, _warnings, ...row } = raw || {};
    const line = Number.isFinite(_row) ? _row : i + 2; // line 1 is the header
    const problem = importRowProblem(row);
    if (problem) invalid.push({ row: line, label: rowLabel(row), reason: problem, outcome: "failed" });
    else valid.push({ line, row, warnings: Array.isArray(_warnings) ? _warnings : [] });
  });
  return { valid, invalid };
}

/**
 * Counters of a contact import: total = every row of the file (invalid ones too), created / updated / duplicates,
 * failed = invalid rows + rows that could not be saved, processed = everything decided so far; warnings (only when
 * there are some) = rows saved with a value left out.
 */
export function importStats({ invalid = 0, imported = 0, updated = 0, errors = 0, skippedDuplicates = 0, skippedNoMatch = 0, warnings = 0 } = {}) {
  const failed = num(invalid) + num(errors);
  const skipped = num(skippedDuplicates) + num(skippedNoMatch);
  const succeeded = num(imported) + num(updated);
  return {
    processed: succeeded + failed + skipped, succeeded, failed, skipped,
    created: num(imported), updated: num(updated), duplicates: num(skippedDuplicates), no_match: num(skippedNoMatch),
    ...(num(warnings) ? { warnings: num(warnings) } : {}),
  };
}

/** Write progress now? (throttled to PROGRESS_WRITE_MS, but every 10% step and the last item always go out). */
export function shouldWriteProgress({ lastAt = 0, lastProcessed = 0, processed = 0, total = 0, now = Date.now() } = {}) {
  if (processed >= total && total > 0) return true;
  if (now - lastAt >= PROGRESS_WRITE_MS) return true;
  if (total > 0 && Math.floor((processed / total) * 10) > Math.floor((lastProcessed / total) * 10)) return true;
  return false;
}

const RUNNING_WORD = { queued: "Starting", preparing: "Preparing", scheduled: "Scheduled", in_progress: "Running", paused: "Paused" };

/** "Running · 4,000 of 79,999 (5%)" for a running (normalized) action; just the status word when it has no total. */
export function runningProgressLine(v) {
  const status = RUNNING_WORD[v?.status] ? v.status : "in_progress";
  const word = lt(`bulkAction.running.${status}`, {}, RUNNING_WORD[status]);
  const total = Number(v?.total) || 0;
  if (!total) return word;
  const done = Math.min(total, Number(v.stats?.processed) || 0);
  const f = (x) => x.toLocaleString("en-US");
  return lt("bulkAction.running.progress", { word, done: f(done), total: f(total), percent: Math.floor((done / total) * 100) }, "{{word}} · {{done}} of {{total}} ({{percent}}%)");
}
