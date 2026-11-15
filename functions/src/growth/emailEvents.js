/**
 * SendGrid Event Webhook + A/B subject winner.
 *
 *   POST /sendgridEvents            SendGrid posts batches of events (delivered, bounce, dropped, spamreport,
 *                                   unsubscribe, group_unsubscribe, open, click). Each event carries the
 *                                   custom_args we attach when sending (recipient_id, campaign_id), so it is
 *                                   mapped onto the CampaignRecipient doc and the Campaign counters.
 *   campaignAbWinnerScheduler       every 15 minutes: finishes A/B subject tests whose wait is over.
 *
 * Signature: when SENDGRID_WEBHOOK_PUBLIC_KEY is set (SendGrid → Mail Settings → Event Webhook → Signed Event
 * Webhook → verification key), every request must carry a valid ECDSA P-256 signature over timestamp + raw
 * body. Without the key events are accepted (they can only flip stats flags on recipients whose random id or
 * message id is known) and a warning is logged.
 */

const crypto = require("node:crypto");
const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");
const { bumpCampaign } = require("../tracking");
const ab = require("./abTest");

const SIGNATURE_HEADER = "x-twilio-email-event-webhook-signature";
const TIMESTAMP_HEADER = "x-twilio-email-event-webhook-timestamp";
const MAX_EVENTS = 1000;
const MAX_SKEW_SECONDS = 10 * 60;

function publicKeyObject(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  if (value.includes("BEGIN PUBLIC KEY")) return crypto.createPublicKey(value);
  return crypto.createPublicKey({ key: Buffer.from(value, "base64"), format: "der", type: "spki" });
}

/** SendGrid signs `timestamp + rawBody` with ECDSA (P-256, SHA-256); the signature header is base64 DER. */
function verifySignature({ publicKey, rawBody, signature, timestamp, now = Date.now() }) {
  if (!publicKey || !signature || !timestamp) return false;
  const ts = Number(timestamp);
  if (Number.isFinite(ts) && Math.abs(now / 1000 - ts) > MAX_SKEW_SECONDS) return false; // replayed batch
  try {
    const key = typeof publicKey === "string" ? publicKeyObject(publicKey) : publicKey;
    const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ""), "utf8");
    return crypto.verify("sha256", Buffer.concat([Buffer.from(String(timestamp), "utf8"), body]), { key, dsaEncoding: "der" }, Buffer.from(String(signature), "base64"));
  } catch {
    return false;
  }
}

/**
 * Pure mapping of one SendGrid event onto the recipient. Returns null for events we do not track, else
 *   { recipient: {...fields to set}, counters: [campaign counter fields to +1], contact: {...} | null }
 * `rec` is the current recipient doc: first-time-only counters (unique opens / clicks / delivered...) use it.
 */
function mapEvent(event, rec = {}) {
  const at = Number(event?.timestamp) ? new Date(Number(event.timestamp) * 1000).toISOString() : new Date().toISOString();
  switch (String(event?.event || "")) {
    case "delivered":
      return rec.delivered ? { recipient: { delivered_at: rec.delivered_at || at }, counters: [], contact: null }
        : { recipient: { delivered: true, delivered_at: at }, counters: ["delivered_count"], contact: null };
    case "bounce":
    case "dropped":
      return {
        recipient: { bounced: true, delivered: false, bounced_at: at, bounce_type: String(event.type || event.event), bounce_reason: String(event.reason || "").slice(0, 300) },
        counters: rec.bounced ? [] : ["bounce_count"],
        contact: { email_bounced: true, email_bounced_at: at },
      };
    case "spamreport":
      return {
        recipient: { spam_reported: true, spam_reported_at: at },
        counters: rec.spam_reported ? [] : ["spam_count"],
        contact: { "dnd_settings.email": true, email_spam_reported_at: at },
      };
    case "unsubscribe":
    case "group_unsubscribe":
      return {
        recipient: { unsubscribed: true, unsubscribed_at: at },
        counters: rec.unsubscribed ? [] : ["unsubscribe_count"],
        contact: { "dnd_settings.email": true, email_unsubscribed_at: at },
      };
    case "open":
      return {
        recipient: { opened: true, open_count: FieldValue.increment(1), last_opened_at: at, ...(rec.opened ? {} : { opened_at: at }) },
        counters: rec.opened ? [] : ["open_count"],
        contact: null,
      };
    case "click":
      return {
        recipient: {
          clicked: true, click_count: FieldValue.increment(1), last_clicked_at: at, ...(rec.clicked ? {} : { clicked_at: at }),
          ...(rec.opened ? {} : { opened: true, opened_at: at, open_count: FieldValue.increment(1) }),
        },
        counters: [...(rec.clicked ? [] : ["click_count"]), ...(rec.opened ? [] : ["open_count"])],
        contact: null,
      };
    default:
      return null;
  }
}

