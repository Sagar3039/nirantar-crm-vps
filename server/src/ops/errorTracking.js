/**
 * Error tracking: sends server errors (API 500s, worker crashes, failed job chunks) and the browser errors that reach
 * POST /v1/public/client-errors to a self-hosted GlitchTip (Sentry-compatible) project, as Sentry "envelopes".
 *
 * No Sentry SDK: one small dependency-free sender, so nothing new runs in the request path and the browser bundle does
 * not change (browser errors are relayed by the API, the DSN never reaches the browser, ad blockers do not drop them).
 *
 *   SENTRY_DSN           e.g. http://<key>@glitchtip-web:8000/1 (internal address on the compose "backend" network).
 *                        Not set = everything here is a no-op.
 *   SENTRY_ENVIRONMENT   "production" / "staging" (default NODE_ENV)
 *   SENTRY_RELEASE       optional release name (default API_TAG)
 *
 * Rules it keeps: never throws, never blocks a request (fire and forget, 3 s timeout), the same problem is sent at
 * most once a minute, at most MAX_PER_MINUTE events a minute in all, and e-mail addresses, phone numbers, sign-in
 * tokens and long opaque ids are blanked from every text before it leaves the server. Query strings are dropped.
 *
 *   createErrorTracker({ dsn, environment, release, serverName, fetchImpl, now, log }) -> tracker
 *   errorTracker(env)        the process-wide tracker built from process.env (cached)
 *   installCrashHandler(tracker, { proc, exit })  uncaught exceptions: send, wait up to 2 s, exit(1) (as before)
 *
 * deploy/vps/glitchtip/ runs GlitchTip; docs/vps/MONITORING.md has the set-up.
 */
import { randomUUID } from "node:crypto";
import os from "node:os";

