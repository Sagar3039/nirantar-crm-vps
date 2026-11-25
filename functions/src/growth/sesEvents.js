/**
 * AWS SES events: what happened to every email sent through SES, published by SES to an SNS topic and posted here.
 *
 *   POST /webhooks/ses-events
 *
 * Order of checks: a well-formed message, a topic we listen to (sesTopics.js), SNS's signature (snsVerify.js), then the
 * event is put into the CRM's words (normalizeSesEvent) and applied (emailEvents.applyEvent), which finds the email by
 * our own record, never by what the event claims about itself.
 *
 *   Send              accepted by SES                 Reject / RenderingFailure   never sent
 *   Delivery          delivered                       Bounce      Permanent: the address is dead (email DND)
 *   DeliveryDelay     still trying                                Transient / Undetermined: this email only
 *   Subscription      unsubscribed from everything    Complaint   reported as spam (email DND)
 *   Open / Click      used only for email the CRM does not track itself (see emailEvents.js)
 */
const crypto = require("node:crypto");
const { onRequest } = require("firebase-functions/v2/https");
const { parseTopicArn, verifySnsSignature, confirmSubscription } = require("./snsVerify");
const { ownerOfTopic, claimPlatformTopic, ownerAllows, touchPlatform } = require("./sesTopics");
const { applyEvent, RETRY_SOON } = require("./emailEvents");
const { emailBounceReason } = require("../lib/deliveryReason");
const { isImageProxy, isScannerAgent } = require("../tracking");

const MAX_MESSAGE = 512 * 1024; // SNS messages are at most 256 KB

/** "Jane <jane@x.com>" -> "jane@x.com" */
const addressOf = (value) => {
  const s = String(value || "");
  return ((/<([^<>]+)>\s*$/.exec(s) || [])[1] || s).trim().toLowerCase();
};
const addressesOf = (list) => (Array.isArray(list) ? list.map((r) => addressOf(r?.emailAddress ?? r)).filter(Boolean) : []);

/** Complaint reports that are not a person calling the email spam. */
const NOT_A_COMPLAINT = new Set(["not-spam", "auth-failure"]);

function unsubscribedFromAll(subscription) {
  const prefs = subscription?.newTopicPreferences;
  if (!prefs) return false;
  if (prefs.unsubscribeAll === true) return true;
  const topics = Array.isArray(prefs.topicSubscriptionStatus) ? prefs.topicSubscriptionStatus : [];
  return topics.length > 0 && topics.every((t) => t?.subscriptionStatus === "OptOut");
}

/**
 * One SES event in the words emailEvents.applyEvent understands (same shape as a SendGrid event, plus provider /
 * permanent / addresses / machine), or null for something we do not use.
 */
function normalizeSesEvent(message) {
  if (!message || typeof message !== "object") return null;
  // Event publishing says eventType; an identity's own feedback notifications say notificationType.
  const type = String(message.eventType || message.notificationType || "").replace(/\s+/g, "");
  const mail = message.mail;
  const messageId = String(mail?.messageId || "").trim();
  if (!type || !messageId) return null;

  const tags = {};
  for (const [k, v] of Object.entries(mail.tags || {})) tags[k.toLowerCase()] = String((Array.isArray(v) ? v[0] : v) ?? "");
  const detail = {
    Send: message.send, Delivery: message.delivery, DeliveryDelay: message.deliveryDelay, Bounce: message.bounce, Complaint: message.complaint,
    Reject: message.reject, RenderingFailure: message.failure, Open: message.open, Click: message.click, Subscription: message.subscription,
  }[type] || {};
  const at = [detail.timestamp, mail.timestamp].map((t) => Date.parse(t || "")).find(Number.isFinite) ?? Date.now();

  // The same event always has the same id, however often and through however many subscriptions SNS delivers it.
  const key = [messageId, type, detail.feedbackId || detail.timestamp || "", detail.link || ""].join("|");
  const base = {
    provider: "ses",
    sg_event_id: `ses_${crypto.createHash("sha256").update(key).digest("hex").slice(0, 40)}`,
    sg_message_id: messageId,
    recipient_id: tags.recipient_id || null,
    campaign_id: tags.campaign_id || null,
    sub_account_id: tags.sub_account_id || null,
    category: tags.category || null,
    message_ref: tags.message_ref || null,
    sent_at: Date.parse(mail.timestamp || "") || null,
    timestamp: at / 1000,
  };

  switch (type) {
    case "Send":
      return { ...base, event: "sent" };
    case "Delivery":
      return { ...base, event: "delivered", addresses: addressesOf(detail.recipients) };
    case "DeliveryDelay":
      return { ...base, event: "delayed", reason: String(detail.delayedRecipients?.[0]?.diagnosticCode || detail.delayType || "").slice(0, 300) };
    case "Bounce": {
      const permanent = detail.bounceType === "Permanent";
      return {
        ...base, event: "bounce", permanent, type: detail.bounceType || "Undetermined", sub_type: detail.bounceSubType || "",
        addresses: addressesOf(detail.bouncedRecipients),
        reason: emailBounceReason({ permanent, subType: detail.bounceSubType, diagnostic: detail.bouncedRecipients?.[0]?.diagnosticCode }),
      };
    }
    case "Complaint":
      if (NOT_A_COMPLAINT.has(String(detail.complaintFeedbackType || ""))) return null;
      return { ...base, event: "spamreport", addresses: addressesOf(detail.complainedRecipients), reason: String(detail.complaintFeedbackType || "abuse").slice(0, 100) };
    case "Reject":
      return { ...base, event: "rejected", reason: `AWS SES refused to send this email${detail.reason ? ` (${String(detail.reason).slice(0, 200)})` : ""}.` };
    case "RenderingFailure":
      return { ...base, event: "rejected", reason: `AWS SES could not build this email${detail.errorMessage ? ` (${String(detail.errorMessage).slice(0, 200)})` : ""}.` };
    case "Subscription":
      return unsubscribedFromAll(detail) ? { ...base, event: "unsubscribe" } : null;
    case "Open":
      return { ...base, event: "open", machine: isImageProxy(detail.userAgent) };
    case "Click":
      return isScannerAgent(detail.userAgent) ? null : { ...base, event: "click", url: String(detail.link || "").slice(0, 2000) };
    default:
      return null;
  }
}

