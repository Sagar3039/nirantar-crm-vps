/**
 * Reputation: review requests (SMS / email with the sub-account's review link) and a public
 * review widget (approved reviews only).
 *
 *   sendReviewRequest   callable  { accountId, contactIds[], channel: "sms"|"email" }
 *   saveReputationSettings callable { accountId, settings }   (the widget token is server-generated)
 *   reviewWidget        GET /reviewWidget/<accountId>/<token>.json | .js
 *
 * Settings live in ReputationSettings/{accountId}. Every request is logged as a ReviewRequest doc
 * plus an outbound Activity on the contact. Google Business Profile import / reply needs Google
 * OAuth, which this app does not have - reviews from other platforms are recorded manually.
 */

const crypto = require("node:crypto");
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { db } = require("../lib/admin");
const { requireAccountAccess, requirePermission, requireString } = require("../lib/guard");
const { renderTemplate, loadMergeContext } = require("../lib/templateRender");
const { enforceRateLimit } = require("../lib/rateLimit");
const volume = require("../lib/volumeEmail");
const emailGuard = require("./emailGuard");
const { emailFailureReason, emailSendProblem } = require("../lib/deliveryReason");
const { instrumentEmail, unsubscribeHeaders, newToken } = require("../tracking");
const { deliverSms } = require("../twilioMessaging");
const { resolveSendingMailbox, sendFromMailbox, MAILBOX_SECRETS } = require("../mailbox");

const MAX_CONTACTS = 200;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_SMS = "Hi {{first_name}}, thanks for choosing {{location.name}}! Would you leave us a quick review? {{review_link}}";
const DEFAULT_SUBJECT = "How did we do, {{first_name}}?";
const DEFAULT_EMAIL = "Hi {{first_name}},\n\nThank you for choosing {{location.name}}. Your feedback helps us and others - would you take a minute to leave a review?\n\n{{review_link}}\n\nThank you!";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function isHttpUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function contactName(c) {
  return `${c?.first_name || ""} ${c?.last_name || ""}`.trim() || c?.email || c?.phone || "Contact";
}

const isDnd = (contact, channel) => Boolean(contact?.dnd_settings?.all || contact?.dnd_settings?.[channel]);

async function loadSettings(subAccountId) {
  const snap = await db.collection("ReputationSettings").doc(subAccountId).get();
  return snap.exists ? snap.data() : {};
}

/** The link customers are sent to: a custom review link wins over the Google review URL. */
function reviewLinkOf(settings) {
  const custom = String(settings?.review_link || "").trim();
  if (isHttpUrl(custom)) return custom;
  const google = String(settings?.google_review_url || "").trim();
  return isHttpUrl(google) ? google : "";
}

/**
 * Shared renderer (sub-account, custom values, custom fields, trigger links, assigned user - else the sender).
 * {{review_link}} is replaced first.
 */
async function render(template, contact, subAccount, link, sentBy, subAccountId = contact?.sub_account_id) {
  const withLink = String(template || "").replace(/\{\{\s*review_link\s*\}\}/gi, link);
  const ctx = await loadMergeContext({
    subAccountId: subAccountId || null, subAccount, contact, texts: [withLink],
    fallbackUser: sentBy ? { name: sentBy.name, email: sentBy.email } : null,
  });
  return renderTemplate(withLink, ctx);
}

