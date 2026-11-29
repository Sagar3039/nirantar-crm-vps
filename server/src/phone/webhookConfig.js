/**
 * Which addresses a Twilio number / TwiML app should call, and what a number's current addresses mean. Pure.
 *
 *   vpsNumberWebhooks(base)         SmsUrl / StatusCallback / VoiceUrl (+ methods) of the VPS (base = PUBLIC_BASE_URL)
 *   vpsVoiceAppUrl(base)            the browser dialer's TwiML App Voice URL
 *   firebaseNumberWebhooks(opts)    what functions/src/lib/twilioWebhooks.js numberWebhooks() sets (rollback)
 *   firebaseVoiceAppUrl(opts)
 *   classifyUrl(url, base)          vps | vps_other | firebase | empty | demo | foreign
 *   numberPlan(number, base, mode)  -> { state, patch, detail }   mode: "repair" (hourly) | "assign" | "repoint" | "rollback"
 *   messagingServiceIssue(service)  null | { sid, name, inbound_url, message }
 */

export const VPS_PATHS = { sms: "/webhooks/sms-inbound", status: "/webhooks/sms-status", voice: "/webhooks/voice-inbound", app: "/webhooks/voice-outbound" };
// Accepted aliases of our own endpoints (an older VPS path is ours and may be rewritten).
const VPS_ALIASES = ["/webhooks/message-status"];

const clean = (b) => String(b || "").replace(/\/+$/, "");