/** The SNS message of a request (SNS posts JSON as text/plain). */
function readMessage(req) {
  let body = req.body;
  if (Buffer.isBuffer(req.rawBody) && req.rawBody.length) body = req.rawBody;
  if (Buffer.isBuffer(body)) body = body.toString("utf8");
  if (typeof body === "string") {
    if (body.length > MAX_MESSAGE) return null;
    try {
      body = JSON.parse(body);
    } catch {
      return null;
    }
  }
  return body && typeof body === "object" && !Array.isArray(body) ? body : null;
}

/** Local development only: on Cloud Run (K_SERVICE is always set there) a message without a signature never passes. */
const unsignedAllowed = () => process.env.SES_EVENTS_ALLOW_UNSIGNED === "true" && !process.env.K_SERVICE;

async function handleNotification(payload, owner, res) {
  let message;
  try {
    message = JSON.parse(payload.Message);
  } catch {
    return res.status(200).json({ status: "ignored" }); // SES says in plain text that it can reach a new topic
  }
  // A topic that lets "SES" publish lets every account's SES publish: only events of the topic's own AWS account count.
  const sender = message?.mail?.sendingAccountId;
  if (sender && String(sender) !== parseTopicArn(payload.TopicArn).accountId) {
    console.warn("[sesEvents] ignored an event of another AWS account.");
    return res.status(200).json({ status: "ignored" });
  }
  await touchPlatform(owner);
  const event = normalizeSesEvent(message);
  if (!event) return res.status(200).json({ status: "ignored" });
  const outcome = await applyEvent(event, { allows: (subAccountId) => ownerAllows(owner, subAccountId) });
  // The email's own record is not there yet: SNS delivers the event again in a moment.
  if (outcome === RETRY_SOON) return res.status(503).json({ status: "retry" });
  return res.status(200).json({ status: "ok", outcome, event: event.event });
}

async function sesEventsHandler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).send("Method Not Allowed");
  }
  const payload = readMessage(req);
  if (!payload) return res.status(400).send("Invalid message");
  if (!["SubscriptionConfirmation", "Notification", "UnsubscribeConfirmation"].includes(payload.Type)) return res.status(400).send("Unsupported message type");

  try {
    const owner = await ownerOfTopic(payload.TopicArn);
    if (!owner) {
      console.warn("[sesEvents] refused a message from a topic that is not registered:", String(payload.TopicArn || "").slice(0, 200));
      return res.status(403).send("Unknown topic");
    }
    if (!unsignedAllowed() && !(await verifySnsSignature(payload))) {
      console.warn("[sesEvents] refused a message without a valid SNS signature.");
      return res.status(403).send("Invalid signature");
    }
    if (owner.kind === "first") {
      if (!(await claimPlatformTopic(payload.TopicArn, owner.platform))) return res.status(403).send("Unknown topic");
      console.log("[sesEvents] recorded the platform's event topic:", payload.TopicArn);
    }

    if (payload.Type === "Notification") return await handleNotification(payload, owner, res);
    if (payload.Type === "UnsubscribeConfirmation") {
      require("firebase-functions/logger").error("[sesEvents] The SNS subscription was removed: delivery, bounce and complaint reports have stopped for", payload.TopicArn);
      return res.status(200).json({ status: "unsubscribed" });
    }
    await confirmSubscription(payload);
    console.log("[sesEvents] confirmed the subscription of", payload.TopicArn);
    return res.status(200).json({ status: "subscribed" });
  } catch (err) {
    // SNS delivers it again.
    console.error("[sesEvents] message not processed:", err?.message);
    return res.status(500).send("Not processed");
  }
}

const sesEvents = onRequest({ cors: false, timeoutSeconds: 30, invoker: "public" }, sesEventsHandler);

module.exports = { sesEvents, sesEventsHandler, normalizeSesEvent, cloudFunctions: { sesEvents } };