async function findRecipient(event) {
  const rid = typeof event.recipient_id === "string" ? event.recipient_id : "";
  if (rid && /^[A-Za-z0-9_-]{6,64}$/.test(rid)) {
    const snap = await db.collection("CampaignRecipient").doc(rid).get();
    if (snap.exists) return snap;
  }
  // Fallback: sg_message_id = "<x-message-id>.<filter suffix>"
  const msgId = String(event.sg_message_id || "").split(".")[0];
  if (msgId && msgId.length >= 8) {
    const q = await db.collection("CampaignRecipient").where("provider_message_id", "==", msgId).limit(1).get();
    if (!q.empty) return q.docs[0];
  }
  return null;
}

/** Apply one event. Idempotent per sg_event_id (SendGrid retries batches). Returns a short outcome string. */
async function applyEvent(event) {
  if (!event || typeof event !== "object") return "invalid";
  const eventId = String(event.sg_event_id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120);
  if (!eventId) return "no_event_id";
  if (!mapEvent(event)) return "ignored";
  const recSnap = await findRecipient(event);
  if (!recSnap) return "unknown_recipient";
  const rec = recSnap.data();
  if (event.campaign_id && rec.campaign_id && String(event.campaign_id) !== rec.campaign_id) return "campaign_mismatch";

  try {
    await db.collection("SendgridEvent").doc(eventId).create({
      event: String(event.event), recipient_id: recSnap.id, campaign_id: rec.campaign_id || null,
      sub_account_id: rec.sub_account_id || null, received_at: new Date().toISOString(),
    });
  } catch (err) {
    if (err?.code === 6 || /already exists/i.test(err?.message || "")) return "duplicate";
    throw err;
  }

  const mapped = mapEvent(event, rec);
  await recSnap.ref.update(mapped.recipient);
  for (const field of mapped.counters) await bumpCampaign(rec.campaign_id, field, rec);
  if (mapped.contact && rec.contact_id) {
    const cref = db.collection("Contact").doc(rec.contact_id);
    const cs = await cref.get();
    if (cs.exists && cs.data().sub_account_id === rec.sub_account_id) await cref.update(mapped.contact).catch(() => null);
  }
  // The contact's timeline shows the first open, the first click and a bounce (GHL "Email opened" events).
  const kind = String(event.event);
  const firstTime = (kind === "open" && !rec.opened) || (kind === "click" && !rec.clicked) || ((kind === "bounce" || kind === "dropped") && !rec.bounced);
  if (firstTime && rec.contact_id && rec.sub_account_id) {
    const label = kind === "open" ? "Opened" : kind === "click" ? "Clicked a link in" : "Bounced:";
    const subject = String(rec.subject || rec.campaign_name || "").slice(0, 150);
    await db.collection("Activity").add({
      type: "email_event", event: kind === "dropped" ? "bounce" : kind, contact_id: rec.contact_id, sub_account_id: rec.sub_account_id,
      campaign_id: rec.campaign_id || null, recipient_id: recSnap.id, automated: true,
      title: `${label} ${subject ? `"${subject}"` : "an email"}`,
      description: kind === "click" && event.url ? String(event.url).slice(0, 300) : (kind === "bounce" || kind === "dropped") ? String(event.reason || "").slice(0, 300) : "",
      created_date: event.timestamp ? new Date(Number(event.timestamp) * 1000).toISOString() : new Date().toISOString(),
    }).catch((err) => console.warn("[sendgridEvents] timeline entry not written:", err.message));
  }
  return "applied";
}

