/**
 * What happened to an email after it was sent, from whichever service carried it, and the A/B subject winner.
 *
 *   POST /sendgridEvents            SendGrid posts batches of events (delivered, bounce, dropped, spamreport,
 *                                   unsubscribe, group_unsubscribe, open, click). Each event carries the
 *                                   custom_args we attach when sending (recipient_id, campaign_id), so it is
 *                                   mapped onto the CampaignRecipient doc and the Campaign counters.
 *   applyEvent(event, opts)         one event of either service (sesEvents.js normalizes AWS SES events to it)
 *   campaignAbWinnerScheduler       every 15 minutes: finishes A/B subject tests whose wait is over.
 *
 * Signature (SendGrid): when SENDGRID_WEBHOOK_PUBLIC_KEY is set (SendGrid → Mail Settings → Event Webhook → Signed Event
 * Webhook → verification key), every request must carry a valid ECDSA P-256 signature over timestamp + raw
 * body. Without the key events are refused.
 */

const crypto = require("node:crypto");
const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");
const { bumpCampaign, emailTimeline } = require("../tracking");
const emailGuard = require("./emailGuard");
const ab = require("./abTest");

const SIGNATURE_HEADER = "x-twilio-email-event-webhook-signature";
const TIMESTAMP_HEADER = "x-twilio-email-event-webhook-timestamp";
const MAX_EVENTS = 1000;
const MAX_SKEW_SECONDS = 10 * 60;
/** Event receipts are kept this long (Firestore TTL): far longer than any service retries an event. */
const RECEIPT_MS = 30 * 86400000;
/** An event can arrive before the record of its email is written: for this long SNS is asked to deliver it again. */
const RETRY_WINDOW_MS = 2 * 60 * 1000;
const RETRY_SOON = "retry_soon";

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

// ---- what one event changes (pure) ------------------------------------------------------------------------------

const eventTime = (event) => (Number(event?.timestamp) ? new Date(Math.round(Number(event.timestamp) * 1000)).toISOString() : new Date().toISOString());

const KIND = {
  sent: "sent", delivered: "delivered", delayed: "delayed", rejected: "rejected", bounce: "bounce", dropped: "bounce",
  spamreport: "complaint", unsubscribe: "unsubscribe", group_unsubscribe: "unsubscribe", open: "open", click: "click",
};
const kindOf = (event) => {
  const name = String(event?.event || "");
  return Object.prototype.hasOwnProperty.call(KIND, name) ? KIND[name] : null;
};
const isEngagement = (kind) => kind === "open" || kind === "click";

/** A bounce that says the address is dead (SES says so; SendGrid: not "blocked", and only drops of bounced addresses). */
function isPermanent(event) {
  if (typeof event.permanent === "boolean") return event.permanent;
  if (event.event === "dropped") return /bounced address/i.test(String(event.reason || ""));
  return String(event.type || "") !== "blocked";
}

/**
 * Opens and clicks have ONE source. Email with a recipient row (campaigns, bulk email, workflow emails) carries the
 * CRM's own pixel and links (tracking.js), whatever service or mailbox sent it, so the email service's own open / click
 * reports about it are dropped here: counting both would count every open twice, and image proxies (Apple Mail, Gmail)
 * would add to both. Only email the CRM does not track itself (one-to-one) uses the service's reports.
 */
const isCrmTracked = (rec) => Boolean(rec?.unsub_token);

/**
 * One event onto its recipient row. Returns null for events we do not use, else
 *   { kind, recipient: {fields to set}, counters: { campaign counter: change }, contact: {...} | null, first, guard }
 * `rec` is the current row. Every change depends on what the row already says, so an event delivered twice or out of
 * order changes nothing the second time: a permanent bounce is final, a temporary one gives way to a delivery.
 */
