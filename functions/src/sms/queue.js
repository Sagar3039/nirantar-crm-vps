/**
 * Background work for India SMS (smsQueueDrain, every 5 minutes):
 *   1. Promotional messages queued outside 10:00-21:00 IST (sms/routing.js queueForWindow) are sent once the window is
 *      open. Right before sending, everything is checked again: MSG91 still set up, the contact has not turned on Do
 *      Not Disturb, the text still matches an approved template, the account is not locked. The message's Activity
 *      (provider_sid "dltq_<queue id>") then gets the MSG91 request ID and status "sent" - or "failed" with the reason.
 *      A message is never sent twice: an interrupted send ("sending" past its lease) is marked failed, not retried.
 *   2. Delivery reports that arrived before their Activity existed (sms/webhook.js) are copied onto it.
 */
const { db } = require("../lib/admin");
const { getPhoneSearchCandidates } = require("../lib/guard");
const { isChannelDnd } = require("../conversations/helpers");
const dlt = require("./dlt");
const store = require("./store");
const routing = require("./routing");
const { STATUS_RANK, isTerminal } = require("./msg91");
const { statusTimestamps } = require("../lib/messageStatus");

const LEASE_MS = 5 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const RECONCILE_GIVE_UP_MS = 2 * 24 * 60 * 60 * 1000;

/** The Activities a send created (matched by the provider id they were stored with), this sub-account's only. */
async function activitiesFor(accountId, providerSid) {
  const snap = await db.collection("Activity").where("provider_sid", "==", providerSid).limit(5).get();
  return snap.docs.filter((d) => d.data().sub_account_id === accountId);
}

/**
 * Applies a delivery status to the message's Activity (never moving it backwards) and to its bulk-send recipient row.
 * Returns true when an Activity was found.
 */
async function applyStatusToActivity(accountId, providerSid, status, { code = null, reason = null, at = null } = {}) {
  const docs = await activitiesFor(accountId, providerSid);
  if (!docs.length) return false;
  const nowIso = new Date().toISOString();
  for (const doc of docs) {
    const cur = doc.data();
    if (isTerminal(cur.status) || (STATUS_RANK[cur.status] ?? 0) > (STATUS_RANK[status] ?? 0)) continue;
    await doc.ref.set({
      status,
      // delivered_at / failed_at (first report only): when the report reached us, for Conversations "Message info"
      ...statusTimestamps(cur, status, at || nowIso),
      ...(code !== null && code !== undefined ? { error_code: String(code) } : {}),
      ...(reason ? { error_message: String(reason).slice(0, 300) } : {}),
      updated_date: nowIso,
    }, { merge: true });
    await require("../smsWebhooks").recordBulkDelivery(cur, status, code);
  }
  return true;
}

async function findContactByPhone(accountId, phone) {
  const candidates = getPhoneSearchCandidates(String(phone || ""));
  if (!candidates.length) return null;
  const snap = await db.collection("Contact").where("sub_account_id", "==", accountId).where("phone", "in", candidates.slice(0, 30)).limit(1).get();
  return snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
}

/** Claims one queued message (queued -> sending). Returns its data, or null when someone else has it / it is done. */
async function claim(ref, now) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const q = snap.data();
    if (q.status === "sending" && q.lease_until && q.lease_until < now.toISOString()) {
      tx.update(ref, { status: "failed", send_after: null, error: "The send was interrupted. It was not retried, so the contact never gets it twice.", updated_at: now.toISOString() });
      return { ...q, interrupted: true };
    }
    if (q.status !== "queued") return null;
    tx.update(ref, { status: "sending", lease_until: new Date(now.getTime() + LEASE_MS).toISOString(), attempts: (Number(q.attempts) || 0) + 1, updated_at: now.toISOString() });
    return { ...q, attempts: (Number(q.attempts) || 0) + 1 };
  });
}

