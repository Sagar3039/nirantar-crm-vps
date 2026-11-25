/**
 * Scheduled messages ("Schedule Send" in the conversation composer).
 *
 *   scheduleMessage (callable)  op "create" | "update" | "cancel" -> ScheduledMessage docs (client-locked collection)
 *   sendScheduledMessages (every minute) claims due docs and sends them through the SAME code paths as a live send
 *     (twilioMessaging.performSmsSend / email.performEmailSend), so DND, billing, rate limits, sender numbers,
 *     attachments and the outbound Activity are identical. The Activity carries scheduled_message_id.
 *
 * ScheduledMessage { sub_account_id, agency_id, contact_id, contact_name, channel: sms|whatsapp|email, to, from,
 *   mailbox_provider, subject, body, attachments[], send_at (ISO), status: scheduled|sending|sent|failed|canceled,
 *   error, activity_id, created_by, created_by_name, created_at, updated_at, sent_at }
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { db } = require("../lib/admin");
const { requireActiveUser, requireAccountAccess, loadSubAccount, isAdminOf, canSendMessages, assertCanSendMessages } = require("../lib/guard");
const { MAILBOX_SECRETS } = require("../mailbox");
const { validateSchedule, cleanAttachments, isChannelDnd, dndRefusalMessage, userCanAccessSubAccount, plainEmailError } = require("./helpers");

const COLL = "ScheduledMessage";
const MAX_PENDING_PER_CONTACT = 50;
const BATCH = 40;
const MAX_RATE_LIMITED = 60; // sweeps (minutes) a message may wait for the send limit

function contactName(c) {
  return `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || c.email || c.phone || "";
}

function bad(message) {
  return new HttpsError("invalid-argument", message);
}

/** Recipient for the channel, read from the contact at scheduling time. */
function recipientFor(contact, channel) {
  if (channel === "email") {
    const email = String(contact.email || "").trim();
    if (!email) throw new HttpsError("failed-precondition", "This contact has no email address.");
    return email;
  }
  const phone = String(contact.phone || "").trim();
  if (!phone) throw new HttpsError("failed-precondition", "This contact has no phone number.");
  return phone;
}

const scheduleMessage = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  const data = request.data || {};
  const accountId = await requireAccountAccess(request, data.accountId);
  const sub = await loadSubAccount(accountId);
  const profile = { ...caller.profile, uid: caller.uid };
  const op = String(data.op || "create");
  const now = new Date().toISOString();

  if (op === "cancel" || op === "update") {
    const ref = db.collection(COLL).doc(String(data.id || ""));
    const snap = await ref.get();
    if (!snap.exists || snap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "Scheduled message not found.");
    const cur = snap.data();
    // Someone else's scheduled message goes out under their name: only they or an admin here may change or cancel it.
    if (cur.created_by !== caller.uid && !isAdminOf(profile, accountId, sub)) {
      throw new HttpsError("permission-denied", "Only the person who scheduled this message or an admin of this sub-account can change or cancel it.");
    }
    // Editing writes what will be sent, so it needs the channel's send permission too (cancelling never sends).
    if (op === "update") assertCanSendMessages(profile, accountId, cur.channel, sub);
    if (cur.status !== "scheduled" && !(op === "cancel" && cur.status === "failed")) {
      throw new HttpsError("failed-precondition", `This message is already ${cur.status}.`);
    }
    if (op === "cancel") {
      await ref.update({ status: "canceled", canceled_by: request.auth.uid, updated_at: now });
      return { id: ref.id, status: "canceled" };
    }
    let v;
    try {
      v = validateSchedule({ ...cur, ...pick(data, ["body", "subject", "send_at", "attachments"]), channel: cur.channel });
    } catch (err) {
      throw bad(err.message);
    }
    let attachments = cur.attachments || [];
    if (data.attachments !== undefined) {
      try { attachments = cleanAttachments(data.attachments, accountId); } catch (err) { throw bad(err.message); }
    }
    await ref.update({ body: v.body, subject: v.subject, send_at: v.sendAtIso, attachments, updated_at: now, updated_by: request.auth.uid });
    return { id: ref.id, status: "scheduled", send_at: v.sendAtIso };
  }

  if (op !== "create") throw bad('op must be "create", "update" or "cancel".');

  let v;
  let attachments;
  try {
    v = validateSchedule(data);
    attachments = cleanAttachments(data.attachments, accountId);
  } catch (err) {
    throw bad(err.message);
  }
  // The same check as a live send of this channel (viewers, "Send SMS messages" / "Send emails to contacts").
  assertCanSendMessages(profile, accountId, v.channel, sub);

  const contactId = String(data.contactId || "");
  const cSnap = contactId ? await db.collection("Contact").doc(contactId).get() : null;
  if (!cSnap?.exists || cSnap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "Contact not found in this sub-account.");
  const contact = { id: cSnap.id, ...cSnap.data() };
  const dndChannel = v.channel === "email" ? "email" : v.channel;
  if (isChannelDnd(contact, dndChannel)) throw new HttpsError("failed-precondition", dndRefusalMessage(contact, dndChannel));

  const pending = await db.collection(COLL).where("sub_account_id", "==", accountId).where("contact_id", "==", contactId).where("status", "==", "scheduled").get();
  if (pending.size >= MAX_PENDING_PER_CONTACT) throw new HttpsError("resource-exhausted", "This contact already has 50 scheduled messages.");

  const senderEmail = caller.profile?.email || request.auth.token?.email || "";
  const doc = {
    sub_account_id: accountId,
    agency_id: sub?.agency_id || null,
    contact_id: contactId,
    contact_name: contactName(contact),
    channel: v.channel,
    to: recipientFor(contact, v.channel),
    from: v.channel === "sms" && typeof data.from === "string" ? data.from.slice(0, 40) : null,
    mailbox_provider: v.channel === "email" && ["google", "microsoft"].includes(data.mailboxProvider) ? data.mailboxProvider : null,
    subject: v.subject,
    body: v.body,
    attachments,
    send_at: v.sendAtIso,
    status: "scheduled",
    created_by: request.auth.uid,
    created_by_name: caller.profile?.display_name || caller.profile?.name || caller.profile?.full_name || (senderEmail ? senderEmail.split("@")[0] : "Agent"),
    created_by_email: senderEmail,
    created_at: now,
    updated_at: now,
  };
  const ref = await db.collection(COLL).add(doc);
  return { id: ref.id, status: "scheduled", send_at: v.sendAtIso };
});

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

