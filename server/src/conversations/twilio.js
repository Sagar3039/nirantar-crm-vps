/**
 * Twilio without the `twilio` npm package (no new dependency in the API image): REST calls with fetch, webhook
 * signatures, Voice access tokens and TwiML. Everything here is pure or takes `fetchImpl`, so tests never call Twilio.
 *
 *   twilioSignature(authToken, url, params)          X-Twilio-Signature value (HMAC-SHA1, base64)
 *   validTwilioSignature(authToken, sig, url, params)
 *   createTwilioClient({ accountSid, authToken | apiKeySid + apiSecret, fetchImpl, timeoutMs })
 *     .sendMessage({ to, from, body, mediaUrl[], statusCallback })   -> { sid, status, ... }
 *     .updateCall(callSid, { status | twiml })  .fetchCall(callSid)  .listCalls({ parentCallSid, status })
 *     .listCallRecordings(callSid)  .createCallRecording(callSid, params)  .updateCallRecording(callSid, sid, status)
 *     .fetchRecordingMedia(recordingSid)           -> fetch Response (mp3)
 *   voiceAccessToken({ accountSid, apiKeySid, apiSecret, identity, outgoingApplicationSid, ttl, now })  -> JWT
 *   twiml: tiny XML builder (Response / Say / Dial / Number / Client / Parameter / Record / Redirect / Hangup / Message)
 */
import { createHmac, timingSafeEqual } from "node:crypto";

const API = "https://api.twilio.com/2010-04-01";
const CONVERSATIONS_API = "https://conversations.twilio.com/v1";
const MEDIA_API = "https://mcs.us1.twilio.com/v1";

/* ---- webhook signatures ---------------------------------------------------------------------------------------- */

/**
 * https://www.twilio.com/docs/usage/security#validating-requests: the full URL Twilio called, then every POST
 * parameter sorted by name with its value appended (no separators), HMAC-SHA1 with the auth token, base64.
 */
export function twilioSignature(authToken, url, params = {}) {
  let data = String(url);
  for (const key of Object.keys(params || {}).sort()) {
    const v = params[key];
    if (Array.isArray(v)) for (const x of [...v].sort()) data += key + x;
    else data += key + (v ?? "");
  }
  return createHmac("sha1", String(authToken)).update(Buffer.from(data, "utf8")).digest("base64");
}

export function validTwilioSignature(authToken, signature, url, params = {}) {
  if (!authToken || !signature) return false;
  const want = Buffer.from(twilioSignature(String(authToken).trim(), url, params));
  const got = Buffer.from(String(signature));
  return want.length === got.length && timingSafeEqual(want, got);
}

/* ---- REST ------------------------------------------------------------------------------------------------------ */

export class TwilioError extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function form(params) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) v.forEach((x) => body.append(k, String(x)));
    else body.append(k, String(v));
  }
  return body;
}

