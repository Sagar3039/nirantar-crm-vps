import { useState, useEffect } from "react";
import { collection, addDoc, query, where, limit, documentId, getDocs } from "firebase/firestore";
import { db, auth } from "@/lib/firebase";
import { toast } from "sonner";
import { batchImportContacts } from "@/utils/csvHelper";
import { enrollContactsInWorkflow } from "@/lib/workflowEnrollApi";
import { listAssignees } from "@/lib/crmApi";
import { assigneeUid } from "@/lib/assignees";
import { startBrowserBulkAction } from "@/lib/bulkActions";
import { importStats, rowLabel, splitImportRows } from "@/lib/bulkActionModel";
import { SMALL_ACCOUNT_MAX, countContacts, dialCodes, forgetContactCount, getContactsByIds, loadAccountContacts } from "@/lib/contactsData";
import { findExistingForImport, stampImportIds } from "@/lib/importDuplicates";
import { eachInSlices, isTransientError } from "@/lib/importRun";

const SKIP_REASON = {
  duplicate: "Duplicate of an existing contact (same email or phone) - skipped",
  no_match: "No existing contact with this email or phone to update - skipped",
};

/** enrollContactsInWorkflow accepts at most this many contacts per call (MAX_BULK_ENROLL). */
const ENROLL_CHUNK = 500;
/** A smart list of a larger import holds its tag only: that many contact ids do not fit in one document. */
const SMART_LIST_MAX_IDS = 5000;
/** How many contacts are read to learn how this sub-account writes phones (importDuplicates.storedFormats). */
const FORMAT_SAMPLE = 300;
/** The Bulk Action is marked alive this often, whatever the import is busy with (a silent one is closed as dead). */
const HEARTBEAT_MS = 30 * 1000;
/** The popup is redrawn at most this often. */
const NOTIFY_MS = 200;

/** What an import that stopped half-way leaves the person to do. */
const RUN_AGAIN = "Import the same file again to finish: rows that were already imported are recognised and not added twice.";

let currentImportJob = null;
let currentTracker = null;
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

/** Stops the import this tab is running: it finishes the batch it is on; what is imported stays. */
export function cancelActiveImport() {
  if (currentTracker) currentTracker.cancelRequested = true;
}

/** "Checking for duplicates… 12,000 of 75,000" while that runs, else "" (the popup and the Bulk Actions tray). */
export function importPhaseLine(job) {
  if (!job || job.status !== "importing") return "";
  const n = (v) => Number(v || 0).toLocaleString("en-US");
  if (job.phase === "checking") return `Checking for duplicates… ${n(job.checked)} of ${n(job.total)}`;
  if (job.phase === "preparing") return "Preparing the rows…";
  if (job.phase === "finishing") return "Finishing…";
  return "";
}

let running = 0;
const warnBeforeUnload = (e) => {
  e.preventDefault();
  e.returnValue = "";
  return "";
};

/**
 * While an import runs: the browser asks before this tab is closed or reloaded, and a Web Lock keeps a hidden tab from
 * being frozen. Returns the function that ends both.
 */
function holdTab() {
  if (running++ === 0) window.addEventListener("beforeunload", warnBeforeUnload);
  let release = () => {};
  try {
    const held = new Promise((resolve) => { release = resolve; });
    window.navigator?.locks?.request("nirantar-contact-import", { mode: "shared" }, () => held)?.catch?.(() => {});
  } catch {
    /* no Web Locks here */
  }
  return () => {
    release();
    if (--running === 0) window.removeEventListener("beforeunload", warnBeforeUnload);
  };
}

/** Contacts of the sub-account whose id / email / phone is one of these. Never an empty answer for "no connection". */
async function contactsWhereIn(accountId, field, values) {
  const mine = where("sub_account_id", "==", accountId);
  try {
    const list = field === "id" ? values.filter((v) => !v.includes("/")) : values;
    if (!list.length) return [];
    const snap = await getDocs(query(collection(db, "Contact"), mine, where(field === "id" ? documentId() : field, "in", list)));
    return onlineDocs(snap);
  } catch (err) {
    // A Contact ID column can hold anything: an id Firestore does not accept must not stop the others.
    if (field === "id" && !isTransientError(err)) return [...(await getContactsByIds(accountId, values)).values()];
    throw err;
  }
}

