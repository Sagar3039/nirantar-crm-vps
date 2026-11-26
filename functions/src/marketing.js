/**
 * Email and SMS campaigns: sending (now, at a scheduled time, A/B subject test), test emails, statistics.
 *
 * How a campaign is sent, so that nobody gets it twice and a stopped worker loses nothing:
 *   1. claimCampaign: one worker holds the campaign (status "sending", lease_until longer than a function can run).
 *   2. buildAudience writes one CampaignRecipient per contact (its id comes from the campaign and the contact, so there
 *      is only ever one): pending | held_for_winner (A/B) | skipped with the reason.
 *   3. sendRows takes pending rows: pending -> sending (claimed in a transaction) -> sent | failed | skipped. An email the
 *      service refused for going too fast goes back to pending and is tried again, slower. A row left in "sending" by
 *      a worker that died is never sent again (settleInterrupted).
 *   4. Out of time: the campaign stays "sending" and campaignScheduler continues it within a minute. The account can't
 *      send (paused, out of quota, not verified, empty wallet) or the workspace is stopped for bounces / spam reports
 *      (growth/emailGuard.js): the campaign is paused with one plain message and Send continues with the rest.
 *
 * Email goes through the person's connected Gmail / Outlook when they have one, else through the account
 * lib/emailSender.js picks for the sub-account. CampaignDispatch/<campaignId> (server only) remembers who sent it.
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { requireActiveUser, requireAccountAccess, requirePermission, requireString } = require("./lib/guard");
const { enforceRateLimit } = require("./lib/rateLimit");
const { db } = require("./lib/admin");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { FieldValue } = require("firebase-admin/firestore");
const { sendFromMailbox, resolveSendingMailbox, MAILBOX_SECRETS } = require("./mailbox");
const { renderTemplate, loadMergeContext, loadAccountMergeData } = require("./lib/templateRender");
const { deliverSms } = require("./twilioMessaging");
const { instrumentEmail, unsubscribeHeaders, newToken } = require("./tracking");
const { normalizeAbTest, assignVariants, pickWinner } = require("./growth/abTest");
const emailGuard = require("./growth/emailGuard");
const volume = require("./lib/volumeEmail");
const { emailFailureReason, emailSendProblem } = require("./lib/deliveryReason");
const { isAdminOf, canReachSubAccount } = require("./lib/guard");
const crypto = require("node:crypto");

// ─── constants ───────────────────────────────────────────────────────────────
const EMAIL_RATE_LIMIT = 60;
const MAX_RECIPIENTS = 2000;
const CONTACT_PAGE = 1000;
const SEND_CONCURRENCY = 10;
const WRITE_CHUNK = 400;
const SENDING_LOCK_MS = 30 * 60 * 1000;
const LEASE_MS = 10 * 60 * 1000; // longer than a function can run
const RUN_BUDGET_MS = 7 * 60 * 1000; // one scheduler run
const CALLABLE_BUDGET_MS = 45 * 1000; // the browser waits 70 seconds; the scheduler continues what is left
const RUNS_PER_TICK = 5;
const WINNER_RETRY_MS = 30 * 60 * 1000;
const GUARD_EVERY = 10; // chunks between two looks at the workspace's bounce / spam rate
const BREAKER_MIN_SENT = 50; // a single campaign pauses at this bounce rate even before the workspace's own limit
const BREAKER_RATE = 0.04;
const TRANSIENT_DB = new Set([4, 8, 10, 13, 14]); // Firestore: deadline, quota, aborted, internal, unavailable
const INTERRUPTED = "Interrupted (server restart) - not retried to avoid a duplicate message.";
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const iso = (ms) => new Date(ms).toISOString();
const num = (v) => Number(v) || 0;

// ─── helpers ─────────────────────────────────────────────────────────────────

function isValidEmail(v) {
  return typeof v === "string" && EMAIL_REGEX.test(v.trim());
}

/** The contacts a campaign targets, a page at a time (an account can have far more contacts than a campaign may reach). */
async function* contactPages(accountId, target) {
  if (target?.mode === "ids") {
    const ids = Array.isArray(target.contactIds) ? target.contactIds.map(String).filter(Boolean) : [];
    for (let i = 0; i < ids.length; i += 25) {
      const snaps = await Promise.all(ids.slice(i, i + 25).map((id) => db.collection("Contact").doc(id).get()));
      yield snaps.filter((s) => s.exists && s.data().sub_account_id === accountId).map((s) => ({ id: s.id, ...s.data() }));
    }
    return;
  }
  const mode = target?.mode || "all";
  const tag = mode === "tagged" ? String(target.tag || "").trim().toLowerCase() : "";
  if (mode !== "all" && !tag) return;
  const query = db.collection("Contact").where("sub_account_id", "==", accountId).orderBy("__name__").limit(CONTACT_PAGE);
  for (let snap = await query.get(); !snap.empty; snap = await query.startAfter(snap.docs[snap.docs.length - 1]).get()) {
    const page = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    yield tag ? page.filter((c) => (c.tags || []).some((t) => String(t).toLowerCase() === tag)) : page;
    if (snap.size < CONTACT_PAGE) return;
  }
}

const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/**
 * Email Templates are plain text (typed in a text box), campaigns accept HTML. Plain text dropped into an HTML
 * email loses every line break and shows links as dead text, so plain text is converted: escaped, line breaks
 * kept, bare http(s) links made clickable. Anything that already looks like HTML is left alone.
 */
function toEmailHtml(content) {
  const text = String(content || "");
  if (/<\/?(?:p|div|br|a|b|i|u|strong|em|ul|ol|li|table|thead|tbody|tr|td|th|span|h[1-6]|img|html|body|head|style|font|center|hr|blockquote)\b[^>]*>/i.test(text)) return text;
  return plainTextEmailHtml(text);
}

