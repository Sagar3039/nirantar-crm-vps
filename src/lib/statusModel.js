/**
 * What the public /status page shows, worked out from the healthz answer (functions/src/observability.js).
 * No imports and no DOM, so the tests can run it in plain Node.
 */
import { lt } from "./libText.js";

export const HEALTH_TIMEOUT_MS = 8000;
export const RECHECK_EVERY_MS = 60000;

const ROW_TEXT = {
  website: { get label() { return lt("status.row_text.website", {}, "Website"); }, get description() { return lt("status.row_text.website_description", {}, "The pages you open in your browser"); } },
  functions: { get label() { return lt("status.row_text.functions", {}, "App servers"); }, get description() { return lt("status.row_text.functions_description", {}, "Sign-in, messages, calls, payments and automations"); } },
  firestore: { get label() { return lt("status.row_text.firestore", {}, "Database"); }, get description() { return lt("status.row_text.firestore_description", {}, "Contacts, conversations and everything else you save"); } },
};

const row = (key, state, note = "") => ({ key, ...ROW_TEXT[key], state, note });

/**
 * Asks healthz. Never rejects: { httpStatus, body, failed }. `failed` means no answer at all (network error,
 * blocked request or nothing within `timeoutMs`).
 */
export async function fetchHealth(url, { fetchImpl = globalThis.fetch, timeoutMs = HEALTH_TIMEOUT_MS } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { cache: "no-store", credentials: "omit", signal: ctrl.signal });
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    return { httpStatus: res.status, body, failed: false };
  } catch {
    return { httpStatus: 0, body: null, failed: true };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * overall: "ok" | "degraded" | "down" | "offline". rows[].state: "ok" | "problem" | "unknown".
 * This page being on screen is itself the proof that the website is up.
 */
export function interpretHealth({ httpStatus = 0, body = null, failed = false, online = true } = {}) {
  if (failed && !online) {
    return {
      overall: "offline",
      headline: "You are offline",
      detail: "Your device has no internet connection, so the app cannot be checked. Reconnect and this page will check again.",
      rows: [row("website", "ok"), row("functions", "unknown", "Not checked"), row("firestore", "unknown", "Not checked")],
    };
  }

  const checks = body && typeof body === "object" && body.checks && typeof body.checks === "object" ? body.checks : null;
  const answered = !failed && (httpStatus === 200 || httpStatus === 503) && checks !== null;
  if (!answered) {
    return {
      overall: "down",
      headline: "The app servers are not answering",
      detail: "Signing in, sending messages and saving changes may fail right now. This page checks again every minute.",
      rows: [
        row("website", "ok"),
        row("functions", "problem", "Did not answer"),
        row("firestore", "unknown", "Could not be checked because the app servers did not answer"),
      ],
    };
  }

  const db = checks.firestore && typeof checks.firestore === "object" ? checks.firestore : {};
  const dbOk = db.ok === true;
  const ms = Number(db.ms);
  const dbNote = dbOk
    ? (Number.isFinite(ms) && ms >= 0 ? `Answered in ${Math.round(ms)} ms` : "")
    : (db.error === "timeout" ? "Took too long to answer" : "Did not answer");
  const rows = [row("website", "ok"), row("functions", "ok"), row("firestore", dbOk ? "ok" : "problem", dbNote)];

  if (dbOk && body.ok === true && httpStatus === 200) {
    return { overall: "ok", headline: "Everything is working", detail: "The website, the app servers and the database all answered.", rows };
  }
  return {
    overall: "degraded",
    headline: "Part of the app is not working",
    detail: dbOk
      ? "One of the checks failed. Some pages may not load or save until it is fixed."
      : "The database is not answering, so pages may fail to load or save until it is fixed. This page checks again every minute.",
    rows,
  };
}
