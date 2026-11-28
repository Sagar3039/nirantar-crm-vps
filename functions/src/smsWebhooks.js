const { onRequest } = require("firebase-functions/v2/https");
const { db } = require("./lib/admin");
const { FieldValue } = require("firebase-admin/firestore");
const { isValidTwilioRequest } = require("./lib/twilioSignature");
const { getTwilioCredDoc, getTwilioCredDocForInbound } = require("./lib/credentialsStore");
const { getPhoneSearchCandidates } = require("./lib/guard");
const { twilioStatusPatch } = require("./lib/messageStatus");
const { parseOptKeyword, optKeywordToken, customOptOutWords, applyOptKeyword, optConfirmationText, twimlMessage, twilioMediaAttachments } = require("./conversations/helpers");

/**
 * STOP / UNSUBSCRIBE / CANCEL / END / QUIT (plus the sub-account's own opt-out keywords from Settings >
 * Compliance) -> Do Not Disturb on for the channel the keyword came in on (SMS or WhatsApp); START / UNSTOP -> off again. Logs an internal note on the conversation and returns the confirmation
 * text to send back as the TwiML reply (null when the message is not a keyword).
 */
/** A lazily loaded sub-account (only one-word replies can be keywords, so most messages never read it). */
function subAccountLoader(accountId) {
  let subAccount;
  return async () => {
    if (subAccount !== undefined) return subAccount;
    try {
      const sa = accountId ? await db.collection("SubAccount").doc(accountId).get() : null;
      subAccount = sa && sa.exists ? sa.data() : null;
    } catch (err) {
      console.warn("[smsInbound] sub-account lookup failed:", err.message);
      subAccount = null;
    }
    return subAccount;
  };
}

/** "stop" | "start" | null for an inbound message (standard keywords plus the sub-account's own opt-out words). */
async function resolveOptKeyword(body, loadSubAccount) {
  let keyword = parseOptKeyword(body);
  if (!keyword && optKeywordToken(body)) {
    const custom = customOptOutWords((await loadSubAccount())?.compliance?.a2p?.opt_out_keywords);
    if (custom.length) keyword = parseOptKeyword(body, { stopWords: custom });
  }
  return keyword;
}

/** `keyword` may be passed in when the caller already resolved it (smsInbound does, to tag the inbound Activity). */
async function handleOptKeyword({ accountId, contactId, contactName, body, isWhatsApp, keyword: known, confirm = true }) {
  if (!contactId) return null;
  const loadSubAccount = subAccountLoader(accountId);
  const keyword = known === undefined ? await resolveOptKeyword(body, loadSubAccount) : known;
  if (!keyword) return null;
  const channel = isWhatsApp ? "whatsapp" : "sms";
  const ref = db.collection("Contact").doc(contactId);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const current = snap.data().dnd_settings || {};
  const next = applyOptKeyword(current, channel, keyword);
  const now = new Date().toISOString();
  await ref.set({ dnd_settings: next, updated_date: now, ...(keyword === "stop" ? { [`${channel}_opted_out_at`]: now } : { [`${channel}_opted_in_at`]: now }) }, { merge: true });

  const businessName = (await loadSubAccount())?.name || "";
  const reply = optConfirmationText(keyword, businessName);
  const label = isWhatsApp ? "WhatsApp" : "SMS";
  // A text recovered later (sms/inboundHealth.js) gets no confirmation: by then one would only confuse.
  const sent = confirm ? ` Confirmation sent: "${reply}"` : " (Recovered later: no confirmation was sent.)";
  await db.collection("Activity").add({
    type: "note",
    title: keyword === "stop" ? `${label} opt-out` : `${label} opt-in`,
    description: keyword === "stop"
      ? `${contactName || "The contact"} replied "${String(body).trim()}". Do Not Disturb is now on for ${label}; manual and automated ${label} messages are blocked.${sent}`
      : `${contactName || "The contact"} replied "${String(body).trim()}". Do Not Disturb for ${label} is now off.${sent}`,
    contact_id: contactId,
    contact_name: contactName || "",
    sub_account_id: accountId,
    owner_email: "",
    sender_name: "System",
    visibility: "internal",
    direction: "internal",
    status: "completed",
    automated: true,
    dnd_event: keyword,
    created_date: now,
  });
  return confirm ? reply : null;
}

