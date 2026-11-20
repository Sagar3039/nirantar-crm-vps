const twilio = require("twilio");
const appUrls = require("./appUrls");

/**
 * Voice/SMS/WhatsApp webhooks are public HTTP endpoints - anyone on the
 * internet can find the URL. Without verifying Twilio's signature,
 * anyone could POST forged "inbound call"/"inbound message" requests to
 * inject fake Activity records, or forged outbound-call requests that
 * place real (billed) calls using your Twilio account.
 *
 * Twilio signs every webhook request with the account's Auth Token over the exact URL it called (plus the POST
 * params). We rebuild that URL and check the signature against it. Only URLs that really lead to THIS function are
 * tried:
 *   - the function's own Cloud Functions URL  https://<region>-<project>.cloudfunctions.net/<functionName>
 *     (and <FUNCTIONS_ORIGIN>/<functionName> when that is set, see appUrls.js)
 *   - the hosting rewrite(s) firebase.json maps to it, on our own hosting domains
 *   - the function's Cloud Run host, when that is the Host the request arrived on
 * Host / X-Forwarded-Host are attacker-controlled, so they are only used when they name one of our hosts, and a
 * request signed for ANOTHER endpoint (e.g. an SMS webhook) can't be replayed against this one.
 */

/** Hosting rewrites (firebase.json "rewrites") that point at each Twilio webhook function. */
const HOSTING_PATHS = Object.freeze({
  voiceOutbound: ["/webhooks/voice-outbound"],
  voiceInbound: ["/webhooks/voice-inbound"],
  voicemailGreeting: ["/webhooks/voicemail-greeting"],
  voicemailRecorded: ["/webhooks/voicemail-recorded"],
  outboundCallStatus: ["/webhooks/outbound-call-status"],
  smsInbound: ["/webhooks/sms-inbound"],
  smsStatusCallback: ["/webhooks/message-status"],
  recordingStatus: ["/webhooks/recording-status"],
  recordingNotice: ["/webhooks/recording-notice"],
});
const WEBHOOK_FUNCTIONS = Object.keys(HOSTING_PATHS);

const IDEMPOTENCY_HEADER = "I-Twilio-Idempotency-Token";

const projectId = () => appUrls.projectId();

function functionRegions() {
  const regions = new Set(["us-central1"]);
  if (process.env.FUNCTION_REGION) regions.add(process.env.FUNCTION_REGION);
  try {
    for (const key of Object.keys(require("../functionRegions.json"))) if (!key.startsWith("_")) regions.add(key);
  } catch { /* default region only */ }
  return [...regions];
}

