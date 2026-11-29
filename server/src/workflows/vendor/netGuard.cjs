/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/automation/netGuard.js on 2026-11-29.
 * Pure logic shared with the Firebase engine, so both decide triggers / conditions / waits identically.
 * Update by copying the file again; do not edit the logic here. */
/**
 * Outbound HTTP for workflow "Custom webhook" steps, hardened against SSRF.
 *
 *   assertPublicUrl(raw)  -> { url, address, family }  only public http(s) targets; every address the name resolves
 *                            to must be public (IPv4 + IPv6, incl. IPv4-mapped / NAT64 / 6to4 / hex forms)
 *   safeRequest(...)      -> { status, bytes, truncated }  connects to the address checked above (the IP is pinned, so
 *                            a DNS answer that changes between check and connect - "DNS rebinding" - cannot reach an
 *                            internal host), never follows redirects, 10 s overall timeout, response size cap
 *   cleanHeaders(list)    -> user headers minus hop-by-hop / routing / cloud-metadata headers
 *
 * Errors are thrown with `isStepFailure` (shown in the run log); network / 5xx / 429 failures carry `retryable: true`.
 */
const net = require("node:net");
const dns = require("node:dns").promises;
const http = require("node:http");
const https = require("node:https");

const WEBHOOK_TIMEOUT_MS = 10000;
const MAX_RESPONSE_BYTES = 256 * 1024;

function stepError(message, { retryable = false } = {}) {
  const err = new Error(message);
  err.isStepFailure = true;
  err.retryable = retryable;
  return err;
}

// ---- Address checks -------------------------------------------------------------

const V4_BLOCKED = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
const V6_BLOCKED = [
  ["::", 96], // unspecified, loopback and the deprecated IPv4-compatible range
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64], // discard
  ["2001::", 23], // IETF protocol assignments (Teredo, ORCHID, ...)
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link local
  ["fec0::", 10], // site local (deprecated)
  ["ff00::", 8], // multicast
];
const BLOCK_LIST = new net.BlockList();
for (const [a, p] of V4_BLOCKED) BLOCK_LIST.addSubnet(a, p, "ipv4");
for (const [a, p] of V6_BLOCKED) BLOCK_LIST.addSubnet(a, p, "ipv6");

