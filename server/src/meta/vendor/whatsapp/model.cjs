/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/whatsapp/model.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * WhatsApp Business Platform (Meta Cloud API) - pure rules, no Firebase / network (unit-tested in
 * functions/test/whatsapp-cloud.test.js):
 *
 *   windowState        Meta's 24-hour customer service window from the customer's last message time
 *   pickProvider       which provider a sub-account's WhatsApp goes through ("meta" | "twilio")
 *   toWaDigits         a contact phone -> the digits Cloud API addresses ("919876543210")
 *   parseInbound       one webhook `messages[]` entry -> what the inbox stores (text, media, location, replies...)
 *   statusRank / shouldApplyStatus   sent < failed < delivered < read, so late or repeated statuses never go back
 *   errorInfo          Cloud API error code -> plain message, gRPC-ish code and whether a retry can help
 */

const HOUR = 60 * 60 * 1000;
const WINDOW_MS = 24 * HOUR;

/** { open, last_inbound_ms, closes_at_ms } - open while less than 24 hours passed since the customer's last message. */
function windowState(lastInboundMs, now = Date.now()) {
  const last = Number(lastInboundMs) || 0;
  if (!last) return { open: false, last_inbound_ms: 0, closes_at_ms: 0 };
  const closes = last + WINDOW_MS;
  return { open: now < closes, last_inbound_ms: last, closes_at_ms: closes };
}

/**
 * The sub-account's WhatsApp provider. Meta only when an admin chose it AND a Cloud API number is connected;
 * everything else stays on Twilio (the original WhatsApp channel). `connection` = the WhatsAppConnection doc or null.
 */
function pickProvider(connection) {
  return connection && connection.provider === "meta" && connection.phone_number_id ? "meta" : "twilio";
}

