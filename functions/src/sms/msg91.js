/**
 * MSG91 SMS API (v5) client and delivery-report parsing. No Firestore here: sms/routing.js, sms/api.js and
 * sms/webhook.js decide what to send and where the results go.
 *
 * Sending uses the Flow / "Send SMS" API (docs.msg91.com/sms/send-sms):
 *   POST https://control.msg91.com/api/v5/flow
 *   headers: authkey: <auth key>, content-type: application/json
 *   body:    { template_id: <MSG91 template ID>, short_url: "0", recipients: [{ mobiles: "919XXXXXXXXX", VAR1: "..." }] }
 *   reply:   { type: "success", message: "<request id>" }   or   { type: "error", message: "<why>" }
 * The MSG91 template carries the DLT template ID, the sender header and the approved text; MSG91 sends that text with
 * our variable values filled in, under the account's DLT entity (PE) ID set in the MSG91 panel.
 *
 * "Test connection" lists the account's templates (GET /api/v5/flows): nothing is sent, and a wrong key answers 401.
 *
 * Delivery reports (MSG91 → our webhook) come in two shapes, both handled by parseDeliveryReports:
 *   - "Webhook (New)", JSON built from a payload template you paste into MSG91 (ours: see WEBHOOK_PAYLOAD_TEMPLATE)
 *   - the older push URL: a `data` field holding a JSON array of { requestId, report: [{ number, status, desc, date }] }
 */

const API_BASE = "https://control.msg91.com/api/v5";
const TIMEOUT_MS = 15000;

class Msg91Error extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.name = "Msg91Error";
    this.status = status;
    this.code = code;
  }
}

/** "+91 98765 43210" -> "919876543210" (country code + number, no plus), as MSG91 expects. */
const msg91Mobile = (e164) => String(e164 || "").replace(/\D/g, "");

async function request(path, { authKey, method = "GET", body, fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS } = {}) {
  if (!authKey) throw new Msg91Error("MSG91 auth key is missing.", { code: "no_key" });
  if (typeof fetchImpl !== "function") throw new Msg91Error("This server cannot make web requests.", { code: "no_fetch" });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(`${API_BASE}${path}`, {
      method,
      headers: { authkey: authKey, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: ctrl.signal,
    });
  } catch (err) {
    const timedOut = err?.name === "AbortError";
    throw new Msg91Error(timedOut ? "MSG91 did not answer in time. Try again in a moment." : "Could not reach MSG91. Try again in a moment.", { status: 503, code: timedOut ? "timeout" : "network" });
  } finally {
    clearTimeout(timer);
  }
  let json = null;
  const text = await res.text().catch(() => "");
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, ok: res.ok, json, text };
}

/** MSG91's own words from an error reply, or "". */
function providerMessage(json, text) {
  if (json && typeof json === "object") {
    const m = json.message ?? json.msg ?? json.errors ?? json.error;
    if (Array.isArray(m)) return m.filter(Boolean).join(" ");
    if (m && typeof m === "string") return m;
  }
  return String(text || "").slice(0, 200);
}

function authFailure(status, json) {
  if (status === 401 || status === 403) return true;
  const said = providerMessage(json, "");
  return /auth/i.test(said) && /(invalid|fail|wrong|unauthori)/i.test(said);
}

/**
 * Sends one SMS through an MSG91 template. `vars` = { VAR1: "...", ... } (the MSG91 template's variable names).
 * Returns { requestId }. Throws Msg91Error { status, code } (status 429 / 5xx are worth retrying).
 */
