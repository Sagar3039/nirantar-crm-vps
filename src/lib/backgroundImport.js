import { useState, useEffect } from "react";
import { toast } from "sonner";
import { listAssignees } from "@/lib/crmApi";
import { assigneeUid } from "@/lib/assignees";
import { splitImportRows, RUNNING_STATUSES } from "@/lib/bulkActionModel";
import { mergeTags } from "@/lib/tagNames";
import { dialCodes, forgetContactCount } from "@/lib/contactsData";
import { stampImportIds } from "@/lib/importDuplicates";
import { eachInSlices, runPool, withRetry, isTransientError } from "@/lib/importRun";
import { importTransport, writesToPostgres } from "@/lib/contactsWrite";
import { followBulkAction } from "@/lib/bulkActions";
import { _addDoc } from "@/lib/firestoreCrud";

import { lt } from "./libText.js";
/**
 * Contact imports run on the server (functions/src/contacts/importJob.js): closing this tab, going offline, switching
 * tabs or sub-accounts never stops one. This tab only reads the file, applies the wizard's choices, sends the rows
 * (parts of PART_ROWS, a few seconds even for 80,000 rows) and then shows the job's progress from its BulkAction
 * record. Only while the rows are being sent does the browser ask before the tab is closed.
 */

/** Rows per call (the server takes at most 1,000) and the most JSON one call carries. */
const PART_ROWS = 1000;
const PART_BYTES = 900 * 1000;
/** Calls under way at a time while sending the rows. */
const UPLOADS_IN_FLIGHT = 3;
/** The popup is redrawn at most this often. */
const NOTIFY_MS = 200;
/** The most problem rows (empty, bad email / phone) the start call lists; the count is always sent. */
const INVALID_SAMPLE = 100;

/** The import's server calls: Firebase bulkJobs, or the VPS API for a sub-account on PostgreSQL (contactsWrite.js). */
const transportFor = (accountId) => importTransport(accountId, "contacts");

let currentImportJob = null;
let currentRun = null; // { cancelRequested, accountId, actionId }
const subscribers = new Set();

export function getActiveImport() {
  return currentImportJob;
}

export function subscribeImport(callback) {
  subscribers.add(callback);
  return () => subscribers.delete(callback);
}

function notifySubscribers() {
  subscribers.forEach((cb) => {
    try {
      cb(currentImportJob);
    } catch (e) {
      console.warn("Error in import subscriber:", e);
    }
  });
}

export function dismissActiveImport() {
  currentImportJob = null;
  notifySubscribers();
}

/** Asks the server to stop an import (while the rows are still being sent, nothing is imported at all). */
export function cancelActiveImport() {
  const run = currentRun;
  if (!run) return;
  run.cancelRequested = true;
  if (run.actionId && run.accountId) {
    transportFor(run.accountId).cancel(run.actionId).catch((err) => {
      console.warn("Import not cancelled:", err?.message || err);
      toast.error(lt("backgroundImport.cancel_failed", { error: err?.message || lt("backgroundImport.cancel_failed_hint", {}, "try again from Bulk Actions") }, "The import could not be cancelled: {{error}}"));
    });
  }
}

/** "Sending the rows… 12,000 of 75,000" while that runs, else "" (the popup and the Bulk Actions tray). */
export function importPhaseLine(job) {
  if (!job || job.status !== "importing") return "";
  const n = (v) => Number(v || 0).toLocaleString("en-US");
  if (job.phase === "uploading") return `Sending the rows to the server… ${n(job.sent)} of ${n(job.total)}`;
  if (job.phase === "preparing") return "Preparing the rows…";
  if (job.phase === "queued") return "Waiting for the server to start…";
  if (job.phase === "finishing") return "Finishing…";
  return "";
}

let holding = 0;
const warnBeforeUnload = (e) => {
  e.preventDefault();
  e.returnValue = "";
  return "";
};

/** While the rows are being sent the browser asks before this tab is closed. Returns the function that ends it. */
function holdTab() {
  if (holding++ === 0) window.addEventListener("beforeunload", warnBeforeUnload);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--holding === 0) window.removeEventListener("beforeunload", warnBeforeUnload);
  };
}