/** The digits Cloud API sends to: E.164 without "+". null when the number can't be a phone number. */
function toWaDigits(phone, defaultCountryCode = "91") {
  const raw = String(phone || "").replace(/^whatsapp:/i, "").trim();
  if (!raw) return null;
  const hasPlus = raw.startsWith("+") || raw.startsWith("00");
  let digits = raw.replace(/\D/g, "");
  if (raw.startsWith("00")) digits = digits.slice(2);
  if (!hasPlus) {
    const cc = String(defaultCountryCode || "91").replace(/\D/g, "");
    digits = digits.replace(/^0+/, "");
    if (!(cc && digits.length > 10 && digits.startsWith(cc))) digits = `${cc}${digits}`;
  }
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

// ---- inbound messages ---------------------------------------------------------------------------

const MEDIA_KINDS = ["image", "video", "audio", "document", "sticker"];
const MEDIA_LABEL = { image: "Photo", video: "Video", audio: "Audio", document: "Document", sticker: "Sticker" };
const UNSUPPORTED_TEXT = "(Sent something that can't be shown here. Open WhatsApp to see it.)";

function eventTimeMs(ts, now = Date.now()) {
  let n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return now;
  if (n < 1e12) n *= 1000; // Cloud API timestamps are seconds
  return n > now + 60 * 1000 ? now : n;
}

const clip = (s, n) => String(s || "").slice(0, n);

/**
 * One `value.messages[]` entry -> { wamid, waId, timeMs, kind, text, media, keywordText, replyTo, interactive }
 * or { skip: reason }. `media` = { id, mime_type, filename, kind } (downloaded by the webhook, see media.js).
 * `keywordText` is what STOP / START keywords are read from (typed text and button titles only).
 */
function parseInbound(m, now = Date.now()) {
  if (!m || typeof m !== "object") return { skip: "invalid" };
  const wamid = typeof m.id === "string" ? m.id.slice(0, 200) : "";
  const waId = String(m.from || "").replace(/\D/g, "");
  if (!wamid || waId.length < 6 || waId.length > 20) return { skip: "invalid" };
  const base = { wamid, waId, timeMs: eventTimeMs(m.timestamp, now), replyTo: m.context?.id ? String(m.context.id).slice(0, 200) : null };
  const type = String(m.type || "");

  if (type === "text") {
    const text = clip(m.text?.body, 5000);
    return text ? { ...base, kind: "text", text, keywordText: text, media: null } : { skip: "empty" };
  }
  if (MEDIA_KINDS.includes(type)) {
    const obj = m[type] || {};
    const id = obj.id ? String(obj.id) : "";
    const label = type === "audio" && obj.voice ? "Voice message" : MEDIA_LABEL[type];
    const filename = type === "document" && obj.filename ? clip(obj.filename, 200) : null;
    return {
      ...base,
      kind: type,
      text: clip(obj.caption, 3000),
      keywordText: "",
      media: id ? { id, mime_type: clip(obj.mime_type, 100) || "application/octet-stream", filename, kind: type, label } : null,
      mediaLabel: filename || label,
    };
  }
  if (type === "location") {
    const l = m.location || {};
    const lat = Number(l.latitude);
    const lng = Number(l.longitude);
    const where = [l.name, l.address].filter(Boolean).map((x) => clip(x, 300)).join(", ");
    const map = Number.isFinite(lat) && Number.isFinite(lng) ? `https://www.google.com/maps?q=${lat},${lng}` : "";
    return { ...base, kind: "location", text: ["Shared a location", where, map].filter(Boolean).join("\n"), keywordText: "", media: null };
  }
  if (type === "contacts") {
    const people = (Array.isArray(m.contacts) ? m.contacts : []).slice(0, 5).map((c) => {
      const name = clip(c?.name?.formatted_name || [c?.name?.first_name, c?.name?.last_name].filter(Boolean).join(" ") || "Contact", 120);
      const phone = clip(c?.phones?.[0]?.phone || c?.phones?.[0]?.wa_id || "", 40);
      return phone ? `${name} (${phone})` : name;
    });
    return { ...base, kind: "contacts", text: `Shared ${people.length === 1 ? "a contact" : "contacts"}: ${people.join(", ") || "Contact"}`, keywordText: "", media: null };
  }
  if (type === "interactive") {
    const i = m.interactive || {};
    if (i.type === "button_reply") {
      const title = clip(i.button_reply?.title, 200) || "Tapped a button";
      return { ...base, kind: "interactive", text: title, keywordText: title, media: null, interactive: { type: "button_reply", id: clip(i.button_reply?.id, 256) } };
    }
    if (i.type === "list_reply") {
      const title = clip(i.list_reply?.title, 200) || "Picked an option";
      const desc = clip(i.list_reply?.description, 300);
      return { ...base, kind: "interactive", text: desc ? `${title}\n${desc}` : title, keywordText: title, media: null, interactive: { type: "list_reply", id: clip(i.list_reply?.id, 256) } };
    }
    if (i.type === "nfm_reply") {
      return { ...base, kind: "interactive", text: clip(i.nfm_reply?.body, 1000) || "Submitted a WhatsApp form", keywordText: "", media: null, interactive: { type: "nfm_reply" } };
    }
    return { ...base, kind: "interactive", text: UNSUPPORTED_TEXT, keywordText: "", media: null };
  }
  if (type === "button") {
    const text = clip(m.button?.text || m.button?.payload, 200) || "Tapped a button";
    return { ...base, kind: "button", text, keywordText: text, media: null, interactive: { type: "quick_reply", id: clip(m.button?.payload, 256) } };
  }
  if (type === "order") {
    const items = Array.isArray(m.order?.product_items) ? m.order.product_items.length : 0;
    return { ...base, kind: "order", text: `Sent an order (${items} item${items === 1 ? "" : "s"})${m.order?.text ? `\n${clip(m.order.text, 1000)}` : ""}`, keywordText: "", media: null };
  }
  if (type === "reaction") return { skip: "reaction" };
  if (type === "system" || type === "request_welcome" || type === "ephemeral") return { skip: "system" };
  // "unsupported", "unknown", anything newer than this code
  return { ...base, kind: "unsupported", text: UNSUPPORTED_TEXT, keywordText: "", media: null };
}

// ---- delivery statuses --------------------------------------------------------------------------

const STATUS_RANK = { sending: 0, queued: 0, accepted: 0, sent: 1, failed: 2, undelivered: 2, delivered: 3, read: 4 };
const statusRank = (s) => (Object.prototype.hasOwnProperty.call(STATUS_RANK, s) ? STATUS_RANK[s] : -1);

/** A status from Meta replaces the stored one only when it moves forward (Meta may send them late or twice). */
function shouldApplyStatus(current, next) {
  if (!["sent", "delivered", "read", "failed"].includes(next)) return false;
  return statusRank(next) > statusRank(String(current || ""));
}

// ---- errors -------------------------------------------------------------------------------------

const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80007, 130429, 131056]);