/** Hostnames of our own web app: project hosting domains plus APP_ORIGIN / APP_BASE_URL / TWILIO_WEBHOOK_HOSTS. */
function appHosts() {
  const project = projectId();
  const hosts = new Set([`${project}.web.app`, `${project}.firebaseapp.com`]);
  const extra = [...appUrls.configuredAppOrigins(), process.env.TWILIO_WEBHOOK_HOSTS].filter(Boolean).join(",");
  for (const raw of extra.split(",")) {
    const s = raw.trim();
    if (!s) continue;
    try {
      hosts.add(new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`).host.toLowerCase());
    } catch { /* ignore malformed entries */ }
  }
  return hosts;
}

/** Where each region's functions are reached: the cloudfunctions.net host, and FUNCTIONS_ORIGIN (with any path prefix). */
function functionBases() {
  const project = projectId();
  const bases = new Map();
  for (const r of functionRegions()) {
    for (const base of [`https://${r}-${project}.cloudfunctions.net`, appUrls.functionsOrigin(r)]) {
      try {
        const u = new URL(base);
        const b = { host: u.host.toLowerCase(), prefix: u.pathname.replace(/\/+$/, "") };
        bases.set(b.host + b.prefix, b);
      } catch { /* malformed FUNCTIONS_ORIGIN */ }
    }
  }
  return [...bases.values()];
}

function functionHosts() {
  return new Set(functionBases().map((b) => b.host));
}

/** Cloud Run host of this function (gen2): <service>-<hash>-<region>.a.run.app or <service>-<number>.<region>.run.app. */
function isOwnRunAppHost(host, functionName) {
  if (!functionName || !/^[a-z0-9.-]+\.run\.app$/.test(host)) return false;
  return host.startsWith(`${functionName.toLowerCase()}-`);
}

/**
 * Which function is handling this request. Callers in this codebase pass it; otherwise the runtime tells us
 * (FUNCTION_TARGET is the export name on Cloud Functions gen2; K_SERVICE is its lower-cased Cloud Run service).
 */
function resolveFunctionName(explicit) {
  if (explicit) return String(explicit);
  const target = process.env.FUNCTION_TARGET;
  if (target) return target;
  const svc = String(process.env.K_SERVICE || "").toLowerCase();
  return (svc && WEBHOOK_FUNCTIONS.find((n) => n.toLowerCase() === svc)) || null;
}

function requestQueryString(req) {
  for (const u of [req.originalUrl, req.url]) {
    if (typeof u === "string" && u.includes("?")) return "?" + u.split("?").slice(1).join("?");
  }
  return "";
}

function requestPath(req) {
  const p = String(req.originalUrl || req.url || "/").split("?")[0];
  return p.startsWith("/") ? p : `/${p}`;
}

function headerHost(req, name) {
  const v = req.get ? req.get(name) : undefined;
  return String(v || "").split(",")[0].trim().toLowerCase();
}

/** Every URL Twilio may legitimately have signed for this request. Exported for tests. */
function candidateUrls(req, functionName) {
  const fn = resolveFunctionName(functionName);
  const query = requestQueryString(req);
  const appHostSet = appHosts();
  const fnBases = functionBases();
  const fnHostSet = new Set(fnBases.map((b) => b.host));
  const urls = new Set();
  // With a query string, only the exact query Twilio signed; never "the same URL without the query" (that would
  // let someone append ?accountId=... to a genuine request signed for a URL that had none).
  const queries = query === "?" ? ["", "?"] : [query]; // a bare "?" carries no parameters
  const add = (host, path) => {
    const clean = path.startsWith("/") ? path : `/${path}`;
    for (const p of new Set([clean, clean.endsWith("/") && clean.length > 1 ? clean.slice(0, -1) : `${clean}/`])) {
      for (const q of queries) urls.add(`https://${host}${p}${q}`);
    }
  };

  const seenHosts = [headerHost(req, "x-forwarded-host"), headerHost(req, "host")].filter(Boolean);
  const ownPath = requestPath(req);

  if (fn) {
    // 1. The function's own URL (what Twilio is configured with - see functionUrl.js / twilioNumbers.js).
    for (const b of fnBases) add(b.host, `${b.prefix}/${fn}`);
    // 2. Hosting rewrites on our hosting domains.
    for (const hp of HOSTING_PATHS[fn] || []) for (const h of appHostSet) add(h, hp);
    // 3. Direct Cloud Run URL of this function.
    for (const h of seenHosts) if (isOwnRunAppHost(h, fn) && ownPath === "/") add(h, "/");
  } else {
    // Unknown function (should not happen in production: FUNCTION_TARGET is always set). Only our hosts, and only
    // the path this request actually arrived on.
    console.warn("[TwilioSignature] Function name unknown - validating against the request's own path only.");
    for (const h of seenHosts) {
      if (fnHostSet.has(h) || appHostSet.has(h)) add(h, ownPath);
    }
  }
  return [...urls];
}

/** The I-Twilio-Idempotency-Token header (same value on every retry of one webhook delivery), or null. */
function idempotencyToken(req) {
  const v = req && req.get ? req.get(IDEMPOTENCY_HEADER) : null;
  const s = typeof v === "string" ? v.trim() : "";
  return s && s.length <= 200 ? s : null;
}

/**
 * isValidTwilioRequest(req, authToken, { functionName }) - true when X-Twilio-Signature matches one of the URLs
 * that lead to this function. Pass functionName (the export name) whenever you can.
 */
function isValidTwilioRequest(req, authToken, options = {}) {
  const signature = req.get("X-Twilio-Signature");
  if (!signature || !authToken) {
    console.warn("[TwilioSignature] Missing signature or authToken.", `signature=${!!signature}, authToken=${!!authToken}`);
    return false;
  }
  const candidates = candidateUrls(req, options.functionName);
  for (const candidateUrl of candidates) {
    if (twilio.validateRequest(String(authToken).trim(), signature, candidateUrl, req.body || {})) {
      return true;
    }
  }
  console.warn(
    `[TwilioSignature] Validation FAILED for ${resolveFunctionName(options.functionName) || "unknown function"}.`,
    `Tried ${candidates.length} URL candidates, e.g. [${candidates.slice(0, 3).join(", ")}].`,
    `Host=${headerHost(req, "host")}, X-Forwarded-Host=${headerHost(req, "x-forwarded-host")}.`,
    `Body keys: [${Object.keys(req.body || {}).join(", ")}]`
  );
  return false;
}

module.exports = { isValidTwilioRequest, candidateUrls, idempotencyToken, HOSTING_PATHS, IDEMPOTENCY_HEADER };
