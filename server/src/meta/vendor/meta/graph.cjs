/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/meta/graph.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * The one place that talks to Meta's Graph API (Facebook Messenger + Instagram messaging). Every call goes through
 * `graphRequest`, so tests stub the transport with `setTransport(fn)` and nothing else in the Meta modules uses fetch.
 *
 * - Global fetch + AbortController timeout (10 s by default).
 * - Access tokens go in the Authorization header (never in a URL we might log), plus `appsecret_proof` when the app
 *   secret is known (required when "Require App Secret" is on in the Meta app, harmless otherwise).
 * - Failures throw GraphError { status, code, subcode, type, fbtraceId, timeout, network } with Meta's message.
 *   Nothing here logs; callers must never log tokens either.
 */
const crypto = require("node:crypto");

const GRAPH_HOST = "https://graph.facebook.com";
const DEFAULT_TIMEOUT_MS = 10000;

class GraphError extends Error {
  constructor(message, info = {}) {
    super(message || "Meta request failed.");
    this.name = "GraphError";
    this.status = info.status || 0;
    this.code = info.code ?? null; // Meta error code (190, 10, 200, 551, ...) - NOT an HttpsError code
    this.subcode = info.subcode ?? null;
    this.type = info.type || null;
    this.fbtraceId = info.fbtraceId || null;
    this.timeout = Boolean(info.timeout);
    this.network = Boolean(info.network);
  }
}

let transport = (...args) => fetch(...args);
/** Tests: replace fetch for every Graph call. `fn(url, init)` must return a fetch-like Response. Pass null to reset. */
function setTransport(fn) {
  transport = fn || ((...args) => fetch(...args));
}

function appSecretProof(token, appSecret) {
  return crypto.createHmac("sha256", String(appSecret)).update(String(token)).digest("hex");
}

function buildUrl(version, path, query) {
  const clean = String(path || "").replace(/^\/+/, "");
  const url = new URL(`${GRAPH_HOST}/${version}/${clean}`);
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  return url;
}

/**
 * One Graph API call. Returns the parsed JSON body.
 *   graphRequest({ method: "POST", version: "v21.0", path: "me/messages", token, appSecret, body: {...} })
 * `query` values go in the URL (never put tokens or secrets there except the documented oauth/access_token exchange).
 */
async function graphRequest({ method = "GET", version = "v21.0", path, token = null, appSecret = null, query = {}, body = null, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const url = buildUrl(version, path, { ...query, ...(token && appSecret ? { appsecret_proof: appSecretProof(token, appSecret) } : {}) });
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== null && body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await transport(url.toString(), { method, headers, body: payload, signal: controller.signal });
  } catch (err) {
    const timedOut = err?.name === "AbortError" || controller.signal.aborted;
    throw new GraphError(timedOut ? "Meta took too long to respond." : "Could not reach Meta.", { timeout: timedOut, network: !timedOut });
  } finally {
    clearTimeout(timer);
  }

  let data = {};
  try {
    const text = await res.text();
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }
  if (!res.ok || data?.error) {
    const e = data?.error || {};
    throw new GraphError(typeof e.message === "string" ? e.message : `Meta returned HTTP ${res.status}.`, {
      status: res.status,
      code: e.code ?? null,
      subcode: e.error_subcode ?? null,
      type: e.type || null,
      fbtraceId: e.fbtrace_id || null,
    });
  }
  return data;
}

/** Facebook Login dialog URL (the browser goes here; not a Graph call). */
function loginDialogUrl({ version, appId, redirectUri, state, scopes }) {
  const url = new URL(`https://www.facebook.com/${version}/dialog/oauth`);
  url.searchParams.set("client_id", appId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", scopes.join(","));
  // Ask again for permissions the person declined last time (Reconnect).
  url.searchParams.set("auth_type", "rerequest");
  return url.toString();
}

module.exports = { GraphError, graphRequest, setTransport, appSecretProof, loginDialogUrl, GRAPH_HOST, DEFAULT_TIMEOUT_MS };
