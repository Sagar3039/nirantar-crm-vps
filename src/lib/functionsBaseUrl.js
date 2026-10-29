import app from "@/lib/firebase";

/** Base URL of the deployed Cloud Functions (public endpoints such as trackLink). */
export function functionsBaseUrl() {
  const projectId = app.options.projectId;
  if (import.meta.env?.VITE_USE_FIREBASE_EMULATOR === "true") return `http://127.0.0.1:5001/${projectId}/us-central1`;
  return `https://${import.meta.env?.VITE_FUNCTIONS_REGION || "us-central1"}-${projectId}.cloudfunctions.net`;
}

/** Tracked URL of a trigger link. Without a contact id a click is counted but not attributed to anyone. */
export function triggerLinkUrl(key, contactId) {
  return `${functionsBaseUrl()}/trackLink/${encodeURIComponent(key)}${contactId ? `?c=${encodeURIComponent(contactId)}` : ""}`;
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