/** Text written as plain text: always escaped (a "<b>" in it shows as typed), line breaks kept, links clickable. */
function plainTextEmailHtml(content) {
  const withLinks = escHtml(String(content || "")).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1">$1</a>');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap">${withLinks}</div>`;
}

/**
 * Merge tags in HTML are escaped, so a contact named "<b>x" cannot inject markup into the email.
 * `contactOrContext` is a contact doc or a full merge context (see lib/templateRender loadMergeContext).
 */
function renderHtml(content, contactOrContext) {
  return renderTemplate(content || "", contactOrContext, { escape: escHtml });
}

// One cache per campaign object (sub-account, custom values, custom fields, trigger links, the sending account), so a
// 2000-recipient send loads them once.
const campaignMergeCache = new WeakMap();

function campaignTexts(campaign) {
  return [campaign.content, campaign.subject, campaign.name, campaign.preview_text, campaign.ab_test?.subject_b];
}

function mergeCacheFor(campaign, accountId) {
  let c = campaignMergeCache.get(campaign);
  if (!c) {
    c = { account: {}, users: new Map(), ready: null, service: null };
    c.ready = loadAccountMergeData(accountId, { texts: campaignTexts(campaign), cache: c.account }).catch(() => null);
    campaignMergeCache.set(campaign, c);
  }
  return c;
}

/** Merge context for one campaign recipient ({{user.*}} = the contact's assigned user, else the sender). */
async function recipientContext(campaign, accountId, contact, sender) {
  const c = mergeCacheFor(campaign, accountId);
  await c.ready;
  return loadMergeContext({
    subAccountId: accountId, contact, texts: campaignTexts(campaign), account: c.account, userCache: c.users,
    fallbackUser: sender && (sender.name || sender.email) ? { name: sender.name || "", email: sender.email || "" } : null,
  });
}

/** The account that carries this campaign's email when it does not go through a mailbox (lib/emailSender.js). */
function serviceFor(campaign, accountId) {
  const c = mergeCacheFor(campaign, accountId);
  if (!c.service) c.service = volume.resolveSender(accountId, { from: campaign.from_email || null, senderName: campaign.from_name || "" });
  return c.service;
}

/**
 * What carries an email: { mailbox } (the person's connected Gmail / Outlook: the chosen one, else their default) or
 * { service } (lib/emailSender.js). `problem` says in plain words why neither can.
 */
async function transportFor(campaign, accountId, senderId) {
  let mailbox;
  try {
    mailbox = await resolveSendingMailbox(senderId, campaign.mailbox_provider || null);
  } catch (err) {
    if (err?.code === "failed-precondition") return { problem: err.message }; // the chosen mailbox is not connected any more
    throw err;
  }
  if (mailbox) return { mailbox };
  const service = await serviceFor(campaign, accountId);
  return service.ready ? { service } : { problem: service.problem || "Email isn't set up for this account yet." };
}

/** Rough text alternative for an HTML email (block builder output). */
function htmlToText(html) {
  return String(html || "")
    .replace(/<(style|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|h[1-6]|tr|div)>/gi, "\n")
    .replace(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, "$2 ($1)")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function renderPlain(content, contact) {
  return renderTemplate(content || "", contact);
}

const isDnd = (contact, channel) => Boolean(contact?.dnd_settings?.all || contact?.dnd_settings?.[channel]);

/** Prepays one email where the platform pays for it: { ticket }, or { refusal } (billing says no) for this account. */
async function prepayEmail(accountId, account, originKey) {
  const hooks = require("./billing/hooks");
  if (!hooks.checkCanSend) return { ticket: null };
  try {
    return { ticket: (await hooks.checkCanSend(accountId, { service: "email", account, units: 1, originKey })) || null };
  } catch (err) {
    const busy = err?.code === "unavailable"; // billing could not answer: the same email can go a moment later
    return { refusal: { ok: false, reason: err.message, throttled: busy, stop: busy ? null : err?.code === "resource-exhausted" ? "wallet" : "account" } };
  }
}

/**
 * Sends one email of a campaign (or of a bulk action: marketing is its email engine too).
 * `onReady({ links, subject, email_account })`: called when the email is about to go out, to claim the recipient's row; false = it was
 * already sent. Returns { ok, reason, ... }, and for a failure that is not about this recipient:
 *   throttled: true        sent too fast, nothing was accepted: the same email can go out a moment later
 *   stop: "account" | "wallet"   nothing can be sent right now: stop the loop
 */
async function sendEmailToContact({ campaign, contact, senderEmail, senderName, accountId, senderId, recipientId, unsubToken, subjectOverride, category = "campaign", onReady = null, attachments = [] }) {
  const to = String(contact.email || "").trim();
  if (!isValidEmail(to)) return { ok: false, reason: "no_valid_email", contactId: contact.id };
  const { mailbox, service, problem } = await transportFor(campaign, accountId, senderId);
  if (problem) return { ok: false, reason: problem, stop: "account", contactId: contact.id };

  const ctx = await recipientContext(campaign, accountId, contact, { name: senderName, email: senderEmail });
  let baseHtml = renderHtml(toEmailHtml(campaign.content || ""), ctx);
  if (campaign.preview_text) baseHtml = `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escHtml(renderPlain(campaign.preview_text, ctx))}</div>${baseHtml}`;
  const baseText = renderPlain(htmlToText(campaign.content || ""), ctx).trim();
  const subject = renderPlain(subjectOverride || campaign.subject || campaign.name || "", ctx).replace(/[\r\n]+/g, " ").trim() || "(no subject)";
  const { html, text, links } = instrumentEmail({ html: baseHtml, text: baseText, recipientId, unsubToken });
  const headers = unsubscribeHeaders(unsubToken);
  const hooks = require("./billing/hooks");
  const pacer = service ? volume.pacerFor(service, accountId) : null;
  if (pacer) await pacer.take();
  if (onReady && !(await onReady({ links, subject, email_account: service?.account || null }))) return { ok: false, duplicate: true, reason: "already_sent", contactId: contact.id };

  let result;
  if (mailbox) {
    // The customer's own Gmail / Outlook: never metered, but a locked account sends nothing.
    try {
      if (hooks.checkNotLocked) await hooks.checkNotLocked(accountId);
    } catch (err) {
      return { ok: false, reason: err.message, stop: "account", contactId: contact.id };
    }
    try {
      const fromName = campaign.from_name || (await serviceFor(campaign, accountId).catch(() => null))?.fromName || senderName || "Nirantar CRM";
      result = await sendFromMailbox(mailbox, { to, subject, html, text, fromName, headers, ...(attachments.length ? { attachments } : {}) });
    } catch (err) {
      return { ok: false, reason: err.message, uncertain: Boolean(emailSendProblem(err).uncertain), contactId: contact.id };
    }
  } else {
    // Email through the platform's account is prepaid per message (given back when it was not accepted).
    const { ticket, refusal } = await prepayEmail(accountId, service.account, `cmp:${campaign.id || "x"}:${recipientId || contact.id}`);
    if (refusal) return { ...refusal, contactId: contact.id };
    try {
      const sent = await service.send({
        to, subject, html, text, headers, category, ...(attachments.length ? { attachments } : {}),
        disableTracking: true, // the CRM's own pixel and links are the one source of opens and clicks
        tags: { recipient_id: String(recipientId || ""), campaign_id: String(campaign.id || ""), sub_account_id: String(accountId || "") },
      });
      result = { provider: sent.provider || service.provider, id: sent.id || null, from: sent.from || service.fromEmail };
      pacer.ok();
    } catch (err) {
      if (ticket && hooks.releaseUsage) await hooks.releaseUsage(ticket, "provider_rejected");
      const p = emailSendProblem(err);
      if (p.kind === "throttle") pacer.slowDown();
      return { ok: false, reason: p.message, throttled: p.kind === "throttle", stop: p.kind === "account" ? "account" : null, uncertain: Boolean(p.uncertain), contactId: contact.id };
    }
    if (hooks.recordEmail) await hooks.recordEmail(accountId, 1, result.id || null, { account: service.account, ticket });
  }

  // The email is out: a conversation entry that could not be written must not make it look unsent.
  await db.collection("Activity").add({
    type: "email", title: subject, description: baseText, contact_id: contact.id,
    contact_name: contact.first_name && contact.last_name ? `${contact.first_name} ${contact.last_name}` : to,
    sub_account_id: accountId, owner_email: senderEmail, owner_name: senderName, sender_id: senderId, sender_name: senderName,
    sender_email: senderEmail, from_email: result.from || null, email_provider: result.provider || null,
    ...(service ? { email_account: service.account || null, ...(result.id ? { provider_message_id: String(result.id) } : {}) } : {}),
    ...(recipientId ? { campaign_recipient_id: recipientId } : {}),
    status: "sent", direction: "outbound", campaign_id: campaign.id, created_date: new Date().toISOString(),
  }).catch((err) => console.warn(`[marketing] email to ${contact.id} sent but not logged:`, err?.message));
  return { ok: true, contactId: contact.id, messageId: result.id, links, provider: result.provider, account: service?.account || null, subject };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SMS_CAMPAIGN_MAX = 400; // 60 texts / minute and a 9 minute function limit

async function sendSmsToContact({ campaign, contact, accountId, sender }) {
  const to = contact.phone;
  if (!to) return { ok: false, reason: "no_phone", contactId: contact.id };
  const ctx = await recipientContext(campaign, accountId, contact, sender);
  const body = renderPlain(campaign.content || "", ctx).trim();
  if (!body) return { ok: false, reason: "Message is empty after merge tags.", contactId: contact.id };

  // deliverSms formats the number (E.164), only accepts a sender number assigned to this sub-account and
  // registers the delivery-status webhook. When the 60/min limit is hit we wait for the next minute.
  let result;
  for (let attempt = 0; ; attempt++) {
    try {
      result = await deliverSms(accountId, { to, message: body.length > 1600 ? `${body.slice(0, 1597)}...` : body });
      break;
    } catch (err) {
      if (err?.code === "resource-exhausted" && attempt < 25) { await sleep(attempt === 0 ? 1000 : 3000); continue; }
      return { ok: false, reason: err?.message || "Send failed", contactId: contact.id };
    }
  }

  const name = sender?.name || "";
  await db.collection("Activity").add({
    type: result.isWhatsApp ? "whatsapp" : "sms",
    title: `SMS sent to ${String(result.formattedTo).replace("whatsapp:", "")}`,
    description: body,
    contact_id: contact.id,
    contact_name: `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || to,
    sub_account_id: accountId,
    owner_email: sender?.email || "", owner_name: name, sender_id: sender?.uid || null, sender_name: name, sender_email: sender?.email || "",
    status: "sent",
    provider_sid: result.sid,
    direction: "outbound",
    campaign_id: campaign.id,
    created_date: new Date().toISOString(),
  });

  return { ok: true, contactId: contact.id, messageId: result.sid };
}