async function findContactDocByPhone(accountId, rawPhone) {
  if (!accountId || !rawPhone) return null;
  const candidates = getPhoneSearchCandidates(rawPhone);
  if (candidates.length === 0) return null;
  const snap = await db.collection("Contact")
    .where("sub_account_id", "==", accountId)
    .where("phone", "in", candidates.slice(0, 30))
    .limit(1)
    .get();
  return snap.empty ? null : snap.docs[0];
}

const SEEN = "SmsInboundSeen";
const SEEN_TTL_MS = 120 * 86400000;

/** True once this Twilio message was saved here (by the webhook or the recovery check), even if someone deleted it since. */
async function inboundSeen(messageSid) {
  if (!messageSid) return false;
  const [seen, act] = await Promise.all([
    db.collection(SEEN).doc(String(messageSid)).get(),
    db.collection("Activity").doc(`msg_${messageSid}`).get(),
  ]);
  return seen.exists || act.exists;
}

/**
 * Saves one incoming text (SMS, MMS or WhatsApp through Twilio) on the conversation of the sub-account that owns the
 * number: finds or creates the contact, applies STOP / START, writes the inbound Activity msg_<MessageSid> (so a second
 * delivery of the same message is a no-op), leaves a SmsInboundSeen marker (so a text someone deleted is never
 * recovered again), counts bulk replies and records usage.
 *
 * Used by the webhook (smsInbound) and by the recovery check (sms/inboundHealth.js), which passes `recovered: { at }`
 * with the time Twilio received the text: such a text keeps that time, is marked recovered, starts no workflow, staff
 * alert or AI reply, and gets no STOP confirmation.
 *
 * -> { duplicate: true } | { activityId, contactId, replyText }
 */
