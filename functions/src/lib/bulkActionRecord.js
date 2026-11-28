/**
 * One record per bulk operation, for every kind of bulk operation (the Bulk Actions tabs, the floating tray and the
 * sub-account audit log all read it). src/lib/bulkActionModel.js mirrors the type list and the status words.
 *
 * BulkAction/{id}   schema_version: 2
 *   sub_account_id, agency_id
 *   type          contacts_import | contacts_delete | contacts_add_tags | contacts_remove_tags | contacts_update_field
 *                 | contacts_add_to_workflow | companies_import | contacts_restore | contacts_purge | contacts_bin_empty (Recycle Bin)
 *                 | tags_rename | tags_delete (Settings > Tags) | opportunities_create | opportunities_import | opportunities_update
 *                 | opportunities_delete | opportunities_stage_move (pipeline editor / pipeline delete) | conversations_delete
 *                 | members_import (Memberships) | send_sms | send_email | send_whatsapp
 *   module        "contacts" | "opportunities"   - which Bulk Actions tab lists it
 *   title         one plain line ("Delete 120 contacts", "Import leads.csv", "Bulk SMS - Nov 22")
 *   runner        "server"    contacts jobs run by bulkJobs.js (batches, lease, resumable, cancellable)
 *                 "messaging" bulk SMS / email / WhatsApp run by bulkMessaging.js
 *                 "browser"   run by the tab that started it (older records: opportunity / company work is a server job now); it registers the record
 *                             before it starts and writes progress as it goes (firestore.rules: only its creator, only
 *                             the progress fields, only while in progress)
 *   status        running: queued | preparing | scheduled | in_progress | paused
 *                 final:   completed | completed_with_errors | failed | cancelled
 *   total         items the operation covers (rows of a file, selected contacts / opportunities)
 *   stats         counters, all numbers:
 *                   processed, succeeded, failed, skipped                          (every type)
 *                   created, updated, duplicates                                   (imports)
 *                   deleted / changed / enrolled                                   (contact jobs)
 *                   eligible, sent, delivered, undelivered, opened, clicked, replied, unsubscribed (messages; total too)
 *   errors        first ERROR_SAMPLE_MAX problems: [{ row?, contact_id?, label?, reason, outcome: failed | skipped |
 *                 warning }] (warning: an imported row with a value left out, written by the browser import)
 *   error_count   how many problems there were in all (errors may hold fewer)
 *   created_by    { uid, name, email }; created_by_uid (the same uid, flat for queries and rules)
 *   created_at, started_at, updated_at, completed_at (ISO strings); duration_ms once final
 *   cancellable   true when Cancel works for it; cancel_requested_at once someone pressed Cancel
 *   params        what it was asked to do (tags, field and value, workflow, file name, ...)
 *   audit_ids     AuditLog entries written for it ("<id>_started", "<id>_finished"); needs_audit until the last one exists
 *   lease_until, next_run_at   worker bookkeeping (server runners); next_run_at is also "Next batch at" on screen
 *   schedule      { mode: now | scheduled | drip, tz, start_at, batch_size, interval { value, unit }, days, window,
 *                 dlt_window? } (lib/bulkSchedule.js) - messages, and tag / workflow jobs that wait or drip
 *   batch_progress { current, total, open, slot_at, started_at, finished_at, stamped?, size? } drip bookkeeping
 *                 (per-batch counters of messages: BulkActionBatch/<id>_b<n>)
 *   consent       { confirmed, statement, by { uid, name, email }, at } - bulk messages: who confirmed the contacts
 *                 agreed to hear from the sender, and when (also in the "started" audit entry)
 *   paused_reason "user" | "wallet" (an empty wallet pauses a send instead of failing it) | "account" (the email account
 *                 cannot send) | "deliverability" (too many bounces / spam reports); last_error says why in words
 *
 * Records written before this schema (no schema_version) are still read by the tabs: see normalizeAction in
 * src/lib/bulkActionModel.js.
 */
const SCHEMA_VERSION = 2;
const RUNNING = ["queued", "preparing", "scheduled", "in_progress", "paused"];
const FINAL = ["completed", "completed_with_errors", "failed", "cancelled"];
const ERROR_SAMPLE_MAX = 100;