// ─── sending ─────────────────────────────────────────────────────────────────

const recipients = () => db.collection("CampaignRecipient");
const rowsOf = (campaignId, status) => {
  const q = recipients().where("campaign_id", "==", campaignId);
  return status ? q.where("status", "==", status) : q;
};
/** Who sent a campaign: server only (a Campaign can be edited in the browser), read when the scheduler continues it. */
const dispatchRef = (campaignId) => db.collection("CampaignDispatch").doc(campaignId);
const closeDispatch = (campaignId) => dispatchRef(campaignId).delete().catch((err) => console.warn(`[marketing] dispatch record of ${campaignId} not removed:`, err?.message));

/** The one recipient row of this contact in this campaign. */
const recipientIdFor = (campaignId, contactId) => `c${crypto.createHash("sha256").update(`${campaignId}|${contactId}`).digest("hex").slice(0, 40)}`;

/**
 * Move a campaign to "sending" for one worker, so a double click / retry / scheduler race cannot send it twice.
 * `resume`: the scheduler taking over one whose worker stopped or ran out of time (its lease is over).
 */
async function claimCampaign(campaignId, accountId, { resume = false } = {}) {
  const ref = db.collection("Campaign").doc(campaignId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Campaign not found.");
    const c = { id: snap.id, ...snap.data() };
    if (c.sub_account_id !== accountId) throw new HttpsError("permission-denied", "Campaign does not belong to this account.");
    // The Campaign collection also holds social-planner posts; only email / SMS campaigns can be sent.
    if (c.type !== "email" && c.type !== "sms") throw new HttpsError("failed-precondition", "Only email and SMS campaigns can be sent.");
    const now = Date.now();
    const leased = Date.parse(c.lease_until || "") > now;
    if (resume) {
      if (c.status !== "sending" || leased) throw new HttpsError("failed-precondition", "This campaign is already being sent.");
      tx.update(ref, { lease_until: iso(now + LEASE_MS) });
      return c;
    }
    if (c.status === "sending" && (leased || now - Date.parse(c.sending_started_at || 0) < SENDING_LOCK_MS)) {
      throw new HttpsError("failed-precondition", "This campaign is already being sent.");
    }
    if (c.status === "completed" || c.status === "active") {
      throw new HttpsError("failed-precondition", "This campaign has already been sent. Duplicate it to send again.");
    }
    tx.update(ref, { status: "sending", sending_started_at: iso(now), lease_until: iso(now + LEASE_MS), audience_at: null, paused_reason: null, last_error: null });
    return { ...c, audience_at: null };
  });
}

/**
 * guard.requirePermission(..., "marketing", "dispatch") for the stored profile of whoever scheduled a campaign: they
 * must still reach the sub-account; its admins pass; anyone else must not be a viewer there and needs
 * marketing.dispatch === true (the sub-account's permissions win over the account-wide ones).
 * `uid` is the Users document id, never a uid field stored on the profile.
 */
function canDispatch(profile, subAccount, uid = null) {
  if (!canReachSubAccount(profile, subAccount, uid)) return false;
  if (isAdminOf({ ...profile, uid }, subAccount.id, subAccount)) return true;
  const scoped = profile.subaccount_access?.[subAccount.id];
  if ((scoped?.role || profile.role) === "viewer") return false;
  const perms = scoped?.permissions?.marketing || profile.permissions?.marketing;
  return perms?.dispatch === true;
}

const ROW_ZERO = { opened: false, clicked: false, delivered: false, bounced: false, unsubscribed: false, spam_reported: false, open_count: 0, click_count: 0 };

/** This recipient must not be sent to (again): they got it, it is going out, or nobody knows whether it did. */
const isSpent = (row) => row?.status === "sent" || row?.status === "sending" || (row?.status === "failed" && Boolean(row.interrupted));

