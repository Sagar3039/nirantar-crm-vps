/**
 * Which callables of the messaging parity work (docs/vps/MESSAGING_GAPS.md) answer on the VPS, per sub-account. Pure
 * (Node tests load it): src/lib/callable.js routes them, the payloads stay the Firebase ones.
 *   conversations on PostgreSQL (VITE_CONVERSATIONS_BACKEND): recordings page callables, SMS provider / DLT settings,
 *     text recovery  - keyed by payload.accountId
 *   email on PostgreSQL (VITE_MARKETING_BACKEND): sender identities (domain verification, From settings, status), the
 *     workspace's own SES / SendGrid keys (saved sealed, tested by validateSendGridKey / validateSesCredentials)
 *     - keyed by payload.subAccountId
 */
import { conversationsBackendFor } from "./conversationsApiModel.js";
import { marketingBackendFor } from "./marketingApiModel.js";

export const CONVERSATION_CALLABLES = Object.freeze(["smsSettings", "saveRecordingSettings", "deleteCallRecording", "setRecordingLegalHold", "recoverMissedTexts"]);
export const EMAIL_CALLABLES = Object.freeze(["createEmailIdentity", "getEmailIdentityStatus", "getEmailStatus", "saveEmailSettings", "validateSendGridKey", "validateSesCredentials"]);

/** -> "/v1/callables/<name>" when this call goes to the VPS, else null (Firebase). */
export function messagingCallableRoute(name, data = {}, env = {}) {
  if (CONVERSATION_CALLABLES.includes(name)) return data?.accountId && conversationsBackendFor(data.accountId, env) === "postgres" ? `/v1/callables/${name}` : null;
  if (EMAIL_CALLABLES.includes(name)) return data?.subAccountId && marketingBackendFor(data.subAccountId, env) === "postgres" ? `/v1/callables/${name}` : null;
  return null;
}

/** Bulk SMS / WhatsApp of a sub-account on PostgreSQL conversations: POST /v1/accounts/:a/messaging/bulk. */
export function bulkMessagingRoute(payload = {}, env = {}) {
  if (!["sms", "whatsapp"].includes(payload?.channel) || !payload?.accountId) return null;
  return conversationsBackendFor(payload.accountId, env) === "postgres" ? `/v1/accounts/${encodeURIComponent(payload.accountId)}/messaging/bulk` : null;
}

/** GET /v1/accounts/:a/recordings query from the page's filters (recordingService fetchRecordingsPage filters). */
export function recordingsQuery(filters = {}, { cursor = null, limit = 25 } = {}) {
  const q = {};
  if (filters.kind && filters.kind !== "all") q.kind = filters.kind;
  if (filters.direction && filters.direction !== "all") q.direction = filters.direction;
  if (filters.contactId) q.contact_id = filters.contactId;
  if (filters.agentUid) q.agent_uid = filters.agentUid;
  if (filters.phone) q.phone = filters.phone;
  const t = (v) => (v instanceof Date ? v.toISOString() : v ? new Date(v).toISOString() : null);
  if (filters.since) q.since = t(filters.since);
  if (filters.until) q.until = t(filters.until);
  if (cursor) q.cursor = cursor;
  q.limit = String(limit);
  return q;
}
