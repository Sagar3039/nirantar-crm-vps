/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/whatsapp/send.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Sending WhatsApp through the Cloud API.
 *
 *   routeWhatsApp(accountId, { to, message, mediaUrls, contactId })
 *       Called first by twilioMessaging.deliverSms for every "whatsapp:+..." send (inbox, scheduled messages, the
 *       "Send WhatsApp" workflow step, Conversation AI, bulk text). Returns null when the sub-account's WhatsApp goes
 *       through Twilio, so deliverSms carries on exactly as before; otherwise sends free-form text / media through Meta
 *       and returns the same shape as deliverSms ({ sid: wamid, status, formattedTo, isWhatsApp: true, provider }).
 *       Free-form messages are refused outside Meta's 24-hour customer service window (WhatsAppThread.last_inbound_ms,
 *       written by the webhook): the server enforces it, whatever the browser shows.
 *   sendTemplateMessage({ accountId, contact, templateId, params, headerMediaUrl, activity })
 *       An approved template (allowed any time): the inbox's "Send template", the "Send WhatsApp template" workflow
 *       step and bulk WhatsApp. Writes the outbound Activity (type "whatsapp", provider_sid = wamid) and returns it.
 *
 * Billing: the customer's own WhatsApp Business account pays Meta, like a customer's own Twilio (whoPays.js, D3), so
 * a send only waits on the account locks and is metered at charge 0 (account "customer").
 * Errors are HttpsErrors with a plain message; details { status, code } let the workflow runner retry rate limits and
 * Meta outages only.
 */
const crypto = require("node:crypto");
const { HttpsError } = require("../../../apps/fb/https.cjs") /* VPS: was firebase-functions/v2/https */;
const { db } = require("../../../apps/fb/admin.cjs") /* VPS: was ../../lib/admin */;
const config = require("../meta/config.cjs") /* VPS: was ../meta/config */;
const store = require("./store.cjs") /* VPS: was ./store */;
const cloud = require("./cloud.cjs") /* VPS: was ./cloud */;
const model = require("./model.cjs") /* VPS: was ./model */;
const tpl = require("./templates.cjs") /* VPS: was ./templates */;
const { isChannelDnd, dndRefusalMessage } = require("../../../liveChat/vendor/helpers.cjs") /* VPS: was ../helpers */;

const RATE_PER_MINUTE = 60; // same bucket and limit as Twilio texts (deliverSms)

function httpsError(code, message, { retryable = false, status = null, metaCode = null } = {}) {
  const e = new HttpsError(code, message, { status, code: metaCode });
  e.retryable = retryable;
  return e;
}

const nameOf = (c) => [c?.first_name, c?.last_name].filter(Boolean).join(" ").trim() || c?.name || "This contact";

const billing = () => require("../../../apps/fb/billingHooks.cjs") /* VPS: was ../../billing/hooks */;
const rateLimit = (accountId) => require("../../../apps/fb/rateLimit.cjs") /* VPS: was ../../lib/rateLimit */.enforceRateLimit("sms", accountId, RATE_PER_MINUTE);

/** The platform Meta app + this sub-account's connection + its decrypted token, or a clear failed-precondition. */
async function usableConnection(accountId, conn = undefined) {
  const cfg = await config.loadAppConfig();
  if (!config.isConfigured(cfg)) {
    throw httpsError("failed-precondition", "The WhatsApp Business Platform isn't set up on this platform yet: the platform admin needs to add the Meta app first.");
  }
  const c = conn === undefined ? await store.loadConnection(accountId) : conn;
  if (!c?.phone_number_id || !c?.token_enc) {
    throw httpsError("failed-precondition", "WhatsApp (Meta Cloud API) isn't connected for this sub-account. Connect a number in Settings → WhatsApp, or switch the provider back to Twilio.");
  }
  if (c.status === "needs_reconnect") {
    throw httpsError("failed-precondition", `The WhatsApp connection for ${c.display_phone_number || "your number"} expired or was removed. Ask an admin to reconnect it in Settings → WhatsApp.`);
  }
  return { cfg, conn: c, token: store.accessToken(c), appSecret: store.appSecretFor(c, cfg) };
}