export function vpsNumberWebhooks(base) {
  const b = clean(base);
  if (!/^https:\/\//.test(b)) throw new Error("PUBLIC_BASE_URL must be an https:// address before numbers can be pointed at the VPS.");
  return {
    SmsUrl: `${b}${VPS_PATHS.sms}`, SmsMethod: "POST",
    StatusCallback: `${b}${VPS_PATHS.status}`, StatusCallbackMethod: "POST",
    VoiceUrl: `${b}${VPS_PATHS.voice}`, VoiceMethod: "POST",
  };
}
export const vpsVoiceAppUrl = (base) => `${clean(base)}${VPS_PATHS.app}`;

/** functions/src/lib/twilioWebhooks.js numberWebhooks(): direct function URLs, us-central1 of project nirantarcrm. */
export function firebaseNumberWebhooks({ projectId = "nirantarcrm", region = "us-central1" } = {}) {
  const f = (name) => `https://${region}-${projectId}.cloudfunctions.net/${name}`;
  return {
    SmsUrl: f("smsInbound"), SmsMethod: "POST",
    StatusCallback: f("smsStatusCallback"), StatusCallbackMethod: "POST",
    VoiceUrl: f("voiceInbound"), VoiceMethod: "POST",
  };
}
export const firebaseVoiceAppUrl = ({ projectId = "nirantarcrm", region = "us-central1" } = {}) => `https://${region}-${projectId}.cloudfunctions.net/voiceOutbound`;

function parse(url) {
  try { return new URL(String(url)); } catch { return null; }
}

/** What an address on a number / app is, seen from this VPS (base). */
export function classifyUrl(url, base) {
  const s = String(url || "").trim();
  if (!s) return "empty";
  const u = parse(s);
  if (!u) return "foreign";
  if (/(^|\.)demo\.twilio\.com$/i.test(u.hostname)) return "demo";
  const b = parse(clean(base));
  const all = [...Object.values(VPS_PATHS), ...VPS_ALIASES];
  if (b && u.hostname === b.hostname) {
    const prefix = b.pathname.replace(/\/+$/, "");
    if (u.protocol === b.protocol && all.some((p) => u.pathname === `${prefix}${p}`) && !u.search) return "vps";
    return "vps_other"; // our host: another prefix (staging), http, or a query
  }
  if (/\.cloudfunctions\.net$/i.test(u.hostname) || /\.run\.app$/i.test(u.hostname) || /(^|\.)nirantarcrm\.(web\.app|firebaseapp\.com)$/i.test(u.hostname)) return "firebase";
  return "foreign";
}

const FIELD = { sms: ["SmsUrl", "sms_url", "SmsMethod", "sms_method"], status: ["StatusCallback", "status_callback", "StatusCallbackMethod", "status_callback_method"], voice: ["VoiceUrl", "voice_url", "VoiceMethod", "voice_method"] };
const host = (url) => parse(url)?.host || (url ? String(url).slice(0, 80) : null);

/**
 * number: a Twilio IncomingPhoneNumber (sms_url, status_callback, voice_url, sms_method, voice_method).
 * Which fields to change so it calls the VPS, by mode:
 *   repair   (hourly / page load): only fields that are empty, Twilio's demo or one of our own other addresses.
 *            A Firebase address -> state "firebase" (the cutover's repoint step moves it, never the hourly check);
 *            any other system on the SMS URL -> "elsewhere" and nothing is touched (as numberRepair() in Firebase).
 *   assign   (a number assigned / bought on a VPS sub-account): every field, unless another system has the SMS URL
 *            and `force` is not set (then state "elsewhere").
 *   repoint  (cutover): like repair, plus Firebase addresses.
 *   rollback (cutover): back to the Firebase addresses, only fields that are ours (vps / vps_other / empty / demo).
 * -> { state: ok | repaired-needed ("needs_repair") | firebase | elsewhere, patch: {} | null, detail }
 */
export function numberPlan(number, base, mode = "repair", { force = false, firebase = {} } = {}) {
  const want = mode === "rollback" ? firebaseNumberWebhooks(firebase) : vpsNumberWebhooks(base);
  const kinds = Object.fromEntries(Object.entries(FIELD).map(([k, [, col]]) => [k, classifyUrl(number?.[col], base)]));
  const detail = { sms_host: host(number?.sms_url), voice_host: host(number?.voice_url), status_host: host(number?.status_callback), kinds };
  const replaceable = {
    repair: ["empty", "demo", "vps_other"],
    repoint: ["empty", "demo", "vps_other", "firebase"],
    assign: force ? ["empty", "demo", "vps_other", "firebase", "foreign", "vps"] : ["empty", "demo", "vps_other", "firebase", "vps"],
    rollback: ["empty", "demo", "vps_other", "vps"],
  }[mode];
  if (!replaceable) throw new Error(`unknown mode ${mode}`);
  if (kinds.sms === "foreign" && !(mode === "assign" && force)) return { state: "elsewhere", patch: null, detail };
  const patch = {};
  for (const [k, [param, col, method, methodCol]] of Object.entries(FIELD)) {
    const cur = String(number?.[col] || "").trim();
    const curMethod = String(number?.[methodCol] || "").toUpperCase();
    const target = want[param];
    if (cur === target && (k === "status" ? true : curMethod === "" || curMethod === "POST")) continue;
    if (!replaceable.includes(kinds[k])) continue;
    patch[param] = target;
    patch[method] = "POST";
  }
  const done = Object.keys(patch).length === 0;
  if (mode === "rollback") return { state: done ? "ok" : "needs_repair", patch: done ? null : patch, detail };
  if (done) {
    if (kinds.sms === "firebase" || kinds.voice === "firebase") return { state: "firebase", patch: null, detail };
    return { state: "ok", patch: null, detail };
  }
  // repair mode left a Firebase address in place: report it as such, after fixing what it may fix
  const leftFirebase = mode === "repair" && (kinds.sms === "firebase" || kinds.voice === "firebase");
  return { state: leftFirebase ? "firebase" : "needs_repair", patch, detail };
}

/**
 * A Messaging Service decides where a member number's incoming texts go: with "Defer to sender's webhook"
 * (use_inbound_webhook_on_number) the number's SmsUrl is used; otherwise the service's own inbound URL (or nothing).
 * -> null when the number's SmsUrl is honoured, else what to tell the admin. The service is NEVER changed by the CRM:
 * other numbers (and other systems) may depend on it.
 */
export function messagingServiceIssue(service, base) {
  if (!service) return null;
  if (service.use_inbound_webhook_on_number === true) return null;
  const url = service.inbound_request_url || null;
  if (url && classifyUrl(url, base) === "vps") return null;
  const name = service.friendly_name || service.sid;
  return {
    sid: service.sid, name, inbound_url: url,
    message: `This number is in the Twilio Messaging Service "${name}", which ${url ? `sends incoming texts to ${host(url)}` : "drops incoming texts (no inbound URL)"} instead of the number's own address. `
      + `In the Twilio console open Messaging > Services > ${name} > Integration and choose "Defer to sender's webhook" (other numbers in that service keep working), `
      + `or remove the number from the service. The CRM does not change shared Messaging Services.`,
  };
}