/** The documents of a read. Offline, Firestore answers from its (empty) cache instead of failing: treat that as an error. */
function onlineDocs(snap) {
  if (snap.metadata?.fromCache) throw Object.assign(new Error("No connection"), { code: "unavailable" });
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/**
 * The existing contacts the rows may match: all of them while the sub-account is small, else only those with one of the
 * file's Contact IDs, emails or phones (importDuplicates.js). -> { existing, stopped }
 */
async function existingContactsFor(rows, { accountId, mode, onProgress, shouldStop }) {
  const total = await countContacts(accountId, { fresh: true }); // null: could not be counted
  if (total !== null && total <= SMALL_ACCOUNT_MAX) {
    const { contacts, complete } = await loadAccountContacts(accountId);
    if (complete && contacts.length >= total) return { existing: contacts, stopped: false };
  }
  return findExistingForImport(rows, {
    whereIn: (field, values) => contactsWhereIn(accountId, field, values),
    sample: async () => onlineDocs(await getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", accountId), limit(FORMAT_SAMPLE)))),
    dialCodes: dialCodes(),
    mode,
    onProgress,
    shouldStop,
  });
}

export function useBackgroundImport() {
  const [importJob, setImportJob] = useState(getActiveImport);

  useEffect(() => {
    return subscribeImport(setImportJob);
  }, []);

  return { importJob, dismiss: dismissActiveImport };
}

/**
 * Runs contact import asynchronously in the background so the user is never blocked.
 *
 * importMode: "create" (new contacts only, duplicates skipped), "create_update" (update the
 * contact matching on email then phone, create the rest), "update" (update matches only).
 * When omitted, duplicates are skipped (the quick-import behaviour).
 *
 * The run is a Bulk Action (src/lib/bulkActions.js): its record is written before the first contact, its counters
 * (created / updated / duplicates / failed) as it goes, and every row it could not import is listed with its line and
 * the reason. Rows may carry `_row` (their line in the file); `invalidRows` are rows the caller already rejected
 * ([{ row, label, reason }]) - they count as failed. Rows may also carry `_warnings` (values that didn't fit their
 * field and were left out, from contactImportModel): once such a row is saved each one is listed with outcome
 * "warning" and the row counts in stats.warnings.
 *
 * Large imports (75,000+ rows): duplicates are looked up by the file's own emails / phones, contacts are saved 200 per
 * batched write, the tab stays usable and warns before it is closed, a lost connection is waited out. An import that
 * still dies can be run again with the same file: rows already imported are matched (email, phone, Contact ID, or the
 * row's own id: stampImportIds) and skipped or updated, never added twice.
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
  currentUserName,
  currentUserEmail,
  selectedObjects = ["contacts"],
  deduplicationSettings,
  onComplete
}) {
  if (!contactsToImport || contactsToImport.length === 0) {
    toast.error("No valid records found to import");
    return null;
  }

  const displayName = fileName || file?.name || "contacts-import.csv";
  // Every row becomes a new contact: nothing to match.
  const everyRowNew = importMode === "create_all"
    || (deduplicationSettings?.allow_duplicates === true && importMode !== "create_update" && importMode !== "update");
  const startedAt = new Date().toISOString();

  let resolvedUserName = currentUserName;
  let resolvedUserEmail = currentUserEmail;
  if (!resolvedUserName) {
    try {
      const u = auth.currentUser;
      if (u) {
        resolvedUserName = u.displayName || (u.email ? u.email.split("@")[0] : "User");
        resolvedUserEmail = u.email || "";
      }
    } catch {
      resolvedUserName = "User";
    }
  }

  // Rows that can't be imported (empty, bad email / phone) are reported with their line, never written.
  const valid = [];
  const rejected = (invalidRows || []).map((r) => ({ ...r, outcome: "failed" }));
  const totalRows = contactsToImport.length + rejected.length;

  currentImportJob = {
    id: Date.now(),
    fileName: displayName,
    total: contactsToImport.length,
    done: 0,
    progress: 0,
    status: "importing",
    phase: "preparing",
    checked: 0,
    error: null,
    result: null
  };
  currentTracker = null;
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
  await eachInSlices(contactsToImport, (raw, i) => {
    const one = splitImportRows([Number.isFinite(raw?._row) ? raw : { ...raw, _row: i + 2 }]);
    valid.push(...one.valid);
    rejected.push(...one.invalid);
  });
  const rows = valid.map((v) => v.row);
  const lines = valid.map((v) => v.line);
  updateJob({ total: rows.length }, { now: true });

  toast.info(`Import started in background for ${rows.length.toLocaleString("en-US")} contacts. You can keep working; keep this tab open.`, {
    duration: 4000
  });

  // The Bulk Actions record exists before the first contact is written (the tab and the tray show it right away).
  const tracker = await startBrowserBulkAction({
    accountId,
    type: "contacts_import",
    title: `Import ${displayName}`,
    total: totalRows,
    fileName: displayName,
    cancellable: true,
    extraStats: { created: 0, updated: 0, duplicates: 0 },
    params: {
      file_name: displayName,
      mode: everyRowNew ? "create_all" : importMode || "create",
      tags: addTags && Array.isArray(selectedTags) ? selectedTags.slice(0, 20) : [],
      workflow_id: addToWorkflow ? selectedWorkflowId || null : null,
      smart_list: createSmartList ? smartListName.trim() || null : null
    }
  });
  tracker.addErrors(rejected);
  tracker.progress(importStats({ invalid: rejected.length }));
  if (currentImportJob?.id === jobId) currentTracker = tracker;
  updateJob({ bulkActionId: tracker.id }, { now: true });
  const heartbeat = setInterval(() => tracker.progress({}), HEARTBEAT_MS);
  const shouldStop = () => tracker.cancelRequested;
  let counts = null; // what is saved so far
  try {
    // 1. The chosen tags, and the tag that defines the import's smart list
    const smartListImportTag =
      createSmartList && smartListName.trim()
        ? `import_${smartListName.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_")}`
        : null;
    const extraTags = [...(addTags && Array.isArray(selectedTags) ? selectedTags : []), ...(smartListImportTag ? [smartListImportTag] : [])];
    if (extraTags.length > 0) {
      await eachInSlices(rows, (c) => {
        c.tags = Array.from(new Set([...(c.tags || []), ...extraTags]));
      });
    }

    // 2. Contact owner: a CSV holds an email or a name; store the team member's uid when it resolves.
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

    // 3. Existing contacts for duplicate matching
    let existing = [];
    let stoppedChecking = false;
    if (accountId && !everyRowNew) {
      stampImportIds(rows, lines, { accountId, fileName: displayName });
      updateJob({ phase: "checking", checked: 0 }, { now: true });
      try {
        ({ existing, stopped: stoppedChecking } = await existingContactsFor(rows, {
          accountId,
          mode: importMode || undefined,
          shouldStop,
          onProgress: (checked) => updateJob({ checked })
        }));
      } catch (e) {
        // Importing without the check would add every contact a second time.
        console.warn("Could not check the file for duplicates:", e);
        throw Object.assign(new Error(`The file could not be checked for duplicates (${isTransientError(e) ? "connection lost" : e?.message || "unknown error"}), so nothing was imported. Try again.`), { cause: e });
      }
    }
    updateJob({ phase: "saving" }, { now: true });

    // 4. Batch import with live progress updates
    const {
      imported,
      updated = 0,
      errors,
      skippedDuplicates: skippedDup = 0,
      skippedNoMatch = 0,
      createdIds,
      updatedIds = [],
      failures = [],
      skips = [],
      written = [],
      stopped = false,
      interrupted = null
    } = stoppedChecking ? { imported: 0, errors: 0, createdIds: [], stopped: true } : await batchImportContacts(
      rows,
      (done, total, saved) => {
        updateJob({ done, total, progress: Math.min(100, Math.round((done / Math.max(total, 1)) * 100)) });
        if (saved) {
          counts = saved;
          tracker.progress(importStats({ invalid: rejected.length, ...saved }));
        }
      },
      existing,
      deduplicationSettings || null,
      { fileName: displayName, mode: importMode || undefined, shouldStop }
    );
    existing = null;
    updateJob({ phase: "finishing" }, { now: true });
    forgetContactCount(accountId);
    const skippedDuplicates = skippedDup + skippedNoMatch;
    // Saved rows with a value left out (not a date, not one of the dropdown's options, ...): listed, not failed.
    const warnedRows = Array.from(new Set(written)).filter((i) => valid[i]?.warnings?.length).sort((a, b) => a - b);
    tracker.addErrors([
      ...failures.map((f) => ({ row: lines[f.index], label: rowLabel(rows[f.index]), reason: f.reason, outcome: "failed" })),
      ...warnedRows.flatMap((i) => valid[i].warnings.map((reason) => ({ row: lines[i], label: rowLabel(rows[i]), reason, outcome: "warning" }))),
      ...skips.map((s) => ({ row: lines[s.index], label: rowLabel(rows[s.index]), reason: SKIP_REASON[s.reason] || "Skipped", outcome: "skipped" }))
    ]);
    const finalStats = importStats({ invalid: rejected.length, imported, updated, errors, skippedDuplicates: skippedDup, skippedNoMatch, warnings: warnedRows.length });

    if (interrupted) {
      counts = { imported, updated, errors, skippedDuplicates: skippedDup, skippedNoMatch };
      throw Object.assign(new Error("The connection was lost and did not come back"), { cause: interrupted });
    }

    const completedAt = new Date().toISOString();
    const isSuccess = imported > 0 || updated > 0 || (skippedDuplicates > 0 && errors === 0);

    // 5. Create SmartList in Firestore if configured
    let createdSmartListDoc = null;
    if (createSmartList && smartListName.trim() && accountId) {
      try {
        createdSmartListDoc = await addDoc(collection(db, "SmartList"), {
          name: smartListName.trim(),
          sub_account_id: accountId,
          status: "all",
          tag: smartListImportTag,
          // The tag alone defines a large import's list: so many ids would not fit (a document holds 1 MiB).
          ...(rows.length <= SMART_LIST_MAX_IDS ? { contact_ids: createdIds || [] } : {}),
          import_file: displayName,
          created_at: completedAt,
          updated_at: completedAt
        });
      } catch (sErr) {
        console.warn("Failed to create SmartList:", sErr);
      }
    }

    // 6. Workflow enrollment: the real enrollment callable (same path as "Add to workflow" in the
    //    contact list), for every contact created or updated by this import.
    let workflowEnrolledCount = 0;
    let workflowEnrollError = null;
    const toEnroll = Array.from(new Set([...(createdIds || []), ...(updatedIds || [])]));
    if (addToWorkflow && selectedWorkflowId && toEnroll.length > 0 && accountId) {
      for (let i = 0; i < toEnroll.length; i += ENROLL_CHUNK) {
        try {
          const res = await enrollContactsInWorkflow({
            accountId,
            automationId: selectedWorkflowId,
            contactIds: toEnroll.slice(i, i + ENROLL_CHUNK),
            source: "import"
          });
          workflowEnrolledCount += Number(res?.enrolled) || 0;
        } catch (wErr) {
          console.warn("Workflow enrollment after import failed:", wErr);
          workflowEnrollError = wErr?.message || "Workflow enrollment failed";
          break;
        }
      }
      if (workflowEnrollError) {
        toast.error(`Contacts imported, but adding them to the workflow failed: ${workflowEnrollError}`);
      }
    }

    // 7. Bulk Actions record: final counters and status (the server writes the audit-log entry).
    const bulkStatus = await tracker.finish({
      stats: { ...finalStats, ...(addToWorkflow && selectedWorkflowId ? { enrolled: workflowEnrolledCount } : {}) },
      cancelled: stopped,
      lastError: workflowEnrollError ? `Imported, but adding the contacts to the workflow failed: ${workflowEnrollError}` : null
    });

    // 8. Activity logging
    if (accountId) {
      try {
        await addDoc(collection(db, "Activity"), {
          sub_account_id: accountId,
          type: "import",
          action: "contact_import",
          source: "File",
          fileName: displayName,
          importedBy: resolvedUserName || "User",
          importedByEmail: resolvedUserEmail || "",
          status: isSuccess ? "completed" : "failed",
          objects: selectedObjects.map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join(", "),
          records: imported,
          updated,
          errors: errors,
          skipped: skippedDuplicates || 0,
          smartListCreated: Boolean(createdSmartListDoc),
          smartListName: createSmartList ? smartListName.trim() : null,
          workflowEnrolled: Boolean(addToWorkflow && selectedWorkflowId),
          workflowId: addToWorkflow ? selectedWorkflowId : null,
          workflowEnrolledCount,
          workflowEnrollError,
          tagsAdded: addTags ? selectedTags : [],
          startedAt,
          completedAt,
          created_date: completedAt
        });
      } catch (e) {
        console.warn("Could not log import activity:", e);
      }
    }

    const completedResult = {
      imported,
      updated,
      errors,
      skippedDuplicates,
      skippedNoMatch,
      createdIds,
      updatedIds,
      workflowEnrolledCount,
      invalid: rejected.length,
      warnings: warnedRows.length,
      cancelled: stopped,
      bulkActionId: tracker.id,
      bulkStatus,
      total: totalRows,
      fileName: displayName,
      smartListName: createSmartList ? smartListName.trim() : null
    };

    updateJob({ done: rows.length, progress: 100, status: "completed", phase: null, result: completedResult }, { now: true });

    // Trigger CRM-wide contact update event so any active contact table refreshes
    window.dispatchEvent(new CustomEvent("crm-contacts-updated", { detail: completedResult }));

    try {
      onComplete?.(completedResult);
    } catch (cbErr) {
      console.warn("onComplete callback error:", cbErr);
    }

    const failedRows = errors + rejected.length;
    const leftOut = warnedRows.length ? `, ${warnedRows.length} with a value left out` : "";
    (failedRows || warnedRows.length ? toast.warning : toast.success)(
      `${stopped ? "Import cancelled" : "Import complete"}: ${imported} contacts imported${updated ? `, ${updated} updated` : ""}${skippedDuplicates ? `, ${skippedDuplicates} skipped` : ""}${leftOut}${failedRows ? `, ${failedRows} failed` : ""}${failedRows || leftOut ? " (see Bulk Actions for the rows and reasons)" : ""}`,
      { duration: 6000 }
    );

    return completedResult;
  } catch (err) {
    console.error("Background import failed:", err);
    const saved = (counts?.imported || 0) + (counts?.updated || 0);
    const why = err?.message || "Unknown error";
    const message = saved > 0
      ? `${why}. ${saved.toLocaleString("en-US")} of ${totalRows.toLocaleString("en-US")} rows were imported and stay.${everyRowNew ? "" : ` ${RUN_AGAIN}`}`
      : why;
    updateJob({ status: "error", phase: null, error: message }, { now: true });
    toast.error(`Import stopped: ${message}`, { duration: 12000 });
    if (saved > 0) window.dispatchEvent(new CustomEvent("crm-contacts-updated", { detail: { bulkActionId: tracker.id } }));
    await tracker.fail(new Error(message), counts ? importStats({ invalid: rejected.length, ...counts }) : {});
    return null;
  } finally {
    clearInterval(heartbeat);
    forgetContactCount(accountId);
    releaseTab();
    if (currentTracker === tracker) currentTracker = null;
  }
}
