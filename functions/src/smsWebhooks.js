const { onRequest } = require("firebase-functions/v2/https");
const { db } = require("./lib/admin");
const { FieldValue } = require("firebase-admin/firestore");
const { isValidTwilioRequest } = require("./lib/twilioSignature");
const { getTwilioCredDocForInbound } = require("./lib/credentialsStore");

/**
 * Phone number "A Message Comes In" webhook - handles both plain SMS and
 * WhatsApp inbound (WhatsApp senders arrive as "whatsapp:+91..." in the
 * From field). Point each number's messaging webhook, and the WhatsApp
 * sender's inbound webhook, at this same URL.
 *
 * Uses a deterministic Activity doc ID keyed by MessageSid so Twilio
 * retrying a slow webhook response (which it does) can't create a
 * duplicate Activity for the same inbound message.
 */
const smsInbound = onRequest(async (req, res) => {
  const from = req.body.From;
  const to = req.body.To;
  const body = req.body.Body || "";
  const accountSid = req.body.AccountSid;
  const messageSid = req.body.MessageSid || req.body.SmsSid;
  const isWhatsApp = (from || "").startsWith("whatsapp:");

  console.log(`[smsInbound] Received inbound message from ${from} to ${to} (MessageSid: ${messageSid}, AccountSid: ${accountSid})`);

  const cred = await getTwilioCredDocForInbound(accountSid, to, from);
  if (!cred || !isValidTwilioRequest(req, cred.auth_token)) {
    console.warn(`[smsInbound] Invalid Twilio signature or credentials not found for AccountSid: ${accountSid}`);
    res.status(403).send("Invalid Twilio signature");
    return;
  }

  const accountId = cred.sub_account_id;
  console.log(`[smsInbound] Routing message to sub_account_id: ${accountId}`);

  try {
    const activityId = messageSid ? `msg_${messageSid}` : null;
    const activityRef = activityId ? db.collection("Activity").doc(activityId) : db.collection("Activity").doc();

    if (activityId) {
      const existing = await activityRef.get();
      if (existing.exists) {
        // Twilio retry of a webhook we already processed - accept and stop.
        res.type("text/xml").send("<Response></Response>");
        return;
      }
    }

    const cleanFrom = (from || "").replace("whatsapp:", "").replace(/\D/g, "");
    const contactsSnap = await db.collection("Contact").where("sub_account_id", "==", accountId).get();
    let match = contactsSnap.docs.find((d) => {
      const data = d.data();
      const p = (data.phone || "").replace(/\D/g, "");
      const fn = (data.first_name || "").replace(/\D/g, "");
      const n = (data.name || "").replace(/\D/g, "");
      if (p && cleanFrom && (p.includes(cleanFrom) || cleanFrom.includes(p))) return true;
      if (fn && fn.length >= 7 && cleanFrom && (fn.includes(cleanFrom) || cleanFrom.includes(fn))) return true;
      if (n && n.length >= 7 && cleanFrom && (n.includes(cleanFrom) || cleanFrom.includes(n))) return true;
      return false;
    });

    // Fallback: If contact phone was empty or not matched, check if we sent an outbound SMS to cleanFrom
    if (!match && cleanFrom) {
      try {
        const outboundSnap = await db.collection("Activity")
          .where("sub_account_id", "==", accountId)
          .where("direction", "==", "outbound")
          .limit(25)
          .get();
        const matchedOutbound = outboundSnap.docs.find((d) => {
          const toNum = (d.data().to_number || "").replace(/\D/g, "");
          return toNum && (toNum.includes(cleanFrom) || cleanFrom.includes(toNum));
        });
        if (matchedOutbound && matchedOutbound.data().contact_id) {
          const foundDoc = await db.collection("Contact").doc(matchedOutbound.data().contact_id).get();
          if (foundDoc.exists) {
            match = foundDoc;
          }
        }
      } catch (err) {
        console.warn("[smsInbound] Outbound fallback lookup error:", err.message);
      }
    }

    const displayFrom = (from || "").replace("whatsapp:", "");
    let contactId, contactName;

    if (match) {
      contactId = match.id;
      const cData = match.data();
      contactName = `${cData.first_name || ""} ${cData.last_name || ""}`.trim() || displayFrom;

      // If the matched contact did not have a phone set, auto-update it with this sender number
      if (!cData.phone) {
        await match.ref.set({ phone: displayFrom, updated_at: new Date().toISOString() }, { merge: true });
      }
    } else {
      const ref = await db.collection("Contact").add({
        first_name: displayFrom,
        last_name: "",
        phone: displayFrom,
        sub_account_id: accountId,
        source: isWhatsApp ? "WhatsApp" : "SMS",
        created_date: new Date().toISOString(),
        updated_date: new Date().toISOString(),
      });
      contactId = ref.id;
      contactName = displayFrom;
      console.log(`[smsInbound] Created new contact ${contactId} (${contactName}) for sub_account: ${accountId}`);
    }

    await activityRef.set({
      type: isWhatsApp ? "whatsapp" : "sms",
      title: `${isWhatsApp ? "WhatsApp" : "SMS"} Received from ${displayFrom}`,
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
      created_date: new Date().toISOString(),
      updated_date: new Date().toISOString(),
    });
    console.log(`[smsInbound] Saved inbound Activity ${activityRef.id} for contact ${contactId}`);
  } catch (err) {
    console.error("Failed to save inbound message:", err);
  }

  res.type("text/xml").send("<Response></Response>");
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
      return true;
    });
    if (first) await db.collection("BulkAction").doc(activity.bulk_action_id).update({ [`stats.${terminal}`]: FieldValue.increment(1) });
  } catch (err) {
    console.warn("Failed to record bulk delivery status:", err?.message);
  }
}

const smsStatusCallback = onRequest(async (req, res) => {
  const messageSid = req.body.MessageSid;
  const messageStatus = req.body.MessageStatus;
  const errorCode = req.body.ErrorCode;
  const accountSid = req.body.AccountSid;
  const to = req.body.To;

  const cred = await getTwilioCredDocForInbound(accountSid, to);
  if (!cred || !isValidTwilioRequest(req, cred.auth_token)) {
    res.status(403).send("Invalid Twilio signature");
    return;
  }

  if (messageSid && messageStatus) {
    try {
      const snap = await db.collection("Activity")
        .where("provider_sid", "==", messageSid)
        .limit(1)
        .get();
      const activity = snap.empty ? null : snap.docs[0];
      if (activity && activity.data().sub_account_id === cred.sub_account_id) {
        await activity.ref.set(
          {
            status: messageStatus, // queued | sent | delivered | undelivered | failed
            ...(errorCode ? { error_code: errorCode } : {}),
            updated_date: new Date().toISOString(),
          },
          { merge: true }
        );
        await recordBulkDelivery(activity.data(), messageStatus, errorCode);
      }
    } catch (err) {
      console.error("Failed to update message status:", err);
    }
  }

  res.status(200).send("OK");
});

module.exports = { smsInbound, smsStatusCallback, recordBulkDelivery };