/** Takes a recipient's row for sending. False when somebody else has it or it was sent already. */
async function claimRow(ref, base, from) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const status = snap.exists ? snap.data().status : null;
    if (from ? status !== from : snap.exists && (isSpent(snap.data()) || !["failed", "skipped"].includes(status))) return false;
    if (snap.exists) tx.update(ref, { ...base, status: "sending", error: null });
    else tx.create(ref, { ...base, status: "sending", created_at: new Date().toISOString() });
    return true;
  });
}

/**
 * Send one recipient. `ref` is their row (recipientIdFor); `from` is the status the row must be in ("pending", or
 * "held_for_winner"), null for a contact added to a campaign that was already sent (no row yet, or a failed one).
 * Returns { ok, delivered, account } or { ok: false, duplicate | throttled | stop, reason }. A row that was not sent for
 * a reason that is not its own (throttled, stop) goes back to `from`.
 * delivered: email sent through an email service starts undelivered - its events (growth/emailEvents.js) say when it
 * arrived. Gmail / Outlook mailbox sends have no delivery reports, so an accepted send counts as delivered.
 */
async function sendRecipient({ ref, campaign, contact, channel, accountId, sender, variant = null, subjectOverride, from = null }) {
  const unsubToken = newToken();
  const base = {
    campaign_id: campaign.id, sub_account_id: accountId, contact_id: contact.id, channel,
    email: contact.email || null, unsub_token: unsubToken, variant, ...ROW_ZERO,
  };
  let claimed = false;
  const claim = async (extra = {}) => {
    claimed = await claimRow(ref, { ...base, ...extra }, from);
    return claimed;
  };
  let result;
  try {
    if (channel === "sms") {
      result = (await claim()) ? await sendSmsToContact({ campaign, contact, accountId, sender }) : { ok: false, duplicate: true };
    } else {
      result = await sendEmailToContact({ campaign, contact, senderEmail: sender.email, senderName: sender.name, accountId, senderId: sender.uid, recipientId: ref.id, unsubToken, subjectOverride, onReady: claim });
    }
  } catch (err) {
    if (from && !claimed && TRANSIENT_DB.has(err?.code)) throw err; // the database was busy and nothing left: the row stays in line
    result = { ok: false, reason: err.message, uncertain: claimed, contactId: contact.id };
  }
  if (result.duplicate) return { ok: false, duplicate: true };
  if (result.ok) {
    const deliveredNow = channel === "sms" || !volume.isServiceProvider(result.provider);
    await ref.update({
      status: "sent", provider: result.provider || (channel === "sms" ? "twilio" : null), provider_message_id: result.messageId || null,
      email_account: result.account || null, sent_at: new Date().toISOString(), error: null,
      ...(deliveredNow ? { delivered: true } : {}), // never false: the delivery report may be here already
    });
    return { ok: true, delivered: deliveredNow, account: result.account || null };
  }
  if (from && (result.throttled || result.stop)) {
    if (claimed) await ref.update({ status: from });
  } else if (claimed || from) {
    await ref.update({ status: "failed", interrupted: Boolean(result.uncertain), error: result.reason || "Send failed", sent_at: new Date().toISOString() });
  } else if (!(await ref.get()).exists) {
    await ref.set({ ...base, status: "failed", error: result.reason || "Send failed", created_at: new Date().toISOString(), sent_at: new Date().toISOString() });
  }
  return { ok: false, throttled: Boolean(result.throttled), stop: result.stop || null, reason: result.reason };
}

/**
 * What to do with a row left in "sending" by a worker that died: never send it again. Its own reports (accepted,
 * delivered, opened...) say it went out; otherwise it is failed, and a later report still corrects it (emailEvents.js).
 */
function interruptedPatch(row, now = new Date().toISOString()) {
  const went = Boolean(row.accepted_at || row.delivered || row.bounced || row.opened || row.clicked);
  return went ? { status: "sent", sent_at: row.accepted_at || now, error: null } : { status: "failed", interrupted: true, error: INTERRUPTED };
}

async function settleInterrupted(campaignId) {
  const snap = await rowsOf(campaignId, "sending").limit(500).get();
  const totals = { sent: 0, failed: 0 };
  for (const d of snap.docs) {
    const patch = interruptedPatch(d.data());
    await d.ref.update(patch);
    totals[patch.status] += 1;
  }
  if (snap.size) await countOn(campaignId, totals);
}

/** Counters of one chunk on the campaign. */
async function countOn(campaignId, { sent = 0, failed = 0, skipped = 0, delivered = 0 }) {
  const inc = Object.entries({ sent_count: sent, failed_count: failed, skipped_count: skipped, delivered_count: delivered }).filter(([, v]) => v);
  if (!inc.length) return;
  await db.collection("Campaign").doc(campaignId).update({ ...Object.fromEntries(inc.map(([k, v]) => [k, FieldValue.increment(v)])), updated_at: new Date().toISOString() });
}

/** Who must NOT get it: no address, Do Not Disturb / unsubscribed, duplicates (`seen`: addresses of earlier pages). */
function eligibleContacts(all, channel, seen = new Set()) {
  const eligible = [];
  const skipped = [];
  for (const c of all) {
    const addr = channel === "sms" ? String(c.phone || "").trim() : String(c.email || "").trim().toLowerCase();
    if (!addr) { skipped.push({ contact: c, reason: channel === "sms" ? "no_phone" : "no_valid_email" }); continue; }
    if (isDnd(c, channel)) { skipped.push({ contact: c, reason: channel === "sms" ? "dnd_sms" : "unsubscribed_or_dnd_email" }); continue; }
    if (seen.has(addr)) { skipped.push({ contact: c, reason: "duplicate_address" }); continue; }
    seen.add(addr);
    eligible.push(c);
  }
  return { eligible, skipped };
}

async function writeRows(ops) {
  for (let i = 0; i < ops.length; i += WRITE_CHUNK) {
    const batch = db.batch();
    for (const { ref, data, update } of ops.slice(i, i + WRITE_CHUNK)) {
      if (update) batch.update(ref, data);
      else batch.set(ref, data);
    }
    await batch.commit();
  }
}

/**
 * The recipient rows of this dispatch. On a campaign that was started before (paused, failed): whoever got it keeps
 * their row and is never sent again, everybody else is put in line once more.
 */