async function sendFlow({ authKey, templateId, mobile, vars = {}, fetchImpl, timeoutMs } = {}) {
  if (!templateId) throw new Msg91Error("No MSG91 template ID.", { code: "no_template" });
  const to = msg91Mobile(mobile);
  if (to.length < 8) throw new Msg91Error(`"${mobile}" is not a valid mobile number.`, { code: "bad_number" });
  const res = await request("/flow", {
    authKey, method: "POST", fetchImpl, timeoutMs,
    body: { template_id: String(templateId), short_url: "0", recipients: [{ mobiles: to, ...vars }] },
  });
  const type = String(res.json?.type || "").toLowerCase();
  if (res.ok && type === "success" && res.json?.message) return { requestId: String(res.json.message) };
  const said = providerMessage(res.json, res.text);
  if (authFailure(res.status, res.json)) {
    throw new Msg91Error("MSG91 rejected the auth key. Check it in Settings → SMS Provider.", { status: res.status || 401, code: "auth" });
  }
  const status = res.ok ? 400 : res.status; // a 200 with type "error" is a refusal, not an outage
  throw new Msg91Error(`MSG91 did not send the message${said ? `: ${said}` : "."}`, { status, code: "refused" });
}

/** The account's MSG91 templates [{ id, name }] - proves the key works without sending anything. */
async function listTemplates({ authKey, fetchImpl, timeoutMs } = {}) {
  const res = await request("/flows", { authKey, fetchImpl, timeoutMs });
  if (authFailure(res.status, res.json)) throw new Msg91Error("MSG91 rejected this auth key.", { status: res.status || 401, code: "auth" });
  if (!res.ok) throw new Msg91Error(`MSG91 answered with an error (${res.status})${providerMessage(res.json, res.text) ? `: ${providerMessage(res.json, res.text)}` : "."}`, { status: res.status, code: "error" });
  const data = Array.isArray(res.json?.data) ? res.json.data : Array.isArray(res.json) ? res.json : [];
  return data
    .map((f) => ({ id: String(f.flow_id ?? f.template_id ?? f.id ?? ""), name: String(f.flow_name ?? f.template_name ?? f.name ?? "") }))
    .filter((f) => f.id);
}

// ---- delivery reports ----------------------------------------------------------------------------------------------

/**
 * Our message statuses (the same words Twilio uses, so the inbox, bulk stats and refunds treat both alike):
 *   sent | delivered | failed | undelivered. null = not a status we act on.
 * MSG91 numeric codes: 0 sent, 1 delivered, 2 failed, 9 NDNC (number on the Do-Not-Disturb registry, promotional only),
 * 16 / 25 rejected, 17 blocked number, 20 country blocked.
 */
const CODE_STATUS = Object.freeze({
  0: { status: "sent", label: "Sent to the carrier" },
  1: { status: "delivered", label: "Delivered" },
  2: { status: "failed", label: "Failed" },
  9: { status: "undelivered", label: "The number is on the national Do-Not-Disturb registry (NDNC)" },
  16: { status: "failed", label: "Rejected" },
  25: { status: "failed", label: "Rejected" },
  17: { status: "undelivered", label: "The number is blocked" },
  20: { status: "failed", label: "Sending to this country is blocked" },
});
const EVENT_STATUS = Object.freeze({
  sent: "sent", submitted: "sent", delivered: "delivered", failed: "failed", rejected: "failed", undelivered: "undelivered",
  ndnc: "undelivered", blocked: "undelivered", expired: "undelivered",
});
/** Higher wins; a later report never moves a message back (e.g. "sent" arriving after "delivered"). */
const STATUS_RANK = Object.freeze({ queued: 0, sending: 0, accepted: 0, scheduled: 0, sent: 1, delivered: 2, undelivered: 2, failed: 2 });
const isTerminal = (s) => (STATUS_RANK[s] || 0) >= 2;

/** One report's status -> { status, code, label } or null. Prefers the numeric code, then the event name / description. */
function mapDeliveryStatus({ status, eventName, desc } = {}) {
  const raw = status === undefined || status === null ? "" : String(status).trim();
  if (/^\d+$/.test(raw) && CODE_STATUS[Number(raw)]) return { ...CODE_STATUS[Number(raw)], code: Number(raw) };
  for (const word of [eventName, raw, desc]) {
    const k = String(word || "").trim().toLowerCase();
    if (EVENT_STATUS[k]) return { status: EVENT_STATUS[k], code: /^\d+$/.test(raw) ? Number(raw) : null, label: String(word).trim() };
  }
  return null;
}