async function saveInboundSms({ cred, from, to, body = "", messageSid = null, attachments = [], numMedia = 0, recovered = null }) {
  const accountId = cred.sub_account_id;
  const isWhatsApp = String(from || "").startsWith("whatsapp:");
  const activityRef = messageSid ? db.collection("Activity").doc(`msg_${messageSid}`) : db.collection("Activity").doc();
  if (messageSid && (await activityRef.get()).exists) return { duplicate: true }; // Twilio retried a webhook we handled
  const received = recovered?.at ? new Date(recovered.at) : new Date();
  const receivedIso = Number.isFinite(received.getTime()) ? received.toISOString() : new Date().toISOString();
  const nowIso = new Date().toISOString();

  const displayFrom = (from || "").replace("whatsapp:", "").trim();
  let match = await findContactDocByPhone(accountId, displayFrom);

  // Fallback: a contact this sub-account texted at this number
  if (!match && displayFrom) {
    try {
      const candidates = getPhoneSearchCandidates(displayFrom);
      if (candidates.length > 0) {
        const outboundSnap = await db.collection("Activity")
          .where("sub_account_id", "==", accountId)
          .where("direction", "==", "outbound")
          .where("to_number", "in", candidates.slice(0, 30))
          .limit(1)
          .get();
        if (!outboundSnap.empty && outboundSnap.docs[0].data().contact_id) {
          const foundDoc = await db.collection("Contact").doc(outboundSnap.docs[0].data().contact_id).get();
          if (foundDoc.exists) match = foundDoc;
        }
      }
    } catch (err) {
      console.warn("[smsInbound] Outbound fallback lookup error:", err.message);
    }
  }

  let contactId, contactName;
  if (match) {
    contactId = match.id;
    const cData = match.data();
    contactName = `${cData.first_name || ""} ${cData.last_name || ""}`.trim() || displayFrom;
    // If the matched contact did not have a phone set, auto-update it with this sender number
    if (!cData.phone) await match.ref.set({ phone: displayFrom, updated_at: nowIso }, { merge: true });
  } else {
    const ref = await db.collection("Contact").add({
      first_name: displayFrom,
      last_name: "",
      phone: displayFrom,
      sub_account_id: accountId,
      source: isWhatsApp ? "WhatsApp" : "SMS",
      created_date: nowIso,
      updated_date: nowIso,
    });
    contactId = ref.id;
    contactName = displayFrom;
    console.log(`[smsInbound] Created new contact ${contactId} (${contactName}) for sub_account: ${accountId}`);
  }

  // STOP / START first: Do Not Disturb must already be on when the inbound Activity below starts "Customer replied"
  // workflows, so none of them can text back after an opt-out. The Activity is tagged (opt_keyword) so an
  // opt-out never counts as a reply for "Wait for reply" / "Stop on response".
  let optKeyword = null;
  let replyText = null;
  try {
    optKeyword = await resolveOptKeyword(body, subAccountLoader(accountId));
    if (optKeyword) replyText = await handleOptKeyword({ accountId, contactId, contactName, body, isWhatsApp, keyword: optKeyword, confirm: !recovered });
  } catch (err) {
    console.error("[smsInbound] STOP/START handling failed:", err);
  }

  await activityRef.set({
    ...(optKeyword ? { opt_keyword: optKeyword } : {}),
    ...(recovered ? { recovered: true, recovered_at: nowIso } : {}),
    type: isWhatsApp ? "whatsapp" : "sms",
    title: `${isWhatsApp ? "WhatsApp" : attachments.length ? "MMS" : "SMS"} Received from ${displayFrom}`,
    ...(attachments.length ? { attachments } : {}),
    description: body,
    contact_id: contactId,
    contact_name: contactName,
    sub_account_id: accountId,
    owner_email: "",
    status: "completed",
    provider_sid: messageSid || null,
    direction: "inbound",
    from_number: from || null,
    to_number: to || null,
    created_date: receivedIso,
    updated_date: nowIso,
  });
  if (messageSid) {
    await db.collection(SEEN).doc(String(messageSid)).set({ sub_account_id: accountId, at: nowIso, expires_at: new Date(Date.now() + SEEN_TTL_MS) })
      .catch((err) => console.warn("[smsInbound] seen marker not written:", err?.message));
  }
  console.log(`[smsInbound] Saved ${recovered ? "recovered " : ""}inbound Activity ${activityRef.id} for contact ${contactId}`);
  // The number the contact texted becomes the one we answer from (SMS / MMS; WhatsApp has its own sender).
  if (!isWhatsApp && to) {
    await require("./conversations/conversationNumber").recordConversationNumber(db, { contactId, cred, number: to, source: "inbound_sms", at: receivedIso });
  }
  if (!optKeyword) await recordBulkReply({ accountId, contactId, channel: isWhatsApp ? "whatsapp" : "sms", now: received.getTime() || Date.now() });

  await require("./billing/hooks").recordInboundSms(accountId, {
    sid: messageSid, body, isWhatsApp, mediaCount: Number(numMedia) || attachments.length || 0, account: require("./billing/whoPays").twilioAccountOf(cred),
  });
  return { activityId: activityRef.id, contactId, replyText };
}

/**
 * Phone number "A Message Comes In" webhook - handles both plain SMS and
 * WhatsApp inbound (WhatsApp senders arrive as "whatsapp:+91..." in the
 * From field). Every number's messaging webhook, and the WhatsApp sender's
 * inbound webhook, point at this same URL (lib/twilioWebhooks.js sets them).
 *
 * A text that never gets here, or fails here, is not lost: sms/inboundHealth.js compares Twilio's message log with
 * what was saved and recovers it within the hour.
 */
const smsInbound = onRequest(async (req, res) => {
  const from = req.body.From;
  const to = req.body.To;
  const body = req.body.Body || "";
  const accountSid = req.body.AccountSid;
  const messageSid = req.body.MessageSid || req.body.SmsSid;

  console.log(`[smsInbound] Received inbound message from ${from} to ${to} (MessageSid: ${messageSid}, AccountSid: ${accountSid})`);

  const cred = await getTwilioCredDocForInbound(accountSid, to, from);
  if (!cred || !isValidTwilioRequest(req, cred.auth_token, { functionName: "smsInbound" })) {
    console.warn(`[smsInbound] Invalid Twilio signature or credentials not found for AccountSid: ${accountSid}`);
    res.status(403).send("Invalid Twilio signature");
    return;
  }

  console.log(`[smsInbound] Routing message to sub_account_id: ${cred.sub_account_id}`);
  let replyText = null;
  try {
    const saved = await saveInboundSms({
      cred, from, to, body, messageSid, attachments: twilioMediaAttachments(req.body || {}), numMedia: req.body.NumMedia,
    });
    replyText = saved.replyText || null;
  } catch (err) {
    require("firebase-functions/logger").error("[smsInbound] Failed to save an inbound text (the hourly check recovers it):", {
      messageSid: messageSid || null, accountId: cred.sub_account_id, error: err?.message,
    });
  }
  res.type("text/xml").send(twimlMessage(replyText));
});

