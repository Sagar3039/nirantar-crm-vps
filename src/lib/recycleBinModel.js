/**
 * Contacts > Recycle Bin, pure helpers (no imports: node tests load it directly, tests/recycle-bin.test.js).
 * The server side is functions/src/recycleBin; rows come from bulkJobs({ action: "recycle_bin", op: "list" }).
 */

/** How long a deleted contact is kept (functions/src/recycleBin/model.js RETENTION_DAYS). */
export const RETENTION_DAYS = 30;
/** Most ids one restore / delete-forever call takes (the server's MAX_IDS_PER_CALL). */
export const IDS_PER_CALL = 100;

const plural = (n, one, many) => `${Number(n || 0).toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "Bulk action "Delete 300 contacts" · Priya", "Priya", "A workflow", "System". */
export function deletedByLabel(row = {}) {
  const who = row.deleted_by || "";
  if (row.via === "bulk") return row.bulk_action_title ? `Bulk action "${row.bulk_action_title}"${who ? ` · ${who}` : ""}` : `Bulk action${who ? ` · ${who}` : ""}`;
  if (row.via === "workflow") return who ? `Workflow "${who}"` : "A workflow";
  if (row.via === "manual") return who || "A team member";
  return who && who !== "System" ? who : "System";
}

/** { text, tone } for the time a row has left. tone: amber in its last 3 days. */
export function timeLeft(daysLeft) {
  if (daysLeft === null || daysLeft === undefined || !Number.isFinite(Number(daysLeft))) return { text: `Kept ${RETENTION_DAYS} days`, tone: "neutral" };
  const d = Math.max(0, Math.floor(Number(daysLeft)));
  if (d <= 0) return { text: "Deleted forever today", tone: "red" };
  return { text: d === 1 ? "1 day left" : `${d} days left`, tone: d <= 3 ? "amber" : "neutral" };
}

/** Splits ids into lists of at most `size` (the server takes IDS_PER_CALL per call). */
export function chunkIds(ids, size = IDS_PER_CALL) {
  const list = [...new Set((ids || []).filter(Boolean))];
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Adds up the results of several restore calls. */
export function addResults(a = {}, b = {}) {
  return {
    restored: (a.restored || 0) + (b.restored || 0),
    already: (a.already || 0) + (b.already || 0),
    missing: (a.missing || 0) + (b.missing || 0),
    failed: (a.failed || 0) + (b.failed || 0),
    names: [...(a.names || []), ...(b.names || [])].slice(0, 5),
  };
}

/** { ok, text } for the toast after a restore. ok is false when nothing came back. */
export function restoreMessage(r = {}) {
  const restored = r.restored || 0;
  const back = restored === 1 && r.names?.[0] ? `Restored ${r.names[0]}` : `Restored ${plural(restored, "contact", "contacts")}`;
  const notes = [];
  if (r.already) notes.push(`${plural(r.already, "was", "were")} already back`);
  if (r.missing) notes.push(`${plural(r.missing, "is", "are")} no longer in the Recycle Bin`);
  if (r.failed) notes.push(`${plural(r.failed, "could not be restored", "could not be restored")}`);
  if (!restored) return { ok: false, text: notes.length ? `Nothing restored: ${notes.join(", ")}.` : "Nothing was restored." };
  return { ok: true, text: notes.length ? `${back}. ${notes.join(", ")}.` : `${back}.` };
}

/** The Contacts page URL of the Recycle Bin (optionally showing one bulk delete). */
export function recycleBinPath(accountId, bulkActionId = "") {
  const q = new URLSearchParams({ tab: "recycle-bin" });
  if (bulkActionId) q.set("bulk", bulkActionId);
  return `/account/${accountId}/contacts?${q.toString()}`;
}

/** Bulk Actions log: a finished contacts delete can be undone from the Recycle Bin (within RETENTION_DAYS). */
export function canUndoBulkDelete(view = {}, now = Date.now()) {
  if (view.type !== "contacts_delete" || view.runner === "browser" || view.running) return false;
  const deleted = Number(view.stats?.deleted ?? view.raw?.stats?.deleted ?? 0);
  if (!deleted) return false;
  const at = typeof view.createdAt === "number" ? view.createdAt : Date.parse(view.createdAt || view.raw?.created_at || "");
  return !Number.isFinite(at) || now - at < (RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000;
}