/** Graph error -> HttpsError with a plain message (and marks the connection when the token is dead). */
async function mapSendError(err, { accountId, name = "This contact" } = {}) {
  if (err instanceof HttpsError) return err;
  if (err?.timeout) return httpsError("deadline-exceeded", "WhatsApp took too long to respond. The message may not have been sent; check before trying again.", { retryable: true, status: 504 });
  if (err?.network) return httpsError("unavailable", "Couldn't reach WhatsApp. Try again in a moment.", { retryable: true, status: 503 });
  const info = model.errorInfo(err?.code, { name, status: Number(err?.status) || 0, detail: err?.message });
  if (info.reconnect) {
    try { await store.markStatus(accountId, "needs_reconnect", info.message); } catch { /* still report the real problem */ }
  }
  const status = info.code === "resource-exhausted" ? 429 : info.retryable ? 503 : Number(err?.status) || 400;
  return httpsError(info.code, info.message, { retryable: info.retryable, status, metaCode: err?.code ?? null });
}

async function defaultCountry(accountId) {
  // VPS: the sub-account's own calling code (lib/phoneDefault.js), also without Twilio credentials.
  try {
    const rtImpl = require("../../../apps/fb/runtime.cjs").rt.impl;
    const dial = rtImpl.defaultDialCode ? await rtImpl.defaultDialCode(accountId) : "";
    if (dial) return dial;
  } catch { /* fall back below */ }
  try {
    const cred = await require("../../../apps/fb/credentialsStore.cjs") /* VPS: was ../../lib/credentialsStore */.getTwilioCredDoc(accountId);
    return cred?.default_country_code || "91";
  } catch {
    return "91";
  }
}

/** A phone number -> Cloud API digits, or invalid-argument. */
async function recipientDigits(accountId, phone) {
  const raw = String(phone || "").replace(/^whatsapp:/i, "").trim();
  const needsCountry = raw && !raw.startsWith("+") && !raw.startsWith("00");
  const dial = needsCountry ? await defaultCountry(accountId) : "91";
  // VPS: the shared rule (lib/phoneDefault.js) when the runtime provides it.
  const rtImpl = require("../../../apps/fb/runtime.cjs").rt.impl;
  const digits = rtImpl.normalizePhone ? (rtImpl.normalizePhone(raw, dial).slice(1) || null) : model.toWaDigits(raw, dial);
  if (!digits) throw httpsError("invalid-argument", `"${raw || "(empty)"}" doesn't look like a WhatsApp number. Include the country code, e.g. +91...`);
  return digits;
}

async function windowFor(accountId, waId, contactId, now = Date.now()) {
  const thread = await store.findThread(accountId, waId, contactId);
  return model.windowState(thread?.last_inbound_ms, now);
}

/**
 * Remembers which contact a number belongs to when we message it first (no window change): the customer's reply to a
 * business-initiated template then lands on that contact, however its phone is written. Never throws.
 */
async function linkThread(accountId, waId, contactId, conn) {
  if (!contactId) return;
  try {
    const ref = store.threadRef(accountId, waId);
    const snap = await ref.get();
    if (snap.exists && snap.data()?.contact_id) return;
    await ref.set({ sub_account_id: accountId, agency_id: conn?.agency_id || null, wa_id: waId, contact_id: String(contactId), phone_number_id: conn?.phone_number_id || null, updated_at: new Date().toISOString() }, { merge: true });
  } catch (err) {
    console.warn("[whatsapp] thread link not saved:", err?.message);
  }
}

function formatDate(ms) {
  try {
    return new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace("T", " ");
  }
}

function windowClosedError(w, name = "The customer") {
  const when = w.last_inbound_ms ? ` ${name} last wrote on ${formatDate(w.last_inbound_ms)} (India time).` : ` ${name} hasn't messaged this WhatsApp number yet.`;
  return httpsError("failed-precondition", `WhatsApp only allows free-form messages within 24 hours of the customer's last message.${when} Send an approved template instead.`);
}