export const MAX_PER_MINUTE = 30;
export const DEDUPE_MS = 60_000;
const TIMEOUT_MS = 3000;
const CLIENT = "inasuitcase-node/1.0";

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,})?/g;
const PHONE = /(^|[^\w:.#/-])\+?\d[\d\s().-]{7,}\d(?!\w)/g;
const LONG_OPAQUE = /\b[A-Za-z0-9_-]{32,}\b/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_PARAM = /\b(password|passwd|secret|token|api[_-]?key|authorization)=([^&\s"']+)/gi;

/** Personal details and secrets out of a text (applied to messages, stacks, URLs). */
export function scrub(text, max = 4000) {
  return String(text ?? "")
    .replace(JWT, "[token]")
    .replace(BEARER, "$1 [token]")
    .replace(SECRET_PARAM, "$1=[redacted]")
    .replace(EMAIL, "[email]")
    .replace(PHONE, "$1[phone]")
    .replace(LONG_OPAQUE, "[id]")
    .slice(0, max);
}

/** A URL or path without its query string / fragment, scrubbed. */
export function cleanUrl(url) {
  return scrub(String(url || "").split(/[?#]/)[0], 300);
}

/** "http(s)://<key>@<host>[/<prefix>]/<project>" -> { key, envelopeUrl } (null when it is not a DSN). */
export function parseDsn(dsn) {
  const m = /^(https?):\/\/([^:@/]+)(?::[^@/]*)?@([^/]+)(\/.*)?\/(\d+)\/?$/.exec(String(dsn || "").trim());
  if (!m) return null;
  const [, proto, key, host, prefix = "", project] = m;
  return { key, project, envelopeUrl: `${proto}://${host}${prefix}/api/${project}/envelope/` };
}

/** Node / browser stack text -> Sentry frames (oldest call first, as Sentry expects). */
export function stackFrames(stack) {
  const frames = [];
  for (const raw of String(stack || "").split("\n").slice(0, 50)) {
    const line = raw.trim();
    // V8: "at fn (file:line:col)" / "at file:line:col"; Firefox / Safari: "fn@file:line:col"
    const m = /^at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line) || /^(.*?)@(.+?):(\d+):(\d+)$/.exec(line);
    if (!m) continue;
    const filename = cleanUrl(m[2]);
    frames.push({
      function: scrub(m[1] || "?", 200),
      filename,
      lineno: Number(m[3]),
      colno: Number(m[4]),
      in_app: !/node_modules|^node:|^internal\//.test(filename),
    });
  }
  return frames.reverse();
}

/** The fingerprint used for "same problem" (digits and ids removed, so one bug is one key). */
export function problemKey(type, message) {
  return `${type}|${String(message || "").replace(/\[id\]|[0-9a-f]{8,}|\d+/gi, "#").slice(0, 200)}`;
}

/** One Sentry event. */
export function buildEvent({ err, message, level = "error", platform = "node", tags = {}, extra = {}, request, environment, release, serverName, now = Date.now() }) {
  const type = scrub(err?.name || (err ? "Error" : ""), 80);
  const value = scrub(err?.message ?? message ?? "", 1000);
  const ev = {
    event_id: randomUUID().replace(/-/g, ""),
    timestamp: now / 1000,
    platform,
    level,
    logger: platform === "javascript" ? "browser" : "server",
    server_name: serverName,
    environment,
    tags: Object.fromEntries(Object.entries(tags).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, scrub(v, 200)])),
    extra: Object.fromEntries(Object.entries(extra).filter(([, v]) => v != null).map(([k, v]) => [k, typeof v === "string" ? scrub(v, 1000) : v])),
  };
  if (release) ev.release = String(release).slice(0, 200);
  if (err || platform === "javascript") {
    const frames = stackFrames(err?.stack);
    ev.exception = { values: [{ type: type || "Error", value, ...(frames.length ? { stacktrace: { frames } } : {}) }] };
  } else {
    ev.message = { formatted: value };
  }
  if (request) ev.request = { method: request.method, url: cleanUrl(request.url) };
  return ev;
}

export function envelope(ev, dsn) {
  return `${JSON.stringify({ event_id: ev.event_id, sent_at: new Date().toISOString(), dsn })}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(ev)}\n`;
}

const NOOP = Object.freeze({
  enabled: false,
  captureException() { return false; },
  captureMessage() { return false; },
  captureClientError() { return false; },
  flush: async () => {},
});

export function createErrorTracker({ dsn, environment = "production", release, serverName = os.hostname(), fetchImpl = globalThis.fetch, now = () => Date.now(), log = () => {} } = {}) {
  const parsed = parseDsn(dsn);
  if (!parsed || typeof fetchImpl !== "function") return NOOP;
  const seen = new Map(); // problem key -> last sent at
  let windowStart = 0;
  let windowCount = 0;
  const pending = new Set();

  function allow(key) {
    const t = now();
    if (t - windowStart >= 60_000) { windowStart = t; windowCount = 0; }
    if (windowCount >= MAX_PER_MINUTE) return false;
    const last = seen.get(key);
    if (last !== undefined && t - last < DEDUPE_MS) return false;
    seen.set(key, t);
    if (seen.size > 1000) for (const [k, v] of seen) if (t - v >= DEDUPE_MS) seen.delete(k);
    windowCount += 1;
    return true;
  }

  function send(ev) {
    const auth = `Sentry sentry_version=7, sentry_key=${parsed.key}, sentry_client=${CLIENT}`;
    const p = Promise.resolve()
      .then(() => fetchImpl(parsed.envelopeUrl, {
        method: "POST",
        headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": auth },
        body: envelope(ev, dsn),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }))
      .then((res) => { if (res && !res.ok) log(`[errors] GlitchTip answered ${res.status}`); })
      .catch((e) => log(`[errors] not sent: ${e.message}`))
      .finally(() => pending.delete(p));
    pending.add(p);
    return true;
  }

  function capture(fields, key) {
    try {
      if (!allow(key)) return false;
      return send(buildEvent({ environment, release, serverName, now: now(), ...fields }));
    } catch (e) {
      log(`[errors] capture failed: ${e.message}`);
      return false;
    }
  }

  return {
    enabled: true,
    /** An Error (API 500, crash). ctx: { request: { method, url }, tags, extra, level } */
    captureException(err, ctx = {}) {
      const e = err instanceof Error ? err : new Error(String(err));
      return capture({ err: e, level: ctx.level || "error", tags: ctx.tags, extra: ctx.extra, request: ctx.request }, problemKey(e.name, scrub(e.message)));
    },
    /** A text (a failed job chunk). */
    captureMessage(message, level = "error", ctx = {}) {
      const m = scrub(message, 1000);
      return capture({ message: m, level, tags: ctx.tags, extra: ctx.extra }, problemKey("msg", m));
    },
    /** A browser report as POST /v1/public/client-errors receives it (the sign-in token is never forwarded). */
    captureClientError(r = {}) {
      const err = { name: String(r.name || "Error"), message: String(r.message || ""), stack: String(r.stack || "") };
      return capture({
        err, platform: "javascript", level: "error",
        tags: { build: r.build, source: "browser", signed_in: r.idToken ? "yes" : "no" },
        extra: r.componentStack ? { componentStack: String(r.componentStack).slice(0, 1000) } : {},
        request: { method: "GET", url: r.url },
      }, problemKey(`browser:${err.name}`, scrub(err.message)));
    },
    /** Waits for the events in flight (at most ms). */
    async flush(ms = 2000) {
      if (!pending.size) return;
      await Promise.race([Promise.allSettled([...pending]), new Promise((r) => setTimeout(r, ms).unref?.())]);
    },
  };
}

let cached = null;
/** The process-wide tracker from the environment (a no-op when SENTRY_DSN is not set). */
export function errorTracker(env = process.env) {
  if (cached && cached.env === env) return cached.tracker;
  const tracker = createErrorTracker({
    dsn: env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT || env.NODE_ENV || "production",
    release: env.SENTRY_RELEASE || env.API_TAG || undefined,
    log: (m) => console.warn(m),
  });
  cached = { env, tracker };
  return tracker;
}

/**
 * Uncaught exceptions (and, with Node's default unhandled-rejections=throw, unhandled rejections): report, wait for
 * the send (2 s at most), then exit(1) exactly as an uncaught exception did before. Only installed when enabled.
 */
export function installCrashHandler(tracker, { proc = process, exit = (c) => process.exit(c), label = "process" } = {}) {
  if (!tracker?.enabled) return false;
  let handling = false;
  proc.on("uncaughtException", (err) => {
    console.error(err);
    if (handling) return exit(1);
    handling = true;
    tracker.captureException(err, { level: "fatal", tags: { process: label } });
    Promise.resolve(tracker.flush(2000)).finally(() => exit(1));
  });
  return true;
}
