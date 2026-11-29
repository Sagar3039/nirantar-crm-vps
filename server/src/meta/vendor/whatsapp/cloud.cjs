/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/whatsapp/cloud.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * WhatsApp Cloud API calls. JSON calls go through meta/graph.js (the one Graph client, stubbed in tests with
 * graph.setTransport); media files are fetched with `downloadMedia` (its own transport, setMediaTransport, because
 * they are binary). Nothing here logs tokens.
 *
 *   exchangeCode      Embedded Signup code -> the customer's business token (business integration system user)
 *   debugToken        which app a token belongs to, its permissions and the WhatsApp Business accounts it can use
 *   phoneNumbers      the numbers of a WhatsApp Business account (id, display number, verified name, quality)
 *   subscribeApp      POST /{waba}/subscribed_apps (webhooks for that account reach the token's app)
 *   registerNumber    POST /{phone-number-id}/register with the two-step verification PIN
 *   sendMessage       POST /{phone-number-id}/messages -> wamid
 *   listTemplates / createTemplate / deleteTemplate   /{waba}/message_templates
 *   mediaInfo + downloadMedia   inbound media (image, document, audio, video, sticker)
 */
const graph = require("../meta/graph.cjs") /* VPS: was ../meta/graph */;

const MEDIA_TIMEOUT_MS = 8000;
const MAX_MEDIA_BYTES = 16 * 1024 * 1024;

/** Graph call with the connection's token (appsecret_proof when we know the token's app secret). */
function call(cfg, { method = "GET", path, token, appSecret = null, query = {}, body = null, timeoutMs } = {}) {
  return graph.graphRequest({ method, version: cfg.graph_version, path, token, appSecret, query, body, ...(timeoutMs ? { timeoutMs } : {}) });
}

async function exchangeCode(cfg, code) {
  const res = await graph.graphRequest({
    version: cfg.graph_version,
    path: "oauth/access_token",
    query: { client_id: cfg.app_id, client_secret: cfg.app_secret, code },
  });
  if (!res?.access_token) throw new graph.GraphError("Meta didn't return an access token.");
  return String(res.access_token);
}

/**
 * { appId, valid, expiresAt, scopes: Set, wabaIds: [] } for a token, asked with the token itself (works for tokens of
 * any app, so a token from the customer's own Meta app can be checked too).
 */
async function debugToken(cfg, token) {
  const res = await graph.graphRequest({ version: cfg.graph_version, path: "debug_token", token, query: { input_token: token } });
  const d = res?.data || {};
  const granular = Array.isArray(d.granular_scopes) ? d.granular_scopes : [];
  const wabaIds = new Set();
  for (const g of granular) {
    if (g?.scope === "whatsapp_business_management" || g?.scope === "whatsapp_business_messaging") {
      for (const id of Array.isArray(g.target_ids) ? g.target_ids : []) wabaIds.add(String(id));
    }
  }
  return {
    appId: d.app_id ? String(d.app_id) : null,
    valid: d.is_valid !== false,
    expiresAt: Number(d.expires_at) || 0,
    scopes: new Set(Array.isArray(d.scopes) ? d.scopes.map(String) : []),
    wabaIds: [...wabaIds],
  };
}

/** Is this App ID / App Secret pair real? (client_credentials grant) */
async function checkAppSecret(cfg, appId, appSecret) {
  await graph.graphRequest({ version: cfg.graph_version, path: "oauth/access_token", query: { client_id: appId, client_secret: appSecret, grant_type: "client_credentials" } });
  return true;
}

async function phoneNumbers(cfg, { wabaId, token, appSecret }) {
  const res = await call(cfg, {
    path: `${wabaId}/phone_numbers`,
    token,
    appSecret,
    query: { fields: "id,display_phone_number,verified_name,quality_rating,code_verification_status,platform_type,status", limit: 100 },
  });
  return (Array.isArray(res?.data) ? res.data : []).map((p) => ({
    id: String(p.id || ""),
    display_phone_number: String(p.display_phone_number || ""),
    verified_name: String(p.verified_name || ""),
    quality_rating: p.quality_rating ? String(p.quality_rating) : null,
    platform_type: p.platform_type ? String(p.platform_type) : null,
    status: p.status ? String(p.status) : null,
  })).filter((p) => p.id);
}

const subscribeApp = (cfg, { wabaId, token, appSecret }) => call(cfg, { method: "POST", path: `${wabaId}/subscribed_apps`, token, appSecret });
const unsubscribeApp = (cfg, { wabaId, token, appSecret }) => call(cfg, { method: "DELETE", path: `${wabaId}/subscribed_apps`, token, appSecret });

const registerNumber = (cfg, { phoneNumberId, pin, token, appSecret }) =>
  call(cfg, { method: "POST", path: `${phoneNumberId}/register`, token, appSecret, body: { messaging_product: "whatsapp", pin: String(pin) } });

/** Sends one message. Returns { wamid, waId }. */
async function sendMessage(cfg, { phoneNumberId, token, appSecret, to, message }) {
  const res = await call(cfg, {
    method: "POST",
    path: `${phoneNumberId}/messages`,
    token,
    appSecret,
    body: { messaging_product: "whatsapp", recipient_type: "individual", to: String(to), ...message },
    timeoutMs: 15000,
  });
  const wamid = res?.messages?.[0]?.id;
  if (!wamid) throw new graph.GraphError("Meta didn't return a message id.", { status: 502 });
  return { wamid: String(wamid), waId: res?.contacts?.[0]?.wa_id ? String(res.contacts[0].wa_id) : null };
}

async function listTemplates(cfg, { wabaId, token, appSecret }) {
  const out = [];
  let after = null;
  for (let page = 0; page < 20; page++) {
    const res = await call(cfg, {
      path: `${wabaId}/message_templates`,
      token,
      appSecret,
      query: { fields: "id,name,language,status,category,components,rejected_reason,quality_score,parameter_format", limit: 100, after },
    });
    for (const t of Array.isArray(res?.data) ? res.data : []) out.push(t);
    after = res?.paging?.next ? res?.paging?.cursors?.after : null;
    if (!after) break;
  }
  return out;
}

const createTemplate = (cfg, { wabaId, token, appSecret, payload }) =>
  call(cfg, { method: "POST", path: `${wabaId}/message_templates`, token, appSecret, body: payload, timeoutMs: 20000 });

const deleteTemplate = (cfg, { wabaId, token, appSecret, name, templateId }) =>
  call(cfg, { method: "DELETE", path: `${wabaId}/message_templates`, token, appSecret, query: { name, hsm_id: templateId } });

const mediaInfo = (cfg, { mediaId, token, appSecret, phoneNumberId }) =>
  call(cfg, { path: String(mediaId), token, appSecret, query: phoneNumberId ? { phone_number_id: phoneNumberId } : {}, timeoutMs: MEDIA_TIMEOUT_MS });

let mediaTransport = (...args) => fetch(...args);
/** Tests: replace fetch for media downloads. `fn(url, init)` returns a fetch-like Response with arrayBuffer(). */
function setMediaTransport(fn) {
  mediaTransport = fn || ((...args) => fetch(...args));
}

/** Meta media lives on its own CDN hosts; never fetch anything else with a WhatsApp token. */
function isMetaMediaUrl(u) {
  try {
    const x = new URL(String(u));
    return x.protocol === "https:" && /(^|\.)(fbsbx\.com|facebook\.com|whatsapp\.net|fbcdn\.net)$/i.test(x.hostname);
  } catch {
    return false;
  }
}

/** Downloads a media URL from mediaInfo. Returns a Buffer; throws Error when too big, slow or not a Meta host. */
async function downloadMedia(url, token, { maxBytes = MAX_MEDIA_BYTES, timeoutMs = MEDIA_TIMEOUT_MS } = {}) {
  if (!isMetaMediaUrl(url)) throw new Error("Unexpected media host.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await mediaTransport(String(url), { method: "GET", headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, redirect: "follow" });
    if (!res.ok) throw new Error(`Media download failed (HTTP ${res.status}).`);
    const len = Number(res.headers?.get?.("content-length")) || 0;
    if (len > maxBytes) throw new Error("Media file is too large.");
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error("Media file is too large.");
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  call, exchangeCode, debugToken, checkAppSecret, phoneNumbers, subscribeApp, unsubscribeApp, registerNumber, sendMessage,
  listTemplates, createTemplate, deleteTemplate, mediaInfo, downloadMedia, setMediaTransport, isMetaMediaUrl,
  MAX_MEDIA_BYTES,
};