async function buildAudience({ campaign, accountId, channel }) {
  const seen = new Set();
  const eligible = [];
  const skipped = [];
  let total = 0;
  for await (const page of contactPages(accountId, campaign.target)) {
    total += page.length;
    const part = eligibleContacts(page, channel, seen);
    eligible.push(...part.eligible.map(({ id, email }) => ({ id, email: email || null })));
    skipped.push(...part.skipped.map(({ contact, reason }) => ({ id: contact.id, reason })));
    if (eligible.length > MAX_RECIPIENTS) throw new HttpsError("failed-precondition", `Campaign exceeds the ${MAX_RECIPIENTS} recipient dispatch limit.`);
  }
  if (total === 0) throw new HttpsError("failed-precondition", "No contacts to send to.");
  if (!eligible.length) throw new HttpsError("failed-precondition", `None of the ${total} contacts can be messaged (no address, Do Not Disturb, or duplicates).`);
  if (channel === "sms" && eligible.length > SMS_CAMPAIGN_MAX) {
    throw new HttpsError("failed-precondition", `SMS campaigns are limited to ${SMS_CAMPAIGN_MAX} contacts per send (texts go out at 60 per minute). Use Contacts → Bulk SMS in drip mode for larger lists.`);
  }

  const rows = new Map(); // contact id -> its row from an earlier dispatch
  for (const d of (await rowsOf(campaign.id).get()).docs) {
    const r = { ref: d.ref, ...d.data() };
    if (!isSpent(rows.get(r.contact_id))) rows.set(r.contact_id, r);
  }
  const todo = eligible.filter((c) => !isSpent(rows.get(c.id)));

  const ab = channel === "email" ? normalizeAbTest(campaign.ab_test) : null;
  // The A/B groups were drawn by an earlier dispatch of this campaign: they stay.
  const planned = Boolean(ab && campaign.ab_test?.started_at) && [...rows.values()].some((r) => r.variant || r.status === "held_for_winner");
  const groups = ab && !planned ? assignVariants(todo, ab.split_percent) : { A: todo, B: [], hold: [] };
  const abActive = planned || groups.B.length > 0;
  const place = new Map(); // contact id -> { status, variant }
  for (const c of groups.A) place.set(c.id, { status: "pending", variant: abActive ? "A" : null });
  for (const c of groups.B) place.set(c.id, { status: "pending", variant: "B" });
  for (const c of groups.hold) place.set(c.id, { status: "held_for_winner", variant: null });
  if (planned) {
    for (const c of todo) {
      const old = rows.get(c.id);
      if (old?.status === "held_for_winner" || (!old?.variant && campaign.ab_test.held_count > 0)) place.set(c.id, { status: "held_for_winner", variant: null });
      else place.set(c.id, { status: "pending", variant: old?.variant || "A" });
    }
  }

  const now = new Date().toISOString();
  const ops = [];
  let retried = 0;
  for (const c of todo) {
    const old = rows.get(c.id);
    const next = place.get(c.id);
    if (old?.status === "failed") retried += 1;
    if (old) ops.push({ ref: old.ref, update: true, data: { ...next, email: c.email, error: null } });
    else {
      ops.push({
        ref: recipients().doc(recipientIdFor(campaign.id, c.id)),
        data: { campaign_id: campaign.id, sub_account_id: accountId, contact_id: c.id, channel, email: c.email, ...next, created_at: now, ...ROW_ZERO },
      });
    }
  }
  const target = new Set(eligible.map((c) => c.id));
  for (const [contactId, old] of rows) {
    if (!target.has(contactId) && ["pending", "held_for_winner"].includes(old.status)) ops.push({ ref: old.ref, update: true, data: { status: "skipped", error: "no_longer_in_audience" } });
  }
  for (const { id, reason } of skipped.slice(0, MAX_RECIPIENTS)) {
    if (rows.has(id)) continue;
    ops.push({ ref: recipients().doc(recipientIdFor(campaign.id, id)), data: { campaign_id: campaign.id, sub_account_id: accountId, contact_id: id, channel, status: "skipped", error: reason, created_at: now, ...ROW_ZERO } });
  }
  await writeRows(ops);

  await db.collection("Campaign").doc(campaign.id).update({
    audience_at: now, total_recipients: total, skipped_count: skipped.length, updated_at: now,
    ...(retried ? { failed_count: FieldValue.increment(-retried) } : {}),
    ...(abActive && !planned ? {
      ab_status: "sending",
      ab_test: { ...ab, status: "sending", started_at: now, held_count: groups.hold.length, sent_a: groups.A.length, sent_b: groups.B.length, winner: null },
    } : {}),
  });
}

/** Why this campaign's email cannot go out at all right now (null = it can). */
async function emailBlock({ campaign, accountId, sender }) {
  const { service, problem } = await transportFor(campaign, accountId, sender.uid);
  if (problem) return { kind: "account", message: problem, service: null };
  const reason = service ? await emailGuard.volumeBlock(accountId, service.account) : null;
  return reason ? { kind: "deliverability", message: reason, service } : { kind: null, service };
}

/** Why a contact of a row must not get it any more (they may have unsubscribed or been deleted since it was made). */
function rowProblem(contact, channel) {
  if (!contact) return "contact_deleted";
  if (isDnd(contact, channel)) return channel === "sms" ? "dnd_sms" : "unsubscribed_or_dnd_email";
  if (channel === "sms") return String(contact.phone || "").trim() ? null : "no_phone";
  return isValidEmail(contact.email) ? null : "no_valid_email";
}

/** One row of a campaign. Never throws: { outcome: sent | failed | skipped | throttled | stop | duplicate | crashed, ... }. */
async function sendRow({ doc, from, campaign, accountId, channel, sender, optionsOf }) {
  const row = doc.data();
  try {
    const cs = await db.collection("Contact").doc(String(row.contact_id)).get();
    const contact = cs.exists && cs.data().sub_account_id === accountId ? { id: cs.id, ...cs.data() } : null;
    const problem = rowProblem(contact, channel);
    if (problem) {
      await doc.ref.update({ status: "skipped", error: problem });
      return { outcome: "skipped" };
    }
    const r = await sendRecipient({ ref: doc.ref, from, campaign, contact, channel, accountId, sender, ...optionsOf(row) });
    if (r.ok) return { outcome: "sent", delivered: r.delivered, account: r.account };
    if (r.duplicate) return { outcome: "duplicate" };
    if (r.stop) return { outcome: "stop", kind: r.stop, message: r.reason };
    return { outcome: r.throttled ? "throttled" : "failed" };
  } catch (err) {
    console.error(`[marketing] campaign ${campaign.id}, recipient ${doc.id}:`, err);
    return { outcome: "crashed", message: err?.message };
  }
}

/**
 * Sends the rows of a campaign that are in status `from`, until none is left, the deadline, or a reason to stop.
 * `alive(campaignData)`: is the campaign still ours to send. Returns { sent, failed, skipped, delivered, done, stop }.
 */
