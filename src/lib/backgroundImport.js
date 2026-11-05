import { useState, useEffect } from "react";
import { collection, addDoc, query, where, getDocs } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, auth, functions } from "@/lib/firebase";
import { toast } from "sonner";
import { batchImportContacts } from "@/utils/csvHelper";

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
 */
export async function runBackgroundImport({
  contactsToImport = [],
  accountId,
  file,
  fileName,
  importMode = "create_update",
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

  currentImportJob = {
    id: Date.now(),
    fileName: displayName,
    total: contactsToImport.length,
    done: 0,
    progress: 0,
    status: "importing",
    error: null,
    result: null
  };
  notifySubscribers();

  toast.info(`Import started in background for ${contactsToImport.length} contacts. You can continue working.`, {
    duration: 4000
  });

  try {
    // 1. Add tags if option was enabled
    if (addTags && Array.isArray(selectedTags) && selectedTags.length > 0) {
      contactsToImport.forEach((c) => {
        c.tags = Array.from(new Set([...(c.tags || []), ...selectedTags]));
      });
    }

    // 2. Attach smart list tag if option was enabled
    const smartListImportTag =
      createSmartList && smartListName.trim()
        ? `import_${smartListName.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_")}`
        : null;

    if (smartListImportTag) {
      contactsToImport.forEach((c) => {
        c.tags = Array.from(new Set([...(c.tags || []), smartListImportTag]));
      });
    }

    // 3. Load existing contacts for deduplication if needed
    let existing = [];
    if (importMode !== "create" && accountId) {
      try {
        const q = query(collection(db, "Contact"), where("sub_account_id", "==", accountId));
        const snap = await getDocs(q);
        existing = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      } catch (e) {
        console.warn("Could not load existing contacts for dedup:", e);
      }
    }

    // 4. Batch import with live progress updates
    const { imported, errors, skippedDuplicates, createdIds } = await batchImportContacts(
      contactsToImport,
      (done, total) => {
        if (currentImportJob && currentImportJob.status === "importing") {
          currentImportJob = {
            ...currentImportJob,
            done,
            total,
            progress: Math.min(100, Math.round((done / Math.max(total, 1)) * 100))
          };
          notifySubscribers();
        }
      },
      existing,
      deduplicationSettings || {
        allow_duplicates: importMode === "create",
        deduplicate_by: "email"
      },
      { fileName: displayName }
    );

    const completedAt = new Date().toISOString();
    const isSuccess = imported > 0 || (skippedDuplicates > 0 && errors === 0);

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

    // 6. Workflow trigger enrollment
    let workflowEnrolledCount = 0;
    if (addToWorkflow && selectedWorkflowId && createdIds?.length > 0 && accountId && functions) {
      try {
        const enrollBatch = createdIds.slice(0, 50);
        const enrollPromises = enrollBatch.map(async (cid) => {
          try {
            await httpsCallable(functions, "testWorkflow")({
              accountId,
              automationId: selectedWorkflowId,
              contactId: cid
            });
            return true;
          } catch (wErr) {
            console.warn(`Could not trigger workflow for ${cid}:`, wErr);
            return false;
          }
        });
        const res = await Promise.allSettled(enrollPromises);
        workflowEnrolledCount = res.filter((r) => r.status === "fulfilled" && r.value).length;
      } catch (wErr) {
        console.warn("Workflow triggering error:", wErr);
      }
    }

    // 7. Activity & BulkAction logging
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
          errors: errors,
          skipped: skippedDuplicates || 0,
          smartListCreated: Boolean(createdSmartListDoc),
          smartListName: createSmartList ? smartListName.trim() : null,
          workflowEnrolled: Boolean(addToWorkflow && selectedWorkflowId),
          workflowId: addToWorkflow ? selectedWorkflowId : null,
          workflowEnrolledCount,
          tagsAdded: addTags ? selectedTags : [],
          startedAt,
          completedAt,
          created_date: completedAt
        });

        await addDoc(collection(db, "BulkAction"), {
          sub_account_id: accountId,
          action_name: displayName,
          operation: "Import",
          type: "import",
          channel: "import",
          status: isSuccess ? "completed" : "failed",
          created_by: resolvedUserName || "User",
          created_at: startedAt,
          completed_at: completedAt,
          file_name: displayName,
          stats: {
            total: contactsToImport.length,
            eligible: contactsToImport.length,
            sent: imported,
            delivered: imported,
            failed: errors || 0,
            skipped: skippedDuplicates || 0
          }
        });
      } catch (e) {
        console.warn("Could not log import activity:", e);
      }
    }

    const completedResult = {
      imported,
      errors,
      skippedDuplicates,
      createdIds,
      total: contactsToImport.length,
      fileName: displayName,
      smartListName: createSmartList ? smartListName.trim() : null
    };

    currentImportJob = {
      ...currentImportJob,
      done: contactsToImport.length,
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

    toast.success(
      `Import complete! ${imported} contacts imported${skippedDuplicates ? `, ${skippedDuplicates} skipped` : ""}${errors ? `, ${errors} errors` : ""}`,
      { duration: 6000 }
    );

    return completedResult;
  } catch (err) {
    console.error("Background import failed:", err);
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