/**
 * SMS/WhatsApp delivery status webhook. Twilio posts here as a message's
 * status progresses (queued -> sent -> delivered, or -> failed /
 * undelivered). Updates the Activity doc that sendSms created, matched
 * by the stored provider_sid - this is what lets the UI show a real
 * delivered/failed state instead of assuming success the moment the send
 * API call returns.
 */
/**
 * Bulk SMS: copy the final delivery result onto the job's recipient row and count it once in the job's stats
 * (delivered / undelivered), so Bulk Actions shows real delivery, not just "handed to Twilio".
 */
async function recordBulkDelivery(activity, messageStatus, errorCode) {
  if (!activity.bulk_recipient_id || !activity.bulk_action_id) return;
  const terminal = messageStatus === "delivered" ? "delivered" : messageStatus === "undelivered" || messageStatus === "failed" ? "undelivered" : null;
  if (!terminal) return;
  try {
    const ref = db.collection("CampaignRecipient").doc(activity.bulk_recipient_id);
    const first = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.data().delivery_status) return false; // already counted
      tx.update(ref, { delivery_status: terminal, delivered: terminal === "delivered", ...(errorCode ? { delivery_error_code: String(errorCode) } : {}) });
      return { batch: Number(snap.data().batch) || 0 };
    });
    if (first) {
      await db.collection("BulkAction").doc(activity.bulk_action_id).update({ [`stats.${terminal}`]: FieldValue.increment(1) });
      await bumpBulkBatch(activity.bulk_action_id, first.batch, terminal);
    }
  } catch (err) {
    console.warn("Failed to record bulk delivery status:", err?.message);
  }
}

/** Drip bulk sends: the same count on the recipient's batch (BulkActionBatch/<actionId>_b<n>). Never throws. */
async function bumpBulkBatch(actionId, batch, field) {
  if (!actionId || !(Number(batch) > 0)) return;
  await db.collection("BulkActionBatch").doc(`${actionId}_b${Number(batch)}`).update({ [field]: FieldValue.increment(1) }).catch(() => null);
}

const REPLY_WINDOW_MS = 7 * 86400000;

/**
 * Bulk SMS / WhatsApp: an inbound message from a contact who got one in the last 7 days counts once as a reply on the
 * most recent such job (stats.replied), so Bulk Actions shows who answered. Opt-out keywords are not replies.
 */
async function recordBulkReply({ accountId, contactId, channel, now = Date.now() }) {
  if (!accountId || !contactId) return null;
  try {
    const snap = await db.collection("CampaignRecipient").where("contact_id", "==", contactId).where("bulk", "==", true).get();
    const latest = snap.docs
      .map((d) => ({ ref: d.ref, ...d.data() }))
      .filter((r) => r.sub_account_id === accountId && r.channel === channel && r.status === "sent" && !r.replied
        && Number.isFinite(Date.parse(r.sent_at)) && now - Date.parse(r.sent_at) <= REPLY_WINDOW_MS)
      .sort((a, b) => Date.parse(b.sent_at) - Date.parse(a.sent_at))[0];
    if (!latest) return null;
    const first = await db.runTransaction(async (tx) => {
      const cur = await tx.get(latest.ref);
      if (!cur.exists || cur.data().replied) return false;
      tx.update(latest.ref, { replied: true, replied_at: new Date(now).toISOString() });
      return true;
    });
    if (!first) return null;
    await db.collection("BulkAction").doc(latest.campaign_id).update({ "stats.replied": FieldValue.increment(1) }).catch(() => null);
    await bumpBulkBatch(latest.campaign_id, latest.batch, "replied");
    return latest.campaign_id;
  } catch (err) {
    console.warn("Failed to record bulk reply:", err?.message);
    return null;
  }
}

