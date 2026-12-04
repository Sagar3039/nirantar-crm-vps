/**
 * How a message attachment is shown in Conversations (pure; the node tests load it). Media received from senders
 * is copied by the server from Twilio / Meta to the CRM's own file store (server/src/conversations/inboundMedia.js);
 * until then the attachment still points at the provider, which the browser cannot load (Twilio media needs the
 * account's password), so such items are never put in an <img> / <video> / <audio> tag.
 *
 *   attachmentKind(a)          "image" | "video" | "audio" | "file" | "pending" | "unavailable"
 *   needsServerCopy(list)      true when the server should be asked to copy the provider items now
 *   fileHref(url, apiBase)     "/api/v1/files/..." on the API's origin (the app may run on another origin in dev)
 *   isVpsFile(url)             a CRM file link (needs the file-session cookie in media tags)
 *   canPlayInBrowser(type)     false for phone voice-note formats (AMR / 3GPP) browsers cannot play: offer a download
 */

const IMAGE_TYPE = /^image\/(png|jpe?g|gif|webp|bmp|avif|heic|heif)\b/i;
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|bmp|avif)(\?|$)/i;
const VIDEO_TYPE = /^video\//i;
const VIDEO_EXT = /\.(mp4|m4v|mov|webm|3gp)(\?|$)/i;
const AUDIO_TYPE = /^audio\//i;
const AUDIO_EXT = /\.(mp3|m4a|wav|ogg|oga|opus|aac|amr)(\?|$)/i;
const VPS_FILE = /\/v1\/files\/accounts\//;

/** A link of the provider (Twilio's REST API) that only the server can open with the account's credentials. */
export function isProviderUrl(url) {
  try {
    const u = new URL(String(url));
    return u.hostname.toLowerCase() === "api.twilio.com";
  } catch {
    return false;
  }
}

export const isVpsFile = (url) => VPS_FILE.test(String(url || ""));

/** The item still waits on the provider: a Twilio link, or a WhatsApp media id that was never saved. */
export const isPendingAttachment = (a) => Boolean(a) && !a.path && ((a.url && isProviderUrl(a.url)) || (!a.url && Boolean(a.wa_media_id)));

export function attachmentKind(a) {
  if (!a) return "unavailable";
  if (isPendingAttachment(a)) return a.provider_gone || a.fetch_error ? "unavailable" : "pending";
  if (!a.url) return "unavailable";
  const type = String(a.content_type || "").toLowerCase();
  const name = `${a.name || ""} ${a.url}`;
  // "image/svg+xml" is never shown inline (the file server sends it as a download)
  if (IMAGE_TYPE.test(type) || (!type && IMAGE_EXT.test(name))) return "image";
  if (VIDEO_TYPE.test(type) || (!type && VIDEO_EXT.test(name))) return "video";
  if (AUDIO_TYPE.test(type) || (!type && AUDIO_EXT.test(name))) return "audio";
  if (!type || type === "application/octet-stream") {
    if (IMAGE_EXT.test(name)) return "image";
    if (VIDEO_EXT.test(name)) return "video";
    if (AUDIO_EXT.test(String(a.name || ""))) return "audio";
  }
  return "file";
}

/** Ask the server to copy now: some items wait on the provider and were not reported gone. */
export const needsServerCopy = (list) => (list || []).some((a) => isPendingAttachment(a) && !a.provider_gone);

/** Browsers cannot play phone voice-note formats (AMR, 3GPP audio): those get a download link instead. */
export function canPlayInBrowser(type) {
  const t = String(type || "").toLowerCase().split(";")[0].trim();
  return !/^audio\/(amr|amr-wb|3gpp|3gpp2)$/.test(t);
}

/** Relative "/api/v1/files/..." -> the API's origin when the API runs elsewhere (VITE_CRM_API_URL). */
export function fileHref(url, apiBase = "") {
  const u = String(url || "");
  if (!u.startsWith("/") || u.startsWith("//") || !apiBase) return u;
  try {
    const base = new URL(apiBase);
    const prefix = base.pathname.replace(/\/+$/, ""); // "/api"
    if (prefix && u.startsWith(`${prefix}/`)) return `${base.origin}${u}`;
    if (!prefix && u.startsWith("/api/")) return `${base.origin}${u.slice(4)}`;
    return `${base.origin}${u}`;
  } catch {
    return u;
  }
}

/** File name for the download link. */
export function attachmentLabel(a, i = 0) {
  return String(a?.name || "").trim() || `Attachment ${i + 1}`;
}