async function sendRows({ campaign, accountId, channel, sender, from, deadline, alive, optionsOf }) {
  const totals = { sent: 0, failed: 0, skipped: 0, delivered: 0 };
  const result = (extra) => ({ ...totals, done: false, stop: null, ...extra });
  const ref = db.collection("Campaign").doc(campaign.id);
  let service = null;
  let throttled = 0;
  let crashed = 0;
  for (let chunk = 0; Date.now() < deadline; chunk++) {
    const cur = await ref.get();
    if (!cur.exists || !alive(cur.data())) return result({ stop: { kind: "gone", message: "The campaign is no longer being sent." } });
    if (channel === "email" && chunk % GUARD_EVERY === 0) {
      const block = await emailBlock({ campaign, accountId, sender });
      if (block.kind) return result({ stop: { kind: block.kind, message: block.message } });
      service = block.service;
    }
    const c = cur.data();
    const bounceRate = num(c.hard_bounce_count) / Math.max(1, num(c.sent_count));
    if (channel === "email" && totals.sent >= BREAKER_MIN_SENT && bounceRate >= BREAKER_RATE) {
      return result({ stop: { kind: "high_bounce_rate_protection", message: `${(bounceRate * 100).toFixed(1)}% of these emails bounced (the limit is ${(BREAKER_RATE * 100).toFixed(0)}%), so the rest was paused to protect your sender reputation. Remove the bad addresses before you send it again.` } });
    }

    const snap = await rowsOf(campaign.id, from).limit(SEND_CONCURRENCY).get();
    if (snap.empty) return result({ done: true });
    const results = await Promise.all(snap.docs.map((doc) => sendRow({ doc, from, campaign, accountId, channel, sender, optionsOf })));
    const n = (outcome) => results.filter((r) => r.outcome === outcome).length;
    const inc = { sent: n("sent"), failed: n("failed"), skipped: n("skipped"), delivered: results.filter((r) => r.delivered).length };
    for (const k of Object.keys(inc)) totals[k] += inc[k];
    await countOn(campaign.id, inc);
    const onPlatform = results.filter((r) => r.outcome === "sent" && r.account === "platform").length;
    if (onPlatform) await emailGuard.count(accountId, { sent: onPlatform });

    const stop = results.find((r) => r.outcome === "stop");
    if (stop) return result({ stop: { kind: stop.kind, message: stop.message } });
    crashed = n("crashed") === results.length ? crashed + 1 : 0;
    if (crashed >= 3) throw new Error(results[0].message || "Sending failed unexpectedly.");
    // Too fast for the account: the pacer already slowed down; wait, then the same rows again.
    const slowed = n("throttled") > 0;
    throttled = slowed && !inc.sent ? throttled + 1 : 0;
    if (throttled >= volume.MAX_THROTTLED_ROUNDS) return result({});
    if (slowed && service) await volume.deps.sleep(volume.backoffMs(throttled + 1));
  }
  return result({});
}

const abActiveOf = (c) => Boolean(c?.ab_status === "sending" || c?.ab_status === "testing");

async function runCampaign({ campaign, accountId, sender, budgetMs = RUN_BUDGET_MS }) {
  const deadline = Date.now() + budgetMs;
  const channel = campaign.type === "sms" ? "sms" : "email";
  const ref = db.collection("Campaign").doc(campaign.id);
  if (channel === "email") {
    const block = await emailBlock({ campaign, accountId, sender });
    if (block.kind) throw new HttpsError("failed-precondition", block.message);
  }
  await settleInterrupted(campaign.id);
  if (!campaign.audience_at) {
    await dispatchRef(campaign.id).set({ sub_account_id: accountId, sender: { uid: sender.uid || null, email: sender.email || "", name: sender.name || "" }, created_at: iso(Date.now()) });
    await buildAudience({ campaign, accountId, channel });
  }

  const out = await sendRows({
    campaign, accountId, channel, sender, from: "pending", deadline,
    alive: (c) => c.status === "sending",
    optionsOf: (row) => ({ variant: row.variant || null, subjectOverride: row.variant === "B" ? campaign.ab_test?.subject_b : null }),
  });

  const snap = await ref.get();
  const cur = snap.exists ? snap.data() : {};
  const summary = { total: num(cur.total_recipients), sent: out.sent, failed: out.failed, skipped: num(cur.skipped_count), held: num(cur.ab_test?.held_count), abTest: abActiveOf(cur) };
  const now = new Date().toISOString();
  if (out.stop?.kind === "gone") return { success: false, stopped: true, message: out.stop.message, ...summary };
  if (out.stop) {
    // Nobody got it yet: the caller hands the campaign back as it was. Otherwise it is paused, and Send does the rest.
    if (!num(cur.sent_count)) throw new HttpsError("failed-precondition", out.stop.message);
    require("firebase-functions/logger").warn(`[marketing] campaign ${campaign.id} paused (${out.stop.kind}): ${out.stop.message}`);
    await ref.update({ status: "paused", paused_reason: out.stop.kind, last_error: out.stop.message, lease_until: null, updated_at: now });
    await closeDispatch(campaign.id);
    return { success: false, stopped: true, message: out.stop.message, ...summary };
  }
  if (!out.done) {
    await ref.update({ lease_until: null, updated_at: now }); // campaignScheduler continues it
    return { success: true, continuing: true, ...summary };
  }

  const sentAny = num(cur.sent_count) > 0;
  const update = {
    status: sentAny ? "completed" : "failed", lease_until: null, updated_at: now, last_dispatched_at: now,
    last_error: sentAny ? null : "Nothing could be sent - see the recipient errors.",
  };
  if (cur.ab_status === "sending") {
    // A/B remainder waits for the winner (campaignAbWinnerScheduler sends it).
    const hours = normalizeAbTest(cur.ab_test)?.winner_after_hours || 4;
    const decideAt = iso(Date.now() + hours * 3600000);
    Object.assign(update, { ab_status: sentAny ? "testing" : "failed", ab_decide_at: decideAt, "ab_test.status": sentAny ? "testing" : "failed", "ab_test.decide_at": decideAt });
  }
  await ref.update(update);
  if (update.ab_status !== "testing") await closeDispatch(campaign.id);
  return { success: true, ...summary };
}

/** A run that threw: with nothing sent the campaign goes back to `status`; otherwise it is paused, and Send does the rest. */
async function handBack(campaignId, message, status) {
  const ref = db.collection("Campaign").doc(campaignId);
  const snap = await ref.get();
  if (!snap.exists) return;
  await ref.update({ status: num(snap.data().sent_count) ? "paused" : status, last_error: message, lease_until: null, updated_at: new Date().toISOString() });
  await closeDispatch(campaignId);
}

/**
 * Finish an A/B subject test: count unique opens per variant, pick the winner and send the held-back recipients with
 * the winning subject. One worker at a time holds it (ab_lease_until); one that stopped is continued by abWinnerSweep.
 */
