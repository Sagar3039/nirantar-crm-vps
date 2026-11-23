import { useState, useEffect } from "react";
import { collection, addDoc, query, where, getDocs } from "firebase/firestore";
import { db, auth } from "@/lib/firebase";
import { toast } from "sonner";
import { batchImportContacts } from "@/utils/csvHelper";
import { enrollContactsInWorkflow } from "@/lib/workflowEnrollApi";
import { listAssignees } from "@/lib/crmApi";
import { assigneeUid } from "@/lib/assignees";
import { startBrowserBulkAction } from "@/lib/bulkActions";
import { importStats, rowLabel, splitImportRows } from "@/lib/bulkActionModel";

const SKIP_REASON = {
  duplicate: "Duplicate of an existing contact (same email or phone) - skipped",
  no_match: "No existing contact with this email or phone to update - skipped",
};

/** enrollContactsInWorkflow accepts at most this many contacts per call (MAX_BULK_ENROLL). */
const ENROLL_CHUNK = 500;

let currentImportJob = null;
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
  const { valid, invalid } = splitImportRows(contactsToImport);
  const rejected = [...(invalidRows || []).map((r) => ({ ...r, outcome: "failed" })), ...invalid];
  const rows = valid.map((v) => v.row);
  const lines = valid.map((v) => v.line);
  const totalRows = contactsToImport.length + (invalidRows || []).length;

  currentImportJob = {
    id: Date.now(),
    fileName: displayName,
    total: rows.length,
    done: 0,
    progress: 0,
    status: "importing",
    error: null,
    result: null
  };
  notifySubscribers();

  toast.info(`Import started in background for ${rows.length} contacts. You can continue working.`, {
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
      mode: importMode || "create",
      tags: addTags && Array.isArray(selectedTags) ? selectedTags.slice(0, 20) : [],
      workflow_id: addToWorkflow ? selectedWorkflowId || null : null,
      smart_list: createSmartList ? smartListName.trim() || null : null
    }
  });
  tracker.addErrors(rejected);
  tracker.progress(importStats({ invalid: rejected.length }));
  if (currentImportJob) currentImportJob = { ...currentImportJob, bulkActionId: tracker.id };

  try {
    // 1. Add tags if option was enabled
    if (addTags && Array.isArray(selectedTags) && selectedTags.length > 0) {
      rows.forEach((c) => {
        c.tags = Array.from(new Set([...(c.tags || []), ...selectedTags]));
      });
    }

    // 2. Attach smart list tag if option was enabled
    const smartListImportTag =
      createSmartList && smartListName.trim()
        ? `import_${smartListName.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_")}`
        : null;

    if (smartListImportTag) {
      rows.forEach((c) => {
        c.tags = Array.from(new Set([...(c.tags || []), smartListImportTag]));
      });
    }

    // 2b. Contact owner: a CSV holds an email or a name; store the team member's uid when it resolves.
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

    // 3. Load existing contacts for duplicate matching (every mode needs them)
    let existing = [];
    if (accountId) {
      try {
        const q = query(collection(db, "Contact"), where("sub_account_id", "==", accountId));
        const snap = await getDocs(q);
        existing = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      } catch (e) {
        console.warn("Could not load existing contacts for dedup:", e);
      }
    }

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
      stopped = false
    } = await batchImportContacts(
      rows,
      (done, total, counts) => {
        if (currentImportJob && currentImportJob.status === "importing") {
          currentImportJob = {
            ...currentImportJob,
            done,
            total,
            progress: Math.min(100, Math.round((done / Math.max(total, 1)) * 100))
          };
          notifySubscribers();
        }
        if (counts) tracker.progress(importStats({ invalid: rejected.length, ...counts }));
      },
      existing,
      deduplicationSettings || null,
      { fileName: displayName, mode: importMode || undefined, shouldStop: () => tracker.cancelRequested }
    );
    const skippedDuplicates = skippedDup + skippedNoMatch;
    // Saved rows with a value left out (not a date, not one of the dropdown's options, ...): listed, not failed.
    const warnedRows = Array.from(new Set(written)).filter((i) => valid[i]?.warnings?.length).sort((a, b) => a - b);
    tracker.addErrors([
      ...failures.map((f) => ({ row: lines[f.index], label: rowLabel(rows[f.index]), reason: f.reason, outcome: "failed" })),
      ...warnedRows.flatMap((i) => valid[i].warnings.map((reason) => ({ row: lines[i], label: rowLabel(rows[i]), reason, outcome: "warning" }))),
      ...skips.map((s) => ({ row: lines[s.index], label: rowLabel(rows[s.index]), reason: SKIP_REASON[s.reason] || "Skipped", outcome: "skipped" }))
    ]);
    const finalStats = importStats({ invalid: rejected.length, imported, updated, errors, skippedDuplicates: skippedDup, skippedNoMatch, warnings: warnedRows.length });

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
          contact_ids: createdIds || [],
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

    currentImportJob = {
      ...currentImportJob,
      done: rows.length,
      progress: 100,
      status: "completed",
      result: completedResult
    };
    notifySubscribers();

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
    await tracker.fail(err);
    currentImportJob = {
      ...currentImportJob,
      status: "error",
      error: err?.message || "Import failed"
    };
    notifySubscribers();
    toast.error(`Import failed: ${err.message || "Unknown error"}`);
    throw err;
  }
}
