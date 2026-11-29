/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/http.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * The one place the Social Planner talks HTTP (every network adapter, OAuth token exchanges, media downloads, RSS).
 * Tests replace the transport with `setTransport(fn)`; nothing else in functions/src/social calls fetch.
 *
 *   request({ method, url, headers, json, form, body, timeoutMs }) -> { status, ok, headers, text, json }
 *     never throws for an HTTP error status (callers map them); throws HttpError { network | timeout } when the
 *     server can't be reached.
 *   fetchBytes(url, { maxBytes }) -> { buffer, contentType, size }   media for networks that need the file itself
 *
 * Tokens go in headers only, never in a logged URL. Nothing here logs.
 */
const DEFAULT_TIMEOUT_MS = 30000;

class HttpError extends Error {
  constructor(message, info = {}) {
    super(message);
    this.name = "HttpError";
    this.status = info.status || 0;
    this.timeout = Boolean(info.timeout);
    this.network = Boolean(info.network);
    this.body = info.body ?? null;
  }
}

let transport = (...args) => fetch(...args);
/** Tests: `fn(url, init)` returns a fetch-like Response ({ status, ok, headers, text(), arrayBuffer() }). null resets. */
function setTransport(fn) {
  transport = fn || ((...args) => fetch(...args));
}

function headerGetter(h) {
  if (!h) return () => null;
  if (typeof h.get === "function") return (k) => h.get(k);
  const lower = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
  return (k) => lower[String(k).toLowerCase()] ?? null;
}

async function send(url, init, timeoutMs, host) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await transport(url, { ...init, signal: controller.signal });
  } catch (err) {
    const timedOut = err?.name === "AbortError" || controller.signal.aborted;
    throw new HttpError(timedOut ? `${host} took too long to respond.` : `Could not reach ${host}.`, { timeout: timedOut, network: !timedOut });
  } finally {
    clearTimeout(timer);
  }
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "the server";
  }
};

async function request({ method = "GET", url, headers = {}, json, form, body, timeoutMs = DEFAULT_TIMEOUT_MS, duplex } = {}) {
  const h = { Accept: "application/json", ...headers };
  let payload = body;
  if (json !== undefined) {
    h["Content-Type"] = "application/json";
    payload = JSON.stringify(json);
  } else if (form !== undefined) {
    h["Content-Type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(Object.entries(form).filter(([, v]) => v !== undefined && v !== null)).toString();
  }
  const init = { method, headers: h, body: payload };
  if (duplex) init.duplex = duplex;
  const res = await send(url, init, timeoutMs, hostOf(url));
  let text = "";
  try {
    text = await res.text();
  } catch {
    text = "";
  }
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  const status = Number(res.status) || 0;
  return { status, ok: status >= 200 && status < 300, headers: headerGetter(res.headers), text, json: parsed };
}

/** Downloads a file (media from Media Storage) into memory, refusing anything over maxBytes. */
async function fetchBytes(url, { maxBytes = 200000000, timeoutMs = 120000 } = {}) {
  const res = await send(url, { method: "GET", headers: {} }, timeoutMs, hostOf(url));
  const status = Number(res.status) || 0;
  if (status < 200 || status >= 300) throw new HttpError(`The media file couldn't be downloaded (HTTP ${status}).`, { status });
  const get = headerGetter(res.headers);
  const declared = Number(get("content-length")) || 0;
  if (declared && declared > maxBytes) throw new HttpError(`The media file is too large (${Math.round(declared / 1e6)} MB).`, { status: 413 });
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new HttpError(`The media file is too large (${Math.round(buf.length / 1e6)} MB).`, { status: 413 });
  return { buffer: buf, contentType: String(get("content-type") || "").split(";")[0].trim().toLowerCase(), size: buf.length };
}

/**
 * Opens a media file for streaming to a network (YouTube uploads up to 2 GB without holding them in memory).
 * { body, contentType, size } - size from Content-Length (0 when the server doesn't say).
 */
async function openStream(url, { timeoutMs = 120000 } = {}) {
  const res = await send(url, { method: "GET", headers: {} }, timeoutMs, hostOf(url));
  const status = Number(res.status) || 0;
  if (status < 200 || status >= 300) throw new HttpError(`The media file couldn't be downloaded (HTTP ${status}).`, { status });
  const get = headerGetter(res.headers);
  return { body: res.body, contentType: String(get("content-type") || "").split(";")[0].trim().toLowerCase(), size: Number(get("content-length")) || 0 };
}

module.exports = { request, fetchBytes, openStream, setTransport, HttpError, DEFAULT_TIMEOUT_MS };