async function sendAbWinner(campaignId, { force = false, budgetMs = RUN_BUDGET_MS } = {}) {
  const ref = db.collection("Campaign").doc(campaignId);
  const started = Date.now();
  const campaign = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const c = { id: snap.id, ...snap.data() };
    const unfinished = c.ab_status === "sending_winner" && Date.parse(c.ab_lease_until || "") <= started;
    if (c.ab_status !== "testing" && !unfinished) return null;
    if (c.ab_status === "testing" && !force && Date.parse(c.ab_decide_at || "") > started) return null;
    tx.update(ref, { ab_status: "sending_winner", "ab_test.status": "sending_winner", ab_lease_until: iso(started + LEASE_MS) });
    return c;
  });
  if (!campaign) return null;
  const accountId = campaign.sub_account_id;
  await settleInterrupted(campaignId);

  let { winner, stats } = campaign.ab_test || {};
  if (!winner) {
    stats = { A: { sent: 0, opened: 0 }, B: { sent: 0, opened: 0 } };
    for (const d of (await rowsOf(campaignId, "sent").get()).docs) {
      const r = d.data();
      if (r.variant !== "A" && r.variant !== "B") continue;
      stats[r.variant].sent++;
      if (r.opened) stats[r.variant].opened++;
    }
    winner = pickWinner(stats);
    await ref.update({ "ab_test.winner": winner, "ab_test.stats": stats, "ab_test.decided_at": iso(Date.now()) });
  }

  const dispatch = await dispatchRef(campaignId).get();
  const own = campaign.ab_test?.sender; // tests started before CampaignDispatch existed: only the campaign's own owner
  const sender = dispatch.exists && dispatch.data().sub_account_id === accountId ? dispatch.data().sender || {} : own?.uid && own.uid === campaign.owner_uid ? own : {};
  const out = await sendRows({
    campaign, accountId, channel: "email", sender, from: "held_for_winner", deadline: started + budgetMs,
    alive: (c) => c.ab_status === "sending_winner",
    optionsOf: () => ({ variant: winner, subjectOverride: winner === "B" ? campaign.ab_test?.subject_b : null }),
  });
  const summary = { winner, stats, sent: out.sent, failed: out.failed, skipped: out.skipped };
  if (out.stop?.kind === "gone") return summary;
  const now = iso(Date.now());
  if (out.stop || !out.done) {
    // abWinnerSweep continues: at once when it only ran out of time, later when the account cannot send.
    await ref.update({ ab_lease_until: iso(Date.now() + (out.stop ? WINNER_RETRY_MS : 0)), "ab_test.error": out.stop?.message || null, ...(out.stop ? { last_error: out.stop.message } : {}), updated_at: now });
    return { ...summary, continuing: true };
  }
  await ref.update({ ab_status: "done", "ab_test.status": "done", "ab_test.error": null, ab_lease_until: null, last_error: null, updated_at: now });
  await closeDispatch(campaignId);
  return summary;
}

// ─── callable functions ──────────────────────────────────────────────────────

const dispatchCampaign = onCall({ secrets: MAILBOX_SECRETS, timeoutSeconds: 540, memory: "512MiB" }, async (request) => {
  const campaignId = requireString(request.data?.campaignId, "campaignId");
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "marketing", "dispatch");

  const campaign = await claimCampaign(campaignId, accountId);
  const sender = {
    uid: caller.uid,
    email: caller.profile?.email || request.auth?.token?.email || "",
    name: caller.profile?.display_name || caller.profile?.name || caller.profile?.full_name || request.auth?.token?.name || "",
  };
  try {
    return await runCampaign({ campaign, accountId, sender, budgetMs: CALLABLE_BUDGET_MS });
  } catch (err) {
    await handBack(campaignId, err.message || "Dispatch failed", campaign.status === "scheduled" ? "scheduled" : "draft").catch(() => null);
    throw err;
  }
});

async function deliverTestEmail({ accountId, caller, request, subject, html, text, fromName, fromEmail, attachments = [], mailboxProvider = null }) {
  const to = caller.profile?.email || request.auth?.token?.email;
  if (!isValidEmail(to)) throw new HttpsError("failed-precondition", "Your account has no email address.");
  await enforceRateLimit("email", accountId, EMAIL_RATE_LIMIT);
  const files = attachments.length ? { attachments } : {};
  // The mailbox the real send will use (the one picked in the dialog), else the person's default one.
  const mailbox = await resolveSendingMailbox(caller.uid, mailboxProvider || null);
  if (mailbox) {
    try {
      await sendFromMailbox(mailbox, { to, subject, html, text, fromName: fromName || "Nirantar CRM", ...files });
    } catch (err) {
      throw new HttpsError("failed-precondition", err.message || "Could not send the test.");
    }
    return { success: true, to };
  }
  const service = await volume.resolveSender(accountId, { from: fromEmail || null, senderName: fromName || "" });
  if (!service.ready) throw new HttpsError("failed-precondition", service.problem || "Email isn't set up for this account yet.");
  // A test through the platform's email service is a billable email like any other (prepaid, given back on failure).
  const { ticket, refusal } = await prepayEmail(accountId, service.account, `email:test:${crypto.randomUUID()}`);
  if (refusal) throw new HttpsError("failed-precondition", refusal.reason || "Could not send the test.");
  const hooks = require("./billing/hooks");
  try {
    const res = await service.send({ to, subject, html, text, ...files, category: "campaign_test", disableTracking: true, tags: { sub_account_id: String(accountId) } });
    if (hooks.recordEmail) await hooks.recordEmail(accountId, 1, res?.id || null, { account: service.account, ticket });
  } catch (err) {
    if (ticket && hooks.releaseUsage) await hooks.releaseUsage(ticket, "provider_rejected");
    throw new HttpsError("failed-precondition", emailFailureReason(err));
  }
  return { success: true, to };
}

const TEST_CONTACT = (email) => ({ id: "", first_name: "Alex", last_name: "Sample", full_name: "Alex Sample", email, phone: "+15551234567", company: "Sample Co", job_title: "Manager" });

/** Test sends: a sample contact, but the real sub-account / custom values / trigger links, and the caller as {{user.*}}. */
async function sampleContext(accountId, caller, request, texts) {
  const email = caller.profile?.email || request.auth?.token?.email || "";
  const p = caller.profile || {};
  return loadMergeContext({
    subAccountId: accountId, contact: TEST_CONTACT(email), texts,
    user: { ...p, email, name: p.display_name || p.name || p.full_name || request.auth?.token?.name || "" },
  });
}

/** Sends the caller a preview of an email campaign (sample contact, no tracking, no stats). */
const sendCampaignTest = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const campaignId = requireString(request.data?.campaignId, "campaignId");
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "marketing", "edit");
  const snap = await db.collection("Campaign").doc(campaignId).get();
  if (!snap.exists || snap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "Campaign not found.");
  const campaign = { id: snap.id, ...snap.data() };
  if (campaign.type !== "email") throw new HttpsError("failed-precondition", "Test sends are for email campaigns.");
  const sample = await sampleContext(accountId, caller, request, campaignTexts(campaign));
  return deliverTestEmail({
    accountId, caller, request,
    subject: `[Test] ${renderPlain(campaign.subject || campaign.name, sample)}`,
    html: renderHtml(toEmailHtml(campaign.content || ""), sample),
    text: renderPlain(htmlToText(campaign.content || ""), sample),
    fromName: campaign.from_name, fromEmail: campaign.from_email,
  });
});

