/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/media/remote.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Fetching files from the internet for Media Storage.
 *
 *   fetchPublicUrl(url, opts)   "Import from URL": a link a person typed. Only public http(s) hosts (every address the
 *                               name resolves to is checked, and the connection is pinned to the checked address, so a
 *                               DNS answer that changes in between cannot reach an internal service - automation/netGuard.js),
 *                               at most 3 redirects (each one checked again), a size cap read from Content-Length AND
 *                               counted while downloading, a timeout.
 *   fetchTrusted(url, opts)     A file URL a provider API returned (Pexels images, Canva exports, OpenAI images):
 *                               https only and only on that provider's hosts, same size cap and timeout.
 *
 * Both resolve { status, contentType, body: Buffer, finalUrl } or throw MediaError with a message written for people.
 */
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const { assertPublicUrl } = require("../../workflows/vendor/netGuard.cjs") /* VPS: was ../automation/netGuard */;

class MediaError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "MediaError";
    this.code = code;
  }
}

const DEFAULT_TIMEOUT_MS = 45000;
const MAX_REDIRECTS = 3;
const UA = "InasuitcaseMediaImport/1.0 (+https://inasuitcase.com)";

const tooLarge = (maxBytes) => new MediaError("invalid-argument", `The file is larger than ${Math.round(maxBytes / (1024 * 1024))} MB, the most that can be imported from a link. Download it and upload it instead.`);

/** One GET to the pinned address. Resolves { status, headers, body } (body only for 2xx). */
function pinnedGet({ url, address, family, headers = {}, timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === "https:";
    const host = url.hostname.replace(/^\[|\]$/g, "");
    let settled = false;
    const done = (fn, v) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        fn(v);
      }
    };
    const req = (isHttps ? https : http).request({
      protocol: url.protocol,
      hostname: host,
      port: url.port || (isHttps ? 443 : 80),
      path: `${url.pathname || "/"}${url.search || ""}`,
      method: "GET",
      headers: { "User-Agent": UA, Accept: "*/*", ...headers, Host: url.host },
      agent: false,
      lookup: (_h, opts, cb) => (opts && opts.all ? cb(null, [{ address, family }]) : cb(null, address, family)),
      ...(isHttps && !net.isIP(host) ? { servername: host } : {}),
    }, (res) => {
      const status = res.statusCode || 0;
      const resHeaders = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(", ") : String(v ?? "")]));
      if (status < 200 || status >= 300) {
        res.resume();
        return done(resolve, { status, headers: resHeaders, body: Buffer.alloc(0) });
      }
      const declared = Number(resHeaders["content-length"] || 0);
      if (declared > maxBytes) {
        res.destroy();
        return done(reject, tooLarge(maxBytes));
      }
      const chunks = [];
      let bytes = 0;
      res.on("data", (c) => {
        bytes += c.length;
        if (bytes > maxBytes) {
          res.destroy();
          done(reject, tooLarge(maxBytes));
          return;
        }
        chunks.push(c);
      });
      res.on("end", () => done(resolve, { status, headers: resHeaders, body: Buffer.concat(chunks) }));
      res.on("error", () => done(reject, new MediaError("unavailable", "The download was interrupted. Try again.")));
    });
    const timer = setTimeout(() => {
      req.destroy();
      done(reject, new MediaError("deadline-exceeded", `The site took longer than ${Math.round(timeoutMs / 1000)} seconds to send the file.`));
    }, timeoutMs);
    req.on("error", (err) => done(reject, new MediaError("unavailable", `Could not download the file (${err?.code || err?.message || "network error"}).`)));
    req.end();
  });
}

/**
 * opts: { maxBytes, timeoutMs, lookup (dns, for tests), transport (pinnedGet replacement, for tests) }
 */
async function fetchPublicUrl(rawUrl, { maxBytes, timeoutMs = DEFAULT_TIMEOUT_MS, lookup, transport = pinnedGet } = {}) {
  let current = String(rawUrl || "").trim();
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let target;
    try {
      target = await assertPublicUrl(current, lookup ? { lookup } : {});
    } catch (err) {
      throw new MediaError("invalid-argument", String(err?.message || "That link can't be used.").replace(/^Webhook URL/, "The link"));
    }
    const res = await transport({ url: target.url, address: target.address, family: target.family, timeoutMs, maxBytes });
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      current = new URL(res.headers.location, target.url).toString();
      continue;
    }
    if (res.status < 200 || res.status >= 300) throw new MediaError("failed-precondition", `The link answered with HTTP ${res.status}, so there was nothing to import.`);
    return { status: res.status, contentType: res.headers["content-type"] || "", disposition: res.headers["content-disposition"] || "", body: res.body, finalUrl: target.url.toString() };
  }
  throw new MediaError("failed-precondition", "The link redirected too many times.");
}

/** Reads a fetch() Response into a Buffer, refusing more than maxBytes. */
async function readCapped(res, maxBytes) {
  const declared = Number(res.headers?.get?.("content-length") || 0);
  if (declared > maxBytes) throw tooLarge(maxBytes);
  if (!res.body || typeof res.body.getReader !== "function") {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw tooLarge(maxBytes);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge(maxBytes);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

function hostAllowed(hostname, allowHosts) {
  const h = String(hostname || "").toLowerCase();
  return allowHosts.some((a) => h === a || h.endsWith(`.${a}`));
}

/** GET a provider's file URL (https, allow-listed host) with a size cap. */
async function fetchTrusted(rawUrl, { fetchImpl = fetch, allowHosts, maxBytes, headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  let url;
  try {
    url = new URL(String(rawUrl || ""));
  } catch {
    throw new MediaError("failed-precondition", "The provider returned an invalid file link.");
  }
  if (url.protocol !== "https:" || !hostAllowed(url.hostname, allowHosts)) {
    throw new MediaError("failed-precondition", `The provider returned a file link on an unexpected host (${url.hostname}).`);
  }
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url.toString(), { headers: { "User-Agent": UA, ...headers }, redirect: "follow", signal: ctrl?.signal });
    if (!res.ok) throw new MediaError("unavailable", `The provider answered with HTTP ${res.status} for the file.`);
    const finalHost = res.url ? new URL(res.url).hostname : url.hostname;
    if (!hostAllowed(finalHost, allowHosts)) throw new MediaError("failed-precondition", `The provider redirected the file to an unexpected host (${finalHost}).`);
    return { status: res.status, contentType: res.headers?.get?.("content-type") || "", body: await readCapped(res, maxBytes), finalUrl: res.url || url.toString() };
  } catch (err) {
    if (err instanceof MediaError) throw err;
    if (err?.name === "AbortError") throw new MediaError("deadline-exceeded", "The provider took too long to send the file.");
    throw new MediaError("unavailable", `Could not download the file from the provider (${err?.message || "network error"}).`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** File name from a Content-Disposition header or the URL's last path part. */
function nameFromResponse({ disposition = "", finalUrl = "" }) {
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(disposition);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ""));
    } catch { /* fall through */ }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(disposition);
  if (plain) return plain[1].trim();
  try {
    const last = new URL(finalUrl).pathname.split("/").filter(Boolean).pop() || "";
    return decodeURIComponent(last);
  } catch {
    return "";
  }
}

module.exports = { MediaError, fetchPublicUrl, fetchTrusted, readCapped, nameFromResponse, hostAllowed, pinnedGet };