function textToHtml(text) {
  const linked = esc(text).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1">$1</a>');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap">${linked}</div>`;
}

const mailboxOf = (sentBy) => (sentBy?.uid ? resolveSendingMailbox(sentBy.uid, null) : null);

/** Why review requests cannot go out by email right now (null = they can). `many`: a send to several contacts. */
async function emailProblem({ subAccountId, sentBy, many }) {
  if (await mailboxOf(sentBy)) return null;
  const service = await volume.resolveSender(subAccountId, {});
  if (!service.ready) return service.problem || "Email isn't set up for this account yet.";
  return many ? emailGuard.volumeBlock(subAccountId, service.account) : null;
}

const MAX_ATTEMPTS = 4;

/** Sent too fast for the email service: nothing was accepted, so the same email waits and goes again. */
async function withRetry(send) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await send();
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS || emailSendProblem(err).kind !== "throttle") throw err;
      await volume.deps.sleep(volume.backoffMs(attempt + 1));
    }
  }
}

/**
 * Through the sender's own connected mailbox, else the sub-account's email service: then with an unsubscribe link and a
 * recipient row, so bounces, spam reports and unsubscribes find the contact.
 */
async function sendEmail({ subAccountId, sentBy, contact, to, subject, text }) {
  const mailbox = await mailboxOf(sentBy);
  if (mailbox) {
    const r = await sendFromMailbox(mailbox, { to, subject, html: textToHtml(text), text, fromName: sentBy?.name || "" });
    return { provider: r.provider || "mailbox", from: r.from || null };
  }
  const service = await volume.resolveSender(subAccountId, {});
  if (!service.ready) throw Object.assign(new Error(service.problem || "Email isn't set up for this account yet."), { providerUnavailable: true, userMessage: service.problem || null });

  const ref = db.collection("CampaignRecipient").doc();
  const unsubToken = newToken();
  const mail = instrumentEmail({ html: textToHtml(text), text, recipientId: ref.id, unsubToken, track: false });
  await ref.set({
    campaign_id: null, parent_collection: "ReviewRequest", sub_account_id: subAccountId, contact_id: contact.id, channel: "email", email: to,
    unsub_token: unsubToken, status: "pending", subject, email_account: service.account || null,
    opened: false, clicked: false, delivered: false, bounced: false, unsubscribed: false, spam_reported: false, open_count: 0, click_count: 0,
    created_at: new Date().toISOString(),
  });
  try {
    const sent = await withRetry(() => require("../email").sendEmailInternal({
      to, subject, html: mail.html, text: mail.text, subAccountId, headers: unsubscribeHeaders(unsubToken),
      category: "review_request", tags: { recipient_id: ref.id }, disableTracking: true,
    }));
    const provider = sent.provider || service.provider || null;
    await ref.update({ status: "sent", provider, provider_message_id: sent.id || null, sent_at: new Date().toISOString() })
      .catch((err) => console.warn(`[reputation] recipient ${ref.id} not updated:`, err?.message));
    if (service.account === "platform") await emailGuard.count(subAccountId, { sent: 1 });
    return { provider, from: sent.from || service.fromEmail || null, id: sent.id || null, account: service.account || null, recipientId: ref.id };
  } catch (err) {
    await ref.update({ status: "failed", interrupted: Boolean(emailSendProblem(err).uncertain), error: emailFailureReason(err) }).catch(() => null);
    throw err;
  }
}

/**
 * Send one review request. Never throws for per-contact problems (DND, no address, no link, provider error):
 * it logs a ReviewRequest with status skipped / failed and returns { ok: false, reason }.
 */
async function sendReviewRequestToContact({ subAccountId, subAccount, contact, channel, sentBy = null, source = "manual", automationId = null, settings: preloaded = null }) {
  const now = new Date().toISOString();
  const ch = channel === "email" ? "email" : "sms";
  const log = async (status, reason, extra = {}) => {
    const ref = await db.collection("ReviewRequest").add({
      sub_account_id: subAccountId, agency_id: subAccount?.agency_id || null,
      contact_id: contact?.id || null, contact_name: contactName(contact), channel: ch, status, reason: reason || null,
      source, automation_id: automationId || null, sent_by: sentBy?.uid || null, sent_by_name: sentBy?.name || null,
      created_at: now, ...extra,
    });
    return ref.id;
  };

  if (!contact || contact.sub_account_id !== subAccountId) return { ok: false, reason: "Contact not found in this sub-account." };
  const settings = preloaded || (await loadSettings(subAccountId));
  const link = reviewLinkOf(settings);
  if (!link) {
    const reason = "No review link set. Add your Google review URL in Reputation → Settings.";
    return { ok: false, reason, requestId: await log("failed", reason) };
  }
  if (isDnd(contact, ch)) {
    const reason = `Contact has Do Not Disturb on for ${ch === "sms" ? "SMS" : "email"}.`;
    return { ok: false, reason, requestId: await log("skipped", reason) };
  }

  try {
    let activity;
    if (ch === "sms") {
      const phone = String(contact.phone || "").trim();
      if (phone.replace(/\D/g, "").length < 7) {
        const reason = "Contact has no valid phone number.";
        return { ok: false, reason, requestId: await log("skipped", reason) };
      }
      const message = (await render(settings.sms_template || DEFAULT_SMS, contact, subAccount, link, sentBy, subAccountId)).trim();
      await enforceRateLimit("sms", subAccountId, 60);
      const { sid, formattedTo, isWhatsApp } = await deliverSms(subAccountId, { to: phone, message });
      activity = {
        type: isWhatsApp ? "whatsapp" : "sms", title: `Review request sent to ${String(formattedTo || phone).replace("whatsapp:", "")}`,
        description: message, status: "sent", provider_sid: sid || null,
      };
    } else {
      const to = String(contact.email || "").trim();
      if (!EMAIL_REGEX.test(to)) {
        const reason = "Contact has no valid email address.";
        return { ok: false, reason, requestId: await log("skipped", reason) };
      }
      const subject = (await render(settings.email_subject || DEFAULT_SUBJECT, contact, subAccount, link, sentBy, subAccountId)).replace(/\s+/g, " ").trim() || "Leave us a review";
      const text = await render(settings.email_template || DEFAULT_EMAIL, contact, subAccount, link, sentBy, subAccountId);
      await enforceRateLimit("email", subAccountId, 60);
      const r = await sendEmail({ subAccountId, sentBy, contact, to, subject, text });
      activity = {
        type: "email", title: subject, description: text, status: "sent", email_provider: r.provider, from_email: r.from,
        ...(r.account ? { email_account: r.account, campaign_recipient_id: r.recipientId, ...(r.id ? { provider_message_id: String(r.id) } : {}) } : {}),
      };
    }
    await db.collection("Activity").add({
      ...activity, contact_id: contact.id, contact_name: contactName(contact), sub_account_id: subAccountId,
      owner_email: sentBy?.email || "", owner_name: sentBy?.name || "Review request", sender_id: sentBy?.uid || null,
      sender_name: sentBy?.name || "Review request", sender_email: sentBy?.email || "", direction: "outbound",
      automated: source !== "manual", review_request: true, ...(automationId ? { automation_id: automationId } : {}),
      created_date: now,
    });
    const requestId = await log("sent", null, { review_link: link });
    await db.collection("Contact").doc(contact.id).update({ last_review_request_at: now }).catch(() => null);
    return { ok: true, requestId };
  } catch (err) {
    const reason = ch === "email" ? emailFailureReason(err) : err?.message || "Send failed.";
    const stop = ch === "email" && emailSendProblem(err).kind === "account"; // the account can't send at all: nobody else gets it either
    return { ok: false, reason, ...(stop ? { stop: true } : {}), requestId: await log("failed", reason) };
  }
}

const sendReviewRequest = onCall({ secrets: MAILBOX_SECRETS, timeoutSeconds: 300 }, async (request) => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "marketing", "edit");
  const channel = request.data?.channel === "email" ? "email" : request.data?.channel === "sms" ? "sms" : null;
  if (!channel) throw new HttpsError("invalid-argument", "Choose SMS or email.");
  const ids = Array.from(new Set((Array.isArray(request.data?.contactIds) ? request.data.contactIds : []).map(String).filter(Boolean)));
  if (!ids.length) throw new HttpsError("invalid-argument", "Select at least one contact.");
  if (ids.length > MAX_CONTACTS) throw new HttpsError("invalid-argument", `Send to at most ${MAX_CONTACTS} contacts at once.`);

  const subSnap = await db.collection("SubAccount").doc(accountId).get();
  const subAccount = subSnap.exists ? { id: subSnap.id, ...subSnap.data() } : { id: accountId };
  const settings = await loadSettings(accountId);
  if (!reviewLinkOf(settings)) throw new HttpsError("failed-precondition", "Add your review link in Reputation → Settings first.");
  const sentBy = { uid: caller.uid, email: caller.profile?.email || "", name: caller.profile?.display_name || caller.profile?.name || caller.profile?.full_name || "" };

  if (channel === "email") {
    const problem = await emailProblem({ subAccountId: accountId, sentBy, many: ids.length > 1 });
    if (problem) throw new HttpsError("failed-precondition", problem);
  }

  const out = { sent: 0, failed: 0, skipped: 0, results: [] };
  for (const id of ids) {
    const snap = await db.collection("Contact").doc(id).get();
    const contact = snap.exists && snap.data().sub_account_id === accountId ? { id: snap.id, ...snap.data() } : null;
    if (!contact) { out.skipped++; out.results.push({ contactId: id, ok: false, reason: "Contact not found." }); continue; }
    const r = await sendReviewRequestToContact({ subAccountId: accountId, subAccount, contact, channel, sentBy, source: "manual", settings });
    if (r.ok) out.sent++;
    else if (/do not disturb|no valid/i.test(r.reason || "")) out.skipped++;
    else out.failed++;
    out.results.push({ contactId: id, ...r });
    if (r.stop) {
      if (!out.sent) throw new HttpsError("failed-precondition", r.reason);
      return { ...out, stopped: true, message: r.reason };
    }
  }
  return out;
});

const newWidgetToken = () => crypto.randomBytes(16).toString("hex");

/** Saves templates / links / widget options. The widget token is generated here, never by the client. */
const saveReputationSettings = onCall(async (request) => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  await requirePermission(request, accountId, "marketing", "edit");
  const s = request.data?.settings || {};
  const str = (v, max) => String(v ?? "").slice(0, max);
  for (const key of ["google_review_url", "review_link"]) {
    if (s[key] && !isHttpUrl(s[key])) throw new HttpsError("invalid-argument", "Review links must start with http:// or https://.");
  }
  const sub = await db.collection("SubAccount").doc(accountId).get();
  const current = await loadSettings(accountId);
  const minRating = Math.min(Math.max(Number(s.widget_min_rating) || 4, 1), 5);
  const next = {
    sub_account_id: accountId, agency_id: sub.exists ? sub.data().agency_id || null : null,
    google_review_url: str(s.google_review_url, 500).trim(), review_link: str(s.review_link, 500).trim(),
    sms_template: str(s.sms_template, 1000), email_subject: str(s.email_subject, 200), email_template: str(s.email_template, 5000),
    widget_enabled: Boolean(s.widget_enabled), widget_min_rating: minRating,
    widget_token: request.data?.rotateToken || !current.widget_token ? newWidgetToken() : current.widget_token,
    updated_at: new Date().toISOString(),
  };
  await db.collection("ReputationSettings").doc(accountId).set(next);
  return { success: true, settings: next };
});

// ---- Public review widget ----------------------------------------------------

function timingSafeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const PUBLIC_STATUSES = new Set(["approved", "published", "responded"]);

async function widgetReviews(accountId, token) {
  if (!accountId || !token || accountId.length > 128 || token.length > 128) return null;
  const settings = await loadSettings(accountId);
  if (!settings.widget_enabled || !settings.widget_token || !timingSafeEqual(settings.widget_token, token)) return null;
  const min = Number(settings.widget_min_rating) || 4;
  const snap = await db.collection("Review").where("sub_account_id", "==", accountId).get();
  const reviews = snap.docs
    .map((d) => d.data())
    .filter((r) => PUBLIC_STATUSES.has(r.status) && r.hide_from_widget !== true && Number(r.rating) >= min)
    .sort((a, b) => String(b.review_date || b.created_at || "").localeCompare(String(a.review_date || a.created_at || "")))
    .slice(0, 50)
    .map((r) => ({
      reviewer_name: String(r.reviewer_name || "").slice(0, 80), rating: Math.min(Math.max(Math.round(Number(r.rating) || 0), 1), 5),
      text: String(r.review_text || "").slice(0, 1000), platform: String(r.platform || "").slice(0, 20),
      date: String(r.review_date || r.created_at || "").slice(0, 10), reply: r.reply ? String(r.reply).slice(0, 1000) : null,
    }));
  const avg = reviews.length ? Math.round((reviews.reduce((s, r) => s + r.rating, 0) / reviews.length) * 10) / 10 : null;
  return { reviews, count: reviews.length, average: avg };
}

function widgetScript(jsonUrl) {
  return `(function(){var U=${JSON.stringify(jsonUrl).replace(/</g, "\\u003c")};
function e(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}
function stars(n){var s="";for(var i=0;i<5;i++)s+=i<n?"\\u2605":"\\u2606";return s}
fetch(U).then(function(r){return r.json()}).then(function(d){var els=document.querySelectorAll("[data-nirantar-reviews]");
var h='<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a">';
if(d.average)h+='<div style="font-weight:600;margin-bottom:8px">'+e(d.average)+' / 5 \\u00b7 '+e(d.count)+' reviews</div>';
(d.reviews||[]).forEach(function(r){h+='<div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px;margin:8px 0"><div style="color:#f59e0b">'+stars(r.rating)+'</div><div style="font-weight:600;margin:4px 0">'+e(r.reviewer_name)+'</div><div style="line-height:1.5">'+e(r.text)+'</div>'+(r.reply?'<div style="margin-top:8px;padding-left:10px;border-left:2px solid #e2e8f0;color:#475569">'+e(r.reply)+'</div>':'')+'</div>'});
h+='</div>';for(var i=0;i<els.length;i++)els[i].innerHTML=h}).catch(function(){});})();`;
}

async function reviewWidgetHandler(req, res) {
  res.set("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") { res.set("Access-Control-Allow-Methods", "GET"); return res.status(204).send(""); }
  if (req.method !== "GET") return res.status(405).json({ error: "Use GET." });
  const parts = String(req.path || "").split("/").filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return ""; } });
  const [accountId, file = ""] = parts;
  const m = /^([A-Za-z0-9]+)(?:\.(json|js))?$/.exec(file);
  if (!m) return res.status(404).json({ error: "Widget not found." });
  const [, token, ext = "json"] = m;
  try {
    const data = await widgetReviews(accountId, token);
    if (!data) return res.status(404).json({ error: "Widget not found." });
    res.set("Cache-Control", "public, max-age=300");
    if (ext === "js") {
      // On the deployed function req.path is the part after /reviewWidget and the proxy reports http, so build the
      // public https URL from the function's region instead. The emulator keeps the request's own host.
      const jsonPath = String(req.path || "").replace(/\.js$/, ".json");
      const jsonUrl = process.env.FUNCTIONS_EMULATOR === "true"
        ? `${req.protocol || "http"}://${req.get ? req.get("host") : ""}${String(req.originalUrl || req.path || "").replace(/\.js(\?.*)?$/, ".json")}`
        : `${require("../lib/functionUrl").directFunctionUrl("reviewWidget")}${jsonPath.startsWith("/") ? "" : "/"}${jsonPath}`;
      return res.status(200).set("Content-Type", "application/javascript; charset=utf-8").send(widgetScript(jsonUrl));
    }
    return res.status(200).json(data);
  } catch (err) {
    console.error("[reviewWidget] failed:", err);
    return res.status(500).json({ error: "Widget unavailable." });
  }
}
const reviewWidget = onRequest({ cors: false }, reviewWidgetHandler);

module.exports = {
  cloudFunctions: { sendReviewRequest, saveReputationSettings, reviewWidget },
  sendReviewRequestToContact,
  reviewLinkOf,
  widgetReviews,
  handlers: { reviewWidget: reviewWidgetHandler },
  DEFAULTS: { DEFAULT_SMS, DEFAULT_SUBJECT, DEFAULT_EMAIL },
};