/**
 * Cloud API error code -> { code (HttpsError code), message, retryable, reconnect }. `name` = the contact's name for
 * messages about one recipient. Error codes: developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes.
 */
function errorInfo(metaCode, { name = "This contact", status = 0, detail = "" } = {}) {
  const c = Number(metaCode);
  const plain = (code, message, extra = {}) => ({ code, message, retryable: false, reconnect: false, ...extra });
  if (c === 190) return plain("failed-precondition", "Meta says the WhatsApp access token expired or was revoked. Ask an admin to reconnect WhatsApp in Settings → WhatsApp.", { reconnect: true });
  if (c === 131047) return plain("failed-precondition", `More than 24 hours passed since ${name} last messaged you, so WhatsApp only accepts an approved template now.`);
  if (c === 131026) return plain("failed-precondition", `${name} can't receive this WhatsApp message (the number may not be on WhatsApp, or their app is out of date).`);
  if (c === 131050) return plain("failed-precondition", `${name} has stopped marketing messages from your business on WhatsApp.`);
  if (c === 131049) return plain("failed-precondition", `Meta didn't deliver this marketing message to ${name} to keep the number of marketing messages people receive low. Try again later or send a utility template.`);
  if (c === 131021) return plain("invalid-argument", "You can't send a WhatsApp message to your own business number.");
  if (c === 131030) return plain("failed-precondition", `While your WhatsApp number is a test number, it can only message numbers on its allowed list (Meta's API Setup page). Add ${name}'s number there.`);
  if (c === 131031 || c === 368) return plain("failed-precondition", "Meta has restricted your WhatsApp Business account. Check WhatsApp Manager for details.");
  if (c === 131042) return plain("failed-precondition", "Meta couldn't charge your WhatsApp Business account. Add or fix the payment method in WhatsApp Manager.");
  if (c === 131045 || c === 133010) return plain("failed-precondition", "Your WhatsApp number isn't registered with the Cloud API yet. Reconnect it in Settings → WhatsApp and enter the 6-digit PIN.");
  if (c === 132000 || c === 132012 || c === 132018) return plain("invalid-argument", "The template's variables don't match what Meta expects. Sync templates in Settings → WhatsApp and fill in every variable again.");
  if (c === 132001) return plain("failed-precondition", "Meta doesn't have this template in this language (it may have been deleted). Sync templates in Settings → WhatsApp.");
  if (c === 132005) return plain("invalid-argument", "The template is too long once the variables are filled in. Use shorter values.");
  if (c === 132007) return plain("failed-precondition", "Meta refused this template because it breaks their policy.");
  if (c === 132015 || c === 132016) return plain("failed-precondition", "Meta paused or disabled this template because of low quality. Pick another template.");
  if (c === 131051) return plain("invalid-argument", "WhatsApp doesn't support this kind of message.");
  if (c === 131052 || c === 131053) return plain("invalid-argument", "WhatsApp couldn't download the attached file. Use a public https link to a supported file type.");
  if (RATE_LIMIT_CODES.has(c) || status === 429) return plain("resource-exhausted", "WhatsApp is limiting how fast messages can be sent. Try again in a few minutes.", { retryable: true });
  if (c === 10 || c === 200 || c === 3 || c === 131005 || (c > 200 && c < 300)) {
    return plain("failed-precondition", "The WhatsApp access token is missing a permission (whatsapp_business_messaging). Reconnect WhatsApp in Settings → WhatsApp.");
  }
  if (c === 131000 || c === 1 || c === 2 || status >= 500) return plain("unavailable", "WhatsApp is having trouble right now. Try again shortly.", { retryable: true });
  if (c === 100 || c === 131008 || c === 131009) return plain("invalid-argument", `WhatsApp rejected the message${detail ? `: ${String(detail).slice(0, 200)}` : "."}`);
  return plain("unknown", `WhatsApp couldn't send the message${detail ? `: ${String(detail).slice(0, 200)}` : "."}`);
}

module.exports = {
  WINDOW_MS, MEDIA_KINDS, UNSUPPORTED_TEXT,
  windowState, pickProvider, toWaDigits, parseInbound, eventTimeMs, statusRank, shouldApplyStatus, errorInfo,
};
