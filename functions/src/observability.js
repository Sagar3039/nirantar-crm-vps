/**
 * Observability with what Google Cloud already provides (no outside account).
 *
 *   reportClientError  POST, public. The browser (src/lib/errorReporting.js) sends an uncaught error and it is
 *                      written as ONE structured log line in the Cloud Error Reporting format, which groups,
 *                      counts and can alert on it. Nothing is stored and nothing from the request is sent back.
 *   healthz            GET, public. Uptime check: one Firestore read (answer reused for a few seconds).
 *
 * reportClientError is an HTTP endpoint and not a callable on purpose: errors also happen on pages that never
 * load the Firebase SDK (marketing pages, booking, checkout, member portal) and while a page is closing, where
 * only a plain `fetch(..., { keepalive: true })` gets through. The browser sends the JSON as text/plain, so no
 * CORS preflight is needed and each report is a single request.
 *
 * Abuse limits (it is an open, unauthenticated endpoint): browser Origin allowlist, 16 KB body cap, per-field
 * caps, per-IP (per minute and per hour) and per-user limits, and a ceiling on log lines per minute and per hour for
 * everyone together.
 * The limits live in memory (no Firestore write per report); the function runs on a single instance, so they
 * are the real limits and not per-instance ones.
 */
require("./lib/admin"); // sets up the Firebase app: a function deployed from this module loads only this module
const { onRequest } = require("firebase-functions/v2/https");

const ERROR_EVENT_TYPE = "type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent";
const SERVICE = "web-client";

const LIMITS = Object.freeze({
  bodyBytes: 16 * 1024,
  perIpPerMinute: 30,
  perIpPerHour: 100, // well below perHour: one client (an error loop, a script) cannot use up everyone's budget
  perUserPerMinute: 20,
  perMinute: 120, // everyone together
  perHour: 1500,
  trackedKeys: 5000,
  trackedIpsPerHour: 20000, // the hourly table keeps keys an hour: room for a busy hour without refusing new callers
});

const CAPS = Object.freeze({
  name: 80,
  message: 500,
  stack: 4000,
  stackLines: 40,
  line: 300,
  componentStack: 1000,
  url: 300,
  build: 40,
  accountId: 64,
  idToken: 4096,
  userAgent: 256,
});

const SOURCES = ["error", "unhandledrejection", "react"];
const KINDS = ["error", "chunk_load"];

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

/** Fixed-window counter per key, in memory. A full table refuses new keys instead of growing. */
function createRateLimiter({ limit, windowMs, maxKeys = LIMITS.trackedKeys, now = Date.now }) {
  const hits = new Map();
  const prune = (t) => {
    for (const [key, entry] of hits) if (t - entry.start >= windowMs) hits.delete(key);
  };
  return {
    take(key) {
      const t = now();
      let entry = hits.get(key);
      if (entry && t - entry.start >= windowMs) {
        hits.delete(key);
        entry = undefined;
      }
      if (!entry) {
        if (hits.size >= maxKeys) prune(t);
        if (hits.size >= maxKeys) return false;
        entry = { start: t, count: 0 };
        hits.set(key, entry);
      }
      if (entry.count >= limit) return false;
      entry.count += 1;
      return true;
    },
    size: () => hits.size,
  };
}

/**
 * The address Google's front end saw. It appends the real one to X-Forwarded-For, so the LAST entry is used:
 * everything before it is whatever the caller chose to send.
 */