function mapEvent(event, rec = {}) {
  const kind = kindOf(event);
  if (!kind) return null;
  const at = eventTime(event);
  const reason = String(event.reason || "").slice(0, 300);
  const out = { kind, recipient: {}, counters: {}, contact: null, first: false, guard: null };

  // Any SES report but "rejected" proves the email was accepted. A row still "sending" keeps that proof, and one failed
  // because its worker died (nobody knew whether it went out) becomes what it really is.
  if (event.provider === "ses" && kind !== "rejected" && rec.status !== "sent") {
    if (!rec.accepted_at) out.recipient.accepted_at = at;
    if (!rec.provider_message_id && event.sg_message_id) out.recipient.provider_message_id = String(event.sg_message_id);
    if (rec.status === "failed" && rec.interrupted) {
      Object.assign(out.recipient, { status: "sent", interrupted: false, error: null, sent_at: rec.sent_at || at });
      Object.assign(out.counters, { sent_count: 1, failed_count: -1 });
    }
  }

  switch (kind) {
    case "sent":
      return out;
    case "delivered":
      if (rec.hard_bounced || (rec.delivered && rec.delivered_at)) return out;
      Object.assign(out.recipient, { delivered: true, delivered_at: at, ...(rec.bounced ? { bounced: false, bounce_cleared_at: at } : {}) });
      if (!rec.delivered) out.counters.delivered_count = 1;
      if (rec.bounced) out.counters.bounce_count = -1;
      return out;
    case "delayed":
      if (!rec.delivered && !rec.bounced) Object.assign(out.recipient, { delayed_at: at, delay_reason: reason });
      return out;
    case "bounce": {
      const permanent = isPermanent(event);
      // A temporary bounce after the delivery is an auto-reply (out of office), not a failure.
      if (rec.hard_bounced || (!permanent && (rec.delivered || rec.bounced))) return out;
      Object.assign(out.recipient, {
        bounced: true, hard_bounced: permanent, delivered: false, bounced_at: at, bounce_type: String(event.type || event.event), bounce_reason: reason,
        ...(event.sub_type ? { bounce_sub_type: String(event.sub_type).slice(0, 60) } : {}),
      });
      if (!rec.bounced) out.counters.bounce_count = 1;
      out.first = !rec.bounced;
      if (permanent) {
        out.counters.hard_bounce_count = 1;
        if (rec.delivered) out.counters.delivered_count = -1;
        out.contact = { email_bounced: true, email_bounced_at: at, "dnd_settings.email": true };
        out.guard = { hard_bounces: 1 };
      }
      return out;
    }
    case "rejected":
      if (rec.rejected) return out;
      Object.assign(out.recipient, { status: "failed", rejected: true, delivered: false, error: reason || "The email service refused this email." });
      if (rec.status === "sent") Object.assign(out.counters, { sent_count: -1, failed_count: 1 });
      return out;
    case "complaint":
      out.contact = { "dnd_settings.email": true, email_spam_reported_at: at };
      if (rec.spam_reported) return out;
      Object.assign(out.recipient, { spam_reported: true, spam_reported_at: at });
      out.counters.spam_count = 1;
      out.first = true;
      out.guard = { complaints: 1 };
      return out;
    case "unsubscribe":
      out.contact = { "dnd_settings.email": true, email_unsubscribed_at: at };
      if (rec.unsubscribed) return out;
      Object.assign(out.recipient, { unsubscribed: true, unsubscribed_at: at });
      out.counters.unsubscribe_count = 1;
      return out;
    case "open":
      Object.assign(out.recipient, {
        opened: true, last_opened_at: at, ...(rec.opened ? {} : { opened_at: at }),
        ...(event.machine && rec.opened ? {} : { open_count: FieldValue.increment(1) }),
      });
      if (!rec.opened) out.counters.open_count = 1;
      out.first = !rec.opened;
      return out;
    default: // click
      Object.assign(out.recipient, {
        clicked: true, click_count: FieldValue.increment(1), last_clicked_at: at, ...(rec.clicked ? {} : { clicked_at: at }),
        ...(rec.opened ? {} : { opened: true, opened_at: at, open_count: FieldValue.increment(1) }),
      });
      if (!rec.clicked) out.counters.click_count = 1;
      if (!rec.opened) out.counters.open_count = 1;
      out.first = !rec.clicked;
      return out;
  }
}

/** One event onto the email's conversation entry (Activity): the fields to set, or null when it changes nothing. */
function mapActivityEvent(event, a = {}) {
  const kind = kindOf(event);
  const at = eventTime(event);
  const reason = String(event.reason || "").slice(0, 300);
  const dead = a.bounce_type === "Permanent";
  switch (kind) {
    case "delivered":
      if (dead || a.status === "delivered" || a.status === "failed") return null;
      return { status: "delivered", delivered_at: at, ...(a.status === "undelivered" ? { error: null, failed_at: null, bounce_type: null } : {}) };
    case "delayed":
      return ["delivered", "undelivered", "failed"].includes(a.status) ? null : { delayed_at: at, delay_reason: reason };
    case "bounce": {
      const permanent = isPermanent(event);
      if (dead || (!permanent && ["delivered", "undelivered", "failed"].includes(a.status))) return null;
      return { status: "undelivered", failed_at: at, error: reason || "The email bounced.", bounce_type: permanent ? "Permanent" : "Transient" };
    }
    case "rejected":
      return a.status === "failed" ? null : { status: "failed", failed_at: at, error: reason || "The email service refused this email." };
    case "complaint":
      return a.spam_reported_at ? null : { spam_reported_at: at };
    case "unsubscribe":
      return a.unsubscribed_at ? null : { unsubscribed_at: at };
    case "open":
      return { opened_at: a.opened_at || at, last_opened_at: at, ...(event.machine && a.opened_at ? {} : { open_count: FieldValue.increment(1) }) };
    case "click":
      return { clicked_at: a.clicked_at || at, last_clicked_at: at, click_count: FieldValue.increment(1), ...(a.opened_at ? {} : { opened_at: at, open_count: FieldValue.increment(1) }) };
    default:
      return null;
  }
}