const TYPES = {
  contacts_import: { label: "Import contacts", module: "contacts", noun: "rows" },
  contacts_delete: { label: "Delete contacts", module: "contacts", noun: "contacts" },
  contacts_add_tags: { label: "Add tags", module: "contacts", noun: "contacts" },
  contacts_remove_tags: { label: "Remove tags", module: "contacts", noun: "contacts" },
  contacts_update_field: { label: "Update contacts", module: "contacts", noun: "contacts" },
  contacts_add_to_workflow: { label: "Add to workflow", module: "contacts", noun: "contacts" },
  contacts_restore: { label: "Restore contacts", module: "contacts", noun: "contacts" },
  contacts_purge: { label: "Delete contacts forever", module: "contacts", noun: "contacts" },
  contacts_bin_empty: { label: "Empty Recycle Bin", module: "contacts", noun: "contacts" },
  tags_rename: { label: "Rename tag", module: "contacts", noun: "contacts" },
  tags_delete: { label: "Remove tags", module: "contacts", noun: "contacts" },
  companies_import: { label: "Import companies", module: "contacts", noun: "rows" },
  opportunities_create: { label: "Create opportunities", module: "contacts", noun: "contacts" },
  opportunities_import: { label: "Import opportunities", module: "opportunities", noun: "rows" },
  opportunities_update: { label: "Update opportunities", module: "opportunities", noun: "opportunities" },
  opportunities_delete: { label: "Delete opportunities", module: "opportunities", noun: "opportunities" },
  opportunities_stage_move: { label: "Move opportunities", module: "opportunities", noun: "opportunities" },
  conversations_delete: { label: "Delete conversations", module: "contacts", noun: "messages" },
  members_import: { label: "Import members", module: "contacts", noun: "rows" },
  send_sms: { label: "Send SMS", module: "contacts", noun: "contacts" },
  send_email: { label: "Send email", module: "contacts", noun: "contacts" },
  send_whatsapp: { label: "Send WhatsApp", module: "contacts", noun: "contacts" },
};

const isRunning = (status) => RUNNING.includes(status);
const isFinal = (status) => FINAL.includes(status);

/** Final status from the counters: nothing done and something failed -> failed; some failures -> completed_with_errors. */
function finalStatus(stats = {}, { cancelled = false } = {}) {
  if (cancelled) return "cancelled";
  const failed = Number(stats.failed) || 0;
  const succeeded = Number(stats.succeeded ?? stats.sent) || 0;
  if (failed > 0 && succeeded === 0) return "failed";
  return failed > 0 ? "completed_with_errors" : "completed";
}

function durationMs(startedAt, completedAt) {
  const a = Date.parse(startedAt);
  const b = Date.parse(completedAt);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : null;
}

/** { uid, name, email } of the person running it (server-side callers: { uid, profile }). */
function actorOf(caller, tokenEmail = "") {
  const p = caller?.profile || {};
  const email = p.email || tokenEmail || "";
  const name = p.display_name || p.full_name || p.name || (email ? email.split("@")[0] : "") || "Team member";
  return { uid: caller?.uid || null, name: String(name).slice(0, 120), email: String(email).slice(0, 200) };
}

const ZERO_STATS = { processed: 0, succeeded: 0, failed: 0, skipped: 0 };

/** A new record (status queued unless given). `extraStats` adds the type's own counters. */
function newRecord({ accountId, agencyId = null, type, title, runner, total, actor, params = null, status = "queued", module, cancellable = true, extraStats = {}, now = new Date().toISOString() }) {
  const t = TYPES[type];
  if (!t) throw new Error(`Unknown bulk action type: ${type}`);
  return {
    schema_version: SCHEMA_VERSION,
    sub_account_id: accountId,
    agency_id: agencyId || null,
    type,
    module: module || t.module,
    title: String(title || t.label).slice(0, 200),
    runner,
    status,
    total: Math.max(0, Number(total) || 0),
    stats: { ...ZERO_STATS, ...extraStats },
    errors: [],
    error_count: 0,
    created_by: actor || { uid: null, name: "System", email: "" },
    created_by_uid: actor?.uid || null,
    created_at: now,
    started_at: null,
    updated_at: now,
    completed_at: null,
    cancellable: Boolean(cancellable),
    params: params || null,
    audit_ids: [],
    needs_audit: true,
  };
}

/** Keeps the first ERROR_SAMPLE_MAX problems: failures, then values left out (warnings), then skips. */
function capErrors(existing = [], more = [], max = ERROR_SAMPLE_MAX) {
  const all = [...(Array.isArray(existing) ? existing : []), ...more.map((e) => ({
    ...(e.row !== undefined && e.row !== null ? { row: e.row } : {}),
    ...(e.contact_id ? { contact_id: String(e.contact_id) } : {}),
    ...(e.label ? { label: String(e.label).slice(0, 120) } : {}),
    reason: String(e.reason || "Unknown error").slice(0, 300),
    outcome: e.outcome === "skipped" || e.outcome === "warning" ? e.outcome : "failed",
  }))];
  if (all.length <= max) return all;
  const rank = (e) => (e.outcome === "failed" ? 0 : e.outcome === "warning" ? 1 : 2);
  const sorted = all.map((e, i) => [e, i]).sort((x, y) => rank(x[0]) - rank(y[0]) || x[1] - y[1]).map(([e]) => e);
  return sorted.slice(0, max);
}