function clientIp(req) {
  const forwarded = String(req?.headers?.["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
  return String(forwarded[forwarded.length - 1] || req?.socket?.remoteAddress || "unknown").slice(0, 64);
}

// ---------------------------------------------------------------------------
// Origins
// ---------------------------------------------------------------------------

/** Our own web origins: the project's hosting domains, preview channels and APP_BASE_URL (comma-separated). */
function isAllowedOrigin(origin, env = process.env) {
  const value = String(origin || "").trim().replace(/\/+$/, "");
  if (!value || value.length > 200) return false;
  const { projectId, ownWebOrigins } = require("./lib/appUrls");
  const escaped = projectId(env).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`^https://${escaped}--[a-z0-9-]+\\.web\\.app$`).test(value)) return true;
  // APP_ORIGIN, every APP_BASE_URL entry and the project's hosting domains
  const configured = ownWebOrigins(env).filter((s) => /^https?:\/\//i.test(s));
  if (configured.some((s) => { try { return new URL(s).origin === value; } catch { return false; } })) return true;
  // Local dev servers only while running in the emulator: the live endpoint never accepts them.
  return env.FUNCTIONS_EMULATOR === "true" && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(value);
}

// ---------------------------------------------------------------------------
// Cleaning what the browser sent (the browser already does this; it is repeated here because the caller may not
// be our code)
// ---------------------------------------------------------------------------

const CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F\u2028\u2029]/g;
const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>()[\]]+/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,})?/g;
const PHONE = /(?<![\w:.#/-])\+?\d[\d\s().-]{7,}\d(?!\w)/g;
const LONG_OPAQUE = /\b[A-Za-z0-9_-]{32,}\b/g;

/** Links in these paths ARE the secret (checkout, signing, appointment, invitation): the token never gets logged. */
function redactPath(pathname) {
  return String(pathname || "/")
    .replace(/^\/(sign|appointment|join|invite)\/[^/]+/i, "/$1/[redacted]")
    .replace(/^\/pay\/([^/]+)\/[^/]+/i, "/pay/$1/[redacted]")
    .split("/")
    .map((segment) => (/^[A-Za-z0-9_~-]{32,}$/.test(segment) ? "[redacted]" : segment))
    .join("/");
}

/** One URL without its query string and fragment (they can carry sign-in codes and tokens). */
function stripUrl(url) {
  const match = /^(https?:\/\/[^/?#]+)([^?#]*)/i.exec(String(url || ""));
  if (!match) return "";
  const hadExtra = /[?#]/.test(url);
  // A stack frame ends with :line:column. It is kept unless a query string sat in front of it.
  const position = hadExtra ? null : /((?::\d+){1,2})$/.exec(match[2]);
  const path = position ? match[2].slice(0, -position[1].length) : match[2];
  return match[1] + redactPath(path) + (position ? position[1] : "");
}

/** Free text: links lose their query string, and e-mail addresses and sign-in tokens are blanked. */
function scrubText(text, { numbers = false } = {}) {
  const plain = (part) => {
    const out = part.replace(JWT, "[token]").replace(EMAIL, "[email]");
    // Phone numbers and long random strings: only in messages (a stack frame's :line:column must survive).
    return numbers ? out.replace(PHONE, "[number]").replace(LONG_OPAQUE, "[redacted]") : out;
  };
  const str = String(text || "");
  let out = "";
  let last = 0;
  for (const match of str.matchAll(URL_IN_TEXT)) {
    out += plain(str.slice(last, match.index)) + stripUrl(match[0]).replace(JWT, "[token]").replace(EMAIL, "[email]");
    last = match.index + match[0].length;
  }
  return out + plain(str.slice(last));
}

const oneLine = (value, max) => String(value || "").replace(/\s+/g, " ").replace(CONTROL_CHARS, "").trim().slice(0, max);

function cleanStack(value, maxChars, maxLines = CAPS.stackLines) {
  if (typeof value !== "string" || !value) return "";
  return value
    .slice(0, maxChars * 2)
    .split(/\r?\n/)
    .map((line) => scrubText(line.replace(CONTROL_CHARS, "").replace(/\s+$/, "")).slice(0, CAPS.line))
    .filter((line) => line.trim())
    .slice(0, maxLines)
    .join("\n")
    .slice(0, maxChars);
}

/**
 * The stack as Error Reporting reads it: "Name: message" then "    at fn (file:line:col)" lines. Chrome already
 * writes it that way; Firefox and Safari write "fn@file:line:col", which is converted.
 */
function formatStack(name, message, stack) {
  const head = `${name}: ${message}`;
  const frames = stackFrames(stack);
  return frames.length ? `${head}\n${frames.join("\n")}` : head;
}

/** The stack's frames as "    at fn (file:line:col)" lines; none for a string throw or a non-Error rejection. */
function stackFrames(stack) {
  const frames = [];
  for (const raw of String(stack || "").split("\n")) {
    const line = raw.trim();
    if (/^at\s+\S/.test(line)) {
      frames.push(`    ${line}`);
      continue;
    }
    const gecko = /^(.*?)@(.+?)((?::\d+){1,2})$/.exec(line);
    if (gecko) frames.push(`    at ${gecko[1] || "<anonymous>"} (${gecko[2]}${gecko[3]})`);
    else if (/^https?:\/\/\S+(?::\d+){1,2}$/.test(line)) frames.push(`    at <anonymous> (${line})`);
  }
  return frames;
}

/**
 * Checks and trims a report. Returns { ok: true, report, idToken } or { ok: false, status }.
 * Unknown fields are dropped; nothing here is ever echoed back.
 */
function parseReport(raw) {
  let data = raw;
  if (Buffer.isBuffer(raw) || typeof raw === "string") {
    if (Buffer.byteLength(raw) > LIMITS.bodyBytes) return { ok: false, status: 413 };
    try {
      data = JSON.parse(Buffer.isBuffer(raw) ? raw.toString("utf8") : raw);
    } catch {
      return { ok: false, status: 400 };
    }
  } else if (raw && typeof raw === "object") {
    let size = Infinity;
    try { size = Buffer.byteLength(JSON.stringify(raw)); } catch { /* not serialisable: refused below */ }
    if (size > LIMITS.bodyBytes) return { ok: false, status: 413 };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, status: 400 };

  const strings = ["name", "message", "stack", "componentStack", "url", "build", "accountId", "idToken", "source", "kind"];
  for (const key of strings) {
    if (data[key] !== undefined && data[key] !== null && typeof data[key] !== "string") return { ok: false, status: 400 };
  }

  const message = scrubText(oneLine(data.message, CAPS.message * 2), { numbers: true }).slice(0, CAPS.message);
  if (!message) return { ok: false, status: 400 };

  const source = data.source || "error";
  const kind = data.kind || "error";
  if (!SOURCES.includes(source) || !KINDS.includes(kind)) return { ok: false, status: 400 };

  const rawName = oneLine(data.name, CAPS.name);
  const name = /^[A-Za-z_$][\w$.]*$/.test(rawName) ? rawName : "Error";
  const build = /^[A-Za-z0-9._-]{1,40}$/.test(data.build || "") ? data.build : "unknown";
  const accountId = /^[A-Za-z0-9_-]{1,64}$/.test(data.accountId || "") ? data.accountId : "";
  const idToken = typeof data.idToken === "string" && data.idToken.length <= CAPS.idToken && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(data.idToken)
    ? data.idToken
    : "";

  let url = "";
  if (data.url && data.url.length <= 2048) {
    try {
      const parsed = new URL(data.url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") url = (parsed.origin + redactPath(parsed.pathname)).slice(0, CAPS.url);
    } catch { /* not a URL: left out */ }
  }

  return {
    ok: true,
    idToken,
    report: {
      source,
      kind,
      name,
      message,
      stack: cleanStack(data.stack, CAPS.stack),
      componentStack: cleanStack(data.componentStack, CAPS.componentStack, 20),
      url,
      build,
      accountId,
    },
  };
}

/** The log entry Cloud Error Reporting picks up (https://cloud.google.com/error-reporting/docs/formatting-error-messages). */
function buildLogEntry({ report, uid = "", userAgent = "", time = new Date() }) {
  const entry = {
    "@type": ERROR_EVENT_TYPE,
    severity: "ERROR",
    eventTime: time.toISOString(),
    message: formatStack(report.name, report.message, report.stack),
    serviceContext: { service: SERVICE, version: report.build },
    context: {
      httpRequest: { url: report.url, userAgent: oneLine(userAgent, CAPS.userAgent) },
    },
    client: { source: report.source, kind: report.kind },
  };
  // Without a stack trace Error Reporting needs to be told where the error happened ("Required if no stack trace is
  // provided"): the page, and what caught it.
  if (!stackFrames(report.stack).length) {
    entry.context.reportLocation = { filePath: report.url || "unknown", lineNumber: 0, functionName: report.source };
  }
  if (uid) entry.context.user = uid;
  if (report.accountId) entry.client.accountId = report.accountId;
  if (report.componentStack) entry.client.componentStack = report.componentStack;
  return entry;
}

// ---------------------------------------------------------------------------
// reportClientError
// ---------------------------------------------------------------------------

const DROP_NOTICE_EVERY_MS = 5 * 60 * 1000;

function createReportHandler({ verifyIdToken, writeLine, now = Date.now, env = process.env } = {}) {
  const perIp = createRateLimiter({ limit: LIMITS.perIpPerMinute, windowMs: 60000, now });
  const perIpHour = createRateLimiter({ limit: LIMITS.perIpPerHour, windowMs: 3600000, maxKeys: LIMITS.trackedIpsPerHour, now });
  const perUser = createRateLimiter({ limit: LIMITS.perUserPerMinute, windowMs: 60000, now });
  const perMinute = createRateLimiter({ limit: LIMITS.perMinute, windowMs: 60000, now });
  const perHour = createRateLimiter({ limit: LIMITS.perHour, windowMs: 3600000, now });
  let dropped = 0;
  let lastNotice = 0;

  // Refused reports are counted, not logged one by one: at most one summary line every five minutes.
  const limited = (res) => {
    dropped += 1;
    const t = now();
    if (t - lastNotice >= DROP_NOTICE_EVERY_MS) {
      writeLine(JSON.stringify({ severity: "WARNING", message: `reportClientError: ${dropped} report(s) refused by the rate limits`, dropped }));
      lastNotice = t;
      dropped = 0;
    }
    res.set("Retry-After", "60");
    res.status(429).end();
  };

  return async function handleReport(req, res) {
    const origin = String(req.headers?.origin || "");
    const originOk = isAllowedOrigin(origin, env);
    res.set("Cache-Control", "no-store");
    res.set("Vary", "Origin");
    res.set("X-Content-Type-Options", "nosniff");
    if (originOk) res.set("Access-Control-Allow-Origin", origin);

    if (req.method === "OPTIONS") {
      if (originOk) {
        res.set("Access-Control-Allow-Methods", "POST");
        res.set("Access-Control-Allow-Headers", "Content-Type");
        res.set("Access-Control-Max-Age", "3600");
      }
      res.status(204).end();
      return;
    }
    if (req.method !== "POST") {
      res.set("Allow", "POST");
      res.status(405).end();
      return;
    }
    // Browsers always send Origin on this request and cannot fake it, so another website cannot make its
    // visitors' browsers post here (which would get around the per-IP limit).
    if (!originOk) {
      res.status(403).end();
      return;
    }
    // The caller's own limits come first and return early, so what they refuse never counts against the shared
    // perMinute / perHour budget below.
    const ip = clientIp(req);
    if (!perIp.take(ip) || !perIpHour.take(ip)) return limited(res);
    if (Number(req.headers?.["content-length"] || 0) > LIMITS.bodyBytes) {
      res.status(413).end();
      return;
    }

    const parsed = parseReport(req.rawBody !== undefined ? req.rawBody : req.body);
    if (!parsed.ok) {
      res.status(parsed.status).end();
      return;
    }

    // The person is only ever taken from a verified ID token. A bad or expired one just means "unknown".
    let uid = "";
    if (parsed.idToken) {
      try {
        const decoded = await verifyIdToken(parsed.idToken);
        uid = typeof decoded?.uid === "string" ? decoded.uid.slice(0, 128) : "";
      } catch {
        uid = "";
      }
    }
    if (uid && !perUser.take(uid)) return limited(res);
    if (!perMinute.take("all") || !perHour.take("all")) return limited(res);

    writeLine(JSON.stringify(buildLogEntry({ report: parsed.report, uid, userAgent: req.headers?.["user-agent"], time: new Date(now()) })));
    res.status(204).end();
  };
}

// ---------------------------------------------------------------------------
// healthz
// ---------------------------------------------------------------------------

/**
 * GET /healthz -> { ok, time, checks: { functions: { ok }, firestore: { ok, ms, checkedAt[, error] } } }
 * 200 when everything answered, 503 otherwise. The Firestore answer is reused for `ttlMs`, so a burst of
 * requests costs one read, while a once-a-minute uptime check always gets a fresh one.
 */
function createHealthHandler({ probe, now = Date.now, ttlMs = 15000, timeoutMs = 2500, firstTimeoutMs = 8000, logError = console.error } = {}) {
  let cached = null;
  let inflight = null;
  // A fresh instance opens its Firestore connection on the first read, which takes a few seconds: that first read
  // gets longer before it counts as down, or every uptime check that lands on a cold instance would raise an alert.
  let connected = false;

  async function readFirestore() {
    const started = now();
    let timer;
    try {
      await Promise.race([
        Promise.resolve().then(probe),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("Firestore did not answer in time"), { timedOut: true })), connected ? timeoutMs : firstTimeoutMs); }),
      ]);
      connected = true;
      return { ok: true, ms: now() - started, checkedAt: new Date(now()).toISOString() };
    } catch (err) {
      logError(`[healthz] Firestore check failed: ${err?.message || err}`);
      return { ok: false, ms: now() - started, checkedAt: new Date(now()).toISOString(), error: err?.timedOut ? "timeout" : "unavailable" };
    } finally {
      clearTimeout(timer);
    }
  }

  async function firestoreCheck() {
    if (cached && now() - cached.at < ttlMs) return cached.result;
    if (!inflight) {
      inflight = readFirestore()
        .then((result) => { cached = { at: now(), result }; return result; })
        .finally(() => { inflight = null; });
    }
    return inflight;
  }

  return async function handleHealth(req, res) {
    res.set("Cache-Control", "no-store");
    res.set("Access-Control-Allow-Origin", "*");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("X-Robots-Tag", "noindex");
    // HEAD is answered like GET because some uptime monitors probe with it.
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.set("Allow", "GET, HEAD");
      res.status(405).end();
      return;
    }
    const firestore = await firestoreCheck();
    const ok = firestore.ok;
    res.status(ok ? 200 : 503).json({
      ok,
      time: new Date(now()).toISOString(),
      checks: { functions: { ok: true }, firestore },
    });
  };
}

// ---------------------------------------------------------------------------
// Cloud Functions
// ---------------------------------------------------------------------------

// firebase-admin is loaded on first use so the pure helpers above can be tested without it.
const reportClientError = onRequest(
  { maxInstances: 1, timeoutSeconds: 10 },
  createReportHandler({
    verifyIdToken: (token) => require("./lib/admin").admin.auth().verifyIdToken(token),
    writeLine: (line) => process.stderr.write(`${line}\n`),
  })
);

const healthz = onRequest(
  { maxInstances: 2, timeoutSeconds: 10 },
  createHealthHandler({
    // A document that does not need to exist: the read still goes to Firestore and back.
    probe: () => require("./lib/admin").db.collection("SystemHealth").doc("ping").get(),
  })
);

module.exports = {
  reportClientError,
  healthz,
  // exported for tests
  LIMITS,
  CAPS,
  createRateLimiter,
  clientIp,
  isAllowedOrigin,
  redactPath,
  stripUrl,
  scrubText,
  formatStack,
  parseReport,
  buildLogEntry,
  createReportHandler,
  createHealthHandler,
};