/** Claims one due message (scheduled -> sending) so two overlapping runs can never send it twice. */
async function claim(ref) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().status !== "scheduled") return null;
    tx.update(ref, { status: "sending", claimed_at: new Date().toISOString() });
    return { id: snap.id, ...snap.data() };
  });
}

/** Sends one claimed message. Returns { activityId } or throws. */
async function sendOne(msg) {
  const [userSnap, sub] = await Promise.all([db.collection("Users").doc(msg.created_by).get(), loadSubAccount(msg.sub_account_id)]);
  const profile = userSnap.exists ? userSnap.data() : null;
  // Checked again at send time: the author may have lost the permission (or been disabled here) since scheduling.
  if (!userCanAccessSubAccount(profile, sub, msg.created_by, { forSending: true })
    || !canSendMessages({ ...profile, uid: msg.created_by }, msg.sub_account_id, msg.channel, sub)) {
    throw new HttpsError("permission-denied", "The person who scheduled this message is inactive or can no longer message this sub-account.");
  }
  const sender = { uid: msg.created_by, profile, token: { email: profile.email || msg.created_by_email || "" } };
  const common = { contactId: msg.contact_id, attachments: msg.attachments || [], senderName: msg.created_by_name, scheduledMessageId: msg.id };

  if (msg.channel === "email") {
    const { performEmailSend } = require("../email");
    const res = await performEmailSend(msg.sub_account_id, sender, {
      ...common,
      to: msg.to,
      subject: msg.subject,
      text: msg.body,
      subAccountId: msg.sub_account_id,
      mailboxProvider: msg.mailbox_provider || undefined,
    });
    return { activityId: res.activityId || null };
  }
  const { performSmsSend } = require("../twilioMessaging");
  const res = await performSmsSend(msg.sub_account_id, sender, {
    ...common,
    to: msg.channel === "whatsapp" ? `whatsapp:${String(msg.to).replace(/^whatsapp:/, "")}` : msg.to,
    from: msg.channel === "sms" ? msg.from || undefined : undefined,
    message: msg.body,
  });
  return { activityId: res.activityId || null };
}

/**
 * The per-minute send limit (lib/rateLimit.js), which clears by itself. A wallet that can't pay has the same error code
 * but needs a person: that message fails and says so instead of waiting here forever.
 */
const isRateLimit = (err) => err?.code === "resource-exhausted" && /^too many /i.test(String(err?.message || ""));

/** One sweep: sends every due message (bounded). Exported for tests. */
async function runDueScheduledMessages({ nowIso = new Date().toISOString(), batch = BATCH } = {}) {
  const snap = await db.collection(COLL).where("status", "==", "scheduled").where("send_at", "<=", nowIso).orderBy("send_at").limit(batch).get();
  const result = { sent: 0, failed: 0, retried: 0 };
  for (const d of snap.docs) {
    const msg = await claim(d.ref);
    if (!msg) continue;
    try {
      const { activityId } = await sendOne(msg);
      await d.ref.update({ status: "sent", sent_at: new Date().toISOString(), activity_id: activityId, error: null });
      result.sent++;
    } catch (err) {
      if (isRateLimit(err) && (Number(msg.rate_limited) || 0) < MAX_RATE_LIMITED) {
        // Rate limited this minute: put it back, the next sweep sends it.
        await d.ref.update({ status: "scheduled", claimed_at: null, rate_limited: (Number(msg.rate_limited) || 0) + 1 });
        result.retried++;
        continue;
      }
      const reason = msg.channel === "email" ? plainEmailError(err) : String(err?.message || "Failed to send");
      await d.ref.update({ status: "failed", error: reason.slice(0, 500), failed_at: new Date().toISOString() });
      result.failed++;
    }
  }
  return result;
}

const sendScheduledMessages = onSchedule(
  { schedule: "every 1 minutes", timeoutSeconds: 300, secrets: MAILBOX_SECRETS, retryCount: 0 },
  async () => {
    const r = await runDueScheduledMessages();
    if (r.sent || r.failed || r.retried) console.log("[scheduledMessages] sweep:", r);
  }
);

module.exports = { cloudFunctions: { scheduleMessage, sendScheduledMessages }, runDueScheduledMessages, sendOne };
