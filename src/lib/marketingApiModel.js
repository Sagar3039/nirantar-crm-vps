/**
 * Which backend serves a sub-account's Media Storage, bulk email and email campaigns, and the pure mapping between
 * the screens and the VPS API (server/src/files, server/src/email). Pure: no Firebase, no "@/" imports (Node tests).
 * The HTTP client is src/lib/marketingApi.js.
 *
 * Feature flag (build-time, Vite env), like the other modules:
 *   VITE_MARKETING_BACKEND      "firestore" (default) | "postgres"
 *   VITE_MARKETING_PG_ACCOUNTS  optional comma list of sub-account ids moved to PostgreSQL; empty = every one
 *   VITE_CRM_API_URL            the VPS API
 * The contacts of a sub-account must be on PostgreSQL too (campaign audiences and bulk email read them there).
 */

export function marketingBackendFor(accountId, env = {}) {
  const mode = String(env.VITE_MARKETING_BACKEND || "firestore").trim().toLowerCase();
  if (mode !== "postgres" || !env.VITE_CRM_API_URL) return "firestore";
  const only = String(env.VITE_MARKETING_PG_ACCOUNTS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!only.length) return "postgres";
  return accountId && only.includes(accountId) ? "postgres" : "firestore";
}

/** Campaign fields the browser may send (the server keeps counters, sender, audience). */
const CAMPAIGN_SERVER_KEYS = new Set(["id", "sub_account_id", "agency_id", "owner_uid", "sender", "audience_at", "sending_started_at", "last_dispatched_at", "ab_status", "paused_reason",
  "created_at", "created_date", "updated_at", "backend", "total_recipients", "sent_count", "failed_count", "skipped_count", "delivered_count", "open_count", "click_count", "bounce_count",
  "hard_bounce_count", "spam_count", "unsubscribe_count"]);
export function campaignWriteBody(fields = {}) {
  return Object.fromEntries(Object.entries(fields).filter(([k, v]) => !CAMPAIGN_SERVER_KEYS.has(k) && v !== undefined));
}

/** What the campaign list's "Send" toast reads (dispatchCampaign's answer) from POST .../send. */
export function dispatchResult(r = {}) {
  return { sent: Number(r.sent) || 0, failed: Number(r.failed) || 0, skipped: Number(r.skipped) || 0, total: Number(r.total) || 0, continuing: r.continuing !== false, stopped: false, message: "" };
}

/** startBulkMessage payload (bulkMessagingModel.buildBulkMessagePayload) -> POST /accounts/:a/email/bulk body. */
export function bulkEmailBody(payload = {}) {
  const { accountId: _a, ...rest } = payload;
  return { ...rest, channel: "email" };
}

/** Raw upload query of one Media Storage file. */
export function uploadQuery({ folder = "root", name, width, height, duration, source } = {}) {
  const q = { folder: folder || "root", name: String(name || "file") };
  for (const [k, v] of Object.entries({ width, height, duration })) if (Number(v) > 0) q[k] = String(Math.round(Number(v)));
  if (source) q.source = source;
  return q;
}

/** Entity types of the live stream that change the library. */
export const MEDIA_ENTITY_TYPES = ["media_file", "media_folder"];