/** "::ffff:a9fe:a9fe" / "fe80::1%eth0" / "::ffff:1.2.3.4" -> 8 hextets, or null. */
function ipv6Hextets(value) {
  let s = String(value || "").split("%")[0].toLowerCase();
  const dotted = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (dotted) {
    const b = dotted[1].split(".").map(Number);
    if (b.some((x) => x > 255)) return null;
    s = `${s.slice(0, -dotted[1].length)}${((b[0] << 8) | b[1]).toString(16)}:${((b[2] << 8) | b[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const parts = [...head, ...Array(fill).fill("0"), ...tail];
  if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) return null;
  return parts.map((p) => parseInt(p, 16));
}

const v4From = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** Is this IP literal private / reserved / internal (or not an IP at all)? */
function isPrivateAddress(ip) {
  const s = String(ip || "").trim().replace(/^\[|\]$/g, "");
  const bare = s.split("%")[0];
  const kind = net.isIP(bare);
  if (kind === 4) return BLOCK_LIST.check(bare, "ipv4");
  if (kind !== 6) return true;
  const h = ipv6Hextets(bare);
  if (!h) return true;
  // IPv4 hidden inside IPv6: mapped (::ffff:a.b.c.d), NAT64 (64:ff9b::a.b.c.d), 6to4 (2002:aabb:ccdd::).
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) return isPrivateAddress(v4From(h[6], h[7]));
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) return isPrivateAddress(v4From(h[6], h[7]));
  if (h[0] === 0x2002) return isPrivateAddress(v4From(h[1], h[2]));
  const canonical = h.map((x) => x.toString(16)).join(":");
  return BLOCK_LIST.check(canonical, "ipv6");
}

const INTERNAL_HOST = /(^|\.)(localhost|internal|local|localdomain|home\.arpa)$|metadata\.google|^metadata$/i;

/**
 * Webhook URLs must be public http(s): workflows must never reach internal services or the cloud metadata server.
 * Returns the parsed URL and the (public) address the request must connect to.
 */
async function assertPublicUrl(rawUrl, { lookup = dns.lookup } = {}) {
  let url;
  try {
    url = new URL(String(rawUrl || "").trim());
  } catch {
    throw stepError("Webhook URL is not a valid URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw stepError("Webhook URL must start with http:// or https://.");
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || INTERNAL_HOST.test(host)) throw stepError("Webhook URL points to a private or internal address, which is not allowed.");
  let addresses;
  if (net.isIP(host)) {
    addresses = [{ address: host, family: net.isIP(host) }];
  } else {
    try {
      addresses = await lookup(host, { all: true, verbatim: true });
    } catch (err) {
      const transient = /EAI_AGAIN|ETIMEOUT|ESERVFAIL/i.test(String(err?.code || err?.message || ""));
      throw stepError(`Could not resolve ${host}.`, { retryable: transient });
    }
  }
  if (!Array.isArray(addresses) || !addresses.length) throw stepError(`Could not resolve ${host}.`);
  if (addresses.some((a) => isPrivateAddress(a.address))) throw stepError("Webhook URL points to a private or internal address, which is not allowed.");
  const pick = addresses[0];
  return { url, address: pick.address, family: pick.family === 6 || net.isIPv6(pick.address) ? 6 : 4 };
}

// ---- Headers ----------------------------------------------------------------------

/** Never taken from a workflow: hop-by-hop, routing and cloud-metadata headers. */
const BLOCKED_HEADER = /^(host|connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade|content-length|expect|forwarded|x-forwarded-.*|x-real-ip|metadata|metadata-flavor|x-google-.*|x-goog-.*|x-amz-.*|x-aws-ec2-metadata-token.*|x-envoy-.*|x-cloud-trace-context|traceparent)$/i;

/** [{ key, value }] -> plain object of safe headers (values without CR / LF, at most 2000 characters). */
async function cleanHeaders(list, renderValue = async (v) => v) {
  const out = {};
  for (const h of Array.isArray(list) ? list.slice(0, 30) : []) {
    const key = String(h?.key || "").trim();
    if (!key || !/^[A-Za-z0-9-]{1,100}$/.test(key) || BLOCKED_HEADER.test(key)) continue;
    out[key] = String(await renderValue(h?.value || "")).replace(/[\r\n\0]+/g, " ").slice(0, 2000);
  }
  return out;
}

// ---- Request ------------------------------------------------------------------------

/**
 * One HTTP request to `url`, connecting ONLY to `address` (TLS still verifies the certificate for the host name).
 * Resolves { status, bytes, truncated }; rejects with a step error on timeout / network failure.
 */
function safeRequest({ url, address, family, method = "POST", headers = {}, body, timeoutMs = WEBHOOK_TIMEOUT_MS, maxBytes = MAX_RESPONSE_BYTES }) {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === "https:";
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const payload = body === undefined || body === null ? null : Buffer.from(String(body));
    let settled = false;
    const done = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); fn(value); } };
    const req = (isHttps ? https : http).request({
      protocol: url.protocol,
      hostname: host,
      port: url.port || (isHttps ? 443 : 80),
      path: `${url.pathname || "/"}${url.search || ""}`,
      method,
      headers: { ...headers, Host: url.host, ...(payload ? { "Content-Length": payload.length } : {}) },
      agent: false,
      // Pin the address that assertPublicUrl checked: no second DNS lookup.
      lookup: (_hostname, opts, cb) => (opts && opts.all ? cb(null, [{ address, family }]) : cb(null, address, family)),
      ...(isHttps && !net.isIP(host) ? { servername: host } : {}),
    }, (res) => {
      let bytes = 0;
      res.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          res.destroy();
          done(resolve, { status: res.statusCode, bytes, truncated: true });
        }
      });
      res.on("end", () => done(resolve, { status: res.statusCode, bytes, truncated: false }));
      res.on("error", () => done(resolve, { status: res.statusCode, bytes, truncated: true }));
    });
    const timer = setTimeout(() => {
      req.destroy();
      done(reject, stepError(`Webhook timed out after ${Math.round(timeoutMs / 1000)} seconds.`, { retryable: true }));
    }, timeoutMs);
    req.on("error", (err) => {
      const code = String(err?.code || "");
      const transient = /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|EPIPE|ENETUNREACH|EHOSTUNREACH|ECONNABORTED)$/.test(code) || /socket hang up/i.test(err?.message || "");
      done(reject, stepError(`Webhook request failed: ${code || err?.message || "network error"}.`, { retryable: transient }));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

module.exports = { isPrivateAddress, ipv6Hextets, assertPublicUrl, safeRequest, cleanHeaders, stepError, WEBHOOK_TIMEOUT_MS, MAX_RESPONSE_BYTES };
