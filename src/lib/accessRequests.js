/**
 * "Ask for access" - lets someone who hits a locked screen or button tell the people who can unlock it, instead of
 * the feature silently disappearing.
 *
 *   kind "role" - their role lacks a permission. Goes to the sub-account's admins (or, with no sub-account, the
 *                 agency owner). They grant it in Settings > My Staff.
 *   kind "plan" - the plan / subscription lacks a module or feature. Goes to whoever pays: the agency owner.
 *
 * Server: callable `requestAccess` (functions/src/access/requestAccess.js, us-west1). It checks the caller may use the
 * sub-account, writes an AccessRequest doc and a bell Notification for each recipient, and refuses repeats of the
 * same request for 24 hours (returned as { duplicate: true }, not an error).
 */
import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";

/** Stable id for "this person already asked for this" in this browser session (button shows "Request sent"). */
export const accessRequestKey = ({ accountId, kind, key }) => `nirantar.access_request.${accountId || "agency"}.${kind}.${key}`;

export function wasRequested(req) {
  try {
    return sessionStorage.getItem(accessRequestKey(req)) === "1";
  } catch {
    return false;
  }
}

function remember(req) {
  try {
    sessionStorage.setItem(accessRequestKey(req), "1");
  } catch {
    /* private mode - the server still refuses repeats */
  }
}

/**
 * @param {{ accountId?: string|null, kind: "role"|"plan", key: string, label: string, note?: string }} req
 *   key   - machine id of what is locked, e.g. "payments", "contacts:export_contacts", "feature:api_access"
 *   label - what the person sees, e.g. "Payments", "Export contacts"
 * @returns {Promise<{ ok: boolean, duplicate?: boolean, recipients?: number }>}
 */
export async function requestAccess(req) {
  const call = httpsCallable(functions, "requestAccess");
  const res = await call({
    accountId: req.accountId || null,
    kind: req.kind,
    key: String(req.key || "").slice(0, 80),
    label: String(req.label || "").slice(0, 80),
    note: String(req.note || "").slice(0, 300),
    path: typeof window !== "undefined" ? window.location.pathname.slice(0, 200) : "",
  });
  const data = res?.data || { ok: true };
  // recipients 0 (and not a duplicate) = nobody to tell, nothing stored - let them try again later.
  if (data.ok && (data.duplicate || data.recipients !== 0)) remember(req);
  return data;
}

/** Plain-language "who can help" line for a role lock. */
export function roleLockHelp(isAgencyLevel = false) {
  return isAgencyLevel
    ? "Your agency owner can give you access."
    : "An admin of this account can turn it on for you in Settings > My Staff.";
}