export function useBackgroundImport() {
  const [importJob, setImportJob] = useState(getActiveImport);

  useEffect(() => {
    return subscribeImport(setImportJob);
  }, []);

  return { importJob, dismiss: dismissActiveImport };
}

/** The rows in parts of at most PART_ROWS rows and PART_BYTES of JSON. */
function partsOf(rows) {
  const parts = [];
  let cur = [];
  let size = 2;
  for (const r of rows) {
    const n = JSON.stringify(r).length + 1;
    if (cur.length && (cur.length >= PART_ROWS || size + n > PART_BYTES)) {
      parts.push(cur);
      cur = [];
      size = 2;
    }
    cur.push(r);
    size += n;
  }
  if (cur.length) parts.push(cur);
  return parts;
}

/** What the import's record says, in the shape callers (onComplete, tests) always got. */
function resultOf(a, { actionId, total, fileName, invalid, smartListName }) {
  const s = a?.stats || {};
  const num = (v) => Number(v) || 0;
  return {
    imported: num(s.created),
    updated: num(s.updated),
    errors: Math.max(0, num(s.failed) - invalid),
    skippedDuplicates: num(s.duplicates) + num(s.no_match),
    skippedNoMatch: num(s.no_match),
    // The duplicate rule: rows matched by email update that contact; rows matched only by phone leave it unchanged.
    updatedByEmail: num(s.updated_by_email),
    unchangedByPhone: num(s.unchanged_by_phone),
    workflowEnrolledCount: num(s.enrolled),
    invalid,
    warnings: num(s.warnings),
    cancelled: a?.status === "cancelled",
    bulkActionId: actionId,
    bulkStatus: a?.status || null,
    total: num(a?.total) || total,
    fileName,
    smartListName,
    lastError: a?.last_error || null,
  };
}

/**
 * Imports contacts: the rows are sent to the server, which does the rest (see the file comment).
 *
 * importMode: "create" (new contacts only, duplicates skipped), "create_update" (update the contact matching on email
 * then phone, create the rest), "update" (update matches only), "create_all" (every row is a new contact). When
 * omitted, duplicates are skipped (the quick-import behaviour).
 *
 * Rows may carry `_row` (their line in the file), `_warnings` (values that didn't fit their field and were left out),
 * `_clear`, `_contact_id`; `invalidRows` are rows the caller already rejected ([{ row, label, reason }]) - they count as
 * failed. Re-running the same file is safe: rows already imported are recognised (email, phone, Contact ID, or the
 * row's own id: stampImportIds) and skipped or updated, never added twice.
 *
 * Resolves with the result once the server finished (while this tab is still open), or null when it did not start.
 */