export function createTwilioClient({ accountSid, authToken = null, apiKeySid = null, apiSecret = null, fetchImpl = fetch, timeoutMs = 15000 }) {
  if (!accountSid) throw new TwilioError("Twilio is not configured (no Account SID).");
  const user = apiKeySid && apiSecret ? apiKeySid : accountSid;
  const pass = apiKeySid && apiSecret ? apiSecret : authToken;
  if (!pass) throw new TwilioError("Twilio is not configured (no Auth Token or API Key).");
  const authHeader = `Basic ${Buffer.from(`${String(user).trim()}:${String(pass).trim()}`).toString("base64")}`;
  const base = `${API}/Accounts/${encodeURIComponent(String(accountSid).trim())}`;

  const call = (method, path, params) => request(method, `${base}${path}`, params);
  async function request(method, url, params, headers = {}) {
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: { ...headers, authorization: authHeader, ...(params ? { "content-type": "application/x-www-form-urlencoded" } : {}), accept: "application/json" },
        body: params ? form(params).toString() : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new TwilioError(err?.name === "TimeoutError" || err?.name === "AbortError" ? "Twilio request timed out." : `Twilio could not be reached: ${err?.message}`, { code: "ETIMEDOUT" });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new TwilioError(data?.message || `Twilio answered ${res.status}.`, { status: res.status, code: data?.code ?? null });
    return data;
  }

  const conv = (sid, rest = "") => `${CONVERSATIONS_API}/Conversations/${encodeURIComponent(sid)}${rest}`;

  return {
    accountSid,
    /* Conversations API: group texts (groupSms.js) */
    createConversation: ({ friendlyName }) => request("POST", `${CONVERSATIONS_API}/Conversations`, { FriendlyName: friendlyName }),
    addConversationWebhook: (sid, { url, events }) =>
      request("POST", conv(sid, "/Webhooks"), { Target: "webhook", "Configuration.Url": url, "Configuration.Method": "POST", "Configuration.Filters": events }),
    /** A person (`address`, their phone number), or our own side (`identity` + `projectedAddress`, our number). */
    addConversationParticipant: (sid, { address, identity, projectedAddress }) =>
      request("POST", conv(sid, "/Participants"), { Identity: identity, "MessagingBinding.Address": address, "MessagingBinding.ProjectedAddress": projectedAddress }),
    removeConversationParticipant: (sid, participantSid) => request("DELETE", conv(sid, `/Participants/${encodeURIComponent(participantSid)}`)),
    // Webhook-Enabled: without it Twilio sends no webhooks for what the API does
    sendConversationMessage: (sid, { author, body }) => request("POST", conv(sid, "/Messages"), { Author: author, Body: body }, { "x-twilio-webhook-enabled": "true" }),
    closeConversation: (sid) => request("POST", conv(sid), { State: "closed" }),
    deleteConversation: (sid) => request("DELETE", conv(sid)),
    /** A short-lived download link of a file in a conversation. */
    conversationMediaUrl: async (serviceSid, mediaSid) =>
      (await request("GET", `${MEDIA_API}/Services/${encodeURIComponent(serviceSid)}/Media/${encodeURIComponent(mediaSid)}`)).links?.content_direct_temporary || "",
    sendMessage: ({ to, from, body, mediaUrl = [], statusCallback }) =>
      call("POST", "/Messages.json", { To: to, From: from, Body: body, MediaUrl: mediaUrl, StatusCallback: statusCallback }),
    updateCall: (callSid, { status, twiml }) => call("POST", `/Calls/${encodeURIComponent(callSid)}.json`, { Status: status, Twiml: twiml }),
    fetchCall: (callSid) => call("GET", `/Calls/${encodeURIComponent(callSid)}.json`),
    listCalls: async ({ parentCallSid, status, limit = 5 }) => {
      const q = new URLSearchParams({ PageSize: String(limit) });
      if (parentCallSid) q.set("ParentCallSid", parentCallSid);
      if (status) q.set("Status", status);
      return (await call("GET", `/Calls.json?${q}`)).calls || [];
    },
    listCallRecordings: async (callSid) => (await call("GET", `/Calls/${encodeURIComponent(callSid)}/Recordings.json?PageSize=20`)).recordings || [],
    createCallRecording: (callSid, params) => call("POST", `/Calls/${encodeURIComponent(callSid)}/Recordings.json`, params),
    updateCallRecording: (callSid, recordingSid, status) =>
      call("POST", `/Calls/${encodeURIComponent(callSid)}/Recordings/${encodeURIComponent(recordingSid)}.json`, { Status: status }),
    /** DELETE /Recordings/{RE}: removes the audio at Twilio (callRecording.removeRecordings). */
    deleteRecording: async (recordingSid) => {
      let res;
      try {
        res = await fetchImpl(`${base}/Recordings/${encodeURIComponent(recordingSid)}.json`, { method: "DELETE", headers: { authorization: authHeader, accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
      } catch (err) {
        throw new TwilioError(`Twilio could not be reached: ${err?.message}`, { code: "ETIMEDOUT" });
      }
      if (res.status === 204 || res.ok) return true;
      const data = await res.json().catch(() => ({}));
      throw new TwilioError(data?.message || `Twilio answered ${res.status}.`, { status: res.status, code: data?.code ?? null });
    },
    fetchRecording: (recordingSid) => call("GET", `/Recordings/${encodeURIComponent(recordingSid)}.json`),
    /** GET /IncomingPhoneNumbers.json (one page of up to 500). */
    listIncomingNumbers: async ({ limit = 500 } = {}) => (await call("GET", `/IncomingPhoneNumbers.json?PageSize=${Math.min(limit, 1000)}`)).incoming_phone_numbers || [],
    /**
     * GET /Messages.json with To / From and DateSent> / DateSent< (inboundHealth.recoverTexts), following next_page_uri
     * up to `limit` messages.
     */
    listMessages: async ({ to = null, from = null, sentAfter = null, sentBefore = null, limit = 500 } = {}) => {
      const q = new URLSearchParams({ PageSize: String(Math.min(limit, 1000)) });
      if (to) q.set("To", to);
      if (from) q.set("From", from);
      if (sentAfter) q.set("DateSent>", new Date(sentAfter).toISOString().slice(0, 10));
      if (sentBefore) q.set("DateSent<", new Date(sentBefore).toISOString().slice(0, 10));
      const out = [];
      let page = await call("GET", `/Messages.json?${q}`);
      for (;;) {
        out.push(...(page.messages || []));
        const next = page.next_page_uri;
        if (!next || out.length >= limit) break;
        const m = /\/Messages\.json\?(.*)$/.exec(next);
        if (!m) break;
        page = await call("GET", `/Messages.json?${m[1]}`);
      }
      return out.slice(0, limit);
    },
    /** GET /Messages/{SM}.json: one message's current status / error_code (statusRecheck.js). */
    fetchMessage: (messageSid) => call("GET", `/Messages/${encodeURIComponent(messageSid)}.json`),
    listMessageMedia: async (messageSid) => (await call("GET", `/Messages/${encodeURIComponent(messageSid)}/Media.json?PageSize=10`)).media_list || [],
    fetchRecordingMedia: (recordingSid) => fetchImpl(`${base}/Recordings/${encodeURIComponent(recordingSid)}.mp3`, {
      method: "GET", headers: { authorization: authHeader }, redirect: "follow", signal: AbortSignal.timeout(60000),
    }),
  };
}

/** The people-facing text for a Twilio send error (twilioMessaging.twilioErrorMessage). */
export function twilioErrorMessage(err, formattedTo) {
  const code = err?.code || err?.status;
  if (code === 50438) return "Twilio already has a group with these phone numbers.";
  if (code === 20003 || err?.status === 401 || /authenticat/i.test(err?.message || "")) {
    return "Twilio authentication failed (Error 20003). Please check your Twilio Account SID and Auth Token in Settings → Phone Integration.";
  }
  if (code === 21608) return `Twilio Trial Account Restriction: cannot send to unverified number (${formattedTo}). Verify it in Twilio Console → Phone Numbers → Verified Caller IDs, or upgrade the account.`;
  if (code === 21606) return "The 'From' phone number is not a valid SMS-capable Twilio phone number for this account. Check your configured sender number in Settings.";
  if (code === 63015 || code === 63016 || code === 63018) {
    return `WhatsApp messaging error for (${formattedTo}). This usually means the recipient hasn't messaged you in the last 24 hours and this isn't an approved template - or they haven't joined your WhatsApp sandbox yet.`;
  }
  if (code === 21211) return `Invalid phone number format for (${formattedTo}). Include the country code, e.g. +1 for the US or +91 for India.`;
  if (code === 21408) return "Twilio Geo-Permissions: sending to this destination country is disabled in Messaging → Settings → Geo-Permissions.";
  if (code === "ETIMEDOUT" || /timed out/i.test(err?.message || "")) return "Twilio request timed out. Check your network connection and Twilio account status.";
  return err?.message || "Failed to send message via Twilio.";
}

/* ---- Voice access token (browser dialer) ----------------------------------------------------------------------- */

const b64u = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

/** Twilio Access Token (JWT, HS256, signed with the API key secret) with a Voice grant, like twilio.jwt.AccessToken. */
export function voiceAccessToken({ accountSid, apiKeySid, apiSecret, identity, outgoingApplicationSid, ttl = 3600, now = Date.now() }) {
  const iat = Math.floor(now / 1000);
  const header = { alg: "HS256", typ: "JWT", cty: "twilio-fpa;v=1" };
  const payload = {
    jti: `${apiKeySid}-${iat}`,
    grants: { identity: String(identity), voice: { incoming: { allow: true }, outgoing: { application_sid: outgoingApplicationSid } } },
    iat,
    exp: iat + ttl,
    iss: apiKeySid,
    sub: accountSid,
  };
  const unsigned = `${b64u(header)}.${b64u(payload)}`;
  return `${unsigned}.${createHmac("sha256", String(apiSecret)).update(unsigned).digest("base64url")}`;
}

/* ---- TwiML ----------------------------------------------------------------------------------------------------- */

export const escapeXml = (s) => String(s ?? "").replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]));

function attrs(a = {}) {
  return Object.entries(a)
    .filter(([, v]) => v !== undefined && v !== null && v !== false)
    .map(([k, v]) => ` ${k}="${escapeXml(v === true ? "true" : v)}"`)
    .join("");
}

/** el("Dial", { callerId }, [el("Number", {}, "+1...")]) -> XML string. Children: strings (escaped) or elements. */
export function el(name, a = {}, children = null) {
  const inner = children === null || children === undefined ? "" : (Array.isArray(children) ? children : [children])
    .map((c) => (c && typeof c === "object" && c.__xml ? c.__xml : escapeXml(c))).join("");
  const xml = inner ? `<${name}${attrs(a)}>${inner}</${name}>` : `<${name}${attrs(a)}/>`;
  return { __xml: xml, toString: () => xml };
}

export function response(children = []) {
  const parts = (Array.isArray(children) ? children : [children]).filter(Boolean).map((c) => c.__xml || String(c)).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${parts}</Response>`;
}

export const twimlMessage = (text) => (text ? response([el("Message", {}, text)]) : response([]));
