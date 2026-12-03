import { absoluteApiBase } from "@/lib/backendFlagsModel";
import { backendEnv } from "@/lib/backendEnv";

/** The VPS API as an absolute URL ("" when the build has no VPS API). */
export const vpsPublicApiBase = () => absoluteApiBase(backendEnv, typeof window !== "undefined" ? window.location.origin : "");

/**
 * Base URL of the public HTTP endpoints (Firebase-zero: the VPS API, <app origin>/api). Kept under its old name for
 * the callers that build webhook / embed links from it; there is no Cloud Functions fallback any more.
 */
export function functionsBaseUrl() {
  return vpsPublicApiBase() || (typeof window !== "undefined" ? `${window.location.origin}/api` : "/api");
}

/** Tracked URL of a trigger link (GET /v1/hooks/links/<key>, server/src/conversations/triggerLinks.js). Without a
 * contact id a click is counted but not attributed to anyone. `accountId` is kept for the callers' signature. */
export function triggerLinkUrl(key, contactId, _accountId = null) {
  const c = contactId ? `?c=${encodeURIComponent(contactId)}` : "";
  return `${functionsBaseUrl()}/v1/hooks/links/${encodeURIComponent(key)}${c}`;
}

/** Address of a countdown timer's embed page (an <iframe>): GET /v1/public/countdown-timers/<id> (server/src/records/countdownTimer.js). */
export function countdownTimerEmbedUrl(id, _accountId = null) {
  return `${functionsBaseUrl()}/v1/public/countdown-timers/${encodeURIComponent(id)}`;
}

export function newTriggerLinkKey() {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function normalizeTargetUrl(input) {
  let value = String(input || "").trim();
  if (!value) return { error: "Enter the destination URL." };
  if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) value = `https://${value}`;
  try {
    const u = new URL(value);
    if (u.protocol !== "http:" && u.protocol !== "https:") return { error: "Only http:// and https:// links are allowed." };
    if (!u.hostname.includes(".") && u.hostname !== "localhost") return { error: "That doesn't look like a web address." };
    return { url: u.toString() };
  } catch {
    return { error: "That doesn't look like a valid URL." };
  }
}