const plural = (n, noun) => `${Number(n) || 0} ${noun}`;

function secondsText(ms) {
  if (!Number.isFinite(ms) || ms === null) return "";
  if (ms < 1000) return "under a second";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** One sentence of results for the audit log ("98 deleted, 2 failed, 0 skipped"). */
function statsSentence(a) {
  const s = a.stats || {};
  const parts = [];
  if (a.type === "contacts_import" || a.type === "opportunities_import" || a.type === "companies_import") {
    parts.push(`${s.created || 0} created`, `${s.updated || 0} updated`);
    if (s.duplicates) parts.push(`${s.duplicates} duplicates`);
    if (s.warnings) parts.push(`${s.warnings} with values left out`);
  } else if (/^send_/.test(a.type || "")) {
    parts.push(`${s.sent || 0} sent`);
    if (s.delivered) parts.push(`${s.delivered} delivered`);
    if (s.replied) parts.push(`${s.replied} replied`);
    if (s.clicked) parts.push(`${s.clicked} clicked`);
  } else {
    parts.push(`${s.succeeded || 0} done`);
  }
  parts.push(`${s.failed || 0} failed`, `${s.skipped || 0} skipped`);
  return parts.join(", ");
}

const STATUS_WORD = { completed: "completed", completed_with_errors: "completed with errors", failed: "failed", cancelled: "was cancelled" };

/** Audit entries for a record: what is due now ({ phase, id, entry }[]), given what already exists. */
function dueAuditEntries(a, id) {
  const have = new Set(Array.isArray(a.audit_ids) ? a.audit_ids : []);
  const label = TYPES[a.type]?.label || "Bulk action";
  const noun = TYPES[a.type]?.noun || "items";
  const who = a.created_by?.name || a.created_by?.email || (typeof a.created_by === "string" ? a.created_by : "") || "Someone";
  const base = {
    subAccountId: a.sub_account_id,
    agencyId: a.agency_id || null,
    targetType: "bulk_action",
    targetId: id,
    module: "bulk_actions",
    documentName: a.title || label,
    links: { bulk_action_id: id },
  };
  const out = [];
  const startId = `${id}_started`;
  const finishId = `${id}_finished`;
  if (!have.has(startId)) {
    // Bulk messages: the consent confirmation (who ticked it, when) and the schedule are part of the record.
    const consent = a.consent?.confirmed ? { confirmed_by: a.consent.by?.email || a.consent.by?.name || a.consent.by?.uid || null, confirmed_by_uid: a.consent.by?.uid || null, confirmed_at: a.consent.at || null } : null;
    const when = a.params?.schedule && a.schedule?.mode && a.schedule.mode !== "now" ? ` - ${a.params.schedule}` : "";
    out.push({
      phase: "started", id: startId,
      entry: {
        ...base, action: "bulk_action.started",
        summary: `${who} ${a.status === "scheduled" ? "scheduled" : "started"} "${a.title || label}" (${plural(a.total, noun)})${when}${consent ? "; consent to contact confirmed" : ""}`,
        metadata: {
          bulk_action_id: id, type: a.type, module: a.module || null, title: a.title || label, total: a.total || 0, runner: a.runner || null, params: a.params || null,
          ...(consent ? { consent } : {}),
        },
      },
    });
  }
  if (isFinal(a.status) && !have.has(finishId)) {
    const took = secondsText(a.duration_ms ?? durationMs(a.started_at || a.created_at, a.completed_at));
    out.push({
      phase: "finished", id: finishId,
      entry: {
        ...base, action: `bulk_action.${a.status}`,
        summary: `"${a.title || label}" ${STATUS_WORD[a.status] || a.status}: ${statsSentence(a)}${took ? ` (took ${took})` : ""}`,
        metadata: {
          bulk_action_id: id, type: a.type, module: a.module || null, status: a.status, total: a.total || 0,
          stats: a.stats || {}, error_count: a.error_count || 0, duration_ms: a.duration_ms ?? null,
          first_errors: (a.errors || []).slice(0, 5).map((e) => `${e.row ? `Row ${e.row}: ` : e.label ? `${e.label}: ` : ""}${e.reason}`),
        },
      },
    });
  }
  return out;
}

/**
 * Writes the audit entries a record is due (start once it exists, finish once it is final) with deterministic ids, so
 * calling it twice never writes twice, and stores their ids on the record. Never throws. Returns the ids written.
 * `actor` (optional) overrides the one looked up from created_by_uid.
 */
const BELL_WORD = { completed: "finished", completed_with_errors: "finished with errors", failed: "failed", cancelled: "was cancelled" };

/** The bell entry when a bulk action is final: "Import leads.csv finished" / "120 created, ..." */
function finishedNotification(a, id) {
  const label = TYPES[a.type]?.label || "Bulk action";
  const title = `${a.title || label} ${BELL_WORD[a.status] || a.status}`.slice(0, 200);
  const reason = a.status === "failed" && a.last_error ? ` ${String(a.last_error).slice(0, 160)}` : "";
  return {
    type: "bulk_action", title, body: `${statsSentence(a)}.${reason}`.slice(0, 300),
    link: `/account/${a.sub_account_id}/${a.module === "opportunities" ? "opportunities" : "contacts"}?tab=bulk-actions&bulkAction=${id}`,
    sub_account_id: a.sub_account_id || null, agency_id: a.agency_id || null, record_id: id, extra: { bulk_action_id: id, status: a.status },
  };
}

/** Writes that bell entry for the person who started the action (once: its id is made from the action). Never throws. */
async function notifyFinished(actionId, a, { db, notifier = null } = {}) {
  try {
    if (!a.created_by_uid) return false;
    const n = notifier || require("./notify").createNotifier(db);
    let name = "";
    if (a.sub_account_id) {
      const sub = await db.collection("SubAccount").doc(a.sub_account_id).get().catch(() => null);
      name = (sub && sub.exists && sub.data().name) || "";
    }
    return await n.writeNotification(a.created_by_uid, { ...finishedNotification(a, actionId), sub_account_name: name }, `bulk_${actionId}_done`, { email: false });
  } catch (err) {
    console.warn(`[bulk] bell entry for ${actionId} not written:`, err?.message || err);
    return false;
  }
}

async function recordAudit(actionId, { db = require("./admin").db, writeAudit = require("./audit").writeAudit, actor = null, notifier = null } = {}) {
  try {
    const ref = db.collection("BulkAction").doc(actionId);
    const snap = await ref.get();
    if (!snap.exists) return [];
    const a = snap.data();
    if (!a.schema_version) return []; // records from before the lifecycle are not audited after the fact
    const due = dueAuditEntries(a, actionId);
    if (!due.length) {
      if (a.needs_audit && isFinal(a.status)) await ref.update({ needs_audit: false }).catch(() => null);
      return [];
    }
    // The actor is the person who started it, read from their profile: the record's created_by name is display only.
    let who = actor;
    if (!who && a.created_by_uid) {
      const u = await db.collection("Users").doc(a.created_by_uid).get().catch(() => null);
      who = { uid: a.created_by_uid, email: (u && u.exists && u.data().email) || null, profile: u && u.exists ? u.data() : null };
    }
    let agencyId = a.agency_id || null;
    if (!agencyId && a.sub_account_id) {
      const sub = await db.collection("SubAccount").doc(a.sub_account_id).get().catch(() => null);
      agencyId = (sub && sub.exists && sub.data().agency_id) || null;
    }
    const written = [];
    for (const d of due) {
      const id = await writeAudit({ ...d.entry, agencyId, actor: who }, { db, id: d.id });
      if (id) written.push(id);
    }
    if (written.length) {
      const all = Array.from(new Set([...(a.audit_ids || []), ...written]));
      const done = isFinal(a.status) && all.includes(`${actionId}_finished`);
      await ref.update({ audit_ids: all, needs_audit: !done });
      // The "finished" entry is written once: so is the bell entry for the person who started it.
      if (written.includes(`${actionId}_finished`)) await notifyFinished(actionId, a, { db, notifier });
    }
    return written;
  } catch (err) {
    console.warn(`[bulk] audit for ${actionId} failed:`, err?.message || err);
    return [];
  }
}

module.exports = {
  SCHEMA_VERSION, RUNNING, FINAL, TYPES, ERROR_SAMPLE_MAX, ZERO_STATS,
  isRunning, isFinal, finalStatus, durationMs, actorOf, newRecord, capErrors, dueAuditEntries, recordAudit, statsSentence,
  finishedNotification, notifyFinished,
};
