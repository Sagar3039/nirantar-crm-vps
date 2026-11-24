/**
 * AWS SES Event Webhook via Amazon SNS.
 * Receives delivery, bounce, complaint, open, and click events from an Amazon SNS topic
 * configured as an AWS SES v2 Configuration Set event destination.
 *
 *   POST /webhooks/ses-events
 */
const https = require("node:https");
const { onRequest } = require("firebase-functions/v2/https");
const { verifySnsSignature, isValidSigningCertUrl } = require("./snsVerify");
const { applyEvent } = require("./emailEvents");

/**
 * Normalizes an SES v2 event payload into the CRM's standard emailEvents schema.
 *
 * @param {Object} sesMessage - The parsed SES event message
 * @returns {Object|null}
 */
function normalizeSesEvent(sesMessage) {
  if (!sesMessage || typeof sesMessage !== "object") return null;
  const { eventType, mail, bounce, complaint, delivery, open, click } = sesMessage;
  if (!eventType || !mail) return null;

  const rawTags = mail.tags || {};
  const tags = {};
  for (const [k, v] of Object.entries(rawTags)) {
    tags[k.toLowerCase()] = Array.isArray(v) ? v[0] : String(v);
  }

  const recipientId = tags.recipient_id || tags["x-nirantar-recipient-id"] || tags.recipientid || null;
  const campaignId = tags.campaign_id || tags["x-nirantar-campaign-id"] || tags.campaignid || null;
  const subAccountId = tags.sub_account_id || tags["x-nirantar-sub-account-id"] || null;
  const messageId = String(mail.messageId || "").trim();
  const timestamp = Math.floor(new Date(mail.timestamp || Date.now()).getTime() / 1000);

  // Deterministic, unique idempotency key
  const safeMessageId = messageId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60);
  const eventId = `ses_${safeMessageId}_${eventType.toLowerCase()}_${timestamp}`.slice(0, 120);

  const base = {
    sg_event_id: eventId,
    sg_message_id: messageId,
    recipient_id: recipientId,
    campaign_id: campaignId,
    sub_account_id: subAccountId,
    timestamp,
  };

  switch (eventType) {
    case "Delivery":
      return {
        ...base,
        event: "delivered",
      };

    case "Bounce": {
      const isPermanent = bounce?.bounceType === "Permanent";
      const diag = bounce?.bouncedRecipients?.[0]?.diagnosticCode || bounce?.bounceSubType || "Bounced";
      return {
        ...base,
        event: isPermanent ? "bounce" : "dropped",
        type: bounce?.bounceType || "Permanent",
        reason: String(diag).slice(0, 300),
      };
    }

    case "Complaint":
      return {
        ...base,
        event: "spamreport",
        reason: complaint?.complaintFeedbackType || "abuse",
      };

    case "Open":
      return {
        ...base,
        event: "open",
      };

    case "Click":
      return {
        ...base,
        event: "click",
        url: click?.link || null,
      };

    default:
      return null;
  }
}

/**
 * Confirm SNS topic subscription by fetching SubscribeURL.
 */
function confirmSubscription(subscribeUrl) {
  return new Promise((resolve, reject) => {
    https.get(subscribeUrl, { timeout: 10000 }, (res) => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        resolve(true);
      } else {
        reject(new Error(`Subscription confirmation returned HTTP ${res.statusCode}`));
      }
    }).on("error", reject);
  });
}

/**
 * Request handler for SNS webhook POST.
 */
async function sesEventsHandler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).send("Method Not Allowed");
  }

  let payload;
  try {
    if (typeof req.body === "object" && req.body !== null && !Buffer.isBuffer(req.body)) {
      payload = req.body;
    } else {
      const rawText = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : String(req.body || "");
      payload = JSON.parse(rawText);
    }
  } catch (err) {
    return res.status(400).send("Invalid JSON payload");
  }

  const allowUnsigned = process.env.SES_EVENTS_ALLOW_UNSIGNED === "true";
  const type = payload?.Type;

  // 1. Handle SubscriptionConfirmation
  if (type === "SubscriptionConfirmation") {
    if (!allowUnsigned) {
      const valid = await verifySnsSignature(payload);
      if (!valid) {
        console.warn("[sesEvents] SubscriptionConfirmation signature verification failed");
        return res.status(403).send("Invalid signature");
      }
    }

    if (!payload.SubscribeURL || !isValidSigningCertUrl(payload.SubscribeURL)) {
      return res.status(400).send("Invalid SubscribeURL");
    }

    try {
      await confirmSubscription(payload.SubscribeURL);
      console.log(`[sesEvents] Successfully confirmed SNS subscription for topic: ${payload.TopicArn}`);
      return res.status(200).json({ status: "subscribed", topicArn: payload.TopicArn });
    } catch (err) {
      console.error("[sesEvents] Failed to confirm subscription:", err.message);
      return res.status(500).send("Failed to confirm subscription");
    }
  }

  // 2. Handle Notification
  if (type === "Notification") {
    if (!allowUnsigned) {
      const valid = await verifySnsSignature(payload);
      if (!valid) {
        console.warn("[sesEvents] Notification signature verification failed");
        return res.status(403).send("Invalid signature");
      }
    }

    let sesMessage;
    try {
      sesMessage = typeof payload.Message === "string" ? JSON.parse(payload.Message) : payload.Message;
    } catch (err) {
      return res.status(400).send("Invalid SES Message JSON");
    }

    const normalized = normalizeSesEvent(sesMessage);
    if (!normalized) {
      // Ignored event types like "Send"
      return res.status(200).json({ status: "ignored", eventType: sesMessage?.eventType });
    }

    const outcome = await applyEvent(normalized);
    return res.status(200).json({ status: "ok", outcome, event: normalized.event });
  }

  return res.status(400).send(`Unsupported SNS message type: ${type}`);
}

const sesEvents = onRequest({ cors: false, timeoutSeconds: 30, invoker: "public" }, sesEventsHandler);

module.exports = {
  sesEvents,
  sesEventsHandler,
  normalizeSesEvent,
  confirmSubscription,
  cloudFunctions: { sesEvents },
};