/** Cloud API message object for one media link (image / video / audio / document). */
function mediaMessage(url, { caption = "", contentType = "", name = "" } = {}) {
  const ct = String(contentType || "").toLowerCase();
  const rawPath = (() => { try { return decodeURIComponent(new URL(url).pathname); } catch { return ""; } })();
  const path = rawPath.toLowerCase();
  let kind = "document";
  if (/^image\/(jpe?g|png)/.test(ct) || /\.(jpe?g|png)$/.test(path)) kind = "image";
  else if (/^video\/(mp4|3gpp)/.test(ct) || /\.(mp4|3gp)$/.test(path)) kind = "video";
  else if (/^audio\//.test(ct) || /\.(aac|amr|mp3|m4a|ogg|opus)$/.test(path)) kind = "audio";
  const obj = { link: String(url) };
  if (caption && kind !== "audio") obj.caption = String(caption).slice(0, 1024);
  if (kind === "document") obj.filename = String(name || rawPath.split("/").pop() || "file").slice(0, 200);
  return { type: kind, [kind]: obj };
}

/** Free-form messages to send, in order: one media with the text as caption, or the text then each file. */
function freeFormMessages(text, media = []) {
  const body = String(text || "").trim();
  if (media.length === 1 && body && body.length <= 1024) {
    const m = mediaMessage(media[0].url, { caption: body, contentType: media[0].content_type, name: media[0].name });
    if (m.type !== "audio") return [m];
  }
  const out = [];
  if (body) out.push({ type: "text", text: { body: body.slice(0, 4096), preview_url: /https?:\/\//i.test(body) } });
  for (const f of media) out.push(mediaMessage(f.url, { contentType: f.content_type, name: f.name }));
  return out;
}

/**
 * deliverSms's WhatsApp branch. null = this sub-account uses Twilio (deliverSms continues). `media` may carry
 * { url, content_type, name } (else mediaUrls strings).
 */
async function routeWhatsApp(accountId, { to, message, mediaUrls = [], media = null, contactId = null, now = Date.now() } = {}) {
  const { provider, conn } = await store.resolveProvider(accountId);
  if (provider !== "meta") return null;
  const ctx = await usableConnection(accountId, conn);
  const waId = await recipientDigits(accountId, to);
  const files = (Array.isArray(media) ? media : (Array.isArray(mediaUrls) ? mediaUrls : []).map((url) => ({ url })))
    .filter((f) => f && typeof f.url === "string" && /^https:\/\//i.test(f.url)).slice(0, 10);
  const body = String(message || "").trim();
  if (!body && !files.length) throw httpsError("invalid-argument", "Type a message first.");
  if (body.length > 4096) throw httpsError("invalid-argument", "WhatsApp messages are limited to 4,096 characters.");

  const w = await windowFor(accountId, waId, contactId, now);
  if (!w.open) throw windowClosedError(w);

  await rateLimit(accountId);
  await billing().checkCanSend(accountId, { service: "whatsapp", account: "customer", originKey: `wa:${crypto.randomUUID()}` });

  let first = null;
  const messages = freeFormMessages(body, files);
  for (const msg of messages) {
    try {
      const res = await cloud.sendMessage(ctx.cfg, { phoneNumberId: ctx.conn.phone_number_id, token: ctx.token, appSecret: ctx.appSecret, to: waId, message: msg });
      if (!first) first = res.wamid;
    } catch (err) {
      if (!first) throw await mapSendError(err, { accountId });
      console.warn(`[whatsapp] part ${messages.indexOf(msg) + 1}/${messages.length} failed (code ${err?.code ?? "?"}).`);
      break;
    }
  }
  await billing().recordSms(accountId, { sid: first, body, isWhatsApp: true, mediaCount: files.length, account: "customer" });
  await linkThread(accountId, waId, contactId, ctx.conn);
  return { sid: first, status: "sent", formattedTo: `whatsapp:+${waId}`, isWhatsApp: true, provider: "meta" };
}

/** A plain text inside an open window (STOP / START confirmations). Returns the wamid or null; never throws. */
async function sendSystemText(accountId, waId, text) {
  try {
    const ctx = await usableConnection(accountId);
    const { wamid } = await cloud.sendMessage(ctx.cfg, { phoneNumberId: ctx.conn.phone_number_id, token: ctx.token, appSecret: ctx.appSecret, to: waId, message: { type: "text", text: { body: String(text).slice(0, 1000) } } });
    await billing().recordSms(accountId, { sid: wamid, body: text, isWhatsApp: true, account: "customer" });
    return wamid;
  } catch (err) {
    console.warn(`[whatsapp] confirmation not sent (code ${err?.code ?? "?"}): ${String(err?.message || "").slice(0, 120)}`);
    return null;
  }
}

/**
 * Sends an approved template to a contact and writes the outbound Activity. `params` are already merge-tag-rendered
 * values keyed like templates.templateVariables ("body.1", "header.1", "button.0"). `activity` adds fields to the
 * Activity (sender / automation / bulk ids). Returns { activityId, wamid, preview, to }.
 */
async function sendTemplateMessage({ accountId, contact, templateId, params = {}, headerMediaUrl = "", activity = {}, skipRateLimit = false }) {
  if (!contact || contact.sub_account_id !== accountId) throw httpsError("not-found", "Contact not found.");
  if (isChannelDnd(contact, "whatsapp")) throw httpsError("failed-precondition", dndRefusalMessage(contact, "whatsapp"));
  const ctx = await usableConnection(accountId);
  const template = await store.loadTemplate(accountId, String(templateId || ""));
  if (!template) throw httpsError("not-found", "That WhatsApp template isn't in this sub-account any more. Sync templates in Settings → WhatsApp.");
  let components;
  try {
    components = tpl.buildSendComponents(template, params, { headerMediaUrl });
  } catch (err) {
    throw httpsError(tpl.sendability(template).ok ? "invalid-argument" : "failed-precondition", err.message);
  }
  if (!contact.phone) throw httpsError("failed-precondition", `${nameOf(contact)} has no phone number.`);
  const waId = await recipientDigits(accountId, contact.phone);
  // VPS: a number that replied STOP on WhatsApp gets no template until START, whatever DND says (conversations/optOut.js).
  const optImpl = require("../../../apps/fb/runtime.cjs").rt.impl;
  const optedOut = optImpl.whatsappOptOut ? await optImpl.whatsappOptOut(accountId, waId) : null;
  if (optedOut) throw new HttpsError("failed-precondition", optedOut, { opted_out: true, channel: "whatsapp" });

  if (!skipRateLimit) await rateLimit(accountId);
  await billing().checkCanSend(accountId, { service: "whatsapp", account: "customer", originKey: `wa:${crypto.randomUUID()}` });

  let wamid;
  try {
    ({ wamid } = await cloud.sendMessage(ctx.cfg, {
      phoneNumberId: ctx.conn.phone_number_id,
      token: ctx.token,
      appSecret: ctx.appSecret,
      to: waId,
      message: { type: "template", template: { name: template.name, language: { code: template.language }, ...(components.length ? { components } : {}) } },
    }));
  } catch (err) {
    throw await mapSendError(err, { accountId, name: nameOf(contact) });
  }
  const preview = tpl.renderPreview(template, Object.fromEntries(tpl.templateVariables(template).map((v) => [v.key, tpl.cleanParam(params[v.key], 2000)])));
  await billing().recordSms(accountId, { sid: wamid, body: preview, isWhatsApp: true, account: "customer" });
  await linkThread(accountId, waId, contact.id, ctx.conn);

  const now = new Date().toISOString();
  const ref = db.collection("Activity").doc();
  await ref.set({
    type: "whatsapp",
    direction: "outbound",
    title: `WhatsApp template sent to +${waId}`,
    description: preview,
    contact_id: contact.id,
    contact_name: nameOf(contact) === "This contact" ? `+${waId}` : nameOf(contact),
    sub_account_id: accountId,
    agency_id: contact.agency_id || ctx.conn.agency_id || null,
    owner_email: "",
    status: "sent", // becomes delivered / read / failed through whatsappWebhook
    provider: "meta",
    provider_sid: wamid,
    to_number: `whatsapp:+${waId}`,
    from_number: ctx.conn.display_phone_number ? `whatsapp:+${String(ctx.conn.display_phone_number).replace(/\D/g, "")}` : null,
    whatsapp_template: { id: template.template_id, name: template.name, language: template.language, category: template.category },
    ...(headerMediaUrl && tpl.needsHeaderMedia(template) ? { attachments: [{ url: String(headerMediaUrl), name: "Header", content_type: "" }] } : {}),
    created_date: now,
    updated_date: now,
    ...activity,
  });
  return { activityId: ref.id, wamid, preview, to: `+${waId}` };
}

// ---- bulk WhatsApp (bulkMessaging.js) -----------------------------------------------------------

function cleanValues(values) {
  const out = {};
  if (values && typeof values === "object" && !Array.isArray(values)) {
    for (const [k, v] of Object.entries(values).slice(0, 40)) {
      if (/^(header|body|button)\.[A-Za-z0-9_]{1,60}$/.test(k)) out[k] = String(v ?? "").slice(0, 1000);
    }
  }
  return out;
}

/**
 * Bulk action content for WhatsApp on Meta: { wa_template, message } (message = the preview shown in Bulk Actions),
 * or null when the sub-account sends WhatsApp through Twilio. Validates the template and that every variable has a
 * value (merge tags allowed; they are filled in per contact).
 */
async function bulkTemplateContent(accountId, data = {}) {
  const { provider } = await store.resolveProvider(accountId);
  if (provider !== "meta") return null;
  await usableConnection(accountId);
  const wt = data.wa_template && typeof data.wa_template === "object" ? data.wa_template : null;
  if (!wt?.template_id) {
    throw httpsError("invalid-argument", "Pick an approved WhatsApp template. Meta only allows free-form messages within 24 hours of each customer's last message, so bulk WhatsApp uses templates.");
  }
  const template = await store.loadTemplate(accountId, String(wt.template_id));
  if (!template) throw httpsError("not-found", "That WhatsApp template isn't in this sub-account any more. Sync templates in Settings → WhatsApp.");
  const ok = tpl.sendability(template);
  if (!ok.ok) throw httpsError("failed-precondition", ok.reason);
  const values = cleanValues(wt.values);
  const missing = tpl.templateVariables(template).filter((v) => !String(values[v.key] || "").trim());
  if (missing.length) throw httpsError("invalid-argument", `Fill in ${missing.map((v) => v.label).join(", ")}.`);
  const headerMediaUrl = String(wt.header_media_url || "").trim().slice(0, 2000);
  if (tpl.needsHeaderMedia(template) && !tpl.isHttpsUrl(headerMediaUrl)) throw httpsError("invalid-argument", "This template needs a public https link to its header image, video or document.");
  return {
    wa_template: { template_id: template.template_id, name: template.name, language: template.language, values, ...(headerMediaUrl ? { header_media_url: headerMediaUrl } : {}) },
    message: tpl.renderPreview(template, values).slice(0, 1600),
  };
}

/** One bulk recipient (sendSmsOne's WhatsApp-template branch). Returns { ok: true, messageId }; throws on failure. */
async function sendBulkTemplate({ action, contact, recipientId, creator }) {
  const wt = action.content.wa_template;
  const values = wt.values || {};
  const texts = Object.values(values);
  const { renderTemplate, loadMergeContext } = require("../../../apps/fb/templateRender.cjs") /* VPS: was ../../lib/templateRender */;
  const ctx = texts.some((t) => String(t).includes("{{"))
    ? await loadMergeContext({ subAccountId: action.sub_account_id, contact, texts, fallbackUser: creator ? { ...creator, name: creator.display_name || creator.name || "" } : null })
    : null;
  const params = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, ctx ? renderTemplate(v, ctx) : v]));
  const creatorName = creator?.display_name || creator?.name || creator?.full_name || (creator?.email ? creator.email.split("@")[0] : "Bulk action");
  const res = await sendTemplateMessage({
    accountId: action.sub_account_id,
    contact,
    templateId: wt.template_id,
    params,
    headerMediaUrl: wt.header_media_url || "",
    skipRateLimit: true, // the bulk worker has its own per-minute limit
    activity: {
      owner_email: creator?.email || "", owner_name: creatorName, sender_id: action.created_by_uid || null, sender_name: creatorName, sender_email: creator?.email || "",
      automated: true, bulk_action_id: action.id, bulk_recipient_id: recipientId,
    },
  });
  return { ok: true, messageId: res.wamid };
}

module.exports = {
  routeWhatsApp, sendTemplateMessage, sendSystemText, bulkTemplateContent, sendBulkTemplate,
  usableConnection, mapSendError, recipientDigits, windowFor, freeFormMessages, mediaMessage, cleanValues, httpsError,
};