/** The payload to paste into MSG91 → SMS → Webhook (New) → "On Report Received". */
const WEBHOOK_PAYLOAD_TEMPLATE = JSON.stringify({
  requestId: "{{requestId}}", telNum: "{{telNum}}", status: "{{status}}", eventName: "{{eventName}}",
  failureReason: "{{failureReason}}", senderId: "{{senderId}}", DLT_TE_ID: "{{DLT_TE_ID}}", deliveryTime: "{{deliveryTime}}",
}, null, 2);

function parseMaybeJson(v) {
  if (typeof v !== "string") return v;
  const s = v.trim();
  if (!s || !/^[[{]/.test(s)) return v;
  try { return JSON.parse(s); } catch { return v; }
}

/**
 * Every delivery report in a webhook body (object, array, or { data: "<json>" } form post), normalized to
 *   [{ requestId, number, status, code, label, failureReason, at }]
 * Reports without a request ID or with a status we do not act on are left out. At most `max` entries.
 */
function parseDeliveryReports(body, { max = 500 } = {}) {
  let root = parseMaybeJson(Buffer.isBuffer(body) ? body.toString("utf8") : body);
  if (root && typeof root === "object" && !Array.isArray(root) && root.data !== undefined) root = parseMaybeJson(root.data);
  const items = Array.isArray(root) ? root : root && typeof root === "object" ? [root] : [];
  const out = [];
  const push = (requestId, number, statusInfo, extra = {}) => {
    if (!requestId || !statusInfo || out.length >= max) return;
    out.push({
      requestId: String(requestId).trim(),
      number: number ? String(number).replace(/\D/g, "") : null,
      status: statusInfo.status,
      code: statusInfo.code ?? null,
      label: statusInfo.label || null,
      failureReason: extra.failureReason ? String(extra.failureReason).slice(0, 300) : null,
      at: extra.at ? String(extra.at).slice(0, 40) : null,
    });
  };
  for (const raw of items) {
    const it = parseMaybeJson(raw);
    if (!it || typeof it !== "object") continue;
    const requestId = it.requestId ?? it.request_id ?? it.reqid ?? it.requestID;
    if (Array.isArray(it.report)) {
      // legacy push URL: one request, a report per number
      for (const r of it.report) push(requestId, r?.number ?? r?.mobile, mapDeliveryStatus({ status: r?.status, desc: r?.desc }), { at: r?.date, failureReason: r?.status === "1" ? null : r?.desc });
      continue;
    }
    if (it.numbers && typeof it.numbers === "object") {
      // upgraded push URL: { requestId, numbers: { "91...": { status, desc, date } } }
      for (const [num, r] of Object.entries(it.numbers)) push(requestId, num, mapDeliveryStatus({ status: r?.status, desc: r?.desc }), { at: r?.date, failureReason: r?.desc });
      continue;
    }
    // Webhook (New): one object per number
    const info = mapDeliveryStatus({ status: it.status ?? it.statusCode, eventName: it.eventName ?? it.event ?? it.upperCaseEventName, desc: it.description ?? it.desc });
    push(requestId, it.telNum ?? it.mobile ?? it.number ?? it.mobiles, info, { failureReason: it.failureReason || (info && info.status !== "delivered" && info.status !== "sent" ? it.description ?? it.desc : null), at: it.deliveryTime ?? it.date });
  }
  return out;
}

module.exports = {
  API_BASE, Msg91Error, msg91Mobile, sendFlow, listTemplates, mapDeliveryStatus, parseDeliveryReports,
  STATUS_RANK, isTerminal, WEBHOOK_PAYLOAD_TEMPLATE, CODE_STATUS,
};
