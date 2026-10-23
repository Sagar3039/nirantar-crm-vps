/**
 * Bulk Actions Engine (Cloud Functions)
 * Handles:
 *  1. Scheduled Bulk SMS execution when scheduled_at <= now
 *  2. Drip Delivery Execution (batch quantity, interval delay between batches)
 *  3. On-demand execution & status updates (run now, pause, resume, cancel)
 */

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { requireAccountAccess, requireActiveUser } = require("./lib/guard");
const { db } = require("./lib/admin");
const { deliverSms } = require("./twilioMessaging");
const { renderTemplate } = require("./lib/templateRender");

async function processBulkActionDocument(actionId, action) {
  if (!action) {
    const snap = await db.collection("BulkAction").doc(actionId).get();
    if (!snap.exists) return { success: false, reason: "not_found" };
    action = { id: snap.id, ...snap.data() };
  }

  const {
    sub_account_id,
    mode,
    status,
    sender_number,
    message_body,
    target_contacts = [],
    drip_config,
    stats = { sent: 0, failed: 0 },
  } = action;

  if (status === "completed" || status === "cancelled" || status === "paused") {
    return { success: false, reason: `Action is already ${status}` };
  }

  // 1. SCHEDULED MODE
  if (mode === "scheduled") {
    const startIndex = (stats.sent || 0) + (stats.failed || 0);
    const remaining = target_contacts.slice(startIndex);
    let sent = stats.sent || 0;
    let failed = stats.failed || 0;

    for (const c of remaining) {
      const phone = c.phone;
      if (!phone) {
        failed++;
        continue;
      }
      const renderedMsg = renderTemplate(message_body, c).trim();
      try {
        const { sid, formattedTo, isWhatsApp } = await deliverSms(sub_account_id, {
          to: phone,
          from: sender_number || undefined,
          message: renderedMsg,
        });

        await db.collection("Activity").add({
          type: isWhatsApp ? "whatsapp" : "sms",
          title: `${isWhatsApp ? "WhatsApp" : "SMS"} Sent to ${formattedTo.replace("whatsapp:", "")}`,
          description: renderedMsg,
          contact_id: c.id || null,
          contact_name: c.name || `${c.first_name || ""} ${c.last_name || ""}`.trim() || formattedTo,
          sub_account_id,
          owner_email: "",
          owner_name: action.action_name || "Bulk SMS (Scheduled)",
          sender_id: null,
          sender_name: "Bulk SMS",
          sender_email: "",
          status: "sent",
          provider_sid: sid,
          direction: "outbound",
          created_date: new Date().toISOString(),
        });
        sent++;
      } catch (err) {
        console.error(`Scheduled Bulk SMS failed for ${phone}:`, err.message);
        failed++;
      }
    }

    await db.collection("BulkAction").doc(actionId).update({
      status: failed === target_contacts.length ? "failed" : "completed",
      completed_at: new Date().toISOString(),
      stats: { sent, failed },
    });

    return { success: true, mode: "scheduled", sent, failed, completed: true };
  }

  // 2. DRIP MODE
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
      await db.collection("BulkAction").doc(actionId).update({
        status: "completed",
        completed_at: new Date().toISOString(),
      });
      return { success: true, mode: "drip", completed: true };
    }

    let sent = stats.sent || 0;
    let failed = stats.failed || 0;

    for (const c of batch) {
      const phone = c.phone;
      if (!phone) {
        failed++;
        continue;
      }
      const renderedMsg = renderTemplate(message_body, c).trim();
      try {
        const { sid, formattedTo, isWhatsApp } = await deliverSms(sub_account_id, {
          to: phone,
          from: sender_number || undefined,
          message: renderedMsg,
        });

        await db.collection("Activity").add({
          type: isWhatsApp ? "whatsapp" : "sms",
          title: `${isWhatsApp ? "WhatsApp" : "SMS"} Sent to ${formattedTo.replace("whatsapp:", "")}`,
          description: renderedMsg,
          contact_id: c.id || null,
          contact_name: c.name || `${c.first_name || ""} ${c.last_name || ""}`.trim() || formattedTo,
          sub_account_id,
          owner_email: "",
          owner_name: action.action_name || "Bulk SMS (Drip)",
          sender_id: null,
          sender_name: "Bulk SMS",
          sender_email: "",
          status: "sent",
          provider_sid: sid,
          direction: "outbound",
          created_date: new Date().toISOString(),
        });
        sent++;
      } catch (err) {
        console.error(`Drip SMS failed for ${phone}:`, err.message);
        failed++;
      }
    }

    const newProcessed = processedCount + batch.length;
    const isAllDone = newProcessed >= target_contacts.length;
    const nextRunAt = new Date(Date.now() + intervalMs).toISOString();
    const currentBatch = (drip_config?.currentBatch || 1) + 1;

    await db.collection("BulkAction").doc(actionId).update({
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
 * Callable endpoint to execute or fast-forward a bulk action immediately
 */
const executeBulkAction = onCall(async (request) => {
  const user = await requireActiveUser(request);
  const actionId = request.data?.actionId;
  if (!actionId) throw new HttpsError("invalid-argument", "actionId is required");

  const snap = await db.collection("BulkAction").doc(actionId).get();
  if (!snap.exists) throw new HttpsError("not-found", "BulkAction not found");

  const action = { id: snap.id, ...snap.data() };
  await requireAccountAccess(user, action.sub_account_id);

  const result = await processBulkActionDocument(actionId, action);
  return result;
});

/**
 * Callable endpoint to pause, resume, or cancel a bulk action
 */
const updateBulkActionStatus = onCall(async (request) => {
  const user = await requireActiveUser(request);
  const { actionId, newStatus } = request.data || {};
  if (!actionId || !newStatus) throw new HttpsError("invalid-argument", "actionId and newStatus are required");

  const snap = await db.collection("BulkAction").doc(actionId).get();
  if (!snap.exists) throw new HttpsError("not-found", "BulkAction not found");

  const action = snap.data();
  await requireAccountAccess(user, action.sub_account_id);

  const validStatuses = ["scheduled", "in_progress", "paused", "cancelled", "completed"];
  if (!validStatuses.includes(newStatus)) {
    throw new HttpsError("invalid-argument", `Invalid status: ${newStatus}`);
  }

  await db.collection("BulkAction").doc(actionId).update({
    status: newStatus,
    updated_at: new Date().toISOString(),
  });

  return { success: true, status: newStatus };
});

/**
 * Scheduled Cloud Function running every minute to process due scheduled and drip bulk actions
 */
const processDueBulkActionsSchedule = onSchedule(
  { schedule: "every 1 minutes", timeoutSeconds: 300, memory: "512MiB" },
  async () => {
    const nowIso = new Date().toISOString();

    // 1. Process due scheduled actions
    const schedSnap = await db
      .collection("BulkAction")
      .where("status", "==", "scheduled")
      .where("scheduled_at", "<=", nowIso)
      .limit(10)
      .get();

    for (const d of schedSnap.docs) {
      try {
        await processBulkActionDocument(d.id, { id: d.id, ...d.data() });
      } catch (err) {
        console.error(`[bulkActions] Error running scheduled action ${d.id}:`, err);
      }
    }

    // 2. Process due drip actions
    const dripSnap = await db
      .collection("BulkAction")
      .where("status", "==", "in_progress")
      .where("mode", "==", "drip")
      .where("next_run_at", "<=", nowIso)
      .limit(10)
      .get();

    for (const d of dripSnap.docs) {
      try {
        await processBulkActionDocument(d.id, { id: d.id, ...d.data() });
      } catch (err) {
        console.error(`[bulkActions] Error running drip action ${d.id}:`, err);
      }
    }
  }
);

module.exports = {
  executeBulkAction,
  updateBulkActionStatus,
  processDueBulkActionsSchedule,
  processBulkActionDocument,
};