/** Sends the caller a preview of an Email Template, exactly as a workflow would send it (plain text, sample contact). */
const sendTemplateTest = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const templateId = requireString(request.data?.templateId, "templateId");
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "marketing", "edit");
  const snap = await db.collection("EmailTemplate").doc(templateId).get();
  if (!snap.exists || snap.data().sub_account_id !== accountId) throw new HttpsError("not-found", "Template not found.");
  const t = snap.data();
  const sample = await sampleContext(accountId, caller, request, [t.subject, t.name, t.body]);
  // Block-builder templates (body_format "html") are sent as HTML; plain-text ones exactly as a workflow sends them.
  const isHtml = t.body_format === "html";
  const body = renderPlain(t.body || "", sample);
  return deliverTestEmail({
    accountId, caller, request,
    subject: `[Test] ${renderPlain(t.subject || t.name || "", sample).trim() || "(no subject)"}`,
    html: isHtml ? renderHtml(t.body || "", sample) : toEmailHtml(body),
    text: isHtml ? htmlToText(body) : body,
  });
});

/**
 * Every minute: campaigns whose scheduled time has arrived, and campaigns whose worker ran out of time (or died): their
 * lease is over and CampaignDispatch says who is sending them.
 */
async function campaignSchedulerHandler() {
  const deadline = Date.now() + 8 * 60 * 1000;
  const now = Date.now();
  const [scheduled, sending] = await Promise.all(["scheduled", "sending"].map((st) => db.collection("Campaign").where("status", "==", st).get()));
  const campaigns = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((c) => c.type === "email" || c.type === "sms");
  const due = campaigns(scheduled).filter((c) => Date.parse(c.scheduled_at || "") <= now);
  const unfinished = campaigns(sending).filter((c) => c.lease_until !== undefined && !(Date.parse(c.lease_until || "") > now));
  let ran = 0;
  for (const c of [...unfinished, ...due]) {
    const left = deadline - Date.now();
    if (ran >= RUNS_PER_TICK || left < 60 * 1000) break;
    const resume = c.status === "sending";
    const fail = (message) => handBack(c.id, message, "failed").catch(() => null);
    try {
      let uid = c.owner_uid || null;
      if (resume) {
        const dispatch = await dispatchRef(c.id).get();
        if (!dispatch.exists || dispatch.data().sub_account_id !== c.sub_account_id) {
          await fail("Sending was interrupted before it started. Send the campaign again.");
          continue;
        }
        uid = dispatch.data().sender?.uid || null;
      }
      const ownerSnap = uid ? await db.collection("Users").doc(uid).get() : null;
      const owner = ownerSnap?.exists ? { id: ownerSnap.id, ...ownerSnap.data() } : null;
      const subSnap = await db.collection("SubAccount").doc(c.sub_account_id).get();
      const subAccount = subSnap.exists ? { id: subSnap.id, ...subSnap.data() } : null;
      if (!owner) { await fail("Scheduled send skipped: the campaign has no sender on record. Open it and send it manually."); continue; }
      if (!canDispatch(owner, subAccount, ownerSnap.id)) { await fail("Scheduled send skipped: the user who scheduled it no longer has permission to send campaigns."); continue; }
      const claimed = await claimCampaign(c.id, c.sub_account_id, { resume }).catch(() => null);
      if (!claimed) continue; // someone else is already sending it
      ran += 1;
      try {
        await runCampaign({
          campaign: claimed, accountId: c.sub_account_id, budgetMs: Math.min(RUN_BUDGET_MS, left - 30 * 1000),
          sender: { uid: owner.id, email: owner.email || "", name: owner.display_name || owner.name || owner.full_name || "" },
        });
      } catch (err) {
        await fail(`${resume ? "Sending stopped" : "Scheduled send failed"}: ${err.message || "unknown error"}`);
      }
    } catch (err) {
      console.error(`[campaignScheduler] ${c.id} crashed:`, err);
      await fail("Scheduled send failed unexpectedly.");
    }
  }
}
const campaignScheduler = onSchedule({ schedule: "every 1 minutes", timeoutSeconds: 540, memory: "512MiB", secrets: MAILBOX_SECRETS, retryCount: 0 }, campaignSchedulerHandler);

const getCampaignStats = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const campaignId = request.data?.campaignId;

  if (campaignId) {
    const snap = await db.collection("Campaign").doc(campaignId).get();
    if (!snap.exists) throw new HttpsError("not-found", "Campaign not found.");
    const c = snap.data();
    if (c.sub_account_id !== accountId) throw new HttpsError("permission-denied", "Access denied.");

    const recSnap = await db.collection("CampaignRecipient")
      .where("campaign_id", "==", campaignId)
      .get();

    const recs = recSnap.docs.map(d => d.data());
    return {
      campaign: { id: campaignId, name: c.name, type: c.type, status: c.status },
      total: recs.length,
      sent: recs.filter(r => r.status === "sent" || r.status === "delivered").length,
      delivered: recs.filter(r => r.delivered).length,
      opened: recs.filter(r => r.opened).length,
      clicked: recs.filter(r => r.clicked).length,
      bounced: recs.filter(r => r.bounced).length,
      unsubscribed: recs.filter(r => r.unsubscribed).length,
      failed: recs.filter(r => r.status === "failed").length,
      skipped: recs.filter(r => r.status === "skipped").length,
      spam: recs.filter(r => r.spam_reported).length,
      held: recs.filter(r => r.status === "held_for_winner").length,
      ab_test: c.ab_test ? Object.fromEntries(Object.entries(c.ab_test).filter(([k]) => k !== "sender")) : null,
    };
  }

  // Aggregate across all campaigns
  const campSnap = await db.collection("Campaign").where("sub_account_id", "==", accountId).get();
  const campaigns = campSnap.docs.map(d => ({ id: d.id, ...d.data() }));

  const recSnap = await db.collection("CampaignRecipient")
    .where("sub_account_id", "==", accountId)
    .get();
  const recs = recSnap.docs.map(d => d.data());

  return {
    campaigns: campaigns.length,
    totalSent: recs.filter(r => r.status === "sent" || r.status === "delivered").length,
    totalOpened: recs.filter(r => r.opened).length,
    totalClicked: recs.filter(r => r.clicked).length,
    totalBounced: recs.filter(r => r.bounced).length,
    totalUnsubscribed: recs.filter(r => r.unsubscribed).length,
    totalFailed: recs.filter(r => r.status === "failed").length,
  };
});

module.exports = { handlers: { campaignScheduler: campaignSchedulerHandler }, toEmailHtml, plainTextEmailHtml, escHtml, sampleContext, htmlToText, deliverTestEmail, TEST_CONTACT, renderHtml, renderPlain, sendEmailToContact, sendSmsToContact, sendRecipient, recipientIdFor, interruptedPatch, emailBlock, eligibleContacts, dispatchCampaign, sendCampaignTest, sendTemplateTest, campaignScheduler, getCampaignStats, runCampaign, sendAbWinner, claimCampaign, canDispatch };
