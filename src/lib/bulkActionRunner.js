import { useEffect, useRef } from "react";
import { collection, query, where, onSnapshot, doc, updateDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { sendSmsMessage } from "@/lib/smsService";
import { renderTemplate } from "@/lib/templateRender";
import { toast } from "sonner";

/**
 * Executes the next batch or remaining contacts for a given BulkAction document
 */
export async function executeBulkActionBatchClient(action, onProgress) {
  if (!action || !action.id) return { success: false, reason: "invalid_action" };

  // Fetch freshest data from Firestore to prevent race conditions
  const snap = await getDoc(doc(db, "BulkAction", action.id));
  if (!snap.exists()) return { success: false, reason: "not_found" };
  const data = { id: snap.id, ...snap.data() };

  if (data.status === "completed" || data.status === "cancelled" || data.status === "paused") {
    return { success: false, reason: `Action is ${data.status}` };
  }

  const {
    sub_account_id,
    mode,
    sender_number,
    message_body,
    target_contacts = [],
    drip_config,
    stats = { sent: 0, failed: 0 },
  } = data;

  if (!target_contacts || target_contacts.length === 0) {
    await updateDoc(doc(db, "BulkAction", action.id), {
      status: "completed",
      completed_at: new Date().toISOString(),
    });
    return { success: true, completed: true };
  }

  // 1. SCHEDULED ACTION EXECUTION
  if (mode === "scheduled") {
    const startIndex = (stats.sent || 0) + (stats.failed || 0);
    const remaining = target_contacts.slice(startIndex);
    let sent = stats.sent || 0;
    let failed = stats.failed || 0;

    for (let i = 0; i < remaining.length; i++) {
      const c = remaining[i];
      onProgress?.({ current: i + 1, total: remaining.length });

      if (!c.phone) {
        failed++;
        continue;
      }

      const personalized = renderTemplate(message_body, c).trim();
      try {
        await sendSmsMessage({
          accountId: sub_account_id,
          to: c.phone,
          from: sender_number || undefined,
          message: personalized,
          contactId: c.id,
        });
        sent++;
      } catch (err) {
        console.error(`Scheduled bulk SMS failed for ${c.phone}:`, err);
        failed++;
      }
    }

    const isAllFailed = failed === target_contacts.length;
    await updateDoc(doc(db, "BulkAction", action.id), {
      status: isAllFailed ? "failed" : "completed",
      completed_at: new Date().toISOString(),
      stats: { sent, failed },
    });

    return { success: true, mode: "scheduled", sent, failed, completed: true };
  }

  // 2. DRIP ACTION EXECUTION
  if (mode === "drip") {
    const batchSize = Math.max(1, parseInt(drip_config?.batchQuantity) || 10);
    const repeatAfter = Math.max(1, parseInt(drip_config?.repeatAfter) || 5);
    const repeatUnit = drip_config?.repeatUnit || "minutes";

    let intervalMs = repeatAfter * 60 * 1000;
    if (repeatUnit === "hours") intervalMs = repeatAfter * 3600 * 1000;
    if (repeatUnit === "days") intervalMs = repeatAfter * 86400 * 1000;

    const processedCount = drip_config?.processedCount ?? ((stats.sent || 0) + (stats.failed || 0));
    const batch = target_contacts.slice(processedCount, processedCount + batchSize);

    if (batch.length === 0 || processedCount >= target_contacts.length) {
      await updateDoc(doc(db, "BulkAction", action.id), {
        status: "completed",
        completed_at: new Date().toISOString(),
      });
      return { success: true, mode: "drip", completed: true };
    }

    let sent = stats.sent || 0;
    let failed = stats.failed || 0;

    for (let i = 0; i < batch.length; i++) {
      const c = batch[i];
      onProgress?.({ current: i + 1, total: batch.length });

      if (!c.phone) {
        failed++;
        continue;
      }

      const personalized = renderTemplate(message_body, c).trim();
      try {
        await sendSmsMessage({
          accountId: sub_account_id,
          to: c.phone,
          from: sender_number || undefined,
          message: personalized,
          contactId: c.id,
        });
        sent++;
      } catch (err) {
        console.error(`Drip SMS failed for ${c.phone}:`, err);
        failed++;
      }
    }

    const newProcessed = processedCount + batch.length;
    const isAllDone = newProcessed >= target_contacts.length;
    const nextRunAt = new Date(Date.now() + intervalMs).toISOString();
    const currentBatch = (drip_config?.currentBatch || 1) + 1;

    await updateDoc(doc(db, "BulkAction", action.id), {
      status: isAllDone ? "completed" : "in_progress",
      completed_at: isAllDone ? new Date().toISOString() : null,
      next_run_at: isAllDone ? null : nextRunAt,
      stats: { sent, failed },
      drip_config: {
        ...(drip_config || {}),
        currentBatch,
        processedCount: newProcessed,
        nextRunAt: isAllDone ? null : nextRunAt,
      },
    });

    return {
      success: true,
      mode: "drip",
      sentInBatch: batch.length,
      totalProcessed: newProcessed,
      completed: isAllDone,
      nextRunAt: isAllDone ? null : nextRunAt,
    };
  }

  return { success: false, reason: "unknown_mode" };
}

/**
 * Status toggle helpers
 */
export async function pauseBulkAction(actionId) {
  await updateDoc(doc(db, "BulkAction", actionId), {
    status: "paused",
    updated_at: new Date().toISOString(),
  });
  toast.info("Bulk action paused");
}

export async function resumeBulkAction(actionId, intervalMs = 60000) {
  const nextRunAt = new Date(Date.now() + intervalMs).toISOString();
  await updateDoc(doc(db, "BulkAction", actionId), {
    status: "in_progress",
    next_run_at: nextRunAt,
    updated_at: new Date().toISOString(),
  });
  toast.success("Bulk action resumed");
}

export async function cancelBulkAction(actionId) {
  await updateDoc(doc(db, "BulkAction", actionId), {
    status: "cancelled",
    completed_at: new Date().toISOString(),
  });
  toast.info("Bulk action cancelled");
}

/**
 * React hook that polls and auto-dispatches due Scheduled and Drip bulk actions
 */
export function useBulkActionScheduler(accountId) {
  const actionsRef = useRef([]);
  const executingRef = useRef(new Set());

  useEffect(() => {
    if (!accountId) return;

    // Listen for scheduled or in_progress actions for this subaccount
    const q = query(
      collection(db, "BulkAction"),
      where("sub_account_id", "==", accountId)
    );

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const activeActions = snapshot.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter(
            (a) =>
              (a.mode === "scheduled" && a.status === "scheduled") ||
              (a.mode === "drip" && a.status === "in_progress")
          );
        actionsRef.current = activeActions;
      },
      (err) => {
        console.warn("BulkAction scheduler listener warning:", err);
      }
    );

    // Periodic check every 15 seconds to dispatch due actions
    const timer = setInterval(async () => {
      const now = Date.now();
      const currentList = actionsRef.current || [];

      for (const action of currentList) {
        if (executingRef.current.has(action.id)) continue;

        // Check if Scheduled Action is due
        if (action.mode === "scheduled" && action.status === "scheduled" && action.scheduled_at) {
          const schedTime = new Date(action.scheduled_at).getTime();
          if (schedTime <= now) {
            executingRef.current.add(action.id);
            try {
              console.log(`[Scheduler] Auto-executing scheduled action: ${action.id}`);
              toast.info(`Executing scheduled broadcast: "${action.action_name || action.name}"`);
              const res = await executeBulkActionBatchClient(action);
              if (res.completed) {
                toast.success(`Scheduled broadcast completed! (${res.sent || 0} sent)`);
              }
            } catch (err) {
              console.error(`[Scheduler] Error executing scheduled action ${action.id}:`, err);
            } finally {
              executingRef.current.delete(action.id);
            }
          }
        }

        // Check if Drip Action next batch is due
        if (action.mode === "drip" && action.status === "in_progress") {
          const nextRun = action.next_run_at || action.drip_config?.nextRunAt;
          if (nextRun) {
            const nextTime = new Date(nextRun).getTime();
            if (nextTime <= now) {
              executingRef.current.add(action.id);
              try {
                console.log(`[Scheduler] Auto-executing next drip batch for: ${action.id}`);
                const res = await executeBulkActionBatchClient(action);
                if (res.completed) {
                  toast.success(`Drip campaign completed! All batches sent.`);
                } else {
                  toast.info(`Drip batch sent (${res.sentInBatch} messages).`);
                }
              } catch (err) {
                console.error(`[Scheduler] Error executing drip batch ${action.id}:`, err);
              } finally {
                executingRef.current.delete(action.id);
              }
            }
          }
        }
      }
    }, 15000);

    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, [accountId]);
}