/** What a bounce, a spam report or an opt-out of a one-to-one email means for the contact. */
const contactPatchOf = (event) => mapEvent({ ...event, provider: null })?.contact || null;

// ---- finding the email ------------------------------------------------------------------------------------------

/** The service's own message id (SendGrid events add ".<filter suffix>" to it). */
const messageIdOf = (event) => (event.provider === "ses" ? String(event.sg_message_id || "") : String(event.sg_message_id || "").split(".")[0]);
const SAFE_ID = /^[A-Za-z0-9_-]{6,128}$/;
const eventIdOf = (event) => String(event.sg_event_id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120);

async function findRecipient(event) {
  const rid = typeof event.recipient_id === "string" ? event.recipient_id : "";
  if (SAFE_ID.test(rid)) {
    const snap = await db.collection("CampaignRecipient").doc(rid).get();
    if (snap.exists) return snap;
  }
  const msgId = messageIdOf(event);
  if (msgId.length >= 8) {
    const q = await db.collection("CampaignRecipient").where("provider_message_id", "==", msgId).limit(1).get();
    if (!q.empty) return q.docs[0];
  }
  return null;
}

/** The outgoing email in a conversation that this event is about (its own record id, else the service's message id). */
async function findActivity(event) {
  const msgId = messageIdOf(event);
  const isEmail = (d) => d.type === "email" && d.direction === "outbound";
  if (SAFE_ID.test(String(event.message_ref || ""))) {
    const snap = await db.collection("Activity").doc(String(event.message_ref)).get();
    if (snap.exists && isEmail(snap.data()) && (!snap.data().provider_message_id || snap.data().provider_message_id === msgId)) return snap;
  }
  if (msgId.length < 8) return null;
  const q = await db.collection("Activity").where("provider_message_id", "==", msgId).limit(3).get();
  return q.docs.find((d) => isEmail(d.data())) || null;
}

/** Does the event belong to this record? What an event says about itself is checked against the record, never trusted. */
async function mismatch(event, record, allows) {
  const tag = String(event.sub_account_id || "");
  if (tag && tag !== "platform" && tag !== record.sub_account_id) return "account_mismatch";
  if (event.campaign_id && record.campaign_id && String(event.campaign_id) !== record.campaign_id) return "campaign_mismatch";
  if (event.provider === "ses" && record.provider_message_id && record.provider_message_id !== messageIdOf(event)) return "message_mismatch";
  if (allows && !(await allows(record.sub_account_id))) return "not_allowed";
  return null;
}

/** Is the event about this address? (a Cc'd address that bounced says nothing about the contact) */
function concerns(event, email) {
  const list = Array.isArray(event.addresses) ? event.addresses : event.email ? [String(event.email).trim().toLowerCase()] : [];
  return !list.length || !email || list.includes(String(email).trim().toLowerCase());
}

// ---- applying ---------------------------------------------------------------------------------------------------

/**
 * One event on one record, in one transaction, so it counts once: opens, clicks and everything SendGrid sends leave a
 * receipt per event id; the rest only counts when the record did not say so already. `map(current)` -> { patch,
 * contact }: the fields to set on the record and (when it is of the same sub-account and address) on the contact.
 */
function applyOnce(event, snap, { contactId, subAccountId, map }) {
  const receipt = event.provider !== "ses" || isEngagement(kindOf(event)) ? db.collection("SendgridEvent").doc(eventIdOf(event)) : null;
  return db.runTransaction(async (tx) => {
    if (receipt && (await tx.get(receipt)).exists) return { outcome: "duplicate" };
    const fresh = await tx.get(snap.ref);
    if (!fresh.exists) return { outcome: "unknown_recipient" };
    const record = fresh.data();
    const mapped = map(record);
    const cref = mapped.contact && contactId ? db.collection("Contact").doc(contactId) : null;
    const contact = cref ? await tx.get(cref) : null;
    if (receipt) {
      tx.create(receipt, {
        event: String(event.event), recipient_id: snap.id, campaign_id: record.campaign_id || null,
        sub_account_id: subAccountId || null, received_at: new Date().toISOString(), expires_at: new Date(Date.now() + RECEIPT_MS),
      });
    }
    const patch = mapped.patch || {};
    const changes = Object.keys(patch).length > 0;
    if (changes) tx.update(snap.ref, patch);
    const contactToo = Boolean(contact?.exists) && contact.data().sub_account_id === subAccountId && concerns(event, contact.data().email);
    if (contactToo) tx.update(cref, mapped.contact);
    return { outcome: changes || contactToo || receipt ? "applied" : "no_change", mapped, record };
  });
}