/** Sends (or gives up on) one queued message. Returns "sent" | "failed" | "cancelled" | "requeued" | "skipped". */
async function processQueued(ref, now = routing.deps.now()) {
  const q = await claim(ref, now);
  if (!q) return "skipped";
  const accountId = q.sub_account_id;
  const placeholder = q.placeholder_sid || `dltq_${ref.id}`;
  const finish = async (status, reason) => {
    await ref.update({ status, send_after: null, error: reason, lease_until: null, updated_at: new Date().toISOString() });
    await applyStatusToActivity(accountId, placeholder, "failed", { reason });
    return status;
  };
  if (q.interrupted) {
    await applyStatusToActivity(accountId, placeholder, "failed", { reason: "The send was interrupted and was not retried." });
    return "failed";
  }

  if (!dlt.promotionalWindowOpen(now) && dlt.normalizeCategory(q.category) === "promotional") {
    await ref.update({ status: "queued", send_after: dlt.nextPromotionalWindowStart(now).toISOString(), lease_until: null, updated_at: now.toISOString() });
    return "requeued";
  }

  const config = await store.getProviderConfig(accountId);
  if (config?.provider !== "msg91" || !config.msg91_auth_key) {
    return finish("failed", "MSG91 is no longer set up for this sub-account, so the queued message was not sent.");
  }
  try {
    const contact = await findContactByPhone(accountId, q.to);
    if (contact && isChannelDnd(contact, "sms")) return finish("cancelled", "Not sent: the contact turned on Do Not Disturb for SMS before the message went out.");
  } catch (err) {
    console.warn("[smsQueue] DND lookup failed:", err?.message);
    return finish("failed", "Not sent: could not check the contact's Do Not Disturb setting.");
  }

  let plan;
  try {
    plan = await routing.planDltSend(accountId, q.body);
    await routing.deps.billing().checkCanSend(accountId, { service: "sms_outbound", account: "customer", units: routing.deps.smsSegments(plan.rendered) });
  } catch (err) {
    return finish("failed", err?.message || "Not sent.");
  }

  try {
    const res = await routing.sendPlannedNow(accountId, config, plan, q.to, { agencyId: config.agency_id || null });
    await ref.update({ status: "sent", send_after: null, lease_until: null, request_id: res.sid, sent_at: new Date().toISOString(), error: null, updated_at: new Date().toISOString() });
    const docs = await activitiesFor(accountId, placeholder);
    const sentIso = new Date().toISOString();
    for (const doc of docs) await doc.ref.set({ provider_sid: res.sid, status: "sent", sent_at: sentIso, queued_until: null, updated_date: sentIso }, { merge: true });
    return "sent";
  } catch (err) {
    const retry = err?.code === "unavailable" && q.attempts < MAX_ATTEMPTS;
    if (retry) {
      await ref.update({ status: "queued", send_after: new Date(now.getTime() + RETRY_MS).toISOString(), lease_until: null, last_error: err.message, updated_at: new Date().toISOString() });
      return "requeued";
    }
    return finish("failed", err?.message || "MSG91 did not send the message.");
  }
}

/** Copies delivery reports that arrived before their Activity existed onto it (or gives up after two days). */
async function reconcileReports(now = new Date(), limit = 100) {
  const snap = await db.collection(store.COLL.log).where("needs_activity_sync", "==", true).limit(limit).get();
  let synced = 0;
  for (const doc of snap.docs) {
    const log = doc.data();
    const found = await applyStatusToActivity(log.sub_account_id, log.request_id, log.status, { code: log.status_code ?? null, reason: log.failure_reason || null, at: log.updated_at || null });
    const tooOld = now.getTime() - new Date(log.updated_at || log.created_at || 0).getTime() > RECONCILE_GIVE_UP_MS;
    if (found || tooOld) {
      await doc.ref.update({ needs_activity_sync: false });
      if (found) synced += 1;
    }
  }
  return synced;
}

/** One scheduler run: due queued messages, then late delivery reports. */
async function drainQueue({ now = routing.deps.now(), limit = 100 } = {}) {
  const snap = await db.collection(store.COLL.queue).where("send_after", "<=", now.toISOString()).orderBy("send_after").limit(limit).get();
  const outcome = {};
  for (const doc of snap.docs) {
    let r;
    try {
      r = await processQueued(doc.ref, now);
    } catch (err) {
      console.error(`[smsQueue] ${doc.id} failed:`, err?.message);
      r = "error";
    }
    outcome[r] = (outcome[r] || 0) + 1;
  }
  const synced = await reconcileReports(now).catch((err) => { console.error("[smsQueue] reconcile failed:", err?.message); return 0; });
  return { ...outcome, synced };
}

module.exports = { drainQueue, processQueued, reconcileReports, applyStatusToActivity, activitiesFor, LEASE_MS, MAX_ATTEMPTS };
