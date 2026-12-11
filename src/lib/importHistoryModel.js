/**
 * Contacts > Import > "Import history" (GoHighLevel parity): every CSV or HubSpot import of the sub-account, newest first.
 * The rows are server jobs of the import types (GET /v1/accounts/:id/jobs?types=...), read through normalizeAction.
 */
import { normalizeAction } from "./bulkActionModel.js";
import { canRevertImport } from "./bulkStatsModel.js";

/** Server job types that are imports, and what each one imports. */
export const IMPORT_JOB_TYPES = { contacts_import: "contacts", companies_import: "companies", opportunities_import: "opportunities", hubspot_import: "contacts" };
export const IMPORT_TYPE_LIST = Object.keys(IMPORT_JOB_TYPES);

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** One history row from a server job: file, what it imported, counts, who and when, and whether errors can be downloaded. */
export function importHistoryRow(job) {
  const view = normalizeAction(job);
  const s = view.stats || {};
  return {
    id: view.id,
    view,
    file: view.fileName || view.title || "",
    object: IMPORT_JOB_TYPES[view.type] || "contacts",
    status: view.status,
    running: view.running,
    rows: view.total,
    created: n(s.created),
    updated: n(s.updated),
    failed: n(s.failed),
    skipped: n(s.skipped),
    by: view.createdBy?.name || view.createdBy?.email || "",
    startedAt: view.startedAt,
    completedAt: view.completedAt,
    hasErrors: view.errors.length > 0,
    canUndo: canRevertImport(view), // the contacts it created can go to the Recycle Bin
    undone: Boolean(view.params?.reverted_by_job),
  };
}

/** Status / object filters of the history table ("all" = no filter). */
export function filterImportRows(rows, { status = "all", object = "all" } = {}) {
  return (rows || []).filter((r) => {
    if (object !== "all" && r.object !== object) return false;
    if (status === "running") return r.running;
    if (status === "failed") return r.status === "failed" || r.status === "cancelled";
    if (status === "with_errors") return r.status === "completed_with_errors" || r.failed > 0;
    if (status === "completed") return r.status === "completed";
    return true;
  });
}