export async function runBackgroundImport({
  contactsToImport = [],
  invalidRows = [],
  accountId,
  file,
  fileName,
  importMode = null,
  createSmartList = false,
  smartListName = "",
  addToWorkflow = false,
  selectedWorkflowId = "",
  addTags = false,
  selectedTags = [],
  selectedObjects = ["contacts"],
  deduplicationSettings,
  onComplete,
}) {
  if (!contactsToImport || contactsToImport.length === 0) {
    toast.error(lt("backgroundImport.no_valid_rows", {}, "No valid records found to import"));
    return null;
  }

  const displayName = fileName || file?.name || "contacts-import.csv";
  const everyRowNew = importMode === "create_all"
    || (deduplicationSettings?.allow_duplicates === true && importMode !== "create_update" && importMode !== "update");
  const listName = createSmartList ? String(smartListName || "").trim() : "";

  currentImportJob = {
    id: Date.now(), fileName: displayName, total: contactsToImport.length, done: 0, sent: 0, progress: 0,
    status: "importing", phase: "preparing", onServer: false, error: null, result: null,
  };
  const run = { cancelRequested: false, accountId, actionId: null };
  currentRun = run;
  notifySubscribers();
  const jobId = currentImportJob.id;
  let notifiedAt = 0;
  const updateJob = (patch, { now = false } = {}) => {
    if (currentImportJob?.id !== jobId) return;
    currentImportJob = { ...currentImportJob, ...patch };
    if (!now && Date.now() - notifiedAt < NOTIFY_MS) return;
    notifiedAt = Date.now();
    notifySubscribers();
  };
  const releaseTab = holdTab();
  const fail = (message) => {
    updateJob({ status: "error", phase: null, error: message }, { now: true });
    toast.error(lt("backgroundImport.stopped", { error: message }, "Import stopped: {{error}}"), { duration: 12000 });
    return null;
  };

  try {
    // 1. Rows that can't be imported (empty, bad email / phone) are reported with their line, never sent.
    const valid = [];
    const rejected = (invalidRows || []).map((r) => ({ ...r, outcome: "failed" }));
    await eachInSlices(contactsToImport, (raw, i) => {
      const one = splitImportRows([Number.isFinite(raw?._row) ? raw : { ...raw, _row: i + 2 }]);
      valid.push(...one.valid);
      rejected.push(...one.invalid);
    });
    // The server keeps a row's line and the values it left out with the row.
    const rows = valid.map((v) => ({ ...v.row, _row: v.line, ...(v.warnings?.length ? { _warnings: v.warnings } : {}) }));
    updateJob({ total: rows.length }, { now: true });

    // 2. The tags the person chose and the import's smart list (each contact keeps the list's key in import_lists).
    const importListKey = listName ? `import_${listName.toLowerCase().replace(/[^a-z0-9_-]/g, "_")}` : null;
    const extraTags = addTags && Array.isArray(selectedTags) ? selectedTags : [];
    if (extraTags.length > 0 || importListKey) {
      await eachInSlices(rows, (c) => {
        // The file's "lead" and the chosen "Lead" are one tag: the file's spelling stays.
        if (extraTags.length > 0) c.tags = mergeTags(c.tags, extraTags);
        if (importListKey) c.import_lists = [importListKey];
      });
    }
    // 3. Contact owner: a CSV holds an email or a name; the team member's uid is stored when it resolves.
    if (accountId && rows.some((c) => c.assigned_to)) {
      try {
        const team = await listAssignees(accountId);
        rows.forEach((c) => {
          if (c.assigned_to) c.assigned_to = assigneeUid(c.assigned_to, team);
        });
      } catch (e) {
        console.warn("Could not resolve contact owners for import:", e);
      }
    }
    // 4. Rows with no email / phone get an id from the file, their line and values: a second run finds them again.
    if (accountId && !everyRowNew) stampImportIds(rows, rows.map((r) => r._row), { accountId, fileName: displayName });

    // 5. The job on the server, then the rows.
    const transport = transportFor(accountId);
    const started = await transport.start({
      fileName: displayName, rows: rows.length,
      invalid: rejected.slice(0, INVALID_SAMPLE).map((r) => ({ row: r.row, label: r.label, reason: r.reason })), invalidCount: rejected.length,
      params: {
        mode: everyRowNew ? "create_all" : importMode || "create",
        tags: extraTags.slice(0, 20),
        workflow_id: addToWorkflow ? selectedWorkflowId || null : null,
        smart_list: listName || null,
        allow_duplicates: deduplicationSettings?.allow_duplicates === true,
        dial_codes: dialCodes(),
        objects: selectedObjects,
      },
    });
    const actionId = started.actionId;
    run.actionId = actionId;
    updateJob({ bulkActionId: actionId, phase: "uploading", sent: 0 }, { now: true });

    const parts = partsOf(rows);
    let sent = 0;
    try {
      await runPool(parts.map((p, i) => [p, i]), UPLOADS_IN_FLIGHT, async ([part, i]) => {
        await withRetry(() => transport.rows(actionId, i, part), { shouldStop: () => run.cancelRequested });
        sent += part.length;
        updateJob({ sent, progress: Math.round((sent / Math.max(rows.length, 1)) * 5) });
      }, { shouldStop: () => run.cancelRequested });
    } catch (err) {
      if (!run.cancelRequested) throw err;
    }
    if (run.cancelRequested) {
      // Cancelled while the rows were being sent: nothing was imported (the server only starts once all arrived).
      transport.cancel(actionId).catch(() => null);
      releaseTab();
      const result = { ...resultOf(null, { actionId, total: rows.length + rejected.length, fileName: displayName, invalid: rejected.length, smartListName: listName || null }), cancelled: true, bulkStatus: "cancelled" };
      updateJob({ status: "completed", phase: null, result }, { now: true });
      toast.info(lt("backgroundImport.cancelled", {}, "Import cancelled: nothing was imported."));
      return result;
    }
    // Every row invalid (no parts): the job only records them.
    await transport.commit(actionId, parts.length, { rows: rows.length });
    releaseTab();
    updateJob({ phase: "queued", onServer: true }, { now: true });
    toast.success(lt("backgroundImport.on_server", {}, "Import is running on the server. You can close this tab, switch tabs or sub-accounts: it carries on, and you get a notification when it is done."), { duration: 7000 });

    // 6. Progress from the job's record, until it is final (only while this tab stays open).
    const meta = { actionId, total: rows.length + rejected.length, fileName: displayName, invalid: rejected.length, smartListName: listName || null };
    const final = await followBulkAction(actionId, (a) => {
      const processed = Math.max(0, (Number(a.stats?.processed) || 0) - rejected.length);
      const total = Math.max(rows.length, 1);
      const running = RUNNING_STATUSES.includes(a.status);
      updateJob({
        done: Math.min(processed, rows.length), total: rows.length,
        progress: Math.min(100, 5 + Math.round((processed / total) * 95)),
        phase: a.status === "queued" || a.status === "preparing" ? "queued" : processed >= rows.length && running ? "finishing" : "saving",
      });
    }, { accountId });
    forgetContactCount(accountId);
    if (!final) {
      updateJob({ phase: null, status: "completed", result: { bulkActionId: actionId } }, { now: true });
      return { bulkActionId: actionId };
    }
    const result = resultOf(final, meta);
    // The Firebase job makes the import's smart list itself; the VPS API cannot write Firestore, so this tab does.
    if (listName && writesToPostgres(accountId) && (result.imported || result.updated)) {
      const at = new Date().toISOString();
      await _addDoc("SmartList", {
        name: listName, sub_account_id: accountId, status: "all", import_list: importListKey, import_file: displayName,
        created_at: at, updated_at: at, bulk_action_id: actionId,
      }).catch((e) => console.warn("Import smart list not saved:", e?.code || e));
    }
    updateJob({ done: rows.length, progress: 100, status: final.status === "failed" ? "error" : "completed", phase: null, result, error: final.status === "failed" ? final.last_error || "The import failed" : null }, { now: true });
    window.dispatchEvent(new CustomEvent("crm-contacts-updated", { detail: result }));
    try {
      onComplete?.(result);
    } catch (cbErr) {
      console.warn("onComplete callback error:", cbErr);
    }
    const failedRows = result.errors + result.invalid;
    const leftOut = result.warnings ? `, ${result.warnings} with a value left out` : "";
    if (final.status === "failed") {
      toast.error(lt("backgroundImport.stopped", { error: final.last_error || lt("backgroundImport.it_failed", {}, "it failed") }, "Import stopped: {{error}}"), { duration: 12000 });
    } else {
      (failedRows || result.warnings ? toast.warning : toast.success)(
        `${result.cancelled ? "Import cancelled" : "Import complete"}: ${result.imported} created${result.updatedByEmail ? `, ${result.updatedByEmail} updated by email` : ""}${result.updated - result.updatedByEmail > 0 ? `, ${result.updated - result.updatedByEmail} updated` : ""}${result.unchangedByPhone ? `, ${result.unchangedByPhone} left unchanged (phone match)` : ""}${result.skippedDuplicates ? `, ${result.skippedDuplicates} skipped` : ""}${leftOut}${failedRows ? `, ${failedRows} failed` : ""}${failedRows || leftOut ? " (see Bulk Actions for the rows and reasons)" : ""}`,
        { duration: 6000 },
      );
    }
    return result;
  } catch (err) {
    console.error("Import could not be started:", err);
    const why = err?.message || "Unknown error";
    const message = run.actionId && !currentImportJob?.onServer
      ? `${isTransientError(err) ? "The connection was lost" : why} while sending the rows. Nothing was imported. Try again.`
      : why;
    if (run.actionId && !currentImportJob?.onServer) {
      transportFor(accountId).cancel(run.actionId).catch(() => null);
    }
    return fail(message);
  } finally {
    releaseTab();
    if (currentRun === run) currentRun = null;
  }
}
