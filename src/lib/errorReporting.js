/* global __APP_BUILD_ID__ */
/**
 * Tells us when the app breaks in someone's browser.
 *
 * installErrorReporting() (called once from src/main.jsx) listens for uncaught errors and unhandled promise
 * rejections; the error boundaries call reportBoundaryError(). Each new problem is sent once to the
 * reportClientError Cloud Function, which writes it to Cloud Error Reporting (functions/src/observability.js).
 *
 * What leaves the browser: the error name, message and stack, the page address WITHOUT its query string or
 * fragment (and without the secret part of checkout / signing / appointment / invitation links), the build id,
 * the sub-account id from the address, and the signed-in person's ID token so the server can record who was
 * affected. E-mail addresses, phone numbers and sign-in tokens inside messages are blanked first.
 *
 * Rules it keeps: never throws, sends the same error once, at most LIMITS.perSession per page load, stays off on
 * localhost / emulator builds and on customers' own domains, and stops for good when the server says "slow down".
 *
 * Kept free of Firebase and of the "@/" alias: main.jsx loads it before anything else (the marketing and visitor
 * pages never download Firebase), and the tests import it in plain Node.
 */
import { isAppHost } from "./publicPaths.js";

const env = (typeof import.meta !== "undefined" && import.meta.env) || {};

/** Set at build time (vite.config.js); "dev" when the code is not running from a build. */
export const BUILD_ID = typeof __APP_BUILD_ID__ === "string" && __APP_BUILD_ID__ ? __APP_BUILD_ID__ : "dev";

export const LIMITS = Object.freeze({
  perSession: 10,
  name: 80,
  message: 500,
  stack: 4000,
  stackLines: 30,
  line: 300,
  componentStack: 1000,
  url: 300,
});

/**
 * Address of an observability endpoint on the VPS API (server/src/ops/clientHealth.js; Firebase-zero, no Cloud
 * Functions): reportClientError -> /v1/public/client-errors, systemHealth / healthz -> /v1/public/system-health.
 * VITE_CRM_API_URL ("/api") on VITE_APP_ORIGIN when the build has one (pages on other hosts report to the CRM's host).
 */
const OBSERVABILITY_PATHS = { reportClientError: "/v1/public/client-errors", systemHealth: "/v1/public/system-health", healthz: "/v1/public/system-health" };
export function endpointUrl(name, e = env) {
  const api = String(e.VITE_CRM_API_URL || "/api").replace(/\/+$/, "");
  const base = /^https?:\/\//i.test(api) ? api : `${String(e.VITE_APP_ORIGIN || "").replace(/\/+$/, "")}${api}`;
  return `${base}${OBSERVABILITY_PATHS[name] || `/v1/public/${encodeURIComponent(name)}`}`;
}

// ---------------------------------------------------------------------------
// Keeping secrets and personal details out of a report
// ---------------------------------------------------------------------------

const CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F\u2028\u2029]/g;
const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>()[\]]+/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,})?/g;
// No lookbehind: Safari before 16.4 rejects it, and this module loads on every page.
const PHONE = /(^|[^\w:.#/-])\+?\d[\d\s().-]{7,}\d(?!\w)/g;
const LONG_OPAQUE = /\b[A-Za-z0-9_-]{32,}\b/g;
const EXTENSION_FRAME = /\b(?:chrome|moz|safari|safari-web|ms-browser)-extension:\/\/|webkit-masked-url:\/\//i;
const CHUNK_LOAD = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading (?:CSS )?chunk [\w-]+ failed|ChunkLoadError|Unable to preload CSS/i;
const CANCELLED = /^(?:the user aborted a request|the operation was aborted|signal is aborted without reason|fetch is aborted|request aborted|(?:the operation was )?cancell?ed)\.?$/i;

/** In these links the path itself is the secret (checkout, signing, appointment, invitation). */
export function redactPath(pathname) {
  return String(pathname || "/")
    .replace(/^\/(sign|appointment|join|invite|social-connect)\/[^/]+/i, "/$1/[redacted]")
    .replace(/^\/pay\/([^/]+)\/[^/]+/i, "/pay/$1/[redacted]")
    .split("/")
    .map((segment) => (/^[A-Za-z0-9_~-]{32,}$/.test(segment) ? "[redacted]" : segment))
    .join("/");
}

/** One URL without its query string and fragment: they can carry sign-in codes, tokens and ?ref= codes. */
export function stripUrl(url) {
  const value = String(url || "");
  const match = /^(https?:\/\/[^/?#]+)([^?#]*)/i.exec(value);
  if (!match) return "";
  // A stack frame ends with :line:column. It is kept unless a query string sat in front of it.
  const position = /[?#]/.test(value) ? null : /((?::\d+){1,2})$/.exec(match[2]);
  const path = position ? match[2].slice(0, -position[1].length) : match[2];
  return match[1] + redactPath(path) + (position ? position[1] : "");
}

/** Free text: links lose their query string; e-mail addresses and sign-in tokens are blanked. */
export function scrubText(text, { numbers = false } = {}) {
  const plain = (part) => {
    const out = part.replace(JWT, "[token]").replace(EMAIL, "[email]");
    // Phone numbers and long random strings: only in messages (a stack frame's :line:column must survive).
    return numbers ? out.replace(PHONE, (m, before) => `${before}[number]`).replace(LONG_OPAQUE, "[redacted]") : out;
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

function cleanStack(value, maxChars, maxLines) {
  if (typeof value !== "string" || !value) return "";
  return value
    .slice(0, maxChars * 2)
    .split(/\r?\n/)
    .map((line) => scrubText(line.replace(CONTROL_CHARS, "").replace(/\s+$/, "")).slice(0, LIMITS.line))
    .filter((line) => line.trim())
    .slice(0, maxLines)
    .join("\n")
    .slice(0, maxChars);
}

/** "/account/abc123/contacts" -> "abc123" (also the public pages that carry the sub-account in the address). */
export function accountIdFromPath(pathname) {
  const match = /^\/(?:account|portal|f|s)\/([A-Za-z0-9_-]{1,64})(?:\/|$)/.exec(String(pathname || ""));
  return match ? match[1] : "";
}

// ---------------------------------------------------------------------------
// Describing an error
// ---------------------------------------------------------------------------

/** Name, message and stack of whatever was thrown (an Error, a string, a plain object, nothing at all). */
export function describeError(value, { fallbackName = "Error" } = {}) {
  if (value && typeof value === "object") {
    const name = typeof value.name === "string" && value.name ? value.name : fallbackName;
    const stack = typeof value.stack === "string" ? value.stack : "";
    if (typeof value.message === "string" && value.message) return { name, message: value.message, stack };
    // Something that is not an Error was thrown. Its contents could be anything (a contact, a server reply),
    // so only its shape is reported.
    let keys = [];
    try { keys = Object.keys(value).slice(0, 8); } catch { keys = []; }
    return { name, message: `A value that is not an error was thrown (object with ${keys.length ? `keys: ${keys.join(", ")}` : "no keys"})`, stack };
  }
  if (typeof value === "string" && value) return { name: fallbackName, message: value, stack: "" };
  return { name: fallbackName, message: `A value that is not an error was thrown (${value === null ? "null" : typeof value})`, stack: "" };
}

export const isChunkLoadMessage = (message) => CHUNK_LOAD.test(String(message || ""));

/** Why an error is not worth reporting, or null when it is. */
export function noiseReason({ name = "", message = "", stack = "", filename = "" } = {}) {
  const text = String(message || "").trim();
  if (/ResizeObserver loop/i.test(text)) return "resize_observer";
  if (name === "AbortError" || /\bAbortError\b/.test(text) || CANCELLED.test(text)) return "cancelled";
  if (EXTENSION_FRAME.test(stack) || EXTENSION_FRAME.test(filename)) return "browser_extension";
  // A script from another site failed and the browser hides every detail: nothing to act on.
  if (/^Script error\.?$/i.test(text) && !stack) return "cross_origin_script";
  return null;
}

/** First stack line that is a frame (Chrome "at ...", Firefox / Safari "fn@file:line:col"). */
function topFrame(stack) {
  for (const raw of String(stack || "").split("\n")) {
    const line = raw.trim();
    if (/^at\s+\S/.test(line) || /@.*:\d+/.test(line)) return line;
  }
  return "";
}

/**
 * The report for one error, or { skip: reason }. Pure: everything it needs is passed in.
 *   value            what was thrown / rejected / caught
 *   source           "error" | "unhandledrejection" | "react"
 *   event            the window "error" event's { message, filename, lineno, colno } when there is no Error object
 *   href             the page address
 */
export function buildReport({ value, source = "error", componentStack = "", event = null, href = "", build = BUILD_ID } = {}) {
  const described = describeError(value ?? (event?.message ? { name: "Error", message: event.message } : value), {
    fallbackName: source === "unhandledrejection" ? "UnhandledRejection" : "Error",
  });
  const filename = String(event?.filename || "");
  const skip = noiseReason({ ...described, filename });
  if (skip) return { skip };

  const path = (() => { try { return new URL(href).pathname; } catch { return ""; } })();
  const base = {
    source,
    url: stripUrl(href).slice(0, LIMITS.url),
    build,
    ...(accountIdFromPath(path) ? { accountId: accountIdFromPath(path) } : {}),
  };

  if (isChunkLoadMessage(described.message) || described.name === "ChunkLoadError") {
    // One group per page file, whatever the build: the hash in the file name changes with every deploy.
    const message = scrubText(oneLine(described.message, LIMITS.message * 2)).replace(/-[A-Za-z0-9_-]{8}(\.(?:m?js|css))/g, "-[hash]$1");
    return { report: { ...base, kind: "chunk_load", name: "ChunkLoadError", message: message.slice(0, LIMITS.message) }, fingerprint: "chunk_load" };
  }

  const name = /^[A-Za-z_$][\w$.]*$/.test(described.name) ? described.name.slice(0, LIMITS.name) : "Error";
  const message = scrubText(oneLine(described.message, LIMITS.message * 2), { numbers: true }).slice(0, LIMITS.message) || "(no message)";
  let stack = cleanStack(described.stack, LIMITS.stack, LIMITS.stackLines);
  // No Error object (some browsers, some event handlers): the event still says where it happened.
  if (!topFrame(stack) && /^https?:\/\//i.test(filename)) {
    const position = `${event.lineno ? `:${Number(event.lineno) || 0}` : ""}${event.lineno && event.colno ? `:${Number(event.colno) || 0}` : ""}`;
    stack = `    at <anonymous> (${stripUrl(filename)}${position})`.slice(0, LIMITS.line);
  }
  const report = { ...base, kind: "error", name, message };
  if (stack) report.stack = stack;
  const parents = cleanStack(componentStack, LIMITS.componentStack, 20);
  if (parents) report.componentStack = parents;
  return { report, fingerprint: `${name}|${message}|${topFrame(stack)}` };
}

// ---------------------------------------------------------------------------
// De-duplication, caps and sending
// ---------------------------------------------------------------------------

/**
 * Decides what gets sent. capture() answers "sent", "disabled", "stopped", "offline", "capped", "duplicate" or
 * "noise:<why>" and never throws. `send(report)` resolves to the HTTP status.
 */
export function createReporter({ send, enabled = true, perSession = LIMITS.perSession, getHref = () => "", isOnline = () => true, build = BUILD_ID } = {}) {
  const seen = new Set();
  let sent = 0;
  let failures = 0;
  let stopped = false;

  const deliver = async (report) => {
    try {
      const status = await send(report);
      if (status === 429 || status === 403 || status === 404) stopped = true;
      failures = 0;
    } catch {
      failures += 1;
      if (failures >= 2) stopped = true;
    }
  };

  return {
    capture(value, meta) {
      try {
        if (!enabled) return "disabled";
        if (stopped) return "stopped";
        // With no connection the report cannot leave, and two failed sends would switch reporting off for this
        // page load. Nothing is remembered, so the error is reported if it happens again once back online.
        if (!isOnline()) return "offline";
        const { source = "error", componentStack = "", event = null } = meta || {};
        const built = buildReport({ value, source, componentStack, event, href: getHref(), build });
        if (built.skip) return `noise:${built.skip}`;
        if (seen.has(built.fingerprint)) return "duplicate";
        if (sent >= perSession) return "capped";
        seen.add(built.fingerprint);
        sent += 1;
        deliver(built.report);
        return "sent";
      } catch {
        return "failed";
      }
    },
    stats: () => ({ sent, stopped, distinct: seen.size }),
  };
}

/** Off on a developer's machine, on emulator builds and on a customer's own domain (a published site). */
export function shouldReport({ hostname = "", dev = false, emulator = false, appHosts = "" } = {}) {
  const host = String(hostname).toLowerCase();
  if (dev || emulator || !host) return false;
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || /\.(localhost|local|test)$/.test(host)) return false;
  if (/^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+(\.\d+)?$/.test(host)) return false;
  return isAppHost(host, appHosts);
}

// ---------------------------------------------------------------------------
// Browser wiring
// ---------------------------------------------------------------------------

let reporter = null;
let identity = null;

/**
 * The signed-in app registers how to get the current ID token (src/lib/errorReportingIdentity.js). Pages that
 * never load Firebase simply report without one.
 */
export function setErrorReportingIdentity(value) {
  identity = value && typeof value.getIdToken === "function" ? value : null;
}

async function currentIdToken() {
  if (!identity) return "";
  try {
    const token = await Promise.race([identity.getIdToken(), new Promise((resolve) => setTimeout(() => resolve(""), 1500))]);
    return typeof token === "string" ? token : "";
  } catch {
    return "";
  }
}

async function sendToServer(report) {
  const idToken = await currentIdToken();
  const res = await fetch(endpointUrl("reportClientError"), {
    method: "POST",
    // text/plain keeps this a "simple" request: no CORS preflight, one request per report.
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
    body: JSON.stringify(idToken ? { ...report, idToken } : report),
    keepalive: true,
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  return res.status;
}

/** Starts listening for uncaught errors. Safe to call more than once; does nothing where reporting is off. */
export function installErrorReporting() {
  try {
    if (reporter || typeof window === "undefined" || typeof fetch !== "function") return;
    const enabled = shouldReport({
      hostname: window.location.hostname,
      dev: Boolean(env.DEV),
      emulator: env.VITE_USE_FIREBASE_EMULATOR === "true",
      appHosts: env.VITE_APP_HOSTS,
    });
    reporter = createReporter({
      enabled,
      send: sendToServer,
      getHref: () => window.location.href,
      isOnline: () => (typeof navigator === "undefined" ? true : navigator.onLine !== false),
    });
    if (!enabled) return;
    window.addEventListener("error", (event) => {
      reporter.capture(event?.error, { source: "error", event: { message: event?.message, filename: event?.filename, lineno: event?.lineno, colno: event?.colno } });
    });
    window.addEventListener("unhandledrejection", (event) => {
      reporter.capture(event?.reason, { source: "unhandledrejection" });
    });
  } catch {
    // Reporting must never be the thing that breaks the page.
  }
}

/** For error boundaries: the error React caught and the component stack it came with. */
export function reportBoundaryError(error, componentStack = "") {
  try {
    return reporter ? reporter.capture(error, { source: "react", componentStack: componentStack || "" }) : "disabled";
  } catch {
    return "failed";
  }
}