async function applyToRecipient(event, snap, rec) {
  const kind = kindOf(event);
  if (isEngagement(kind) && isCrmTracked(rec)) return "tracked_by_crm";
  const { outcome, mapped, record } = await applyOnce(event, snap, {
    contactId: rec.contact_id, subAccountId: rec.sub_account_id,
    map: (current) => {
      const m = mapEvent(event, current);
      return { ...m, patch: m.recipient };
    },
  });
  if (!record) return outcome;
  for (const [field, by] of Object.entries(mapped.counters)) if (by) await bumpCampaign(record.campaign_id, field, record, by);
  if (mapped.guard && record.email_account === "platform") await emailGuard.count(record.sub_account_id, mapped.guard);
  if (mapped.first) await emailTimeline(kind, snap.id, record, { at: eventTime(event), detail: kind === "click" ? event.url : event.reason });
  return outcome;
}

async function applyToActivity(event, snap, a) {
  const single = a.contact_email && !String(a.contact_email).includes(",") ? a.contact_email : "";
  const { outcome } = await applyOnce(event, snap, {
    contactId: a.contact_id, subAccountId: a.sub_account_id,
    map: (current) => ({ patch: concerns(event, single) ? mapActivityEvent(event, current) : null, contact: contactPatchOf(event) }),
  });
  return outcome;
}

/** Reports worth asking SNS for again when the email's own record is not written yet (one is on its way: message_ref). */
const WORTH_RETRYING = new Set(["bounce", "complaint", "rejected"]);
const worthRetrying = (event, kind) => WORTH_RETRYING.has(kind) || (Boolean(event.message_ref) && kind !== "sent");

/**
 * Apply one event (SendGrid's, or a normalized SES one) to the email it is about: its recipient row, or the one-to-one
 * email in a conversation. `allows(subAccountId)`: may the source of this event touch that sub-account (SES topics).
 * Returns a short outcome string.
 */
async function applyEvent(event, { allows = null } = {}) {
  if (!event || typeof event !== "object") return "invalid";
  if (!eventIdOf(event)) return "no_event_id";
  const kind = kindOf(event);
  if (!kind) return "ignored";

  const recSnap = await findRecipient(event);
  if (recSnap) {
    const rec = recSnap.data();
    const wrong = await mismatch(event, rec, allows);
    if (wrong) return wrong;
    const outcome = await applyToRecipient(event, recSnap, rec);
    // The conversation shows a campaign / workflow email as not delivered too; its delivery and opens stay on the row.
    if (event.provider === "ses" && outcome === "applied" && (kind === "bounce" || kind === "rejected")) {
      const act = await findActivity(event);
      if (act && act.data().sub_account_id === rec.sub_account_id) await applyToActivity(event, act, act.data());
    }
    return outcome;
  }
  if (event.provider !== "ses") return "unknown_recipient";

  const act = await findActivity(event);
  if (act) return (await mismatch(event, act.data(), allows)) || applyToActivity(event, act, act.data());
  const recent = event.sent_at && Date.now() - event.sent_at < RETRY_WINDOW_MS;
  if (recent && worthRetrying(event, kind) && event.sub_account_id && event.sub_account_id !== "platform") return RETRY_SOON;
  return "unknown_recipient";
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
      // Only SES events, normalized by us, may say which service they come from.
      const r = await applyEvent(e && typeof e === "object" ? { ...e, provider: "sendgrid", permanent: undefined, addresses: undefined, message_ref: undefined } : e);
      outcome[r] = (outcome[r] || 0) + 1;
    } catch (err) {
      console.error("[sendgridEvents] event failed:", err?.message);
      outcome.error = (outcome.error || 0) + 1;
    }
  }
  return res.status(200).json({ received: events.length, ...outcome });
}
const sendgridEvents = onRequest({ cors: false, timeoutSeconds: 120 }, sendgridEventsHandler);

/** A/B tests whose wait is over, and winner sends a worker did not finish (it stopped, or ran out of time). */
async function abWinnerSweep() {
  const marketing = require("../marketing");
  const now = new Date().toISOString();
  const [testing, unfinished] = await Promise.all(["testing", "sending_winner"].map((s) => db.collection("Campaign").where("ab_status", "==", s).get()));
  const due = [
    ...testing.docs.filter((d) => String(d.data().ab_decide_at || "") <= now),
    ...unfinished.docs.filter((d) => d.data().ab_lease_until && d.data().ab_lease_until <= now),
  ].slice(0, 5);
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
  verifySignature, mapEvent, mapActivityEvent, applyEvent, isCrmTracked, publicKeyObject, RETRY_SOON,
  assignVariants: ab.assignVariants, pickWinner: ab.pickWinner, normalizeAbTest: ab.normalizeAbTest,
};