/**
 * Applies one Twilio status report to the Activity that sendSms (or a workflow / bulk / campaign send) wrote, matched
 * by provider_sid and only within `accountId`. The status only moves forward (queued -> sent -> delivered -> read, or
 * failed / undelivered), each status's time is stored once (sent_at / delivered_at / read_at / failed_at, for
 * Conversations "Message info"), and the sender number fills in from the report. Returns the Activity data as it was
 * before the report, or null when no Activity of this sub-account has that sid.
 */
async function applyTwilioStatus({ accountId, messageSid, status, errorCode = null, from = null, now = Date.now() }) {
  const snap = await db.collection("Activity").where("provider_sid", "==", messageSid).limit(1).get();
  const activity = snap.empty ? null : snap.docs[0];
  if (!activity || activity.data().sub_account_id !== accountId) return null;
  const atIso = new Date(now).toISOString();
  return db.runTransaction(async (tx) => {
    const cur = await tx.get(activity.ref);
    if (!cur.exists) return null;
    const patch = twilioStatusPatch(cur.data(), { status, errorCode, from }, atIso);
    if (patch) tx.set(activity.ref, patch, { merge: true });
    return cur.data();
  });
}

/**
 * The credentials (and sub-account) a delivery report belongs to. Several sub-accounts can share one Twilio account,
 * and on a status report `To` is the CUSTOMER's number, so matching by `To` (as for an incoming text) never found the
 * sending sub-account and fell back to the first one on that Twilio account: every other sub-account's reports were
 * then dropped (its messages stayed "Sent", never "Delivered"). The message's own Activity (MessageSid is unique)
 * names the sub-account, accepted only when that sub-account uses the Twilio account that reported; otherwise the
 * sub-account owning our sending number (`From`).
 */
async function statusReportCred(body = {}) {
  const { MessageSid: messageSid, AccountSid: accountSid } = body;
  if (!accountSid) return null;
  if (messageSid) {
    try {
      const snap = await db.collection("Activity").where("provider_sid", "==", String(messageSid)).limit(1).get();
      const subId = snap.empty ? null : snap.docs[0].data().sub_account_id;
      if (subId) {
        const cred = await getTwilioCredDoc(subId);
        if (cred && cred.account_sid === accountSid) return { ...cred, sub_account_id: subId };
      }
    } catch (err) {
      console.warn("[smsStatusCallback] Activity lookup failed, matching by number:", err?.message);
    }
  }
  return getTwilioCredDocForInbound(accountSid, body.From, body.To);
}

const smsStatusCallback = onRequest(async (req, res) => {
  const messageSid = req.body.MessageSid;
  const messageStatus = req.body.MessageStatus;
  const errorCode = req.body.ErrorCode;

  const cred = await statusReportCred(req.body);
  if (!cred || !isValidTwilioRequest(req, cred.auth_token, { functionName: "smsStatusCallback" })) {
    res.status(403).send("Invalid Twilio signature");
    return;
  }

  if (messageSid && messageStatus) {
    try {
      // queued | sent | delivered | undelivered | failed | read (WhatsApp)
      const activity = await applyTwilioStatus({ accountId: cred.sub_account_id, messageSid, status: messageStatus, errorCode, from: req.body.From || null });
      if (activity) {
        await recordBulkDelivery(activity, messageStatus, errorCode);
        // Twilio charges nothing for a message it could not deliver: when the platform paid for it, the wallet gets
        // the charge back (once); a message on the customer's own Twilio just leaves the usage totals.
        if (messageStatus === "failed" || messageStatus === "undelivered") {
          await require("./billing/hooks").refundFailedMessage(cred.sub_account_id, messageSid, messageStatus);
        }
      }
    } catch (err) {
      console.error("Failed to update message status:", err);
    }
  }

  res.status(200).send("OK");
});

module.exports = {
  smsInbound, smsStatusCallback, applyTwilioStatus, recordBulkDelivery, recordBulkReply, handleOptKeyword, resolveOptKeyword,
  saveInboundSms, inboundSeen, findContactDocByPhone, statusReportCred, SEEN_COLLECTION: SEEN,
};