async function sendgridEventsHandler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST." });
  const key = process.env.SENDGRID_WEBHOOK_PUBLIC_KEY || "";
  if (key) {
    const ok = verifySignature({
      publicKey: key,
      rawBody: req.rawBody || JSON.stringify(req.body || []),
      signature: req.get(SIGNATURE_HEADER),
      timestamp: req.get(TIMESTAMP_HEADER),
    });
    if (!ok) return res.status(403).json({ error: "Invalid signature." });
  } else if (process.env.SENDGRID_EVENTS_ALLOW_UNSIGNED !== "true") {
    // Unsigned events could unsubscribe contacts or switch on DND for anyone: refuse them unless the operator
    // explicitly allows it (local testing). Set SENDGRID_WEBHOOK_PUBLIC_KEY from SendGrid > Mail Settings > Signed Event Webhook.
    console.error("[sendgridEvents] SENDGRID_WEBHOOK_PUBLIC_KEY is not set - refusing unsigned events.");
    return res.status(403).json({ error: "Event webhook signing is not configured." });
  } else {
    console.warn("[sendgridEvents] SENDGRID_EVENTS_ALLOW_UNSIGNED=true - accepting unsigned events.");
  }
  const events = Array.isArray(req.body) ? req.body.slice(0, MAX_EVENTS) : [];
  const outcome = {};
  for (const e of events) {
    try {
      const r = await applyEvent(e);
      outcome[r] = (outcome[r] || 0) + 1;
    } catch (err) {
      console.error("[sendgridEvents] event failed:", err?.message);
      outcome.error = (outcome.error || 0) + 1;
    }
  }
  return res.status(200).json({ received: events.length, ...outcome });
}
const sendgridEvents = onRequest({ cors: false, timeoutSeconds: 120 }, sendgridEventsHandler);

async function abWinnerSweep() {
  const marketing = require("../marketing");
  const snap = await db.collection("Campaign").where("ab_status", "==", "testing").get();
  const now = new Date().toISOString();
  const due = snap.docs.filter((d) => String(d.data().ab_decide_at || "") <= now).slice(0, 5);
  const results = [];
  for (const d of due) {
    try {
      results.push(await marketing.sendAbWinner(d.id));
    } catch (err) {
      console.error(`[abWinner] ${d.id} failed:`, err);
      await d.ref.update({ ab_status: "failed", "ab_test.status": "failed", "ab_test.error": err?.message || "failed" }).catch(() => null);
    }
  }
  return results;
}

// Winner sends go through the owner's synchronized mailbox, so the mailbox secrets are attached.
const campaignAbWinnerScheduler = onSchedule(
  { schedule: "every 15 minutes", timeoutSeconds: 540, memory: "512MiB", secrets: require("../mailbox").MAILBOX_SECRETS, retryCount: 0 },
  abWinnerSweep
);

module.exports = {
  cloudFunctions: { sendgridEvents, campaignAbWinnerScheduler },
  handlers: { sendgridEvents: sendgridEventsHandler, abWinnerSweep },
  verifySignature, mapEvent, applyEvent, publicKeyObject,
  assignVariants: ab.assignVariants, pickWinner: ab.pickWinner, normalizeAbTest: ab.normalizeAbTest,
};
